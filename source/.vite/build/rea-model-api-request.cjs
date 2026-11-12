"use strict";

// 参考ZCode当前model-execution的Anthropic baseURL/认证装配合同。
// 兼容API在唯一发送边界构造地址；不修改用户保存的连接，不替换模型或携带浏览器Cookie。
const WIRES = new Set(["responses", "openai-chat-completions", "anthropic-messages"]);
const fail = message => { throw Object.assign(Error(message), { code: "MODEL_API_REQUEST" }); };
function checkedBase(baseUrl) {
  if (typeof baseUrl !== "string" || !baseUrl.trim() || baseUrl.length > 2048 || /[\u0000-\u0020\u007f?#]/.test(baseUrl.trim())) fail("模型API地址无效");
  let url; try { url = new URL(baseUrl.trim()); } catch { fail("模型API地址无法解析"); }
  if (url.username || url.password || !(url.protocol === "https:" || url.protocol === "http:" && ["localhost", "127.0.0.1", "[::1]"].includes(url.hostname))) fail("模型API地址须为HTTPS或明确本机HTTP，不能含嵌入凭据");
  url.pathname = url.pathname.replace(/\/+$/, "");
  return url;
}
function modelApiEndpoint(settings, operation = "generate") {
  if (!WIRES.has(settings?.wireApi) || !["generate", "models", "count-tokens"].includes(operation)) fail("模型API或请求用途无效");
  const url = checkedBase(settings.baseUrl), wire = settings.wireApi;
  const suffix = wire === "responses" ? "/responses" : wire === "openai-chat-completions" ? "/chat/completions" : "/messages";
  let root = url.pathname.replace(/\/+$/, "");
  const completeMessageEndpoint = wire === "anthropic-messages" && (root.endsWith("/messages") || root.endsWith("/messages/count_tokens"));
  if (root.endsWith(suffix)) root = root.slice(0, -suffix.length);
  else if (wire === "anthropic-messages" && root.endsWith("/messages/count_tokens")) root = root.slice(0, -"/messages/count_tokens".length);
  if (wire === "anthropic-messages" && operation === "generate" && url.pathname.endsWith("/messages")) return url.href.replace(/\/$/, "");
  // Anthropic SDK的标准base是/v1，root及路径前缀都应在此补齐一次；完整/messages地址保持原路径。
  if (wire === "anthropic-messages" && !completeMessageEndpoint && !root.toLowerCase().endsWith("/v1")) root += "/v1";
  if (operation === "count-tokens" && wire !== "anthropic-messages") fail("此API没有当前已接入的计数接口");
  url.pathname = root + (operation === "models" ? "/models" : operation === "count-tokens" ? "/messages/count_tokens" : suffix);
  return url.href.replace(/\/$/, "");
}
function modelApiAuthHeaders(wireApi, key = "", { requiredBeta = null } = {}) {
  if (!WIRES.has(wireApi) || typeof key !== "string" || key.length > 8192 || /[\u0000-\u001f\u007f]/.test(key)) fail("模型API凭据合同无效");
  if (requiredBeta !== null && (wireApi !== "anthropic-messages" || typeof requiredBeta !== "string" || !requiredBeta || requiredBeta.length > 256 || /[\u0000-\u001f\u007f]/.test(requiredBeta))) fail("模型API协议头无效");
  if (wireApi !== "anthropic-messages") return key ? { authorization: `Bearer ${key}` } : {};
  // 部分Messages兼容服务同时读取Bearer与x-api-key；鉴权仍来自同一显式连接的API Key。
  return { "anthropic-version": "2023-06-01", ...(requiredBeta ? { "anthropic-beta": requiredBeta } : {}), ...(key ? { "x-api-key": key, authorization: `Bearer ${key}` } : {}) };
}
module.exports = { modelApiEndpoint, modelApiAuthHeaders };
