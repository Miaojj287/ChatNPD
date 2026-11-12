"use strict";
const fs = require("node:fs");
const path = require("node:path");
const { EventEmitter } = require("node:events");
const { randomUUID } = require("node:crypto");
const { ownCleanup, isClosing } = require("./rea-native-lifetime.cjs");
const SCHEME = "chatnpd-site-settings";
const BASE = `${SCHEME}://settings/`;
const CHANNEL = "chatnpd:browser:permissions";
const QUERY_CHANNEL = "chatnpd:browser:permission-query";
const CHANGED_CHANNEL = "chatnpd:browser:permission-changed";
const QUERY_TYPES = new Set(["camera", "microphone", "geolocation", "notifications"]);
const BROWSER = "persist:codex-browser-app";
const SETTINGS = "persist:codex-site-settings";
const LABELS = { camera: "摄像头", microphone: "麦克风", geolocation: "位置信息", notifications: "通知",
  "clipboard-read": "剪贴板读取", "clipboard-write": "剪贴板写入", "persistent-storage": "持久存储",
  fullscreen: "全屏", "pointer-lock": "鼠标锁定", "midi-sysex": "MIDI 设备" };
const VISIT = new Set(["camera", "microphone", "geolocation"]);
const ALIASES = { pointerLock: "pointer-lock", midiSysex: "midi-sysex", clipboardRead: "clipboard-read",
  clipboardSanitizedWrite: "clipboard-write", "clipboard-sanitized-write": "clipboard-write", videoCapture: "camera", audioCapture: "microphone" };
function origin(value) {
  try { const url = new URL(value); return ["http:", "https:"].includes(url.protocol) && !url.username && !url.password ? url.origin : null; }
  catch { return null; }
}
function permissionTypes(permission, details) {
  if (permission === "media") {
    const types = details.mediaTypes ?? (details.mediaType ? [details.mediaType] : []);
    if (!types.length || types.some(v => !["audio", "video"].includes(v))) return null;
    return [...new Set(types.map(v => v === "video" ? "camera" : "microphone"))];
  }
  const type = ALIASES[permission] ?? permission;
  return Object.hasOwn(LABELS, type) ? [type] : null;
}

