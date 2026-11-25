"use strict";

// Model names are opaque outside a documented, exact official service binding.
// This module only prepares protocol contracts. It never probes a service,
// chooses another model, executes tools, or changes keys and saved settings.
const { createHash } = require("node:crypto");
const WIRES = Object.freeze(["responses", "openai-chat-completions", "anthropic-messages"]);
const EFFORTS = Object.freeze(["none", "minimal", "low", "medium", "high", "xhigh", "max", "ultra"]);
const FLAGS = Object.freeze(["functionCalling", "strictFunctionCalling", "parallelToolCalls", "forcedToolChoice", "requiredToolChoice", "namedToolChoice", "jsonSchema", "reasoningSummary", "backgroundResponses"]);
const MODES = Object.freeze(["auto", "none", "openai-effort", "dashscope-thinking", "deepseek-thinking", "deepseek-anthropic", "anthropic-adaptive", "anthropic-enabled"]);
const record = value => value !== null && typeof value === "object" && !Array.isArray(value);
const own = (value, key) => record(value) && Object.hasOwn(value, key);
const clone = value => JSON.parse(JSON.stringify(value));
const failure = (code, message) => Object.assign(Error(message), { name: "ModelProtocolCapabilityError", code });
const hash = value => createHash("sha256").update(JSON.stringify(value)).digest("hex");
const QWEN38 = new Set(["qwen3.8-max", "qwen3.8-max-0902", "qwen3.8-flash", "qwen3.8-27b", "qwen3.8-2.4t-a95b", "qwen3.8-omni-flash"]);
const DS_DASH_HIGH = new Set(["deepseek-v4-pro", "glm-5.2", "glm-5.1", "glm-5"]);
const DS_DASH_LOW = new Set(["deepseek-v4-flash-0731", "deepseek-v4-pro-0813", "deepseek-v4.1-flash", "deepseek-v4.1-flash-1017"]);
const DASH_ONLY = new Set(["qwen3.8-2.4t-a95b", "qwen3.7-max-preview", "qwen3.7-max-2026-05-17", "glm-5.3", "ZHIPU/GLM-5.3", "ZHIPU/GLM-5.3-Flash", "ZHIPU/GLM-5.3-FlashX", "MiniMax/MiniMax-M3.1-Flash"]);
const DASH_TOGGLE = new Set(["qwen3.7-max", "qwen3.7-max-2026-05-20", "qwen3.7-max-2026-06-08", "qwen3.7-plus", "qwen3.7-plus-2026-05-26", "qwen3.7-flash", "qwen3.7-flash-2026-07-15", "qwen3.6-plus", "qwen3.6-plus-2026-04-02", "qwen3.6-flash", "qwen3.6-flash-2026-04-16", "qwen3.5-plus", "qwen3.5-plus-2026-02-15", "qwen3.5-flash", "qwen3.5-flash-2026-02-23", "kimi-k3", "kimi-k3.1-pro"]);
// Bailian lists required function choice per exact deployment. The Alibaba
// deployment "kimi-k3" is a different service row from Moonshot "kimi/kimi-k3".
const DASH_REQUIRED = new Set(["deepseek-v4.1-flash-1017", "kimi/kimi-k3", "kimi/kimi-k3.1-pro", "kimi/kimi-k3.1-pro-highspeed"]);
// Server-side tools that only add an optional hosted capability.
const HOSTED_TOOL_TYPES = new Set(["web_search", "web_search_preview", "image_generation", "file_search", "code_interpreter", "tool_search"]);
const DASH_NO_PARALLEL = new Set(["kimi-k3", "kimi/kimi-k3.1-pro", "kimi/kimi-k3.1-pro-highspeed", "MiniMax/MiniMax-M3.1-Flash", "antdigital/Ling-3.1-flash"]);
const DOCS = Object.freeze({
  dashscopeFunctionCalling: "https://help.aliyun.com/zh/model-studio/qwen-function-calling",
  openai: "https://developers.openai.com/api/docs/guides/function-calling",
  deepseek: "https://api-docs.deepseek.com/guides/thinking_mode/",
  deepseekChat: "https://api-docs.deepseek.com/api/create-chat-completion/",
  deepseekResponses: "https://api-docs.deepseek.com/guides/responses_api/",
  deepseekStrict: "https://api-docs.deepseek.com/guides/tool_calls/",
  dashscopeChat: "https://help.aliyun.com/zh/model-studio/qwen-api-via-openai-chat-completions",
  dashscopeResponses: "https://help.aliyun.com/zh/model-studio/qwen-api-via-openai-responses",
  anthropic: "https://raw.githubusercontent.com/anthropics/anthropic-sdk-typescript/main/src/resources/messages/messages.ts",
});

