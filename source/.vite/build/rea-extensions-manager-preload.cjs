"use strict";
const { contextBridge, ipcRenderer } = require("electron");
if (location.href === "chatnpd-extensions://manager/" && process.isMainFrame) {
  contextBridge.exposeInMainWorld("extensionManager", {
    request: request => ipcRenderer.invoke("chatnpd:extensions:manage", request),
  });
}
