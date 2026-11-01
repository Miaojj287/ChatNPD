"use strict";

// Bound only by the original _St factory to its actual $xt window manager.
// No BrowserWindow enumeration, guessed role, window creation or activation.
let binding = null;
let menuItem = null;
let requests = 0, sent = 0, lastStatus = "not-requested", lastWindowId = null;

function existingMainPrimary() {
  const manager = binding?.manager;
  if (!manager) return null;
  try {
    const tracked = manager.getPrimaryWindows();
    if (!Array.isArray(tracked)) return null;
    const candidates = tracked.filter(window => window && !window.isDestroyed() &&
      window.webContents && !window.webContents.isDestroyed() &&
      manager.isMainWindow(window) && manager.isAppServiceWindow(window));
    const focused = binding.getFocusedWindow();
    if (candidates.includes(focused)) return focused;
    const active = manager.getPrimaryWindow();
    const selected = candidates.includes(active) ? active : manager.getMostRecentlyActivePrimaryWindow(candidates);
    return candidates.includes(selected) ? selected : null;
  } catch { return null; }
}

function refreshMenu() {
  if (menuItem) {
    try { menuItem.enabled = existingMainPrimary() != null; } catch {}
  }
}

function bindWindowManager(manager, disposables, getFocusedWindow) {
  const methods = ["getPrimaryWindows", "getPrimaryWindow", "getMostRecentlyActivePrimaryWindow",
    "isMainWindow", "isAppServiceWindow", "sendMessageToWindow", "subscribePrimaryWindowChanges"];
  if (!manager || methods.some(name => typeof manager[name] !== "function") ||
      !disposables || typeof disposables.add !== "function" || typeof getFocusedWindow !== "function") throw new Error("Primary window owner is unavailable");
  binding?.release();
  const current = { manager, getFocusedWindow, unsubscribe: null, release: null };
  current.release = () => {
    current.unsubscribe?.(); current.unsubscribe = null;
    if (binding === current) { binding = null; refreshMenu(); }
  };
  binding = current;
  current.unsubscribe = manager.subscribePrimaryWindowChanges(refreshMenu);
  disposables.add(current.release);
  refreshMenu();
  return manager;
}

function trackMenuItem(item) { menuItem = item; refreshMenu(); return item; }

function openExistingModelSettings() {
  requests++;
  lastWindowId = null;
  const current = binding, window = existingMainPrimary();
  if (!window || current !== binding) { lastStatus = "primary-unavailable"; refreshMenu(); return false; }
  try {
    // The original sender queues messages until this registered renderer is ready.
    current.manager.sendMessageToWindow(window, { type: "navigate-to-route", path: "/login?reaSettings=1" });
    sent++;
    lastWindowId = Number.isSafeInteger(window.id) && window.id > 0 ? window.id : null;
    lastStatus = "sent-to-tracked-main-primary";
    return true;
  } catch { lastStatus = "primary-send-failed"; return false; }
}

function snapshot() { return { requests, sent, lastStatus, lastWindowId, ownerBound: binding != null,
  windowCreated: false, windowActivated: false, contentRead: false }; }

module.exports = { bindWindowManager, trackMenuItem, openExistingModelSettings, snapshot, existingMainPrimary };
