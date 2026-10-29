/** Stock webviews reset their guest when an atomic DOM move runs callbacks. */
export function stableBrowserHostParent(webview, requestedParent) {
  if (webview?.tagName !== "WEBVIEW" || typeof webview.adoptWebContents === "function") return requestedParent;
  if (!requestedParent?.hasAttribute?.("data-browser-host-root")) return requestedParent;
  const embeddedRoot = requestedParent.parentElement;
  if (!embeddedRoot?.hasAttribute?.("data-embedded-frame-host-root") ||
      embeddedRoot.ownerDocument !== requestedParent.ownerDocument ||
      webview.ownerDocument !== requestedParent.ownerDocument) return requestedParent;
  return embeddedRoot;
}
