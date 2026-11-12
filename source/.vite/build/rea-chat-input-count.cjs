"use strict";

const { createHash, randomUUID } = require("node:crypto");
const MAX_BODY_BYTES = 16 * 1024 * 1024;
const MAX_REPLY_BYTES = 64 * 1024;
const COUNT_TIMEOUT_MS = 10000;
const TOKEN_COUNTING_BETA = "token-counting-2024-11-01";
const SIGNED_COMPACTION_BETA = "compact-2026-09-04";
const sha = value => createHash("sha256").update(value).digest("hex");
const hash = value => sha(JSON.stringify(value));
const object = value => value !== null && typeof value === "object" && !Array.isArray(value);
const fail = (code, message) => Object.assign(Error(message), { code });
const clone = value => JSON.parse(JSON.stringify(value));

// These are count-endpoint fields, not a copy of generation request options.
// Kept blocks, images, tool results, signatures and encrypted data are copied
// verbatim. Never estimate their tokens from visible strings or byte lengths.
const INPUT_FIELDS = Object.freeze({
  responses: new Set(["model", "input", "instructions", "parallel_tool_calls", "personality", "reasoning", "text", "tool_choice", "tools", "truncation"]),
  "anthropic-messages": new Set(["model", "messages", "system", "tools", "tool_choice", "thinking", "output_config", "output_format", "cache_control", "context_management", "mcp_servers", "speed"]),
});
const GENERATION_ONLY = Object.freeze({
  responses: new Set(["stream", "store", "include", "max_output_tokens", "max_tool_calls", "background", "temperature", "top_p", "top_logprobs", "metadata", "service_tier", "safety_identifier", "user", "prompt_cache_key", "prompt_cache_retention", "prompt_cache_options"]),
  "anthropic-messages": new Set(["stream", "max_tokens", "stop_sequences", "temperature", "top_p", "top_k", "metadata", "service_tier"]),
});

function configurationIdentity(settings, key) {
  return hash({ baseUrl: settings.baseUrl, model: settings.model, wireApi: settings.wireApi,
    key: sha(key ?? ""), reasoningEffort: settings.reasoningEffort ?? null,
    configurationRevision: settings.configurationRevision ?? settings.providerRevision ?? null,
    contextWindow: settings.contextWindow ?? null, autoCompactTokenLimit: settings.autoCompactTokenLimit ?? null });
}

function countPayload(settings, body, requiredBeta = null) {
  if (!object(body) || !INPUT_FIELDS[settings?.wireApi] || body.model !== settings.model)
    throw fail("INPUT_COUNT_PROTOCOL", "当前模型没有可核对的输入计数协议");
  const serialized = JSON.stringify(body);
  if (typeof serialized !== "string" || Buffer.byteLength(serialized) > MAX_BODY_BYTES)
    throw fail("INPUT_COUNT_BOUND", "当前输入超过计数请求的有界限制，原上下文保留");
  const actual = JSON.parse(serialized), allowed = INPUT_FIELDS[settings.wireApi], skipped = GENERATION_ONLY[settings.wireApi];
  const unknown = Object.keys(actual).filter(field => !allowed.has(field) && !skipped.has(field));
  if (unknown.length) throw fail("INPUT_COUNT_FIELDS", "当前模型请求含尚未接入计数合同的字段，未使用旧计数代替");
  const payload = Object.fromEntries(Object.entries(actual).filter(([field]) => allowed.has(field)));
  const messages = settings.wireApi === "responses" ? payload.input : payload.messages;
  if (!Array.isArray(messages) || messages.length < 1 || messages.length > 131072)
    throw fail("INPUT_COUNT_INPUT", "当前输入计数缺少完整消息或工具结果");
  let beta = null;
  if (settings.wireApi === "anthropic-messages") {
    if (messages.length > 100000) throw fail("INPUT_COUNT_BOUND", "Anthropic消息数量超过计数协议限制");
    if (requiredBeta != null && typeof requiredBeta !== "string") throw fail("INPUT_COUNT_BETA", "当前Anthropic签名协议头无法核对");
    const betas = requiredBeta == null ? [] : requiredBeta.split(",").map(value => value.trim()).filter(Boolean);
    if (betas.some(value => !/^[a-z0-9][a-z0-9-]{0,95}$/.test(value)))
      throw fail("INPUT_COUNT_BETA", "当前Anthropic签名协议头无法核对");
    if (messages.some(message => Array.isArray(message?.content) && message.content.some(block => block?.type === "compaction"))
        && !betas.includes(SIGNED_COMPACTION_BETA))
      throw fail("INPUT_COUNT_BETA", "当前压缩块缺少原按需签名协议，未发送输入计数");
    // Client-owned Chat bodies do not use server context editing. Its token
    // count can describe a transformed input and needs its own stream contract.
    if (payload.context_management != null || payload.mcp_servers != null)
      throw fail("INPUT_COUNT_SERVER_CONTEXT", "服务端上下文编辑或远端MCP计数尚未接入，原上下文保留");
    beta = [...new Set([...betas, TOKEN_COUNTING_BETA])].join(",");
  }
  return { bodyHash: sha(serialized), payload, payloadHash: hash(payload), itemCount: messages.length, beta,
    suffix: settings.wireApi === "responses" ? "/responses/input_tokens" : "/messages/count_tokens" };
}

