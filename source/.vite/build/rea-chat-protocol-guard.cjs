"use strict";

// Chat Completions keeps answer text, private reasoning and declared function
// calls in separate fields. This adapter validates those fields without
// deriving executable calls from answer text or changing their arguments.
const { isDeepStrictEqual } = require("node:util");
const record = value => value !== null && typeof value === "object" && !Array.isArray(value);
const fail = message => { throw Object.assign(Error(message), { code: "INVALID_STREAM" }); };
const text = (value, maximum, label) => {
  if (typeof value !== "string" || value.includes("\0") || Buffer.byteLength(value) > maximum) fail(`模型返回的${label}无效或超过限制`);
  return value;
};

function createChatProtocolGuard({ maxTextBytes = 8 * 1024 * 1024, maxArgumentBytes = 1024 * 1024, maxCalls = 64 } = {}) {
  let responseId = null;
  function list(value, label) {
    if (value == null) return [];
    if (!Array.isArray(value) || value.length > maxCalls) fail(`模型返回的${label}无效或超过限制`);
    return value;
  }
  function callsFor(value, snapshot, existing) {
    const result = [], seen = new Set();
    for (const [position, raw] of list(value, "工具调用列表").entries()) {
      if (!record(raw) || raw.type != null && raw.type !== "function" || raw.function != null && !record(raw.function)) fail("模型工具调用字段无效");
      const known = typeof raw.id === "string" ? [...existing.values()].find(call => call.id === raw.id) : null;
      const index = raw.index ?? (snapshot ? known?.index ?? position : undefined);
      if (!Number.isSafeInteger(index) || index < 0 || index >= 512 || seen.has(index)) fail("模型工具调用编号无效或重复");
      seen.add(index);
      if (known && known.index !== index) fail("模型工具调用的终态编号与原调用不一致");
      const current = existing.get(index);
      if (snapshot && current?.id && raw.id !== current.id) fail("模型工具调用的终态标识与原调用不一致");
      if (raw.id != null) text(raw.id, 512, "工具标识");
      if (raw.function?.name != null) text(raw.function.name, 256, "工具名称");
      if (raw.function?.arguments != null) text(raw.function.arguments, maxArgumentBytes, "工具参数");
      if (snapshot && (!raw.id || !raw.function?.name || typeof raw.function.arguments !== "string")) fail("模型工具调用的终态不完整");
      result.push({ ...raw, index });
    }
    return result;
  }
  function messageFor(value, snapshot, existing) {
    if (!record(value)) fail("模型消息字段无效");
    if (value.role != null && value.role !== "assistant") fail("模型返回了无效消息角色");
    // Legacy function_call is not part of the tools/tool_calls contract used
    // by this client. Do not silently treat it as an empty completed answer.
    if (value.function_call != null) throw Object.assign(Error("模型返回旧式function_call，当前声明使用tools/tool_calls，工具未执行"), { code: "UNSUPPORTED_TOOL_TRANSPORT" });
    for (const field of ["content", "refusal", "reasoning_content", "reasoning"]) if (value[field] != null) text(value[field], maxTextBytes, field === "content" ? "正文" : field === "refusal" ? "拒绝内容" : "思考上下文");
    if (value.annotations != null && !Array.isArray(value.annotations)) fail("模型引用字段无效");
    return { ...value, tool_calls: callsFor(value.tool_calls, snapshot, existing) };
  }
  return {
    read(event, { calls = new Map() } = {}) {
      if (!record(event) || !Array.isArray(event.choices)) fail("模型流缺少choices");
      if (event.id != null) {
        text(event.id, 512, "回合标识");
        if (!event.id || responseId && event.id !== responseId) fail("模型流回合标识发生变化");
        responseId = event.id;
      }
      const choices = event.choices.filter(value => value?.index === 0);
      if (choices.length > 1) fail("模型流重复返回同一消息编号");
      if (!choices.length) return { responseId, choice: null };
      const choice = choices[0];
      if (!record(choice.delta) && !record(choice.message)) fail("模型流缺少消息增量");
      const delta = messageFor(choice.delta ?? {}, false, calls);
      // A gateway may send its delta and final snapshot in the same frame.
      // Match that snapshot to the explicit delta IDs too, without guessing
      // a sparse stream index from its position in the final array.
      const snapshotCalls = new Map(calls);
      for (const tool of delta.tool_calls) {
        const prior = snapshotCalls.get(tool.index);
        snapshotCalls.set(tool.index, { ...prior, index: tool.index, id: tool.id ?? prior?.id });
      }
      const message = choice.message == null ? null : messageFor(choice.message, true, snapshotCalls);
      return { responseId, choice: { ...choice, delta, ...(message ? { message } : {}) } };
    },
    mergeReasoning(delta, message, assistant) {
      const changes = [];
      for (const field of ["reasoning_content", "reasoning"]) {
        let value = assistant[field] ?? "";
        if (delta[field] != null) value += text(delta[field], maxTextBytes, "思考上下文");
        if (message?.[field] != null) {
          const final = text(message[field], maxTextBytes, "思考终态");
          if (!final.startsWith(value)) fail("模型思考终态与已接收的内容不一致");
          value = final;
        }
        if (Buffer.byteLength(value) > maxTextBytes) fail("模型思考上下文超过长度限制");
        if (delta[field] != null || message?.[field] != null) {
          const changed = !isDeepStrictEqual(assistant[field], value);
          assistant[field] = value;
          changes.push({ field, changed, bytes: Buffer.byteLength(value) });
        }
      }
      return changes;
    },
  };
}

module.exports = { createChatProtocolGuard };
