"use strict";

// Bounded, private development recording. Only the observer's metadata schema
// can cross this boundary; arbitrary strings and property names are discarded.
const {metadataRecordingSchema} = require("./rea-responses-metadata.cjs");
const {nativeTelemetryRecordingSchema} = require("./rea-native-api-telemetry.cjs");
const {projectFinalHttpRecording} = require("./rea-final-http-recording.cjs");
const {projectFinalHttpResponseRecording} = require("./rea-final-http-response.cjs");

const fs = require("node:fs/promises");
const path = require("node:path");
const keys = new Set([
  "failureStage", "failureCode", "inputFraming", "stdoutChunkKind", "connectionObserved", "optionsObserved", "childObserved", "childOwned",
  "stdinWritable", "stdoutReadable", "childExitObserved", "childCloseObserved", "cleanupConfirmed", "initializeReplyObserved", "configReadReplyObserved",
  "requestWriteCount", "stdoutChunkCount", "stdoutByteCount", "stdoutLfCount", "stdoutJsonlCount", "rpcResponseCount",
  "at", "source", "phase", "state", "outcome", "incomingHttpVersion", "upstreamRequestHttpVersion",
  "request", "response", "sse", "byteCounts", "timing", "reason", "httpStatus", "contentKind", "httpVersion", "upstreamHttpVersion",
  "inputForm", "fieldPresence", "inputCount", "itemTypes", "roles", "contentTypes", "itemIdCount",
  "functionCallCount", "functionOutputCount", "unmatchedOutputCount", "callsWithoutOutputCount",
  "encryptedReasoningItemCount", "toolCount", "reasoning", "effortPresent", "summaryPresent", "effort", "summary",
  "stream", "previousResponseIdNonempty", "eventCounts", "eventCount", "errorObjectPresent", "errorCodePresent",
  "deltaPresent", "requestBodyCompleteMs", "socketAssignedMs", "upstreamConnectedMs", "httpHeadersMs",
  "firstResponseByteMs", "firstSseEventMs", "lastSseEventMs", "firstTextDeltaMs", "finishMs",
  "model", "instructions", "input", "tools", "tool_choice", "previous_response_id", "conversation", "store",
  "include", "metadata", "text", "parallel_tool_calls", "truncation", "message", "function_call",
  "function_call_output", "custom_tool_call", "custom_tool_call_output", "web_search_call", "image_generation_call",
  "computer_call", "computer_call_output", "local_shell_call", "local_shell_call_output", "item_reference",
  "system", "developer", "user", "assistant", "tool", "input_text", "output_text", "input_image", "input_file",
  "summary_text", "reasoning_text", "refusal", "other", "response.created", "response.in_progress", "response.queued",
  "response.completed", "response.failed", "response.incomplete", "response.output_item.added", "response.output_item.done",
  "response.content_part.added", "response.content_part.done", "response.output_text.delta", "response.output_text.done",
  "response.reasoning_summary_text.delta", "response.reasoning_summary_text.done", "response.function_call_arguments.delta",
  "response.function_call_arguments.done", "error", "done", "encoded"
]);
const enums = new Set([
  "private-jsonl-lf", "buffer", "typed-array", "mixed", "context-normalize", "factory-create", "factory-validate", "transport-context",
  "transport-connect", "connection-shape", "child-argv", "child-home", "runtime-overrides", "stdout-attach", "stdout-jsonl", "initialize-wait",
  "initialized-send", "config-read-wait", "config-shape", "cleanup", "receipt", "settings-read", "prepare",
  "CONFIG_CONTEXT_INVALID", "CONFIG_READER_UNAVAILABLE", "CONFIG_READER_ABORTED", "CONFIG_TRANSPORT_NOT_FRESH", "CONFIG_CONTEXT_MISMATCH",
  "CONFIG_CONNECTION_INVALID", "CONFIG_APP_ARG_LEAK", "CONFIG_PROFILE_CONTEXT_MISMATCH", "CONFIG_OVERRIDE_CONTEXT_MISMATCH", "CONFIG_READER_CLOSED",
  "CONFIG_READER_FAILED", "CONFIG_METADATA_BUDGET", "CONFIG_METADATA_PARSE", "CONFIG_RPC_REJECTED", "CONFIG_RPC_TIMEOUT",
  "CONFIG_HIERARCHY_UNAVAILABLE", "CONFIG_CLEANUP_UNCONFIRMED", "ENOENT", "EACCES", "EPERM", "EPIPE", "ECONNRESET",
  "ERR_INVALID_ARG_TYPE", "ERR_STREAM_WRITE_AFTER_END", "ABORT_ERR", "OTHER",
  "responses-development", "responses-observer-development", "controller-status", "off", "direct", "preparing", "ready", "bound", "closing", "closed",
  "disabled", "nonlocal", "cwd-required", "context-invalid", "reader-unavailable", "config-unavailable", "config-context-mismatch", "profile-context-mismatch",
  "provider-mismatch", "wire-api-mismatch", "base-unavailable", "base-mismatch", "start-unavailable", "busy-context", "child-mismatch", "child-already-bound",
  "responses-byte-observer", "request-open", "upstream-connected", "request-metadata-unknown", "request-body-complete",
  "http-headers", "first-response-byte", "sse-event-type", "response-body-complete", "exchange-finished",
  "active", "finished", "pending", "observed", "unknown", "empty", "complete", "upstream-error", "stream-error",
  "downstream-aborted", "downstream-error", "observer-closed", "budget", "shape", "parse", "event-budget",
  "frame-budget", "incomplete-event", "inspection-error", "content-encoded", "incomplete-body", "headers-unavailable",
  "not-observed", "not-sse", "upstream-aborted", "1.0", "1.1", "2.0", "2", "sse", "json", "other", "string", "array",
  "none", "minimal", "low", "medium", "high", "xhigh", "max", "ultra", "persistent", "auto", "concise", "detailed"
]);

