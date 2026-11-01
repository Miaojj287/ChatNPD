"use strict";
const { contextBridge, ipcRenderer } = require("electron");
const owner = contextBridge.executeInMainWorld({ func: () => ({ url: globalThis.location?.href ?? "", id: globalThis.chrome?.runtime?.id, permissions: globalThis.chrome?.runtime?.getManifest?.().permissions ?? [] }) });
if (/^chrome-extension:\/\/[a-p]{32}\//.test(owner.url) && owner.id === new URL(owner.url).host && owner.permissions.includes("downloads")) {
  let observer, closed = false, lastInteraction = 0; const waits = new Set();
  const interacted = event => {
    if (event.isTrusted && (event.type !== "keydown" || !["Escape", "Shift", "Control", "Alt", "Meta"].includes(event.key))) lastInteraction = Date.now();
  };
  for (const type of ["pointerdown", "click", "keydown"]) globalThis.addEventListener?.(type, interacted, true);
  function close() { closed = true; for (const cancel of [...waits]) cancel(); }
  globalThis.addEventListener?.("pagehide", close);
  globalThis.addEventListener?.("pageshow", event => { if (event.persisted) closed = false; });
  process.once?.("exit", close);
  async function request(method, details) {
    // Compute interaction inside the isolated preload. The exposed call method
    // accepts only the numeric ID; extension JavaScript cannot supply this flag.
    if (method === "open") details = { id: details,
      userGesture: lastInteraction > 0 && Date.now() - lastInteraction < 1000 && globalThis.navigator?.userActivation?.isActive === true };
    for (let attempt = 0; ; attempt++) {
      if (closed) throw Error("Extension download context closed");
      try { return await ipcRenderer.invoke("chatnpd:extension:downloads", method, details); }
      catch (error) {
        if (closed || attempt >= 7 || !String(error.message).includes("No handler registered for 'chatnpd:extension:downloads'")) throw error;
        await new Promise((resolve, reject) => { const cancel = () => { clearTimeout(timer); waits.delete(cancel); reject(Error("Extension download context closed")); };
          const timer = setTimeout(() => { waits.delete(cancel); resolve(); }, 25 * (attempt + 1)); waits.add(cancel); });
      }
    }
  }
  contextBridge.exposeInMainWorld("__chatnpdExtensionDownloads", { call: request, observe: callback => { observer = callback; } });
  ipcRenderer.on("chatnpd:extension:downloads:event", (_event, event) => { if (!closed) observer?.(event); });
  contextBridge.executeInMainWorld({ func: () => {
    const bridge = globalThis.__chatnpdExtensionDownloads, runtime = chrome.runtime;
    if (chrome.downloads?.download && chrome.downloads?.search && chrome.downloads?.erase && chrome.downloads?.removeFile && chrome.downloads?.open && chrome.downloads?.getFileIcon) return;
    const created = new Set(), changed = new Set(), erased = new Set();
    function event(listeners) { return { addListener(listener) { if (typeof listener !== "function") throw TypeError("Download listener must be a function"); listeners.add(listener); },
      removeListener: listener => listeners.delete(listener), hasListener: listener => listeners.has(listener), hasListeners: () => listeners.size > 0 }; }
    function finish(promise, callback) {
      if (callback === undefined) return promise;
      if (typeof callback !== "function") throw TypeError("Download callback must be a function");
      promise.then(value => callback(value), error => {
        const old = Object.getOwnPropertyDescriptor(runtime, "lastError");
        try { Object.defineProperty(runtime, "lastError", { configurable: true, value: { message: error.message } }); callback(); }
        finally { if (old) Object.defineProperty(runtime, "lastError", old); else delete runtime.lastError; }
      });
    }
    const api = chrome.downloads ?? {};
    for (const method of ["download", "search", "cancel", "pause", "resume", "erase", "removeFile", "open"]) api[method] = (details, callback) => {
      if (callback !== undefined && typeof callback !== "function") throw TypeError("Download callback must be a function");
      return finish(Promise.resolve().then(() => bridge.call(method, details)), callback);
    };
    api.getFileIcon = (id, options, callback) => {
      if (typeof options === "function") { if (callback !== undefined) throw TypeError("Invalid file icon arguments"); callback = options; options = undefined; }
      if (callback !== undefined && typeof callback !== "function") throw TypeError("Download callback must be a function");
      return finish(Promise.resolve().then(() => bridge.call("getFileIcon", { id, options })), callback);
    };
    api.onCreated = event(created); api.onChanged = event(changed); api.onErased = event(erased); chrome.downloads = api;
    bridge.observe(message => { const listeners = message?.type === "created" ? created : message?.type === "changed" ? changed : message?.type === "erased" ? erased : [];
      for (const listener of [...listeners]) { try { listener(message.value); } catch (error) { console.error("Extension download event failed", error); } } });
    bridge.call("subscribe", {}).catch(() => {});
  } });
}
