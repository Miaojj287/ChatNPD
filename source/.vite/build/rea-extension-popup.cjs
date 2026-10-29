"use strict";
// Native preferred-size notifications include asynchronous document layout and
// intrinsic shrinkage. Reading scrollHeight once retains the viewport minimum.
function preferredBounds(size, workArea, anchor) {
  if (!size || !Number.isFinite(size.width) || !Number.isFinite(size.height) || size.width <= 0 || size.height <= 0 ||
      !workArea || ![workArea.x, workArea.y, workArea.width, workArea.height, anchor.right, anchor.top, anchor.bottom].every(Number.isFinite) || workArea.width <= 0 || workArea.height <= 0) return null;
  const width = Math.min(workArea.width, Math.max(200, Math.min(800, Math.ceil(size.width))));
  const height = Math.min(workArea.height, Math.max(80, Math.min(600, Math.ceil(size.height))));
  const y = anchor.bottom + height <= workArea.y + workArea.height ? anchor.bottom :
    anchor.top - height >= workArea.y ? anchor.top - height : Math.max(workArea.y, Math.min(anchor.bottom, workArea.y + workArea.height - height));
  return { x: Math.round(Math.max(workArea.x, Math.min(anchor.right - width, workArea.x + workArea.width - width))), y: Math.round(y), width: Math.floor(width), height: Math.floor(height) };
}
function followPreferredSize({ window, screen, anchor }) {
  // BrowserWindow.webContents is a native getter and becomes inaccessible
  // after the window's closed event. Keep the emitter owners while live.
  const contents = window.webContents, ipc = contents.ipc;
  let timer = null, pending = null, closed = false, documentMeasurements = false;
  function flush() {
    timer = null;
    if (closed || window.isDestroyed() || !pending) return;
    const display = screen.getDisplayMatching({ x: Math.round(anchor.right - 1), y: Math.round(anchor.bottom), width: 1, height: 1 });
    const bounds = preferredBounds(pending, display.workArea, anchor); pending = null;
    if (!bounds) return;
    const current = window.getContentBounds();
    if (current.width !== bounds.width || current.height !== bounds.height) window.setContentSize(bounds.width, bounds.height);
    if (current.x !== bounds.x || current.y !== bounds.y) window.setPosition(bounds.x, bounds.y);
  }
  const changed = (...args) => {
    if (closed || window.isDestroyed() || contents.isDestroyed() || documentMeasurements) return;
    // Electron emits this event with only the Size on some host versions.
    const size = args.find(value => value && Number.isFinite(value.width) && Number.isFinite(value.height));
    if (!size) return;
    pending = size;
    if (timer === null) { timer = setTimeout(flush, 16); timer.unref?.(); }
  };
  const documentSize = (event, size) => {
    if (closed || window.isDestroyed() || contents.isDestroyed() || event.sender !== contents || event.senderFrame !== contents.mainFrame ||
        !/^chrome-extension:\/\/[a-p]{32}\//.test(event.senderFrame?.url ?? "") ||
        !size || !Number.isFinite(size.width) || !Number.isFinite(size.height) || !Number.isFinite(size.zoom) || size.width <= 0 || size.height <= 0 || size.width > 1e7 || size.height > 1e7 || size.zoom < 0.1 || size.zoom > 10) return;
    documentMeasurements = true;
    pending = { width: size.width * size.zoom, height: size.height * size.zoom };
    if (timer === null) { timer = setTimeout(flush, 16); timer.unref?.(); }
  };
  contents.on("preferred-size-changed", changed);
  ipc.on("chatnpd:extension:popup-layout", documentSize);
  return () => {
    if (closed) return; closed = true; pending = null;
    if (timer !== null) clearTimeout(timer); timer = null;
    // EventEmitter cleanup does not need to touch the retired native window
    // or read WebContents.ipc again, including during ordinary app shutdown.
    contents.off("preferred-size-changed", changed);
    ipc.off("chatnpd:extension:popup-layout", documentSize);
  };
}
module.exports = { preferredBounds, followPreferredSize };
