"use strict";
const { contextBridge, ipcRenderer } = require("electron");
const owner = contextBridge.executeInMainWorld({ func: () => ({ url: globalThis.location?.href ?? "", id: globalThis.chrome?.runtime?.id }) });
if (/^chrome-extension:\/\/[a-p]{32}\//.test(owner.url) && owner.id === new URL(owner.url).host) {
  let clickListener, closed = false;
  const retryWaits = new Set();
  const closedError = () => new Error("Extension action context closed");
  function closeRequests() {
    closed = true;
    for (const wait of [...retryWaits]) wait.cancel();
  }
  function waitForHandler(milliseconds) {
    if (closed) return Promise.reject(closedError());
    return new Promise((resolve, reject) => {
      const wait = { cancel() { clearTimeout(timer); retryWaits.delete(wait); reject(closedError()); } };
      const timer = setTimeout(() => { retryWaits.delete(wait); resolve(); }, milliseconds);
      retryWaits.add(wait);
    });
  }
  if (typeof globalThis.addEventListener === "function") {
    globalThis.addEventListener("pagehide", closeRequests);
    globalThis.addEventListener("pageshow", event => { if (event.persisted) closed = false; });
  }
  if (typeof process !== "undefined" && typeof process.once === "function") process.once("exit", closeRequests);
  async function request(method, details) {
    // Worker preloads can run before running-status-changed binds worker.ipc.
    // Missing handlers prove no operation ran. Never replay other failures or
    // a completed invocation, and cancel unsent retries when this frame closes.
    for (let attempt = 0; ; attempt++) {
      if (closed) throw closedError();
      try { return await ipcRenderer.invoke("chatnpd:extension:action", method, details); }
      catch (error) {
        if (closed || attempt >= 7 || !String(error?.message ?? error).includes("No handler registered for 'chatnpd:extension:action'")) throw error;
        await waitForHandler(25 * (attempt + 1));
      }
    }
  }
  contextBridge.exposeInMainWorld("__chatnpdExtensionActions", {
    call: request,
    onClick: listener => { clickListener = listener; },
  });
  ipcRenderer.on("chatnpd:extension:action:click", (_event, message) => {
    Promise.resolve().then(() => clickListener?.(message.tab)).catch(error => console.error("Extension action listener failed", error))
      .finally(() => ipcRenderer.invoke("chatnpd:extension:action", "ack", { requestId: message.requestId }).catch(() => {}));
  });
  contextBridge.executeInMainWorld({ func: () => {
    const bridge = globalThis.__chatnpdExtensionActions;
    function finish(promise, callback) {
      if (typeof callback !== "function") return promise;
      promise.then(value => callback(value), error => {
        const runtime = chrome.runtime;
        const old = Object.getOwnPropertyDescriptor(runtime, "lastError");
        try {
          Object.defineProperty(runtime, "lastError", { configurable: true, value: { message: error.message } });
          callback();
        } finally {
          if (old) Object.defineProperty(runtime, "lastError", old); else delete runtime.lastError;
        }
      });
    }
    function rgba(value) {
      if (Array.isArray(value)) return value;
      if (typeof value !== "string" || value.length > 128) throw Error("Invalid badge color");
      const canvas = typeof OffscreenCanvas === "function" ? new OffscreenCanvas(1, 1) : document.createElement("canvas");
      canvas.width = canvas.height = 1;
      const ctx = canvas.getContext("2d");
      ctx.fillStyle = "#010203"; ctx.fillStyle = value; const first = ctx.fillStyle;
      ctx.fillStyle = "#040506"; ctx.fillStyle = value;
      if (first !== ctx.fillStyle) throw Error("Invalid badge color");
      ctx.fillRect(0, 0, 1, 1); return Array.from(ctx.getImageData(0, 0, 1, 1).data);
    }
    function pixels(value) {
      const image = value?.data != null ? value : Object.entries(value ?? {})
        .sort(([a], [b]) => Math.abs(Number(a) - 32) - Math.abs(Number(b) - 32))[0]?.[1];
      if (!image || image.width > 512 || image.height > 512 || image.width <= 0 || image.height <= 0) throw Error("Invalid action icon size");
      return { width: image.width, height: image.height, data: Array.from(image.data ?? []) };
    }
    const clickListeners = new Set();
    const event = { addListener(listener) {
      if (typeof listener !== "function") throw TypeError("Action listener must be a function");
      clickListeners.add(listener); bridge.call("listen", { count: clickListeners.size }).catch(() => {});
    }, removeListener(listener) {
      clickListeners.delete(listener); bridge.call("listen", { count: clickListeners.size }).catch(() => {});
    }, hasListener: listener => clickListeners.has(listener), hasListeners: () => clickListeners.size };
    bridge.onClick(async tab => {
      for (const listener of [...clickListeners]) {
        try { await listener(tab); } catch (error) { console.error("Extension action failed", error); }
      }
    });
    if (chrome.tabs) {
      chrome.tabs.query = (details, callback) => finish(bridge.call("queryTabs", details ?? {}), callback);
      chrome.tabs.get = (tabId, callback) => finish(bridge.call("getTab", { tabId }), callback);
    }
    for (const name of ["action", "browserAction", "pageAction"]) {
      const manifest = chrome.runtime.getManifest();
      if (name === "action" && !manifest.action || name === "browserAction" && !manifest.browser_action || name === "pageAction" && !manifest.page_action) continue;
      const action = chrome[name] ?? (chrome[name] = {});
      action.onClicked = event;
      for (const method of ["getTitle", "getPopup", "getBadgeText", "getBadgeBackgroundColor", "getBadgeTextColor",
        "setTitle", "setPopup", "setBadgeText", "setBadgeBackgroundColor", "setBadgeTextColor", "setIcon", "openPopup", "getUserSettings"]) {
        action[method] = (details, callback) => {
          if (typeof details === "function") { callback = details; details = {}; }
          const operation = Promise.resolve().then(() => {
            const input = { ...(details ?? {}) };
            if (["setBadgeBackgroundColor", "setBadgeTextColor"].includes(method)) input.color = rgba(input.color);
            if (method === "setIcon" && input.imageData != null) input.imageData = pixels(input.imageData);
            return bridge.call(method, input);
          });
          return finish(operation, callback);
        };
      }
      for (const method of ["enable", "disable", "show", "hide", "isEnabled"]) {
        action[method] = (tabId, callback) => {
          if (typeof tabId === "function") { callback = tabId; tabId = undefined; }
          return finish(bridge.call(method, { tabId }), callback);
        };
      }
    }
    bridge.call("ready", {}).catch(() => {});
  } });
}
