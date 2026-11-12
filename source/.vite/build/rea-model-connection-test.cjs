"use strict";

const { normalizeDiscoveryRequest, checkedApiKey } = require("./rea-model-discovery.cjs");
const LIMITS = Object.freeze({ timeoutMs: 12000, bodyBytes: 2 * 1024 * 1024, errorBytes: 64 * 1024, outputTokens: 32 });
const PROMPT = "Reply with OK.";
class ModelConnectionTestError extends Error {
  constructor(code, message) { super(message); this.name = "ModelConnectionTestError"; this.code = code; }
}
const fail = (code, message) => { throw new ModelConnectionTestError(code, message); };

function safeText(value, key, limit) {
  if (typeof value !== "string") return "";
  let text = value;
  if (key) for (const secret of new Set([key, encodeURIComponent(key)])) text = text.split(secret).join("[已隐藏]");
  return text.slice(0, 2048).replace(/[\x00-\x1f\x7f-\x9f]/g, " ")
    .replace(/\bBearer\s+[^\s,;"']+/gi, "Bearer [已隐藏]")
    .replace(/\b(?:api[_-]?key|access[_-]?token|refresh[_-]?token|authorization|token)\s*[:=]\s*[^\s,;"']+/gi, "凭据=[已隐藏]")
    .replace(/\b(?:sk-|sess-|token-)[A-Za-z0-9_-]{4,}/g, "[已隐藏]")
    .replace(/[A-Za-z0-9_+/=-]{40,}/g, "[已隐藏]").trim().slice(0, limit);
}
function remoteError(value, key, fallback) {
  const error = value?.error ?? value;
  const code = safeText(error?.code, key, 80), message = safeText(error?.message, key, 400);
  return [fallback, code && `错误码：${code}`, message].filter(Boolean).join("；");
}
function httpMessage(status) {
  if (status === 401 || status === 403) return `服务认证失败（HTTP ${status}），请检查 API Key 和模型权限`;
  if (status === 404) return "接口或模型不存在（HTTP 404），请检查服务地址、API 格式和模型 ID";
  if (status === 429) return "服务限制了测试请求（HTTP 429），请稍后重试或检查额度";
  if (status >= 500) return `模型服务暂时不可用（HTTP ${status}）`;
  return `模型测试请求失败（HTTP ${status}）`;
}
function requestBody(request, model) {
  if (request.wireApi === "responses") return { model, input: PROMPT, stream: true, store: false, max_output_tokens: LIMITS.outputTokens };
  const messages = [{ role: "user", content: PROMPT }];
  if (request.wireApi === "anthropic-messages") return { model, messages, stream: true, max_tokens: LIMITS.outputTokens };
  const official = new URL(request.baseUrl).hostname === "api.openai.com";
  return { model, messages, stream: true, [official ? "max_completion_tokens" : "max_tokens"]: LIMITS.outputTokens };
}
const cancelBody = body => { try { Promise.resolve(body?.cancel()).catch(() => {}); } catch {} };

async function errorDetails(response, state, key, fallback) {
  if (!response.body || !response.headers.get("content-type")?.toLowerCase().includes("json")) { cancelBody(response.body); return fallback; }
  const reader = response.body.getReader(), chunks = [];
  let bytes = 0;
  try {
    const length = response.headers.get("content-length");
    if (length && /^\d+$/.test(length) && Number(length) > LIMITS.errorBytes) return fallback;
    while (true) {
      state.check();
      const part = await state.wait(reader.read());
      state.check();
      if (part.done) break;
      bytes += part.value.byteLength;
      if (bytes > LIMITS.errorBytes) return fallback;
      chunks.push(Buffer.from(part.value));
    }
    let parsed;
    try { parsed = JSON.parse(new TextDecoder("utf-8", { fatal: true }).decode(Buffer.concat(chunks))); }
    catch { return fallback; }
    return remoteError(parsed?.error, key, fallback);
  } finally {
    for (const chunk of chunks) chunk.fill(0);
    try { Promise.resolve(reader.cancel()).catch(() => {}); } catch {}
    try { reader.releaseLock(); } catch {}
  }
}

async function inspectStream(response, protocol, state, key) {
  const reader = response.body.getReader(), decoder = new TextDecoder("utf-8", { fatal: true });
  let buffer = "", event = null, data = [], skipLf = false, bytes = 0;
  let chatFinish = null, chatChoice = false, anthropicStarted = false, anthropicStop = null;
  const blocks = new Set();
  const finish = limited => ({ success: !limited, requestAccepted: true, limited,
    message: limited ? "服务已接受测试请求，但短测试达到 32 token 上限；未确认完整回复" : "模型连接正常，短测试已完整结束" });
  const parse = () => {
    if (!data.length) { event = null; return null; }
    const raw = data.join("\n"), type = event; data = []; event = null;
    if (protocol === "openai-chat-completions" && raw === "[DONE]") {
      if (!chatChoice || !["stop", "length"].includes(chatFinish)) fail("INCOMPLETE_STREAM", "服务结束了测试流，但没有返回有效的完成状态");
      return finish(chatFinish === "length");
    }
    let value;
    try { value = JSON.parse(raw); } catch { fail("INVALID_STREAM", "服务返回的流式数据格式无效，请核对 API 格式"); }
    if (!value || typeof value !== "object" || Array.isArray(value)) fail("INVALID_STREAM", "服务返回的流式数据格式无效");
    const kind = value.type ?? type;
    if (value.error || kind === "error" || kind === "response.failed" || kind === "response.cancelled") {
      fail("REMOTE_ERROR", remoteError(value.response?.error ?? value.error ?? value, key, "模型服务未完成测试请求"));
    }
    if (protocol === "responses") {
      if (value.item?.type?.endsWith("_call") || value.response?.output?.some(item => item?.type?.endsWith("_call"))) fail("UNEXPECTED_TOOL", "服务返回了工具调用，短测试未执行任何工具");
      if (kind === "response.completed") {
        if (value.response?.status !== "completed") fail("INVALID_STREAM", "服务的完成事件缺少有效响应状态");
        return finish(false);
      }
      if (kind === "response.incomplete") {
        if (value.response?.status === "incomplete" && value.response?.incomplete_details?.reason === "max_output_tokens") return finish(true);
        fail("INCOMPLETE_STREAM", "服务未完整完成测试请求，请检查模型配置或稍后重试");
      }
    } else if (protocol === "openai-chat-completions") {
      if (!Array.isArray(value.choices)) fail("INVALID_STREAM", "服务未返回 Chat Completions 流式数据");
      for (const choice of value.choices) {
        if (choice?.index !== 0) continue;
        chatChoice = true;
        if (choice.delta?.tool_calls?.length || choice.delta?.function_call) fail("UNEXPECTED_TOOL", "服务返回了工具调用，短测试未执行任何工具");
        if (choice.finish_reason != null) {
          if (chatFinish != null && chatFinish !== choice.finish_reason) fail("INVALID_STREAM", "服务返回了冲突的完成状态");
          chatFinish = choice.finish_reason;
        }
      }
    } else {
      if (kind === "message_start") anthropicStarted = value.message?.role === "assistant";
      if (kind === "content_block_start") {
        if (["tool_use", "server_tool_use"].includes(value.content_block?.type)) fail("UNEXPECTED_TOOL", "服务返回了工具调用，短测试未执行任何工具");
        if (!Number.isInteger(value.index) || blocks.has(value.index)) fail("INVALID_STREAM", "服务返回了无效内容块");
        blocks.add(value.index);
      }
      if (kind === "content_block_stop" && !blocks.delete(value.index)) fail("INVALID_STREAM", "服务结束了未开始的内容块");
      if (kind === "message_delta") anthropicStop = value.delta?.stop_reason ?? anthropicStop;
      if (kind === "message_stop") {
        if (!anthropicStarted || blocks.size || !["end_turn", "max_tokens"].includes(anthropicStop)) fail("INCOMPLETE_STREAM", "服务结束了测试流，但没有返回有效的完成状态");
        return finish(anthropicStop === "max_tokens");
      }
    }
    return null;
  };
  try {
    const length = response.headers.get("content-length");
    if (length && /^\d+$/.test(length) && Number(length) > LIMITS.bodyBytes) fail("BODY_LIMIT", "模型测试响应超过 2 MiB 限制");
    while (true) {
      state.check();
      const part = await state.wait(reader.read()); state.check();
      if (part.done) break;
      bytes += part.value.byteLength;
      if (bytes > LIMITS.bodyBytes) fail("BODY_LIMIT", "模型测试响应超过 2 MiB 限制");
      let text;
      try { text = decoder.decode(part.value, { stream: true }); } catch { fail("INVALID_STREAM", "服务返回了无效 UTF-8 流式数据"); }
      if (skipLf && text.length) { if (text[0] === "\n") text = text.slice(1); skipLf = false; }
      buffer += text;
      let at;
      while ((at = buffer.search(/[\r\n]/)) >= 0) {
        const line = buffer.slice(0, at), cr = buffer[at] === "\r", ending = cr && buffer[at + 1] === "\n" ? 2 : 1;
        skipLf = cr && at + 1 === buffer.length; buffer = buffer.slice(at + ending);
        if (line === "") { const result = parse(); if (result) { state.check(); return result; } }
        else if (line.startsWith("event:")) event = line.slice(6).replace(/^ /, "");
        else if (line.startsWith("data:")) data.push(line.slice(5).replace(/^ /, ""));
      }
    }
    fail("INCOMPLETE_STREAM", "模型测试流提前断开，未收到完整结束事件");
  } finally {
    try { Promise.resolve(reader.cancel()).catch(() => {}); } catch {}
    try { reader.releaseLock(); } catch {}
  }
}

async function testModelConnection(input, { apiKey = "", assertCurrent = () => {}, fetchImpl = globalThis.fetch, signal } = {}) {
  const started = Date.now(); let protocol = "", model = "", endpoint = "", key = "", controller, timer, cancelExternal;
  const result = fields => ({ success: false, requestAccepted: false, limited: false, ...fields,
    protocol, model, endpoint, elapsedMs: Date.now() - started, checkedAt: new Date().toISOString() });
  try {
    const request = normalizeDiscoveryRequest(input); protocol = request.wireApi; key = checkedApiKey(apiKey);
    if (typeof input.model !== "string" || !input.model.trim() || input.model.length > 120 || /[\x00-\x1f\x7f]/.test(input.model) ||
        typeof input.model.isWellFormed === "function" && !input.model.isWellFormed() || key && input.model.includes(key)) fail("INVALID_MODEL", "请填写有效的模型 ID");
    model = input.model.trim();
    const suffix = { responses: "responses", "openai-chat-completions": "chat/completions", "anthropic-messages": "messages" }[protocol];
    const requestEndpoint=protocol==="openai-chat-completions"?require("./rea-chat-openai-compatible-protocol.cjs").openaiCompatibleEndpoint(request.baseUrl):`${request.baseUrl}/${suffix}`;
    endpoint = safeText(requestEndpoint, key, 700);
    if (typeof fetchImpl !== "function" || typeof assertCurrent !== "function") fail("NETWORK", "模型测试服务尚未就绪，请重新打开应用");
    controller = new AbortController();
    const deadline = started + LIMITS.timeoutMs;
    const interrupted = new Promise((_, reject) => controller.signal.addEventListener("abort", () => reject(controller.signal.reason), { once: true }));
    interrupted.catch(() => {});
    const state = { check: () => {
      try { assertCurrent(); } catch { fail("STALE", "模型配置已变化，本次测试已取消，请重新测试"); }
      if (controller.signal.aborted) throw controller.signal.reason;
      if (Date.now() >= deadline) fail("TIMEOUT", "模型测试超过 12 秒，请检查服务或稍后重试");
    }, wait: promise => Promise.race([promise, interrupted]) };
    timer = setTimeout(() => controller.abort(new ModelConnectionTestError("TIMEOUT", "模型测试超过 12 秒，请检查服务或稍后重试")), Math.max(0, deadline - Date.now()));
    if (signal) {
      cancelExternal = () => controller.abort(new ModelConnectionTestError("CANCELED", "模型测试已取消"));
      if (signal.aborted) cancelExternal(); else signal.addEventListener("abort", cancelExternal, { once: true });
    }
    state.check();
    const response = await state.wait(fetchImpl(requestEndpoint, {
      method: "POST", redirect: "manual", signal: controller.signal,
      headers: { accept: "text/event-stream", "content-type": "application/json", ...(protocol === "anthropic-messages"
        ? { "anthropic-version": "2023-06-01", ...(key ? { "x-api-key": key } : {}) }
        : key ? { authorization: `Bearer ${key}` } : {}) },
      body: JSON.stringify(requestBody(request, model))
    }));
    state.check();
    if (response.redirected || response.status >= 300 && response.status < 400 || response.url && new URL(response.url).href !== new URL(requestEndpoint).href) {
      cancelBody(response.body); fail("REDIRECT", "模型测试接口发生重定向，已停止请求；请填写最终服务地址");
    }
    if (!response.ok) return result({ message: await errorDetails(response, state, key, httpMessage(response.status)) });
    if (!response.body || !response.headers.get("content-type")?.toLowerCase().includes("text/event-stream")) {
      return result({ message: await errorDetails(response, state, key, "服务未返回流式模型响应，请核对 API 格式") });
    }
    const outcome = await inspectStream(response, protocol, state, key); state.check();
    return result(outcome);
  } catch (error) {
    return result({ message: error instanceof ModelConnectionTestError ? error.message :
      error?.name === "ModelDiscoveryError" ? safeText(error.message, key, 400) : "无法完成模型测试，请检查网络、服务地址和 API 格式" });
  } finally {
    clearTimeout(timer); signal?.removeEventListener("abort", cancelExternal);
    controller?.abort(new ModelConnectionTestError("CANCELED", "模型测试已结束"));
  }
}

module.exports = { testModelConnection, ModelConnectionTestError, LIMITS };
