"use strict";
const { randomUUID } = require("node:crypto");
const { createChatProtocolGuard } = require("./rea-chat-protocol-guard.cjs");
const { createDsmlGuard } = require("./rea-chat-dsml-guard.cjs");
const { chatToolCallDeltas, chatToolCallName } = require("./rea-chat-openai-compatible-protocol.cjs");
const { createChatCompletionsContinuation } = require("./rea-chat-openai-compatible-continuation.cjs");
const { providerStreamError } = require("./rea-gateway-errors.cjs");
const fail = message => { throw Object.assign(Error(message), { code: "WORK_COMPATIBLE_STREAM" }); };
const record = value => value !== null && typeof value === "object" && !Array.isArray(value);
const bytes = value => Buffer.byteLength(value);
// Compatible-provider thinking is relayed as a public Responses reasoning item
// before the answer (Codex shows it like an OpenAI summary). The first HEAD
// characters stream live, the last TAIL are appended when thinking ends.
const THINKING_HEAD = 10000, THINKING_TAIL = 10000;
// Some relays deliver a tool call's arguments only when they are complete and
// close a response after a long silent period. An unfinished stream whose last
// upstream frame is this old is a server-side silent cutoff, not a random drop.
const SILENT_CUTOFF_MS = 120000;
const silentCutoff = (silentMs, ending = "被服务端断开") => Object.assign(Error(`工作模型约${Math.round(silentMs / 1000)}秒没有输出后${ending}，已收到内容保留`), { code: "WORK_COMPATIBLE_SILENT_CUTOFF", silentMs });
// Relays report the same server-side wait limit as an explicit "stream timeout"
// (HTTP 504 before the stream, or an error event inside it).
const STREAM_TIMEOUT_TEXT = /stream[\s_-]*time[\s_-]*out/i;
const connectionDropped = error => error?.code === "MODEL_CONNECTION_CLOSED" || error?.message === "terminated"
  || ["UND_ERR_SOCKET", "ECONNRESET", "EPIPE"].includes(error?.cause?.code ?? error?.code);
