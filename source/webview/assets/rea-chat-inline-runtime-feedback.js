import { nativeMetadataFingerprint } from "./rea-chat-native-state.js";
import { inlineVisualizationSourceSpan } from "./rea-chat-inline-source-span.js";

const EVENT_NAME = "chatnpd:inline-visualization-error";

/** Invoked only after the original ua.P has received the sandbox error through
 * its bound host RPC. Fragment data stays inside the host renderer. */
export function reportInlineVisualizationFailure({ element, fragment, widgetId, threadId, turnId, resource = false, preservedUpdate = false }) {
  if (!element?.isConnected || typeof fragment !== "string" || !fragment || fragment.length > 1024 * 1024
    || typeof widgetId !== "string" || !/^[A-Za-z0-9_:-]{1,180}$/.test(widgetId)) return;
  element.dispatchEvent(new CustomEvent(EVENT_NAME, { bubbles: true, composed: true,
    detail: { fragment, widgetId, threadId, turnId, stage: resource ? "resource_error" : preservedUpdate ? "update_error" : "runtime_error" } }));
}

export function observeInlineVisualizationFailures({ ownerDocument, threadId, getCurrent, onFailure }) {
  let disposed = false;
  const listener = event => {
    const detail = event.detail, current = getCurrent();
    if (disposed || current?.isCurrent?.() !== true || !detail || typeof detail.fragment !== "string"
      || !detail.fragment || detail.fragment.length > 1024 * 1024 || typeof detail.widgetId !== "string"
      || !/^[A-Za-z0-9_:-]{1,180}$/.test(detail.widgetId)) return;
    const message = current.message, source = message?.text;
    const owner = event.target?.closest?.("[data-chatnpd-find-unit]");
    const explicitOwner = detail.turnId === message?.id && (detail.threadId === threadId || detail.threadId === `local:${threadId}`);
    if (owner?.getAttribute("data-chatnpd-find-unit") !== message?.id && !explicitOwner || typeof source !== "string") return;
    const literal = inlineVisualizationSourceSpan(source, detail.fragment);
    if (!literal) return;
    const start = literal.start;
    const requestId = message.requestId, metadataRevision = nativeMetadataFingerprint(message.dynamicContent ?? null), fragment = literal.fragment;
    void crypto.subtle.digest("SHA-256", new TextEncoder().encode(fragment)).then(buffer => {
      const next = getCurrent();
      if (disposed || next?.isCurrent?.() !== true || next.message?.id !== message.id || next.message.requestId !== requestId
        || next.message.text !== source || nativeMetadataFingerprint(next.message.dynamicContent ?? null) !== metadataRevision) return;
      const sha256 = Array.from(new Uint8Array(buffer), byte => byte.toString(16).padStart(2, "0")).join("");
      onFailure({ version: 1, threadId, messageId: message.id, requestId, sourceMessageId: message.id,
        referenceId: `inline:${detail.widgetId}`, referenceIndex: -1, referenceRevision: metadataRevision,
        kind: "inline-visualization-error", stage: detail.stage === "resource_error" ? "resource_error" : detail.stage === "update_error" ? "update_error" : "runtime_error",
        code: "native_render_error", component: "inline-visualization", snapshotVersion: null,
        sourceField: "text", sourceStart: start, sourceEnd: start + fragment.length, sourceSha256: sha256, observedAt: Date.now() });
    }).catch(() => {});
  };
  ownerDocument.addEventListener(EVENT_NAME, listener, true);
  return () => { disposed = true; ownerDocument.removeEventListener(EVENT_NAME, listener, true); };
}
