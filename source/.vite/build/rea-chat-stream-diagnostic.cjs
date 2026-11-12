"use strict";

// Diagnostics describe the observed request and stream state. They never carry
// request text, tool input, provider URLs, credentials, or private reasoning.
const { createHash } = require("node:crypto");
const record = value => value !== null && typeof value === "object" && !Array.isArray(value);
const WIRES = new Set(["responses", "openai-chat-completions", "anthropic-messages"]);
const BUDGET_FIELDS = ["max_tokens", "max_completion_tokens", "max_output_tokens"];
const SEMANTIC_TYPES = new Set(["text", "reasoning-summary", "private-reasoning", "reasoning-signature", "usage", "citation", "tool-identity", "tool-arguments", "dynamic-content", "background-task", "other"]);
const FINISH_REASONS = new Set(["stop", "tool_calls", "length", "content_filter", "function_call", "completed", "incomplete", "end_turn", "stop_sequence", "tool_use", "pause_turn", "refusal", "max_tokens"]);
const TERMINALS = new Set(["chat-finish", "response.completed", "response.incomplete", "message_stop"]);
const TIMING_FIELDS = ["phase", "waitPhase", "elapsedMs", "headersAfterMs", "firstSemanticAfterMs", "lastSemanticAgoMs", "lastTransportAgoMs", "lastFrameAgoMs", "semanticCount", "frameCount", "transportChunks", "transportBytes", "totalTimeoutMs", "idleTimeoutMs", "firstSemanticTimeoutMs", "progressTimeoutMs"];
const label = value => typeof value === "string" && !/[\u0000-\u001f\u007f]/.test(value) ? value.slice(0, 512) : null;
const hash = value => createHash("sha256").update(value).digest("hex");

function argumentDiagnostic(call, validated = false) {
  const text = call?.argumentsText;
  const info = { index: Number.isSafeInteger(call?.index) && call.index >= 0 ? call.index : null,
    callId: label(call?.id), toolName: label(call?.name), kind: call?.kind === "custom" ? "custom" : "function",
    argumentsRetained: false, argumentsValidated: validated === true };
  if (typeof text !== "string") return { ...info, argumentBytes: null, argumentCodeUnits: null, argumentSha256: null, jsonShape: "unavailable", jsonParseConfirmed: false };
  let jsonShape = "not-applicable", jsonParseConfirmed = false;
  if (call?.kind !== "custom") {
    if (!text.trim()) jsonShape = "empty";
    else try {
      const value = JSON.parse(text); jsonParseConfirmed = true;
      jsonShape = value === null ? "null" : Array.isArray(value) ? "array" : record(value) ? "object" : "scalar";
    } catch { jsonShape = "malformed-or-incomplete"; }
  }
  return { ...info, argumentBytes: Buffer.byteLength(text, "utf8"), argumentCodeUnits: text.length,
    argumentSha256: hash(text), jsonShape, jsonParseConfirmed };
}

function createStreamDiagnostic({ wireApi, body, resume = false, requestBytes = 0 }) {
  const outputTokenBudget = Object.fromEntries(BUDGET_FIELDS.map(field => [field, resume ? { state: "not-applicable" }
    : !record(body) || !Object.hasOwn(body, field) ? { state: "absent" }
    : Number.isSafeInteger(body[field]) && body[field] > 0 ? { state: "present", value: body[field] } : { state: "invalid" }]));
  const request = { wireApi: WIRES.has(wireApi) ? wireApi : "unknown", method: resume ? "GET" : "POST",
    requestBytes: resume ? 0 : Number.isSafeInteger(requestBytes) && requestBytes >= 0 ? requestBytes : null,
    outputTokenBudget, attempted: false };
  const semanticTypeCounts = Object.fromEntries([...SEMANTIC_TYPES].map(type => [type, 0]));
  let finishReasonObserved = false, finishReason = null, protocolTerminalObserved = false, terminalType = null;
  let doneObserved = false, doneMarkerSource = null, naturalEOFObserved = false, bodyEOFObserved = false;
  return {
    requestAttempted() { request.attempted = true; },
    semantic(type = "other") { semanticTypeCounts[SEMANTIC_TYPES.has(type) ? type : "other"]++; },
    finish(value, type) {
      finishReasonObserved = true; finishReason = FINISH_REASONS.has(value) ? value : "other";
      if (TERMINALS.has(type)) { protocolTerminalObserved = true; terminalType = type; }
    },
    terminal(type) { if (TERMINALS.has(type)) { protocolTerminalObserved = true; terminalType = type; } },
    done(source = "stream") { doneObserved = true; doneMarkerSource = source === "json-adapter" ? source : "stream"; },
    eof() { naturalEOFObserved = true; },
    bodyEOF() { bodyEOFObserved = true; },
    snapshot({ timing, calls = new Map(), readyCalls = new Set(), textBytes = 0, summaryBytes = 0, completionConfirmed = false, transportStage } = {}) {
      const safeTiming = Object.fromEntries(TIMING_FIELDS.filter(field => Object.hasOwn(timing ?? {}, field)).map(field => [field, timing[field]]));
      return { ...safeTiming, version: 1, request: { ...request, outputTokenBudget: structuredClone(outputTokenBudget) },
        textBytes, summaryBytes, pendingToolCalls: calls.size, completionConfirmed: completionConfirmed === true,
        finishReasonObserved, finishReason, protocolTerminalObserved, terminalType, doneObserved, doneMarkerSource, naturalEOFObserved, bodyEOFObserved,
        semanticTypeCounts: { ...semanticTypeCounts }, tools: [...calls.values()].sort((a,b) => a.index - b.index).map(call => argumentDiagnostic(call, readyCalls.has(call.id))),
        ...(["request", "body"].includes(transportStage) ? { transportStage } : {}) };
    },
  };
}

module.exports = { createStreamDiagnostic, argumentDiagnostic };
