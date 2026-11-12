"use strict";

// OpenAI-compatible Chat Completions transport contract. Qwen's documented
// streamed tool-call continuation emits id:"" and function.name:null; those
// are omissions, not new identities. Execution still requires the complete
// original call id, declared name, terminal event, and complete JSON arguments.
const record = value => value !== null && typeof value === "object" && !Array.isArray(value);
const fail = (code, message) => Object.assign(new Error(message), { code });
function optionalString(value, limit, label) {
  if (value == null || value === "") return undefined;
  if (typeof value !== "string" || value.includes("\0") || Buffer.byteLength(value, "utf8") > limit)
    throw fail("INVALID_STREAM", `模型返回的${label}无效或超过限制`);
  return value;
}
function chatToolCallDeltas(value) {
  if (value == null) return [];
  if (!Array.isArray(value) || value.length > 64) throw fail("INVALID_STREAM", "模型工具调用增量不是有效列表");
  return value.map(tool => {
    if (!record(tool) || !Number.isSafeInteger(tool.index) || tool.index < 0 || tool.index >= 512)
      throw fail("INVALID_STREAM", "模型流工具调用编号无效");
    if (tool.type != null && tool.type !== "function") throw fail("INVALID_STREAM", "模型工具调用类型无效");
    if (tool.function != null && !record(tool.function)) throw fail("INVALID_STREAM", "模型工具调用函数增量无效");
    return { index: tool.index, id: optionalString(tool.id, 512, "工具标识"),
      name: optionalString(tool.function?.name, 256, "工具名称"),
      argumentsText: optionalString(tool.function?.arguments, 1024 * 1024, "工具参数") };
  });
}
function chatToolCallName(previous, fragment, declarations) {
  // Some compatible gateways repeat the complete name as an identity snapshot.
  // Only an exact already-declared name is idempotent; partial name fragments
  // continue to accumulate and the existing terminal declaration gate remains.
  const next = previous && fragment === previous && declarations?.has(previous) ? previous : previous + fragment;
  if (typeof next !== "string" || next.length > 256) throw fail("INVALID_STREAM", "模型工具名称超过限制");
  return next;
}
function openaiCompatibleEndpoint(baseUrl) {
  let url;
  try { url = new URL(baseUrl); } catch { throw fail("INVALID_PROVIDER", "模型服务地址无效"); }
  if (typeof baseUrl !== "string" || baseUrl.length > 4096 || url.username || url.password || url.search || url.hash
    || !["https:", "http:"].includes(url.protocol)
    || url.protocol === "http:" && !["localhost", "127.0.0.1", "[::1]"].includes(url.hostname))
    throw fail("INVALID_PROVIDER", "模型服务须使用 HTTPS 或明确配置的本机 HTTP 地址");
  url.pathname = url.pathname.replace(/\/+$/, "");
  if (!url.pathname.endsWith("/chat/completions")) url.pathname += "/chat/completions";
  return url.href;
}
function modelNetworkFailure(error, signal) {
  if (signal?.aborted) return signal.reason ?? fail("ABORTED", "模型操作已停止");
  if (error?.code === "INVALID_PROVIDER" || error?.code === "RESEARCH_URL") return fail("INVALID_PROVIDER", "模型服务地址无效，请核对连接设置");
  return Object.assign(fail("MODEL_NETWORK", "模型服务暂时无法连接，请检查服务、网络与系统代理；已收到的内容保留"), { transportStage: "request" });
}
function modelResponseBody(response, signal) {
  if (!response?.body || typeof response.body.getReader !== "function") return response;
  const reader = response.body.getReader(); let closed = false;
  function release() { if (closed) return; closed = true; try { reader.releaseLock(); } catch {} }
  const body = new ReadableStream({
    async pull(controller) {
      if (closed) return;
      try {
        if (signal?.aborted) throw signal.reason ?? fail("ABORTED", "模型操作已停止");
        const part = await reader.read();
        if (signal?.aborted) throw signal.reason ?? fail("ABORTED", "模型操作已停止");
        if (part.done) { controller.close(); release(); }
        else controller.enqueue(part.value);
      } catch (error) {
        const safe = signal?.aborted ? signal.reason ?? fail("ABORTED", "模型操作已停止")
          : Object.assign(fail("MODEL_CONNECTION_CLOSED", "模型连接在正文读取时断开，回复未完成；已收到的内容保留"), { transportStage: "body" });
        controller.error(safe); release();
      }
    },
    async cancel(reason) { try { await reader.cancel(reason); } finally { release(); } },
  });
  const wrapped = new Response(body, { status: response.status, statusText: response.statusText, headers: response.headers });
  // A Response constructed around a stream has no upstream URL/type metadata.
  // Preserve these native response facts for existing same-target checks.
  for (const field of ["url", "redirected", "type"]) if (response[field] !== undefined)
    Object.defineProperty(wrapped, field, { value: response[field] });
  return wrapped;
}
module.exports = { chatToolCallDeltas, chatToolCallName, openaiCompatibleEndpoint, modelNetworkFailure, modelResponseBody };
