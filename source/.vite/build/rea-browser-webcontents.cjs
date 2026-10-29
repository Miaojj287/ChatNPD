"use strict";

/** Keep stock Electron pages rendering while the original Browser Use owner acts. */
const states = new WeakMap();

function browserState(contents) {
  const value = states.get(contents);
  return value ? { agentActive: value.agentActive, capturePaintLease: value.capturePaintLease,
    originalBackgroundThrottling: value.originalBackgroundThrottling } : null;
}

function patch(contents) {
  if (!contents || contents.isDestroyed?.()) return;
  if (states.has(contents)) return;
  const state = { agentActive: false, capturePaintLease: false,
    originalBackgroundThrottling: contents.getBackgroundThrottling?.() ?? true };
  states.set(contents, state);
  const keepRendering = () => {
    if (contents.isDestroyed?.()) return;
    // The original application retains tab ownership, permissions and navigation
    // restrictions. This page-local adapter maintains stock Chromium scheduling;
    // it neither selects a window nor attaches an extra debugger.
    contents.setBackgroundThrottling?.(state.agentActive || state.capturePaintLease
      ? false : state.originalBackgroundThrottling);
  };
  if (typeof contents.setAgentActive !== "function") {
    contents.setAgentActive = (active) => {
      if (typeof active !== "boolean") throw new TypeError("Browser agent state must be boolean");
      if (contents.isDestroyed?.()) return;
      state.agentActive = active;
      keepRendering();
    };
  }
  if (typeof contents.setPageCapturePaintLeaseEnabled !== "function") {
    contents.setPageCapturePaintLeaseEnabled = (enabled) => {
      if (typeof enabled !== "boolean") throw new TypeError("Browser capture lease must be boolean");
      if (contents.isDestroyed?.()) return;
      state.capturePaintLease = enabled;
      keepRendering();
    };
  }
  if (typeof contents.setContentInsets !== "function") {
    contents.setContentInsets = (insets) => {
      if (!insets || insets.top !== 0 || Object.keys(insets).some((key) => key !== "top")) {
        throw new Error("Nonzero Owl browser content insets are unavailable in stock Electron");
      }
    };
  }
  for (const name of ["isCapturingUserMedia", "isCapturingCamera", "isCapturingMicrophone", "isBeingCaptured"]) {
    if (typeof contents[name] !== "function") contents[name] = () => false;
  }
  contents.once?.("destroyed", () => states.delete(contents));
}

function install(electron) {
  electron.app.on("web-contents-created", (_event, contents) => patch(contents));
  electron.app.whenReady().then(() => {
    for (const contents of electron.webContents.getAllWebContents()) patch(contents);
  });
}

module.exports = { install, patch, browserState };
