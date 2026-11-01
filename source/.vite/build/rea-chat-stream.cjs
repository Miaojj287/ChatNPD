"use strict";

// One model round owns protocol parsing. Callers execute declared tools and
// append their results only after this round has a confirmed terminal event.
const { readSse } = require("./rea-chat-gateway.cjs");
const { collectDynamicContent, mergeDynamicContent, METADATA_ERROR } = require("./rea-chat-dynamic-content.cjs");
const { modelErrorMessage, readModelError } = require("./rea-chat-model-errors.cjs");

const LIMITS = Object.freeze({
  textBytes: 8 * 1024 * 1024,
  outputBytes: 16 * 1024 * 1024,
  argumentBytes: 1024 * 1024,
  summaryBytes: 64 * 1024,
  calls: 64,
  citations: 256,
  outputItems: 512,
  totalTimeoutMs: 180000,
  idleTimeoutMs: 90000,
});
const record = value => value !== null && typeof value === "object" && !Array.isArray(value);
const own = (value, key) => record(value) && Object.hasOwn(value, key) ? value[key] : undefined;
const byteLength = value => Buffer.byteLength(value, "utf8");
const copy = value => JSON.parse(JSON.stringify(value));
function failure(code, message) { return Object.assign(new Error(message), { code }); }
function boundedString(value, limit, label, allowEmpty = true) {
  if (typeof value !== "string" || !allowEmpty && !value || value.includes("\0") || byteLength(value) > limit) {
    throw failure("INVALID_STREAM", `模型返回的${label}无效或超过限制`);
  }
  return value;
}
function boundedOutput(value) {
  const text = JSON.stringify(value);
  if (typeof text !== "string" || byteLength(text) > LIMITS.outputBytes) throw failure("STREAM_LIMIT", "模型回合数据超过大小限制");
  return JSON.parse(text);
}
function checkedIndex(value) {
  if (!Number.isSafeInteger(value) || value < 0 || value >= LIMITS.outputItems) throw failure("INVALID_STREAM", "模型流项目编号无效");
  return value;
}
function safeURL(value) {
  if (typeof value !== "string" || value.length > 4096) return null;
  try { const url = new URL(value); return ["https:", "http:"].includes(url.protocol) && !url.username && !url.password ? url.href : null; }
  catch { return null; }
}
function publicCitation(raw) {
  if (!record(raw)) return null;
  const data = raw.type === "url_citation" && record(raw.url_citation) ? raw.url_citation : raw;
  const url = safeURL(data.url);
  if (!url) return null;
  const citation = { url, title: typeof data.title === "string" ? data.title.slice(0, 1024) : url, source: "provider" };
  // Provider positions are retained without inventing a Unicode unit contract.
  if (Number.isSafeInteger(data.start_index) && data.start_index >= 0) citation.startIndex = data.start_index;
  if (Number.isSafeInteger(data.end_index) && data.end_index >= (citation.startIndex ?? 0)) citation.endIndex = data.end_index;
  if (typeof raw.type === "string") citation.type = raw.type.slice(0, 80);
  return citation;
}
function usageSnapshot(value, previous = null) {
  if (!record(value)) return previous;
  const next = { ...(previous ?? {}) };
  for (const key of ["input_tokens", "output_tokens", "total_tokens", "prompt_tokens", "completion_tokens", "cache_creation_input_tokens", "cache_read_input_tokens"]) {
    if (Number.isSafeInteger(value[key]) && value[key] >= 0) next[key] = value[key];
  }
  for (const key of ["input_tokens_details", "output_tokens_details", "prompt_tokens_details", "completion_tokens_details"]) {
    if (record(value[key])) {
      const details = {};
      for (const [name, number] of Object.entries(value[key])) if (Number.isSafeInteger(number) && number >= 0 && name.length <= 80) details[name] = number;
      next[key] = details;
    }
  }
  return next;
}
function declaredTools(body, wireApi) {
  const tools = Array.isArray(body.tools) ? body.tools : [];
  const names = new Map();
  for (const tool of tools) {
    if (!record(tool)) continue;
    if (wireApi === "openai-chat-completions" && tool.type === "function" && record(tool.function)) names.set(tool.function.name, "function");
    else if (wireApi === "responses" && ["function", "custom"].includes(tool.type)) names.set(tool.name, tool.type);
    else if (wireApi === "responses" && tool.type === "namespace" && Array.isArray(tool.tools)) {
      for (const nested of tool.tools) if (record(nested)) names.set(`${tool.name}.${nested.name}`, nested.type === "custom" ? "custom" : "function");
    } else if (wireApi === "anthropic-messages" && typeof tool.name === "string" && !tool.type?.startsWith("web_search")) names.set(tool.name, "function");
  }
  return names;
}