const checkedJson = value => { let parsed; try { parsed = JSON.parse(value); } catch { fail("工作模型工具参数不是完整JSON，工具未执行"); } if (!record(parsed)) fail("工作模型工具参数须为JSON对象，工具未执行"); return parsed; };
async function relayCompatibleChat(response, upstream, model, definitions, context = {}) {
  const { readSse, writeEvent } = require("./rea-chat-gateway.cjs");
  const assertActive = () => { if (context.signal?.aborted) throw context.signal.reason ?? Error("工作回复已停止"); context.assertCurrent?.(); };
  const id = `resp_rea_${randomUUID()}`, created = { id, object: "response", created_at: Math.floor(Date.now() / 1000), model, status: "in_progress", output: [] };
  const output = [], calls = new Map(), guard = createChatProtocolGuard(), dsml = createDsmlGuard(true), privateCalls = createChatCompletionsContinuation();
  const assistant = { role: "assistant", content: null };
  let message = null, messageIndex = null, messageText = "", rawText = "", usage = null, finishReason = null, done = false;
  // Output indexes follow emission order: public thinking, message, calls, seal.
  let nextIndex = 0, thinking = null, thinkingField = null;
  response.writeHead(200, { "content-type": "text/event-stream", "cache-control": "no-cache" });
  writeEvent(response, "response.created", { response: created });
  function thinkingDelta(delta) {
    if (typeof delta !== "string" || !delta || thinking?.closed || message) return;
    assertActive();
    if (!thinking) {
      thinking = { item: { id: `rs_${randomUUID()}`, type: "reasoning", summary: [] }, index: nextIndex++, text: "", tail: "", omitted: 0, closed: false };
      writeEvent(response, "response.output_item.added", { response_id: id, output_index: thinking.index, item: { ...thinking.item, status: "in_progress" } });
      writeEvent(response, "response.reasoning_summary_part.added", { response_id: id, item_id: thinking.item.id, output_index: thinking.index, summary_index: 0, part: { type: "summary_text", text: "" } });
    }
    const chars = Array.from(delta), room = thinking.tail || thinking.omitted ? 0 : Math.max(0, THINKING_HEAD - thinking.text.length);
    const live = chars.slice(0, room).join("");
    if (live) { thinking.text += live; writeEvent(response, "response.reasoning_summary_text.delta", { response_id: id, item_id: thinking.item.id, output_index: thinking.index, summary_index: 0, delta: live }); }
    if (chars.length > room) {
      const tail = Array.from(thinking.tail + chars.slice(room).join(""));
      if (tail.length > THINKING_TAIL) { thinking.omitted += tail.length - THINKING_TAIL; thinking.tail = tail.slice(-THINKING_TAIL).join(""); } else thinking.tail = tail.join("");
    }
  }
  function closeThinking() {
    if (!thinking || thinking.closed) return;
    assertActive(); thinking.closed = true;
    const rest = thinking.omitted ? `\n\n…（模型思考过长，已省略中间 ${thinking.omitted} 字）…\n\n${thinking.tail}` : thinking.tail;
    if (rest) { thinking.text += rest; writeEvent(response, "response.reasoning_summary_text.delta", { response_id: id, item_id: thinking.item.id, output_index: thinking.index, summary_index: 0, delta: rest }); }
    const part = { type: "summary_text", text: thinking.text };
    writeEvent(response, "response.reasoning_summary_text.done", { response_id: id, item_id: thinking.item.id, output_index: thinking.index, summary_index: 0, text: thinking.text });
    writeEvent(response, "response.reasoning_summary_part.done", { response_id: id, item_id: thinking.item.id, output_index: thinking.index, summary_index: 0, part });
    // No encrypted_content: the provider's private reasoning stays in the
    // sealed continuation item emitted after the answer.
    thinking.item = { ...thinking.item, summary: [part] };
    writeEvent(response, "response.output_item.done", { response_id: id, output_index: thinking.index, item: thinking.item });
    if (output.length !== thinking.index) fail("工作模型输出项目编号不一致"); output.push(thinking.item);
  }
  function publish(text) {
    if (!text) return; assertActive();
    if (bytes(messageText) + bytes(text) > 8 * 1024 * 1024) fail("工作模型回复超过长度限制，已收到内容保留");
    if (!message) {
      closeThinking();
      message = { id: `msg_${randomUUID()}`, type: "message", role: "assistant", status: "in_progress", content: [] }; messageIndex = nextIndex++;
      writeEvent(response, "response.output_item.added", { response_id: id, output_index: messageIndex, item: message });
      writeEvent(response, "response.content_part.added", { response_id: id, output_index: messageIndex, content_index: 0, part: { type: "output_text", text: "", annotations: [] } });
    }
    messageText += text;
    writeEvent(response, "response.output_text.delta", { response_id: id, output_index: messageIndex, content_index: 0, delta: text });
  }
  const emitText = delta => { rawText += delta; if (bytes(rawText) > 8 * 1024 * 1024) fail("工作模型回复超过长度限制，已收到内容保留"); try { publish(dsml.push(delta)); } catch (error) { if (typeof error.safePrefix === "string") publish(error.safePrefix); throw error; } };
  let lastFrameAt = Date.now(), frameGapMs = 0;
  const cutoffMs = Number.isSafeInteger(context.silentCutoffMs) && context.silentCutoffMs > 0 ? context.silentCutoffMs : SILENT_CUTOFF_MS;
  const frames = async function* () {
    try { for await (const frame of readSse(upstream)) { const now = Date.now(); frameGapMs = now - lastFrameAt; lastFrameAt = now; yield frame; } }
    catch (error) {
      if (connectionDropped(error) && !context.signal?.aborted && Date.now() - lastFrameAt >= cutoffMs) throw silentCutoff(Date.now() - lastFrameAt);
      throw error;
    }
  };
  for await (const frame of frames()) {
    assertActive();
    if (frame.data === "[DONE]") { done = true; break; }
    let chunk; try { chunk = JSON.parse(frame.data); } catch { fail("工作模型事件不是完整JSON，已收到内容保留"); }
    if (chunk?.error != null) {
      const text = typeof chunk.error === "string" ? chunk.error : chunk.error?.message;
      if (typeof text === "string" && STREAM_TIMEOUT_TEXT.test(text)) throw silentCutoff(frameGapMs, "服务端返回 stream timeout");
      throw providerStreamError(chunk.error);
    }
    const packet = guard.read(chunk, { calls });
    if (record(chunk.usage)) usage = chunk.usage;
    const choice = packet.choice; if (!choice) continue;
    const delta = choice.delta;
    if (finishReason && (delta.content || delta.tool_calls?.length || delta.reasoning_content || delta.reasoning || choice.message)) fail("工作模型在完成标记后继续生成，回合未确认");
    if (delta.refusal || choice.message?.refusal) fail("工作模型返回拒绝字段，当前Work转换尚未表示拒绝内容；原请求未重发");
    // Thinking in the same chunk precedes its answer text.
    const priorThinking = { reasoning_content: assistant.reasoning_content ?? "", reasoning: assistant.reasoning ?? "" };
    for (const change of guard.mergeReasoning(delta, choice.message, assistant)) {
      if (!change.changed || typeof assistant[change.field] !== "string") continue;
      thinkingField ??= change.field;
      if (change.field === thinkingField) thinkingDelta(assistant[change.field].slice(priorThinking[change.field].length));
    }
    if (delta.content != null) emitText(delta.content);
    if (delta.tool_calls?.length || choice.message?.tool_calls?.length) closeThinking();
    for (const part of chatToolCallDeltas(delta.tool_calls)) {
      let call = calls.get(part.index);
      if (!call) { if (calls.size >= 64) fail("工作模型工具调用超过数量限制"); call = { index: part.index, id: "", name: "", argumentsText: "" }; calls.set(part.index, call); }
      if (part.id != null) { if (call.id && call.id !== part.id) fail("工作模型工具调用标识发生变化，工具未执行"); call.id = part.id; }
      if (part.name != null) call.name = chatToolCallName(call.name, part.name, definitions.byAlias);
      if (part.argumentsText != null) call.argumentsText += part.argumentsText;
      if (bytes(call.argumentsText) > 1024 * 1024) fail("工作模型工具参数超过长度限制，工具未执行");
      privateCalls.observe(call, delta.tool_calls.find(raw => raw.index === part.index));
    }
    if (choice.message) {
      if (typeof choice.message.content === "string") {
        if (!choice.message.content.startsWith(rawText)) fail("工作模型终态正文与流内容不一致，已收到内容保留");
        emitText(choice.message.content.slice(rawText.length));
      }
      for (const tool of choice.message.tool_calls) {
        let call = calls.get(tool.index);
        if (!call) { if (calls.size >= 64) fail("工作模型终态工具调用超过数量限制"); call = { index: tool.index, id: "", name: "", argumentsText: "" }; calls.set(tool.index, call); }
        if (call.id && call.id !== tool.id || call.name && !tool.function.name.startsWith(call.name)) fail("工作模型工具终态身份发生变化，工具未执行");
        if (call.argumentsText && !tool.function.arguments.startsWith(call.argumentsText)) {
          const { isDeepStrictEqual } = require("node:util");
          if (!isDeepStrictEqual(checkedJson(call.argumentsText), checkedJson(tool.function.arguments))) fail("工作模型终态工具参数发生变化，工具未执行");
        }
        Object.assign(call, { id: tool.id, name: tool.function.name, argumentsText: tool.function.arguments });
        privateCalls.observe(call, tool, { snapshot: true });
      }
    }
    if (choice.finish_reason != null) {
      if (finishReason && finishReason !== choice.finish_reason) fail("工作模型回合结束原因发生变化");
      finishReason = choice.finish_reason;
      if (!["stop", "tool_calls", "length"].includes(finishReason)) fail("工作模型没有支持的完整终态");
    }
  }
  assertActive();
  if ((!done || !finishReason) && Date.now() - lastFrameAt >= cutoffMs) throw silentCutoff(Date.now() - lastFrameAt);
  if (!done || !finishReason) fail("工作模型流缺少完整完成标记，已收到内容保留");
  closeThinking();
  publish(dsml.finish());
  if (finishReason === "tool_calls" && !calls.size || finishReason === "stop" && calls.size) fail("工作模型工具调用与结束原因不一致，工具未执行");
  const prepared = [], ids = new Set();
  if (finishReason !== "length") for (const call of [...calls.values()].sort((a, b) => a.index - b.index)) {
    // Undeclared names go to the original executor as a plain function_call;
    // it answers with a same-ID "unsupported call" result (not executed).
    const original = definitions.byAlias.get(call.name) ?? (/^[a-zA-Z0-9_-]{1,64}$/.test(call.name) ? { name: call.name, namespace: null, custom: false, undeclared: true } : null);
    if (!call.id || ids.has(call.id) || !original) fail("工作模型返回未声明或重复的工具调用，工具未执行"); ids.add(call.id);
    // function参数原文交原Native工具校验；不能在转换层以参数错误中止整模型回合。
    // custom仍需严格JSON外壳，不能用{}补出可执行输入。
    const args = original.custom ? checkedJson(call.argumentsText) : null;
    if (original.custom && (typeof args.input !== "string" || Object.keys(args).length !== 1)) fail("工作custom工具须返回唯一input字符串，工具未执行");
    prepared.push({ original, call, args });
  }
  if (context.request?.parallel_tool_calls === false && prepared.length > 1)
    fail("工作模型本轮返回多个工具调用，但原请求只允许一个；全部工具未执行，已收到正文保留，请继续原任务而不要重复已完成操作。");
  assistant.content = messageText || null;
  if (prepared.length) assistant.tool_calls = prepared.map(({ call }) => privateCalls.apply(call, { id: call.id, type: "function", function: { name: call.name, arguments: call.argumentsText } }));
  const finalMessage = message ? { ...message, status: finishReason === "length" ? "incomplete" : "completed", content: [{ type: "output_text", text: messageText, annotations: [] }] } : null;
  const finalCalls = prepared.map(({ original, call, args }) => original.custom ? { id: `ctc_${randomUUID()}`, type: "custom_tool_call", name: original.name, ...(original.namespace ? { namespace: original.namespace } : {}), call_id: call.id, input: args.input, status: "completed" }
    : { id: `fc_${randomUUID()}`, type: "function_call", name: original.name, ...(original.namespace ? { namespace: original.namespace } : {}), call_id: call.id, arguments: call.argumentsText, status: "completed" });
  const hasPrivateCalls = assistant.tool_calls?.some(call => typeof call.extra_content?.google?.thought_signature === "string") === true;
  // Seal and check complete original correspondence before publishing any
  // executable tool terminal. A sealing failure preserves earlier prose.
  const sealed = finishReason !== "length" && context.store && (Object.hasOwn(assistant, "reasoning_content") || Object.hasOwn(assistant, "reasoning") || hasPrivateCalls)
    ? context.store.seal({ target: context.target, request: context.request, assistant, output: [...(finalMessage ? [finalMessage] : []), ...finalCalls], complete: true, assertCurrent: assertActive }) : null;
  if (message) {
    const part = { type: "output_text", text: messageText, annotations: [] };
    writeEvent(response, "response.output_text.done", { response_id: id, output_index: messageIndex, content_index: 0, text: messageText });
    writeEvent(response, "response.content_part.done", { response_id: id, output_index: messageIndex, content_index: 0, part });
    message = finalMessage;
    if (output.length !== messageIndex) fail("工作模型输出项目编号不一致");
    writeEvent(response, "response.output_item.done", { response_id: id, output_index: messageIndex, item: message }); output.push(message);
  }
  nextIndex = output.length;
  for (const [callIndex, { original }] of prepared.entries()) {
    assertActive(); const outputIndex = nextIndex++;
    const item = finalCalls[callIndex];
    const field = original.custom ? "input" : "arguments", prefix = original.custom ? "response.custom_tool_call_input" : "response.function_call_arguments";
    writeEvent(response, "response.output_item.added", { response_id: id, output_index: outputIndex, item: { ...item, [field]: "", status: "in_progress" } });
    writeEvent(response, `${prefix}.delta`, { response_id: id, output_index: outputIndex, item_id: item.id, delta: item[field] });
    writeEvent(response, `${prefix}.done`, { response_id: id, output_index: outputIndex, item_id: item.id, [field]: item[field] });
    writeEvent(response, "response.output_item.done", { response_id: id, output_index: outputIndex, item }); output.push(item);
  }
  if (!output.some(item => item.type !== "reasoning") && finishReason !== "length") fail("工作模型没有返回正文或完整工具调用");
  if (sealed) {
    const item = sealed, outputIndex = output.length;
    writeEvent(response, "response.output_item.added", { response_id: id, output_index: outputIndex, item: { ...item, status: "in_progress" } });
    writeEvent(response, "response.output_item.done", { response_id: id, output_index: outputIndex, item }); output.push(item);
  }
  const tokens = { input_tokens: usage?.prompt_tokens ?? 0, output_tokens: usage?.completion_tokens ?? 0, total_tokens: usage?.total_tokens ?? 0 };
  assertActive();
  writeEvent(response, finishReason === "length" ? "response.incomplete" : "response.completed", { response: { ...created, status: finishReason === "length" ? "incomplete" : "completed", output, usage: tokens,
    ...(finishReason === "length" ? { incomplete_details: { reason: "max_output_tokens" } } : {}) } });
  response.end("data: [DONE]\n\n");
}
module.exports = { relayCompatibleChat, SILENT_CUTOFF_MS, STREAM_TIMEOUT_TEXT };