function normalizeModelProtocolCapabilities(row, previous, wireApi) {
  if (!WIRES.includes(wireApi)) throw failure("MODEL_PROTOCOL", "模型 API 协议无效");
  const has = own(row, "protocolCapabilities"), source = has ? row.protocolCapabilities : previous?.protocolCapabilities;
  if (source == null) {
    if (own(row, "supportsTools")) {
      if (typeof row.supportsTools !== "boolean") throw failure("MODEL_CAPABILITY_CONFIG", "模型工具能力须为明确的启用或停用");
      return { version: 1, functionCalling: row.supportsTools };
    }
    return null;
  }
  const keys = ["version", ...FLAGS, "reasoningMode", "supportedEfforts", "thinkingEnabled", "thinkingBudget"];
  if (!record(source) || Object.keys(source).some(key => !keys.includes(key)) || source.version != null && source.version !== 1) throw failure("MODEL_CAPABILITY_CONFIG", "模型协议能力配置格式无效");
  const result = { version: 1 };
  for (const key of FLAGS) if (own(source, key)) {
    if (typeof source[key] !== "boolean" && source[key] !== "unknown") throw failure("MODEL_CAPABILITY_CONFIG", "模型协议能力须为启用、停用或未知");
    result[key] = source[key];
  }
  if (own(source, "reasoningMode")) {
    if (!MODES.includes(source.reasoningMode)) throw failure("MODEL_CAPABILITY_CONFIG", "模型推理字段协议无效");
    if (["anthropic-adaptive", "anthropic-enabled", "deepseek-anthropic"].includes(source.reasoningMode) && wireApi !== "anthropic-messages" || ["dashscope-thinking", "deepseek-thinking"].includes(source.reasoningMode) && wireApi !== "openai-chat-completions") throw failure("MODEL_CAPABILITY_CONFIG", "推理字段协议与模型 API 不一致");
    result.reasoningMode = source.reasoningMode;
  }
  if (own(source, "supportedEfforts")) {
    if (!Array.isArray(source.supportedEfforts) || source.supportedEfforts.length > EFFORTS.length || source.supportedEfforts.some(effort => !EFFORTS.includes(effort)) || new Set(source.supportedEfforts).size !== source.supportedEfforts.length) throw failure("MODEL_CAPABILITY_CONFIG", "模型推理档位合同无效");
    result.supportedEfforts = EFFORTS.filter(effort => source.supportedEfforts.includes(effort));
  }
  if (own(source, "thinkingEnabled")) {
    if (typeof source.thinkingEnabled !== "boolean") throw failure("MODEL_CAPABILITY_CONFIG", "思考模式须为明确的开启或关闭");
    result.thinkingEnabled = source.thinkingEnabled;
  }
  if (own(source, "thinkingBudget")) {
    if (!Number.isSafeInteger(source.thinkingBudget) || source.thinkingBudget < 1024 || source.thinkingBudget > 2000000) throw failure("MODEL_CAPABILITY_CONFIG", "思考预算须为1024至2000000之间的整数");
    result.thinkingBudget = source.thinkingBudget;
  }
  if (own(row, "supportsTools") && row.supportsTools !== result.functionCalling) throw failure("MODEL_CAPABILITY_CONFIG", "模型工具能力声明冲突");
  return result;
}

function normalizeModelWireApi(row, previous, connectionWireApi) {
  if (!WIRES.includes(connectionWireApi)) throw failure("MODEL_PROTOCOL", "连接默认 API 协议无效");
  const value = own(row, "wireApi") ? row.wireApi : previous?.wireApi;
  // null is a deliberate return to the connection default. An absent field
  // preserves an existing model override when another setting is edited.
  if (value == null || value === "") return null;
  if (!WIRES.includes(value)) throw failure("MODEL_PROTOCOL", "模型独立 API 协议只支持 Responses、Chat Completions 或 Anthropic Messages");
  return value;
}

function effectiveModelWireApi(row, connectionWireApi) {
  return normalizeModelWireApi(row, null, connectionWireApi) ?? connectionWireApi;
}

function officialEndpointFamily(settings) {
  let url; try { url = new URL(settings?.baseUrl); } catch { return "unknown"; }
  if (url.protocol !== "https:" || url.username || url.password || url.search || url.hash || url.port && url.port !== "443") return "unknown";
  const host = url.hostname.toLowerCase();
  if (host === "api.openai.com") return "openai";
  if (host === "api.anthropic.com") return "anthropic";
  if (host === "api.deepseek.com") return "deepseek";
  if (/^(?:dashscope(?:-intl)?|cn-hongkong\.dashscope)\.aliyuncs\.com$/.test(host) || /^[a-z0-9-]+\.(?:cn-beijing|ap-southeast-1|cn-hongkong|us-east-1|ap-northeast-1|eu-central-1)\.maas\.aliyuncs\.com$/.test(host)) return "dashscope";
  return "unknown";
}

function dashscopeEffortMap(model, wireApi) {
  if (QWEN38.has(model)) return { none: "none", minimal: "low", low: "low", medium: "medium", high: "xhigh", xhigh: "xhigh", max: "xhigh" };
  if (DS_DASH_HIGH.has(model)) return { none: "none", minimal: "high", low: "high", medium: "high", high: "high", xhigh: "max", max: "max" };
  if (DS_DASH_LOW.has(model)) {
    const map = { none: "none", minimal: "low", low: "low", medium: "high", high: "high", xhigh: wireApi === "responses" && model !== "deepseek-v4.1-flash" && model !== "deepseek-v4.1-flash-1017" ? "max" : "high", max: "max" };
    if (wireApi === "openai-chat-completions" && model === "deepseek-v4.1-flash") map.ultra = "max";
    return map;
  }
  if (["glm-5.3", "ZHIPU/GLM-5.3", "ZHIPU/GLM-5.3-Flash", "ZHIPU/GLM-5.3-FlashX"].includes(model)) return { minimal: "low", low: "low", medium: "high", high: "high", xhigh: wireApi === "responses" ? "max" : "high", max: "max" };
  if (model === "MiniMax/MiniMax-M3.1-Flash") return { low: "low", medium: "medium", high: "high", xhigh: "xhigh", max: "max" };
  if (["kimi-k3", "kimi-k3.1-pro"].includes(model)) return { none: "none", low: "low", medium: "medium", high: "high", max: "max" };
  return null;
}

