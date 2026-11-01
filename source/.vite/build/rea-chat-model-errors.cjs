"use strict";

function modelErrorMessage(value, { key = "", baseUrl = "", status } = {}) {
  const error = value?.error ?? value?.response?.error ?? value;
  let text = typeof error?.message === "string" ? error.message.slice(0, 2048) : "";
  for (const secret of [key, baseUrl, key && encodeURIComponent(key)]) if (secret) text = text.split(secret).join("[已隐藏]");
  text = text.replace(/https?:\/\/[^\s"'<>]+/gi, "[服务地址]")
    .replace(/\bBearer\s+[^\s,;"']+/gi, "Bearer [已隐藏]")
    .replace(/\b(?:sk-|sess-|token-)[A-Za-z0-9_-]{4,}/g, "[已隐藏]")
    .replace(/\b(?:api[_-]?key|authorization|access[_-]?token|refresh[_-]?token)\s*[:=]\s*[^\s,;"']+/gi, "凭据=[已隐藏]")
    .replace(/\b(?:request[_-]?id)\s*[:=]\s*[A-Za-z0-9_-]+/gi, "请求标识已隐藏")
    .replace(/[\x00-\x1f\x7f-\x9f]/g, " ").trim().slice(0, 300);
  let summary = status === 401 || status === 403 ? "模型服务认证失败，请检查密钥与模型权限"
    : status === 404 ? "模型或接口不存在，请核对模型 ID 与 API 格式"
    : status === 429 ? "模型服务限流或额度不足，请稍后重试"
    : status >= 500 ? "模型服务暂时不可用"
    : "模型服务未完成请求";
  if (/thinking.*(?:does not support|unsupported).*tool_choice/i.test(text)) summary = "模型思考模式不支持该工具选择参数";
  else if (/reasoning_content/i.test(text)) summary = "模型要求工具回合携带思考上下文，请检查连接的协议转换";
  return `${summary}${Number.isInteger(status) ? `（HTTP ${status}）` : ""}${text ? `：${text}` : ""}`;
}

async function readModelError(response, context) {
  if (!response.body || !response.headers.get("content-type")?.toLowerCase().includes("json")) return modelErrorMessage(null, { ...context, status: response.status });
  const reader = response.body.getReader(), parts = []; let bytes = 0, timer;
  const deadline = new Promise(resolve => { timer = setTimeout(() => resolve({ expired: true }), 1500); timer.unref?.(); });
  try {
    for (;;) {
      const part = await Promise.race([reader.read(), deadline]);
      if (part.expired) break;
      if (part.done) return modelErrorMessage(JSON.parse(Buffer.concat(parts).toString("utf8")), { ...context, status: response.status });
      bytes += part.value.byteLength; if (bytes > 65536) break;
      parts.push(Buffer.from(part.value));
    }
  } catch { /* A malformed error body does not hide the actual HTTP failure. */ }
  finally { clearTimeout(timer); for (const part of parts) part.fill(0); try { void reader.cancel().catch(() => {}); reader.releaseLock(); } catch {} }
  return modelErrorMessage(null, { ...context, status: response.status });
}

module.exports = { modelErrorMessage, readModelError };
