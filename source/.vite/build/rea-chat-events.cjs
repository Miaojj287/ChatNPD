"use strict";

// A trusted window subscribes by reading a local Chat. Tool approval tokens
// and plugin RPC responses remain with the window that owns the operation.
const publicTypes = new Set(["queue", "branch-selected", "context-compaction", "subagents", "research-views", "output-document-updated", "start", "delta", "progress", "metadata", "images", "files", "user-input", "elicitation", "proposed-plan", "plan-updated", "done", "message-updated", "settings-updated", "mcp-apps", "mcp-app-context", "mcp-app-actions"]);
const independentPublicTypes = new Set(["native-runtime", "elicitation-state", "mcp-app-elicitation", "subagent-state"]);
function createChatEvents({ hydrate, running }) {
  const readers = new Map();
  function watch(sender, threadId = null) {
    if (sender.isDestroyed()) return;
    let reader = readers.get(sender);
    if (!reader) {
      reader = { threadId };
      readers.set(sender, reader);
      sender.once("destroyed", () => readers.delete(sender));
    } else if (threadId != null) reader.threadId = threadId;
  }
  function send(sender, value) {
    if (sender.isDestroyed()) { readers.delete(sender); return; }
    try { sender.send("rea:chat:event", value); } catch { readers.delete(sender); }
  }
  function emit(sender, value) {
    const task = value.requestId ? running.get(value.threadId) : null;
    const sequenced = task != null && task.requestId === value.requestId && publicTypes.has(value.type)
      ? { ...value, eventSeq: ++task.eventSeq } : value;
    let wire = sequenced.thread ? { ...sequenced, thread: hydrate(sequenced.thread) } : sequenced;
    if (wire.thread && wire.eventSeq != null) wire = { ...wire, thread: { ...wire.thread,
      messages: wire.thread.messages.map(message => message.requestId === wire.requestId
        ? { ...message, replyEventSeq: wire.eventSeq } : message) } };
    send(sender, wire);
    if (value.type !== "history" && !publicTypes.has(value.type) && !independentPublicTypes.has(value.type)) return;
    for (const [target, reader] of readers) {
      if (target === sender || value.type !== "history" && reader.threadId !== value.threadId) continue;
      send(target, wire);
    }
  }
  return { watch, emit, isReader: (sender, threadId) => readers.get(sender)?.threadId === threadId };
}
module.exports = { createChatEvents };
