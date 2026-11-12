"use strict";

const { projectError } = require("./rea-responses-metadata.cjs");
const MAX_ERROR_BYTES = 64 * 1024;
const ERROR_READ_MS = 1500;
const MAX_PUBLIC_MESSAGE_CHARS = 500;

// Provider error text is shown to the user only after removing credential-like
// material and control characters, then truncating. Keys never become messages.
function sanitizeProviderMessage(value) {
  if (typeof value !== "string") return null;
  let text = value
    .replace(/[\u0000-\u0008\u000b-\u001f\u007f]+/g, " ")
    .replace(/\b(Bearer|Basic|Token)\s+[A-Za-z0-9._~+\/=-]{6,}/gi, "$1 [已隐藏]")
    .replace(/\b(api[_-]?key|x-api-key|access[_-]?token|secret|password|authorization)(["']?\s*[:=]\s*["']?)[^\s"',;&]+/gi, "$1$2[已隐藏]")
    .replace(/([?&](?:key|api_key|token|access_token)=)[^&\s"']+/gi, "$1[已隐藏]")
    .replace(/\b(?:sk|pk|rk|ak)-(?:[A-Za-z0-9]+-)*[A-Za-z0-9_-]{8,}/g, "[已隐藏]")
    .replace(/\bAIza[0-9A-Za-z_-]{20,}/g, "[已隐藏]")
    .replace(/\beyJ[A-Za-z0-9_-]{8,}\.[A-Za-z0-9_-]{8,}(?:\.[A-Za-z0-9_-]+)?/g, "[已隐藏]")
    .replace(/\b[A-Za-z0-9_-]{40,}\b/g, "[已隐藏]")
    .replace(/\s+/g, " ").trim();
  if (!text) return null;
  if (text.length > MAX_PUBLIC_MESSAGE_CHARS) text = text.slice(0, MAX_PUBLIC_MESSAGE_CHARS) + "…";
  return text;
}

function providerMessage(parsed) {
  if (typeof parsed === "string") return parsed;
  if (parsed == null || typeof parsed !== "object") return null;
  const error = parsed.error;
  if (typeof error === "string") return error;
  if (error && typeof error === "object" && typeof error.message === "string") return error.message;
  if (typeof parsed.message === "string") return parsed.message;
  if (Array.isArray(parsed) && parsed[0] && typeof parsed[0] === "object") return providerMessage(parsed[0]);
  return null;
}

function fallbackType(status) {
  if (status === 401) return "authentication_error";
  if (status === 403) return "permission_error";
  if (status === 404) return "not_found_error";
  if (status === 408) return "timeout_error";
  if (status === 429) return "rate_limit_error";
  return status < 500 ? "invalid_request_error" : "server_error";
}

async function upstreamFailure(upstream) {
  const providerStatus = Number.isInteger(upstream.status) && upstream.status >= 400 && upstream.status <= 599
    ? upstream.status : 502;
  // A provider 422 is a deterministic parameter refusal; relaying it as 400
  // keeps the client from retrying the identical request. The message keeps
  // the provider's original status.
  const status = providerStatus === 422 ? 400 : providerStatus;
  const result = { status, error: { type: fallbackType(status), code: "upstream_http_error",
    message: `模型服务返回 HTTP ${providerStatus}。` } };
  const chunks = [];
  let size = 0, copy, reader, timer;
  try {
    const contentType = upstream.headers?.get?.("content-type")?.toLowerCase() ?? "";
    const json = contentType.includes("json"), plain = contentType.startsWith("text/plain");
    if (!upstream.body || !json && !plain) return result;
    reader = upstream.body.getReader();
    const deadline = new Promise(resolve => {
      timer = setTimeout(() => resolve({ expired: true }), ERROR_READ_MS);
      timer.unref?.();
    });
    for (;;) {
      const next = await Promise.race([reader.read(), deadline]);
      if (next.expired) return result;
      if (next.done) break;
      size += next.value.byteLength;
      if (size > MAX_ERROR_BYTES) return result;
      chunks.push(Buffer.from(next.value));
    }
    copy = Buffer.concat(chunks, size);
    const text = copy.toString("utf8");
    let parsed = text;
    if (json) {
      try { parsed = JSON.parse(text); } catch { parsed = text; }
      if (parsed !== text) {
        const projected = projectError(parsed?.error ?? parsed);
        if (projected.errorType != null) result.error.type = projected.errorType;
        if (projected.errorCode != null) result.error.code = projected.errorCode;
      }
    }
    const detail = sanitizeProviderMessage(providerMessage(parsed));
    if (detail) {
      result.error.message = `模型服务返回 HTTP ${providerStatus}：${detail}`;
    }
  } catch {
    // Oversized/unreadable upstream text keeps the status-only public message.
  } finally {
    clearTimeout(timer);
    copy?.fill(0);
    for (const chunk of chunks) chunk.fill(0);
    // Cancellation must not make an already-known error status wait forever.
    try { void (reader ? reader.cancel() : upstream.body?.cancel())?.catch(() => {}); } catch {}
    try { reader?.releaseLock(); } catch {}
  }
  return result;
}

const streamErrors = new WeakMap();
function providerStreamError(value) {
  const projected = projectError(value);
  const error = new Error("Model service stream failed.");
  let detail = null;
  try { detail = sanitizeProviderMessage(providerMessage(value && typeof value === "object" && !Array.isArray(value) && value.error == null ? { error: value } : value)); } catch {}
  streamErrors.set(error, { type: projected.errorType, code: projected.errorCode, message: detail });
  return error;
}

function localFailure(phase, error) {
  const request = phase === "request";
  const projected = error != null && (typeof error === "object" || typeof error === "function")
    ? streamErrors.get(error) : null;
  // Request-phase failures are deterministic local translation/capability
  // refusals. HTTP 400 marks them non-retryable, so the client does not
  // reconnect five times with the same request.
  return { status: request ? 400 : 502,
    error: { type: projected?.type ?? (request ? "invalid_request_error" : "server_error"),
      code: projected?.code ?? "gateway_error",
      message: request ? "本地模型网关无法转换此请求，原请求未发送给模型服务。"
        : projected?.message ? `模型服务流式回复中返回错误：${projected.message}`
        : phase === "stream" ? "Model service stream could not be completed."
          : "Model service could not be reached." } };
}

module.exports = { upstreamFailure, localFailure, providerStreamError, sanitizeProviderMessage };
