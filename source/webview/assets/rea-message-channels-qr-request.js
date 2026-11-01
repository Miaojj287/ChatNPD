// Own one QR acquisition at a time. Canceling remains available before the
// platform returns a session ID, and a later acquisition waits for cancellation.
export function createChannelQrRequest({ request, onState, onLoading, messageOf }) {
  let generation = 0, loading = false, disposed = false, state = null;
  let cancellation = Promise.resolve();
  const publish = value => { state = value; if (!disposed) onState(value); };
  const setLoading = value => { loading = value; if (!disposed) onLoading(value); };
  const cancelRequest = input => {
    cancellation = cancellation.catch(() => {}).then(() => request(input)).catch(() => {});
    return cancellation;
  };
  function cancel() {
    const previous = state, wasLoading = loading;
    generation++; publish(null); setLoading(false);
    if (wasLoading) return cancelRequest({ type: "qr-cancel-current" });
    if (previous?.sessionId) return cancelRequest({ type: "qr-cancel", sessionId: previous.sessionId });
    return cancellation;
  }
  async function start(input) {
    if (disposed || loading) return;
    const waitForCancellation = cancel();
    const ownGeneration = ++generation;
    setLoading(true);
    try {
      await waitForCancellation;
      if (disposed || generation !== ownGeneration) return;
      const result = await request({ ...input, type: "qr-start" });
      if (disposed || generation !== ownGeneration) {
        if (result?.sessionId) await cancelRequest({ type: "qr-cancel", sessionId: result.sessionId });
        return;
      }
      publish(result);
    } catch (error) {
      if (!disposed && generation === ownGeneration)
        publish({ status: "failed", message: messageOf(error) });
    } finally {
      if (generation === ownGeneration) setLoading(false);
    }
  }
  return {
    start, cancel,
    isLoading: () => loading,
    update(sessionId, result) {
      if (disposed || state?.sessionId !== sessionId) return false;
      publish(result); return true;
    },
    dispose() { disposed = true; return cancel(); },
  };
}