function resolveModelProtocolCapabilities(settings) {
  const wireApi = settings?.wireApi;
  if (!WIRES.includes(wireApi)) throw failure("MODEL_PROTOCOL", "当前模型 API 协议无效");
  const configured = normalizeModelProtocolCapabilities(settings, null, wireApi) ?? { version: 1 };
  const family = officialEndpointFamily(settings), model = typeof settings.model === "string" ? settings.model : "";
  const result = { version: 1, wireApi, family, authority: family === "unknown" ? "protocol-and-explicit-configuration" : "official-endpoint-documentation", functionCalling: "unknown", strictFunctionCalling: "unknown", parallelToolCalls: "unknown", forcedToolChoice: "unknown", jsonSchema: "unknown", reasoningSummary: "unknown", backgroundResponses: "unknown", reasoningMode: "auto", thinkingEnabled: null, effortMap: null, sourceDocs: [] };
  if (family === "openai") Object.assign(result, { functionCalling: true, strictFunctionCalling: true, parallelToolCalls: true, forcedToolChoice: true, jsonSchema: true, reasoningSummary: wireApi === "responses", reasoningMode: "openai-effort", sourceDocs: [DOCS.openai] });
  if (family === "deepseek") Object.assign(result, { functionCalling: true, strictFunctionCalling: wireApi === "openai-chat-completions" && /\/beta(?:\/|$)/.test(new URL(settings.baseUrl).pathname), parallelToolCalls: wireApi === "anthropic-messages" ? "unknown" : false, forcedToolChoice: wireApi === "responses", jsonSchema: true, reasoningSummary: false, backgroundResponses: false, reasoningMode: wireApi === "openai-chat-completions" ? "deepseek-thinking" : wireApi === "responses" ? "openai-effort" : "deepseek-anthropic", thinkingEnabled: true, effortMap: { none: "none", minimal: "low", low: "low", medium: "high", high: "high", xhigh: "high", max: "max", ultra: "max" }, sourceDocs: [DOCS.deepseek, wireApi === "responses" ? DOCS.deepseekResponses : DOCS.deepseekChat, DOCS.deepseekStrict] });
  if (family === "dashscope") {
    const map = dashscopeEffortMap(model, wireApi);
    Object.assign(result, { functionCalling: "unknown", strictFunctionCalling: false, parallelToolCalls: DASH_NO_PARALLEL.has(model) ? false : "unknown", forcedToolChoice: wireApi === "responses" ? "unknown" : false, jsonSchema: "unknown", reasoningSummary: false, backgroundResponses: false, reasoningMode: wireApi === "responses" ? "openai-effort" : map || DASH_TOGGLE.has(model) || DASH_ONLY.has(model) ? "dashscope-thinking" : "auto", thinkingEnabled: map || DASH_TOGGLE.has(model) || DASH_ONLY.has(model) ? true : null, effortMap: map, sourceDocs: [wireApi === "responses" ? DOCS.dashscopeResponses : DOCS.dashscopeChat] });
    if (map) { result.functionCalling = true; result.parallelToolCalls = !DASH_NO_PARALLEL.has(model); }
    if (QWEN38.has(model) || DS_DASH_HIGH.has(model) || DS_DASH_LOW.has(model) && !["deepseek-v4.1-flash", "deepseek-v4.1-flash-1017"].includes(model)) result.jsonSchema = true;
    if (["deepseek-v4.1-flash", "deepseek-v4.1-flash-1017"].includes(model)) result.jsonSchema = false;
  }
  if (family === "anthropic") Object.assign(result, { functionCalling: true, strictFunctionCalling: true, parallelToolCalls: true, forcedToolChoice: true, jsonSchema: true, reasoningSummary: false, backgroundResponses: false, sourceDocs: [DOCS.anthropic] });
  // Explicit configuration is retained as a declaration, never called a probe.
  result.configuredFields = Object.keys(configured).filter(key => key !== "version");
  for (const key of FLAGS) if (own(configured, key)) {
    if (result[key] === false && configured[key] === true && family !== "unknown") throw failure("MODEL_CAPABILITY_CONFLICT", "配置与当前官方端点明确不支持的能力冲突，不能靠开关开启该能力");
    result[key] = configured[key];
  }
  if (configured.reasoningMode && configured.reasoningMode !== "auto") result.reasoningMode = configured.reasoningMode;
  if (own(configured, "thinkingEnabled")) result.thinkingEnabled = configured.thinkingEnabled;
  if (own(configured, "thinkingBudget")) result.thinkingBudget = configured.thinkingBudget;
  if (configured.supportedEfforts) result.supportedEfforts = configured.supportedEfforts;
  result.thinkingCannotDisable = family === "dashscope" && DASH_ONLY.has(model);
  result.fingerprint = hash({ wireApi, family, model, configurationRevision: settings.configurationRevision ?? null, configured, effortMap: result.effortMap });
  return Object.freeze(result);
}

