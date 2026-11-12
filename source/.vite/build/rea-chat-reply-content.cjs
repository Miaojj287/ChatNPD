"use strict";

// Public content identity is separate from the opaque provider continuation.
// Raw/encrypted reasoning and tool arguments never enter this saved record.
const { createHash } = require("node:crypto");
const MAX_ITEMS = 512, MAX_TEXT = 65536, MAX_BYTES = 2 * 1024 * 1024;
const record = value => value !== null && typeof value === "object" && !Array.isArray(value);
const label = value => typeof value === "string" && !value.includes("\0") ? value.slice(0, 512) : null;
const digest = value => createHash("sha256").update(value).digest("hex");
function sourceMetadata(value) {
  const source = record(value?.metadata) ? value.metadata : value;
  const out = {};
  for (const key of ["skill_name", "skill_id", "skill_plugin_id", "skill_plugin_name"]) if (typeof source?.[key] === "string" && source[key].length <= 512 && !source[key].includes("\0")) out[key] = source[key];
  return Object.keys(out).length ? out : null;
}
function publicText(value) {
  if (typeof value !== "string") return null;
  return { text: value.slice(0, MAX_TEXT), textCodeUnits: value.length, textSha256: digest(value), excerpt: value.length > MAX_TEXT };
}

function modelReplyContent({ wireApi, items, segments, summarySegments, calls, responseId, complete, status }) {
  const result = [];
  const textParts = (index, content = []) => {
    const indexes = new Set(content.map((_, i) => i));
    for (const key of segments.keys()) if (Number(key.split(":")[0]) === index) indexes.add(Number(key.split(":")[1]));
    return [...indexes].sort((a,b) => a-b).map(contentIndex => {
      const raw = content[contentIndex];
      const text = segments.get(`${index}:${contentIndex}`) ?? (raw?.type === "refusal" ? raw.refusal : raw?.text);
      return { contentIndex, providerType: label(raw?.type), kind: typeof text === "string" ? raw?.type === "refusal" ? "refusal" : "text" : "unavailable",
        ...(typeof text === "string" ? publicText(text) : { contentAvailable: false }) };
    });
  };
  for (const [outputIndex, value] of [...items].sort(([a],[b]) => a-b)) {
    const providerType = label(value?.type) ?? "unknown";
    const item = { outputIndex, providerType, providerItemId: label(value?.id), providerStatus: label(value?.status), phase: label(value?.phase),
      status: value?.status === "completed" ? "complete" : value?.status === "failed" ? "error" : status ?? (complete ? "complete" : "streaming") };
    const metadata = sourceMetadata(value); if (metadata) item.sourceMetadata = metadata;
    if (wireApi === "responses" && providerType === "message") {
      item.kind = "assistant-message"; item.parts = textParts(outputIndex, Array.isArray(value.content) ? value.content : []);
    } else if (wireApi === "anthropic-messages" && providerType === "text") {
      item.kind = "assistant-message"; item.parts = [{ contentIndex: 0, providerType: "text", kind: "text", ...publicText(segments.get(`${outputIndex}:0`) ?? value.text ?? "") }];
    } else if (wireApi === "responses" && providerType === "reasoning") {
      item.kind = "reasoning-summary";
      const summaries = Array.isArray(value.summary) ? value.summary : [];
      const indexes = new Set(summaries.map((_, i) => i));
      for (const key of summarySegments.keys()) if (Number(key.split(":")[0]) === outputIndex) indexes.add(Number(key.split(":")[1]));
      item.parts = [...indexes].sort((a,b)=>a-b).flatMap(contentIndex => {
        const text = summarySegments.get(`${outputIndex}:${contentIndex}`) ?? (summaries[contentIndex]?.type === "summary_text" ? summaries[contentIndex].text : null);
        return typeof text === "string" ? [{ contentIndex, kind: "summary", ...publicText(text) }] : [];
      });
    } else if (["thinking", "redacted_thinking"].includes(providerType)) {
      item.kind = "private-reasoning"; item.contentAvailable = false;
    } else if (["function_call", "custom_tool_call", "tool_use"].includes(providerType)) {
      item.kind = "tool-call"; item.callId = label(value.call_id ?? value.id); item.toolName = label(value.name); item.argumentsRetained = false;
    } else if (providerType === "image_generation_call") {
      item.kind = "generated-image"; item.contentAvailable = typeof value.result === "string" && value.status === "completed";
      item.imageBytesRetained = false;
      if (typeof value.result === "string") item.encodedLength = value.result.length;
    } else {
      item.kind = providerType.endsWith("_call") || providerType === "server_tool_use" || providerType.endsWith("tool_result") ? "provider-tool" : "unavailable";
      item.contentAvailable = false;
    }
    result.push(item);
  }
  if (wireApi === "openai-chat-completions") {
    if (segments.has("0:0")) result.push({ outputIndex: 0, kind: "assistant-message", providerType: "message", providerItemId: null,
      status: status ?? (complete ? "complete" : "streaming"), parts: textParts(0) });
    for (const [outputIndex, call] of calls) result.push({ outputIndex, kind: "tool-call", providerType: "function_call", providerItemId: null,
      callId: label(call.id), toolName: label(call.name), argumentsRetained: false, status: status ?? (complete ? "complete" : "streaming") });
  }
  return { wireApi, responseId: label(responseId), complete: complete === true, items: result };
}

