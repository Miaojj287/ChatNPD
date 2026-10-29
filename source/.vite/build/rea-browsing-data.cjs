"use strict";

const PARTITION = "persist:codex-browser-app";
const WEBSITE = ["fileSystems", "indexedDB", "localStorage", "webSQL", "serviceWorkers", "backgroundFetch"];
const NATIVE = new Set(["cache", "cookies", "downloads", ...WEBSITE]);
let permissionReset = null;

function setPermissionReset(handler) { permissionReset = handler; }
function normalize(options = {}) {
  if (options == null || typeof options !== "object" || Array.isArray(options)) throw new TypeError("清理选项无效");
  if (options.dataTypes != null && (!Array.isArray(options.dataTypes) || options.dataTypes.some(t => typeof t !== "string"))) throw new TypeError("清理数据类型无效");
  if (![undefined, null, "allTime", "lastHour", "lastDay", "lastWeek", "lastMonth"].includes(options.timeRange)) throw new TypeError("清理时间范围无效");
  const validOrigin = value => {
    try { const url = new URL(value); return ["http:", "https:"].includes(url.protocol) && url.origin === value; } catch { return false; }
  };
  if (options.origins != null && (!Array.isArray(options.origins) || options.origins.some(v => !validOrigin(v))) ||
      options.excludeOrigins != null && (!Array.isArray(options.excludeOrigins) || options.excludeOrigins.some(v => !validOrigin(v))) ||
      options.origins && options.excludeOrigins) throw new TypeError("网站清理范围无效");
  const selected = options.dataTypes ?? [...NATIVE, "siteSettings"];
  const expanded = [...new Set(selected.flatMap(type => type === "siteData" ? WEBSITE : [type]))];
  if (expanded.some(type => !NATIVE.has(type) && !["siteSettings", "history"].includes(type))) throw Error("当前宿主不支持所选数据类型的清理");
  if (options.timeRange != null && options.timeRange !== "allTime" && expanded.some(t => !["history", "downloads", "siteSettings"].includes(t))) {
    throw Error("当前宿主不支持按时间清理网站数据或缓存；请改选所有时间，或在网站信息中仅清理指定网站");
  }
  const range = options.timeRange != null && options.timeRange !== "allTime"
    ? require("./rea-browser-history.cjs").interval(options.timeRange) : null;
  return { selected, expanded, range };
}
function install(electron) {
  const installed = new WeakSet();
  function patch(session) {
    if (installed.has(session) || session !== electron.session.fromPartition(PARTITION)) return;
    installed.add(session);
    const original = session.clearData.bind(session);
    session.clearData = async options => {
      const { expanded, range } = normalize(options);
      if (expanded.includes("siteSettings") && !permissionReset) throw Error("网站权限服务尚未就绪");
      // Complete validation happens before the first irreversible native call.
      const nativeTypes = expanded.filter(type => NATIVE.has(type) && type !== "downloads");
      const nativeOptions = { ...options, dataTypes: nativeTypes };
      delete nativeOptions.timeRange;
      if (nativeTypes.length) await original(nativeOptions);
      if (expanded.includes("siteSettings")) {
        permissionReset(options?.origins, options?.excludeOrigins, range);
      }
    };
  }
  electron.app.on("session-created", patch);
  electron.app.whenReady().then(() => patch(electron.session.fromPartition(PARTITION)));
}
module.exports = { install, normalize, setPermissionReset };
