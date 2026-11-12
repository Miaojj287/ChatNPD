"use strict";
const fs = require("node:fs"), path = require("node:path");
const { createStore } = require("./rea-autofill-store.cjs"), { ownCleanup, isClosing } = require("./rea-native-lifetime.cjs");
const { namespacePaths, createLazySafeStorage, legacyStorageState } = require("./rea-storage-namespace.cjs");
const SCHEME = "chatnpd-autofill", BASE = `${SCHEME}://manager/`, CHANNEL = "chatnpd:browser:autofill";
const PARTITIONS = { passwords: "persist:codex-password-manager-settings", addresses: "persist:codex-contact-info-settings" };
function route(value) { try { const u = new URL(value); return u.protocol === SCHEME + ":" && u.host === "manager" && !u.search && !u.hash && ["/passwords", "/addresses"].includes(u.pathname) ? u.pathname.slice(1) : null; } catch { return null; } }
function sessionFor(electron, params, { owner = null, profileId = null } = {}) {
  const kind = route(params.src); if (!kind) return null;
  const profiles = require("./rea-browser-profiles.cjs");
  const id = profileId ?? profiles.profileIdForContents(owner) ?? "default";
  profiles.getProfile(id);
  const partition = id === "default" ? PARTITIONS[kind] : PARTITIONS[kind] + "-" + id;
  if (params.partition !== PARTITIONS[kind] && params.partition !== partition) return null;
  return profiles.registerProfileSession(electron.session.fromPartition(partition), id, { kind });
}
function install(electron, home, { authentication = require("./rea-autofill-auth.cjs").createAuthentication() } = {}) {
  const { app, session, ipcMain, clipboard, dialog, BrowserWindow } = electron;
  const storagePaths = namespacePaths({ dataRoot: path.dirname(home), codexHome: home });
  const safeStorage = createLazySafeStorage(electron, { expectedSessionData: storagePaths.sessionData });
  const profiles = require("./rea-browser-profiles.cjs");
  const withMigration = (value, paths) => { const legacy = legacyStorageState(paths); return { ...value, ...legacy,
    legacyMigrationRequired: legacy.legacyVaultPresent && value.legacyImported !== true,
    legacyRecordsAvailable: value.legacyImported === true }; };
  const stores = new Map(), sessions = new Map(), sessionProfiles = new Map(), origins = new Set(), migrations = new Map();
  function pathsFor(owner) {
    const s = owner?.session ?? owner, id = profiles.profileIdForSession(s);
    if (!id) throw Error("此页面不属于浏览器资料");
    profiles.getProfile(id);
    if (id === "default") return storagePaths;
    const dataHome = profiles.dataHomeForSession(s, home);
    return { ...storagePaths, vault: path.join(dataHome, "browser-autofill", "vault-chatnpd.json"),
      legacyVault: path.join(dataHome, "browser-autofill", "vault.json") };
  }
  const getStore = owner => {
    const paths = pathsFor(owner); let store = stores.get(paths.vault);
    if (!store) {
      store = createStore({ file: paths.vault, legacyFile: paths.legacyVault, safeStorage }); stores.set(paths.vault, store);
      const session = owner?.session ?? owner, id = profiles.profileIdForSession(session);
      require("./rea-profile-service-lifecycle.cjs").registerProfileCleanup(session, () => {
        store.dispose(); stores.delete(paths.vault);
        for (const [contents, active] of migrations) if (active.profileId === id) { active.controller.abort(); migrations.delete(contents); }
      });
    }
    return store;
  };
  require("./rea-autofill-form.cjs").install(electron, { getStore });
  require("./rea-password-fill.cjs").install(electron, { getStore, authentication });
  require("./rea-password-lifecycle.cjs").install(electron, { getStore });
  electron.protocol.registerSchemesAsPrivileged([{ scheme: SCHEME, privileges: { standard: true, secure: true, supportFetchAPI: true } }]);
  function patchSession(s) {
    const id = profiles.profileIdForSession(s);
    const basename = path.basename(s.getStoragePath?.() ?? s.storagePath ?? "");
    const kind = id && Object.keys(PARTITIONS).find(k => basename === PARTITIONS[k].slice(8) + (id === "default" ? "" : "-" + id));
    if (!kind || sessions.has(s)) return;
    profiles.registerProfileSession(s, id, { kind });
    sessions.set(s, kind); sessionProfiles.set(s, id); s.registerPreloadScript({ type: "frame", filePath: path.join(__dirname, "rea-autofill-preload.cjs") });
    s.protocol.handle(SCHEME, request => {
      const u = new URL(request.url), name = u.pathname === "/manager.js" ? "manager.js" : u.pathname === "/manager.css" ? "manager.css" : ["/passwords", "/addresses"].includes(u.pathname) ? "index.html" : null;
      if (u.host !== "manager" || u.search || u.hash || request.method !== "GET" || !name || name === "index.html" && route(u.href) !== kind) return new Response("Not found", { status: 404 });
      return new Response(fs.readFileSync(path.join(__dirname, "autofill-manager", name)), { headers: {
        "content-type": (name.endsWith(".js") ? "text/javascript" : name.endsWith(".css") ? "text/css" : "text/html") + ";charset=utf-8",
        "cache-control": "no-store", "content-security-policy": "default-src 'none';script-src 'self';style-src 'self';img-src data:;base-uri 'none';form-action 'none';frame-src 'none'",
      } });
    });
    require("./rea-profile-service-lifecycle.cjs").registerProfileCleanup(s, () => {
      sessions.delete(s); sessionProfiles.delete(s); s.protocol.unhandle(SCHEME);
      for (const contents of origins) if (contents.session === s) origins.delete(contents);
      for (const [contents, active] of migrations) if (contents.session === s) { active.controller.abort(); migrations.delete(contents); }
    });
  }
  function patchContents(contents) {
    if (!sessions.has(contents.session) || origins.has(contents)) return;
    origins.add(contents); contents.once("destroyed", () => origins.delete(contents));
    contents.setWindowOpenHandler(() => ({ action: "deny" }));
    contents.on("will-navigate", (event, url) => { if (route(url) !== sessions.get(contents.session)) event.preventDefault(); });
  }
  function owner(event) {
    const frame = event.senderFrame, kind = frame && route(frame.url), contents = event.sender;
    if (isClosing() || contents.isDestroyed() || !frame || frame.parent != null || frame !== contents.mainFrame ||
        !origins.has(contents) || !kind || sessions.get(contents.session) !== kind) throw Error("管理器页面已关闭或变更");
    return { frame, contents, kind, profileId: sessionProfiles.get(contents.session), url: frame.url };
  }
  function current(bound) {
    try {
      profiles.getProfile(bound.profileId);
      return !isClosing() && !bound.contents.isDestroyed() && bound.contents.mainFrame === bound.frame && bound.frame.url === bound.url &&
        origins.has(bound.contents) && sessions.get(bound.contents.session) === bound.kind && profiles.profileIdForSession(bound.contents.session) === bound.profileId;
    } catch { return false; }
  }
  ipcMain.handle(CHANNEL, async (event, request) => {
    const bound = owner(event), kind = bound.kind === "passwords" ? "password" : "contact";
    const recordPaths = pathsFor(bound.contents), store = getStore(bound.contents);
    if (!request || typeof request !== "object" || !["list", "save", "remove", "reveal", "copy", "importLegacy", "cancelLegacyImport"].includes(request.type)) throw Error("操作无效");
    const action = { ...request, kind };
    if (request.type === "cancelLegacyImport") {
      const active = migrations.get(bound.contents);
      if (!active || active.requestId !== request.requestId || active.frame !== bound.frame) return { cancelled: false };
      if (active.committed) return { cancelled: false, completed: true };
      active.controller.abort(); return { cancelled: true };
    }
    if (request.type === "importLegacy") {
      if (request.allRecords !== true || typeof request.requestId !== "string" || !/^[0-9a-f-]{36}$/i.test(request.requestId) ||
          !Number.isSafeInteger(request.revision) || migrations.has(bound.contents)) throw Error("旧记录迁入请求无效或正在进行");
      if (!legacyStorageState(recordPaths).legacyVaultPresent) throw Error("本机没有可迁入的旧记录");
      const active = { requestId: request.requestId, frame: bound.frame, profileId: bound.profileId, controller: new AbortController(), committed: false };
      migrations.set(bound.contents, active);
      const valid = () => current(bound) && migrations.get(bound.contents) === active && !active.controller.signal.aborted;
      try {
        if (!await authentication.available()) throw Error("此设备目前无法完成系统身份验证，未迁入旧记录");
        if (!valid()) throw Error("旧记录迁入已取消，未保存记录");
        await authentication.authenticate(bound.contents, active.controller.signal);
        if (!valid()) throw Error("旧记录迁入已取消，未保存记录");
        const result = await store.importLegacy({ source: recordPaths.legacyVault, expectedRevision: request.revision }, valid, () => { active.committed = true; });
        if (!current(bound)) throw Error("旧记录已迁入；页面已变化，请重新打开管理器");
        return withMigration({ ...result, records: result.records.filter(row => row.kind === kind) }, recordPaths);
      } catch (error) {
        if (active.controller.signal.aborted && !active.committed) throw Error("旧记录迁入已取消，未保存记录");
        throw error;
      } finally { if (migrations.get(bound.contents) === active) migrations.delete(bound.contents); }
    }
    if (request.type === "list") {
      const result = await store.list();
      const canAuthenticate = kind === "password" ? await authentication.available().catch(() => false) : false;
      if (!current(bound)) throw Error("页面已变化，请重新打开管理器");
      return withMigration({ ...result, records: result.records.filter(r => r.kind === kind), canAuthenticate }, recordPaths);
    }
    if (request.type === "save") {
      const result = await store.save(action); if (!current(bound)) throw Error("记录已保存；页面已变化，请重新打开管理器");
      return withMigration({ ...result, records: result.records.filter(r => r.kind === kind) }, recordPaths);
    }
    if (request.type === "remove") {
      const metadata = await store.list(), record = metadata.records.find(r => r.id === request.id && r.kind === kind);
      if (!record || request.revision !== metadata.revision || !current(bound)) throw Error("记录已变化，请刷新后重试");
      const parent = BrowserWindow.fromWebContents(bound.contents.hostWebContents ?? bound.contents);
      const options = { type: "question", title: kind === "password" ? "删除密码" : "删除联系信息", message: kind === "password" ? `删除 ${new URL(record.website).host} 的密码记录？` : `删除 ${record.fullName || record.company || record.email || "这条联系信息"}？`,
        buttons: ["取消", "删除"], defaultId: 0, cancelId: 0, noLink: true };
      const answer = parent ? await dialog.showMessageBox(parent, options) : await dialog.showMessageBox(options);
      if (!current(bound)) throw Error("页面已变化，未删除记录");
      if (answer.response !== 1) return withMigration({ ...metadata, records: metadata.records.filter(r => r.kind === kind), cancelled: true }, recordPaths);
      const result = await store.remove(action); return withMigration({ ...result, records: result.records.filter(r => r.kind === kind) }, recordPaths);
    }
    if (kind !== "password") throw Error("操作无效");
    if (!await authentication.available()) throw Error("此设备目前无法完成系统身份验证；密码仍加密保存，查看和复制暂不可用");
    if (!current(bound)) throw Error("页面已变化，未显示密码");
    await authentication.authenticate(bound.contents);
    if (!current(bound)) throw Error("页面已变化，未显示密码");
    const password = await store.secret(action);
    if (!current(bound)) throw Error("页面已变化，未显示密码");
    if (request.type === "copy") { clipboard.writeText(password); return { copied: true }; }
    return { password };
  });
  app.on("session-created", patchSession); app.on("web-contents-created", (_event, contents) => { patchSession(contents.session); patchContents(contents); });
  app.whenReady().then(() => { for (const partition of Object.values(PARTITIONS)) patchSession(session.fromPartition(partition)); for (const contents of electron.webContents.getAllWebContents()) patchContents(contents); });
  ownCleanup(() => { for (const active of migrations.values()) active.controller.abort(); migrations.clear(); for (const store of stores.values()) store.dispose(); stores.clear(); safeStorage.dispose(); authentication.dispose(); for (const s of sessions.keys()) s.protocol.unhandle(SCHEME); sessions.clear(); sessionProfiles.clear(); origins.clear(); ipcMain.removeHandler(CHANNEL); });
}
module.exports = { install, route, sessionFor, BASE };
