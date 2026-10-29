"use strict";
const fs = require("node:fs"), path = require("node:path");
const { createStore } = require("./rea-autofill-store.cjs"), { ownCleanup, isClosing } = require("./rea-native-lifetime.cjs");
const { namespacePaths, createLazySafeStorage, legacyStorageState } = require("./rea-storage-namespace.cjs");
const SCHEME = "chatnpd-autofill", BASE = `${SCHEME}://manager/`, CHANNEL = "chatnpd:browser:autofill";
const PARTITIONS = { passwords: "persist:codex-password-manager-settings", addresses: "persist:codex-contact-info-settings" };
function route(value) { try { const u = new URL(value); return u.protocol === SCHEME + ":" && u.host === "manager" && !u.search && !u.hash && ["/passwords", "/addresses"].includes(u.pathname) ? u.pathname.slice(1) : null; } catch { return null; } }
function sessionFor(electron, params) {
  const kind = route(params.src);
  return kind && params.partition === PARTITIONS[kind] ? electron.session.fromPartition(PARTITIONS[kind]) : null;
}
function install(electron, home, { authentication = require("./rea-autofill-auth.cjs").createAuthentication() } = {}) {
  const { app, session, ipcMain, clipboard, dialog, BrowserWindow } = electron;
  const storagePaths = namespacePaths({ dataRoot: path.dirname(home), codexHome: home });
  const safeStorage = createLazySafeStorage(electron, { expectedSessionData: storagePaths.sessionData });
  const withMigration = value => ({ ...value, ...legacyStorageState(storagePaths) });
  let store; const sessions = new Map(), origins = new Set();
  const getStore = () => store ??= createStore({ file: storagePaths.vault, safeStorage });
  require("./rea-autofill-form.cjs").install(electron, { getStore });
  require("./rea-password-fill.cjs").install(electron, { getStore, authentication });
  require("./rea-password-lifecycle.cjs").install(electron, { getStore });
  electron.protocol.registerSchemesAsPrivileged([{ scheme: SCHEME, privileges: { standard: true, secure: true, supportFetchAPI: true } }]);
  function patchSession(s) {
    const kind = Object.keys(PARTITIONS).find(k => s === session.fromPartition(PARTITIONS[k]));
    if (!kind || sessions.has(s)) return;
    sessions.set(s, kind); s.registerPreloadScript({ type: "frame", filePath: path.join(__dirname, "rea-autofill-preload.cjs") });
    s.protocol.handle(SCHEME, request => {
      const u = new URL(request.url), name = u.pathname === "/manager.js" ? "manager.js" : u.pathname === "/manager.css" ? "manager.css" : ["/passwords", "/addresses"].includes(u.pathname) ? "index.html" : null;
      if (u.host !== "manager" || u.search || u.hash || request.method !== "GET" || !name || name === "index.html" && route(u.href) !== kind) return new Response("Not found", { status: 404 });
      return new Response(fs.readFileSync(path.join(__dirname, "autofill-manager", name)), { headers: {
        "content-type": (name.endsWith(".js") ? "text/javascript" : name.endsWith(".css") ? "text/css" : "text/html") + ";charset=utf-8",
        "cache-control": "no-store", "content-security-policy": "default-src 'none';script-src 'self';style-src 'self';img-src data:;base-uri 'none';form-action 'none';frame-src 'none'",
      } });
    });
  }
  function patchContents(contents) {
    if (!sessions.has(contents.session)) return;
    origins.add(contents); contents.once("destroyed", () => origins.delete(contents));
    contents.setWindowOpenHandler(() => ({ action: "deny" }));
    contents.on("will-navigate", (event, url) => { if (route(url) !== sessions.get(contents.session)) event.preventDefault(); });
  }
  function owner(event) {
    const frame = event.senderFrame, kind = frame && route(frame.url), contents = event.sender;
    if (isClosing() || contents.isDestroyed() || !frame || frame.parent != null || frame !== contents.mainFrame ||
        !origins.has(contents) || !kind || sessions.get(contents.session) !== kind) throw Error("管理器页面已关闭或变更");
    return { frame, contents, kind, url: frame.url };
  }
  function current(bound) { return !isClosing() && !bound.contents.isDestroyed() && bound.contents.mainFrame === bound.frame && bound.frame.url === bound.url; }
  ipcMain.handle(CHANNEL, async (event, request) => {
    const bound = owner(event), kind = bound.kind === "passwords" ? "password" : "contact";
    if (!request || typeof request !== "object" || !["list", "save", "remove", "reveal", "copy"].includes(request.type)) throw Error("操作无效");
    const action = { ...request, kind };
    if (request.type === "list") {
      const result = await getStore().list();
      const canAuthenticate = kind === "password" ? await authentication.available().catch(() => false) : false;
      if (!current(bound)) throw Error("页面已变化，请重新打开管理器");
      return withMigration({ ...result, records: result.records.filter(r => r.kind === kind), canAuthenticate });
    }
    if (request.type === "save") {
      const result = await getStore().save(action); if (!current(bound)) throw Error("记录已保存；页面已变化，请重新打开管理器");
      return withMigration({ ...result, records: result.records.filter(r => r.kind === kind) });
    }
    if (request.type === "remove") {
      const metadata = await getStore().list(), record = metadata.records.find(r => r.id === request.id && r.kind === kind);
      if (!record || request.revision !== metadata.revision || !current(bound)) throw Error("记录已变化，请刷新后重试");
      const parent = BrowserWindow.fromWebContents(bound.contents.hostWebContents ?? bound.contents);
      const options = { type: "question", title: kind === "password" ? "删除密码" : "删除联系信息", message: kind === "password" ? `删除 ${new URL(record.website).host} 的密码记录？` : `删除 ${record.fullName || record.company || record.email || "这条联系信息"}？`,
        buttons: ["取消", "删除"], defaultId: 0, cancelId: 0, noLink: true };
      const answer = parent ? await dialog.showMessageBox(parent, options) : await dialog.showMessageBox(options);
      if (!current(bound)) throw Error("页面已变化，未删除记录");
      if (answer.response !== 1) return withMigration({ ...metadata, records: metadata.records.filter(r => r.kind === kind), cancelled: true });
      const result = await getStore().remove(action); return withMigration({ ...result, records: result.records.filter(r => r.kind === kind) });
    }
    if (kind !== "password") throw Error("操作无效");
    if (!await authentication.available()) throw Error("此设备目前无法完成系统身份验证；密码仍加密保存，查看和复制暂不可用");
    if (!current(bound)) throw Error("页面已变化，未显示密码");
    await authentication.authenticate(bound.contents);
    if (!current(bound)) throw Error("页面已变化，未显示密码");
    const password = await getStore().secret(action);
    if (!current(bound)) throw Error("页面已变化，未显示密码");
    if (request.type === "copy") { clipboard.writeText(password); return { copied: true }; }
    return { password };
  });
  app.on("session-created", patchSession); app.on("web-contents-created", (_event, contents) => { patchSession(contents.session); patchContents(contents); });
  app.whenReady().then(() => { for (const partition of Object.values(PARTITIONS)) patchSession(session.fromPartition(partition)); for (const contents of electron.webContents.getAllWebContents()) patchContents(contents); });
  ownCleanup(() => { store?.dispose(); safeStorage.dispose(); authentication.dispose(); for (const s of sessions.keys()) s.protocol.unhandle(SCHEME); sessions.clear(); origins.clear(); ipcMain.removeHandler(CHANNEL); });
}
module.exports = { install, route, sessionFor, BASE };
