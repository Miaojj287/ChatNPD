"use strict";

// A request ceiling is a declared generation limit, never a token estimate or
// proof of the service's output capacity. See the source/SDK contract in
// research/2026-11-05-custom-model-budget/output/OUTPUT_BUDGET_CONTRACT.md.
const { officialEndpointFamily } = require("./rea-chat-model-protocol-capabilities.cjs");
const WIRES = Object.freeze(["responses", "openai-chat-completions", "anthropic-messages"]);
const PARAMETERS = Object.freeze(["max_output_tokens", "max_completion_tokens", "max_tokens"]);
const record = value => value !== null && typeof value === "object" && !Array.isArray(value);
const own = (value, key) => record(value) && Object.hasOwn(value, key);
const failure = (code, message) => Object.assign(Error(message), { name: "ModelOutputBudgetError", code });

function positiveInteger(value, label) {
  if (!Number.isSafeInteger(value) || value < 1) throw failure("MODEL_OUTPUT_BUDGET_CONFIG", label + "须为正安全整数");
  return value;
}

function checkedWire(wireApi) {
  if (!WIRES.includes(wireApi)) throw failure("MODEL_OUTPUT_BUDGET_PROTOCOL", "输出上限的模型 API 协议无效");
  return wireApi;
}

function checkedParameter(value, wireApi) {
  if (!PARAMETERS.includes(value)) throw failure("MODEL_OUTPUT_BUDGET_PARAMETER", "输出上限参数只支持 max_output_tokens、max_completion_tokens 或 max_tokens");
  const compatible = wireApi === "responses" ? value === "max_output_tokens"
    : wireApi === "anthropic-messages" ? value === "max_tokens"
    : value === "max_tokens" || value === "max_completion_tokens";
  if (!compatible) throw failure("MODEL_OUTPUT_BUDGET_PROTOCOL", "输出上限参数与所选模型 API 协议不一致");
  return value;
}

function declaredBounds(row, previous, options) {
  const limits = [];
  const contextWindow = options.contextWindow ?? row.contextWindow ?? previous?.contextWindow;
  const modelMaxOutputTokens = options.modelMaxOutputTokens ?? row.modelMaxOutputTokens ?? previous?.modelMaxOutputTokens;
  if (contextWindow != null) limits.push(positiveInteger(contextWindow, "声明的上下文窗口"));
  if (modelMaxOutputTokens != null) limits.push(positiveInteger(modelMaxOutputTokens, "声明的模型最大输出"));
  return limits;
}

function assertWithinBounds(value, limits) {
  if (value != null && limits.some(limit => value > limit)) throw failure("MODEL_OUTPUT_BUDGET_LIMIT", "输出上限超过已声明的上下文窗口或模型最大输出");
}

function normalizeModelOutputBudget(row, previous, wireApi, options = {}) {
  checkedWire(wireApi);
  if (!record(row) || previous != null && !record(previous) || !record(options)) throw failure("MODEL_OUTPUT_BUDGET_CONFIG", "模型输出上限配置格式无效");
  // Omitted fields preserve the saved declaration. Explicit null clears it.
  const configured = key => own(row, key) && row[key] !== undefined ? row[key] : previous?.[key] ?? null;
  const maxOutputTokens = configured("maxOutputTokens");
  const outputTokenParameter = configured("outputTokenParameter");
  if (maxOutputTokens != null) positiveInteger(maxOutputTokens, "最大输出 token 数");
  if (outputTokenParameter != null) checkedParameter(outputTokenParameter, wireApi);
  assertWithinBounds(maxOutputTokens, declaredBounds(row, previous, options));
  return { maxOutputTokens, outputTokenParameter };
}

// For an already-declared source ceiling crossing protocols, the caller may
// need a destination field before constructing the destination request. Null
// means that this service needs an explicit declaration, not a guessed field.
function resolveOutputTokenParameter(settings) {
  if (!record(settings)) throw failure("MODEL_OUTPUT_BUDGET_CONFIG", "模型输出上限配置格式无效");
  const configured = normalizeModelOutputBudget(settings, null, settings.wireApi);
  if (configured.outputTokenParameter != null) return configured.outputTokenParameter;
  if (settings.wireApi === "responses") return "max_output_tokens";
  if (settings.wireApi === "anthropic-messages") return "max_tokens";
  const family = officialEndpointFamily(settings);
  if (family === "openai") return "max_completion_tokens";
  if (family === "deepseek") return "max_tokens";
  return null;
}