function mergeReplyContent(previous, snapshot, roundIndex, localMessageId, presentation = "received") {
  if (!record(snapshot) || !Number.isSafeInteger(roundIndex) || roundIndex < 0 || roundIndex >= 12 || !label(localMessageId)) throw Error("回复内容身份无效");
  const rounds = JSON.parse(JSON.stringify((previous?.rounds ?? []).filter(round => round.roundIndex !== roundIndex)));
  rounds.push(JSON.parse(JSON.stringify({ ...snapshot, roundIndex, presentation }))); rounds.sort((a,b)=>a.roundIndex-b.roundIndex);
  const value = { version: 1, localMessageId, revision: (previous?.revision ?? 0) + 1, rounds,
    representationComplete: true };
  let count=0;
  for (const round of rounds) {
    const originalCount=round.items.length;
    round.items=round.items.slice(0,Math.max(0,MAX_ITEMS-count));count+=round.items.length;
    if(round.items.length!==originalCount){round.omittedItems=originalCount-round.items.length;value.representationComplete=false;}
    if(round.items.some(item=>item.parts?.some(part=>part.excerpt)))value.representationComplete=false;
  }
  value.sourceMessageIds=[...new Set(rounds.flatMap(round => round.items.filter(item=>item.kind === "assistant-message" && item.providerItemId).map(item=>item.providerItemId)))];
  value.sourceMapping=rounds.flatMap(round=>round.items.filter(item=>item.kind === "assistant-message").map(item=>({ localMessageId, roundIndex: round.roundIndex,
    outputIndex: item.outputIndex, providerMessageId: item.providerItemId ?? null, responseId: round.responseId })));
  if (Buffer.byteLength(JSON.stringify(value)) > MAX_BYTES) {
    // Preserve every retained identity and status when text repeats the body.
    // The main reply retains its complete received text independently.
    for(const round of rounds)for(const item of round.items)for(const part of item.parts??[])if(typeof part.text === "string"){
      delete part.text;part.excerpt=true;part.textRetained=false;
    }
    value.representationComplete=false;
  }
  if (Buffer.byteLength(JSON.stringify(value)) > MAX_BYTES) throw Error("回复内容身份超过保存限制");
  return value;
}

function interruptReplyContent(value) {
  if (value?.version !== 1) return value;
  const next = JSON.parse(JSON.stringify(value)); next.revision = (next.revision ?? 0) + 1;
  for (const round of next.rounds ?? []) if (!round.complete) for (const item of round.items ?? []) if (item.status === "streaming") item.status = "interrupted";
  return next;
}

module.exports = { modelReplyContent, mergeReplyContent, interruptReplyContent };
