"use strict";
const { createHash } = require("node:crypto");
const hash = value => createHash("sha256").update(JSON.stringify(value)).digest("hex");
const fail = (code, message) => Object.assign(Error(message), { code });
function keepRecentTurns(thread, requested = thread?.contextKeepRecentTurns ?? 0) {
  if (!Number.isSafeInteger(requested) || requested < 0 || requested > 20)
    throw fail("COMPACTION_KEEP_RECENT_INPUT", "保留最近完整回合须为0至20，0表示不额外保留旧回合");
  return requested;
}

// A product turn is one user instruction and its completed assistant reply;
// wire tool messages belong to that turn. An incomplete current tail is always
// retained and is never counted as one of the requested completed turns.
function selectOlderCompletePrefix(thread, { keep = keepRecentTurns(thread), currentAssistantId = null } = {}) {
  keepRecentTurns(thread, keep);
  const messages = thread.messages, end = currentAssistantId == null ? messages.length : messages.findIndex(value => value.id === currentAssistantId);
  if (!Array.isArray(messages) || end < 0) throw fail("COMPACTION_KEEP_RECENT_SOURCE", "当前聊天回合位置无法核对");
  const turns = []; let userIndex = null;
  for (let i = 0; i < end; i++) {
    const message = messages[i];
    if (message.role === "user") { if (userIndex == null) userIndex = i; continue; }
    if (message.role === "assistant") {
      if (message.status !== "complete") { userIndex = null; continue; }
      if (userIndex != null) { turns.push({ userIndex, assistantIndex: i, userId: messages[userIndex].id, assistantId: message.id }); userIndex = null; }
    }
  }
  if (!turns.length || turns.length <= keep) return null;
  const olderTurn = turns[turns.length - keep - 1], index = olderTurn.assistantIndex;
  // Any unknown/incomplete reply in the old prefix makes that cut unsafe.
  if (messages.slice(0, index + 1).some(value => value.role === "assistant" && value.status !== "complete")) return null;
  const kept = keep ? turns.slice(-keep) : [], prefixThread = { ...thread, messages: messages.slice(0, index + 1) };
  // A summary extending beyond this cut cannot stand in for the exact older
  // prefix. Preserve it in the original thread and select an older witness.
  const active = thread.contextCompactions?.find(value => value.id === thread.activeCompactionId);
  if (active && !prefixThread.messages.some(value => value.id === active.throughMessageId)) prefixThread.activeCompactionId = null;
  return { index, throughMessageId: messages[index].id, prefixThread,
    tailPolicy: { version: 1, kind: "keep-recent-complete-turns", requested: keep, keptTurns: kept.length,
      keptMessageCount: messages.length - index - 1, keptTurnIds: kept.map(value => ({ userId: value.userId, assistantId: value.assistantId })) } };
}
function closedTools(items, protocol) {
  const calls = new Set(), results = new Set();
  const call = id => { if (typeof id !== "string" || !id || calls.has(id)) throw fail("COMPACTION_KEEP_RECENT_TOOLS", "旧历史工具调用身份无法核对"); calls.add(id); };
  const result = id => { if (typeof id !== "string" || !id || results.has(id) || !calls.has(id)) throw fail("COMPACTION_KEEP_RECENT_TOOLS", "切分点没有保持工具调用与结果在同一侧"); results.add(id); };
  for (const item of items) {
    if (protocol === "responses") { if (item.type === "function_call" || item.type === "custom_tool_call") call(item.call_id); else if (item.type === "function_call_output" || item.type === "custom_tool_call_output") result(item.call_id); }
    else for (const block of Array.isArray(item.content) ? item.content : []) {
      if (block.type === "tool_use" || block.type === "server_tool_use") call(block.id);
      else if (block.type === "tool_result" || /_tool_result$/.test(block.type ?? "")) result(block.tool_use_id);
    }
  }
  if ([...calls].some(id => !results.has(id))) throw fail("COMPACTION_KEEP_RECENT_TOOLS", "压缩前缀包含尚未结束的工具调用，原回合保留");
}
function validateWireCut(body, prefix, protocol) {
  const items = protocol === "responses" ? body.input : body.messages;
  if (!Array.isArray(items) || !Array.isArray(prefix) || !prefix.length || prefix.length > items.length
    || hash(items.slice(0, prefix.length)) !== hash(prefix)) throw fail("COMPACTION_KEEP_RECENT_SOURCE", "实际请求与较早完整历史前缀不一致，未切分或压缩");
  const tail = items.slice(prefix.length); closedTools(prefix, protocol); closedTools(tail, protocol);
  return { prefixHash: hash(prefix), tailHash: hash(tail), tailItems: tail.length };
}
module.exports = { keepRecentTurns, selectOlderCompletePrefix, validateWireCut };
