"use strict";
// Inert structural projection. Bind only to bytes from the actual sending
// boundary; a rollout or turn/start request is not an HTTP request receipt.
// No network, filesystem, credentials, content, names, IDs or fingerprints.
const requestFields = ["model", "instructions", "input", "tools", "tool_choice", "previous_response_id", "conversation", "stream", "store", "reasoning", "include", "metadata", "text", "parallel_tool_calls", "truncation"];
const itemTypes = new Set(["message", "reasoning", "function_call", "function_call_output", "custom_tool_call", "custom_tool_call_output", "web_search_call", "image_generation_call", "computer_call", "computer_call_output", "local_shell_call", "local_shell_call_output", "item_reference"]);
const roles = new Set(["system", "developer", "user", "assistant", "tool"]);
const contentTypes = new Set(["input_text", "output_text", "input_image", "input_file", "summary_text", "reasoning_text", "refusal"]);
const effortTypes = new Set(["none", "minimal", "low", "medium", "high", "xhigh", "max", "ultra", "persistent"]);
const summaryTypes = new Set(["none", "auto", "concise", "detailed"]);
const toolTypes = new Set(["function", "custom", "namespace", "web_search", "web_search_preview", "computer", "computer_use_preview", "local_shell", "shell", "code_interpreter", "file_search", "image_generation", "mcp", "apply_patch"]);
const jsonTypes = new Set(["missing", "unknown", "null", "boolean", "number", "string", "array", "object"]);
const schemaTypes = new Set(["null", "boolean", "number", "integer", "string", "array", "object"]);
const formatTypes = new Set(["text", "grammar"]), grammarTypes = new Set(["lark", "regex"]);
const strictTypes = new Set(["true", "false", "missing", "other"]);
const choiceTypes = new Set(["auto", "none", "required"]), choiceObjectTypes = new Set([...toolTypes, "allowed_tools"]);
const truncationTypes = new Set(["auto", "disabled"]), httpVersions = new Set(["1.0", "1.1", "2.0", "2", "3.0", "3"]);
// A fixed diagnostic allowlist; unknown server values never cross the boundary.
const errorTypes = new Set(["server_error", "invalid_request_error", "authentication_error", "permission_error", "rate_limit_error", "not_found_error", "api_error", "timeout_error"]);
const errorCodes = new Set(["server_error", "invalid_request", "invalid_request_error", "rate_limit_exceeded", "insufficient_quota", "model_not_found", "context_length_exceeded", "invalid_api_key", "unsupported_parameter", "invalid_value", "content_policy_violation", "internal_error", "service_unavailable", "overloaded", "inference_timeout"]);
const sseTypes = new Set(["response.created", "response.in_progress", "response.queued", "response.completed", "response.failed", "response.incomplete", "response.output_item.added", "response.output_item.done", "response.content_part.added", "response.content_part.done", "response.output_text.delta", "response.output_text.done", "response.reasoning_summary_text.delta", "response.reasoning_summary_text.done", "response.function_call_arguments.delta", "response.function_call_arguments.done", "error"]);
const missing = Symbol("missing"), unknown = Symbol("unknown");
const inc = (counts, value, allowed) => { const key = allowed.has(value) ? value : "other"; counts[key] = (counts[key] ?? 0) + 1; };
function inspection() {
  return { complete: true, issue: null, remaining: 20000,
    fail(issue) { this.complete = false; this.issue ??= issue; },
    consume() { if (this.remaining-- > 0) return true; this.fail("budget"); return false; } };
}
function read(object, key, context) {
  if (object === missing || object === unknown || object == null || typeof object !== "object") return missing;
  try {
    const descriptor = Object.getOwnPropertyDescriptor(object, key);
    if (descriptor == null) return missing;
    if (!Object.hasOwn(descriptor, "value")) { context.fail("shape"); return unknown; }
    return descriptor.value;
  } catch { context.fail("inspection-error"); return unknown; }
}
function type(value, context) {
  if (value === missing) return "missing";
  if (value === unknown) return "unknown";
  if (value === null) return "null";
  if (typeof value === "object") {
    try { return Array.isArray(value) ? "array" : "object"; }
    catch { context.fail("inspection-error"); return "unknown"; }
  }
  if (["string", "boolean"].includes(typeof value)) return typeof value;
  if (typeof value === "number" && Number.isFinite(value)) return "number";
  return "unknown";
}
function count(value, context) {
  if (type(value, context) !== "array") return 0;
  const length = read(value, "length", context);
  if (Number.isSafeInteger(length) && length >= 0) return length;
  context.fail("shape"); return 0;
}
function each(value, context, visit) {
  const length = count(value, context);
  for (let index = 0; index < length; index += 1) {
    if (!context.consume()) break;
    visit(read(value, String(index), context));
  }
}
function ownKeys(value, context) {
  if (type(value, context) !== "object") return [];
  try { return Object.getOwnPropertyNames(value); }
  catch { context.fail("inspection-error"); return []; }
}
const nonempty = value => typeof value === "string" && value.length > 0;
const bool = value => typeof value === "boolean" ? value : null;
const known = (value, allowed) => allowed.has(value) ? value : null;
function completeness(out, context) { out.projectionComplete = context.complete; out.projectionIssue = context.issue; return out; }
function projectParameters(value, context, out) {
  if (value === missing) return;
  out.presentCount += 1;
  const form = type(value, context);
  if (form === "null") { out.nullCount += 1; return; }
  if (form !== "object") { out.otherCount += 1; return; }
  out.objectCount += 1;
  const pending = [{ value, depth: 0 }];
  while (pending.length > 0) {
    if (!context.consume()) break;
    const next = pending.pop(), node = next.value;
    if (type(node, context) !== "object") continue;
    out.schemaNodeCount += 1;
    const rootType = read(node, "type", context);
    if (next.depth === 0) {
      if (type(rootType, context) === "array") each(rootType, context, value => inc(out.rootTypes, value, schemaTypes));
      else inc(out.rootTypes, rootType, schemaTypes);
    }
    const properties = read(node, "properties", context), names = ownKeys(properties, context);
    out.propertyCount += names.length;
    const required = read(node, "required", context);
    out.requiredCount += count(required, context);
    each(required, context, value => inc(out.requiredTypes, type(value, context), jsonTypes));
    const additional = read(node, "additionalProperties", context);
    out.additionalPropertiesFalseCount += additional === false ? 1 : 0;
    if (next.depth >= 8) {
      if (names.length > 0 || type(additional, context) === "object" || ["items", "$defs", "anyOf", "oneOf", "allOf"].some(key => read(node, key, context) !== missing)) context.fail("budget");
      continue;
    }
    for (const name of names) {
      if (!context.consume()) break;
      pending.push({ value: read(properties, name, context), depth: next.depth + 1 });
    }
    const definitions = read(node, "$defs", context);
    for (const name of ownKeys(definitions, context)) {
      if (!context.consume()) break;
      pending.push({ value: read(definitions, name, context), depth: next.depth + 1 });
    }
    for (const key of ["items", "additionalProperties"]) {
      const child = read(node, key, context);
      if (type(child, context) === "object") pending.push({ value: child, depth: next.depth + 1 });
      else if (type(child, context) === "array") each(child, context, value => pending.push({ value, depth: next.depth + 1 }));
    }
    for (const key of ["anyOf", "oneOf", "allOf"]) each(read(node, key, context), context, value => pending.push({ value, depth: next.depth + 1 }));
  }
}
function projectTools(value, context, out) {
  const pending = [];
  each(value, context, value => pending.push({ value, depth: 0 }));
  while (pending.length > 0) {
    if (!context.consume()) break;
    const next = pending.pop(), tool = next.value;
    inc(out.toolValueTypes, type(tool, context), jsonTypes);
    const toolType = read(tool, "type", context);
    inc(next.depth === 0 ? out.toolTypes : out.nestedToolTypes, toolType, toolTypes);
    const strict = read(tool, "strict", context);
    inc(out.toolStrict, strict === true ? "true" : strict === false ? "false" : strict === missing ? "missing" : "other", strictTypes);
    const format = read(tool, "format", context), formatType = read(format, "type", context);
    if (format !== missing) {
      inc(out.toolFormatTypes, formatType, formatTypes);
      if (formatType === "grammar") {
        inc(out.grammarTypes, read(format, "syntax", context), grammarTypes);
        inc(out.grammarDefinitionTypes, type(read(format, "definition", context), context), jsonTypes);
      }
    }
    projectParameters(read(tool, "parameters", context), context, out.toolParameters);
    if (toolType !== "namespace") continue;
    out.namespaceToolCount += 1;
    out.namespaceNamePresentCount += nonempty(read(tool, "name", context)) ? 1 : 0;
    out.maxNamespaceDepth = Math.max(out.maxNamespaceDepth, next.depth + 1);
    const nested = read(tool, "tools", context);
    out.nestedToolCount += count(nested, context);
    if (next.depth >= 8 && count(nested, context) > 0) { context.fail("budget"); continue; }
    each(nested, context, value => pending.push({ value, depth: next.depth + 1 }));
  }
}
function projectRequest(body) {
  const context = inspection(), bodyType = type(body, context), object = bodyType === "object" ? body : {};
  if (bodyType !== "object") context.fail("shape");
  const input = read(object, "input", context), inputType = type(input, context), reasoning = read(object, "reasoning", context);
  const effort = read(reasoning, "effort", context), summary = read(reasoning, "summary", context);
  const tools = read(object, "tools", context), include = read(object, "include", context);
  const choice = read(object, "tool_choice", context), conversation = read(object, "conversation", context);
  const out = {
    inputForm: ["string", "array"].includes(inputType) ? inputType : "other", fieldPresence: {}, fieldTypes: {},
    inputCount: inputType === "array" ? count(input, context) : inputType === "string" ? 1 : 0,
    inputValueTypes: {}, itemTypes: {}, roles: {}, contentTypes: {}, contentForms: {}, contentValueTypes: {}, itemIdCount: 0,
    functionCallCount: 0, functionOutputCount: 0, unmatchedOutputCount: 0, callsWithoutOutputCount: 0,
    duplicateCallIdCount: 0, duplicateOutputIdCount: 0, missingCallIdCount: 0, missingOutputIdCount: 0, pairTypeMismatchCount: 0,
    encryptedReasoningItemCount: 0,
    toolCount: count(tools, context), toolTypes: {}, nestedToolTypes: {}, toolValueTypes: {},
    namespaceToolCount: 0, namespaceNamePresentCount: 0, nestedToolCount: 0, maxNamespaceDepth: 0,
    toolStrict: {}, toolFormatTypes: {}, grammarTypes: {}, grammarDefinitionTypes: {},
    toolParameters: { presentCount: 0, nullCount: 0, objectCount: 0, otherCount: 0, schemaNodeCount: 0, propertyCount: 0, requiredCount: 0, requiredTypes: {}, rootTypes: {}, additionalPropertiesFalseCount: 0 },
    reasoning: { effortPresent: effort !== missing, summaryPresent: summary !== missing, effortType: type(effort, context), summaryType: type(summary, context), effort: known(effort, effortTypes), summary: known(summary, summaryTypes) },
    stream: bool(read(object, "stream", context)), store: bool(read(object, "store", context)), parallelToolCalls: bool(read(object, "parallel_tool_calls", context)),
    toolChoice: known(choice, choiceTypes), toolChoiceObjectType: known(read(choice, "type", context), choiceObjectTypes), truncation: known(read(object, "truncation", context), truncationTypes),
    includeCount: count(include, context), includeTypes: {}, previousResponseIdNonempty: nonempty(read(object, "previous_response_id", context)),
    conversationNonempty: nonempty(conversation) || nonempty(read(conversation, "id", context))
  };
  for (const key of requestFields) { const value = read(object, key, context); out.fieldPresence[key] = value !== missing; out.fieldTypes[key] = type(value, context); }
  const calls = new Map(), outputs = new Map();
  each(input, context, item => {
    inc(out.inputValueTypes, type(item, context), jsonTypes);
    if (type(item, context) !== "object") { inc(out.itemTypes, "other", itemTypes); return; }
    const itemType = read(item, "type", context), role = read(item, "role", context), content = read(item, "content", context);
    inc(out.itemTypes, itemType === missing && role !== missing && role !== null ? "message" : itemType, itemTypes);
    if (role !== missing && role !== null) inc(out.roles, role, roles);
    const id = read(item, "id", context);
    out.itemIdCount += id !== missing && id !== null && id !== unknown ? 1 : 0;
    inc(out.contentForms, type(content, context), jsonTypes);
    each(content, context, value => { inc(out.contentValueTypes, type(value, context), jsonTypes); inc(out.contentTypes, read(value, "type", context), contentTypes); });
    out.encryptedReasoningItemCount += itemType === "reasoning" && nonempty(read(item, "encrypted_content", context)) ? 1 : 0;
    const isCall = itemType === "function_call" || itemType === "custom_tool_call", isOutput = itemType === "function_call_output" || itemType === "custom_tool_call_output";
    if (!isCall && !isOutput) return;
    const callId = read(item, "call_id", context), family = itemType.startsWith("custom_") ? "custom" : "function", collection = isCall ? calls : outputs;
    out[isCall ? "functionCallCount" : "functionOutputCount"] += 1;
    if (!nonempty(callId)) { out[isCall ? "missingCallIdCount" : "missingOutputIdCount"] += 1; return; }
    if (collection.has(callId)) out[isCall ? "duplicateCallIdCount" : "duplicateOutputIdCount"] += 1;
    else collection.set(callId, new Set());
    collection.get(callId).add(family);
  });
  for (const [id, families] of outputs) {
    if (!calls.has(id)) out.unmatchedOutputCount += 1;
    else for (const family of families) if (!calls.get(id).has(family)) out.pairTypeMismatchCount += 1;
  }
  for (const id of calls.keys()) if (!outputs.has(id)) out.callsWithoutOutputCount += 1;
  projectTools(tools, context, out);
  each(include, context, value => inc(out.includeTypes, type(value, context), jsonTypes));
  return completeness(out, context);
}
function projectHeaders(status, contentType, details = {}) {
  const context = inspection(), normalizedType = typeof contentType === "string" ? contentType.toLowerCase() : null;
  const encoding = read(details, "contentEncoding", context), version = read(details, "httpVersion", context), normalizedEncoding = typeof encoding === "string" ? encoding.trim().toLowerCase() : null;
  return completeness({ httpStatus: Number.isInteger(status) && status >= 100 && status <= 599 ? status : null,
    contentKind: normalizedType == null ? "unknown" : normalizedType.includes("text/event-stream") ? "sse" : normalizedType.includes("json") ? "json" : "other",
    httpVersion: known(version, httpVersions) ?? "unknown",
    contentEncoding: normalizedEncoding == null ? "unknown" : ["identity", "gzip", "br", "deflate", "zstd"].includes(normalizedEncoding) ? normalizedEncoding : normalizedEncoding.includes(",") ? "multiple" : "other"
  }, context);
}
function errorProjection(error, context) {
  const code = read(error, "code", context), errorType = read(error, "type", context);
  return { errorObjectPresent: error !== missing && error !== null && error !== unknown, errorObjectType: type(error, context),
    errorTypePresent: errorType !== missing && errorType !== null, errorCodePresent: code !== missing && code !== null,
    errorTypeType: type(errorType, context), errorCodeType: type(code, context), errorType: known(errorType, errorTypes), errorCode: known(code, errorCodes) };
}
function projectError(error) { const context = inspection(); return completeness(errorProjection(error, context), context); }
function projectSseEvent(eventName, parsedData) {
  const context = inspection(), reported = read(parsedData, "type", context), response = read(parsedData, "response", context);
  let error = read(parsedData, "error", context);
  if (error === missing || error === null) error = read(response, "error", context);
  if ((error === missing || error === null) && (reported === "error" || eventName === "error") && read(parsedData, "code", context) !== missing) error = parsedData;
  return completeness({ event: sseTypes.has(reported) ? reported : sseTypes.has(eventName) ? eventName : "other",
    outputIndexPresent: type(read(parsedData, "output_index", context), context) === "number", ...errorProjection(error, context), deltaPresent: typeof read(parsedData, "delta", context) === "string"
  }, context);
}
// Root can add these constants to the recording allowlist without permitting
// arbitrary input property names or strings. Existing exports stay compatible.
const metadataRecordingSchema = Object.freeze({
  keys: Object.freeze([...new Set([
    ...requestFields, ...itemTypes, ...roles, ...contentTypes, ...toolTypes, ...jsonTypes, ...schemaTypes, ...formatTypes, ...grammarTypes, ...sseTypes,
    "projectionComplete", "projectionIssue", "fieldTypes", "inputValueTypes", "contentForms", "contentValueTypes",
    "duplicateCallIdCount", "duplicateOutputIdCount", "missingCallIdCount", "missingOutputIdCount", "pairTypeMismatchCount",
    "toolTypes", "nestedToolTypes", "toolValueTypes", "namespaceToolCount", "namespaceNamePresentCount", "nestedToolCount", "maxNamespaceDepth",
    "toolStrict", "toolFormatTypes", "grammarTypes", "grammarDefinitionTypes", "toolParameters", "presentCount", "nullCount", "objectCount", "otherCount",
    "schemaNodeCount", "propertyCount", "requiredCount", "requiredTypes", "rootTypes", "additionalPropertiesFalseCount", "true", "false",
    "effortType", "summaryType", "parallelToolCalls", "toolChoice", "toolChoiceObjectType", "includeCount", "includeTypes", "conversationNonempty",
    "contentEncoding", "event", "outputIndexPresent", "errorObjectType", "errorTypePresent", "errorTypeType", "errorCodeType", "errorType", "errorCode"
  ])]),
  enums: Object.freeze([...new Set([
    ...jsonTypes, ...effortTypes, ...summaryTypes, ...toolTypes, ...schemaTypes, ...formatTypes, ...grammarTypes, ...errorTypes, ...errorCodes, ...sseTypes,
    ...choiceTypes, ...choiceObjectTypes, ...truncationTypes, ...httpVersions, "identity", "gzip", "br", "deflate", "zstd", "multiple", "other", "shape", "budget", "inspection-error"
  ])])
});
module.exports = { projectRequest, projectHeaders, projectSseEvent, projectError, metadataRecordingSchema };
