"use strict";

// Local request planning only. Byte/UTF-16 sizes are not provider token counts.
// The caller may supply a current-body official witness or a model-specific
// local tokenizer. This module performs no I/O, network or history mutation.
const { createHash } = require("node:crypto");
const hash = value => createHash("sha256").update(value).digest("hex");
const WIRE = new Set(["responses", "openai-chat-completions", "anthropic-messages"]);
const fail = (code, message) => { throw Object.assign(Error(message), { code }); };
const json = value => { try { return JSON.stringify(value); } catch { fail("INPUT_BUDGET_BODY", "当前请求无法序列化，原消息保持"); } };
const object = value => value !== null && typeof value === "object" && !Array.isArray(value);

function estimateSerializedInput(text) {
  const cjk = (text.match(/[\u3400-\u9fff]/gu) ?? []).length;
  // Same finite text weighting as the inspected ZCode character estimator.
  // Counting the actual serialized request includes schema/system overhead;
  // protocol framing and vendor tokenization still require actual evidence.
  return { estimatedTokens: Math.ceil((text.length + cjk) / 3), method: "serialized-request-cjk-double-weight-divisor-3",
    weightedUTF16: text.length + cjk, utf16: text.length, utf8Bytes: Buffer.byteLength(text), cjkCharacters: cjk,
    preciseProviderTokens: false, uncertainty: "模型分词、供应商请求封装与控制标记没有真实计数证明。" };
}
function estimateRequestInput(body, wireApi) {
  const projected = structuredClone(body), strings = [];
  const textFields = new Set(["content", "text", "reasoning_content", "arguments", "output"]);
  function visit(value) {
    if (Array.isArray(value)) { value.forEach(visit); return; }
    if (!object(value)) return;
    for (const [key, child] of Object.entries(value)) {
      if (typeof child === "string" && textFields.has(key)) { strings.push(child); value[key] = ""; }
      else if (object(child) || Array.isArray(child)) visit(child);
    }
  }
  visit(wireApi === "responses" ? projected.input : projected.messages);
  for (const key of ["instructions", "system"]) {
    if (typeof projected[key] === "string") { strings.push(projected[key]); projected[key] = ""; }
    else if (object(projected[key]) || Array.isArray(projected[key])) visit(projected[key]);
  }
  // The outer HTTP JSON quoting is parsed before the model receives content.
  // Estimate real content strings once, plus actual tools and message/control
  // structure. This is still an estimate of vendor framing, not a tokenizer.
  const input = [...strings, json(projected)].join("\n"), estimate = estimateSerializedInput(input);
  return { ...estimate, method: "request-input-content-and-tools-cjk-double-weight-divisor-3",
    languageStringCount: strings.length, languageUTF16: strings.reduce((sum, text) => sum + text.length, 0),
    remainingStructureUTF16: json(projected).length, outerRpcEscapingCountedAsContent: false };
}
function hasOpaqueInput(body) {
  let unknown = false, seen = 0;
  function visit(value) {
    if (++seen > 131072) { unknown = true; return; }
    if (Array.isArray(value)) { for (const child of value) visit(child); return; }
    if (!object(value)) return;
    if (typeof value.type === "string" && /image|audio|video|encrypted|compaction|computer/i.test(value.type)
      || value.encrypted_content != null || value.thoughtSignature != null || value.signature != null) unknown = true;
    for (const child of Object.values(value)) if (object(child) || Array.isArray(child)) visit(child);
  }
  visit(body.messages ?? body.input ?? []);
  return unknown;
}
function assessRequestInputBudget({ settings, body, outputReserveTokens = null, safetyReserveTokens = 1024,
  countWitness = null, configurationIdentity = null, tokenizer = null } = {}) {
  if (!object(settings) || !WIRE.has(settings.wireApi) || !object(body) || body.model !== settings.model
    || !(settings.wireApi === "responses" ? Array.isArray(body.input) : Array.isArray(body.messages))) fail("INPUT_BUDGET_BODY", "输入预算必须对应当前模型完整请求");
  const serialized = json(body);
  if (typeof serialized !== "string" || Buffer.byteLength(serialized) > 16 * 1024 * 1024) fail("INPUT_BUDGET_BOUND", "当前请求超过输入预算规划的有界限制");
  const bodyHash = hash(serialized), estimate = estimateRequestInput(body, settings.wireApi);
  const contextWindow = settings.contextWindow;
  const base = { version: 1, model: settings.model, protocol: settings.wireApi, bodyHash,
    bodyUTF16: serialized.length, bodyBytes: Buffer.byteLength(serialized), contextWindow: contextWindow ?? null,
    contextWindowAuthority: settings.contextWindowSource ?? "configured-reference", outputReserveTokens, safetyReserveTokens,
    systemBytes: Buffer.byteLength(json(body.system ?? body.instructions ?? body.messages?.filter(message => message.role === "system") ?? null)),
    toolDeclarationBytes: Buffer.byteLength(json(body.tools ?? [])), estimate,
    historyChanged: false, requestChanged: false, officialCountRequested: false };
  if (!Number.isSafeInteger(contextWindow) || contextWindow < 1024 || contextWindow > 2000000)
    return { ...base, status: "unavailable", reason: "context-window-unconfirmed", inputLimitTokens: null, preciseProviderTokens: false };
  if (!Number.isSafeInteger(outputReserveTokens) || outputReserveTokens < 1 || outputReserveTokens >= contextWindow
    || !Number.isSafeInteger(safetyReserveTokens) || safetyReserveTokens < 0 || safetyReserveTokens >= contextWindow - outputReserveTokens)
    return { ...base, status: "unavailable", reason: "explicit-output-reserve-required", inputLimitTokens: null, preciseProviderTokens: false };
  const inputLimitTokens = contextWindow - outputReserveTokens - safetyReserveTokens;
  let count = null, countUnavailable = null;
  if (countWitness?.status === "complete") {
    if (countWitness.kind !== "current-request-input-count" || countWitness.bodyHash !== bodyHash
      || countWitness.model !== settings.model || countWitness.protocol !== settings.wireApi
      || typeof configurationIdentity !== "string" || countWitness.configIdentity !== configurationIdentity
      || !Number.isSafeInteger(countWitness.inputTokens) || countWitness.inputTokens < 0)
      fail("INPUT_BUDGET_COUNT_CHANGED", "输入计数不属于当前模型、配置和完整请求，未采用旧计数");
    count = { tokens: countWitness.inputTokens, source: "current-provider-input-count", witnessId: countWitness.id ?? null,
      preciseProviderTokens: true, estimated: false };
  } else if (countWitness != null) countUnavailable = countWitness.errorCode ?? "provider-count-unavailable";
  if (!count && tokenizer != null) {
    if (!object(tokenizer) || tokenizer.model !== settings.model || tokenizer.protocol !== settings.wireApi
      || typeof tokenizer.id !== "string" || !tokenizer.id || tokenizer.completeRequestInput !== true
      || typeof tokenizer.countRequest !== "function") fail("INPUT_BUDGET_TOKENIZER", "分词器未绑定当前模型和完整系统/工具请求");
    const before = json(body), tokens = tokenizer.countRequest(structuredClone(body));
    if (before !== json(body) || !Number.isSafeInteger(tokens) || tokens < 0) fail("INPUT_BUDGET_TOKENIZER", "当前模型分词结果无效，原请求保持");
    count = { tokens, source: "model-bound-local-tokenizer", tokenizerId: tokenizer.id,
      tokenizerRevision: tokenizer.revision ?? null, preciseProviderTokens: false, estimated: false,
      note: "本机指定编码的实际计数；供应商额外封装是否完全相同仍须服务合同。" };
  }
  if (!count && hasOpaqueInput(body)) return { ...base, status: "unavailable", reason: "opaque-or-multimodal-input-requires-real-count",
    inputLimitTokens, countUnavailable, preciseProviderTokens: false };
  count ??= { tokens: estimate.estimatedTokens, source: estimate.method, preciseProviderTokens: false, estimated: true };
  const withinBudget = count.tokens <= inputLimitTokens;
  return { ...base, inputLimitTokens, count, countUnavailable, withinBudget,
    status: withinBudget ? count.estimated ? "estimated-fit" : "counted-fit" : "over-budget",
    preciseProviderTokens: count.preciseProviderTokens, requiresProviderVerification: !count.preciseProviderTokens,
    note: count.estimated ? "仅依明确模型窗口与完整请求的粗估规划来源节选；未证明供应商真实token数或延迟根因。" : "当前请求计数与配置窗口比较；不证明全部服务能力或后续回合必然完成。" };
}
module.exports = { assessRequestInputBudget, estimateSerializedInput, estimateRequestInput };