function assertJsonSchema(schema, strict, wireApi) {
  if (!record(schema) || schema.type !== "object") throw failure("MODEL_TOOL_SCHEMA", "函数工具参数须为对象 JSON Schema");
  let bytes; try { bytes = Buffer.byteLength(JSON.stringify(schema)); } catch { throw failure("MODEL_TOOL_SCHEMA", "函数工具参数不能包含循环数据"); }
  if (bytes > 1024 * 1024) throw failure("MODEL_TOOL_SCHEMA", "函数工具参数超过大小限制");
  let nodes = 0;
  function serializable(value, depth) {
    if (++nodes > 10000 || depth > 48) throw failure("MODEL_TOOL_SCHEMA", "函数工具参数嵌套超过限制");
    if (typeof value === "number" && !Number.isFinite(value) || typeof value === "undefined" || ["function", "symbol", "bigint"].includes(typeof value)) throw failure("MODEL_TOOL_SCHEMA", "函数工具参数含不可传输的值");
    if (Array.isArray(value)) { value.forEach(item => serializable(item, depth + 1)); return; }
    if (!record(value)) return;
    for (const item of Object.values(value)) serializable(item, depth + 1);
  }
  function visit(value) {
    if (typeof value === "boolean") return;
    if (!record(value)) throw failure("MODEL_TOOL_SCHEMA", "JSON Schema 子结构须为对象或布尔值");
    if (value.properties != null && !record(value.properties)) throw failure("MODEL_TOOL_SCHEMA", "JSON Schema properties 须为对象");
    if (value.required != null && (!Array.isArray(value.required) || value.required.some(key => typeof key !== "string") || new Set(value.required).size !== value.required.length)) throw failure("MODEL_TOOL_SCHEMA", "JSON Schema required 字段无效");
    if (strict && wireApi !== "anthropic-messages" && (value.type === "object" || record(value.properties))) {
      const required = value.required ?? [], properties = Object.keys(value.properties ?? {});
      if (value.additionalProperties !== false || required.length !== properties.length || properties.some(key => !required.includes(key))) throw failure("MODEL_TOOL_STRICT_SCHEMA", "严格工具模式要求每个对象禁止额外字段，并将全部属性列为必填；原参数定义已保留");
    }
    for (const key of ["properties", "patternProperties", "$defs", "definitions"]) if (record(value[key])) Object.values(value[key]).forEach(visit);
    for (const key of ["allOf", "anyOf", "oneOf", "prefixItems"]) if (value[key] != null) {
      if (!Array.isArray(value[key])) throw failure("MODEL_TOOL_SCHEMA", "JSON Schema 组合字段须为数组");
      value[key].forEach(visit);
    }
    for (const key of ["items", "additionalProperties", "not", "if", "then", "else", "contains", "propertyNames"]) if (value[key] != null) {
      if (key === "items" && Array.isArray(value[key])) value[key].forEach(visit);
      else visit(value[key]);
    }
  }
  serializable(schema, 0); visit(schema);
}

function protocolFunctionTools(definitions, settings) {
  const value = typeof settings === "string" ? { wireApi: settings } : settings, cap = resolveModelProtocolCapabilities(value);
  if (!Array.isArray(definitions) || definitions.length > 128) throw failure("MODEL_TOOL_SCHEMA", "模型函数工具目录无效或超过限制");
  if (definitions.length && cap.functionCalling === false) throw failure("MODEL_TOOLS_UNSUPPORTED", "当前模型已明确不支持函数工具；本次工具任务未发送，请改用支持工具的模型");
  const seen = new Set();
  return definitions.map(tool => {
    if (!record(tool) || typeof tool.name !== "string" || !/^[A-Za-z0-9_-]{1,64}$/.test(tool.name) || seen.has(tool.name)) throw failure("MODEL_TOOL_NAME", "函数工具名称须唯一，且只能使用64字以内的字母、数字、下划线和短横线");
    seen.add(tool.name);
    if (tool.description != null && (typeof tool.description !== "string" || Buffer.byteLength(tool.description) > 65536)) throw failure("MODEL_TOOL_SCHEMA", "函数工具说明无效或超过限制");
    if (tool.strict != null && typeof tool.strict !== "boolean") throw failure("MODEL_TOOL_SCHEMA", "函数工具 strict 须为布尔值");
    // strict is an optional decoding guarantee. Where the exact endpoint
    // documents no strict mode, the tool is sent without it (schema intact).
    const strict = tool.strict === true && cap.strictFunctionCalling !== false;
    assertJsonSchema(tool.parameters, strict, cap.wireApi);
    const common = { name: tool.name, ...(tool.description == null ? {} : { description: tool.description }) };
    if (cap.wireApi === "responses") return { type: "function", ...common, parameters: clone(tool.parameters), ...(cap.family === "dashscope" ? {} : { strict }) };
    if (cap.wireApi === "openai-chat-completions") return { type: "function", function: { ...common, parameters: clone(tool.parameters), ...(strict ? { strict: true } : {}) } };
    return { ...common, input_schema: clone(tool.parameters), ...(strict ? { strict: true } : {}) };
  });
}