function withSignal(promise, signal) {
  if (signal.aborted) return Promise.reject(signal.reason);
  return new Promise((resolve, reject) => {
    const abort = () => reject(signal.reason ?? fail("INPUT_COUNT_STOPPED", "输入计数已停止"));
    signal.addEventListener("abort", abort, { once: true });
    Promise.resolve(promise).then(resolve, reject).finally(() => signal.removeEventListener("abort", abort));
  });
}

async function boundedJson(response, signal) {
  if (!response.headers.get("content-type")?.toLowerCase().includes("json"))
    throw fail("INPUT_COUNT_RESPONSE", "模型服务没有返回输入计数JSON，原上下文保留");
  const chunks = []; let bytes = 0;
  const reader = response.body?.getReader?.();
  if (!reader) throw fail("INPUT_COUNT_RESPONSE", "模型输入计数没有完整响应正文");
  try {
    while (true) {
      if (signal.aborted) throw signal.reason;
      const value = await withSignal(reader.read(), signal); if (value.done) break;
      bytes += value.value.byteLength;
      if (bytes > MAX_REPLY_BYTES) throw fail("INPUT_COUNT_RESPONSE_BOUND", "模型输入计数响应超过读取限制");
      chunks.push(Buffer.from(value.value));
    }
    if (signal.aborted) throw signal.reason;
    return { value: JSON.parse(Buffer.concat(chunks).toString("utf8")), responseHash: sha(Buffer.concat(chunks)) };
  } finally { try { reader.cancel().catch(() => {}); } catch {} reader.releaseLock(); }
}

function publicWitness(witness) {
  const fields = ["version", "id", "kind", "status", "threadId", "requestId", "assistantId", "roundIndex", "branchRevision",
    "protocol", "model", "inputTokens", "bodyHash", "payloadHash", "itemCount", "startedAt", "observedAt", "errorCode"];
  return Object.fromEntries(fields.filter(field => witness[field] !== undefined).map(field => [field, witness[field]]));
}