function defaultParameter(settings, configured, requestParameter, options) {
  if (configured.outputTokenParameter != null) return configured.outputTokenParameter;
  if (configured.maxOutputTokens == null) return requestParameter;
  if (settings.wireApi === "responses") return "max_output_tokens";
  if (settings.wireApi === "anthropic-messages") return "max_tokens";
  const family = officialEndpointFamily(settings);
  if (family === "openai") return requestParameter ?? "max_completion_tokens";
  if (family === "deepseek") return requestParameter ?? "max_tokens";
  // Compatible SDKs map to max_tokens, but that does not identify an opaque
  // service or a model-specific DashScope contract. A saved declaration is
  // required by default. The opt-out can only reuse an explicit request field.
  if (options.requireExplicit === false && requestParameter != null) return requestParameter;
  throw failure("MODEL_OUTPUT_BUDGET_PARAMETER_REQUIRED", "此 Chat Completions 服务的输出参数尚未确认，请明确选择输出上限参数");
}

function applyModelOutputBudget(settings, input, options = {}) {
  if (!record(settings) || !record(input) || !record(options)) throw failure("MODEL_OUTPUT_BUDGET_REQUEST", "模型输出上限请求格式无效");
  const wireApi = checkedWire(settings.wireApi);
  if (options.requireExplicit != null && typeof options.requireExplicit !== "boolean") throw failure("MODEL_OUTPUT_BUDGET_CONFIG", "输出参数确认选项须为布尔值");
  const configured = normalizeModelOutputBudget(settings, null, wireApi, options);
  const fields = PARAMETERS.filter(key => own(input, key));
  if (fields.length > 1) throw failure("MODEL_OUTPUT_BUDGET_CONFLICT", "请求包含多个输出上限参数，原请求未发送");
  const requestParameter = fields[0] ?? null;
  const requestMaxOutputTokens = requestParameter == null ? null : positiveInteger(input[checkedParameter(requestParameter, wireApi)], "请求最大输出 token 数");
  const parameter = defaultParameter(settings, configured, requestParameter, options);
  if (parameter != null) checkedParameter(parameter, wireApi);
  if (requestParameter != null && parameter !== requestParameter) throw failure("MODEL_OUTPUT_BUDGET_CONFLICT", "模型配置与请求的输出上限参数冲突，原字段未转换");

  const hasFallbackParameter = options.fallbackTokenParameter != null;
  const hasFallbackMax = options.fallbackMaxOutputTokens != null;
  if (hasFallbackParameter !== hasFallbackMax) throw failure("MODEL_OUTPUT_BUDGET_CONFIG", "请求默认输出上限须同时声明参数和数值");
  let isFallback = false;
  if (hasFallbackParameter) {
    checkedParameter(options.fallbackTokenParameter, wireApi);
    positiveInteger(options.fallbackMaxOutputTokens, "请求默认输出 token 数");
    isFallback = requestParameter === options.fallbackTokenParameter && requestMaxOutputTokens === options.fallbackMaxOutputTokens;
  }

  const configuredMaxOutputTokens = configured.maxOutputTokens;
  const effectiveMaxOutputTokens = configuredMaxOutputTokens == null ? requestMaxOutputTokens
    : requestMaxOutputTokens == null || isFallback ? configuredMaxOutputTokens
    : Math.min(configuredMaxOutputTokens, requestMaxOutputTokens);
  assertWithinBounds(effectiveMaxOutputTokens, declaredBounds(settings, null, options));

  // Copy only the outer record: histories, tools, reasoning fields and private
  // settings remain untouched. No output field is added when no cap exists.
  const body = { ...input }, diagnostics = [];
  if (configuredMaxOutputTokens != null) body[parameter] = effectiveMaxOutputTokens;
  const source = configuredMaxOutputTokens == null ? requestMaxOutputTokens == null ? "unconfigured" : isFallback ? "fallback" : "request"
    : isFallback ? "model-replaces-fallback" : requestMaxOutputTokens == null ? "model" : "model-and-request";
  if (configuredMaxOutputTokens != null && requestMaxOutputTokens !== effectiveMaxOutputTokens) diagnostics.push({
    code: isFallback ? "MODEL_OUTPUT_BUDGET_FALLBACK_REPLACED" : requestMaxOutputTokens == null ? "MODEL_OUTPUT_BUDGET_APPLIED" : "MODEL_OUTPUT_BUDGET_REDUCED",
    message: isFallback ? "已按模型配置替换请求默认输出上限" : requestMaxOutputTokens == null ? "已应用模型配置的输出上限" : "已保留模型与请求中较小的输出上限",
  });
  return {
    body, diagnostics,
    budget: { configuredMaxOutputTokens, parameter, effectiveMaxOutputTokens, source },
  };
}

module.exports = { normalizeModelOutputBudget, applyModelOutputBudget, resolveOutputTokenParameter };
