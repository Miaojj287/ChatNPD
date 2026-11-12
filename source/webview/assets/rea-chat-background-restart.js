import { lastChatReply, chatBranchRevision, reconcileChatReplySnapshot } from "./rea-chat-reply-state.js";

// Original recovery follows one current message/path. Opening a saved Chat
// can read its known task, never send the previous prompt or restore approval.
export function createBackgroundRestartObserver({ getState, resume, onResult, onError,
  isVisible = () => document.visibilityState === "visible" } = {}) {
  let disposed = false, inFlight = null, pausedTimer = null;
  const attempted = new Set();
  async function synchronize() {
    const state = getState();
    if (disposed || inFlight || !isVisible() || !state?.isCurrent || state.thread?.archived) return;
    const reply = lastChatReply(state.thread), descriptor = reply?.backgroundRecovery;
    if (!["interrupted", "stopped", "error"].includes(reply?.status) || descriptor?.version !== 1 || descriptor.available !== true) return;
    if (state.paused) {
      if (pausedTimer == null) pausedTimer = setTimeout(() => { pausedTimer = null; void synchronize(); }, 1000);
      return;
    }
    const key = `${state.thread.id}:${reply.id}:${reply.requestId}:${descriptor.checkpointId}:${chatBranchRevision(state.thread)}`;
    if (attempted.has(key)) return;
    attempted.add(key); inFlight = key;
    try {
      const snapshot = await resume({ id: state.thread.id, messageId: reply.id, requestId: reply.requestId,
        checkpointId: descriptor.checkpointId, expectedRevision: chatBranchRevision(state.thread) });
      const current = getState();
      if (!disposed && current?.isCurrent && current.thread?.id === state.thread.id
        && chatBranchRevision(current.thread) === chatBranchRevision(state.thread)) {
        onResult(reconcileChatReplySnapshot(current.thread, snapshot));
      }
    } catch (error) {
      const current = getState();
      if (!disposed && current?.isCurrent && current.thread?.id === state.thread.id) onError?.(error);
    } finally { if (inFlight === key) inFlight = null; }
  }
  const visible = () => { if (isVisible()) void synchronize(); };
  document.addEventListener("visibilitychange", visible); window.addEventListener("focus", visible);
  return { synchronize, stop() { disposed = true; if (pausedTimer != null) clearTimeout(pausedTimer); document.removeEventListener("visibilitychange", visible); window.removeEventListener("focus", visible); } };
}
