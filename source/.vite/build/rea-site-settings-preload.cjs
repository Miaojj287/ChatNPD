"use strict";
const { contextBridge, ipcRenderer } = require("electron");
if (location.protocol === "chatnpd-site-settings:" && location.host === "settings" && process.isMainFrame) {
  contextBridge.exposeInMainWorld("siteSettings", { request: value => ipcRenderer.invoke("chatnpd:browser:permissions", value) });
}
