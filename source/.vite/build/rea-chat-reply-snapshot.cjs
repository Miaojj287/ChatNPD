"use strict";
const validId = value => typeof value === "string" && value.length > 0 && value.length <= 512 && !value.includes("\0");
const seq = value => Number.isSafeInteger(value) && value >= 0 ? value : 0;

/** A snapshot observes the existing owner. It does not resume or create a
 * model request, restore approvals, or execute a plugin operation. */
function createChatReplySnapshot({ store, hydrate, running, events }) {
  return function read(sender, input) {
    if (!input || !validId(input.id) || !/^[0-9a-f-]{36}$/.test(input.id)
      || !input.cursor || !Number.isSafeInteger(input.cursor.branchRevision) || input.cursor.branchRevision < 0
      || !Number.isSafeInteger(input.cursor.eventSeq) || input.cursor.eventSeq < 0
      || [input.cursor.replyId, input.cursor.requestId].some(value => value !== null && !validId(value))) {
      throw Error("聊天回复恢复标识无效");
    }
    if (!events.isReader(sender, input.id)) throw Error("请先打开该聊天，再核对回复状态");
    const task = running.get(input.id);
    task?.flush?.();
    const thread = hydrate(store.read(input.id));
    const reply = [...thread.messages].reverse().find(message => message.role === "assistant");
    return { version: 1, threadId: thread.id, observedCursor: { ...input.cursor },
      branchRevision: seq(thread.replyVariants?.revision),
      activeReply: reply ? { messageId: reply.id, requestId: reply.requestId ?? null,
        eventSeq: seq(reply.replyEventSeq), status: reply.status } : null,
      runtime: task && task.requestId === reply?.requestId ? "running" : "ended", thread };
  };
}
module.exports = { createChatReplySnapshot };