for (const key of metadataRecordingSchema.keys) keys.add(key);
for (const value of metadataRecordingSchema.enums) enums.add(value);
for (const key of nativeTelemetryRecordingSchema.keys) keys.add(key);
for (const value of nativeTelemetryRecordingSchema.enums) enums.add(value);

function projectRecording(value, depth = 0) {
  if (depth > 6) return null;
  if (depth === 0 && value && typeof value === "object" &&
      Object.getOwnPropertyDescriptor(value, "source")?.value === "native-http-response") {
    return projectFinalHttpResponseRecording(value);
  }
  if (depth === 0 && value && typeof value === "object" &&
      Object.getOwnPropertyDescriptor(value, "source")?.value === "native-http-shape") {
    return projectFinalHttpRecording(value, request => projectRecording(request, 1));
  }
  if (value == null || typeof value === "boolean") return value;
  if (typeof value === "number") return Number.isFinite(value) && value >= 0 ? value : null;
  if (typeof value === "string") return enums.has(value) || /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}\.\d{3}Z$/.test(value) ? value : null;
  if (typeof value !== "object" || Array.isArray(value)) return null;
  const output = Object.create(null);
  for (const [key, entry] of Object.entries(value)) if (keys.has(key)) output[key] = projectRecording(entry, depth + 1);
  return output;
}

function createBoundedMetadataSink({ directory, maxBytes = 2 * 1024 * 1024, maxPending = 64 } = {}) {
  if (typeof directory !== "string" || !path.isAbsolute(directory)) throw new TypeError("Expected absolute recording directory");
  const filePath = path.join(directory, `responses-observer-${process.pid}-${Date.now()}.jsonl`);
  let totalBytes = 0, pending = 0, written = 0, skipped = 0, failed = false, closed = false, file = null;
  let serial = Promise.resolve();
  const ready = async () => {
    if (file != null) return file;
    await fs.mkdir(directory, { recursive: true, mode: 0o700 });
    file = await fs.open(filePath, "wx", 0o600);
    return file;
  };
  function record(metadata) {
    if (closed || failed || pending >= maxPending) { skipped += 1; return; }
    let line;
    try { line = Buffer.from(JSON.stringify(projectRecording(metadata)) + "\n"); }
    catch { skipped += 1; return; }
    if (totalBytes + line.length > maxBytes) { skipped += 1; return; }
    totalBytes += line.length; pending += 1;
    serial = serial.then(async () => {
      if (failed) { skipped += 1; return; }
      try {
        const handle = await ready();
        let offset = 0;
        while (offset < line.length) {
          const { bytesWritten } = await handle.write(line, offset, line.length - offset);
          if (bytesWritten === 0) throw new Error("Metadata recording made no progress");
          offset += bytesWritten;
        }
        written += 1;
      }
      catch { failed = true; skipped += 1; }
      finally { line.fill(0); }
    }).finally(() => { pending -= 1; });
  }
  async function close() {
    closed = true;
    await serial;
    if (file != null) { try { await file.close(); } catch {} file = null; }
  }
  return { record, close, filePath,
    snapshot: () => ({ closed, failed, written, skipped, reservedBytes: totalBytes, pending }) };
}

module.exports = { projectRecording, createBoundedMetadataSink };
