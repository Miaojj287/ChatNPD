"use strict";

// One model round owns protocol parsing. Callers execute declared tools and
// append their results only after this round has a confirmed terminal event.
const { readSse } = require("./rea-chat-gateway.cjs");
const { isDeepStrictEqual } = require("node:util");
const { createHash } = require("node:crypto");
const { collectDynamicContent, mergeDynamicContent, METADATA_ERROR } = require("./rea-chat-dynamic-content.cjs");
const { modelErrorMessage, readModelError, readModelFailure } = require("./rea-chat-model-errors.cjs");
const { modelReplyContent } = require("./rea-chat-reply-content.cjs");
const { backgroundResponseFrames } = require("./rea-chat-background-response.cjs");
const {adaptModelProtocolRequest}=require("./rea-chat-model-protocol-capabilities.cjs");
const { chatToolCallDeltas, chatToolCallName } = require("./rea-chat-openai-compatible-protocol.cjs");
const { createChatCompletionsContinuation } = require("./rea-chat-openai-compatible-continuation.cjs");
const { readFunctionToolArguments } = require("./rea-chat-tool-input-failure.cjs");
const { modelApiEndpoint, modelApiAuthHeaders } = require("./rea-model-api-request.cjs");
const { FIRST_SEMANTIC_EVENT_TIMEOUT_MS, createStreamDeadline, awaitAbortable, abortableBody, jsonModelResponseFrames } = require("./rea-chat-stream-deadline.cjs");
const { createStreamDiagnostic } = require("./rea-chat-stream-diagnostic.cjs");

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
// Provider thinking text (Chat Completions reasoning_content/reasoning,
// Anthropic thinking, Responses reasoning_text) is shown as the same public
// reasoning-summary record as Responses summaries. Signatures, encrypted and
// redacted reasoning stay private. Per round: the first `head` characters
// stream live; the last `tail` characters are kept and the middle is omitted.
const THINKING = Object.freeze({ head: 10000, tail: 10000, segments: 64 });
const thinkingOmission = count => `\n\n…（模型思考过长，已省略中间 ${count} 字）…\n\n`;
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

