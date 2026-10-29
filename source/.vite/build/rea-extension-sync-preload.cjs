"use strict";
const { contextBridge, ipcRenderer } = require("electron");
const owner = contextBridge.executeInMainWorld({ func: () => ({ url: globalThis.location?.href ?? "", id: globalThis.chrome?.runtime?.id, storage: !!globalThis.chrome?.storage }) });
if (/^chrome-extension:\/\/[a-p]{32}\//.test(owner.url) && owner.id === new URL(owner.url).host && owner.storage) {
  let listener;
  async function request(method, args, trusted) {
    // A native extension worker can execute its preload immediately before the
    // main process receives running-status-changed and binds worker.ipc.
    // Missing-handler errors prove that no mutation ran, so only that failure
    // is safe to retry during the bounded startup registration window.
    for (let attempt = 0; ; attempt++) {
      try { return await ipcRenderer.invoke("chatnpd:extension:sync", method, args, trusted); }
      catch (error) {
        if (attempt >= 7 || !error.message.includes("No handler registered for 'chatnpd:extension:sync'")) throw error;
        await new Promise(resolve => setTimeout(resolve, 25 * (attempt + 1)));
      }
    }
  }
  contextBridge.exposeInMainWorld("__chatnpdExtensionSyncStore", {
    call: (method, args) => request(method, args, true),
    forward: (method, args, trusted) => request(method, args, trusted),
    observe: callback => { listener = callback; },
  });
  ipcRenderer.on("chatnpd:extension:sync:changed", (_event, message) => listener?.(message));
  // Sandboxed preloads cannot require arbitrary source files.
  contextBridge.executeInMainWorld({ func: function installSyncApi() {
  const runtime = globalThis.chrome?.runtime, storage = globalThis.chrome?.storage;
  if (!runtime?.id || !storage || storage.sync?.__chatnpdSyncInstalled) return;
  const id = runtime.id, bridge = globalThis.__chatnpdExtensionSyncStore;
  const channel = "__chatnpd_sync_storage_v1", listeners = new Set(), areaListeners = new Set();
  const nativeEvent = storage.onChanged, nativeMessage = runtime.onMessage;
  const rawAdd = nativeMessage.addListener.bind(nativeMessage), rawRemove = nativeMessage.removeListener.bind(nativeMessage);
  const rawHas = nativeMessage.hasListener.bind(nativeMessage), listenerWrappers = new Map();
  const send = runtime.sendMessage.bind(runtime); let revision = -1;
  function event(set) { return { addListener(listener) { if (typeof listener !== "function") throw TypeError("Listener must be a function"); set.add(listener); },
    removeListener(listener) { set.delete(listener); }, hasListener(listener) { return set.has(listener); }, hasListeners() { return set.size > 0; } }; }
  function emit(message) {
    if (!message || !Number.isSafeInteger(message.revision) || message.revision <= revision) return;
    revision = message.revision;
    for (const [set, args] of [[listeners, [message.changes, "sync"]], [areaListeners, [message.changes]]]) for (const listener of [...set]) {
      try { listener(...args); } catch (error) { console.error("Extension storage listener failed", error); }
    }
  }
  nativeEvent.addListener((changes, area) => { if (area !== "sync") for (const listener of [...listeners]) { try { listener(changes, area); } catch (error) { console.error("Extension storage listener failed", error); } } });
  storage.onChanged = event(listeners);
  function finish(promise, callback) {
    if (callback === undefined) return promise;
    if (typeof callback !== "function") throw TypeError("Storage callback must be a function");
    promise.then(value => callback(value), error => {
      const old = Object.getOwnPropertyDescriptor(runtime, "lastError");
      try { Object.defineProperty(runtime, "lastError", { configurable: true, value: { message: error.message } }); callback(); }
      finally { if (old) Object.defineProperty(runtime, "lastError", old); else delete runtime.lastError; }
    });
  }
  function serialize(value) {
    const seen = new WeakSet();
    function convert(input) {
      if (input === undefined) return null;
      if (input === null || typeof input === "string" || typeof input === "boolean") return input;
      if (typeof input === "number") return Number.isFinite(input) ? input : null;
      if (typeof input === "bigint" || typeof input === "symbol") throw TypeError("Storage value is not serializable");
      if (input instanceof Date || input instanceof RegExp) return String(input);
      if (typeof input === "function") return {};
      if (seen.has(input)) throw TypeError("Storage value is not serializable"); seen.add(input);
      const output = Array.isArray(input) ? input.map(convert) : Object.fromEntries(Object.keys(input).map(key => [key, convert(input[key])]));
      seen.delete(input); return output;
    }
    return convert(value);
  }
  async function transport(method, args) {
    const input = args.map(serialize);
    if (bridge) return bridge.call(method, input);
    const response = await send({ [channel]: true, operation: "request", method, args: input });
    if (!response || typeof response.ok !== "boolean") throw Error("Extension sync storage service is unavailable");
    if (!response.ok) throw Error(response.error); return response.value;
  }
  const area = {};
  for (const [key, value] of Object.entries({ QUOTA_BYTES: 102400, QUOTA_BYTES_PER_ITEM: 8192, MAX_ITEMS: 512,
    MAX_WRITE_OPERATIONS_PER_MINUTE: 120, MAX_WRITE_OPERATIONS_PER_HOUR: 1800, MAX_SUSTAINED_WRITE_OPERATIONS_PER_MINUTE: 1000000 })) area[key] = value;
  for (const method of ["get", "getBytesInUse", "getKeys", "set", "remove", "clear", "setAccessLevel"]) area[method] = (...args) => {
    let callback; if (typeof args.at(-1) === "function") callback = args.pop();
    return finish(Promise.resolve().then(() => transport(method, args)), callback);
  };
  area.onChanged = event(areaListeners); Object.defineProperty(area, "__chatnpdSyncInstalled", { value: true }); storage.sync = area;
  async function broadcast(message) {
    if (message.accessLevel === "TRUSTED_CONTEXTS") return;
    try { const tabs = await chrome.tabs.query({}); await Promise.allSettled(tabs.map(tab => chrome.tabs.sendMessage(tab.id, { [channel]: true, operation: "change", message }))); }
    catch { /* Closed pages have no content-script receiver. */ }
  }
  const isWorker = bridge && typeof document === "undefined";
  rawAdd((message, sender, reply) => {
    if (message?.[channel] !== true || sender.id !== id) return;
    if (message.operation === "request" && bridge) {
      const trusted = typeof sender.url === "string" && sender.url.startsWith("chrome-extension://" + id + "/");
      bridge.forward(message.method, message.args, trusted).then(value => reply({ ok: true, value }), error => reply({ ok: false, error: error.message })); return true;
    }
    if (message.operation === "change") {
      const trusted = typeof sender.url === "string" && sender.url.startsWith("chrome-extension://" + id + "/");
      if (!trusted) return;
      emit(message.message); if (isWorker) broadcast(message.message);
    }
  });
  // Generated protocol messages must not enter the extension's authored handlers.
  nativeMessage.addListener = listener => {
    if (typeof listener !== "function") throw TypeError("Listener must be a function");
    if (!listenerWrappers.has(listener)) { const wrapped = (message, sender, reply) => message?.[channel] === true ? undefined : listener(message, sender, reply); listenerWrappers.set(listener, wrapped); rawAdd(wrapped); }
  };
  nativeMessage.removeListener = listener => { const wrapped = listenerWrappers.get(listener); if (wrapped) { rawRemove(wrapped); listenerWrappers.delete(listener); } else rawRemove(listener); };
  nativeMessage.hasListener = listener => rawHas(listenerWrappers.get(listener) ?? listener);
  if (bridge) {
    bridge.observe(message => {
      emit(message);
      if (isWorker) broadcast(message);
      else send({ [channel]: true, operation: "change", message }).catch(() => {});
    });
    bridge.call("subscribe", []).catch(() => {});
  }
} });
}
