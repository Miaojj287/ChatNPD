"use strict";

// MCP 2026-07-28 Streamable HTTP, Custom Headers from Tool Parameters.
// The schema is transport-private. The returned plan contains paths and types,
// never argument values. Only statically reachable properties may be mirrored.
const own = (value, key) => Object.hasOwn(value, key);
const object = value => value !== null && typeof value === "object" && !Array.isArray(value);
const TOKEN = /^[!#$%&'*+.^_`|~0-9A-Za-z-]+$/;
const MAX_HEADERS = 64, MAX_HEADER_BYTES = 64 * 1024;
const fail = message => Object.assign(Error(message), {
  code: "MCP_MRTR_PARAMETER_HEADERS", definitelyNotSubmitted: true,
  submitted: false, operationRejected: true,
});

function parameterHeaderPlan(schema) {
  if (!object(schema)) return { supported: false, reason: "插件工具原参数定义无效", entries: [] };
  const entries = [], names = new Set(); let nodes = 0;
  function walk(value, path, reachable, depth) {
    if (++nodes > 16000 || depth > 32) throw fail("插件参数定义超过本次请求头处理范围");
    if (!value || typeof value !== "object") return;
    if (own(value, "x-mcp-header")) {
      const name = value["x-mcp-header"], type = value.type;
      if (!reachable || path.length === 0 || typeof name !== "string" || !name || name.length > 200 || !TOKEN.test(name)
        || !["string", "integer", "boolean"].includes(type)) throw fail("插件请求头标注的位置、名称或原类型无效");
      const key = name.toLowerCase();
      if (names.has(key) || entries.length >= MAX_HEADERS) throw fail("插件请求头名称重复或数量超过本次范围");
      names.add(key); entries.push({ name, type, path: [...path] });
    }
    for (const key of Object.keys(value)) {
      const child = value[key];
      if (key === "properties" && reachable && object(child)) {
        for (const property of Object.keys(child)) walk(child[property], [...path, property], true, depth + 1);
      } else if (child && typeof child === "object") {
        // Traverse excluded keywords solely to detect invalid annotations.
        // They never contribute a property path or an argument value.
        if (Array.isArray(child)) for (const item of child) walk(item, path, false, depth + 1);
        else walk(child, path, false, depth + 1);
      }
    }
  }
  try { walk(schema, [], true, 0); return { supported: true, reason: null, entries }; }
  catch (error) { return { supported: false, reason: error.code === "MCP_MRTR_PARAMETER_HEADERS" ? error.message : "插件请求头参数定义未确认", entries: [] }; }
}

function parameterHeaders(schema, args, encode) {
  const plan = parameterHeaderPlan(schema);
  if (!plan.supported) throw fail(plan.reason);
  if (!plan.entries.length) return {};
  if (!object(args) || typeof encode !== "function") throw fail("插件请求头没有原调用参数");
  const result = {}; let bytes = 0;
  for (const entry of plan.entries) {
    let value = args, absent = false;
    for (const key of entry.path) {
      if (value == null || object(value) && !own(value, key)) { absent = true; break; }
      if (!object(value)) throw fail("插件请求头的原参数路径或类型不符");
      value = value[key];
    }
    if (absent || value === null) continue;
    if (entry.type === "integer" ? !Number.isSafeInteger(value) || Object.is(value, -0) : typeof value !== entry.type) throw fail("插件请求头的原参数类型不符");
    const name = "Mcp-Param-" + entry.name, encoded = encode(String(value));
    bytes += Buffer.byteLength(name) + Buffer.byteLength(encoded);
    if (bytes > MAX_HEADER_BYTES) throw fail("插件参数请求头超出本次大小限制");
    result[name] = encoded;
  }
  return result;
}

function configuredModernHeaders(headers = {}) {
  if (!object(headers)) throw fail("现代插件请求头配置无效");
  const result = {};
  for (const [key, value] of Object.entries(headers)) {
    // Canonical metadata must derive from this exact request. A saved static
    // mirror cannot survive when an optional argument disappears next time.
    if (/^(?:mcp-param-|mcp-method$|mcp-name$|mcp-protocol-version$|mcp-session-id$|last-event-id$)/i.test(key)) continue;
    result[key] = value;
  }
  return result;
}

module.exports = { parameterHeaderPlan, parameterHeaders, configuredModernHeaders };