async function streamModelRound({ settings, key = "", body, requiredBeta = null, signal, onText, onProgress, onDynamicContent, onReplyContent, onBackgroundTask, onRecoveryCheckpoint, resumeSeed,
  fetchImpl = fetch, totalTimeoutMs = LIMITS.totalTimeoutMs, idleTimeoutMs = LIMITS.idleTimeoutMs, firstSemanticTimeoutMs = FIRST_SEMANTIC_EVENT_TIMEOUT_MS, progressTimeoutMs = 600000 }) {
  const preparedProtocol=adaptModelProtocolRequest(settings,body);body=preparedProtocol.body;
  // Gemini rejects looping $ref tool schemas; other models keep their exact tools.
  if(settings?.wireApi==="openai-chat-completions")body=require("./rea-tool-schema-cycles.cjs").adaptToolSchemasForModel(settings,body).body;
  for(const diagnostic of preparedProtocol.diagnostics.filter(value=>!value.code.endsWith("_CONFIGURED_ONLY")))onProgress?.({kind:"verification",status:"warning",...diagnostic});
  const wireApi = settings?.wireApi;
  const suffix = { responses: "responses", "openai-chat-completions": "chat/completions", "anthropic-messages": "messages" }[wireApi];
  if (!suffix || typeof settings.baseUrl !== "string" || !settings.baseUrl || typeof settings.model !== "string" || !settings.model) {
    throw failure("INVALID_PROVIDER", "请先配置有效的聊天模型连接");
  }
  if (!record(body) || body.model !== settings.model || body.stream !== true) throw failure("INVALID_REQUEST", "聊天模型回合请求无效");
  if(requiredBeta!==null&&(wireApi!=="anthropic-messages"||requiredBeta!==require("./rea-chat-anthropic-canonical.cjs").ANTHROPIC_COMPACTION_BETA))throw failure("INVALID_REQUEST","聊天上下文压缩协议头无效");
  if(wireApi==="anthropic-messages"&&body.messages?.some(message=>Array.isArray(message.content)&&message.content.some(block=>block?.type==="compaction"))&&requiredBeta===null)throw failure("INVALID_REQUEST","签名压缩上下文缺少原协议头，请求未发送");
  if (body.background === true && (wireApi !== "responses" || settings.supportsBackgroundResponses !== true)) throw failure("INVALID_REQUEST", "当前模型未启用聊天后台任务");
  if (typeof key !== "string" || key.length > 8192 || /[\r\n\0]/.test(key)) throw failure("INVALID_PROVIDER", "模型连接凭据格式无效");
  if (![totalTimeoutMs, idleTimeoutMs, firstSemanticTimeoutMs, progressTimeoutMs].every(n => Number.isSafeInteger(n) && n >= 1000 && n <= 1800000)) throw failure("INVALID_REQUEST", "模型流截止设置无效");
  const requestText = JSON.stringify(body);
  if (byteLength(requestText) > LIMITS.outputBytes) throw failure("REQUEST_LIMIT", "聊天上下文超过回合请求大小限制");
  const streamDiagnostic = createStreamDiagnostic({ wireApi, body, resume: Boolean(resumeSeed), requestBytes: byteLength(requestText) });
  const controller = new AbortController();
  const initialTransport = body.background === true ? new AbortController() : null;
  const abort = () => controller.abort(signal?.reason ?? failure("ABORTED", "回复已停止"));
  if (signal?.aborted) abort(); else signal?.addEventListener("abort", abort, { once: true });
  let timedOut = false, timeoutKind;
  const deadline = createStreamDeadline({ controller, totalTimeoutMs, idleTimeoutMs, firstSemanticTimeoutMs, progressTimeoutMs,
    onTimeout: (kind, diagnostic) => {
      if (kind === "idle" && initialTransport) {
        initialTransport.abort(failure("STREAM_IDLE_INTERRUPTED", "服务流暂时没有响应，继续核对原任务"));
        return true;
      }
      timedOut = true; timeoutKind = kind;
      try { onProgress?.({ kind: "stream_diagnostic", status: "timeout", timeoutKind: kind, diagnostic: diagnosticSnapshot(false, undefined, diagnostic) }); } catch { /* Preserve the deadline even if a progress observer fails. */ }
      return false;
    } });
  const markProgress = (type = "other") => { streamDiagnostic.semantic(type); deadline.semantic(); };
  // Background polling reports real state/cursor changes below. Transport
  // heartbeats cannot extend the semantic idle deadline.
  const resetIdle = () => {};

  let text = "", textBytes = 0, responseId = null, usage = null, finishReason = null, complete = false, paused = false;
  function updateUsage(value) {
    const next = usageSnapshot(value, usage);
    if (!isDeepStrictEqual(next, usage) && next && Object.values(next).some(value => Number.isSafeInteger(value) && value > 0
      || record(value) && Object.values(value).some(number => Number.isSafeInteger(number) && number > 0))) markProgress("usage");
    usage = next;
  }
  let backgroundCursor = resumeSeed?.cursor ?? null;
  let dynamicContent = null, dynamicContentError, reasoningSummary = "", summaryBytes = 0, reasoningActive = false;
  const segments = new Map(), summarySegments = new Map(), items = new Map(), calls = new Map(), citations = [], citationKeys = new Set(), readyCalls = new Set(), argumentFailureCalls = new Set();
  // Public model thinking and reasoning timing for this round. Segment keys
  // are wire-local ("chat", "a:<block>", "r:<item>"); `order` and times let the
  // renderer interleave thinking with tool activity.
  const thinkingSegments = new Map(), summaryTimes = new Map(), reasoningSpans = [];
  let thinkingLive = 0, thinkingChars = 0, thinkingOrder = 0, chatThinkingField = null;
  function thinkingDelta(key, outputIndex, providerType, delta) {
    if (typeof delta !== "string" || !delta || delta.includes("\0")) return;
    let segment = thinkingSegments.get(key);
    if (!segment) {
      if (thinkingSegments.size >= THINKING.segments) return;
      segment = { key, outputIndex, providerType, order: thinkingOrder++, text: "", tail: "", omitted: 0, startedAt: Date.now(), endedAt: null, closed: false };
      thinkingSegments.set(key, segment);
    }
    segment.closed = false; segment.endedAt = null;
    const chars = Array.from(delta);
    const liveCount = segment.tail || segment.omitted ? 0 : Math.min(Math.max(0, THINKING.head - thinkingLive), chars.length);
    const live = liveCount ? chars.slice(0, liveCount).join("") : "";
    if (live) { segment.text += live; thinkingLive += liveCount; thinkingChars += liveCount; }
    if (liveCount < chars.length) {
      const tail = Array.from(segment.tail + chars.slice(liveCount).join(""));
      if (tail.length > THINKING.tail) { segment.omitted += tail.length - THINKING.tail; segment.tail = tail.slice(-THINKING.tail).join(""); }
      else segment.tail = tail.join("");
    }
    reasoning("in_progress");
    if (live) progress({ kind: "reasoning", status: "in_progress", summary: live, summaryMode: "delta", source: "model-thinking" });
  }
  function closeThinking(key) {
    for (const segment of thinkingSegments.values()) {
      if (segment.closed || key != null && segment.key !== key) continue;
      const rest = segment.omitted ? thinkingOmission(segment.omitted) + segment.tail : segment.tail;
      segment.tail = ""; segment.omitted = 0; segment.closed = true; segment.endedAt = Date.now();
      if (rest) { segment.text += rest; thinkingChars += rest.length; progress({ kind: "reasoning", status: "in_progress", summary: rest, summaryMode: "delta", source: "model-thinking" }); }
    }
  }
  const thinkingPart = value => ({ contentIndex: 0, kind: "summary", text: value, textCodeUnits: value.length, textSha256: createHash("sha256").update(value).digest("hex"), excerpt: false });
  function withReasoningRecords(content, status) {
    // Responses summaries keep their item; only timing is added. Provider
    // thinking is kept beside items so per-round item contracts stay intact.
    for (const item of content.items) {
      if (item.kind !== "reasoning-summary") continue;
      const time = summaryTimes.get(item.outputIndex);
      if (time) { item.startedAt = time.startedAt; if (time.endedAt != null) item.endedAt = time.endedAt; }
    }
    const summarized = new Set(content.items.filter(item => item.kind === "reasoning-summary" && item.parts?.length).map(item => item.outputIndex));
    const thinking = [...thinkingSegments.values()].filter(segment => segment.text && !(segment.key.startsWith("r:") && summarized.has(segment.outputIndex)))
      .sort((a, b) => a.order - b.order).map(segment => ({ outputIndex: segment.outputIndex, kind: "reasoning-summary", source: "model-thinking",
        providerType: segment.providerType, providerItemId: segment.key, order: segment.order, startedAt: segment.startedAt,
        ...(segment.endedAt != null ? { endedAt: segment.endedAt } : {}),
        status: status ?? (segment.closed || complete ? "complete" : "streaming"), parts: [thinkingPart(segment.text)] }));
    const spans = reasoningSpans.map(span => ({ startedAt: span.startedAt, ...(span.endedAt != null ? { endedAt: span.endedAt } : {}) }));
    return { ...content, ...(thinking.length ? { thinking } : {}), ...(spans.length ? { reasoningSpans: spans } : {}) };
  }
  function diagnosticSnapshot(completionConfirmed = false, transportStage, timing = deadline.snapshot()) {
    return streamDiagnostic.snapshot({ timing, calls, readyCalls, textBytes, summaryBytes, completionConfirmed, transportStage });
  }
  function publishDiagnostic(status, extra = {}, completionConfirmed = false) {
    const diagnostic = diagnosticSnapshot(completionConfirmed, extra.transportStage);
    try { onProgress?.({ kind: "stream_diagnostic", status, ...extra, diagnostic }); } catch { /* Diagnostics cannot replace stream outcomes. */ }
    return diagnostic;
  }
  const declarations = declaredTools(body, wireApi);
  const dsmlGuard = require("./rea-chat-dsml-guard.cjs").createDsmlGuard(wireApi === "openai-chat-completions");
  const chatProtocol = wireApi === "openai-chat-completions" ? require("./rea-chat-protocol-guard.cjs").createChatProtocolGuard({ maxTextBytes: LIMITS.textBytes, maxArgumentBytes: LIMITS.argumentBytes, maxCalls: LIMITS.calls }) : null;
  const chatContinuation = wireApi === "openai-chat-completions" ? createChatCompletionsContinuation() : null;
  let rawCombinedText = "", rawTextBytes = 0;
  let chatAssistant = { role: "assistant", content: null }, anthropicMessage = null, responseOutput = null;
  if (resumeSeed) {
    if (wireApi !== "responses" || body.background !== true || resumeSeed.version !== 1 || resumeSeed.complete
      || typeof resumeSeed.responseId !== "string" || !/^[A-Za-z0-9_-]{1,512}$/.test(resumeSeed.responseId)) throw failure("INVALID_RECOVERY", "服务任务恢复状态无效");
    responseId = resumeSeed.responseId;
    text = boundedString(resumeSeed.text, LIMITS.textBytes, "已保存回复"); textBytes = byteLength(text);
    reasoningSummary = boundedString(resumeSeed.reasoningSummary ?? "", LIMITS.summaryBytes, "已保存公开摘要"); summaryBytes = byteLength(reasoningSummary);
    for (const [key, value] of resumeSeed.segments ?? []) {
      if (!/^\d+:\d+$/.test(key)) throw failure("INVALID_RECOVERY", "已保存内容块编号无效");
      segments.set(key, boundedString(value, LIMITS.textBytes, "已保存内容块"));
    }
    if ([...segments.entries()].sort(([a],[b])=>a.localeCompare(b,"en",{numeric:true})).map(([,value])=>value).join("") !== text) throw failure("INVALID_RECOVERY", "已保存回复与内容块不一致");
    for (const [key, value] of resumeSeed.summarySegments ?? []) summarySegments.set(key, boundedString(value, LIMITS.summaryBytes, "公开摘要块"));
    for (const [index, value] of resumeSeed.items ?? []) items.set(checkedIndex(index), boundedOutput(value));
    for (const [index, value] of resumeSeed.calls ?? []) {
      checkedIndex(index);
      const call = boundedOutput(value);
      // Older checkpoints predate the snapshot/delta distinction; retained
      // nonempty arguments are already streamed content, not a new snapshot.
      if (call.argumentsDeltaStarted === undefined && call.argumentsText) call.argumentsDeltaStarted = true;
      calls.set(index, call);
    }
    for (const citation of resumeSeed.citations ?? []) { citations.push(boundedOutput(citation)); citationKeys.add(JSON.stringify(citation)); }
    if (segments.size > LIMITS.outputItems || summarySegments.size > LIMITS.outputItems || calls.size > LIMITS.calls || citations.length > LIMITS.citations) throw failure("INVALID_RECOVERY", "已保存服务内容超过限制");
    dynamicContent = resumeSeed.dynamicContent ?? null; dynamicContentError = resumeSeed.dynamicContentError;
    usage = usageSnapshot(resumeSeed.usage); reasoningActive = resumeSeed.reasoningActive === true;
    // Public thinking and its timing, as the foreground stream keeps them
    // (same head/tail cap). Older checkpoints have none; nothing is invented.
    const savedThinking = record(resumeSeed.thinking) ? resumeSeed.thinking : null;
    if (savedThinking) {
      const time = value => Number.isSafeInteger(value) && value >= 0 ? value : null;
      for (const value of (Array.isArray(savedThinking.segments) ? savedThinking.segments : []).slice(0, THINKING.segments)) {
        if (!record(value) || typeof value.key !== "string" || !/^(?:chat|a:\d+|r:\d+)$/.test(value.key) || thinkingSegments.has(value.key)) throw failure("INVALID_RECOVERY", "已保存思考记录无效");
        const segment = { key: value.key, outputIndex: checkedIndex(value.outputIndex), providerType: boundedString(value.providerType ?? "", 64, "思考类型"),
          order: Number.isSafeInteger(value.order) && value.order >= 0 ? value.order : thinkingSegments.size,
          text: boundedString(value.text ?? "", LIMITS.textBytes, "已保存思考"), tail: boundedString(value.tail ?? "", LIMITS.textBytes, "已保存思考"),
          omitted: Number.isSafeInteger(value.omitted) && value.omitted >= 0 ? value.omitted : 0,
          startedAt: time(value.startedAt) ?? Date.now(), endedAt: time(value.endedAt), closed: value.closed === true };
        if (Array.from(segment.text).length + Array.from(segment.tail).length > THINKING.head + THINKING.tail + 200) throw failure("INVALID_RECOVERY", "已保存思考超过保留上限");
        thinkingSegments.set(segment.key, segment); thinkingChars += segment.text.length; thinkingOrder = Math.max(thinkingOrder, segment.order + 1);
      }
      thinkingLive = Math.min(THINKING.head, Number.isSafeInteger(savedThinking.live) && savedThinking.live >= 0 ? savedThinking.live : 0);
      for (const [index, value] of (Array.isArray(savedThinking.summaryTimes) ? savedThinking.summaryTimes : []).slice(0, LIMITS.outputItems))
        if (record(value) && time(value.startedAt) != null) summaryTimes.set(checkedIndex(index), { startedAt: value.startedAt, endedAt: time(value.endedAt) });
      for (const span of (Array.isArray(savedThinking.reasoningSpans) ? savedThinking.reasoningSpans : []).slice(0, 256))
        if (record(span) && time(span.startedAt) != null) reasoningSpans.push({ startedAt: span.startedAt, endedAt: time(span.endedAt) });
    }
  }
  rawCombinedText = text; rawTextBytes = textBytes;
  const publishRecoveryCheckpoint = () => {
    if (body.background !== true || !responseId) return;
    onRecoveryCheckpoint?.({ version: 1, responseId, complete, cursor: backgroundCursor, text, reasoningSummary, reasoningActive,
      segments: [...segments], summarySegments: [...summarySegments], items: [...items], calls: [...calls], citations,
      dynamicContent, dynamicContentError, usage,
      thinking: { segments: [...thinkingSegments.values()].map(segment => ({ ...segment })), live: thinkingLive,
        summaryTimes: [...summaryTimes].map(([index, value]) => [index, { ...value }]), reasoningSpans: reasoningSpans.map(span => ({ ...span })) } });
  };
  let lastContentBytes = 0, lastThinkingChars = 0, lastContentShape = "";
  const publishReplyContent = (force = false, status) => {
    if (typeof onReplyContent !== "function") return;
    const shape = `${items.size}:${calls.size}:${complete}:${[...thinkingSegments.values()].filter(segment => segment.closed).length}:${reasoningSpans.length}`;
    // Thinking is a live preview: refresh it at a finer step than answer text.
    if (!force && shape === lastContentShape && textBytes + summaryBytes - lastContentBytes < 4096 && thinkingChars - lastThinkingChars < 512) return;
    lastContentBytes = textBytes + summaryBytes; lastThinkingChars = thinkingChars; lastContentShape = shape;
    // Chat Completions text may contain a malformed internal tool envelope.
    // Publish only the already-filtered text, including on error snapshots.
    const publishedSegments = wireApi === "openai-chat-completions" ? new Map([["0:0", text]]) : segments;
    onReplyContent({ ...withReasoningRecords(modelReplyContent({ wireApi, items, segments: publishedSegments, summarySegments, calls, responseId, complete, status }), status),
      streamDiagnostic: diagnosticSnapshot(complete && status == null) });
  };
  const progress = data => onProgress?.({ type: data.kind, ...data });
  const reasoning = status => {
    if (status === "in_progress" && !reasoningActive) { reasoningActive = true; if (reasoningSpans.length < 256) reasoningSpans.push({ startedAt: Date.now(), endedAt: null }); progress({ kind: "reasoning", status }); }
    else if (status === "complete" && reasoningActive) {
      reasoningActive = false; const span = reasoningSpans.at(-1); if (span && span.endedAt == null) span.endedAt = Date.now();
      progress({ kind: "reasoning", status });
    }
    if (status === "complete") closeThinking();
  };
  function pushText(delta, metadata) {
    boundedString(delta, LIMITS.textBytes, "回复文本");
    if (!delta) return;
    markProgress("text"); textBytes += byteLength(delta);
    if (textBytes > LIMITS.textBytes) throw failure("STREAM_LIMIT", "模型回复超过长度限制");
    reasoning("complete"); text += delta; onText?.(delta, metadata);
  }
  function reconcileText(key, value, final = false) {
    const prior = segments.get(key) ?? "";
    const next = final ? boundedString(value, LIMITS.textBytes, "回复文本") : prior + boundedString(value, LIMITS.textBytes, "回复文本");
    if (final && !next.startsWith(prior)) throw failure("STREAM_TEXT_CHANGED", "模型终态文本与已接收的流式内容不一致，已保留收到的内容");
    segments.set(key, next);
    const combined = [...segments.entries()].sort(([a], [b]) => a.localeCompare(b, "en", { numeric: true })).map(([, v]) => v).join("");
    if (!combined.startsWith(rawCombinedText)) throw failure("STREAM_TEXT_CHANGED", "模型流式内容顺序发生变化，已保留收到的内容");
    const delta = combined.slice(rawCombinedText.length); rawCombinedText = combined;
    rawTextBytes += byteLength(delta); if (rawTextBytes > LIMITS.textBytes) throw failure("STREAM_LIMIT", "模型回复超过长度限制");
    const item = items.get(Number(key.split(":")[0]));
    const metadata = { phase: item?.phase ?? null, itemId: item?.id ?? null };
    try { pushText(dsmlGuard.push(delta), metadata); }
    catch (error) { if (typeof error.safePrefix === "string") pushText(error.safePrefix, metadata); throw error; }
  }
  function reconcileSummary(key, value, final = false) {
    boundedString(value, LIMITS.summaryBytes, "思考摘要");
    const prior = summarySegments.get(key) ?? "", next = final ? value : prior + value;
    if (final && !next.startsWith(prior)) throw failure("INVALID_STREAM", "模型公开思考摘要终态与流内容不一致");
    summarySegments.set(key, next);
    const combined = [...summarySegments.entries()].sort(([a], [b]) => a.localeCompare(b, "en", { numeric: true })).map(([, v]) => v).join("");
    if (!combined.startsWith(reasoningSummary)) throw failure("INVALID_STREAM", "模型公开思考摘要顺序发生变化");
    const delta = combined.slice(reasoningSummary.length); if (!delta) return;
    markProgress("reasoning-summary"); summaryBytes += byteLength(delta); if (summaryBytes > LIMITS.summaryBytes) throw failure("STREAM_LIMIT", "公开思考摘要超过长度限制");
    const summaryIndex = Number(key.split(":")[0]), summaryTime = summaryTimes.get(summaryIndex);
    if (summaryTime) summaryTime.endedAt = Date.now(); else if (summaryTimes.size < LIMITS.outputItems) summaryTimes.set(summaryIndex, { startedAt: Date.now(), endedAt: Date.now() });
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
    markProgress("citation");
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
      if (call[field] !== value) markProgress("tool-identity");
      call[field] = value;
    }
  }
  function toolProgress(call, status) {
    if (!call.id || !call.name) return;
    progress({ kind: "tool_call", id: call.id, name: call.name, status, argumentBytes: byteLength(call.argumentsText) });
  }
  function argumentsDelta(call, value, final = false) {
    boundedString(value, LIMITS.argumentBytes, "工具参数");
    if (final && !value.startsWith(call.argumentsText)) {
      // Responses-compatible gateways may serialize the final JSON again
      // (whitespace, key order, or escapes). Compare complete object values,
      // never accept a changed argument or apply this to custom-tool text.
      let equivalent = false, finalObject = false;
      if (call.kind === "function") {
        let next = null;
        try { next = JSON.parse(value); finalObject = record(next); } catch { /* A malformed final snapshot keeps the strict check. */ }
        try { const prior = JSON.parse(call.argumentsText); equivalent = finalObject && record(prior) && isDeepStrictEqual(prior, next); }
        catch { /* Streamed text may be partial; the complete final object below is authoritative. */ }
      }
      // A complete final JSON object is the provider's terminal argument
      // value, as in the original client. Replayed context uses this value.
      if (!equivalent && !finalObject) throw failure("INVALID_STREAM", "模型工具终态参数与流内容不一致");
      if (!equivalent) progress({ kind: "verification", status: "warning", code: "MODEL_TOOL_ARGUMENTS_FINAL_SNAPSHOT", message: "模型工具终态参数与流式内容不同，已采用完整终态JSON" });
    }
    // An item-added snapshot is not a streamed prefix. Some gateways send
    // `{}` (or a populated snapshot) before emitting the complete JSON deltas.
    if (wireApi === "responses" && !final && !call.argumentsDeltaStarted) {
      call.argumentsText = "";
      call.argumentsDeltaStarted = true;
    }
    if (value && (!final || value !== call.argumentsText)) markProgress("tool-arguments");
    call.argumentsText = final ? value : call.argumentsText + value;
    if (byteLength(call.argumentsText) > LIMITS.argumentBytes) throw failure("STREAM_LIMIT", "模型工具参数超过大小限制");
    toolProgress(call, "generating");
  }
  function validateCall(call) {
    if (!call.id || !call.name) throw failure("INVALID_STREAM", "模型工具调用缺少标识或名称");
    const declaration = declarations.get(call.name);
    if (declaration !== call.kind) {
      // Return a same-ID not-executed error to the model (original client
      // behavior) instead of discarding the received reply. Responses replays
      // the raw item (function or custom); Anthropic replays tool_use.input,
      // so an undeclared Anthropic call keeps its own complete JSON object.
      let replayInput;
      if (wireApi === "anthropic-messages") {
        try { replayInput = JSON.parse(call.argumentsText || "{}"); } catch { /* replay needs the model's own object */ }
        if (call.kind !== "function" || !record(replayInput)) throw failure("UNDECLARED_TOOL", "模型调用了本次未声明的工具");
      } else if (!(wireApi === "responses" || wireApi === "openai-chat-completions" && call.kind === "function")) throw failure("UNDECLARED_TOOL", "模型调用了本次未声明的工具");
      const available = [...declarations.keys()].filter(name => typeof name === "string").slice(0, 64);
      call.arguments = null;
      if (replayInput) call.replayInput = replayInput;
      call.undeclaredTool = Object.freeze({ code: "UNDECLARED_TOOL", notExecuted: true,
        message: `工具未声明，未执行：${call.name.slice(0, 256)}。可用工具: ${available.length ? available.join(", ") : "无"}` });
      if (!argumentFailureCalls.has(call.id)) {
        argumentFailureCalls.add(call.id);
        progress({ kind: "tool_call", id: call.id, name: call.name, status: "error", argumentBytes: byteLength(call.argumentsText),
          code: "UNDECLARED_TOOL", detail: call.undeclaredTool.message, notExecuted: true });
      }
      return call;
    }
    if (call.kind === "custom") call.arguments = { input: call.argumentsText };
    else {
      const parsed = readFunctionToolArguments(call.argumentsText);
      call.arguments = parsed.arguments;
      if (parsed.invalidArguments) {
        // These protocols replay the original argument string. Anthropic's
        // typed input cannot replay invalid JSON without inventing an object.
        if (!["openai-chat-completions", "responses"].includes(wireApi)) throw failure(parsed.invalidArguments.code, parsed.invalidArguments.message);
        call.invalidArguments = parsed.invalidArguments;
        if (!argumentFailureCalls.has(call.id)) {
          argumentFailureCalls.add(call.id);
          progress({ kind: "tool_call", id: call.id, name: call.name, status: "error", argumentBytes: byteLength(call.argumentsText),
            code: parsed.invalidArguments.code, detail: parsed.invalidArguments.message, notExecuted: true });
        }
        return call;
      }
      delete call.invalidArguments;
    }
    if (!readyCalls.has(call.id)) { readyCalls.add(call.id); toolProgress(call, "ready"); }
    return call;
  }
  function readResponseItem(index, value, final) {
    checkedIndex(index); if (!record(value) || typeof value.type !== "string") throw failure("INVALID_STREAM", "模型输出项目无效");
    const previous = items.get(index);
    if (previous && (previous.type !== value.type || previous.id != null && value.id !== previous.id)) throw failure("STREAM_ITEM_CHANGED", "服务回合的输出项身份发生变化，当前内容保留");
    items.set(index, boundedOutput(value));
    if (["function_call", "custom_tool_call"].includes(value.type)) {
      const kind = value.type === "custom_tool_call" ? "custom" : "function", call = ensureCall(index, kind);
      const name = value.namespace ? `${value.namespace}.${value.name}` : value.name;
      assignIdentity(call, value.call_id, name, value.id);
      const input = kind === "custom" ? value.input : value.arguments;
      if (typeof input === "string" && (final || !call.argumentsDeltaStarted)) argumentsDelta(call, input, true);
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
      // Provider raw reasoning text (for example DeepSeek/百炼 Responses) is
      // public model thinking; encrypted_content remains in the continuation.
      if (final && !(value.summary ?? []).length && !thinkingSegments.get(`r:${index}`)?.text) {
        const raw = (Array.isArray(value.content) ? value.content : []).filter(part => part?.type === "reasoning_text" && typeof part.text === "string").map(part => part.text).join("\n\n");
        if (raw) thinkingDelta(`r:${index}`, index, "reasoning_text", raw);
      }
      if (final) { closeThinking(`r:${index}`); reasoning("complete"); }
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
      if (next && JSON.stringify(next) !== JSON.stringify(dynamicContent)) markProgress("dynamic-content");
      dynamicContent = next; dynamicContentError = error; onDynamicContent?.({ dynamicContent, dynamicContentError });
    }
  }

  try {
    if (controller.signal.aborted) throw controller.signal.reason;
    const url = modelApiEndpoint(settings);
    const fetchOptions = {
      method: resumeSeed ? "GET" : "POST", headers: { "content-type": "application/json", accept: resumeSeed ? "application/json" : "text/event-stream", ...modelApiAuthHeaders(wireApi, key, { requiredBeta }) },
      ...(resumeSeed ? {} : { body: requestText }), signal: initialTransport ? AbortSignal.any([controller.signal, initialTransport.signal]) : controller.signal, redirect: "error",
    };
    streamDiagnostic.requestAttempted(); publishDiagnostic("request");
    const response = await awaitAbortable(fetchImpl(resumeSeed ? `${url}/${encodeURIComponent(resumeSeed.responseId)}` : url, fetchOptions), controller.signal, late => { try { Promise.resolve(late.body?.cancel?.(controller.signal.reason)).catch(() => {}); } catch {} });
    deadline.headers();
    if (!response.ok) { const modelFailure=await awaitAbortable(readModelFailure(response,{key,baseUrl:settings.baseUrl}),controller.signal);throw Object.assign(failure("MODEL_HTTP",modelFailure.message),{httpStatus:modelFailure.httpStatus,modelFailure}); }
    const responseType = response.headers.get("content-type")?.toLowerCase() ?? "";
    const isJSON = responseType.includes("application/json") || /application\/[a-z0-9.+-]+\+json\b/.test(responseType);
    if (!response.body || !responseType.includes("text/event-stream") && !isJSON) throw failure("NOT_STREAMING", "模型连接未返回可确认的回复协议");
    async function* monitored() { for await (const bytes of abortableBody(response.body, controller.signal)) { deadline.transport(bytes.byteLength); if (controller.signal.aborted) throw controller.signal.reason; yield bytes; } streamDiagnostic.bodyEOF(); }
    let chatFinished = false, chatDone = false, anthropicStopped = false;
    let lastBackgroundProgress = null, terminalBreak = false;
    const frames = body.background === true ? backgroundResponseFrames({ response,
      url, key, signal: controller.signal, resetIdle, fetchImpl, resume: resumeSeed,
      onTask: value => {
        const state = JSON.stringify({ responseId: value.responseId, status: value.status, cursor: value.cursor ?? null });
        if (state !== lastBackgroundProgress) { lastBackgroundProgress = state; markProgress("background-task"); }
        if (Number.isSafeInteger(value.cursor) && value.cursor >= 0) backgroundCursor = value.cursor;
        onBackgroundTask?.(value);
        progress({ kind: "provider_tool", id: `response:${value.responseId}`, name: "background_response", label: "服务后台回复",
          status: value.status === "completed" ? "complete" : ["failed", "cancelled", "incomplete"].includes(value.status) ? "error" : "in_progress",
          detail: value.cancelConfirmed === false ? value.serviceEndedConfirmed ? "服务任务已经结束，未确认为取消" : "取消尚未被服务确认" : value.status === "queued" ? "服务正在排队" : value.polling ? "正在读取同一服务任务" : "服务正在生成回复" });
      } }) : isJSON ? jsonModelResponseFrames(monitored(), wireApi, LIMITS.outputBytes) : readSse(monitored());
    for await (const frame of abortableBody(frames, controller.signal)) {
      if (controller.signal.aborted) throw controller.signal.reason;
      deadline.frame();
      if (frame.data === "[DONE]") {
        streamDiagnostic.done(isJSON ? "json-adapter" : "stream");
        if (wireApi !== "openai-chat-completions") throw failure("INVALID_STREAM", "模型流结束标记与协议不匹配");
        chatDone = true; complete = chatFinished; terminalBreak = true; break;
      }
      let event; try { event = JSON.parse(frame.data); } catch { throw failure("INVALID_STREAM", "模型返回了无效流事件"); }
      if (!record(event)) throw failure("INVALID_STREAM", "模型返回了无效流事件");
      const type = typeof event.type === "string" ? event.type : frame.event;
      if (event.error || ["error", "response.failed", "response.error"].includes(type)) throw failure("MODEL_STREAM_ERROR", modelErrorMessage(event, { key, baseUrl: settings.baseUrl }) + "；已收到的内容保留");
      const terminal = wireApi === "responses" ? type === "response.completed" : wireApi === "openai-chat-completions" ? event.choices?.some(c => c.index === 0 && c.finish_reason != null) : type === "message_stop";
      collectMetadata(event, terminal);
      if (wireApi === "responses") {
        if (typeof event.response?.id === "string") responseId = boundedString(event.response.id, 512, "回合标识", false);
        updateUsage(event.response?.usage);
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
        } else if (type?.startsWith("response.reasoning") && !type.includes("summary")) {
          const reasoningIndex = checkedIndex(event.output_index ?? 0);
          if (type.endsWith(".delta") && typeof event.delta === "string" && event.delta) {
            boundedString(event.delta, LIMITS.textBytes, "私有思考增量"); markProgress("private-reasoning");
            if (type === "response.reasoning_text.delta" && !summaryTimes.has(reasoningIndex)) thinkingDelta(`r:${reasoningIndex}`, reasoningIndex, "reasoning_text", event.delta);
          } else if (type === "response.reasoning_text.done" && typeof event.text === "string" && !thinkingSegments.get(`r:${reasoningIndex}`)?.text && !summaryTimes.has(reasoningIndex)) {
            thinkingDelta(`r:${reasoningIndex}`, reasoningIndex, "reasoning_text", event.text);
          }
          if (type.endsWith(".done")) closeThinking(`r:${reasoningIndex}`);
          reasoning(type.endsWith(".done") ? "complete" : "in_progress");
        }
        else if (type === "response.output_text.annotation.added") addCitation(event.annotation, { outputIndex: event.output_index, contentIndex: event.content_index, annotationIndex: event.annotation_index, itemId: event.item_id, phase: items.get(event.output_index)?.phase });
        else if (/^response\.(web_search_call|file_search_call|code_interpreter_call|mcp_call)\./.test(type ?? "")) {
          progress({ kind: "provider_tool", id: event.item_id ?? `provider-tool-${event.output_index ?? 0}`, name: type.split(".")[1], status: type.endsWith(".completed") ? "complete" : "in_progress" });
        } else if (type === "response.incomplete") {
          streamDiagnostic.finish("incomplete", type);
          const reason = event.response?.incomplete_details?.reason ?? null;
          throw Object.assign(failure("MODEL_INCOMPLETE", "模型回复未完成，已保留收到的内容"), { finishReason: reason, outputBudgetExhausted: reason === "max_output_tokens", visibleOutput: text.length > 0 || calls.size > 0 });
        } else if (type === "response.completed") {
          streamDiagnostic.finish("completed", type);
          if (event.response?.status !== "completed" || !Array.isArray(event.response.output) || event.response.output.length > LIMITS.outputItems) throw failure("MODEL_INCOMPLETE", "模型回合未确认完成");
          responseOutput = boundedOutput(event.response.output);
          responseOutput.forEach((item, index) => readResponseItem(index, item, true));
          const finalCalls = responseOutput.filter(item => ["function_call", "custom_tool_call"].includes(item.type));
          const finalText = responseOutput.filter(item => item.type === "message").flatMap(item => item.content ?? []).map(part => part.type === "output_text" ? part.text ?? "" : part.type === "refusal" ? part.refusal ?? "" : "").join("");
          if (finalCalls.length !== calls.size || finalCalls.some(item => ![...calls.values()].some(call => call.id === item.call_id)) || finalText !== text) {
            throw failure("STREAM_OUTPUT_CHANGED", "模型回合终态与已接收的内容不一致，工具未执行");
          }
          complete = true; finishReason = "completed"; terminalBreak = true; break;
        }
      } else if (wireApi === "openai-chat-completions") {
        const packet = chatProtocol.read(event, { calls });
        if (packet.responseId !== null) responseId = packet.responseId;
        updateUsage(event.usage);
        const choice = packet.choice;
        if (!choice) continue;
        const delta = choice.delta;
        if (chatFinished && (delta.content || delta.tool_calls?.length)) throw failure("INVALID_STREAM", "模型在完成标记后继续生成内容");
        const priorThinking = { reasoning_content: chatAssistant.reasoning_content ?? "", reasoning: chatAssistant.reasoning ?? "" };
        const reasoningChanges = chatProtocol.mergeReasoning(delta, choice.message, chatAssistant);
        if (reasoningChanges.length) {
          reasoning("in_progress");
          if (reasoningChanges.some(value => value.changed && value.bytes > 0)) markProgress("private-reasoning");
          // Providers may mirror one text in both fields; show the first one.
          for (const change of reasoningChanges) {
            if (!change.changed || typeof chatAssistant[change.field] !== "string") continue;
            chatThinkingField ??= change.field;
            if (change.field === chatThinkingField) thinkingDelta("chat", 0, change.field, chatAssistant[change.field].slice(priorThinking[change.field].length));
          }
        }
        if (delta.tool_calls?.length || choice.message?.tool_calls?.length) closeThinking("chat");
        // Thinking in the same chunk precedes its answer text.
        if (delta.content != null) reconcileText("0:0", delta.content);
        if (delta.refusal != null) reconcileText("0:0", delta.refusal);
        for (const [annotationIndex, citation] of (delta.annotations ?? []).entries()) addCitation(citation, { outputIndex: 0, contentIndex: 0, annotationIndex });
        for (const rawTool of delta.tool_calls ?? []) {
          const [tool] = chatToolCallDeltas([rawTool]);
          const call = ensureCall(tool.index, "function");
          if (tool.id !== undefined) assignIdentity(call, tool.id);
          if (tool.name !== undefined) {
            const nextName = chatToolCallName(call.name, tool.name, declarations);
            if (nextName !== call.name) markProgress("tool-identity"); call.name = nextName;
          }
          if (call.name.length > 256) throw failure("INVALID_STREAM", "模型工具名称超过限制");
          if (tool.argumentsText !== undefined) argumentsDelta(call, tool.argumentsText);
          chatContinuation.observe(call, rawTool);
          toolProgress(call, "generating");
        }
        if (record(choice.message)) {
          if (typeof choice.message.content === "string") reconcileText("0:0", choice.message.content, true);
          for (const [annotationIndex, citation] of (choice.message.annotations ?? []).entries()) addCitation(citation, { outputIndex: 0, contentIndex: 0, annotationIndex });
          for (const tool of choice.message.tool_calls ?? []) {
            const call = ensureCall(tool.index, "function"); assignIdentity(call, tool.id, tool.function?.name); argumentsDelta(call, tool.function?.arguments, true);
            chatContinuation.observe(call, tool, { snapshot: true });
          }
        }
        if (choice.finish_reason != null) {
          streamDiagnostic.finish(choice.finish_reason, "chat-finish");
          if (chatFinished && finishReason !== choice.finish_reason) throw failure("INVALID_STREAM", "模型回合结束原因发生变化");
          finishReason = choice.finish_reason;
          if (!["stop", "tool_calls"].includes(finishReason)) throw Object.assign(failure("MODEL_INCOMPLETE", "模型回复未完成，已保留收到的内容"), { finishReason, outputBudgetExhausted: finishReason === "length", visibleOutput: text.length > 0 || calls.size > 0 });
          chatFinished = true; for (const call of calls.values()) validateCall(call);
          if (finishReason === "tool_calls" && !calls.size || finishReason === "stop" && calls.size) throw failure("INVALID_STREAM", "模型工具调用与结束原因不一致");
        }
      } else {
        if (type === "message_start") {
          if (anthropicMessage || event.message?.role !== "assistant" || !Array.isArray(event.message.content)) throw failure("INVALID_STREAM", "模型消息开始事件无效");
          anthropicMessage = boundedOutput(event.message);
          responseId = boundedString(event.message.id, 512, "回合标识", false); updateUsage(event.message.usage);
          for (const [index, block] of event.message.content.entries()) items.set(index, block);
        } else if (type === "content_block_start") {
          if (!anthropicMessage || items.has(event.index) || !record(event.content_block)) throw failure("INVALID_STREAM", "模型内容块开始事件无效");
          const index = checkedIndex(event.index), block = boundedOutput(event.content_block); items.set(index, block);
          if (block.type === "text") { if (typeof block.text === "string") reconcileText(`${index}:0`, block.text, true); for (const [annotationIndex, citation] of (block.citations ?? []).entries()) addCitation(citation, { outputIndex: index, contentIndex: 0, annotationIndex }); }
          else if (block.type === "tool_use") {
            const call = ensureCall(index, "function"); assignIdentity(call, block.id, block.name);
            if (record(block.input) && Object.keys(block.input).length) call.argumentsText = JSON.stringify(block.input);
            toolProgress(call, "generating");
          } else if (["thinking", "redacted_thinking"].includes(block.type)) {
            reasoning("in_progress");
            if (block.type === "thinking" && typeof block.thinking === "string" && block.thinking) thinkingDelta(`a:${index}`, index, "thinking", block.thinking);
          }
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
            if (delta.thinking) { markProgress("private-reasoning"); thinkingDelta(`a:${event.index}`, checkedIndex(event.index), "thinking", delta.thinking); }
            if (byteLength(block.thinking) > LIMITS.textBytes) throw failure("STREAM_LIMIT", "模型思考上下文超过长度限制");
          } else if (delta.type === "signature_delta" && block.type === "thinking") {
            const signature = boundedString(delta.signature, LIMITS.argumentBytes, "思考签名");
            if (signature && signature !== block.signature) markProgress("reasoning-signature"); block.signature = signature;
          }
          else if (delta.type === "citations_delta" && block.type === "text") { block.citations = [...(block.citations ?? []), boundedOutput(delta.citation)]; addCitation(delta.citation, { outputIndex: event.index, contentIndex: 0, annotationIndex: block.citations.length - 1 }); }
          else throw failure("UNSUPPORTED_STREAM", "模型返回了尚不支持的内容块增量");
        } else if (type === "content_block_stop") {
          const block = items.get(checkedIndex(event.index)); if (!block || block._stopped) throw failure("INVALID_STREAM", "模型重复停止或停止了未开始的内容块");
          if (block.type === "tool_use") {
            const call = ensureCall(event.index);
            if (!call.argumentsText) {
              if (!Object.hasOwn(block, "input")) throw failure("INVALID_TOOL_ARGUMENTS", "模型工具参数缺少原JSON对象，工具未执行");
              call.argumentsText = JSON.stringify(block.input);
            }
            validateCall(call); block.input = call.undeclaredTool ? call.replayInput : call.arguments;
          }
          else if (block.type === "server_tool_use" && block._inputJSON) { try { block.input = JSON.parse(block._inputJSON); } catch { throw failure("INVALID_TOOL_ARGUMENTS", "模型服务工具参数不是完整JSON"); } delete block._inputJSON; }
          if (block.type === "thinking") { closeThinking(`a:${event.index}`); reasoning("complete"); } block._stopped = true;
        } else if (type === "message_delta") {
          if (!anthropicMessage) throw failure("INVALID_STREAM", "模型消息增量早于开始事件");
          if (event.delta?.stop_reason != null) { finishReason = event.delta.stop_reason; streamDiagnostic.finish(finishReason); }
          updateUsage(event.usage);
          if (record(event.delta)) Object.assign(anthropicMessage, boundedOutput(event.delta));
        } else if (type === "message_stop") {
          streamDiagnostic.terminal(type);
          if (!anthropicMessage || !["end_turn", "stop_sequence", "tool_use", "pause_turn", "refusal"].includes(finishReason)) throw Object.assign(failure("MODEL_INCOMPLETE", "模型消息未确认完成，已保留收到的内容"), { finishReason, outputBudgetExhausted: finishReason === "max_tokens", visibleOutput: text.length > 0 || calls.size > 0 });
          if ([...items.values()].some(block => !block._stopped)) throw failure("INVALID_STREAM", "模型消息结束时仍有未完成内容块");
          for (const call of calls.values()) validateCall(call);
          if (finishReason === "tool_use" && !calls.size || ["end_turn", "stop_sequence", "refusal"].includes(finishReason) && calls.size) throw failure("INVALID_STREAM", "模型工具调用与结束原因不一致");
          paused = finishReason === "pause_turn"; anthropicStopped = true; complete = true; terminalBreak = true; break;
        }
      }
      publishReplyContent();
      publishRecoveryCheckpoint();
    }
    if (!terminalBreak) streamDiagnostic.eof();
    if (!complete || wireApi === "openai-chat-completions" && !chatDone || wireApi === "anthropic-messages" && !anthropicStopped) throw Object.assign(failure("STREAM_TRUNCATED", "模型流已结束，但未收到完整完成事件"), { visibleOutput: text.length > 0 || calls.size > 0 });
    pushText(dsmlGuard.finish(), {});
    reasoning("complete");
    const toolCalls = [...calls.values()].sort((a, b) => a.index - b.index).map(validateCall);
    if (new Set(toolCalls.map(call => call.id)).size !== toolCalls.length) throw failure("INVALID_STREAM", "模型重复使用了工具调用标识");
    let output;
    if (wireApi === "responses") output = responseOutput ?? [...items.entries()].sort(([a], [b]) => a - b).map(([, item]) => item);
    else if (wireApi === "openai-chat-completions") {
      chatAssistant.content = text || null;
      if (toolCalls.length) chatAssistant.tool_calls = toolCalls.map(call => chatContinuation.apply(call, { id: call.id, type: "function", function: { name: call.name, arguments: call.argumentsText } }));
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
    publishReplyContent(true);
    publishRecoveryCheckpoint();
    const imageOutputs = wireApi === "responses" ? require("./rea-chat-output-images.cjs").collectResponseImages(output,{responseId,complete}) : {images:[],failures:[]};
    const completedDiagnostic = publishDiagnostic("complete", {}, true);
    return { text, toolCalls: toolCalls.map(({ index, itemId, argumentsDeltaStarted, ...call }) => call), responseId, finishReason, complete, paused, imageOutputs, streamDiagnostic: completedDiagnostic,
      textItems: wireApi === "responses" ? (responseOutput ?? [...items.values()]).filter(item => item.type === "message").map(item => ({ id: item.id, phase: item.phase ?? null, text: (item.content ?? []).map(part => part.type === "output_text" ? part.text ?? "" : part.type === "refusal" ? part.refusal ?? "" : "").join("") })) : [],
      usage, citations, citationParts, reasoningSummary, dynamicContent, dynamicContentError, continuation: { wireApi, output: boundedOutput(output) } };
  } catch (error) {
    publishRecoveryCheckpoint();
    publishReplyContent(true, signal?.aborted ? "stopped" : "error");
    if (timedOut) throw Object.assign(failure("STREAM_TIMEOUT", "模型回复等待超时，已保留收到的内容"), { timeoutKind,
      streamDiagnostic: diagnosticSnapshot() });
    if (signal?.aborted) {
      const stopped = signal.reason instanceof Error ? signal.reason : failure("ABORTED", "回复已停止");
      throw Object.assign(stopped, { streamDiagnostic: publishDiagnostic("stopped") });
    }
    if (error?.code === "MODEL_CONNECTION_CLOSED" || error?.message === "terminated"
      || ["UND_ERR_SOCKET", "ECONNRESET", "EPIPE"].includes(error?.cause?.code ?? error?.code)) {
      const timing = deadline.snapshot();
      const transportStage = ["request", "body"].includes(error?.transportStage) ? error.transportStage
        : timing.phase === "request-headers" ? "request" : "body";
      const closed = error?.code === "MODEL_CONNECTION_CLOSED" ? error
        : failure("MODEL_CONNECTION_CLOSED", "模型连接提前断开，回复未完成；已保留收到的内容与查询结果，可继续此对话");
      const diagnostic = publishDiagnostic("error", { code: "MODEL_CONNECTION_CLOSED", transportStage });
      throw Object.assign(closed, { transportStage, streamDiagnostic: diagnostic });
    }
    const diagnostic = publishDiagnostic("error");
    if (error && typeof error === "object") error.streamDiagnostic = diagnostic;
    throw error;
  } finally {
    deadline.close(); signal?.removeEventListener("abort", abort);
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
    boundedString(value, LIMITS.argumentBytes, "工具结果");
    if (calls.find(call => call.id === id).undeclaredTool) {
      let output; try { output = JSON.parse(value); } catch { /* The undeclared-tool result must have an explicit typed error contract. */ }
      if (result.isError !== true || !record(output) || output.notExecuted !== true || output.code !== "UNDECLARED_TOOL")
        throw failure("INVALID_CONTINUATION", "未声明工具只能回交同ID的未执行错误结果");
    } else if (calls.find(call => call.id === id).invalidArguments) {
      let output; try { output = JSON.parse(value); } catch { /* The invalid-input result must have an explicit typed error contract. */ }
      if (result.isError !== true || !record(output) || output.notExecuted !== true || output.code !== "INVALID_TOOL_ARGUMENTS" && output.error !== "INVALID_TOOL_ARGUMENTS")
        throw failure("INVALID_CONTINUATION", "非法工具参数只能回交同ID的未执行错误结果");
    }
    resultMap.set(id, { output: value, isError: result.isError === true });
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

function appendCompletedAssistant(body,round){
 if(!record(body)||round?.complete!==true||round.continuation?.wireApi!=="anthropic-messages"||!Array.isArray(round.toolCalls)||round.toolCalls.length||!Array.isArray(body.messages)||round.continuation.output?.role!=="assistant"||!Array.isArray(round.continuation.output.content))throw failure("INVALID_CONTINUATION","原助手回合尚未确认，不能追加下一条请求");
 const next=boundedOutput(body);next.messages.push(copy(round.continuation.output));return boundedOutput(next);
}
module.exports = { streamModelRound, appendToolResults, appendCompletedAssistant, LIMITS, usageSnapshot };