async function streamModelRound({ settings, key = "", body, signal, onText, onProgress, onDynamicContent,
  fetchImpl = fetch, totalTimeoutMs = LIMITS.totalTimeoutMs, idleTimeoutMs = LIMITS.idleTimeoutMs }) {
  const wireApi = settings?.wireApi;
  const suffix = { responses: "responses", "openai-chat-completions": "chat/completions", "anthropic-messages": "messages" }[wireApi];
  if (!suffix || typeof settings.baseUrl !== "string" || !settings.baseUrl || typeof settings.model !== "string" || !settings.model) {
    throw failure("INVALID_PROVIDER", "请先配置有效的聊天模型连接");
  }
  if (!record(body) || body.model !== settings.model || body.stream !== true) throw failure("INVALID_REQUEST", "聊天模型回合请求无效");
  if (typeof key !== "string" || key.length > 8192 || /[\r\n\0]/.test(key)) throw failure("INVALID_PROVIDER", "模型连接凭据格式无效");
  if (![totalTimeoutMs, idleTimeoutMs].every(n => Number.isSafeInteger(n) && n >= 1000 && n <= 600000)) throw failure("INVALID_REQUEST", "模型流截止设置无效");
  const requestText = JSON.stringify(body);
  if (byteLength(requestText) > LIMITS.outputBytes) throw failure("REQUEST_LIMIT", "聊天上下文超过回合请求大小限制");
  const controller = new AbortController();
  const abort = () => controller.abort(signal?.reason ?? failure("ABORTED", "回复已停止"));
  if (signal?.aborted) abort(); else signal?.addEventListener("abort", abort, { once: true });
  let timedOut = false, timeoutKind, idleTimer, totalTimer;
  function timeout(kind) { timedOut = true; timeoutKind = kind; controller.abort(failure("STREAM_TIMEOUT", "模型回复等待超时，已保留收到的内容")); }
  const resetIdle = () => { clearTimeout(idleTimer); idleTimer = setTimeout(() => timeout("idle"), idleTimeoutMs); idleTimer.unref?.(); };
  totalTimer = setTimeout(() => timeout("total"), totalTimeoutMs); totalTimer.unref?.(); resetIdle();

  let text = "", textBytes = 0, responseId = null, usage = null, finishReason = null, complete = false, paused = false;
  let dynamicContent = null, dynamicContentError, reasoningSummary = "", summaryBytes = 0, reasoningActive = false;
  const segments = new Map(), summarySegments = new Map(), items = new Map(), calls = new Map(), citations = [], citationKeys = new Set(), readyCalls = new Set();
  const declarations = declaredTools(body, wireApi);
  let chatAssistant = { role: "assistant", content: null }, anthropicMessage = null, responseOutput = null;
  const progress = data => onProgress?.({ type: data.kind, ...data });
  const reasoning = status => {
    if (status === "in_progress" && !reasoningActive) { reasoningActive = true; progress({ kind: "reasoning", status }); }
    else if (status === "complete" && reasoningActive) { reasoningActive = false; progress({ kind: "reasoning", status }); }
  };
  function pushText(delta, metadata) {
    boundedString(delta, LIMITS.textBytes, "回复文本");
    if (!delta) return;
    textBytes += byteLength(delta);
    if (textBytes > LIMITS.textBytes) throw failure("STREAM_LIMIT", "模型回复超过长度限制");
    reasoning("complete"); text += delta; onText?.(delta, metadata);
  }
  function reconcileText(key, value, final = false) {
    const prior = segments.get(key) ?? "";
    const next = final ? boundedString(value, LIMITS.textBytes, "回复文本") : prior + boundedString(value, LIMITS.textBytes, "回复文本");
    if (final && !next.startsWith(prior)) throw failure("STREAM_TEXT_CHANGED", "模型终态文本与已接收的流式内容不一致，已保留收到的内容");
    segments.set(key, next);
    const combined = [...segments.entries()].sort(([a], [b]) => a.localeCompare(b, "en", { numeric: true })).map(([, v]) => v).join("");
    if (!combined.startsWith(text)) throw failure("STREAM_TEXT_CHANGED", "模型流式内容顺序发生变化，已保留收到的内容");
    const item = items.get(Number(key.split(":")[0]));
    pushText(combined.slice(text.length), { phase: item?.phase ?? null, itemId: item?.id ?? null });
  }
  function reconcileSummary(key, value, final = false) {
    boundedString(value, LIMITS.summaryBytes, "思考摘要");
    const prior = summarySegments.get(key) ?? "", next = final ? value : prior + value;
    if (final && !next.startsWith(prior)) throw failure("INVALID_STREAM", "模型公开思考摘要终态与流内容不一致");
    summarySegments.set(key, next);
    const combined = [...summarySegments.entries()].sort(([a], [b]) => a.localeCompare(b, "en", { numeric: true })).map(([, v]) => v).join("");
    if (!combined.startsWith(reasoningSummary)) throw failure("INVALID_STREAM", "模型公开思考摘要顺序发生变化");
    const delta = combined.slice(reasoningSummary.length); if (!delta) return;
    summaryBytes += byteLength(delta); if (summaryBytes > LIMITS.summaryBytes) throw failure("STREAM_LIMIT", "公开思考摘要超过长度限制");
    reasoningSummary = combined; reasoning("in_progress"); progress({ kind: "reasoning", status: "in_progress", summary: delta, summaryMode: "delta" });
  }
  function addCitation(raw, context = {}) {
    const citation = publicCitation(raw); if (!citation) return;
    const value = { ...citation };
    for (const field of ["outputIndex", "contentIndex", "annotationIndex"]) if (Number.isSafeInteger(context[field]) && context[field] >= 0) value[field] = context[field];
    if (typeof context.itemId === "string") value.itemId = context.itemId.slice(0, 512);
    if (typeof context.phase === "string") value.phase = context.phase.slice(0, 80);
    const fingerprint = JSON.stringify(value); if (citationKeys.has(fingerprint)) return;
    if (citations.length >= LIMITS.citations) throw failure("STREAM_LIMIT", "模型引用来源超过数量限制");
    citationKeys.add(fingerprint); citations.push(value); progress({ kind: "citation", citation: value });
  }
  function ensureCall(index, kind = "function") {
    checkedIndex(index);
    let call = calls.get(index);
    if (!call) {
      if (calls.size >= LIMITS.calls) throw failure("STREAM_LIMIT", "模型工具调用超过数量限制");
      call = { index, kind, id: "", itemId: "", name: "", argumentsText: "", arguments: null };
      calls.set(index, call);
    }
    if (call.kind !== kind) throw failure("INVALID_STREAM", "模型工具调用类型发生变化");
    return call;
  }
  function assignIdentity(call, id, name, itemId) {
    for (const [field, value] of [["id", id], ["name", name], ["itemId", itemId]]) {
      if (value == null) continue;
      boundedString(value, field === "name" ? 256 : 512, "工具标识", false);
      if (call[field] && call[field] !== value) throw failure("INVALID_STREAM", "模型工具调用标识发生变化");
      call[field] = value;
    }
  }
  function toolProgress(call, status) {
    if (!call.id || !call.name) return;
    progress({ kind: "tool_call", id: call.id, name: call.name, status, argumentBytes: byteLength(call.argumentsText) });
  }
  function argumentsDelta(call, value, final = false) {
    boundedString(value, LIMITS.argumentBytes, "工具参数");
    if (final && !value.startsWith(call.argumentsText)) throw failure("INVALID_STREAM", "模型工具终态参数与流内容不一致");
    call.argumentsText = final ? value : call.argumentsText + value;
    if (byteLength(call.argumentsText) > LIMITS.argumentBytes) throw failure("STREAM_LIMIT", "模型工具参数超过大小限制");
    toolProgress(call, "generating");
  }
  function validateCall(call) {
    if (!call.id || !call.name) throw failure("INVALID_STREAM", "模型工具调用缺少标识或名称");
    const declaration = declarations.get(call.name);
    if (declaration !== call.kind) throw failure("UNDECLARED_TOOL", "模型调用了本次未声明的工具");
    if (call.kind === "custom") call.arguments = { input: call.argumentsText };
    else {
      try { call.arguments = JSON.parse(call.argumentsText); } catch { throw failure("INVALID_TOOL_ARGUMENTS", "模型工具参数不是完整JSON"); }
      if (!record(call.arguments)) throw failure("INVALID_TOOL_ARGUMENTS", "模型工具参数必须是JSON对象");
    }
    if (!readyCalls.has(call.id)) { readyCalls.add(call.id); toolProgress(call, "ready"); }
    return call;
  }
  function readResponseItem(index, value, final) {
    checkedIndex(index); if (!record(value) || typeof value.type !== "string") throw failure("INVALID_STREAM", "模型输出项目无效");
    items.set(index, boundedOutput(value));
    if (["function_call", "custom_tool_call"].includes(value.type)) {
      const kind = value.type === "custom_tool_call" ? "custom" : "function", call = ensureCall(index, kind);
      const name = value.namespace ? `${value.namespace}.${value.name}` : value.name;
      assignIdentity(call, value.call_id, name, value.id);
      const input = kind === "custom" ? value.input : value.arguments;
      if (typeof input === "string") argumentsDelta(call, input, true);
      if (final) validateCall(call); else toolProgress(call, "generating");
    } else if (value.type === "message") {
      if (value.role != null && value.role !== "assistant") throw failure("INVALID_STREAM", "模型输出了无效消息角色");
      for (const [partIndex, part] of (Array.isArray(value.content) ? value.content : []).entries()) {
        if (part.type === "output_text") {
          if (typeof part.text === "string") reconcileText(`${index}:${partIndex}`, part.text, true);
          for (const [annotationIndex, citation] of (part.annotations ?? []).entries()) addCitation(citation, { outputIndex: index, contentIndex: partIndex, annotationIndex, itemId: value.id, phase: value.phase });
        } else if (part.type === "refusal" && typeof part.refusal === "string") reconcileText(`${index}:${partIndex}`, part.refusal, true);
      }
    } else if (value.type === "reasoning") {
      // Only the provider's explicit summary field is public. Encrypted/raw
      // reasoning remains in the opaque continuation, never in progress text.
      reasoning(final ? "complete" : "in_progress");
      if (final) for (const [summaryIndex, summary] of (value.summary ?? []).entries()) if (summary?.type === "summary_text" && typeof summary.text === "string") reconcileSummary(`${index}:${summaryIndex}`, summary.text, true);
      if (final) reasoning("complete");
    } else if (value.type.endsWith("_call")) {
      const id = typeof value.id === "string" ? value.id : `provider-tool-${index}`;
      progress({ kind: "provider_tool", id, name: value.type, status: final ? "complete" : "in_progress", ...(record(value.action) ? { action: boundedOutput(value.action) } : {}) });
      for (const source of value.action?.sources ?? []) addCitation(source);
      for (const result of value.results ?? []) addCitation(result);
    }
  }
  function collectMetadata(event, terminal) {
    let next = dynamicContent, error = dynamicContentError;
    try { const collected = collectDynamicContent(event, wireApi); if (collected) { next = mergeDynamicContent(dynamicContent, collected); error = undefined; } }
    catch { error = METADATA_ERROR; if (terminal) next = null; }
    if (error !== dynamicContentError || next !== dynamicContent && JSON.stringify(next) !== JSON.stringify(dynamicContent)) {
      dynamicContent = next; dynamicContentError = error; onDynamicContent?.({ dynamicContent, dynamicContentError });
    }
  }

  try {
    if (controller.signal.aborted) throw controller.signal.reason;
    const response = await fetchImpl(`${settings.baseUrl.replace(/\/+$/, "")}/${suffix}`, {
      method: "POST", headers: { "content-type": "application/json", accept: "text/event-stream", ...(wireApi === "anthropic-messages"
        ? { "anthropic-version": "2023-06-01", ...(key ? { "x-api-key": key } : {}) } : key ? { authorization: `Bearer ${key}` } : {}) },
      body: requestText, signal: controller.signal, redirect: "error",
    });
    resetIdle();
    if (!response.ok) throw failure("MODEL_HTTP", await readModelError(response, { key, baseUrl: settings.baseUrl }));
    if (!response.body || !response.headers.get("content-type")?.toLowerCase().includes("text/event-stream")) throw failure("NOT_STREAMING", "模型连接未返回流式回复");
    async function* monitored() { for await (const bytes of response.body) { resetIdle(); if (controller.signal.aborted) throw controller.signal.reason; yield bytes; } }
    let chatFinished = false, chatDone = false, anthropicStopped = false;
    for await (const frame of readSse(monitored())) {
      if (controller.signal.aborted) throw controller.signal.reason;
      if (frame.data === "[DONE]") {
        if (wireApi !== "openai-chat-completions") throw failure("INVALID_STREAM", "模型流结束标记与协议不匹配");
        chatDone = true; complete = chatFinished; break;
      }
      let event; try { event = JSON.parse(frame.data); } catch { throw failure("INVALID_STREAM", "模型返回了无效流事件"); }
      if (!record(event)) throw failure("INVALID_STREAM", "模型返回了无效流事件");
      const type = typeof event.type === "string" ? event.type : frame.event;
      if (event.error || ["error", "response.failed", "response.error"].includes(type)) throw failure("MODEL_STREAM_ERROR", modelErrorMessage(event, { key, baseUrl: settings.baseUrl }) + "；已收到的内容保留");
      const terminal = wireApi === "responses" ? type === "response.completed" : wireApi === "openai-chat-completions" ? event.choices?.some(c => c.index === 0 && c.finish_reason != null) : type === "message_stop";
      collectMetadata(event, terminal);
      if (wireApi === "responses") {
        if (typeof event.response?.id === "string") responseId = boundedString(event.response.id, 512, "回合标识", false);
        usage = usageSnapshot(event.response?.usage, usage);
        if (type === "response.output_item.added" || type === "response.output_item.done") readResponseItem(event.output_index, event.item, type.endsWith(".done"));
        else if (type === "response.output_text.delta" || type === "response.refusal.delta") {
          reconcileText(`${checkedIndex(event.output_index ?? 0)}:${checkedIndex(event.content_index ?? 0)}`, event.delta);
        } else if (type === "response.output_text.done" || type === "response.refusal.done") {
          const value = type === "response.refusal.done" ? event.refusal : event.text;
          reconcileText(`${checkedIndex(event.output_index ?? 0)}:${checkedIndex(event.content_index ?? 0)}`, value, true);
        } else if (type === "response.function_call_arguments.delta" || type === "response.function_call_arguments.done" || type === "response.custom_tool_call_input.delta" || type === "response.custom_tool_call_input.done") {
          const custom = type.includes("custom_tool"), call = ensureCall(event.output_index, custom ? "custom" : "function");
          if (event.item) readResponseItem(event.output_index, event.item, false);
          if (event.item_id != null) assignIdentity(call, undefined, undefined, event.item_id);
          argumentsDelta(call, type.endsWith(".delta") ? event.delta : custom ? event.input ?? event.item?.input : event.arguments ?? event.item?.arguments, type.endsWith(".done"));
        } else if (type === "response.reasoning_summary_text.delta") reconcileSummary(`${checkedIndex(event.output_index ?? 0)}:${checkedIndex(event.summary_index ?? 0)}`, event.delta);
        else if (type === "response.reasoning_summary_text.done") {
          reconcileSummary(`${checkedIndex(event.output_index ?? 0)}:${checkedIndex(event.summary_index ?? 0)}`, event.text, true); reasoning("complete");
        } else if (type?.startsWith("response.reasoning") && !type.includes("summary")) reasoning(type.endsWith(".done") ? "complete" : "in_progress");
        else if (type === "response.output_text.annotation.added") addCitation(event.annotation, { outputIndex: event.output_index, contentIndex: event.content_index, annotationIndex: event.annotation_index, itemId: event.item_id, phase: items.get(event.output_index)?.phase });
        else if (/^response\.(web_search_call|file_search_call|code_interpreter_call|mcp_call)\./.test(type ?? "")) {
          progress({ kind: "provider_tool", id: event.item_id ?? `provider-tool-${event.output_index ?? 0}`, name: type.split(".")[1], status: type.endsWith(".completed") ? "complete" : "in_progress" });
        } else if (type === "response.incomplete") {
          throw failure("MODEL_INCOMPLETE", "模型回复未完成，已保留收到的内容");
        } else if (type === "response.completed") {
          if (event.response?.status !== "completed" || !Array.isArray(event.response.output) || event.response.output.length > LIMITS.outputItems) throw failure("MODEL_INCOMPLETE", "模型回合未确认完成");
          responseOutput = boundedOutput(event.response.output);
          responseOutput.forEach((item, index) => readResponseItem(index, item, true));
          const finalCalls = responseOutput.filter(item => ["function_call", "custom_tool_call"].includes(item.type));
          const finalText = responseOutput.filter(item => item.type === "message").flatMap(item => item.content ?? []).map(part => part.type === "output_text" ? part.text ?? "" : part.type === "refusal" ? part.refusal ?? "" : "").join("");
          if (finalCalls.length !== calls.size || finalCalls.some(item => ![...calls.values()].some(call => call.id === item.call_id)) || finalText !== text) {
            throw failure("STREAM_OUTPUT_CHANGED", "模型回合终态与已接收的内容不一致，工具未执行");
          }
          complete = true; finishReason = "completed"; break;
        }
      } else if (wireApi === "openai-chat-completions") {
        if (typeof event.id === "string") responseId = boundedString(event.id, 512, "回合标识", false);
        usage = usageSnapshot(event.usage, usage);
        if (!Array.isArray(event.choices)) throw failure("INVALID_STREAM", "模型流缺少choices");
        const choice = event.choices.find(value => value?.index === 0);
        if (!choice) continue;
        if (!record(choice.delta) && !record(choice.message)) throw failure("INVALID_STREAM", "模型流缺少消息增量");
        const delta = choice.delta ?? {};
        if (chatFinished && (delta.content || delta.tool_calls?.length)) throw failure("INVALID_STREAM", "模型在完成标记后继续生成内容");
        if (delta.content != null) reconcileText("0:0", delta.content);
        if (delta.refusal != null) reconcileText("0:0", delta.refusal);
        if (typeof delta.reasoning_content === "string" || typeof delta.reasoning === "string") {
          reasoning("in_progress");
          const field = typeof delta.reasoning_content === "string" ? "reasoning_content" : "reasoning";
          chatAssistant[field] = (chatAssistant[field] ?? "") + boundedString(delta[field], LIMITS.textBytes, "思考上下文");
          if (byteLength(chatAssistant[field]) > LIMITS.textBytes) throw failure("STREAM_LIMIT", "模型思考上下文超过长度限制");
        }
        for (const [annotationIndex, citation] of (delta.annotations ?? []).entries()) addCitation(citation, { outputIndex: 0, contentIndex: 0, annotationIndex });
        for (const tool of delta.tool_calls ?? []) {
          const call = ensureCall(tool.index, "function");
          if (tool.type != null && tool.type !== "function") throw failure("INVALID_STREAM", "模型工具调用类型无效");
          if (tool.id != null) assignIdentity(call, tool.id);
          if (tool.function?.name != null) call.name += boundedString(tool.function.name, 256, "工具名称");
          if (call.name.length > 256) throw failure("INVALID_STREAM", "模型工具名称超过限制");
          if (tool.function?.arguments != null) argumentsDelta(call, tool.function.arguments);
          toolProgress(call, "generating");
        }
        if (record(choice.message)) {
          if (typeof choice.message.content === "string") reconcileText("0:0", choice.message.content, true);
          for (const [annotationIndex, citation] of (choice.message.annotations ?? []).entries()) addCitation(citation, { outputIndex: 0, contentIndex: 0, annotationIndex });
          for (const [index, tool] of (choice.message.tool_calls ?? []).entries()) {
            const call = ensureCall(index, "function"); assignIdentity(call, tool.id, tool.function?.name); argumentsDelta(call, tool.function?.arguments, true);
          }
        }
        if (choice.finish_reason != null) {
          if (chatFinished && finishReason !== choice.finish_reason) throw failure("INVALID_STREAM", "模型回合结束原因发生变化");
          finishReason = choice.finish_reason;
          if (!["stop", "tool_calls"].includes(finishReason)) throw failure("MODEL_INCOMPLETE", "模型回复未完成，已保留收到的内容");
          chatFinished = true; for (const call of calls.values()) validateCall(call);
          if (finishReason === "tool_calls" && !calls.size || finishReason === "stop" && calls.size) throw failure("INVALID_STREAM", "模型工具调用与结束原因不一致");
        }
      } else {
        if (type === "message_start") {
          if (anthropicMessage || event.message?.role !== "assistant" || !Array.isArray(event.message.content)) throw failure("INVALID_STREAM", "模型消息开始事件无效");
          anthropicMessage = boundedOutput(event.message);
          responseId = boundedString(event.message.id, 512, "回合标识", false); usage = usageSnapshot(event.message.usage, usage);
          for (const [index, block] of event.message.content.entries()) items.set(index, block);
        } else if (type === "content_block_start") {
          if (!anthropicMessage || items.has(event.index) || !record(event.content_block)) throw failure("INVALID_STREAM", "模型内容块开始事件无效");
          const index = checkedIndex(event.index), block = boundedOutput(event.content_block); items.set(index, block);
          if (block.type === "text") { if (typeof block.text === "string") reconcileText(`${index}:0`, block.text, true); for (const [annotationIndex, citation] of (block.citations ?? []).entries()) addCitation(citation, { outputIndex: index, contentIndex: 0, annotationIndex }); }
          else if (block.type === "tool_use") {
            const call = ensureCall(index, "function"); assignIdentity(call, block.id, block.name);
            if (record(block.input) && Object.keys(block.input).length) call.argumentsText = JSON.stringify(block.input);
            toolProgress(call, "generating");
          } else if (["thinking", "redacted_thinking"].includes(block.type)) reasoning("in_progress");
          else if (block.type === "server_tool_use") progress({ kind: "provider_tool", id: block.id, name: block.name, status: "in_progress" });
          else if (block.type?.endsWith("tool_result")) {
            progress({ kind: "provider_tool", id: block.tool_use_id, name: block.type, status: "complete" });
            for (const source of Array.isArray(block.content) ? block.content : []) addCitation(source);
          }
        } else if (type === "content_block_delta") {
          const block = items.get(checkedIndex(event.index)); if (!block || block._stopped || !record(event.delta)) throw failure("INVALID_STREAM", "模型增量缺少活动的内容块");
          const delta = event.delta;
          if (delta.type === "text_delta" && block.type === "text") { reconcileText(`${event.index}:0`, delta.text); block.text = (block.text ?? "") + delta.text; }
          else if (delta.type === "input_json_delta" && ["tool_use", "server_tool_use"].includes(block.type)) {
            if (block.type === "tool_use") argumentsDelta(ensureCall(event.index), delta.partial_json);
            else { block._inputJSON = (block._inputJSON ?? "") + boundedString(delta.partial_json, LIMITS.argumentBytes, "工具参数"); if (byteLength(block._inputJSON) > LIMITS.argumentBytes) throw failure("STREAM_LIMIT", "模型工具参数超过大小限制"); }
          } else if (delta.type === "thinking_delta" && block.type === "thinking") {
            reasoning("in_progress"); block.thinking = (block.thinking ?? "") + boundedString(delta.thinking, LIMITS.textBytes, "思考上下文");
            if (byteLength(block.thinking) > LIMITS.textBytes) throw failure("STREAM_LIMIT", "模型思考上下文超过长度限制");
          } else if (delta.type === "signature_delta" && block.type === "thinking") block.signature = boundedString(delta.signature, LIMITS.argumentBytes, "思考签名");
          else if (delta.type === "citations_delta" && block.type === "text") { block.citations = [...(block.citations ?? []), boundedOutput(delta.citation)]; addCitation(delta.citation, { outputIndex: event.index, contentIndex: 0, annotationIndex: block.citations.length - 1 }); }
          else throw failure("UNSUPPORTED_STREAM", "模型返回了尚不支持的内容块增量");
        } else if (type === "content_block_stop") {
          const block = items.get(checkedIndex(event.index)); if (!block || block._stopped) throw failure("INVALID_STREAM", "模型重复停止或停止了未开始的内容块");
          if (block.type === "tool_use") { const call = ensureCall(event.index); if (!call.argumentsText) call.argumentsText = JSON.stringify(block.input ?? {}); validateCall(call); block.input = call.arguments; }
          else if (block.type === "server_tool_use" && block._inputJSON) { try { block.input = JSON.parse(block._inputJSON); } catch { throw failure("INVALID_TOOL_ARGUMENTS", "模型服务工具参数不是完整JSON"); } delete block._inputJSON; }
          if (block.type === "thinking") reasoning("complete"); block._stopped = true;
        } else if (type === "message_delta") {
          if (!anthropicMessage) throw failure("INVALID_STREAM", "模型消息增量早于开始事件");
          if (event.delta?.stop_reason != null) finishReason = event.delta.stop_reason;
          usage = usageSnapshot(event.usage, usage);
          if (record(event.delta)) Object.assign(anthropicMessage, boundedOutput(event.delta));
        } else if (type === "message_stop") {
          if (!anthropicMessage || !["end_turn", "stop_sequence", "tool_use", "pause_turn", "refusal"].includes(finishReason)) throw failure("MODEL_INCOMPLETE", "模型消息未确认完成，已保留收到的内容");
          if ([...items.values()].some(block => !block._stopped)) throw failure("INVALID_STREAM", "模型消息结束时仍有未完成内容块");
          for (const call of calls.values()) validateCall(call);
          if (finishReason === "tool_use" && !calls.size || ["end_turn", "stop_sequence", "refusal"].includes(finishReason) && calls.size) throw failure("INVALID_STREAM", "模型工具调用与结束原因不一致");
          paused = finishReason === "pause_turn"; anthropicStopped = true; complete = true; break;
        }
      }
    }
    if (!complete || wireApi === "openai-chat-completions" && !chatDone || wireApi === "anthropic-messages" && !anthropicStopped) throw failure("STREAM_TRUNCATED", "模型流已结束，但未收到完整完成事件");
    reasoning("complete");
    const toolCalls = [...calls.values()].sort((a, b) => a.index - b.index).map(validateCall);
    if (new Set(toolCalls.map(call => call.id)).size !== toolCalls.length) throw failure("INVALID_STREAM", "模型重复使用了工具调用标识");
    let output;
    if (wireApi === "responses") output = responseOutput ?? [...items.entries()].sort(([a], [b]) => a - b).map(([, item]) => item);
    else if (wireApi === "openai-chat-completions") {
      chatAssistant.content = text || null;
      if (toolCalls.length) chatAssistant.tool_calls = toolCalls.map(call => ({ id: call.id, type: "function", function: { name: call.name, arguments: call.argumentsText } }));
      output = chatAssistant;
    } else {
      anthropicMessage.content = [...items.entries()].sort(([a], [b]) => a - b).map(([, block]) => { const { _stopped, _inputJSON, ...value } = block; return value; });
      output = { role: "assistant", content: anthropicMessage.content };
    }
    progress({ kind: "round", status: "complete", finishReason, ...(usage ? { usage } : {}) });
    // Keep per-part text separately: annotated offsets belong to their real
    // provider part, and compatibility native fences can change visible text.
    // No Unicode coordinate conversion or invented marker is performed here.
    const citationParts = []; let citationContextBytes = 0;
    for (const [segmentKey, partText] of segments) {
      const [outputIndex, contentIndex] = segmentKey.split(":").map(Number);
      if (!citations.some(citation => citation.outputIndex === outputIndex && citation.contentIndex === contentIndex)) continue;
      const bytes = byteLength(partText);
      if (citationContextBytes + bytes > 262144) continue;
      citationContextBytes += bytes;
      const item = items.get(outputIndex);
      citationParts.push({ outputIndex, contentIndex, text: partText, ...(item?.id ? { itemId: item.id } : {}), ...(item?.phase ? { phase: item.phase } : {}) });
    }
    return { text, toolCalls: toolCalls.map(({ index, itemId, ...call }) => call), responseId, finishReason, complete, paused,
      textItems: wireApi === "responses" ? (responseOutput ?? [...items.values()]).filter(item => item.type === "message").map(item => ({ id: item.id, phase: item.phase ?? null, text: (item.content ?? []).map(part => part.type === "output_text" ? part.text ?? "" : part.type === "refusal" ? part.refusal ?? "" : "").join("") })) : [],
      usage, citations, citationParts, reasoningSummary, dynamicContent, dynamicContentError, continuation: { wireApi, output: boundedOutput(output) } };
  } catch (error) {
    if (timedOut) throw Object.assign(failure("STREAM_TIMEOUT", "模型回复等待超时，已保留收到的内容"), { timeoutKind });
    if (signal?.aborted) throw signal.reason instanceof Error ? signal.reason : failure("ABORTED", "回复已停止");
    throw error;
  } finally {
    clearTimeout(idleTimer); clearTimeout(totalTimer); signal?.removeEventListener("abort", abort);
    // Ending at a protocol terminal also closes an upstream which kept the
    // HTTP stream open; no later bytes can append to this confirmed round.
    controller.abort();
  }
}