function adaptModelProtocolRequest(settings, input) {
  const cap = resolveModelProtocolCapabilities(settings);
  if (!record(input) || input.model !== settings.model) throw failure("MODEL_REQUEST", "请求与所选模型身份不一致");
  const body = clone(input), diagnostics = [];
  const note = (code, message) => diagnostics.push({ code, message });
  if (body.tools != null && !Array.isArray(body.tools)) throw failure("MODEL_TOOL_SCHEMA", "模型 tools 字段须为数组");
  if (body.tools?.length && cap.functionCalling === false) throw failure("MODEL_TOOLS_UNSUPPORTED", "当前模型已明确不支持函数工具；本次工具任务未发送");
  const toolNames = new Set(), omittedTools = new Set();
  for (const tool of body.tools ?? []) {
    const func = cap.wireApi === "openai-chat-completions" && tool?.type === "function" ? tool.function : cap.wireApi === "responses" && tool?.type === "function" || cap.wireApi === "anthropic-messages" && typeof tool?.name === "string" && !tool.type ? tool : null;
    if (!func) {
      if (cap.family === "deepseek" && !(tool?.type === "web_search" && settings.model === "deepseek-v4-pro" && cap.wireApi === "responses")) {
        // Hosted (server-side) tools only add an optional capability the
        // service cannot provide; omit them with a diagnostic. Client-executed
        // tools (custom, shell, namespaces) would change the task if dropped.
        if (HOSTED_TOOL_TYPES.has(tool?.type)) { omittedTools.add(tool); note("MODEL_TOOL_TYPE_OMITTED", "DeepSeek 当前协议不提供 " + tool.type + " 托管工具，本次未发送该工具；其它工具保持"); continue; }
        throw failure("MODEL_TOOL_TYPE_UNSUPPORTED", "当前 DeepSeek 协议不支持此工具类型" + (typeof tool?.type === "string" ? "（" + tool.type + "）" : "") + "，没有静默撤下原工具");
      }
      if (cap.family === "dashscope" && tool?.type === "image_generation") throw failure("MODEL_TOOL_TYPE_UNSUPPORTED", "百炼当前 Responses 未声明支持 image_generation 工具");
      continue;
    }
    if (!record(func) || typeof func.name !== "string" || !/^[A-Za-z0-9_-]{1,64}$/.test(func.name) || toolNames.has(func.name)) throw failure("MODEL_TOOL_NAME", "函数工具名称或唯一性无效，原请求未发送");
    toolNames.add(func.name);
    if (func.strict === true && cap.strictFunctionCalling === false) {
      delete func.strict;
      note("MODEL_TOOL_STRICT_OMITTED", "当前模型连接未提供严格函数工具模式，已按普通函数工具发送 " + func.name + "，参数 Schema 保持不变");
    }
    assertJsonSchema(cap.wireApi === "anthropic-messages" ? func.input_schema : func.parameters ?? { type: "object", properties: {} }, func.strict === true, cap.wireApi);
  }
  if (omittedTools.size) {
    body.tools = body.tools.filter(tool => !omittedTools.has(tool));
    const omittedTypes = new Set([...omittedTools].map(tool => tool.type));
    if (record(body.tool_choice) && omittedTypes.has(body.tool_choice.type)) { body.tool_choice = "auto"; note("MODEL_TOOL_CHOICE_DOWNGRADED", "指定的托管工具未发送，本次工具选择按 auto 发送"); }
    if (!body.tools.length) { delete body.tools; if (body.tool_choice === "required") { body.tool_choice = "auto"; note("MODEL_TOOL_CHOICE_DOWNGRADED", "未发送的托管工具是唯一工具，required 改为 auto"); } }
  }
  const format = cap.wireApi === "responses" ? body.text?.format : cap.wireApi === "openai-chat-completions" ? body.response_format : body.output_config?.format;
  if (format?.type === "json_schema" && cap.jsonSchema === false) throw failure("MODEL_OUTPUT_FORMAT_UNSUPPORTED", "当前模型服务明确未支持 JSON Schema 输出，原请求未发送");
  if (body.background === true && (cap.wireApi !== "responses" || cap.backgroundResponses === false)) throw failure("MODEL_BACKGROUND_UNSUPPORTED", "当前模型服务不支持可恢复的 Responses 后台任务");
  if (body.parallel_tool_calls != null && typeof body.parallel_tool_calls !== "boolean") throw failure("MODEL_PARAMETER", "parallel_tool_calls 须为布尔值");
  if (body.parallel_tool_calls != null && cap.parallelToolCalls === false) {
    // The documented service has no parallel-control field. Omit it rather
    // than refuse the turn; a single-call request is enforced by the caller
    // from its unchanged original request where a local check exists.
    const requested = body.parallel_tool_calls;
    delete body.parallel_tool_calls;
    note("MODEL_PARALLEL_CONTROL_OMITTED", requested ? "当前模型服务没有并行工具控制参数，未发送 parallel_tool_calls；服务按自身默认方式调用工具"
      : "当前模型服务没有并行工具控制参数，未发送 parallel_tool_calls=false；单次工具调用约束由本地按原请求检查");
  }
  if (body.parallel_tool_calls != null && cap.parallelToolCalls === "unknown") note("MODEL_PARALLEL_CONFIGURED_ONLY", "保留原并行控制请求字段；服务未确认支持，不能据此保证串行调用");
  const effort = settings.reasoningEffort ?? (cap.wireApi === "responses" ? body.reasoning?.effort : cap.wireApi === "openai-chat-completions" ? body.reasoning_effort : body.output_config?.effort) ?? null;
  if (effort != null && !EFFORTS.includes(effort)) throw failure("MODEL_REASONING_LEVEL_UNSUPPORTED", "模型推理档位不受当前协议支持");
  if (cap.supportedEfforts && effort != null && !cap.supportedEfforts.includes(effort)) throw failure("MODEL_REASONING_LEVEL_UNSUPPORTED", "模型推理档位不属于此模型的明确能力合同");
  let actualEffort = effort;
  if (effort != null && cap.effortMap) {
    if (!own(cap.effortMap, effort)) throw failure("MODEL_REASONING_LEVEL_UNSUPPORTED", "当前官方服务不支持此模型推理档位，请选择其支持的档位");
    actualEffort = cap.effortMap[effort];
    if (actualEffort !== effort) note("MODEL_REASONING_LEVEL_MAPPED", "请求推理档位按当前官方服务合同映射为 " + actualEffort);
  }
  let thinking = cap.thinkingEnabled;
  if (actualEffort === "none") thinking = false;
  else if (actualEffort != null) thinking = true;
  if (cap.thinkingCannotDisable && thinking === false) throw failure("MODEL_THINKING_REQUIRED", "该官方型号仅支持思考模式，无法关闭思考");
  const mode = cap.reasoningMode === "auto" ? cap.wireApi === "anthropic-messages" ? "anthropic-adaptive" : "openai-effort" : cap.reasoningMode;
  if (actualEffort != null && mode === "none") throw failure("MODEL_REASONING_UNSUPPORTED", "当前模型已明确不支持可设置的推理强度");
  if (cap.wireApi === "responses") {
    if (body.reasoning?.summary != null && cap.reasoningSummary === false) {
      if (body.reasoning.summary !== "auto") throw failure("MODEL_REASONING_SUMMARY_UNSUPPORTED", "当前模型服务未确认支持此推理摘要设置");
      delete body.reasoning.summary;
      note("MODEL_REASONING_SUMMARY_OMITTED", "没有向当前服务发送未经确认的推理摘要参数；原回复与工具保持");
    }
    if (actualEffort != null) body.reasoning = { ...(body.reasoning ?? {}), effort: actualEffort };
    if (cap.family === "deepseek") {
      // Stateful references and stored prompt templates carry request content
      // that cannot be reconstructed here; they still refuse the request.
      for (const field of ["previous_response_id", "conversation", "prompt"]) if (body[field] != null) throw failure("MODEL_PARAMETER_UNSUPPORTED", "DeepSeek 当前 Responses 服务不支持 " + field + "，原请求未发送");
      // Optional hints the stateless service cannot honor are omitted.
      for (const field of ["context_management", "include", "metadata", "service_tier", "stream_options", "truncation"]) if (body[field] != null) {
        if (field === "truncation" && body[field] === "disabled") continue;
        delete body[field];
        note("MODEL_PARAMETER_OMITTED", "DeepSeek 当前 Responses 服务不提供 " + field + "，本次未发送该可选字段");
      }
      if (body.store === true) throw failure("MODEL_STORAGE_UNSUPPORTED", "DeepSeek 当前 Responses 是无状态服务，不支持保存响应");
      if (body.store === false) { delete body.store; note("MODEL_FIXED_STATELESS", "DeepSeek Responses 按服务合同始终无状态，未发送 store 字段"); }
    }
    if (cap.family === "dashscope" && record(body.text?.format) && body.text.format.type === "json_schema" && !own(body.text.format, "json_schema")) {
      const { type, name, schema, strict, ...extra } = body.text.format;
      if (Object.keys(extra).length || typeof name !== "string" || !record(schema)) throw failure("MODEL_OUTPUT_FORMAT", "百炼 Responses JSON Schema 输出配置无效");
      body.text.format = { type, json_schema: { name, schema, ...(strict == null ? {} : { strict }) } };
      note("MODEL_OUTPUT_FORMAT_ADAPTED", "按百炼 Responses 合同使用嵌套 json_schema 输出配置");
    }
    if (cap.family === "dashscope") {
      for (const tool of body.tools ?? []) if (tool.type === "function" && own(tool, "strict")) {
        if (tool.strict === true) throw failure("MODEL_TOOL_STRICT_UNSUPPORTED", "百炼当前函数工具合同未声明 strict 模式支持");
        delete tool.strict; note("MODEL_TOOL_OPTION_OMITTED", "百炼函数工具保留原 Schema，未发送未列出的 strict 参数");
      }
      if (body.tool_choice === "required" && body.tools?.length !== 1) throw failure("MODEL_TOOL_CHOICE_UNSUPPORTED", "百炼 Responses required 仅支持一个工具，本次没有撤下其它工具");
    }
  } else if (cap.wireApi === "openai-chat-completions") {
    if (mode === "dashscope-thinking") {
      if (cap.thinkingEnabled === null && !cap.configuredFields.includes("thinkingEnabled")) throw failure("MODEL_THINKING_UNCONFIRMED", "当前模型未确认支持百炼思考字段");
      if (thinking != null) body.enable_thinking = thinking;
      if (actualEffort != null && actualEffort !== "none") {
        if (!cap.effortMap && !cap.supportedEfforts) throw failure("MODEL_REASONING_LEVEL_UNSUPPORTED", "该型号只确认思考开关，未确认推理强度档位");
        body.reasoning_effort = actualEffort;
      } else delete body.reasoning_effort;
    } else if (mode === "deepseek-thinking") {
      if (thinking != null) body.thinking = { type: thinking ? "enabled" : "disabled" };
      if (actualEffort != null) body.reasoning_effort = actualEffort;
    } else if (actualEffort != null) body.reasoning_effort = actualEffort;
    if (cap.family === "dashscope" && body.tools?.length && ["glm-5", "glm-5.1", "glm-5.2"].includes(settings.model)) body.tool_stream = true;
    if (cap.family === "dashscope" && body.reasoning_effort != null && body.thinking_budget != null && QWEN38.has(settings.model)) throw failure("MODEL_REASONING_PARAMETER_CONFLICT", "该百炼型号不能同时设置推理档位与思考预算");
    if (cap.family === "deepseek" && body.tool_choice === "required" && thinking !== false) {
      body.tool_choice = "auto";
      note("MODEL_TOOL_CHOICE_DOWNGRADED", "DeepSeek Chat Completions 思考模式不支持 required，本次按 auto 发送；工具列表保持");
    }
    if (cap.family === "deepseek" && record(body.tool_choice) && thinking !== false) throw failure("MODEL_TOOL_CHOICE_UNSUPPORTED", "DeepSeek Chat Completions 思考模式不支持指定工具，请保留自动选择");
    if (cap.family === "dashscope" && body.tool_choice === "required" && !DASH_REQUIRED.has(settings.model)) throw failure("MODEL_TOOL_CHOICE_UNSUPPORTED", "当前百炼型号未确认支持强制 required 工具选择");
    if (cap.family === "dashscope" && record(body.tool_choice) && thinking !== false) throw failure("MODEL_TOOL_CHOICE_UNSUPPORTED", "百炼思考模式不支持指定函数的强制工具选择");
  } else {
    if (actualEffort != null) {
      if (!["low", "medium", "high", "xhigh", "max"].includes(actualEffort) && !(mode === "deepseek-anthropic" && actualEffort === "none")) throw failure("MODEL_REASONING_LEVEL_UNSUPPORTED", "Anthropic 当前推理档位只支持low、medium、high、xhigh或max");
      if (mode === "deepseek-anthropic") body.thinking = { type: thinking ? "enabled" : "disabled" };
      else if (mode === "anthropic-enabled") {
        if (!Number.isSafeInteger(cap.thinkingBudget) || cap.thinkingBudget >= body.max_tokens) throw failure("MODEL_THINKING_BUDGET", "Anthropic 手动思考预算须明确设置，且小于max_tokens");
        body.thinking = { type: "enabled", budget_tokens: cap.thinkingBudget };
      } else if (mode === "anthropic-adaptive") body.thinking = { type: "adaptive" };
      else throw failure("MODEL_REASONING_UNSUPPORTED", "Anthropic 推理字段合同与所选 API 不一致");
      body.output_config = { ...(body.output_config ?? {}), ...(actualEffort === "none" ? {} : { effort: actualEffort }) };
      if (actualEffort === "none") delete body.output_config.effort;
    }
    if (["adaptive", "enabled"].includes(body.thinking?.type) && ["any", "tool"].includes(body.tool_choice?.type)) throw failure("MODEL_TOOL_CHOICE_UNSUPPORTED", "当前 Anthropic 思考回合应使用自动工具选择");
    if (body.thinking?.type === "enabled" && own(body.thinking,"budget_tokens") && (!Number.isSafeInteger(body.thinking.budget_tokens)
      || body.thinking.budget_tokens < 1024 || !Number.isSafeInteger(body.max_tokens) || body.thinking.budget_tokens >= body.max_tokens))
      throw failure("MODEL_THINKING_BUDGET", "思考预算须至少1024，且小于本次实际输出上限；原配置和请求保留");
  }
  const choice = requestedToolChoiceMode(body.tool_choice, cap.wireApi);
  if (choice === "required" || choice === "named") {
    const support = toolChoiceSupport(settings, body);
    if (support[choice] === false) throw failure("MODEL_TOOL_CHOICE_UNSUPPORTED", choice === "required"
      ? "当前模型服务在本次思考状态下不支持强制调用工具，请保留自动选择" : "当前模型服务在本次思考状态下不支持指定函数，请保留自动选择");
  }
  if (cap.family === "unknown" && actualEffort != null) note("MODEL_REASONING_CONFIGURED_ONLY", "推理字段仅依据此连接的明确配置；服务支持情况仍待实际响应");
  return { body, capabilities: cap, diagnostics };
}

