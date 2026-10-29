"use strict";
const { contextBridge, ipcRenderer } = require("electron");
if (/^(https?:|chrome-extension:)$/.test(location.protocol)) {
  contextBridge.exposeInMainWorld("__chatnpdBrowserMedia", { report: value => ipcRenderer.send("chatnpd:browser:media-state", value) });
  contextBridge.executeInMainWorld({ func: () => {
    const tracks = new Map(), bridge = globalThis.__chatnpdBrowserMedia;
    let closed = false;
    const report = () => {
      const result = { url: location.href, camera: 0, microphone: 0, display: 0 };
      if (!closed) for (const [track, kind] of tracks) if (track.readyState === "live") result[kind]++;
      bridge.report(result);
    };
    function track(value, kind) {
      if (tracks.has(value)) return;
      tracks.set(value, kind); value.addEventListener("ended", report);
      const stop = value.stop.bind(value), clone = value.clone.bind(value);
      value.stop = () => { const result = stop(); report(); return result; };
      value.clone = () => { const result = clone(); track(result, kind); report(); return result; };
    }
    const devices = navigator.mediaDevices;
    if (devices) for (const [name, display] of [["getUserMedia", false], ["getDisplayMedia", true]]) {
      const original = devices[name]?.bind(devices); if (!original) continue;
      devices[name] = async (...args) => {
        const stream = await original(...args);
        for (const item of stream.getTracks()) track(item, display ? "display" : item.kind === "video" ? "camera" : "microphone");
        report(); return stream;
      };
    }
    const scan = () => { for (const [value] of tracks) if (value.readyState !== "live") tracks.delete(value); report(); };
    let interval = setInterval(scan, 500);
    window.addEventListener("pagehide", event => {
      closed = true; clearInterval(interval); interval = null; report();
      // A cached document keeps its wrapped media APIs. Keep the track registry
      // for that document and resume observation when Chromium restores it.
      if (!event.persisted) tracks.clear();
    });
    window.addEventListener("pageshow", event => {
      if (!event.persisted) return;
      closed = false; if (interval == null) interval = setInterval(scan, 500); scan();
    });
  } });
}
