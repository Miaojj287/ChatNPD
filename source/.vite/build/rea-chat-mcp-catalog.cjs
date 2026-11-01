"use strict";

const keys = Object.freeze({
  "resources/list": "resources",
  "resources/templates/list": "resourceTemplates",
  "prompts/list": "prompts",
});
const record = value => value !== null && typeof value === "object" && !Array.isArray(value);
const fail = (code, message) => Object.assign(Error(message), { code });

function catalogRequest(method, params = {}) {
  if (!Object.hasOwn(keys, method) || !record(params) || Object.keys(params).some(key => !["cursor", "_meta"].includes(key))
    || Object.hasOwn(params, "cursor") && typeof params.cursor !== "string"
    || Object.hasOwn(params, "_meta") && !record(params._meta)) {
    throw fail("MCP_APP_REQUEST", "插件目录参数无效，请使用服务返回的分页游标");
  }
  return { ...(Object.hasOwn(params, "cursor") ? { cursor: params.cursor } : {}),
    ...(Object.hasOwn(params, "_meta") ? { _meta: { ...params._meta } } : {}) };
}

function requireCatalogCapability(method, capabilities) {
  const key = method === "prompts/list" ? "prompts" : "resources";
  if (!record(capabilities?.[key])) throw fail("MCP_CATALOG_UNAVAILABLE", `所选插件没有声明${key === "prompts" ? "提示词" : "资源"}目录能力`);
}

function catalogPage(method, value) {
  const key = keys[method];
  if (!Object.hasOwn(keys, method) || !record(value) || !Array.isArray(value[key])
    || value[key].some(item => !record(item) || typeof item.name !== "string"
      || key === "resources" && typeof item.uri !== "string"
      || key === "resourceTemplates" && typeof item.uriTemplate !== "string")
    || Object.hasOwn(value, "nextCursor") && typeof value.nextCursor !== "string") {
    throw fail("MCP_RESPONSE", "插件返回的目录或分页游标无效");
  }
  // The transport already applies its byte bound and credential redaction.
  // Keep the complete server page, including annotations and extension metadata.
  return value;
}

module.exports = { catalogRequest, requireCatalogCapability, catalogPage };
