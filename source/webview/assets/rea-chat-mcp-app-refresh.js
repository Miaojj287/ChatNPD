// The original resource refresh command owns presentation replacement and
// identity checks. This adapter supplies a fresh, parsed resource from the
// same live tool connection without invoking the source tool again.
export function createMcpAppResourceRefresh({ api, snapshot, assertActive, selectResource, onResource, pending }) {
  let inFlight = null;
  return function refetchResource() {
    if (inFlight) return inFlight;
    const controller = new AbortController(), requestId = crypto.randomUUID();
    const guard = () => { controller.signal.throwIfAborted(); assertActive(); };
    const abort = () => void api.cancelMcpAppRequest({ sessionId: snapshot.sessionId, requestId }).catch(() => {});
    controller.signal.addEventListener("abort", abort, { once: true });
    pending.add(controller);
    inFlight = (async () => {
      guard();
      const response = await api.requestMcpApp({ sessionId: snapshot.sessionId, requestId,
        method: "resources/read", params: { uri: snapshot.source.resourceUri } });
      guard();
      const resource = selectResource(response);
      if (resource?.html == null) throw Error("插件没有返回可显示的新页面，原页面保持不变");
      onResource(resource);
      return { resource, resourceIdentity: snapshot.resourceIdentity };
    })().finally(() => {
      pending.delete(controller);
      controller.signal.removeEventListener("abort", abort);
      inFlight = null;
    });
    return inFlight;
  };
}
