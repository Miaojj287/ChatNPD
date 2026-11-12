/** One original sandbox run. Nothing here grants readiness or starts a request. */
export function createInlineRenderRunState({ element, fragment, partition, signal, getCurrent, requiresReadySignal }) {
  let api = null, loaded = false, documentReady = requiresReadySignal !== true;
  let measured = false, failed = false, cancelled = false, resourceReported = false;
  const isCurrent = () => {
    if (signal?.aborted || cancelled) return false;
    const current = getCurrent?.();
    return current?.active === true && current.element === element && current.fragment === fragment &&
      current.partition === partition && element?.isConnected === true && element.getAttribute?.("partition") === partition;
  };
  const snapshot = () => ({ current: isCurrent(), activated: api != null, loaded, documentReady, measured,
    failed, cancelled, aborted: signal?.aborted === true });
  const successful = () => isCurrent() && api != null && loaded && documentReady && measured && !failed;
  return {
    isCurrent, snapshot,
    activated(value) { if (isCurrent() && value != null && (api == null || api === value)) api = value; },
    environment(value) {
      if (isCurrent() && api != null && value?.type === "environment_status" && value.status === 2) loaded = true;
    },
    ready() { if (isCurrent() && !failed) documentReady = true; },
    measure(height, width) {
      // A real height notification can precede the document-ready RPC. Keep
      // that observation; successful() still requires readiness independently.
      if (isCurrent() && api != null && !failed && Number.isFinite(height) && height >= 0 &&
          (width == null || Number.isFinite(width) && width >= 0)) measured = true;
    },
    completion(value) {
      if (!isCurrent() || value?.type !== "run_complete") return;
      if (value.wasCancelled === true) cancelled = true;
      else if (value.wasFatalError === true) failed = true;
    },
    fail() { failed = true; },
    preserve(error) {
      if (!successful() || error?.fatal === true) return null;
      if (error?.name === "VisualizationResourceError") {
        if (resourceReported) return { phase: "resource", report: false };
        resourceReported = true;
        return { phase: "resource", report: true };
      }
      // The captured sandbox uses this exact field for errors from globals,
      // widget data/view, theme and safe-area updates after initial execution.
      return error?.fatal === false ? { phase: "runtime_nonfatal", report: true } : null;
    },
  };
}
