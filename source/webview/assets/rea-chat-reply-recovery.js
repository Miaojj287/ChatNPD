import { chatBranchRevision, lastChatReply, runningChatRequest, reconcileChatReplySnapshot } from "./rea-chat-reply-state.js";
import { runningContextCompaction } from "./rea-chat-context-compaction.js";
const seq = value => Number.isSafeInteger(value) && value >= 0 ? value : 0;
const same = (a, b) => a?.id === b?.id && a?.role === b?.role && a?.requestId === b?.requestId && a?.createdAt === b?.createdAt;
const streamTypes = new Set(["start", "delta", "progress", "metadata", "mcp-apps", "images", "files", "user-input", "elicitation", "proposed-plan", "subagents", "done"]);
export function chatReplyCursor(thread) {
  const reply = lastChatReply(thread);
  return { branchRevision: chatBranchRevision(thread), replyId: reply?.id ?? null,
    requestId: reply?.requestId ?? null, eventSeq: seq(reply?.replyEventSeq) };
}
const sameTarget = (a, b) => a != null && b != null && a.branchRevision === b.branchRevision && a.replyId === b.replyId && a.requestId === b.requestId;
export function chatReplyEventGap(thread, event) {
  if (event?.threadId !== thread?.id || !streamTypes.has(event.type) || !seq(event.eventSeq)) return false;
  const current = lastChatReply(thread);
  if (event.type === "start") return event.requestId !== current?.requestId || seq(event.eventSeq) > seq(current?.replyEventSeq) + 1;
  return event.requestId !== current?.requestId || seq(event.eventSeq) > seq(current.replyEventSeq) + 1;
}

// A missed branch event can recover only from an authoritative graph which
// still contains the current path with the same parents and message identity.
function retainsPath(thread, snapshot) {
  if (snapshot.replyVariants?.version !== 1 || !Array.isArray(snapshot.replyVariants.nodes)) return false;
  const active = new Map(snapshot.messages.map(message => [message.id, message]));
  const nodes = new Map();
  for (const node of snapshot.replyVariants.nodes) {
    if (nodes.has(node?.id)) return false;
    nodes.set(node?.id, node);
  }
  let parentId = null;
  for (const message of thread.messages) {
    const node = nodes.get(message.id), saved = active.get(message.id) ?? node?.message;
    if (!node || node.parentId !== parentId || !same(message, saved)) return false;
    parentId = message.id;
  }
  return true;
}
export function reconcileRecoveredChatReply(thread, response, expected) {
  const snapshot = response?.thread;
  if (!thread || response?.version !== 1 || response.threadId !== thread.id || snapshot?.id !== thread.id
    || !sameTarget(response.observedCursor, expected) || response.observedCursor.eventSeq !== expected.eventSeq
    || response.branchRevision !== chatBranchRevision(snapshot) || !Array.isArray(snapshot.messages)) return thread;
  const reply = lastChatReply(snapshot), active = response.activeReply;
  if (reply ? active?.messageId !== reply.id || active.requestId !== (reply.requestId ?? null)
    || active.eventSeq !== seq(reply.replyEventSeq) || active.status !== reply.status : active !== null) return thread;
  if (chatBranchRevision(snapshot) < chatBranchRevision(thread)) return thread;
  if (chatBranchRevision(snapshot) === chatBranchRevision(thread)) {
    const next = reconcileChatReplySnapshot(thread, snapshot);
    // Flushing an unchanged running task only updates its save time. Avoid
    // resetting editors and native component state for that timestamp alone.
    const content = value => Object.fromEntries(Object.entries(value).filter(([key]) => key !== "updatedAt"));
    return JSON.stringify(content(next)) === JSON.stringify(content(thread)) ? thread : next;
  }
  if (!retainsPath(thread, snapshot)) return thread;
  // Keep the local composer, including quoted text and native drafts. An
  // unsolicited snapshot never edits or sends these values.
  return { ...snapshot, draft: thread.draft, draftImages: thread.draftImages,
    draftFiles: thread.draftFiles, draftSelectedTextAttachments: thread.draftSelectedTextAttachments,
    draftMcpAppSources: thread.draftMcpAppSources,
    updatedAt: Math.max(thread.updatedAt ?? 0, snapshot.updatedAt ?? 0) };
}

/** Local counterpart of original background recovery: current owner/leaf,
 * visibility, inactivity, finite attempts and disposal guard every read. */
