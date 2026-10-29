"use strict";
// Pure fixed-enum classifier. Unknown property names and all values stay private.
const BODY_KINDS = Object.freeze(["responses", "responses-fields-missing", "otlp-logs", "otlp-spans", "otlp-metrics", "otlp-mixed", "json-rpc", "other-json", "non-object-json", "encoded-body", "unavailable"]);
const RESPONSES_FIELDS = Object.freeze(["model", "instructions", "input", "tools", "tool_choice", "previous_response_id", "conversation", "stream", "store", "reasoning", "include", "metadata", "text", "parallel_tool_calls", "truncation"]);
function own(value, key) {
  if (!value || typeof value !== "object") return undefined;
  const descriptor = Object.getOwnPropertyDescriptor(value, key);
  if (descriptor && !Object.hasOwn(descriptor, "value")) throw Error("accessor");
  return descriptor?.value;
}
function classifyParsedBody(body) {
  const out = {bodyKind: "non-object-json", responsesBodyCandidate: false,
    knownOtlpFields: {resourceLogs: false, resourceSpans: false, resourceMetrics: false}, responsesKnownFieldCount: 0};
  if (!body || typeof body !== "object" || Array.isArray(body)) return out;
  const otlp = ["resourceLogs", "resourceSpans", "resourceMetrics"];
  for (const key of otlp) out.knownOtlpFields[key] = Array.isArray(own(body, key));
  const present = otlp.filter(key => out.knownOtlpFields[key]);
  if (present.length > 1) out.bodyKind = "otlp-mixed";
  else if (present.length === 1) out.bodyKind = {resourceLogs: "otlp-logs", resourceSpans: "otlp-spans", resourceMetrics: "otlp-metrics"}[present[0]];
  else if (own(body, "jsonrpc") === "2.0" && (typeof own(body, "method") === "string" || Object.hasOwn(body, "result") || Object.hasOwn(body, "error"))) out.bodyKind = "json-rpc";
  else {
    out.responsesKnownFieldCount = RESPONSES_FIELDS.filter(key => Object.hasOwn(body, key)).length;
    const model = own(body, "model"), input = own(body, "input");
    out.responsesBodyCandidate = typeof model === "string" && model.length > 0 && (typeof input === "string" || Array.isArray(input));
    out.bodyKind = out.responsesBodyCandidate ? "responses" : out.responsesKnownFieldCount ? "responses-fields-missing" : "other-json";
  }
  return out;
}
function classifyBodyBytes(bytes) {
  const unavailable = {bodyKind: "unavailable", responsesBodyCandidate: false,
    knownOtlpFields: {resourceLogs: false, resourceSpans: false, resourceMetrics: false}, responsesKnownFieldCount: 0};
  if (!Buffer.isBuffer(bytes) || bytes.length > 4 * 1024 * 1024) return unavailable;
  if (bytes.length >= 2 && bytes[0] === 0x1f && bytes[1] === 0x8b) return {...unavailable, bodyKind: "encoded-body"};
  let copy;
  try { copy = Buffer.from(bytes); return classifyParsedBody(JSON.parse(copy.toString("utf8"))); }
  catch { return unavailable; }
  finally { copy?.fill(0); }
}
module.exports = {classifyParsedBody, classifyBodyBytes, BODY_KINDS, RESPONSES_FIELDS};
