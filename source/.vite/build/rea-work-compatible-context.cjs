"use strict";

// Gateway-owned AES-GCM envelopes preserve a completed compatible-provider
// assistant round. They are local adapter ciphertext, not OpenAI encrypted
// reasoning or an Anthropic signature. The process key is never serialized.
const { randomBytes, randomUUID, createHash, createCipheriv, createDecipheriv } = require("node:crypto");
const PREFIX = "rea-work-aesgcm-v1.", PERSISTED_PREFIX = "rea-work-aesgcm-v2.", MAX_BYTES = 8 * 1024 * 1024;
const record = value => value !== null && typeof value === "object" && !Array.isArray(value);
const fail = message => { throw Object.assign(Error(message), { code: "WORK_COMPATIBLE_CONTEXT" }); };
const canonical = value => Array.isArray(value) ? value.map(canonical) : record(value) ? Object.fromEntries(Object.keys(value).sort().map(key => [key, canonical(value[key])])) : value;
const hash = value => createHash("sha256").update(JSON.stringify(canonical(value))).digest("hex");
const clone = value => JSON.parse(JSON.stringify(value));
function bounded(value) {
  const bytes = Buffer.from(JSON.stringify(value));
  if (!bytes.length || bytes.length > MAX_BYTES) fail("工作模型的本地完整上下文超过续接限制，原内容保留");
  return bytes;
}
function normalizedItem(item) {
  if (!record(item)) fail("工作模型原输入项目无法核对");
  if (item.type === "message") return { type: "message", role: item.role, content: Array.isArray(item.content) ? item.content.map(part => ["input_text", "output_text", "text"].includes(part?.type) ? { type: "text", text: part.text } : part) : item.content };
  if (["function_call", "custom_tool_call"].includes(item.type)) return { type: item.type, call_id: item.call_id,
    name: item.name, namespace: item.namespace ?? null, ...(item.type === "function_call" ? { arguments: item.arguments } : { input: item.input }) };
  if (item.type === "reasoning") return { type: "reasoning", encrypted_content: item.encrypted_content ?? null, summary: item.summary ?? [] };
  const { id, status, ...rest } = item; return rest;
}
const inputItems = input => typeof input === "string" ? [{ type: "message", role: "user", content: input }] : input;
// The Work gateway streams compatible-provider thinking as a public Responses
// reasoning item (summary text, no encrypted_content) before the answer. It
// carries no provider continuation: the sealed item still owns the private
// assistant. Such items are excluded from sealed ranges and never forwarded.
const publicReasoningItem = item => record(item) && item.type === "reasoning" && item.encrypted_content == null
  && Array.isArray(item.summary) && item.summary.length > 0;
