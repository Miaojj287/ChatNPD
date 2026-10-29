"use strict";
// Actual native ownership gates; no recreated request or nearby GUI error may
// supply a status. Payloads, URLs, header values and unknown codes stay private.
const {projectNativeOwnership, nativeHttpBoundaries} = require("./rea-final-http-shape.cjs");
const {projectError} = require("./rea-responses-metadata.cjs");
const HASH = /^[a-f0-9]{64}$/;
const BODY_KINDS = new Set(["responses", "responses-fields-missing", "otlp-logs", "otlp-spans", "otlp-metrics", "otlp-mixed", "json-rpc", "other-json", "non-object-json", "encoded-body", "unavailable"]);
const REASONS = new Set(["native-boundary-unverified", "status-unavailable", "error-body-unavailable", "inspection-error", "budget", "content-encoded", "not-json-error"]);
const OUTCOMES = new Set(["http-response", "transport-error", "unknown"]);
function own(value, key) {
  if (!value || typeof value !== "object") return undefined;
  const descriptor = Object.getOwnPropertyDescriptor(value, key);
  return descriptor && Object.hasOwn(descriptor, "value") ? descriptor.value : undefined;
}
function ownerProjection(value) {
  const out = {};
  for (const key of ["processHash", "requestHash", "threadHash", "turnHash"]) {
    const hash = own(value, key); out[key] = typeof hash === "string" && HASH.test(hash) ? hash : null;
  }
  return out;
}
function projectFinalHttpResponse({boundary, owner, ownershipHasher, requestBodyKind, errorBodyBytes} = {}) {
  const result = {source: "native-http-response", phase: "incoming-response-status", state: "unknown", reason: "native-boundary-unverified",
    outcome: "unknown", httpStatus: null, nativeBindingVerified: false, requestBodyKind: BODY_KINDS.has(requestBodyKind) ? requestBodyKind : "unavailable",
    owner: ownerProjection(projectNativeOwnership(ownershipHasher, owner)), responseOwnershipState: "unknown", threadOwnershipState: "unknown", turnOwnershipState: "unknown",
    errorBodyObserved: false, errorBodyByteCount: 0, errorBodyComplete: false, error: null};
  const common = own(boundary, "cliSha256") === nativeHttpBoundaries.cliSha256 &&
    ["nativeHyperRequestObserved", "nativeReturnedFutureObserved", "nativeFutureRequestMatched", "nativeFutureResultObserved"].every(key => own(boundary, key) === true);
  const outcome = own(boundary, "outcome"), status = own(boundary, "httpStatus");
  const http = outcome === "http-response" && own(boundary, "nativeTypedResponseMatched") === true && own(boundary, "statusBindingVerified") === true && Number.isInteger(status) && status >= 100 && status <= 599;
  const transport = outcome === "transport-error";
  if (!common || (!http && !transport) || !result.owner.requestHash) return result;
  result.state = "observed"; result.reason = null; result.nativeBindingVerified = true;
  result.outcome = outcome; result.httpStatus = http ? status : null;
  result.responseOwnershipState = "observed";
  result.threadOwnershipState = result.owner.threadHash ? "observed" : "unknown";
  result.turnOwnershipState = result.owner.turnHash ? "observed" : "unknown";
  if (own(boundary, "nativeErrorBodyMatched") !== true || own(boundary, "errorBodyComplete") !== true || !Buffer.isBuffer(errorBodyBytes)) return result;
  result.errorBodyByteCount = errorBodyBytes.length;
  if (errorBodyBytes.length > 64 * 1024) { result.reason = "budget"; return result; }
  if (errorBodyBytes[0] === 0x1f && errorBodyBytes[1] === 0x8b) { result.reason = "content-encoded"; return result; }
  let copy;
  try {
    copy = Buffer.from(errorBodyBytes);
    const body = JSON.parse(copy.toString("utf8"));
    const error = own(body, "error");
    result.errorBodyObserved = true; result.errorBodyComplete = true;
    result.error = projectError(error && typeof error === "object" ? error : body);
  } catch { result.reason = "not-json-error"; }
  finally { copy?.fill(0); }
  return result;
}
function projectFinalHttpResponseRecording(value) {
  const owner = ownerProjection(own(value, "owner")), status = own(value, "httpStatus"), outcome = own(value, "outcome");
  const bound = own(value, "nativeBindingVerified") === true && own(value, "responseOwnershipState") === "observed" && !!owner.requestHash;
  const http = outcome === "http-response" && Number.isInteger(status) && status >= 100 && status <= 599;
  const error = own(value, "error");
  const safeError = error && typeof error === "object" ? projectError({type: own(error, "errorType"), code: own(error, "errorCode")}) : null;
  if (safeError) {
    for (const key of ["errorObjectPresent", "errorTypePresent", "errorCodePresent"]) safeError[key] = own(error, key) === true;
    const jsonTypes = new Set(["missing", "unknown", "null", "boolean", "number", "string", "array", "object"]);
    for (const key of ["errorObjectType", "errorTypeType", "errorCodeType"]) if (jsonTypes.has(own(error, key))) safeError[key] = own(error, key);
  }
  return {source: "native-http-response", phase: "incoming-response-status", state: bound && (http || outcome === "transport-error") ? "observed" : "unknown",
    reason: REASONS.has(own(value, "reason")) ? own(value, "reason") : null, outcome: OUTCOMES.has(outcome) ? outcome : "unknown",
    nativeBindingVerified: bound, httpStatus: bound && http ? status : null,
    requestBodyKind: BODY_KINDS.has(own(value, "requestBodyKind")) ? own(value, "requestBodyKind") : "unavailable", owner,
    responseOwnershipState: bound ? "observed" : "unknown", threadOwnershipState: owner.threadHash ? "observed" : "unknown", turnOwnershipState: owner.turnHash ? "observed" : "unknown",
    errorBodyObserved: own(value, "errorBodyObserved") === true, errorBodyComplete: own(value, "errorBodyComplete") === true,
    errorBodyByteCount: Number.isSafeInteger(own(value, "errorBodyByteCount")) && own(value, "errorBodyByteCount") >= 0 ? own(value, "errorBodyByteCount") : 0,
    error: safeError};
}
module.exports = {projectFinalHttpResponse, projectFinalHttpResponseRecording};