function createBroker({ file, getSystemAccess = () => "unknown", openSystemSettings = () => false, onChanged = () => {}, now = Date.now }) {
  let document = { version: 2, defaults: {}, defaultsModifiedAt: {}, sites: [] }, closing = false, handler;
  const validTime = value => Number.isSafeInteger(value) && value >= 0;
  const timestamp = () => { const value = now(); if (!validTime(value)) throw Error("网站权限时间无效"); return value; };
  const active = new Set(), temporary = new WeakMap(), contentsOwners = new Set();
  if (fs.existsSync(file)) {
    const saved = JSON.parse(fs.readFileSync(file, "utf8"));
    if (![1, 2].includes(saved.version) || !Array.isArray(saved.sites) || saved.sites.length > 10000 ||
        saved.sites.some(e => !origin(e.requestingOrigin) || origin(e.requestingOrigin) !== e.requestingOrigin ||
          origin(e.embeddingOrigin) !== e.embeddingOrigin || !Object.hasOwn(LABELS, e.permission) ||
          !["allow", "deny"].includes(e.decision) || e.modifiedAt != null && !validTime(e.modifiedAt)) ||
        saved.defaults == null || typeof saved.defaults !== "object" || Array.isArray(saved.defaults) ||
        Object.entries(saved.defaults).some(([type, value]) => !Object.hasOwn(LABELS, type) || !["ask", "deny"].includes(value)) ||
        saved.version === 2 && (saved.defaultsModifiedAt == null || typeof saved.defaultsModifiedAt !== "object" ||
          Array.isArray(saved.defaultsModifiedAt) || Object.entries(saved.defaultsModifiedAt).some(([type, value]) =>
            !Object.hasOwn(saved.defaults, type) || !validTime(value)))) {
      throw Error("浏览器网站权限记录无效");
    }
    // Legacy records keep unknown creation times. A limited deletion must not
    // turn the migration date into a fabricated date for existing permissions.
    document = { ...saved, version: 2, defaultsModifiedAt: saved.defaultsModifiedAt ?? {} };
  }
  function write(next) {
    fs.mkdirSync(path.dirname(file), { recursive: true, mode: 0o700 });
    const temp = file + "." + randomUUID() + ".tmp";
    try { fs.writeFileSync(temp, JSON.stringify(next, null, 2) + "\n", { flag: "wx", mode: 0o600 }); fs.renameSync(temp, file); }
    finally { fs.rmSync(temp, { force: true }); }
    document = next;
    onChanged();
  }
  const key = (requesting, embedding, type) => JSON.stringify([requesting, embedding, type]);
  function saved(requesting, embedding, type) {
    return document.sites.find(e => e.requestingOrigin === requesting && e.embeddingOrigin === embedding && e.permission === type)?.decision ??
      document.defaults[type] ?? "ask";
  }
  function allowed(requesting, embedding, type, contents) {
    const decision = saved(requesting, embedding, type);
    if (decision === "deny") return false;
    if (["camera", "microphone"].includes(type) && ["denied", "restricted"].includes(getSystemAccess(type))) return false;
    const grants = temporary.get(contents);
    return decision === "allow" || grants?.has(key(requesting, embedding, type)) === true;
  }
  function context(contents, details, securityOrigin) {
    if (closing || !contents || contents.isDestroyed()) return null;
    const embedding = origin(contents.mainFrame?.url ?? contents.getURL());
    const requesting = origin(details.requestingUrl ?? details.securityOrigin ?? securityOrigin);
    if (!embedding || !requesting) return null;
    // The native request carries its actual requesting frame URL. An absent
    // frame origin is never promoted to the embedding page's permission.
    return { requesting, embedding, url: contents.getURL() };
  }
  function closeFor(contents) { for (const prompt of [...active]) if (prompt.webContents === contents) prompt.respond({ action: "dismiss" }); }
  function request(contents, permission, callback, details = {}) {
    const types = permissionTypes(permission, details), ctx = context(contents, details);
    if (!types || !ctx) { callback(false); return; }
    if (types.every(type => allowed(ctx.requesting, ctx.embedding, type, contents))) { callback(true); return; }
    if (types.some(type => saved(ctx.requesting, ctx.embedding, type) === "deny")) { callback(false); return; }
    const blocked = types.filter(t => ["camera", "microphone"].includes(t) && ["denied", "restricted"].includes(getSystemAccess(t)));
    const prompt = new EventEmitter();
    const visit = types.some(type => VISIT.has(type));
    Object.assign(prompt, { id: randomUUID(), webContents: contents, requestingOrigin: ctx.requesting,
      embeddingOrigin: ctx.embedding, permissions: types.map(name => ({ name })), presentation: "normal",
      modifiedAt: timestamp(), variant: blocked.length ? "os-system-settings" : "ask", availableActions: blocked.length ? ["dismiss"] :
        visit ? ["allow", "allow-this-time", "deny"] : ["allow", "deny"], closed: false });
    const navigation = (_event, _url, inPlace, mainFrame) => { if (mainFrame && !inPlace) prompt.respond({ action: "dismiss" }); };
    const destroyed = () => prompt.respond({ action: "dismiss" });
    const finish = result => {
      if (prompt.closed) return false;
      prompt.closed = true; active.delete(prompt);
      contents.off("did-start-navigation", navigation); contents.off("destroyed", destroyed); contents.off("render-process-gone", destroyed);
      callback(result); onChanged(); prompt.emit("closed"); prompt.removeAllListeners(); return true;
    };
    prompt.respond = response => {
      if (prompt.closed || response?.action !== "dismiss" && !prompt.availableActions.includes(response?.action)) return false;
      if (closing || contents.isDestroyed() || contents.getURL() !== ctx.url || origin(contents.mainFrame?.url ?? contents.getURL()) !== ctx.embedding) return finish(false);
      if (response.action === "dismiss") return finish(false);
      if (response.action === "deny") {
        const sites = document.sites.filter(e => e.requestingOrigin !== ctx.requesting || e.embeddingOrigin !== ctx.embedding || !types.includes(e.permission));
        const modifiedAt = timestamp();
        write({ ...document, sites: [...sites, ...types.map(permission => ({ requestingOrigin: ctx.requesting, embeddingOrigin: ctx.embedding, permission, decision: "deny", modifiedAt }))] });
        temporary.get(contents)?.clear(); return finish(false);
      }
      if (response.action === "allow" && !visit) {
        const sites = document.sites.filter(e => e.requestingOrigin !== ctx.requesting || e.embeddingOrigin !== ctx.embedding || !types.includes(e.permission));
        const modifiedAt = timestamp();
        write({ ...document, sites: [...sites, ...types.map(permission => ({ requestingOrigin: ctx.requesting, embeddingOrigin: ctx.embedding, permission, decision: "allow", modifiedAt }))] });
      } else {
        const grants = temporary.get(contents) ?? new Map();
        const modifiedAt = timestamp();
        for (const type of types) grants.set(key(ctx.requesting, ctx.embedding, type), { scope: response.action === "allow" ? "visit" : "document", requesting: ctx.requesting, embedding: ctx.embedding, modifiedAt });
        temporary.set(contents, grants);
      }
      return finish(true);
    };
    prompt.openSystemSettings = () => !prompt.closed && blocked.length > 0 && openSystemSettings(blocked[0]);
    active.add(prompt); contents.on("did-start-navigation", navigation); contents.once("destroyed", destroyed); contents.once("render-process-gone", destroyed);
    if (typeof handler !== "function") return finish(false);
    try { handler(prompt); } catch { finish(false); }
  }
  function observe(contents) {
    contentsOwners.add(contents);
    const navigate = (_event, url, inPlace, mainFrame) => {
      if (!mainFrame || inPlace) return;
      const grants = temporary.get(contents);
      if (grants) for (const [key, grant] of grants) {
        if (grant.scope === "document" || grant.embedding !== origin(url)) grants.delete(key);
      }
    };
    const destroyed = () => { closeFor(contents); temporary.delete(contents); contentsOwners.delete(contents); };
    contents.on("did-start-navigation", navigate); contents.once("destroyed", destroyed);
    return () => { contents.off("did-start-navigation", navigate); contents.off("destroyed", destroyed); destroyed(); };
  }
  return { request, observe, setPromptHandler: value => { handler = value; },
    query(contents, permission, requestingURL) {
      const ctx = context(contents, { requestingUrl: requestingURL });
      if (!QUERY_TYPES.has(permission) || !ctx || saved(ctx.requesting, ctx.embedding, permission) === "deny" ||
          ["camera", "microphone"].includes(permission) && ["denied", "restricted"].includes(getSystemAccess(permission))) return "denied";
      return allowed(ctx.requesting, ctx.embedding, permission, contents) ? "granted" : "prompt";
    },
    check(contents, permission, securityOrigin, details = {}) {
      const types = permissionTypes(permission, details);
      if (!contents) {
        const requesting = origin(details.requestingUrl ?? details.securityOrigin ?? securityOrigin);
        const embedding = origin(details.embeddingOrigin ?? requesting);
        return !closing && !!types && !!requesting && !!embedding && types.every(type => saved(requesting, embedding, type) === "allow" &&
          (!["camera", "microphone"].includes(type) || !["denied", "restricted"].includes(getSystemAccess(type))));
      }
      const ctx = context(contents, details, securityOrigin);
      return !!types && !!ctx && types.every(type => allowed(ctx.requesting, ctx.embedding, type, contents));
    },
    snapshot(requesting = null, embedding = requesting) {
      return { permissions: Object.entries(LABELS).map(([type, label]) => ({ type, label,
        decision: requesting == null ? document.defaults[type] ?? "ask" : saved(requesting, embedding, type),
        system: ["camera", "microphone"].includes(type) ? getSystemAccess(type) : null })),
        sites: document.sites, site: requesting, embedding };
    },
    set(requesting, embedding, permission, decision) {
      if (closing || !Object.hasOwn(LABELS, permission) || !["ask", "allow", "deny"].includes(decision)) throw Error("网站权限设置无效");
      if (requesting == null) {
        if (decision === "allow") throw Error("请仅为指定网站允许权限");
        write({ ...document, defaults: { ...document.defaults, [permission]: decision },
          defaultsModifiedAt: { ...document.defaultsModifiedAt, [permission]: timestamp() } }); return;
      }
      if (origin(requesting) !== requesting || origin(embedding) !== embedding) throw Error("网站地址无效");
      const sites = document.sites.filter(e => e.requestingOrigin !== requesting || e.embeddingOrigin !== embedding || e.permission !== permission);
      if (decision !== "ask") sites.push({ requestingOrigin: requesting, embeddingOrigin: embedding, permission, decision, modifiedAt: timestamp() });
      write({ ...document, sites });
      for (const contents of contentsOwners) temporary.get(contents)?.delete(key(requesting, embedding, permission));
    },
    reset(requesting, embedding) {
      if (origin(requesting) !== requesting || origin(embedding) !== embedding) throw Error("网站地址无效");
      write({ ...document, sites: document.sites.filter(e => e.requestingOrigin !== requesting || e.embeddingOrigin !== embedding) });
      for (const contents of contentsOwners) {
        const grants = temporary.get(contents);
        if (grants) for (const [token, grant] of grants) if (grant.requesting === requesting && grant.embedding === embedding) grants.delete(token);
      }
    },
    resetAll(included, excluded, range = null) {
      if (closing) throw Error("网站权限服务正在退出");
      if (included != null && (!Array.isArray(included) || included.some(v => origin(v) !== v)) ||
          excluded != null && (!Array.isArray(excluded) || excluded.some(v => origin(v) !== v)) || included && excluded) throw Error("网站清理范围无效");
      if (range != null && (typeof range !== "object" || !validTime(range.start) || !validTime(range.end) || range.end < range.start)) throw Error("网站清理时间范围无效");
      const inRange = modifiedAt => range == null || validTime(modifiedAt) && modifiedAt >= range.start && modifiedAt < range.end;
      const matches = entry => (!included || included.includes(entry.requestingOrigin)) &&
        (!excluded || !excluded.includes(entry.requestingOrigin)) && inRange(entry.modifiedAt);
      const defaults = { ...document.defaults }, defaultsModifiedAt = { ...document.defaultsModifiedAt };
      if (!included && !excluded) for (const type of Object.keys(defaults)) if (inRange(defaultsModifiedAt[type])) {
        delete defaults[type]; delete defaultsModifiedAt[type];
      }
      write({ ...document, defaults, defaultsModifiedAt, sites: document.sites.filter(entry => !matches(entry)) });
      for (const contents of contentsOwners) {
        const grants = temporary.get(contents);
        if (grants) for (const [key, grant] of grants) if (matches({ requestingOrigin: grant.requesting, modifiedAt: grant.modifiedAt })) grants.delete(key);
      }
      for (const prompt of [...active]) if (matches(prompt)) prompt.respond({ action: "dismiss" });
    },
    dispose() { closing = true; for (const prompt of [...active]) prompt.respond({ action: "dismiss" }); handler = null; },
  };
}

