"use strict";
const path = require("node:path");
const { ownCleanup } = require("./rea-native-lifetime.cjs");
const CHANNEL = "chatnpd:browser:media-state";
const states = new WeakMap();
function hasNativeMediaCapture() {
  try {
    const prototype = process._linkedBinding("electron_browser_web_contents").WebContents?.prototype;
    // Inspect the original class, not instance methods filled by the stock
    // web-contents adapter. Native capture state also covers streams created
    // before a page preload, so its methods and events must keep ownership.
    return typeof prototype?.createWebViewTransfer === "function" &&
      ["isCapturingUserMedia", "isCapturingCamera", "isCapturingMicrophone"]
        .every(name => typeof prototype[name] === "function");
  } catch { return false; }
}
function install(electron) {
  if (hasNativeMediaCapture()) return;
  const patchedSessions = new Set(), owned = new Set();
  function patchSession(session) {
    if (patchedSessions.has(session)) return;
    patchedSessions.add(session);
    session.registerPreloadScript({ type: "frame", filePath: path.join(__dirname, "rea-browser-media-preload.cjs") });
  }
  function patch(contents) {
    if (states.has(contents)) return;
    patchSession(contents.session);
    const state = { frames: new Map(), camera: false, microphone: false, display: false, audible: false };
    states.set(contents, state);
    const publish = () => {
      for (const [id, entry] of state.frames) {
        if (entry.frame.isDestroyed() || entry.frame.url !== entry.url) state.frames.delete(id);
      }
      const camera = [...state.frames.values()].some(e => e.camera > 0);
      const microphone = [...state.frames.values()].some(e => e.microphone > 0);
      const display = [...state.frames.values()].some(e => e.display > 0);
      if (camera !== state.camera || microphone !== state.microphone || display !== state.display) {
        state.camera = camera; state.microphone = microphone; state.display = display;
        contents.emit("user-media-capture-state-changed", { capturing: camera || microphone, camera, microphone });
      }
    };
    const audible = () => {
      if (contents.isDestroyed()) return;
      const value = contents.isCurrentlyAudible();
      if (value !== state.audible) { state.audible = value; contents.emit("audio-state-changed", { audible: value }); }
    };
    const reset = () => { state.frames.clear(); publish(); audible(); };
    const navigation = (_event, _url, inPlace, mainFrame) => { if (mainFrame && !inPlace) reset(); };
    const tick = setInterval(() => { if (!contents.isDestroyed()) { publish(); audible(); } }, 250);
    tick.unref();
    for (const [name, read] of [["isCapturingUserMedia", () => state.camera || state.microphone],
      ["isCapturingCamera", () => state.camera], ["isCapturingMicrophone", () => state.microphone]]) {
      // The early stock-runtime methods are compatibility placeholders.
      contents[name] = () => !contents.isDestroyed() && read();
    }
    state.publish = publish;
    const cleanup = () => {
      clearInterval(tick); state.frames.clear(); owned.delete(cleanup);
      contents.off("did-start-navigation", navigation); contents.off("media-started-playing", audible);
      contents.off("media-paused", audible); contents.off("render-process-gone", reset); contents.off("destroyed", cleanup);
    };
    owned.add(cleanup); contents.on("did-start-navigation", navigation);
    contents.on("media-started-playing", audible); contents.on("media-paused", audible);
    contents.on("render-process-gone", reset); contents.once("destroyed", cleanup);
  }
  const listener = (event, value) => {
    const frame = event.senderFrame, contents = event.sender, state = states.get(contents);
    if (!state || contents.isDestroyed() || !frame || frame.isDestroyed() || frame.url !== value?.url ||
        !/^(https?:|chrome-extension:)/.test(frame.url) || ![value.camera, value.microphone, value.display].every(n => Number.isInteger(n) && n >= 0 && n <= 1000)) return;
    state.frames.set(frame.frameTreeNodeId, { frame, url: frame.url, camera: value.camera, microphone: value.microphone, display: value.display });
    state.publish();
  };
  electron.ipcMain.on(CHANNEL, listener);
  electron.app.on("session-created", patchSession);
  electron.app.on("web-contents-created", (_event, contents) => patch(contents));
  electron.app.whenReady().then(() => { for (const contents of electron.webContents.getAllWebContents()) patch(contents); });
  ownCleanup(() => { electron.ipcMain.off(CHANNEL, listener); for (const cleanup of [...owned]) cleanup(); });
}
module.exports = { install };
