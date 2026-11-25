"use strict";

const {createHash}=require("node:crypto");
const {discoveredProtocolCapabilities}=require("./rea-chat-model-protocol-capabilities.cjs");
const {modelApiEndpoint,modelApiAuthHeaders}=require("./rea-model-api-request.cjs");
const {REASONING_EFFORTS}=require("./rea-model-reasoning.cjs");
const ANTHROPIC_EFFORT_LEVELS=Object.freeze(["low","medium","high","max"]);
const ANTHROPIC_COMPACTION_BETA="compact-2026-09-04";
const LIMITS = Object.freeze({ timeoutMs: 12000, bodyBytes: 2 * 1024 * 1024, pages: 10, items: 1000 });
const PROTOCOLS = new Set(["responses", "openai-chat-completions", "anthropic-messages"]);

class ModelDiscoveryError extends Error {
  constructor(code, message) { super(message); this.name = "ModelDiscoveryError"; this.code = code; }
}
function fail(code, message) { throw new ModelDiscoveryError(code, message); }
function checkedApiKey(value) {
  if (value === undefined) return "";
  if (typeof value !== "string" || value.length > 8192 || /[\x00-\x1f\x7f]/.test(value)) fail("INVALID_KEY", "API Key 格式无效");
  return value.trim();
}
function normalizeDiscoveryRequest(input) {
  if (!input || typeof input !== "object" || Array.isArray(input)) fail("INVALID_INPUT", "模型列表请求格式无效");
  if (typeof input.baseUrl !== "string" || !input.baseUrl.trim() || input.baseUrl.length > 500 || /[\x00-\x1f\x7f?#]/.test(input.baseUrl)) fail("INVALID_URL", "模型服务地址无效，不能含查询参数或片段");
  let url;
  try { url = new URL(input.baseUrl.trim()); } catch { fail("INVALID_URL", "模型服务地址无效"); }
  if (!PROTOCOLS.has(input.wireApi)) fail("INVALID_PROTOCOL", "模型 API 格式无效");
  if (!["https:", "http:"].includes(url.protocol) || url.username || url.password || url.search || url.hash ||
      url.protocol === "http:" && !["localhost", "127.0.0.1", "[::1]"].includes(url.hostname)) {
    fail("INVALID_URL", "服务须使用 HTTPS；HTTP 仅允许本机，地址不能含账号或查询参数");
  }
  if (input.removeKey !== undefined && typeof input.removeKey !== "boolean") fail("INVALID_KEY", "密钥移除设置无效");
  return { baseUrl: url.href.replace(/\/+$/, ""), wireApi: input.wireApi, apiKey: checkedApiKey(input.apiKey), removeKey: input.removeKey === true };
}
function modelId(value) {
  return typeof value === "string" && value.trim() && value.length <= 120 && !/[\x00-\x1f\x7f]/.test(value) &&
    (typeof value.isWellFormed !== "function" || value.isWellFormed()) ? value.trim() : null;
}
const CONTEXT_WINDOW_FIELDS = Object.freeze(["context_window", "contextWindow", "context_length", "max_input_tokens"]);
function contextWindowMetadata(row) {
  const fields = CONTEXT_WINDOW_FIELDS.filter(field => Object.hasOwn(row, field));
  if (!fields.length) return { contextWindowStatus: "missing" };
  const values = fields.map(field => row[field]);
  if (values.some(value => !Number.isSafeInteger(value) || value < 8192 || value > 2000000))
    return { contextWindowStatus: "invalid", contextWindowFields: fields };
  if (values.some(value => value !== values[0])) return { contextWindowStatus: "conflict", contextWindowFields: fields };
  return { contextWindow: values[0], contextWindowStatus: "advertised", contextWindowSource: "models-api-advertised", contextWindowFields: fields };
}
// Service-declared capabilities beyond the context window. Each vendor spells
// them differently (DeepSeek/OpenAI-style input_modalities, Ark modalities and
// token_limits, Kimi supports_image_in, Anthropic capabilities/max_tokens,
// OpenRouter-style architecture/top_provider). Only fields the service actually
// returned are reported; conflicting spellings report nothing.
function agreed(values) {
  const known = values.filter(value => value !== undefined);
  if (!known.length) return undefined;
  return known.every(value => value === known[0]) ? known[0] : undefined;
}
function imageModality(value) {
  return Array.isArray(value) && value.length && value.every(item => typeof item === "string") ? value.includes("image") : undefined;
}
function boolOrUndefined(value) { return typeof value === "boolean" ? value : undefined; }
function outputLimit(value) { return Number.isSafeInteger(value) && value >= 1 && value <= 4000000 ? value : undefined; }
function advertisedCapabilities(row, anthropic, wireApi) {
  const result = {};
  const images = agreed([anthropic ? boolOrUndefined(row.capabilities?.image_input?.supported) : undefined, boolOrUndefined(row.supports_images), boolOrUndefined(row.supportsImages),
    boolOrUndefined(row.supports_image_in), imageModality(row.input_modalities), imageModality(row.modalities?.input_modalities), imageModality(row.architecture?.input_modalities)]);
  if (images !== undefined) result.supportsImages = images;
  const maxOutput = agreed([outputLimit(row.max_output_tokens), outputLimit(row.maxOutputTokens), outputLimit(row.token_limits?.max_output_token_length),
    anthropic ? outputLimit(row.max_tokens) : undefined, outputLimit(row.top_provider?.max_completion_tokens)]);
  if (maxOutput !== undefined) result.modelMaxOutputTokens = maxOutput;
  const levels = row.effort?.supported_levels, allowed = wireApi === "anthropic-messages" ? ANTHROPIC_EFFORT_LEVELS : REASONING_EFFORTS;
  if (Array.isArray(levels) && levels.length <= 16 && levels.every(level => typeof level === "string")) {
    const efforts = allowed.filter(level => levels.includes(level));
    if (efforts.length) {
      result.reasoningEfforts = efforts;
      if (typeof row.effort.default_level === "string" && efforts.includes(row.effort.default_level)) result.defaultReasoningEffort = row.effort.default_level;
    }
  }
  if (Object.keys(result).length) result.capabilitySource = "models-api";
  return result;
}
function metadata(row, anthropic, secret, wireApi) {
  const result = { id: modelId(row?.id) };
  if (!result.id || secret && result.id.includes(secret)) return null;
  const displayName = row.display_name ?? row.displayName;
  if (typeof displayName === "string" && displayName.trim() && displayName.length <= 160 && !/[\x00-\x1f\x7f]/.test(displayName) &&
      (typeof displayName.isWellFormed !== "function" || displayName.isWellFormed()) && (!secret || !displayName.includes(secret))) result.displayName = displayName.trim();
  const ownedBy = row.owned_by;
  if (typeof ownedBy === "string" && ownedBy.trim() && ownedBy.length <= 160 && !/[\x00-\x1f\x7f]/.test(ownedBy) &&
      (typeof ownedBy.isWellFormed !== "function" || ownedBy.isWellFormed()) && (!secret || !ownedBy.includes(secret))) result.ownedBy = ownedBy.trim();
  const created = anthropic ? row.created_at : row.created;
  if (anthropic && typeof created === "string" && created.length <= 64 && /^\d{4}-\d{2}-\d{2}T/.test(created)) {
    const value = Date.parse(created);
    if (Number.isFinite(value)) result.createdAt = new Date(value).toISOString();
  } else if (!anthropic && Number.isSafeInteger(created) && created >= 0 && created <= 8640000000000) {
    result.createdAt = new Date(created * 1000).toISOString();
  }
  Object.assign(result, contextWindowMetadata(row));
  Object.assign(result, advertisedCapabilities(row, anthropic, wireApi));
  const capabilities=discoveredProtocolCapabilities(row,wireApi);if(capabilities){result.protocolCapabilities=capabilities;result.protocolCapabilitiesSource="models-api-advertised";}
  return result;
}
function statusError(status) {
  if (status >= 300 && status < 400) fail("REDIRECT", "模型列表接口发生重定向，已停止请求；请填写最终服务地址");
  if (status === 401 || status === 403) fail("AUTH", `服务认证失败（HTTP ${status}），请检查 API Key 和模型目录权限`);
  if (status === 404) fail("UNAVAILABLE", "服务未提供模型列表接口（HTTP 404），可手动添加模型");
  if (status === 429) fail("RATE_LIMIT", "模型列表请求受限（HTTP 429），请稍后重试");
  if (status >= 500) fail("REMOTE_STATUS", `模型服务暂时不可用（HTTP ${status}），请稍后重试`);
  fail("REMOTE_STATUS", `模型列表请求失败（HTTP ${status}），请检查服务配置`);
}
async function readJson(response, state) {
  const length = response.headers.get("content-length");
  if (length && /^\d+$/.test(length) && Number(length) > LIMITS.bodyBytes - state.bytes) fail("BODY_LIMIT", "模型列表响应超过 2 MiB 限制");
  if (!response.body) fail("NO_DATA", "服务没有返回模型列表数据");
  const chunks = [], reader = response.body.getReader();
  try {
    while (true) {
      state.assertLive();
      const { value, done } = await reader.read();
      if (done) break;
      state.bytes += value.byteLength;
      if (state.bytes > LIMITS.bodyBytes) fail("BODY_LIMIT", "模型列表响应超过 2 MiB 限制");
      chunks.push(Buffer.from(value));
    }
    state.assertLive();
    let parsed;
    const body=Buffer.concat(chunks);
    try { parsed = JSON.parse(new TextDecoder("utf-8", { fatal: true }).decode(body)); }
    catch { fail("INVALID_DATA", "服务未返回有效的模型列表 JSON 数据"); }
    state.assertLive();
    return {data:parsed,responseHash:createHash("sha256").update(body).digest("hex"),observedAt:Date.now()};
  } finally {
    // Cancellation must never extend the whole-fetch deadline.
    try { Promise.resolve(reader.cancel()).catch(() => {}); } catch {}
    reader.releaseLock();
  }
}

async function fetchRemoteModels(input, { apiKey = "", assertCurrent = () => {}, fetchImpl = globalThis.fetch, onPage = null } = {}) {
  const request = normalizeDiscoveryRequest(input), key = checkedApiKey(apiKey);
  if(onPage!==null&&typeof onPage!=="function")fail("INVALID_INPUT","模型目录内部观察合同无效");
  if (typeof fetchImpl !== "function") fail("NETWORK", "模型列表网络服务尚未就绪，请重新打开应用");
  const anthropic = request.wireApi === "anthropic-messages", controller = new AbortController();
  const deadline = Date.now() + LIMITS.timeoutMs;
  const assertLive = () => { if (controller.signal.aborted || Date.now() >= deadline) fail("TIMEOUT", "拉取模型列表超时，请稍后重试"); };
  const timer = setTimeout(() => controller.abort(), LIMITS.timeoutMs);
  const models = [], seenIds = new Set(), seenCursors = new Set(), state = { bytes: 0, assertLive };
  let cursor, inspected = 0, truncated = false;
  try {
    for (let page = 0; page < LIMITS.pages; page++) {
      assertLive();
      assertCurrent();
      const endpoint = new URL(modelApiEndpoint(request,"models"));
      if (anthropic) { endpoint.searchParams.set("limit", "100"); if (cursor) endpoint.searchParams.set("after_id", cursor); }
      const response = await fetchImpl(endpoint.href, {
        method: "GET", redirect: "manual", signal: controller.signal,
        headers: { accept: "application/json", ...modelApiAuthHeaders(request.wireApi,key,{requiredBeta:anthropic?ANTHROPIC_COMPACTION_BETA:null}) },
      });
      assertLive();
      if (!response.ok) { try { Promise.resolve(response.body?.cancel()).catch(() => {}); } catch {} statusError(response.status); }
      const receipt = await readJson(response, state),data=receipt.data;
      assertCurrent();
      if (!data || typeof data !== "object" || Array.isArray(data) || !Array.isArray(data.data)) fail("NO_DATA", "服务没有返回模型列表 data 数据");
      // Private main-process callback: exact complete JSON bytes, not metadata reserialization.
      // The returned renderer catalog never includes raw data or this receipt.
      if(anthropic&&onPage)onPage({data,responseHash:receipt.responseHash,observedAt:receipt.observedAt,sourceBinding:{baseUrl:request.baseUrl,wireApi:request.wireApi,beta:ANTHROPIC_COMPACTION_BETA,modelsEndpoint:endpoint.href}});
      assertCurrent();
      for (const row of data.data) {
        if (inspected >= LIMITS.items) { truncated = true; break; }
        inspected++;
        if (!row || typeof row !== "object" || Array.isArray(row)) continue;
        const item = metadata(row, anthropic, key, request.wireApi);
        if (item && !seenIds.has(item.id)) { seenIds.add(item.id); models.push(item); }
      }
      if (!anthropic) { truncated ||= data.has_more === true; break; }
      if (typeof data.has_more !== "boolean") fail("INVALID_PAGE", "服务未返回有效的模型列表分页信息");
      if (!data.has_more) break;
      if (inspected >= LIMITS.items || page + 1 >= LIMITS.pages) { truncated = true; break; }
      const next = modelId(data.last_id);
      if (data.data.length === 0 || !next || key && next.includes(key) || next === cursor || seenCursors.has(next)) fail("INVALID_PAGE", "模型列表分页未正常推进，请稍后重试");
      seenCursors.add(next); cursor = next;
    }
    assertLive(); assertCurrent();
    if (!models.length) fail("NO_MODELS", "服务未返回有效的模型 ID，可手动添加模型");
    return { models, fetchedAt: new Date().toISOString(), source: "remote", truncated };
  } catch (error) {
    controller.abort();
    if (error instanceof ModelDiscoveryError) throw error;
    if (Date.now() >= deadline || error?.name === "AbortError" || error?.name === "TimeoutError") fail("TIMEOUT", "拉取模型列表超时，请稍后重试");
    fail("NETWORK", "无法连接模型列表接口，请检查网络和服务地址");
  } finally { clearTimeout(timer); }
}

module.exports = { fetchRemoteModels, normalizeDiscoveryRequest, checkedApiKey, ModelDiscoveryError, LIMITS };
