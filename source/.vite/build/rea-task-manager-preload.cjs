"use strict";
const { contextBridge, ipcRenderer } = require("electron");
if (process.isMainFrame && location.href === "chatnpd-task-manager://manager/") {
  contextBridge.exposeInMainWorld("taskManager", { request: value => ipcRenderer.invoke("chatnpd:task-manager", value) });
}
