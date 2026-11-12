"use strict";

// Fixed original host's async request uses a channel that its embedded RPC
// server registers only synchronously. Preserve the original dispatcher for
// all other traffic; expose its same read-only result only to our app frame.
const { createHash } = require("node:crypto");
const ORIGINAL_DISPATCHER_SHA256 = "56654a4f0492362e28b6518b815152d7112f1a624477b6e7bf988d689ebb3420";
const CHANNEL = "BROWSER_GET_LAST_WEB_PREFERENCES";
const sessions = new WeakMap();
let earlyController = null;

function descriptorAlongPrototype(value, key) {
  for (let current = Object.getPrototypeOf(value), depth = 0; current && depth < 8; current = Object.getPrototypeOf(current), depth++) {
    const descriptor = Object.getOwnPropertyDescriptor(current, key);
    if (descriptor) return descriptor;
  }
  return null;
}

function nativeBindings(electron) {
  try {
    if (electron.app.getName() !== "ChatNPD" || typeof electron.webContents?.fromId !== "function") return null;
    const contents = process._linkedBinding("electron_browser_web_contents");
    const session = process._linkedBinding("electron_browser_session");
    const markers = process._linkedBinding("electron_common_v8_util");
    const prototype = session.Session?.prototype;
    const importer = prototype && Object.getOwnPropertyDescriptor(prototype, "browserProfileImporter");
    if (typeof contents.WebContents?.prototype?.createWebViewTransfer !== "function" || typeof importer?.get !== "function" ||
        !["clearData", "searchHistory", "getDownloadHistory"].every(key => typeof prototype[key] === "function") ||
        typeof markers.getHiddenValue !== "function") return null;
    return { session, markers };
  } catch { return null; }
}

function isApplicationFrame(sender) {
  try {
    const url = new URL(sender.getURL());
    return url.protocol === "app:" && url.hostname === "-" && url.pathname === "/index.html" &&
      !url.port && !url.username && !url.password;
  } catch { return false; }
}

function installSession(electron, targetSession, bindings = nativeBindings(electron)) {
  if (!bindings || !targetSession) return { supported: false, reason: "original-host-unavailable", dispose() {} };
  if (sessions.has(targetSession)) return sessions.get(targetSession);
  const importer = descriptorAlongPrototype(targetSession, "browserProfileImporter");
  if (typeof importer?.get !== "function") return { supported: false, reason: "native-session-descriptor-missing", dispose() {} };
  const listeners = targetSession.listeners("-ipc-invoke");
  if (listeners.length !== 1) return { supported: false, reason: "original-dispatcher-not-unique", dispose() {} };
  const original = listeners[0];
  const hash = createHash("sha256").update(Function.prototype.toString.call(original)).digest("hex");
  if (hash !== ORIGINAL_DISPATCHER_SHA256) return { supported: false, reason: "original-dispatcher-identity-mismatch", dispose() {} };
  const state = { supported: true, originalDispatcherSha256: hash, exactChannel: CHANNEL,
    guardedReplies: 0, delegatedEvents: 0, disposed: false, originalListenerRestored: false };
  const forward = (receiver, args) => { state.delegatedEvents++; return Reflect.apply(original, receiver, args); };
  const wrapper = async function (...args) {
    const [event, channel] = args;
    if (channel !== CHANNEL || event?.type !== "frame") return forward(this, args);
    let preferences;
    try {
      if (bindings.markers.getHiddenValue(event, "internal") !== true) return forward(this, args);
      const sender = event.sender;
      if (!sender || sender.isDestroyed() || electron.webContents.fromId(sender.id) !== sender || sender.session !== targetSession) return forward(this, args);
      const window = sender.getOwnerBrowserWindow();
      const frame = sender.mainFrame;
      if (!window || window.isDestroyed() || window.webContents !== sender || !frame || event.senderFrame !== frame || !isApplicationFrame(sender)) return forward(this, args);
      preferences = sender.getLastWebPreferences();
      if (!preferences || preferences.contextIsolation !== true || preferences.nodeIntegration !== false ||
          typeof event._replyChannel?.sendReply !== "function") return forward(this, args);
    } catch { return forward(this, args); }
    // Return the real original read-only preferences, never a guessed payload.
    state.guardedReplies++;
    event._replyChannel.sendReply({ result: preferences });
  };
  targetSession.removeListener("-ipc-invoke", original);
  targetSession.on("-ipc-invoke", wrapper);
  const handle = {
    supported: true,
    diagnostics: () => ({ ...state }),
    dispose() {
      if (state.disposed) return;
      state.disposed = true;
      targetSession.removeListener("-ipc-invoke", wrapper);
      if (!targetSession.listeners("-ipc-invoke").includes(original)) targetSession.on("-ipc-invoke", original);
      state.originalListenerRestored = targetSession.listeners("-ipc-invoke").includes(original);
      sessions.delete(targetSession);
    },
  };
  sessions.set(targetSession, handle);
  return handle;
}

function installEarly(electron) {
  if (earlyController) return earlyController;
  const bindings = nativeBindings(electron);
  if (!bindings) return { supported: false, reason: "original-host-unavailable", dispose() {}, diagnostics: () => ({ supported: false }) };
  const prototype = bindings.session.Session.prototype;
  const originalInit = prototype._init;
  if (typeof originalInit !== "function") return { supported: false, reason: "native-session-init-missing", dispose() {} };
  const handles = new Set(), observed = new WeakSet();
  const state = { supported: true, disposed: false, attachedSessions: 0, rejectedSessions: 0, originalInitRestored: false };
  const attach = target => {
    if (state.disposed || observed.has(target)) return;
    observed.add(target);
    const handle = installSession(electron, target, bindings);
    handle.supported ? state.attachedSessions++ : state.rejectedSessions++;
    if (handle.supported) handles.add(handle);
  };
  const init = function (...args) {
    const result = Reflect.apply(originalInit, this, args);
    attach(this);
    return result;
  };
  prototype._init = init;
  const attachDefault = () => {
    if (state.disposed) return;
    try { attach(electron.session.defaultSession); } catch { state.rejectedSessions++; }
  };
  const dispose = () => {
    if (state.disposed) return;
    state.disposed = true;
    electron.app.removeListener("ready", attachDefault);
    electron.app.removeListener("will-quit", dispose);
    if (prototype._init === init) { prototype._init = originalInit; state.originalInitRestored = true; }
    for (const handle of handles) handle.dispose();
    handles.clear();
    earlyController = null;
  };
  earlyController = { supported: true, dispose,
    diagnostics: () => ({ ...state, sessions: [...handles].map(handle => handle.diagnostics()) }) };
  electron.app.once("will-quit", dispose);
  electron.app.isReady() ? attachDefault() : electron.app.once("ready", attachDefault);
  return earlyController;
}

module.exports = { installEarly, installSession, isApplicationFrame, ORIGINAL_DISPATCHER_SHA256 };
