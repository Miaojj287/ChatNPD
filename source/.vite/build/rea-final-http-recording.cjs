"use strict";
// Only these exact paths accept names or HMAC values. The general recording
// boundary continues to reject arbitrary strings and arrays.
const NAME = /^[A-Za-z_][A-Za-z0-9_.-]{0,255}$/;
const HASH = /^[a-f0-9]{64}$/;
const REQUEST_KEYS = new Set(["model", "instructions", "input", "tools", "tool_choice", "previous_response_id", "conversation", "stream", "store", "reasoning", "include", "metadata", "text", "parallel_tool_calls", "truncation"]);
const REASONS = new Set(["native-boundary-unverified", "body-unavailable", "budget", "content-encoded", "shape", "inspection-error", "not-responses-body"]);
const BODY_KINDS = new Set(["responses", "responses-fields-missing", "otlp-logs", "otlp-spans", "otlp-metrics", "otlp-mixed", "json-rpc", "other-json", "non-object-json", "encoded-body", "unavailable"]);
const OWNER_KEYS = ["processHash", "requestHash", "threadHash", "turnHash"];
function own(value, key) {
  if (!value || typeof value !== "object") return undefined;
  const descriptor = Object.getOwnPropertyDescriptor(value, key);
  return descriptor && Object.hasOwn(descriptor, "value") ? descriptor.value : undefined;
}
const count = value => Number.isSafeInteger(value) && value >= 0 ? value : 0;
function names(value, allowed) {
  if (!Array.isArray(value) || value.length > 256) return [];
  const result = new Set();
  for (let index = 0; index < value.length; index += 1) {
    const name = own(value, String(index));
    if (typeof name === "string" && allowed(name)) result.add(name);
  }
  return [...result].sort();
}
function projectFinalHttpRecording(value, projectStructure) {
  const inputOwner = own(value, "owner"), owner = {};
  for (const key of OWNER_KEYS) {
    const hash = own(inputOwner, key);
    owner[key] = typeof hash === "string" && HASH.test(hash) ? hash : null;
  }
  const reportedState = own(value, "state"), reason = own(value, "reason");
  const status = own(value, "httpStatus");
  const request = own(value, "request");
  const bodyKind = BODY_KINDS.has(own(value, "bodyKind")) ? own(value, "bodyKind") : "unavailable";
  const responsesBodyCandidate = bodyKind === "responses" && own(value, "responsesBodyCandidate") === true;
  const inputOtlp = own(value, "knownOtlpFields");
  return {
    source: "native-http-shape", phase: "outgoing-body-data-frame",
    state: reportedState === "observed" && responsesBodyCandidate ? "observed" : "unknown",
    bodyKind, responsesBodyCandidate,
    knownOtlpFields: {resourceLogs: own(inputOtlp, "resourceLogs") === true, resourceSpans: own(inputOtlp, "resourceSpans") === true, resourceMetrics: own(inputOtlp, "resourceMetrics") === true},
    responsesKnownFieldCount: count(own(value, "responsesKnownFieldCount")),
    reason: REASONS.has(reason) ? reason : null,
    byteCount: count(own(value, "byteCount")),
    requestKeys: names(own(value, "requestKeys"), key => REQUEST_KEYS.has(key)),
    requestUnknownKeyCount: count(own(value, "requestUnknownKeyCount")),
    toolNames: names(own(value, "toolNames"), name => NAME.test(name)),
    toolNameUnknownCount: count(own(value, "toolNameUnknownCount")),
    request: responsesBodyCandidate && request && typeof request === "object" && !Array.isArray(request) ? projectStructure(request) : null,
    owner,
    requestOwnershipState: own(value, "requestOwnershipState") === "observed" && owner.requestHash ? "observed" : "unknown",
    threadOwnershipState: own(value, "threadOwnershipState") === "observed" && owner.threadHash ? "observed" : "unknown",
    turnOwnershipState: own(value, "turnOwnershipState") === "observed" && owner.turnHash ? "observed" : "unknown",
    httpStatus: own(value, "requestOwnershipState") === "observed" && owner.requestHash && Number.isInteger(status) && status >= 100 && status <= 599 ? status : null,
  };
}
module.exports = {projectFinalHttpRecording};
