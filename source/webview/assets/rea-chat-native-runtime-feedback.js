/** Original runner snapshot/lifecycle and per-node boundaries remain authoritative.
 * This projection carries a bounded, source-owned failure notice to local Chat. */
const kinds = new Set(["snapshot-error", "lifecycle-error", "node-error", "resource-error", "business-error"]);
const stages = new Set(["runtime_error", "callback_error", "host_error", "messenger_error", "worker_timeout", "worker_start_error", "frame_load_error", "frame_timeout", "protocol_mismatch", "render_error", "resource_error", "component_failed"]);
const componentName = value => typeof value === "string" && /^[A-Za-z][A-Za-z0-9_$:-]{0,95}$/.test(value) ? value : null;

export function nativeRuntimeFeedback(input, { reference, observedAt = Date.now() } = {}) {
  if (!kinds.has(input?.kind) || typeof reference?.id !== "string" || reference.id.length > 256
    || typeof reference.revision !== "string" || reference.revision.length > 256
    || !Number.isInteger(reference.index) || reference.index < -1 || reference.index > 63
    || typeof reference.sourceMessageId !== "string" || reference.sourceMessageId.length > 128) return null;
  const stage = stages.has(input.stage) ? input.stage : input.kind === "resource-error" ? "resource_error" : "render_error";
  return { version: 1, referenceId: reference.id, referenceIndex: reference.index,
    referenceRevision: reference.revision, sourceMessageId: reference.sourceMessageId,
    kind: input.kind, stage, component: componentName(input.component),
    snapshotVersion: Number.isSafeInteger(input.snapshotVersion) && input.snapshotVersion >= 0 ? input.snapshotVersion : null,
    observedAt, code: "native_render_error", ...(input.kind === "business-error" && ["component_unavailable", "tool_failed", "invalid_tool_result"].includes(input.businessCode)
      ? { businessCode: input.businessCode } : {}) };
}

export function nativeBusinessFailures(appData) {
  const results = appData?.opGenui?.componentResults;
  if (!results || typeof results !== "object" || Array.isArray(results)) return [];
  return Object.values(results).slice(0, 256).flatMap((value, index) => value?.status === "failed"
    && ["component_unavailable", "tool_failed", "invalid_tool_result"].includes(value.code) && typeof value.retryable === "boolean"
    ? [{ kind: "business-error", stage: "component_failed", component: `component-result-${index}`, businessCode: value.code }] : []);
}

export function nativeRuntimeFeedbackKey(value) {
  return JSON.stringify([value.referenceId, value.referenceRevision, value.kind, value.stage, value.component, value.snapshotVersion]);
}

export function watchNativeRuntime(runner, { isCurrent, onFailure } = {}) {
  let disposed = false;
  const active = () => !disposed && isCurrent?.() === true;
  const snapshot = () => {
    if (!active()) return;
    const value = runner.getSnapshot?.();
    if (value?.error != null) onFailure?.({ kind: "snapshot-error", stage: "runtime_error", snapshotVersion: value.version });
  };
  const unsubscribeSnapshot = runner.subscribe?.(snapshot);
  const unsubscribeLifecycle = runner.subscribeLifecycle?.(event => {
    if (active() && event?.kind === "failure" && event.recovering !== true)
      onFailure?.({ kind: "lifecycle-error", stage: event.stage, snapshotVersion: runner.getSnapshot?.()?.version });
  });
  snapshot();
  return () => { if (disposed) return; disposed = true; unsubscribeSnapshot?.(); unsubscribeLifecycle?.(); };
}

export function watchNativeResourceErrors(container, { isCurrent, onFailure } = {}) {
  if (!container?.addEventListener) return () => {};
  let disposed = false;
  const roots = new Map();
  const owned = node => {
    if (container.contains(node)) return true;
    let root = node?.getRootNode?.();
    for (let depth = 0; root?.host && depth < 32; depth += 1) {
      if (container.contains(root.host)) return true;
      root = root.host.getRootNode?.();
    }
    return false;
  };
  const listener = event => {
    const target = event.target;
    if (disposed || isCurrent?.() !== true || !target || !owned(target)
      || !["IMG", "VIDEO", "AUDIO", "SOURCE", "LINK", "SCRIPT", "IFRAME"].includes(target.nodeName)) return;
    // Target URLs, exception payloads and authored secrets are deliberately absent.
    onFailure?.({ kind: "resource-error", stage: "resource_error", component: target.nodeName.toLowerCase() });
  };
  const scan = root => {
    if (disposed || roots.size >= 128 && !roots.has(root) || root !== container && !owned(root.host)) return;
    if (!roots.has(root)) {
      root.addEventListener("error", listener, true);
      const Mutation = container.ownerDocument?.defaultView?.MutationObserver ?? globalThis.MutationObserver;
      const observer = typeof Mutation === "function" ? new Mutation(() => scan(root)) : null;
      observer?.observe(root, { childList: true, subtree: true });
      roots.set(root, observer);
    }
    let examined = 0;
    if (root.shadowRoot) scan(root.shadowRoot);
    for (const element of root.querySelectorAll?.("*") ?? []) {
      if (++examined > 5000) break;
      if (element.shadowRoot) scan(element.shadowRoot);
    }
    for (const [other, observer] of roots) if (other !== container && !owned(other.host)) {
      observer?.disconnect(); other.removeEventListener("error", listener, true); roots.delete(other);
    }
  };
  scan(container);
  return () => {
    if (disposed) return;
    disposed = true;
    for (const [root, observer] of roots) { observer?.disconnect(); root.removeEventListener("error", listener, true); }
    roots.clear();
  };
}