function appendToolResults(body, round, results) {
  if (!record(body) || round?.complete !== true || !record(round.continuation) || !Array.isArray(round.toolCalls) || !Array.isArray(results)) throw failure("INVALID_CONTINUATION", "模型工具回合尚未确认完成");
  const wireApi = round.continuation.wireApi, calls = round.toolCalls;
  if (results.length !== calls.length) throw failure("INVALID_CONTINUATION", "工具结果数量与本回合不一致");
  const resultMap = new Map();
  for (const result of results) {
    const id = result?.id ?? result?.callId ?? result?.toolCallId;
    if (typeof id !== "string" || resultMap.has(id) || !calls.some(call => call.id === id)) throw failure("INVALID_CONTINUATION", "工具结果不属于本回合的唯一调用");
    const value = typeof result.output === "string" ? result.output : JSON.stringify(result.output);
    boundedString(value, LIMITS.argumentBytes, "工具结果"); resultMap.set(id, { output: value, isError: result.isError === true });
  }
  const next = boundedOutput(body);
  if (wireApi === "responses") {
    const input = typeof next.input === "string" ? [{ role: "user", content: next.input }] : next.input;
    if (!Array.isArray(input) || !Array.isArray(round.continuation.output)) throw failure("INVALID_CONTINUATION", "Responses手动上下文无效");
    if (next.previous_response_id != null || next.conversation != null) throw failure("INVALID_CONTINUATION", "不能混合远端会话引用与本机工具上下文");
    next.input = [...input, ...copy(round.continuation.output), ...calls.map(call => ({ type: call.kind === "custom" ? "custom_tool_call_output" : "function_call_output", call_id: call.id, output: resultMap.get(call.id).output }))];
  } else if (wireApi === "openai-chat-completions") {
    if (!Array.isArray(next.messages)) throw failure("INVALID_CONTINUATION", "Chat Completions上下文无效");
    next.messages.push(copy(round.continuation.output), ...calls.map(call => ({ role: "tool", tool_call_id: call.id, content: resultMap.get(call.id).output })));
  } else if (wireApi === "anthropic-messages") {
    if (!Array.isArray(next.messages)) throw failure("INVALID_CONTINUATION", "Anthropic上下文无效");
    next.messages.push(copy(round.continuation.output));
    if (calls.length) next.messages.push({ role: "user", content: calls.map(call => ({ type: "tool_result", tool_use_id: call.id, content: resultMap.get(call.id).output, ...(resultMap.get(call.id).isError ? { is_error: true } : {}) })) });
    else if (!round.paused) throw failure("INVALID_CONTINUATION", "模型没有请求后续工具回合");
  } else throw failure("INVALID_CONTINUATION", "后续回合协议无效");
  return boundedOutput(next);
}

module.exports = { streamModelRound, appendToolResults, LIMITS };
