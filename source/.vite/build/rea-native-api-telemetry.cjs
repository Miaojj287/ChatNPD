"use strict";
// Inert adapter for an already verified native telemetry read boundary.
// Requiring this file never enables OTEL, starts a collector or reads logs.
// Native record_api_request has outcome metadata, no serialized input and no
// turn ID. Those two evidence scopes stay unknown even with matching owners.
const { projectHeaders, projectError } = require("./rea-responses-metadata.cjs");
const apiEvent = "codex.api_request";
const targets = new Map([["codex_otel.trace_safe", "trace-safe"], ["codex_otel.log_only", "log-only"]]);
const authFields = Object.freeze({
  headerAttached: "auth.header_attached",
  retryAfterUnauthorized: "auth.retry_after_unauthorized",
  openaiKeyEnvironmentPresent: "auth.env_openai_api_key_present",
  codexKeyEnvironmentPresent: "auth.env_codex_api_key_present",
  codexKeyEnvironmentEnabled: "auth.env_codex_api_key_enabled",
  providerKeyEnvironmentPresent: "auth.env_provider_key_present",
  refreshTokenUrlOverridePresent: "auth.env_refresh_token_url_override_present"
});
const absent = Symbol("absent"), unreadable = Symbol("unreadable");
function read(value, key, audit) {
  if (value == null || typeof value !== "object" || value === unreadable) return absent;
  try {
    const descriptor = Object.getOwnPropertyDescriptor(value, key);
    if (descriptor == null) return absent;
    if (!Object.hasOwn(descriptor, "value")) { audit.failed = true; return unreadable; }
    return descriptor.value;
  } catch { audit.failed = true; return unreadable; }
}
function object(value, audit) {
  try { return value != null && typeof value === "object" && !Array.isArray(value); }
  catch { audit.failed = true; return false; }
}
const nonempty = value => typeof value === "string" && value.length > 0;
const bool = value => typeof value === "boolean" ? value : null;
// duration_ms uses a formatting visitor in the native function. Accept only a
// bounded unsigned decimal if that visitor exposes its value as a string.
const numeric = value => {
  if (typeof value === "string" && /^\d{1,16}$/.test(value)) {
    const parsed = Number(value);
    return Number.isSafeInteger(parsed) ? parsed : null;
  }
  return typeof value === "number" && Number.isFinite(value) && value >= 0 && value <= Number.MAX_SAFE_INTEGER ? value : null;
};
function match(actual, expected) { return nonempty(actual) && nonempty(expected) ? actual === expected : null; }
function timestamp(value) {
  return typeof value === "string" && /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}\.\d{3}Z$/.test(value) && Number.isFinite(Date.parse(value)) ? value : null;
}
function projectNativeApiTelemetry(event, expectedOwner = {}) {
  const audit = { failed: false }, fields = read(event, "fields", audit), target = read(event, "target", audit);
  const eventName = read(fields, "event.name", audit), allowedTarget = targets.get(target);
  const out = {
    source: "native-cli-telemetry", phase: "api-attempt-result", state: "unknown", reason: null,
    event: null, telemetryTarget: allowedTarget ?? "unknown", at: null,
    requestStructureState: "unknown", turnOwnershipState: "unknown",
    conversationMatch: null, modelMatch: null,
    httpStatus: null, durationMs: null, attempt: null,
    endpointPresent: false, errorMessagePresent: false, errorCodePresent: false, errorCode: null,
    auth: Object.fromEntries(Object.keys(authFields).map(key => [key, null])),
    projectionComplete: false
  };
  if (!object(event, audit) || !object(fields, audit)) out.reason = "shape";
  else if (allowedTarget == null) out.reason = "telemetry-target-unavailable";
  else if (eventName !== apiEvent) out.reason = "telemetry-event-unavailable";
  else {
    out.event = apiEvent;
    out.at = timestamp(read(fields, "event.timestamp", audit));
    const status = read(fields, "http.response.status_code", audit);
    out.httpStatus = projectHeaders(status, undefined).httpStatus;
    out.durationMs = numeric(read(fields, "duration_ms", audit));
    const attempt = read(fields, "attempt", audit);
    out.attempt = Number.isSafeInteger(attempt) && attempt >= 0 ? attempt : null;
    out.endpointPresent = nonempty(read(fields, "endpoint", audit));
    out.errorMessagePresent = nonempty(read(fields, "error.message", audit));
    const code = read(fields, "auth.error_code", audit);
    out.errorCodePresent = code !== absent && code !== unreadable && code !== null;
    out.errorCode = projectError({ code }).errorCode;
    out.conversationMatch = match(read(fields, "conversation.id", audit), read(expectedOwner, "expectedConversationId", audit));
    out.modelMatch = match(read(fields, "model", audit), read(expectedOwner, "expectedModel", audit));
    for (const [key, field] of Object.entries(authFields)) out.auth[key] = bool(read(fields, field, audit));
    out.state = "observed";
    out.projectionComplete = true;
  }
  if (audit.failed) {
    out.state = "unknown"; out.reason = "inspection-error"; out.projectionComplete = false;
  }
  return out;
}
const nativeTelemetryRecordingSchema = Object.freeze({
  keys: Object.freeze(["telemetryTarget", "requestStructureState", "turnOwnershipState", "conversationMatch", "modelMatch", "durationMs", "attempt", "endpointPresent", "errorMessagePresent", "auth", ...Object.keys(authFields)]),
  enums: Object.freeze(["native-cli-telemetry", "api-attempt-result", apiEvent, "trace-safe", "log-only", "telemetry-target-unavailable", "telemetry-event-unavailable"])
});
module.exports = { projectNativeApiTelemetry, nativeTelemetryRecordingSchema };
