"use strict";

const owners = new WeakMap();

/** Stock macOS Electron forwards hover through transparent panels, but no clicks. */
function containsPointer(window, regions, point) {
  if (!point || !Number.isFinite(point.x) || !Number.isFinite(point.y) ||
      !Array.isArray(regions) || window.isDestroyed()) return false;
  const bounds = window.getContentBounds();
  const x = point.x - bounds.x, y = point.y - bounds.y;
  if (x < 0 || y < 0 || x >= bounds.width || y >= bounds.height) return false;
  return regions.some(r => r && [r.left,r.top,r.width,r.height].every(Number.isFinite) &&
    r.width > 0 && r.height > 0 && x >= r.left && y >= r.top &&
    x < r.left+r.width && y < r.top+r.height);
}

function watch(window, screen, refresh) {
  const lifetime = require("./rea-native-lifetime.cjs");
  if (lifetime.isClosing() || window.isDestroyed() || owners.has(window)) return;
  let previous = "", disposed = false;
  const update = () => {
    if (disposed || window.isDestroyed()) return dispose();
    const visible = window.isVisible();
    const point = visible ? screen.getCursorScreenPoint() : null;
    const bounds = visible ? window.getContentBounds() : null;
    const key = JSON.stringify([visible,point,bounds]);
    if (key !== previous) { previous = key; refresh(); }
  };
  const timer = setInterval(update, 32);
  timer.unref();
  const events = ["move","resize","show","hide"];
  const dispose = () => {
    if (disposed) return;
    disposed = true;
    clearInterval(timer);
    for (const event of events) window.removeListener(event, update);
    window.removeListener("closed", cleanup);
    owners.delete(window);
  };
  const cleanup = lifetime.ownCleanup(dispose);
  owners.set(window, cleanup);
  for (const event of events) window.on(event, update);
  window.once("closed", cleanup);
  update();
}

module.exports = { containsPointer, watch };
