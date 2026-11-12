"use strict";

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const NOTICE = "插件正在等待补充信息，请在桌面表单处理。频道会继续等待同一任务的最终结果。";

// The original MCP form owns its schema, draft and reply. Channels receive
// only a generic wait state; no form names, field values or tool payloads.
function chatDesktopInputNotice(thread, proof, now = Date.now()) {
  if (thread?.id !== proof?.threadId || thread.archived || !Array.isArray(thread.messages)) return "";
  const messages = thread.messages.filter(message => message.id === proof.messageId
    && message.role === "assistant" && message.requestId === proof.requestId && message.status === "streaming");
  if (messages.length !== 1 || !Array.isArray(messages[0].mcpElicitations)) return "";
  return messages[0].mcpElicitations.some(row => row?.status === "pending" && UUID.test(row.id ?? "")
    && row.threadId === proof.threadId && row.localMessageId === proof.messageId && row.requestId === proof.requestId
    && Number.isSafeInteger(row.createdAt) && row.createdAt <= now && Number.isSafeInteger(row.expiresAt) && row.expiresAt > now)
    ? NOTICE : "";
}

module.exports = { chatDesktopInputNotice };
