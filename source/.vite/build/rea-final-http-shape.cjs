"use strict";
// Pure on import. Input must come from a uniquely matched native outgoing
// Data Frame, not trace_request, turn/start, a rollout or a recreated request.
const { randomBytes, createHmac } = require("node:crypto");
const { projectRequest } = require("./rea-responses-metadata.cjs");
const { classifyParsedBody } = require("./rea-http-body-classifier.cjs");
const CLI_SHA256 = "a04752e4d46a4d89e53e6f61c59c5349a638c8ce172ffbf391fd482b4d902a4e";
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const NAME = /^[A-Za-z_][A-Za-z0-9_.-]{0,255}$/;
const REQUEST_KEYS = new Set(["model", "instructions", "input", "tools", "tool_choice", "previous_response_id", "conversation", "stream", "store", "reasoning", "include", "metadata", "text", "parallel_tool_calls", "truncation"]);
const ownershipHashers = new WeakSet();
function data(value, key) {
  if (value == null || typeof value !== "object") return undefined;
  const descriptor = Object.getOwnPropertyDescriptor(value, key);
  if (descriptor && !Object.hasOwn(descriptor, "value")) throw Error("Accessor unavailable");
  return descriptor?.value;
}
function createOwnershipHasher() {
  const key = randomBytes(32); let closed = false;
  function hash(domain, values) {
    if (closed) return null;
    return createHmac("sha256", key).update(JSON.stringify(["chatnpd-native-http-owner-v1", domain, ...values])).digest("hex");
  }
  const hasher = Object.freeze({
    project(owner = {}) {
      const pid = data(owner, "pid"), start = data(owner, "processStart"), request = data(owner, "requestToken");
      const thread = data(owner, "threadId"), turn = data(owner, "turnId");
      return { processHash: Number.isSafeInteger(pid) && pid > 0 && Number.isFinite(start) && start >= 0 ? hash("process", [pid, start, CLI_SHA256]) : null,
        requestHash: typeof request === "string" && UUID.test(request) && data(owner, "requestBindingVerified") === true ? hash("request", [request]) : null,
        threadHash: typeof thread === "string" && UUID.test(thread) && data(owner, "threadBindingVerified") === true ? hash("thread", [thread]) : null,
        turnHash: typeof turn === "string" && UUID.test(turn) && data(owner, "turnBindingVerified") === true ? hash("turn", [turn]) : null };
    },
    close() { closed = true; key.fill(0); }
  });
  ownershipHashers.add(hasher);
  return hasher;
}
function projectNativeOwnership(ownershipHasher, owner) {
  return ownershipHashers.has(ownershipHasher) ? ownershipHasher.project(owner) : {processHash: null, requestHash: null, threadHash: null, turnHash: null};
}
function toolNames(body) {
  const pending = [{ value: data(body, "tools"), depth: 0 }], names = new Set(); let remaining = 20000, rejected = 0;
  while (pending.length) {
    const next = pending.pop();
    if (!Array.isArray(next.value)) continue;
    for (let index = 0; index < next.value.length; index += 1) {
      if (--remaining < 0) return { toolNames: [...names].sort(), toolNameUnknownCount: rejected, toolNameProjectionComplete: false };
      const tool = data(next.value, String(index)), name = data(tool, "name");
      if (name !== undefined) { if (typeof name === "string" && NAME.test(name)) names.add(name); else rejected += 1; }
      if (data(tool, "type") === "namespace") {
        if (next.depth >= 8) return { toolNames: [...names].sort(), toolNameUnknownCount: rejected, toolNameProjectionComplete: false };
        pending.push({ value: data(tool, "tools"), depth: next.depth + 1 });
      }
    }
  }
  return { toolNames: [...names].sort(), toolNameUnknownCount: rejected, toolNameProjectionComplete: true };
}
function projectFinalHttpShape({ bytes, boundary, owner, ownershipHasher, maxBytes = 4 * 1024 * 1024 } = {}) {
  const out = { source: "native-http-shape", phase: "outgoing-body-data-frame", state: "unknown", reason: null,
    bodyKind: "unavailable", responsesBodyCandidate: false,
    knownOtlpFields: {resourceLogs: false, resourceSpans: false, resourceMetrics: false}, responsesKnownFieldCount: 0,
    byteCount: Buffer.isBuffer(bytes) ? bytes.length : 0, requestKeys: [], requestUnknownKeyCount: 0, toolNames: [], toolNameUnknownCount: 0,
    request: null, owner: { processHash: null, requestHash: null, threadHash: null, turnHash: null },
    requestOwnershipState: "unknown", threadOwnershipState: "unknown", turnOwnershipState: "unknown", httpStatus: null };
  let copy;
  try {
    if (data(boundary, "cliSha256") !== CLI_SHA256 || data(boundary, "nativeHyperRequestObserved") !== true ||
        data(boundary, "uniqueReusableBodyMatch") !== true || data(boundary, "nativeDataFrameObserved") !== true) { out.reason = "native-boundary-unverified"; return out; }
    if (!Buffer.isBuffer(bytes)) { out.reason = "body-unavailable"; return out; }
    if (!Number.isSafeInteger(maxBytes) || maxBytes <= 0 || bytes.length > Math.min(maxBytes, 8 * 1024 * 1024)) { out.reason = "budget"; return out; }
    if (bytes.length >= 2 && bytes[0] === 0x1f && bytes[1] === 0x8b) { out.bodyKind = "encoded-body"; out.reason = "content-encoded"; return out; }
    copy = Buffer.from(bytes);
    const body = JSON.parse(copy.toString("utf8"));
    if (body == null || typeof body !== "object" || Array.isArray(body)) { out.reason = "shape"; return out; }
    const classification = classifyParsedBody(body);
    Object.assign(out, classification);
    const bodyKeys = Object.keys(body);
    out.requestKeys = bodyKeys.filter(key => REQUEST_KEYS.has(key)).sort();
    out.requestUnknownKeyCount = bodyKeys.length - out.requestKeys.length;
    if (!classification.responsesBodyCandidate) { out.reason = "not-responses-body"; return out; }
    const projection = projectRequest(body);
    if (!projection.projectionComplete) { out.reason = projection.projectionIssue ?? "shape"; return out; }
    const names = toolNames(body);
    if (!names.toolNameProjectionComplete) { out.reason = "budget"; return out; }
    out.toolNames = names.toolNames; out.toolNameUnknownCount = names.toolNameUnknownCount;
    out.request = projection;
    if (ownershipHashers.has(ownershipHasher)) out.owner = ownershipHasher.project(owner);
    out.requestOwnershipState = out.owner.requestHash ? "observed" : "unknown";
    out.threadOwnershipState = out.owner.threadHash ? "observed" : "unknown";
    out.turnOwnershipState = out.owner.turnHash ? "observed" : "unknown";
    const status = data(boundary, "httpStatus");
    if (data(boundary, "statusBindingVerified") === true && out.owner.requestHash && Number.isInteger(status) && status >= 100 && status <= 599) out.httpStatus = status;
    out.state = "observed";
  } catch { out.reason = "inspection-error"; out.state = "unknown"; }
  finally { copy?.fill(0); }
  return out;
}
const nativeHttpBoundaries = Object.freeze({ cliSha256: CLI_SHA256, imageBase: "0x100000000", requestPrepare: "0x1073cb5dc", hyperServiceCall: "0x10aa08a1c", reusableBodyPollFrame: "0x10aa064a0", bodyNormalReturn: "0x10aa065e4",
  hyperRequestBytes: 256, reusableBodyBytes: 32, frameResultTag: -1, frameDataPointerOffset: 16, frameDataLengthOffset: 24 });
module.exports = { projectFinalHttpShape, createOwnershipHasher, projectNativeOwnership, nativeHttpBoundaries };
