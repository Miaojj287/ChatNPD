"use strict";

const { searchableBranchMessages } = require("./rea-chat-reply-variants.cjs");

const normalize = value => String(value ?? "").normalize("NFKC").toLocaleLowerCase().replace(/\s+/g, " ").trim();

function searchChatHistory(threads, request = {}) {
  if (typeof request.query !== "string" || request.query.length > 256 || request.query.includes("\0")) throw Error("搜索词最多 256 字符");
  if (typeof request.archived !== "boolean") throw Error("请选择历史或归档范围");
  const query = normalize(request.query), limit = Math.min(50, Math.max(1, Number.isInteger(request.limit) ? request.limit : 50));
  const rows = [];
  for (const thread of threads) {
    if (Boolean(thread.archived) !== request.archived) continue;
    let match = "title", snippet = "", messageId = null, inactiveBranch = false, branchRevision = thread.replyVariants?.revision ?? 0;
    if (query) {
      let found = false;
      const branches = searchableBranchMessages(thread);
      branchRevision = branches.revision;
      for (const { message, active } of branches.messages) {
        const sources = [{ kind: "message", text: message.text }, ...(message.selectedTextAttachments ?? []).map(quote => ({ kind: "message", text: quote.text })), ...(message.files ?? []).map(file => ({ kind: "filename", text: file.name })), ...(message.images ?? []).map(image => ({ kind: "filename", text: image.name }))];
        for (const source of sources) {
          const text = normalize(source.text), index = text.indexOf(query);
          if (index < 0) continue;
          match = source.kind;
          messageId = message.id; inactiveBranch = !active;
          snippet = (index > 45 ? "…" : "") + text.slice(Math.max(0, index - 45), Math.max(0, index - 45) + 180) + (text.length > Math.max(0, index - 45) + 180 ? "…" : "");
          found = true; break;
        }
        if (found) break;
      }
      if (!found && !normalize(thread.title).includes(query)) continue;
    }
    rows.push({ id: thread.id, title: thread.title, archived: Boolean(thread.archived), updatedAt: thread.updatedAt,
      messageCount: thread.messages.length, match, snippet, messageId, inactiveBranch, branchRevision });
  }
  rows.sort((a, b) => b.updatedAt - a.updatedAt || a.id.localeCompare(b.id));
  return { query: request.query, archived: request.archived, total: rows.length, items: rows.slice(0, limit), truncated: rows.length > limit };
}

module.exports = { searchChatHistory, normalize };