const withoutPublicReasoning = items => Array.isArray(items) ? items.filter(item => !publicReasoningItem(item)) : items;
function compatibleConfigurationIdentity(target) {
  if (!record(target) || !["openai-chat-completions", "anthropic-messages"].includes(target.wireApi)
    || typeof target.model !== "string" || !target.model || typeof target.baseUrl !== "string" || !target.baseUrl || typeof target.key !== "string") fail("工作模型的私有协议归属无法核对");
  return hash({ model: target.model, wireApi: target.wireApi, baseUrl: target.baseUrl,
    keyHash: hash(target.key), configurationRevision: target.configurationRevision ?? target.providerRevision ?? null,
    protocolCapabilities: target.protocolCapabilities ?? null, protocolOrigin: target.protocolOrigin ?? null });
}
function localCompatibleCiphertext(value) { return typeof value === "string" && (value.startsWith(PREFIX) || value.startsWith(PERSISTED_PREFIX)); }
function assertNoLocalCompatibleContext(input) {
  if (Array.isArray(input) && input.some(item => item?.type === "reasoning" && localCompatibleCiphertext(item.encrypted_content))) fail("本地兼容模型上下文不能发送到其它原生Responses服务，原消息保留");
}
function checkedAssistantOutput(assistant, output, protocol) {
  const { nameForTool } = require("./rea-chat-gateway.cjs");
  const expected = output.filter(item => ["function_call", "custom_tool_call"].includes(item.type));
  const actual = protocol === "openai-chat-completions" ? (assistant.tool_calls ?? []).map(call => ({ id: call.id, name: call.function?.name, arguments: call.function?.arguments }))
    : (assistant.content ?? []).filter(block => block.type === "tool_use").map(block => ({ id: block.id, name: block.name, arguments: JSON.stringify(block.input) }));
  if (actual.length !== expected.length || new Set(actual.map(call => call.id)).size !== actual.length || output.some(item => item.status !== "completed")) fail("工作模型私有助手与原完成输出的调用数量或状态不一致");
  for (const call of expected) {
    const raw = actual.find(value => value.id === call.call_id);
    if (!raw || raw.name !== nameForTool(call.namespace ?? null, call.name)) fail("工作模型私有助手工具身份与原完成输出不一致");
    // 原Native非Fatal参数错误保持原arguments字符串。这里只封装精确相同的CC函数原文，
    // 不补参数、不执行工具，call_id/namespace/前缀/配置/AAD仍由原完整合同绑定。
    if (protocol === "openai-chat-completions" && call.type === "function_call" && typeof raw.arguments === "string" && raw.arguments === call.arguments) continue;
    let input; try { input = JSON.parse(raw.arguments); } catch { fail("工作模型私有助手的工具参数不是原完整JSON"); }
    if (!record(input)) fail("工作模型私有助手工具参数须为对象");
    if (call.type === "custom_tool_call") { if (Object.keys(input).length !== 1 || input.input !== call.input) fail("工作模型私有custom输入与原完成输出不一致"); }
    else { let value; try { value = JSON.parse(call.arguments); } catch { fail("工作模型原完成工具参数不是JSON"); } if (hash(input) !== hash(value)) fail("工作模型私有助手参数与原完成输出不一致"); }
  }
  const text = protocol === "openai-chat-completions" ? assistant.content ?? "" : assistant.content.filter(block => block.type === "text").map(block => block.text).join("");
  const expectedText = output.filter(item => item.type === "message").flatMap(item => item.content ?? []).map(part => part.text ?? part.refusal ?? "").join("");
  if (text !== expectedText) fail("工作模型私有助手正文与原完成输出不一致");
}
function createCompatibleContinuationStore({ now = () => Date.now(), keyMaterial = null } = {}) {
  const persistent = keyMaterial != null;
  if (persistent && (!record(keyMaterial) || keyMaterial.version !== 2 || !Buffer.isBuffer(keyMaterial.key) || keyMaterial.key.length !== 32
    || !Buffer.isBuffer(keyMaterial.owner) || keyMaterial.owner.length !== 32 || typeof keyMaterial.homeHash !== "string" || !/^[a-f0-9]{64}$/.test(keyMaterial.homeHash))) fail("工作模型的持久化密钥归属无效，原上下文保留");
  const key = persistent ? Buffer.from(keyMaterial.key) : randomBytes(32), ownerBytes = persistent ? Buffer.from(keyMaterial.owner) : randomBytes(32);
  const version = persistent ? 2 : 1, cipherPrefix = persistent ? PERSISTED_PREFIX : PREFIX, homeHash = persistent ? keyMaterial.homeHash : null;
  let closed = false;
  const aad = configurationIdentity => Buffer.from(JSON.stringify(persistent
    ? ["ChatNPD Work compatible context v2", ownerBytes.toString("hex"), homeHash, configurationIdentity]
    : ["ChatNPD Work compatible context v1", ownerBytes.toString("hex"), configurationIdentity]));
  function seal({ target, request, assistant, output, complete, assertCurrent }) {
    if (closed || complete !== true || typeof assertCurrent !== "function") fail("工作模型未确认完整回合，不能封装私有续接上下文");
    assertCurrent();
    const protocol = target.wireApi, configurationIdentity = compatibleConfigurationIdentity(target);
    const prefix = withoutPublicReasoning(inputItems(request.input));
    output = withoutPublicReasoning(output);
    if (!Array.isArray(prefix) || !Array.isArray(output) || !output.length || !record(assistant) || assistant.role !== "assistant") fail("工作模型完整回合的输入输出无法核对");
    if (protocol === "anthropic-messages") {
      if (!Array.isArray(assistant.content) || assistant.content.some(block => block?.type === "thinking" && (typeof block.thinking !== "string" || typeof block.signature !== "string" || !block.signature)
        || block?.type === "redacted_thinking" && (typeof block.data !== "string" || !block.data))) fail("Anthropic私有思考块缺少原完整签名或数据，未封装为可恢复上下文");
    }
    checkedAssistantOutput(assistant, output, protocol);
    const id = `rs_rea_${randomUUID()}`;
    const issuedAt = now(), payload = { version, adapter: persistent ? "chatnpd-work-compatible-persisted-aes-gcm" : "chatnpd-work-compatible-aes-gcm", ...(persistent ? { homeHash } : {}), id, protocol, configurationIdentity,
      prefixCount: prefix.length, prefixHash: hash(prefix.map(normalizedItem)), output: clone(output), outputHash: hash(output.map(normalizedItem)),
      assistant: clone(assistant), complete: true, issuedAt };
    let bytes = bounded(payload);
    const iv = randomBytes(12), cipher = createCipheriv("aes-256-gcm", key, iv); cipher.setAAD(aad(configurationIdentity));
    try {
      const encrypted = Buffer.concat([cipher.update(bytes), cipher.final()]), tag = cipher.getAuthTag();
      assertCurrent();
      return { id, type: "reasoning", summary: [], status: "completed", encrypted_content: cipherPrefix + Buffer.concat([iv, tag, encrypted]).toString("base64url") };
    } finally { bytes.fill(0); }
  }
  function open(item, target) {
    if (closed || !localCompatibleCiphertext(item?.encrypted_content)) fail("此工作历史没有当前网关可读取的本地兼容上下文，原消息保留");
    if (!item.encrypted_content.startsWith(cipherPrefix)) fail(persistent
      ? "旧v1工作私有上下文依赖原网关进程密钥，普通重启后不能恢复；原历史保留，未删密文或重发请求"
      : "此工作私有上下文不属于当前临时网关版本，原历史保留");
    const value = item.encrypted_content.slice(cipherPrefix.length);
    if (!/^[A-Za-z0-9_-]+$/.test(value) || value.length > Math.ceil((MAX_BYTES + 28) * 4 / 3)) fail("工作私有上下文封装格式无效，原消息保留");
    const bytes = Buffer.from(value, "base64url");
    if (bytes.length < 29 || bytes.toString("base64url") !== value) fail("工作私有上下文封装无法核对，原消息保留");
    const configurationIdentity = compatibleConfigurationIdentity(target);
    let decoded;
    try {
      const cipher = createDecipheriv("aes-256-gcm", key, bytes.subarray(0, 12)); cipher.setAAD(aad(configurationIdentity)); cipher.setAuthTag(bytes.subarray(12, 28));
      decoded = Buffer.concat([cipher.update(bytes.subarray(28)), cipher.final()]);
      const payload = JSON.parse(decoded.toString("utf8"));
      if (payload.version !== version || payload.adapter !== (persistent ? "chatnpd-work-compatible-persisted-aes-gcm" : "chatnpd-work-compatible-aes-gcm") || persistent && payload.homeHash !== homeHash || payload.id !== item.id
        || payload.protocol !== target.wireApi || payload.configurationIdentity !== configurationIdentity || payload.complete !== true
        || !Number.isSafeInteger(payload.prefixCount) || payload.prefixCount < 0 || !Array.isArray(payload.output)
        || hash(payload.output.map(normalizedItem)) !== payload.outputHash || !record(payload.assistant)
        || !Number.isSafeInteger(payload.issuedAt)) fail("工作私有上下文回合身份已变化，原消息保留");
      return payload;
    } catch (error) { if (error.code === "WORK_COMPATIBLE_CONTEXT") throw error; fail("此本地上下文在网关重启、模型或凭据变化后不可读，原消息保留；未删上下文或重发原请求"); }
    finally { decoded?.fill(0); bytes.fill(0); }
  }
  function restoreInput({ target, request, assertCurrent }) {
    if (typeof assertCurrent !== "function") fail("工作模型私有续接缺少当前连接核验");
    assertCurrent(); const original = inputItems(request.input);
    if (!Array.isArray(original)) fail("工作模型原输入列表无效");
    const restore = new Map(), skip = new Set(), tokens = new Set();
    // Positions are checked on the list without public reasoning items; each
    // view position maps back to its original input index for the gateway.
    const positions = [], input = [];
    for (const [index, item] of original.entries()) { if (publicReasoningItem(item)) skip.add(index); else { positions.push(index); input.push(item); } }
    const degraded = [];
    for (const [index, item] of input.entries()) {
      if (item?.type !== "reasoning" || !localCompatibleCiphertext(item.encrypted_content)) continue;
      // A private envelope that cannot be adopted (model or credential switch,
      // restart of an old v1 gateway, compacted or edited history) is dropped
      // alone: the visible message/tool items before it are sent as ordinary
      // history, the way a model switch works in the original app.
      try {
      if (closed) fail("工作模型本地上下文服务已关闭");
      if (tokens.has(item.encrypted_content)) fail("工作输入重复采用同一私有上下文，原消息保留"); tokens.add(item.encrypted_content);
      const payload = open(item, target), start = index - payload.output.length;
      if (start !== payload.prefixCount || start < 0 || hash(input.slice(0, start).map(normalizedItem)) !== payload.prefixHash
        || hash(input.slice(start, index).map(normalizedItem)) !== payload.outputHash) fail("工作模型的原请求前缀或助手输出被改写，私有上下文未采用");
      // Result pairing is checked before any private assistant is returned.
      const calls = payload.output.filter(value => ["function_call", "custom_tool_call"].includes(value.type));
      const tail = [];
      for (let next = index + 1; next < input.length && ["function_call_output", "custom_tool_call_output"].includes(input[next]?.type); next++) tail.push(input[next]);
      if (calls.length && (tail.length !== calls.length || new Set(tail.map(value => value.call_id)).size !== tail.length
        || calls.some(call => !tail.some(value => value.call_id === call.call_id && value.type === (call.type === "function_call" ? "function_call_output" : "custom_tool_call_output"))))) fail("工作工具结果没有唯一对应原完成调用，私有上下文未采用");
      for (let previous = start; previous <= index; previous++) if (skip.has(positions[previous])) fail("工作私有上下文输出范围重叠");
      for (let previous = start; previous <= index; previous++) skip.add(positions[previous]);
      restore.set(positions[index], payload);
      } catch (error) {
        if (error?.code !== "WORK_COMPATIBLE_CONTEXT" || closed) throw error;
        skip.add(positions[index]); degraded.push({ index: positions[index], reason: error.message });
      }
    }
    assertCurrent(); return { restore, skip, degraded };
  }
  return Object.freeze({ seal, restoreInput, close() { closed = true; key.fill(0); ownerBytes.fill(0); } });
}
module.exports = { createCompatibleContinuationStore, compatibleConfigurationIdentity, localCompatibleCiphertext, assertNoLocalCompatibleContext };
