/** Observe live requests owned by this exact desktop window and Chat. This
 * neither saves approval tokens nor decides or replays an operation. */
export function createChatApprovalObserver({ getState, readPending, onPending,
  document: ownerDocument = globalThis.document, window: ownerWindow = globalThis.window,
  schedule = globalThis.setTimeout, unschedule = globalThis.clearTimeout } = {}) {
  let disposed = false, timer = null, inFlight = false, wakeRequested = false;
  const stateNow = () => getState?.();
  const usable = state => !disposed && state?.isCurrent === true && state.thread?.id && state.paused !== true
    && ownerDocument?.visibilityState !== "hidden";
  const identity = state => JSON.stringify([state?.thread?.id, state?.thread?.messages?.at(-1)?.id,
    state?.thread?.messages?.at(-1)?.requestId, state?.thread?.replyVariants?.revision ?? 0]);
  const waiting = state => state?.thread?.messages?.at(-1)?.status === "streaming"
    || state?.hasPendingApproval === true;
  const arm = delay => {
    if (disposed) return;
    if (timer != null) unschedule(timer);
    timer = schedule(() => { timer = null; void synchronize(); }, delay);
  };
  async function synchronize() {
    if (timer != null) { unschedule(timer); timer = null; }
    if (inFlight) { wakeRequested = true; return; }
    const state = stateNow();
    if (!usable(state)) { if (!disposed && state?.isCurrent && state?.paused) arm(1000); return; }
    inFlight = true; const key = identity(state);
    try {
      const rows = await readPending({ id: state.thread.id });
      const current = stateNow();
      if (usable(current) && identity(current) === key && Array.isArray(rows)) onPending(rows);
    } catch { /* A later focus or live-state wake can recheck the same owner. */ }
    finally {
      inFlight = false;
      if (!disposed && wakeRequested) { wakeRequested = false; arm(0); }
      else if (!disposed && usable(stateNow()) && waiting(stateNow())) arm(3000);
    }
  }
  const wake = () => { if (!disposed) void synchronize(); };
  ownerDocument?.addEventListener("visibilitychange", wake);
  ownerWindow?.addEventListener("focus", wake);
  return { synchronize, stop() {
    disposed = true; if (timer != null) unschedule(timer);
    ownerDocument?.removeEventListener("visibilitychange", wake); ownerWindow?.removeEventListener("focus", wake);
  } };
}
