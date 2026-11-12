"use strict";
// Read native class descriptors, never a session's compatibility properties.
const CAPABILITIES = "chatnpd:browser:permission-capabilities";
function hasNativePermissionContract(linkedBinding = process._linkedBinding) {
  try {
    const prototype = linkedBinding("electron_browser_session").Session?.prototype;
    return typeof prototype?.setPermissionPromptHandler === "function" &&
      typeof Object.getOwnPropertyDescriptor(prototype, "browserProfileImporter")?.get === "function" &&
      ["clearData", "searchHistory"].every(name => typeof prototype[name] === "function");
  } catch { return false; }
}
function siteSettingsRoot() { return hasNativePermissionContract() ? "chrome://settings/content" : "chatnpd-site-settings://settings/"; }
function applicationFrame(electron, event) {
  try {
    const contents = event.sender, frame = event.senderFrame, owner = contents.getOwnerBrowserWindow();
    const url = new URL(frame.url);
    return electron.app.getName() === "ChatNPD" && electron.app.isReady() && !contents.isDestroyed() &&
      electron.webContents.fromId(contents.id) === contents && contents.session === electron.session.defaultSession &&
      frame === contents.mainFrame && frame.parent == null && owner && !owner.isDestroyed() && owner.webContents === contents &&
      url.protocol === "app:" && url.hostname === "-" && ["/index.html", "/detached-window.html"].includes(url.pathname) &&
      !url.username && !url.password && !url.port;
  } catch { return false; }
}
function installCapability(electron, nativeSiteSettings) {
  const handler = (event, ...args) => {
    event.returnValue = args.length === 0 && applicationFrame(electron, event) ? { nativeSiteSettings } : null;
  };
  electron.ipcMain.on(CAPABILITIES, handler);
  return () => electron.ipcMain.removeListener(CAPABILITIES, handler);
}
module.exports = { hasNativePermissionContract, siteSettingsRoot, installCapability, applicationFrame, CAPABILITIES };
