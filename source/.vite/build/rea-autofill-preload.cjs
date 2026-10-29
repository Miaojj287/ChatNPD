"use strict";
const { contextBridge, ipcRenderer } = require("electron");
if (process.isMainFrame && location.protocol === "chatnpd-autofill:" && location.host === "manager" && ["/passwords", "/addresses"].includes(location.pathname)) {
  contextBridge.exposeInMainWorld("autofillManager", { request: request => ipcRenderer.invoke("chatnpd:browser:autofill", request),
    locale: () => navigator.language, darkMode: () => matchMedia("(prefers-color-scheme: dark)").matches });
}
