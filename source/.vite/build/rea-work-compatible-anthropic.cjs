"use strict";
// Preserve the existing Work Messages conversion and its complete original
// thinking/signature blocks. All private data stays inside local AES-GCM.
const { randomUUID } = require("node:crypto");
const record = value => value !== null && typeof value === "object" && !Array.isArray(value);
const clone = value => JSON.parse(JSON.stringify(value));
const fail = message => { throw Object.assign(Error(message), { code: "WORK_COMPATIBLE_ANTHROPIC" }); };
function contentBlocks(content) {
  if (content == null) return [];
  if (typeof content === "string") return content ? [{ type: "text", text: content }] : [];
  if (!Array.isArray(content)) fail("工作Anthropic内容字段无效");
  return content.map(part => {
    if (part?.type === "text" && typeof part.text === "string") return part;
    if (part?.type === "image_url" && typeof part.image_url?.url === "string") {
      const match = /^data:(image\/(?:png|jpeg|webp|gif));base64,([A-Za-z0-9+/]+={0,2})$/.exec(part.image_url.url);
      if (!match) fail("工作Anthropic输入图片须使用当前支持的嵌入格式");
      return { type: "image", source: { type: "base64", media_type: match[1], data: match[2] } };
    }
    fail("工作Anthropic输入内容类型尚未支持");
  });
}
function toCompatibleAnthropicRequest(request, definitions, context) {
  const { toChatRequest } = require("./rea-chat-gateway.cjs");
  const chat = toChatRequest(request, definitions, { toolOutputProtocol: "anthropic-messages", compatibleContext: context });
  const system = [], messages = [];
  function append(role, content) { if (!content.length) return; const prior = messages.at(-1); if (prior?.role === role) prior.content.push(...content); else messages.push({ role, content: [...content] }); }
  for (const message of chat.messages) {
    if (message.role === "system") system.push(message.content);
    else if (["user", "assistant"].includes(message.role)) {
      const restored = message.__reaCompatibleAnthropicContent;
      const blocks = restored ? clone(restored) : contentBlocks(message.content);
      if (!restored) for (const call of message.tool_calls ?? []) {
        if (call.type !== "function") fail("工作Anthropic历史工具类型无法转换");
        const input = JSON.parse(call.function.arguments); if (!record(input)) fail("工作Anthropic工具参数须为对象");
        blocks.push({ type: "tool_use", id: call.id, name: call.function.name, input });
      }
      append(message.role, blocks);
    } else if (message.role === "tool") append("user", [{ type: "tool_result", tool_use_id: message.tool_call_id, content: message.content }]);
    else fail("工作Anthropic输入角色无法转换");
  }
  if (!messages.length) fail("工作Anthropic缺少实际会话输入");
  const output = { model: chat.model, max_tokens: chat.max_completion_tokens ?? 4096, messages, stream: true };
  if (system.length) output.system = system.join("\n\n");
  if (chat.temperature != null) output.temperature = chat.temperature;
  if (chat.response_format?.type === "json_schema") output.output_config = { format: { type: "json_schema", schema: chat.response_format.json_schema.schema } };
  else if (chat.response_format != null) fail("工作Anthropic无法保留此输出格式");
  if (chat.reasoning_effort != null) output.output_config = { ...output.output_config, effort: chat.reasoning_effort };
  if (chat.tools?.length) output.tools = chat.tools.map(tool => ({ name: tool.function.name, description: tool.function.description, input_schema: tool.function.parameters, ...(tool.function.strict === true ? { strict: true } : {}) }));
  if (chat.tool_choice === "none") output.tool_choice = { type: "none" };
  else if (record(chat.tool_choice)) output.tool_choice = { type: "tool", name: chat.tool_choice.function.name };
  else if (chat.tool_choice || chat.parallel_tool_calls === false) output.tool_choice = { type: chat.tool_choice === "required" ? "any" : "auto", ...(chat.parallel_tool_calls === false ? { disable_parallel_tool_use: true } : {}) };
  return output;
}
async function relayCompatibleAnthropic(response, upstream, model, definitions, context = {}) {
  const { readSse, writeEvent } = require("./rea-chat-gateway.cjs");
  const { relayAnthropic } = require("./rea-anthropic-gateway.cjs");
  const assertActive = () => { if (context.signal?.aborted) throw context.signal.reason ?? Error("工作回复已停止"); context.assertCurrent?.(); };
  const blocks = new Map(), finished = new Map(); let started = false, stopped = false, privateSeen = false;
  async function* captured() {
    for await (const frame of readSse(upstream)) {
      assertActive(); const event = JSON.parse(frame.data), type = frame.event ?? event.type;
      if (type === "message_start") { if (started) fail("工作Anthropic消息开始重复"); started = true; }
      else if (type === "content_block_start") {
        if (!started || !Number.isSafeInteger(event.index) || event.index < 0 || event.index >= 512 || blocks.has(event.index) || finished.has(event.index) || !record(event.content_block)) fail("工作Anthropic内容块身份无效");
        const raw = clone(event.content_block); privateSeen ||= ["thinking", "redacted_thinking"].includes(raw.type);
        blocks.set(event.index, { raw, partialJson: "" });
      } else if (type === "content_block_delta") {
        const value = blocks.get(event.index); if (!value || !record(event.delta)) fail("工作Anthropic增量缺少原内容块");
        const field = { thinking_delta: "thinking", signature_delta: "signature", text_delta: "text", input_json_delta: "partial_json" }[event.delta.type];
        if (field && (typeof event.delta[field] !== "string" || event.delta[field].includes("\0"))) fail("工作Anthropic增量字段无效");
        if (event.delta.type === "thinking_delta" && value.raw.type === "thinking") value.raw.thinking = (value.raw.thinking ?? "") + event.delta.thinking;
        else if (event.delta.type === "signature_delta" && value.raw.type === "thinking") value.raw.signature = (value.raw.signature ?? "") + event.delta.signature;
        else if (event.delta.type === "text_delta" && value.raw.type === "text") value.raw.text = (value.raw.text ?? "") + event.delta.text;
        else if (event.delta.type === "input_json_delta" && value.raw.type === "tool_use") value.partialJson += event.delta.partial_json;
        if (Buffer.byteLength(JSON.stringify([...finished.values(), ...[...blocks.values()].map(value => value.raw)])) + Buffer.byteLength(value.partialJson) > 8 * 1024 * 1024) fail("工作Anthropic完整内容块超过本地续接限制");
      } else if (type === "content_block_stop") {
        const value = blocks.get(event.index); if (!value) fail("工作Anthropic停止缺少原内容块");
        if (value.raw.type === "tool_use" && value.partialJson) value.raw.input = JSON.parse(value.partialJson);
        finished.set(event.index, value.raw); blocks.delete(event.index);
      } else if (type === "message_stop") stopped = true;
      yield Buffer.from(`event: ${type}\ndata: ${JSON.stringify(event)}\n\n`);
      if (stopped) return;
    }
  }
  const pending = []; let pendingBytes = 0;
  const wrapped = new Proxy(response, { get(target, name) {
    if (name === "write") return chunk => {
      assertActive();
      const line = typeof chunk === "string" ? chunk.split("\n").find(line => line.startsWith("data: ")) : null;
      const data = line ? JSON.parse(line.slice(6)) : null;
      // Namespace is restored in both snapshots and final output.
      for (const item of data?.item ? [data.item] : data?.response?.output ?? []) if (item.type === "custom_tool_call") {
        const raw = [...finished.values()].find(value => value.type === "tool_use" && value.id === item.call_id), original = definitions.byAlias.get(raw?.name);
        if (!original || !original.custom) fail("工作Anthropic custom工具身份无法核对");
        if (original.namespace) item.namespace = original.namespace;
      }
      const normalized = data ? chunk.split("\n").map(line => line.startsWith("data: ") ? `data: ${JSON.stringify(data)}` : line).join("\n") : chunk;
      const terminal = data?.type === "response.completed" || data?.type === "response.incomplete";
      if (stopped && !terminal) {
        pendingBytes += Buffer.byteLength(normalized); if (pendingBytes > 16 * 1024 * 1024) fail("工作Anthropic终态项目超过转换限制");
        pending.push(normalized); return true;
      }
      if (terminal) {
        let sealed = null;
        if (data.type === "response.completed" && privateSeen && context.store) {
          if (!started || !stopped || blocks.size || data.response?.status !== "completed") fail("工作Anthropic私有回合未完整结束，未封装上下文");
          const assistant = { role: "assistant", content: [...finished].sort(([a], [b]) => a - b).map(([, raw]) => raw) };
          sealed = context.store.seal({ target: context.target, request: context.request, assistant, output: data.response.output, complete: true, assertCurrent: assertActive });
        }
        // Complete private correspondence is confirmed before tool terminals.
        for (const event of pending.splice(0)) { assertActive(); target.write(event); }
        if (sealed) {
          const outputIndex = data.response.output.length;
          writeEvent(target, "response.output_item.added", { response_id: data.response.id, output_index: outputIndex, item: { ...sealed, status: "in_progress" } });
          writeEvent(target, "response.output_item.done", { response_id: data.response.id, output_index: outputIndex, item: sealed });
          data.response.output.push(sealed);
          return target.write(`event: response.completed\ndata: ${JSON.stringify(data)}\n\n`);
        }
      }
      return target.write(normalized);
    };
    const value = Reflect.get(target, name, target); return typeof value === "function" ? value.bind(target) : value;
  } });
  return relayAnthropic(wrapped, captured(), model, definitions, { publicThinking: true });
}
const adapter = { suffix: "messages", request: toCompatibleAnthropicRequest, relay: relayCompatibleAnthropic, headers: key => ({ "anthropic-version": "2023-06-01", ...(key ? { "x-api-key": key } : {}) }), name: "Anthropic Messages compatible Work" };
module.exports = { toCompatibleAnthropicRequest, relayCompatibleAnthropic, adapter };
