"use strict";

const { projectError } = require("./rea-responses-metadata.cjs");
const MAX_ERROR_BYTES = 64 * 1024;
const ERROR_READ_MS = 1500;

function fallbackType(status) {
  if (status === 401) return "authentication_error";
  if (status === 403) return "permission_error";
  if (status === 404) return "not_found_error";
  if (status === 408) return "timeout_error";
  if (status === 429) return "rate_limit_error";
  return status < 500 ? "invalid_request_error" : "server_error";
}

async function upstreamFailure(upstream) {
  const status = Number.isInteger(upstream.status) && upstream.status >= 400 && upstream.status <= 599
    ? upstream.status : 502;
  const result = { status, error: { type: fallbackType(status), code: "upstream_http_error",
    message: `Model service returned HTTP ${status}.` } };
  const chunks = [];
  let size = 0, copy, reader, timer;
  try {
    if (!upstream.body || !upstream.headers.get("content-type")?.toLowerCase().includes("json")) return result;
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
    const parsed = JSON.parse(copy.toString("utf8"));
    const projected = projectError(parsed?.error ?? parsed);
    if (projected.errorType != null) result.error.type = projected.errorType;
    if (projected.errorCode != null) result.error.code = projected.errorCode;
  } catch {
    // Unknown/oversized/malformed upstream text never becomes a public message.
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
  streamErrors.set(error, { type: projected.errorType, code: projected.errorCode });
  return error;
}

function localFailure(phase, error) {
  const request = phase === "request";
  const projected = error != null && (typeof error === "object" || typeof error === "function")
    ? streamErrors.get(error) : null;
  return { status: request ? 422 : 502,
    error: { type: projected?.type ?? (request ? "invalid_request_error" : "server_error"),
      code: projected?.code ?? "gateway_error",
      message: request ? "Model request could not be translated."
        : phase === "stream" ? "Model service stream could not be completed."
          : "Model service could not be reached." } };
}

module.exports = { upstreamFailure, localFailure, providerStreamError };
