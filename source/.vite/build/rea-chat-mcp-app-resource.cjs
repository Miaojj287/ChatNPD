"use strict";
const MAX_RESOURCE_BYTES = 1024 * 1024, MAX_META_BYTES = 65536;
const record = value => value !== null && typeof value === "object" && !Array.isArray(value);
const fail = (code, message) => Object.assign(Error(message), { code });
function bounded(value, maximum = MAX_RESOURCE_BYTES) {
  const text = JSON.stringify(value);
  if (typeof text !== "string" || Buffer.byteLength(text) > maximum) throw fail("MCP_APP_LIMIT", "插件页面资源超过大小限制，请在插件中缩小内容范围");
  return JSON.parse(text);
}
function resourceUri(value) {
  if (typeof value !== "string" || !value.startsWith("ui://") || value.length > 4096 || /[\x00-\x20\x7f]/.test(value)) throw fail("MCP_APP_URI", "插件没有提供有效的 ui:// 页面资源");
  return value;
}
function readResourceUri(value) {
  if (typeof value !== "string" || !/^[A-Za-z][A-Za-z0-9+.-]*:/.test(value) || value.length > 4096 || /[\x00-\x20\x7f]/.test(value)) throw fail("MCP_APP_URI", "插件资源 URI 无效");
  return value;
}
function uiDescriptor(meta) {
  if (!record(meta)) return { resourceUri: null, meta: null };
  let value; try { value = bounded(meta, MAX_META_BYTES); } catch { return { resourceUri: null, meta: null }; }
  const candidates = [record(value.ui) ? value.ui.resourceUri : null, value["ui/resourceUri"], value["openai/outputTemplate"]];
  for (const candidate of candidates) if (candidate != null) {
    try { return { resourceUri: resourceUri(candidate), meta: value }; } catch { /* Invalid service metadata cannot grant a page capability. */ }
  }
  return { resourceUri: null, meta: value };
}
function normalizeResource(value) {
  const data = bounded(value);
  if (!record(data) || !Array.isArray(data.contents) || !data.contents.length || data.contents.length > 128) throw fail("MCP_APP_RESOURCE", "插件页面资源返回格式无效");
  for (const item of data.contents) {
    if (!record(item) || typeof item.uri !== "string" || !item.uri || item.uri.length > 4096 || /[\0\r\n]/.test(item.uri) ||
        item.mimeType != null && (typeof item.mimeType !== "string" || item.mimeType.length > 256) ||
        (typeof item.text === "string") === (typeof item.blob === "string")) throw fail("MCP_APP_RESOURCE", "插件页面文档格式无效");
    if (typeof item.blob === "string" && !/^(?:[A-Za-z0-9+/]{4})*(?:[A-Za-z0-9+/]{2}==|[A-Za-z0-9+/]{3}=)?$/.test(item.blob)) throw fail("MCP_APP_RESOURCE", "插件页面的二进制资源编码无效");
  }
  // Preserve original contents, MIME and _meta.ui / openai compatibility data.
  // The original resource renderer selects HTML and enforces sandbox policy.
  return data;
}
function displayTool(value) {
  if (!record(value) || typeof value.name !== "string" || !value.name || value.name.length > 200 || !record(value.inputSchema) || value.inputSchema.type !== "object") throw fail("MCP_APP_TOOL", "插件页面所需工具声明无效");
  return bounded({ name: value.name, ...(typeof value.title === "string" ? { title: value.title.slice(0,256) } : {}),
    ...(typeof value.description === "string" ? { description: value.description.slice(0,6000) } : {}), inputSchema: value.inputSchema,
    ...(record(value.annotations) ? { annotations: value.annotations } : {}), ...uiDescriptor(value._meta).meta ? { _meta: uiDescriptor(value._meta).meta } : {} }, MAX_META_BYTES);
}
function validateBinding(value) {
  if (!record(value) || value.version !== 1) throw fail("MCP_APP_SOURCE", "插件页面来源未确认");
  for (const name of ["threadId","messageId","callId","serverName","toolName","clientGeneration"]) if (typeof value[name] !== "string" || !value[name] || value[name].length > 256 || /[\0\r\n]/.test(value[name])) throw fail("MCP_APP_SOURCE", "插件页面来源标识无效");
  if (typeof value.connectionRevision !== "string" || !/^[0-9a-f]{64}$/.test(value.connectionRevision)) throw fail("MCP_APP_SOURCE", "插件页面连接版本无效");
  resourceUri(value.resourceUri);
  return bounded(value, 4 * MAX_META_BYTES);
}
module.exports = { MAX_RESOURCE_BYTES, resourceUri, readResourceUri, uiDescriptor, normalizeResource, displayTool, validateBinding };