function requestedToolChoiceMode(choice, wireApi) {
  if (choice == null) return null;
  if (wireApi === "anthropic-messages") return choice?.type === "any" ? "required" : choice?.type === "tool" ? "named" : choice?.type ?? "invalid";
  if (["auto", "none", "required"].includes(choice)) return choice;
  return record(choice) && choice.type === "function" ? "named" : "invalid";
}

function requestThinkingState(cap, body) {
  if (!record(body)) return cap.thinkingEnabled ?? null;
  if (cap.wireApi === "anthropic-messages") return ["adaptive", "enabled"].includes(body.thinking?.type) ? true : body.thinking?.type === "disabled" ? false : body.thinking == null ? false : null;
  if (cap.wireApi === "openai-chat-completions") {
    if (["enabled", "disabled"].includes(body.thinking?.type)) return body.thinking.type === "enabled";
    if (typeof body.enable_thinking === "boolean") return body.enable_thinking;
    if (body.reasoning_effort === "none") return false;
    return body.reasoning_effort != null ? true : cap.thinkingEnabled ?? null;
  }
  if (body.reasoning?.effort === "none") return false;
  return body.reasoning?.effort != null ? true : cap.thinkingEnabled ?? null;
}

// Required and named function choices are separate service contracts. Each is
// decided for the exact endpoint, model, API and thinking state of this body.
// A model name on another endpoint, or the legacy forcedToolChoice flag, is not
// evidence. Unknown means the request keeps auto; it never means supported.
function toolChoiceSupport(settings, body = null) {
  const cap = resolveModelProtocolCapabilities(settings), thinking = requestThinkingState(cap, body), model = settings.model;
  let required = "unknown", named = "unknown", basis = "unconfirmed";
  if (cap.family === "openai") { required = true; named = true; basis = "official-endpoint-documentation"; }
  else if (cap.family === "anthropic") { required = named = thinking === true ? false : true; basis = "official-endpoint-documentation"; }
  else if (cap.family === "deepseek") {
    basis = "official-endpoint-documentation";
    if (cap.wireApi === "responses") { required = true; named = true; }
    else if (thinking !== false) { required = false; named = false; }
  } else if (cap.family === "dashscope") {
    basis = "official-endpoint-documentation";
    if (cap.wireApi === "responses") { required = Array.isArray(body?.tools) && body.tools.length === 1; named = "unknown"; }
    else { required = DASH_REQUIRED.has(model); named = thinking === false ? "unknown" : false; }
  }
  const configured = normalizeModelProtocolCapabilities(settings, null, cap.wireApi) ?? {};
  for (const [field, key] of [["requiredToolChoice", "required"], ["namedToolChoice", "named"]]) {
    // An explicit connection declaration may fill only an unconfirmed value.
    // A documented unsupported form for this exact service stays unsupported.
    if (typeof configured[field] === "boolean" && (key === "required" ? required : named) === "unknown") {
      if (key === "required") required = configured[field]; else named = configured[field];
      basis = basis === "unconfirmed" ? "explicit-configuration" : basis + "+explicit-configuration";
    }
  }
  return Object.freeze({ version: 1, required, named, thinking, family: cap.family, wireApi: cap.wireApi, model, basis,
    fingerprint: cap.fingerprint, sourceDocs: cap.family === "dashscope" ? [...cap.sourceDocs, DOCS.dashscopeFunctionCalling] : cap.sourceDocs });
}