function createInputCounter({ fetchImpl = fetch, now = Date.now, maxCounts = 24 } = {}) {
  if (!Number.isSafeInteger(maxCounts) || maxCounts < 1 || maxCounts > 24) throw Error("输入计数次数限制无效");
  const attempts = new Map(); let submitted = 0, unavailable = false;
  async function count({ body, settings, key, owner, requiredBeta = null, assertCurrent, signal }) {
    if (!object(owner) || !Number.isSafeInteger(owner.roundIndex) || owner.roundIndex < 0 || owner.roundIndex >= 12
        || !Number.isSafeInteger(owner.branchRevision) || owner.branchRevision < 0 || [owner.threadId, owner.requestId, owner.assistantId].some(id => typeof id !== "string" || !/^[0-9a-f-]{36}$/i.test(id))
        || typeof assertCurrent !== "function" || !signal)
      throw fail("INPUT_COUNT_OWNER", "输入计数缺少当前模型回合归属");
    assertCurrent(); if (signal.aborted) throw signal.reason;
    const fingerprint = configurationIdentity(settings, key);
    let prepared;
    try { prepared = countPayload(settings, body, requiredBeta); }
    catch (error) { return { version: 1, id: randomUUID(), kind: "current-request-input-count", status: "unavailable",
      ...owner, protocol: settings.wireApi, model: settings.model, startedAt: now(), observedAt: now(), errorCode: error.code ?? "INPUT_COUNT_REQUEST" }; }
    const attemptKey = hash({ owner, fingerprint, bodyHash: prepared.bodyHash, payloadHash: prepared.payloadHash, beta: prepared.beta });
    const existing = attempts.get(attemptKey);
    if (existing) {
      assertCurrent();
      if (existing.status === "complete" && hash(body) === prepared.bodyHash) return { ...clone(existing), reused: true };
      return { ...publicWitness(existing), reused: true };
    }
    if (unavailable || submitted >= maxCounts) return { version: 1, id: randomUUID(), kind: "current-request-input-count", status: "unavailable",
      ...owner, protocol: settings.wireApi, model: settings.model, bodyHash: prepared.bodyHash, payloadHash: prepared.payloadHash,
      startedAt: now(), observedAt: now(), errorCode: unavailable ? "INPUT_COUNT_REPLY_UNAVAILABLE" : "INPUT_COUNT_BUDGET" };
    const witness = { version: 1, id: randomUUID(), kind: "current-request-input-count", status: "in_progress", ...owner,
      protocol: settings.wireApi, model: settings.model, configIdentity: fingerprint, bodyHash: prepared.bodyHash,
      payloadHash: prepared.payloadHash, itemCount: prepared.itemCount, beta: prepared.beta, startedAt: now() };
    attempts.set(attemptKey, witness); submitted++;
    const controller = new AbortController(), abort = () => controller.abort(signal.reason ?? fail("INPUT_COUNT_STOPPED", "输入计数已停止"));
    signal.addEventListener("abort", abort, { once: true }); if (signal.aborted) abort();
    const timer = setTimeout(() => controller.abort(fail("INPUT_COUNT_TIMEOUT", "当前输入计数结果未确认，原上下文保留")), COUNT_TIMEOUT_MS); timer.unref?.();
    try {
      assertCurrent(); if (controller.signal.aborted) throw controller.signal.reason;
      const posted = fetchImpl(settings.baseUrl.replace(/\/+$/, "") + prepared.suffix, {
        method: "POST", redirect: "error", signal: controller.signal,
        headers: { "content-type": "application/json", accept: "application/json",
          ...(settings.wireApi === "anthropic-messages" ? { "anthropic-version": "2023-06-01", "anthropic-beta": prepared.beta,
            ...(key ? { "x-api-key": key } : {}) } : key ? { authorization: "Bearer " + key } : {}) },
        body: JSON.stringify(prepared.payload),
      });
      // A timeout marks this one submission unknown. The original request is
      // not replayed, even if a custom fetch implementation settles late.
      Promise.resolve(posted).then(response => { if (controller.signal.aborted) try { response.body?.cancel?.().catch(() => {}); } catch {} }, () => {});
      const response = await withSignal(posted, controller.signal);
      if (!response.ok) { try { response.body?.cancel?.().catch(() => {}); } catch {} throw fail("INPUT_COUNT_HTTP", "当前服务尚未确认输入计数能力，原上下文保留"); }
      const { value, responseHash } = await boundedJson(response, controller.signal);
      if (!object(value) || !Number.isSafeInteger(value.input_tokens) || value.input_tokens < 0
          || settings.wireApi === "responses" && value.object !== "response.input_tokens")
        throw fail("INPUT_COUNT_RESPONSE", "模型服务输入计数不完整，未使用旧用量代替");
      if (controller.signal.aborted || signal.aborted) throw controller.signal.reason ?? signal.reason;
      assertCurrent();
      if (hash(body) !== prepared.bodyHash) throw fail("INPUT_COUNT_CHANGED", "输入计数期间当前请求已变化，结果未采用");
      Object.assign(witness, { status: "complete", inputTokens: value.input_tokens, responseHash, observedAt: now() });
      return clone(witness);
    } catch (error) {
      Object.assign(witness, { status: signal.aborted ? "interrupted" : "unavailable", observedAt: now(), errorCode: error.code ?? "INPUT_COUNT_UNCONFIRMED" });
      unavailable = true;
      if (signal.aborted) throw signal.reason ?? error;
      assertCurrent(); return publicWitness(witness);
    } finally { clearTimeout(timer); signal.removeEventListener("abort", abort); controller.abort(); }
  }
  return Object.freeze({ count, publicWitness, observation: () => ({ submitted, unavailable, maxCounts }) });
}

module.exports = { createInputCounter, countPayload, publicWitness, configurationIdentity, INPUT_COUNT_MAX_BYTES: MAX_BODY_BYTES };