function install(electron, home) {
  const { app, session, ipcMain, BrowserWindow, systemPreferences, shell } = electron;
  const nativeContract = require("./rea-browser-permission-native.cjs");
  const nativePermissions = nativeContract.hasNativePermissionContract();
  const disposeCapability = nativeContract.installCapability(electron, nativePermissions);
  const profiles = require("./rea-browser-profiles.cjs");
  const settingsSessions = new Set(), observed = new Map(), pageInfo = new Map(), browserSessions = new Set(), brokers = new Map();
  function notifyQueries() {
    for (const contents of observed.keys()) {
      if (contents.isDestroyed()) continue;
      for (const frame of contents.mainFrame.framesInSubtree) {
        if (origin(frame.url)) { try { frame.send(CHANGED_CHANNEL); } catch { /* A detached frame has no observer. */ } }
      }
    }
  }
  electron.protocol.registerSchemesAsPrivileged([{ scheme: SCHEME, privileges: { standard: true, secure: true, supportFetchAPI: true } }]);
  function getBroker(s) {
    const id = profiles.profileIdForSession(s);
    if (!id) throw Error("此页面不属于浏览器资料");
    profiles.getProfile(id);
    if (brokers.has(id)) return brokers.get(id);
    const broker = createBroker({ file: path.join(profiles.dataHomeForSession(s, home), "browser-site-permissions", "settings.json"),
      getSystemAccess: type => systemPreferences.getMediaAccessStatus(type),
      onChanged: notifyQueries,
      openSystemSettings: type => {
        const name = type === "camera" ? "Camera" : "Microphone";
        shell.openExternal(`x-apple.systempreferences:com.apple.preference.security?Privacy_${name}`); return true;
      } });
    brokers.set(id, broker);
    require("./rea-profile-service-lifecycle.cjs").registerProfileCleanup(s, () => { broker.dispose(); brokers.delete(id); });
    return broker;
  }
  require("./rea-browsing-data.cjs").setPermissionReset((included, excluded, range, s) => getBroker(s).resetAll(included, excluded, range));
  function patchSession(s) {
    if (profiles.isBrowserSession(s) && !browserSessions.has(s)) {
      browserSessions.add(s);
      if (!nativePermissions) {
      s.registerPreloadScript({ type: "frame", filePath: path.join(__dirname, "rea-browser-permission-query-preload.cjs") });
      const b = getBroker(s), request = s.setPermissionRequestHandler.bind(s), check = s.setPermissionCheckHandler.bind(s);
      let originalRequest, originalCheck;
      s.setPermissionPromptHandler = handler => b.setPromptHandler(handler);
      s.setPermissionRequestHandler = handler => {
        originalRequest = handler;
        request((contents, permission, callback, details = {}) => {
          if (permissionTypes(permission, details)) return b.request(contents, permission, callback, details);
          return originalRequest ? originalRequest(contents, permission, callback, details) : callback(false);
        });
      };
      s.setPermissionCheckHandler = handler => {
        originalCheck = handler;
        check((contents, permission, securityOrigin, details = {}) => permissionTypes(permission, details)
          ? b.check(contents, permission, securityOrigin, details) : originalCheck?.(contents, permission, securityOrigin, details) === true);
      };
      }
    }
    if (settingsSessions.has(s)) return;
    if (!browserSessions.has(s)) {
      const basename = path.basename(s.getStoragePath?.() ?? s.storagePath ?? "");
      const match = basename.match(/^codex-site-settings(?:-([0-9a-f-]{36}))?$/);
      if (!match) return;
      const id = match[1] ?? "default";
      try { profiles.getProfile(id); profiles.registerProfileSession(s, id, { kind: "site-settings" }); } catch { return; }
    }
    settingsSessions.add(s);
    s.registerPreloadScript({ type: "frame", filePath: path.join(__dirname, "rea-site-settings-preload.cjs") });
    s.protocol.handle(SCHEME, request => {
      const url = new URL(request.url), name = url.pathname === "/manager.js" ? "manager.js" : url.pathname === "/manager.css" ? "manager.css" : "index.html";
      if (url.host !== "settings" || request.method !== "GET") return new Response("Not found", { status: 404 });
      const mime = name.endsWith(".js") ? "text/javascript" : name.endsWith(".css") ? "text/css" : "text/html";
      return new Response(fs.readFileSync(path.join(__dirname, "site-settings", name)), { headers: { "content-type": mime + ";charset=utf-8",
        "content-security-policy": "default-src 'none';script-src 'self';style-src 'self';img-src data:;base-uri 'none';form-action 'none';frame-src 'none'",
        "cache-control": "no-store" } });
    });
  }
  function patchContents(contents) {
    patchSession(contents.session);
    // The original browser owns prompts, PermissionStatus and page information.
    if (nativePermissions) return;
    if (!browserSessions.has(contents.session) || observed.has(contents)) return;
    observed.set(contents, getBroker(contents.session).observe(contents));
    contents.once("destroyed", () => observed.delete(contents));
    contents.showPageInfoDialog ??= ({ siteUrl, anchorBounds } = {}) => {
      if (contents.isDestroyed() || isClosing()) return false;
      const site = origin(contents.getURL());
      if (!site || siteUrl && origin(siteUrl) !== site) return false;
      pageInfo.get(contents)?.close();
      const parent = BrowserWindow.fromWebContents(contents.hostWebContents ?? contents);
      if (!parent || parent.isDestroyed()) return false;
      const base = parent.getContentBounds(), area = electron.screen.getDisplayMatching(parent.getBounds()).workArea;
      const width = 380, height = 600;
      const x = Math.max(area.x, Math.min(area.x + area.width - width, anchorBounds?.x ?? base.x + 80));
      const y = Math.max(area.y, Math.min(area.y + area.height - height, (anchorBounds?.y ?? base.y + 40) + (anchorBounds?.height ?? 24)));
      const popup = new BrowserWindow({ parent, x: Math.round(x), y: Math.round(y), width, height,
        show: false, frame: false, resizable: false, minimizable: false, maximizable: false, skipTaskbar: true,
        backgroundColor: "#ffffff", webPreferences: { session: contents.session, sandbox: true, contextIsolation: true, nodeIntegration: false } });
      const url = `${BASE}siteDetails?site=${encodeURIComponent(site)}&embedding=${encodeURIComponent(site)}&compact=1`;
      let closed = false;
      const cleanup = () => {
        if (closed) return; closed = true; pageInfo.delete(contents);
        contents.off("did-start-navigation", navigation); contents.off("destroyed", close); parent.off("closed", close);
      };
      const close = () => { cleanup(); if (!popup.isDestroyed()) popup.destroy(); };
      const navigation = (_e, _u, inPlace, mainFrame) => { if (mainFrame && !inPlace) close(); };
      pageInfo.set(contents, { window: popup, site, url, target: contents, close });
      popup.once("closed", cleanup); popup.on("blur", close);
      contents.on("did-start-navigation", navigation); contents.once("destroyed", close); parent.once("closed", close);
      popup.webContents.setWindowOpenHandler(() => ({ action: "deny" }));
      popup.webContents.on("will-navigate", (event, to) => { if (to !== url) event.preventDefault(); });
      popup.webContents.on("before-input-event", (_e, input) => { if (input.key === "Escape") close(); });
      popup.once("ready-to-show", () => { if (!closed) popup.showInactive(); });
      popup.loadURL(url).catch(close); return true;
    };
  }
  ipcMain.handle(CHANNEL, async (event, request) => {
    const frame = event.senderFrame, u = new URL(frame?.url ?? "about:blank");
    if (event.sender.isDestroyed() || frame.parent != null || u.protocol !== `${SCHEME}:` || u.host !== "settings" || !settingsSessions.has(event.sender.session)) throw Error("Invalid website settings owner");
    const site = u.searchParams.get("site"), embedding = u.searchParams.get("embedding") ?? site;
    const info = [...pageInfo.values()].find(p => p.window.webContents === event.sender);
    if (event.sender.getType() === "window" && (!info || info.url !== frame.url || info.target.isDestroyed() || origin(info.target.getURL()) !== info.site)) throw Error("Website info target changed");
    if (site != null && origin(site) !== site || embedding != null && origin(embedding) !== embedding) throw Error("Invalid website origin");
    const b = getBroker(event.sender.session);
    const snapshot = () => ({ ...b.snapshot(site, embedding), legacyOnly: nativePermissions,
      ...(nativePermissions ? { notice: "这里只保留旧网站权限记录。当前权限以原生网站设置为准，旧记录未自动迁入或生效。" } : {}) });
    if (nativePermissions) {
      if (request?.type === "reset") { if (site == null) b.resetAll(); else b.reset(site, embedding); }
      else if (request?.type !== "list") throw Error("旧权限记录仅支持查看和删除；请在原生网站设置中修改当前权限");
      return snapshot();
    }
    if (request?.type === "clear-site-data" && site != null && embedding === site) {
      const parent = BrowserWindow.fromWebContents(event.sender.hostWebContents ?? event.sender);
      const answer = await electron.dialog.showMessageBox(parent, { type: "question", title: "删除网站数据",
        message: `删除 ${site} 的 Cookie 和网站数据？`, detail: "此网站的登录状态和本地数据将被移除。关联域名的 Cookie 也可能受影响；访问历史、下载文件和权限设置会保留。",
        buttons: ["取消", "删除数据"], defaultId: 0, cancelId: 0, noLink: true });
      if (answer.response !== 1) return { ...b.snapshot(site, embedding), dataCleared: false };
      if (isClosing() || event.sender.isDestroyed() || event.senderFrame !== frame || frame.url !== u.href ||
          info && (info.target.isDestroyed() || origin(info.target.getURL()) !== info.site)) throw Error("网站已变化，请重新打开网站信息");
      await profiles.resolveProfileSession(profiles.profileIdForSession(event.sender.session)).clearData({ dataTypes: ["cookies", "siteData", "cache"], origins: [site], timeRange: "allTime" });
      return { ...b.snapshot(site, embedding), dataCleared: true };
    }
    if (request?.type === "set") b.set(site, embedding, request.permission, request.decision);
    else if (request?.type === "reset" && site != null) b.reset(site, embedding);
    else if (request?.type !== "list") throw Error("Unknown website settings operation");
    return b.snapshot(site, embedding);
  });
  ipcMain.handle(QUERY_CHANNEL, (event, permission) => {
    const frame = event.senderFrame;
    if (nativePermissions || isClosing() || event.sender.isDestroyed() || !browserSessions.has(event.sender.session) ||
        !frame || !origin(frame.url) || !QUERY_TYPES.has(permission)) throw Error("Invalid website permission query owner");
    return getBroker(event.sender.session).query(event.sender, permission, frame.url);
  });
  app.on("session-created", patchSession);
  app.on("web-contents-created", (_event, contents) => patchContents(contents));
  app.whenReady().then(() => {
    patchSession(session.fromPartition(BROWSER)); patchSession(session.fromPartition(SETTINGS));
    for (const contents of electron.webContents.getAllWebContents()) patchContents(contents);
  });
  ownCleanup(() => {
    disposeCapability();
    for (const broker of brokers.values()) broker.dispose(); brokers.clear(); for (const cleanup of observed.values()) cleanup(); observed.clear(); browserSessions.clear();
    for (const info of [...pageInfo.values()]) info.close();
    for (const s of settingsSessions) s.protocol.unhandle(SCHEME);
    ipcMain.removeHandler(CHANNEL);
    ipcMain.removeHandler(QUERY_CHANNEL);
  });
}
module.exports = { install, createBroker, origin, permissionTypes, settingsURL: BASE };
