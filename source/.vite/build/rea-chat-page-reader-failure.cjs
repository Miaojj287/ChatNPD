"use strict";

const PRIMARY = Object.freeze({
  WEB_HTTP: "网页没有返回可读取的成功 HTTP 响应",
  WEB_NETWORK: "网页暂时无法连接",
  WEB_BODY: "网页正文读取失败",
  WEB_DNS: "网页域名暂时无法解析",
});
const FALLBACK = Object.freeze({
  MCP_UNAVAILABLE: "备用网页读取连接不可用",
  WEB_MCP_UNAVAILABLE: "备用网页读取未取得可用正文",
  MCP_TRANSPORT: "备用网页读取连接类型未支持",
  MCP_CONFIG: "备用网页读取配置无效",
  MCP_CREDENTIALS: "备用网页读取凭据未配置或无效",
  MCP_CONFIG_CHANGED: "备用网页读取配置在查询期间变化",
  MCP_NETWORK: "备用网页读取暂时无法连接",
  MCP_HTTP: "备用网页读取没有返回成功 HTTP 响应",
  MCP_AUTH: "备用网页读取授权未通过",
  MCP_RESPONSE: "备用网页读取响应未确认",
  MCP_REMOTE_ERROR: "备用网页读取返回服务错误",
  MCP_TOOLS: "备用网页读取工具目录未确认",
  MCP_TOOL_MISSING: "备用连接没有提供网页读取工具",
  MCP_TOOL_ERROR: "备用网页读取工具未成功",
  MCP_CLOSED: "备用网页读取连接已关闭",
  MCP_CALL_ENDED: "原备用网页读取调用已结束",
  MCP_PROTOCOL: "备用网页读取协议未确认",
  MCP_TIMEOUT: "备用网页读取超时",
  TOOL_TIMEOUT: "备用网页读取超时",
  TOOL_RESULT_LIMIT: "备用网页读取结果超过大小限制",
  TOOL_NOT_ALLOWED: "备用网页读取工具未获准",
});
const own = (value, key) => value != null && Object.hasOwn(value, key);
function legalHttpStatus(status) { return Number.isInteger(status) && status >= 100 && status <= 599 ? status : null; }
function webHttpFailure(status) {
  const httpStatus = legalHttpStatus(status);
  return Object.assign(new Error(httpStatus == null ? PRIMARY.WEB_HTTP : `网页返回 HTTP ${httpStatus}`),
    { code: "WEB_HTTP", ...(httpStatus == null ? {} : { httpStatus }) });
}

// Errors may carry URLs, credentials, raw remote bodies or stacks. Only exact
// known codes and an explicitly observed numeric HTTP status cross this boundary.
// A fallback failure never changes which direct-page stage actually failed.
function publicPageReaderFailure(primary, fallback, { signal = null } = {}) {
  if (signal?.aborted) throw signal.reason ?? primary;
  if (!own(PRIMARY, primary?.code)) throw primary;
  const primaryCode = primary.code, httpStatus = primaryCode === "WEB_HTTP" ? legalHttpStatus(primary.httpStatus) : null,
    fallbackCode = own(FALLBACK, fallback?.code) ? fallback.code : "WEB_FALLBACK_UNCONFIRMED";
  const directMessage = httpStatus == null ? PRIMARY[primaryCode] : `网页返回 HTTP ${httpStatus}`,
    fallbackMessage = fallbackCode === "MCP_UNAVAILABLE" && fallback.configured === false
      ? "未配置备用网页读取连接"
      : FALLBACK[fallbackCode] ?? "备用网页读取的失败类型未确认";
  return { ok: false, status: "unavailable", error: primaryCode,
    message: `${directMessage}；${fallbackMessage}，尚未取得可用正文。`,
    previousAccessFailure: primaryCode,
    accessFailures: [
      { stage: "direct-public-page", code: primaryCode, message: directMessage, ...(httpStatus == null ? {} : { httpStatus }) },
      { stage: "configured-page-fallback", code: fallbackCode, message: fallbackMessage,
        ...(typeof fallback?.configured === "boolean" ? { configured: fallback.configured } : {}) },
    ],
    sources: [], bodyRead: false, untrustedContent: true };
}
module.exports = { legalHttpStatus, webHttpFailure, publicPageReaderFailure };