function discoveredProtocolCapabilities(row, wireApi) {
  if (!record(row) || !WIRES.includes(wireApi)) return null;
  const result = { version: 1 }, aliases = {
    // features.* is the Volcengine Ark (Doubao) /models spelling.
    functionCalling: [row.supports_tools, row.supportsTools, row.supports_function_calling, row.capabilities?.function_calling?.supported, row.capabilities?.tools?.supported, row.features?.tools?.function_calling],
    strictFunctionCalling: [row.capabilities?.strict_function_calling?.supported],
    parallelToolCalls: [row.capabilities?.parallel_tool_calls?.supported],
    jsonSchema: [row.capabilities?.structured_outputs?.supported, row.features?.structured_outputs?.json_schema],
  };
  for (const [key, candidates] of Object.entries(aliases)) {
    const values = candidates.filter(value => typeof value === "boolean");
    if (!values.length) continue;
    if (new Set(values).size > 1) throw failure("MODEL_CAPABILITY_CONFLICT", "服务模型目录返回了冲突的能力字段，原目录数据已保留");
    result[key] = values[0];
  }
  return Object.keys(result).length > 1 ? result : null;
}

module.exports = { toolChoiceSupport, requestedToolChoiceMode, normalizeModelWireApi, effectiveModelWireApi, normalizeModelProtocolCapabilities, officialEndpointFamily, resolveModelProtocolCapabilities, protocolFunctionTools, adaptModelProtocolRequest, discoveredProtocolCapabilities, assertJsonSchema, DOCS };
