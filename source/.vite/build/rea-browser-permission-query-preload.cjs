"use strict";
const { contextBridge, ipcRenderer } = require("electron");
if (/^https?:$/.test(location.protocol)) {
  let listener;
  contextBridge.exposeInMainWorld("__chatnpdPermissionQuery", {
    query: name => ipcRenderer.invoke("chatnpd:browser:permission-query", name),
    observe: callback => {
      if (listener) ipcRenderer.removeListener("chatnpd:browser:permission-changed", listener);
      listener = () => callback();
      ipcRenderer.on("chatnpd:browser:permission-changed", listener);
    },
  });
  contextBridge.executeInMainWorld({ func: () => {
    const permissions = navigator.permissions;
    if (!permissions?.query) return;
    const query = permissions.query.bind(permissions), bridge = globalThis.__chatnpdPermissionQuery;
    const supported = new Set(["camera", "microphone", "geolocation", "notifications"]), records = new Set();
    let closed = false;
    function policyAllows(name) {
      if (!isSecureContext) return false;
      const policy = document.permissionsPolicy ?? document.featurePolicy;
      return name === "notifications" || !policy || policy.allowsFeature(name);
    }
    async function state(name) {
      if (!policyAllows(name)) return "denied";
      return bridge.query(name);
    }
    async function refresh(record) {
      const status = record.ref.deref();
      if (!status || closed) { records.delete(record); return; }
      const sequence = ++record.sequence;
      try {
        const next = await state(record.name);
        if (closed || sequence !== record.sequence || next === record.state) return;
        record.state = next;
        status.dispatchEvent(new Event("change"));
      } catch { /* Navigation may detach the permission observer's frame. */ }
    }
    permissions.query = async descriptor => {
      // Chromium validates descriptors and returns a genuine PermissionStatus.
      // The local broker supplies its three-state decision for supported names.
      const status = await query(descriptor), name = descriptor?.name;
      if (!supported.has(name) || closed) return status;
      const record = { ref: new WeakRef(status), name, state: await state(name), sequence: 0 };
      Object.defineProperty(status, "state", { configurable: true, enumerable: true, get: () => record.state });
      status.addEventListener("change", event => {
        if (event.isTrusted) { event.stopImmediatePropagation(); refresh(record); }
      }, true);
      records.add(record);
      return status;
    };
    bridge.observe(() => { for (const record of records) refresh(record); });
    window.addEventListener("pagehide", event => { closed = true; if (!event.persisted) records.clear(); });
    window.addEventListener("pageshow", event => {
      if (event.persisted) { closed = false; for (const record of records) refresh(record); }
    });
  } });
}