export function createChatReplyRecovery({ getState, readSnapshot, onSnapshot, onError,
  isVisible = () => document.visibilityState === "visible",
  onVisibilityChange = callback => {
    document.addEventListener("visibilitychange", callback); window.addEventListener("focus", callback);
    return () => { document.removeEventListener("visibilitychange", callback); window.removeEventListener("focus", callback); };
  }, now = Date.now, setTimer = setTimeout, clearTimer = clearTimeout,
  inactivityMs = 30000, pollIntervalMs = 5000, readTimeoutMs = 30000, deadlineMs = 10 * 60 * 1000, maxFailures = 30 } = {}) {
  let disposed = false, timer = null, inFlight = null, lastActivity = now(), deadline = now() + deadlineMs;
  let failures = 0, urgent = false, observedTarget = null;
  const state = () => { const current = getState(); return current?.isCurrent && current.thread?.id ? current : null; };
  const target = current => JSON.stringify([current.thread.id, chatReplyCursor(current.thread).branchRevision,
    lastChatReply(current.thread)?.id, lastChatReply(current.thread)?.requestId]);
  function schedule() {
    if (disposed || inFlight) return;
    const current = state(); if (!current || !isVisible()) return;
    if (timer != null) {
      if (!urgent || current.paused) return;
      clearTimer(timer); timer = null;
    }
    if (!urgent && (!(runningChatRequest(current.thread) || runningContextCompaction(current.thread)) || now() >= deadline || failures >= maxFailures)) return;
    // Saving attachments or editing a component may finish without a React
    // render. Recheck the pause until it clears, without a zero-delay loop.
    timer = setTimer(() => { timer = null; void refresh(); }, urgent && !current.paused ? 0 : pollIntervalMs);
  }
  async function refresh() {
    if (disposed || inFlight) return;
    const current = state();
    if (!current || current.paused || !isVisible()) { schedule(); return; }
    const key = target(current);
    if (observedTarget !== key) { observedTarget = key; lastActivity = now(); deadline = now() + deadlineMs; failures = 0; }
    if (!urgent && (!(runningChatRequest(current.thread) || runningContextCompaction(current.thread)) || now() - lastActivity < inactivityMs || now() >= deadline || failures >= maxFailures)) { schedule(); return; }
    urgent = false;
    const expected = chatReplyCursor(current.thread), id = current.thread.id;
    const pending = { id, key, expected }; inFlight = pending;
    let readTimer = null;
    try {
      const response = await Promise.race([Promise.resolve().then(() => readSnapshot({ id, cursor: expected })),
        new Promise((resolve, reject) => { readTimer = setTimer(() => reject(Error("聊天回复状态读取超时")), readTimeoutMs); })]);
      const latest = state();
      if (disposed || inFlight !== pending || !latest || latest.paused || !isVisible()
        || target(latest) !== key) return;
      const next = reconcileRecoveredChatReply(latest.thread, response, expected);
      failures = 0;
      if (next !== latest.thread) onSnapshot(next, { source: "local-background-snapshot", runtime: response.runtime });
    } catch (error) {
      const latest = state();
      if (!disposed && latest && target(latest) === key) { failures++; if (failures === maxFailures) onError?.(error); }
    } finally { if (readTimer != null) clearTimer(readTimer); if (inFlight === pending) inFlight = null; schedule(); }
  }
  const removeVisibility = onVisibilityChange(() => {
    if (!disposed && isVisible()) { urgent = true; failures = 0; deadline = now() + deadlineMs; schedule(); }
  });
  function observe(event) {
    const current = state();
    if (!current || event?.threadId !== current.thread.id) return;
    if (event.type === "context-compaction") { lastActivity = now(); deadline = now() + deadlineMs; failures = 0; schedule(); return; }
    if (event.type === "branch-selected" && chatBranchRevision(event.thread) > chatBranchRevision(current.thread)) {
      urgent = true; schedule(); return;
    }
    if (!streamTypes.has(event.type)) return;
    const gap = chatReplyEventGap(current.thread, event);
    if (gap) urgent = true;
    else { lastActivity = now(); deadline = now() + deadlineMs; failures = 0; }
    schedule();
  }
  return { observe, refresh: () => { urgent = true; schedule(); },
    synchronize() {
      const current = state(), key = current ? target(current) : null;
      if (key !== observedTarget) { observedTarget = key; lastActivity = now(); deadline = now() + deadlineMs; failures = 0; }
      schedule();
    },
    stop() { disposed = true; if (timer != null) clearTimer(timer); timer = null; removeVisibility(); },
  };
}
