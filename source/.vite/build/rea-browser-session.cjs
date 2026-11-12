"use strict";

// The fixed original BrowserSessionConfig creates this partition with browser
// permission handling and browser policies. Its native session options are
// immutable: early compatibility modules must use that same contract.
function install(electron) {
  let native;
  try {
    const prototype = process._linkedBinding("electron_browser_session").Session?.prototype;
    native = typeof Object.getOwnPropertyDescriptor(prototype ?? {}, "browserProfileImporter")?.get === "function";
  } catch { native = false; }
  if (!native) return { supported: false, dispose() {} };
  const api = electron.session, original = api.fromPartition;
  const wrapper = function (partition, options) {
    if (partition === "persist:codex-browser-app") {
      const configured = { permissionHandling: "browser", enableBrowserPolicies: true, ...options };
      return Reflect.apply(original, this, [partition, configured]);
    }
    return Reflect.apply(original, this, arguments);
  };
  api.fromPartition = wrapper;
  return { supported: true, dispose() { if (api.fromPartition === wrapper) api.fromPartition = original; } };
}
module.exports = { install };
