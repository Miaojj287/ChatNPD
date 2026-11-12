"use strict";

// Private Chat Completions continuation fields. Retain only the explicit
// provider extension extra_content.google.thought_signature. The official
// SDK confirms opaque reuse; this CC path still requires service observation.
// Transport chunks are reconstructed before this code sees a signature value.
// This state never enters the public tool-call object or progress event.
const record = value => value !== null && typeof value === "object" && !Array.isArray(value);
const own = (value, key) => record(value) && Object.hasOwn(value, key);
const fail = message => { throw Object.assign(Error(message), { code: "MODEL_CONTINUATION_CHANGED" }); };
function readGoogleThoughtSignature(tool, maximum = 1024 * 1024) {
  if (!own(tool, "extra_content") || tool.extra_content == null) return undefined;
  if (!record(tool.extra_content)) fail("模型工具的私有续传容器无效");
  if (!own(tool.extra_content, "google") || tool.extra_content.google == null) return undefined;
  if (!record(tool.extra_content.google)) fail("模型工具的Google续传容器无效");
  if (!own(tool.extra_content.google, "thought_signature") || tool.extra_content.google.thought_signature == null || tool.extra_content.google.thought_signature === "") return undefined;
  const value = tool.extra_content.google.thought_signature;
  if (typeof value !== "string" || value.includes("\0") || Buffer.byteLength(value, "utf8") > maximum) fail("模型工具的私有思考签名无效或超过限制");
  return value;
}
function createChatCompletionsContinuation({ maxSignatureBytes = 1024 * 1024, maxTotalSignatureBytes = 8 * 1024 * 1024, maxCalls = 64 } = {}) {
  const entries = new Map(); let total = 0;
  function identity(call, raw) {
    if (!record(call) || !Number.isSafeInteger(call.index) || call.index < 0 || call.index >= 512 || !record(raw) || raw.index !== call.index)
      fail("模型工具私有续传缺少同一调用编号");
    if (raw.id != null && raw.id !== "" && raw.id !== call.id) fail("模型工具私有续传标识与原调用不同");
    let entry = entries.get(call.index);
    if (!entry) {
      if (entries.size >= maxCalls) fail("模型工具私有续传超过调用数量限制");
      entry = { id: call.id || null, signature: "", finalized: false }; entries.set(call.index, entry);
    }
    if (call.id) {
      if (typeof call.id !== "string" || call.id.includes("\0") || Buffer.byteLength(call.id, "utf8") > 512 || entry.id && entry.id !== call.id)
        fail("模型工具私有续传调用身份发生变化");
      entry.id = call.id;
    }
    return entry;
  }
  return {
    observe(call, raw, { snapshot = false } = {}) {
      const entry = identity(call, raw), signature = readGoogleThoughtSignature(raw, maxSignatureBytes);
      if (signature === undefined) return;
      // The signature is opaque. Do not infer string fragments, concatenate
      // different values, or complete a prefix from a later snapshot.
      if (entry.signature && signature !== entry.signature) fail("模型工具私有签名与原调用不同");
      const next = signature;
      const bytes = Buffer.byteLength(next, "utf8"), prior = Buffer.byteLength(entry.signature, "utf8");
      if (bytes > maxSignatureBytes || total - prior + bytes > maxTotalSignatureBytes) fail("模型工具私有签名超过续传大小限制");
      total += bytes - prior; entry.signature = next; entry.finalized ||= snapshot;
    },
    apply(call, output) {
      if (!record(call) || !record(output) || !call.id || output.id !== call.id || output.type !== "function"
        || output.function?.name !== call.name || output.function?.arguments !== call.argumentsText)
        fail("模型工具私有续传缺少原完整调用合同");
      if (own(output, "index") && output.index !== call.index) fail("模型工具私有续传输出编号与原调用不同");
      const canonical = { id: call.id, type: "function", function: { name: call.name, arguments: call.argumentsText }, ...(own(output,"index")?{index:call.index}:{}) };
      const entry = entries.get(call.index);
      if (!entry?.signature) return canonical;
      if (entry.id && entry.id !== call.id) fail("模型工具私有签名不属于该调用");
      entry.id = call.id; entry.finalized = true;
      return { ...canonical, extra_content: { google: { thought_signature: entry.signature } } };
    },
  };
}
module.exports = { readGoogleThoughtSignature, createChatCompletionsContinuation };
