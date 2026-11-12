"use strict";
const fs = require("node:fs");
const fsp = require("node:fs/promises");
const os = require("node:os");
const path = require("node:path");
const { createHash } = require("node:crypto");
const Database = require("better-sqlite3");
const { ownCleanup, isClosing } = require("./rea-native-lifetime.cjs");
const PARTITION = "persist:codex-browser-app", CHOOSE = "chatnpd:browser:import-profile";
const CHROME_EPOCH = 11644473600000000n;
const MAX_BYTES = 256 * 1024 * 1024, MAX_VISITS = 500000;

function ordinary(file, max = MAX_BYTES) {
  try { const info = fs.lstatSync(file); return info.isFile() && !info.isSymbolicLink() && info.size <= max ? info : null; }
  catch { return null; }
}
function profile(directory, source, appName, root) {
  const info = fs.lstatSync(directory);
  if (!info.isDirectory() || info.isSymbolicLink() || fs.realpathSync(directory) !== directory) throw Error("浏览器配置文件目录无效");
  let name = path.basename(directory);
  const prefs = path.join(directory, "Preferences");
  if (ordinary(prefs, 8 * 1024 * 1024)) {
    try { const p = JSON.parse(fs.readFileSync(prefs, "utf8")); if (typeof p.profile?.name === "string") name = p.profile.name.slice(0, 256); } catch { /* Keep the directory label. */ }
  }
  const hasHistory = !!ordinary(path.join(directory, "History"));
  return { source, appName, profileName: name, profileDirectoryName: path.basename(directory), profilePath: directory,
    rootPath: root, hasCookies: !!ordinary(path.join(directory, "Cookies")) || !!ordinary(path.join(directory, "Network/Cookies")),
    hasPasswords: !!ordinary(path.join(directory, "Login Data")), hasHistory,
    ...source === "chrome" ? { hasExtensions: fs.existsSync(path.join(directory, "Extensions")) } : {},
    localImportCapabilities: { cookies: false, passwords: false, extensions: source === "chrome", history: hasHistory },
    localImportNotice: "支持迁移浏览历史、普通已安装扩展的启停、工具栏固定、本机及同步设置。同步设置在此设备保存，尚未连接跨设备云同步。现有扩展数据保留；存储冲突和不能保留的授权会单独报告。Cookie 和密码迁移仍待接入。", identity: { dev: info.dev, ino: info.ino } };
}
async function stableCopy(source, destination) {
  const opened = await fsp.open(source, fs.constants.O_RDONLY | fs.constants.O_NOFOLLOW);
  let output;
  try {
    const before = await opened.stat();
    if (!before.isFile() || before.size > MAX_BYTES) throw Error("浏览器历史数据库过大或不是普通文件");
    output = await fsp.open(destination, "wx", 0o600);
    const hash = createHash("sha256"), buffer = Buffer.alloc(1024 * 1024);
    let offset = 0;
    while (offset < before.size) {
      const { bytesRead } = await opened.read(buffer, 0, Math.min(buffer.length, before.size - offset), offset);
      if (!bytesRead) throw Error("浏览器历史文件在读取时发生变化");
      const bytes = buffer.subarray(0, bytesRead); hash.update(bytes);
      let written = 0; while (written < bytesRead) written += (await output.write(bytes, written, bytesRead - written, offset + written)).bytesWritten;
      offset += bytesRead;
    }
    const after = await opened.stat(), current = await fsp.lstat(source);
    if (!current.isFile() || current.isSymbolicLink() || [after, current].some(i => i.dev !== before.dev || i.ino !== before.ino ||
        i.size !== before.size || i.mtimeMs !== before.mtimeMs || i.ctimeMs !== before.ctimeMs)) throw Error("源浏览器仍在写入历史，请关闭源浏览器后重试");
    return { path: source, before, sha256: hash.digest("hex") };
  } finally { await output?.close(); await opened.close(); }
}
async function readHistory(directory) {
  const temp = await fsp.mkdtemp(path.join(os.tmpdir(), "chatnpd-history-import-"));
  const source = path.join(directory, "History"), copies = [];
  let db;
  try {
    copies.push(await stableCopy(source, path.join(temp, "History")));
    const wal = source + "-wal";
    const walBefore = fs.existsSync(wal);
    if (walBefore) copies.push(await stableCopy(wal, path.join(temp, "History-wal")));
    for (const record of copies) {
      const info = await fsp.lstat(record.path), before = record.before;
      if (!info.isFile() || info.isSymbolicLink() || info.dev !== before.dev || info.ino !== before.ino ||
          info.size !== before.size || info.mtimeMs !== before.mtimeMs || info.ctimeMs !== before.ctimeMs) throw Error("源浏览器仍在写入历史，请关闭源浏览器后重试");
    }
    if (fs.existsSync(wal) !== walBefore) throw Error("源浏览器仍在写入历史，请关闭源浏览器后重试");
    db = new Database(path.join(temp, "History"), { readonly: true, fileMustExist: true });
    db.pragma("query_only = ON"); db.defaultSafeIntegers(true);
    for (const [table, columns] of [["urls", ["id", "url", "title"]], ["visits", ["id", "url", "visit_time"]]]) {
      const kind = db.prepare("SELECT type FROM sqlite_master WHERE name=?").get(table)?.type;
      const names = db.pragma(`table_info(${table})`).map(c => c.name);
      if (kind !== "table" || columns.some(c => !names.includes(c))) throw Error("所选文件不是兼容的 Chrome/Atlas 浏览历史数据库");
    }
    const count = db.prepare("SELECT count(*) AS count FROM visits").get().count;
    if (count > BigInt(MAX_VISITS)) throw Error("历史记录超过本次可导入数量，请先在源浏览器缩小记录范围");
    const rows = [], stats = { discovered: Number(count), skippedInvalid: 0, failed: 0 };
    for (const row of db.prepare("SELECT v.visit_time AS time,u.url,u.title FROM visits v LEFT JOIN urls u ON u.id=v.url ORDER BY v.visit_time,v.id").iterate()) {
      const visitTime = typeof row.time === "bigint" ? Number((row.time - CHROME_EPOCH) / 1000n) : NaN;
      const normalized = require("./rea-browser-history.cjs").normalizeURL(row.url);
      if (!normalized || !Number.isSafeInteger(visitTime) || visitTime < 0 || visitTime > Date.now() + 86400000) { stats.skippedInvalid++; continue; }
      rows.push({ url: normalized, title: typeof row.title === "string" ? row.title.slice(0, 4096) : "", visitTime });
    }
    return { rows, stats, files: copies.map(c => ({ name: path.basename(c.path), sha256: c.sha256, bytes: c.before.size })) };
  } finally { db?.close(); await fsp.rm(temp, { recursive: true, force: true }); }
}

function createImporter({ roots, targetSession, chooseDirectory, allowed = () => true, extensionRoot }) {
  const authorized = new Map(), chosen = new Map(); let busy = false, disposed = false;
  function list() {
    if (disposed || !allowed()) return [];
    const found = [];
    for (const { root, source, appName } of roots) {
      let children; try { children = fs.readdirSync(root, { withFileTypes: true }); } catch { continue; }
      for (const child of children.slice(0, 200)) {
        if (!child.isDirectory() || !/^(Default|Profile \d+|user-.+)$/.test(child.name)) continue;
        try { const p = profile(path.join(root, child.name), source, appName, root); if (p.hasHistory || p.hasCookies || p.hasPasswords || p.hasExtensions) found.push(p); } catch { /* Inaccessible profiles are not importable. */ }
      }
    }
    for (const p of chosen.values()) { try { found.unshift(profile(p.profilePath, p.source, p.appName, p.rootPath)); } catch { chosen.delete(p.profilePath); } }
    authorized.clear();
    for (const p of found) authorized.set(p.profilePath, p);
    return [...authorized.values()].map(({ identity, ...p }) => p);
  }
  return {
    list: async () => list(),
    getSignals: async () => ({ hasCookiesOlderThanProfile: false, hasPasswordsOlderThanProfile: false }),
    async choose(owner) {
      if (disposed || busy || !allowed()) throw Error("浏览器导入当前不可用");
      const directory = await chooseDirectory(owner); if (!directory) return null;
      if (disposed || !allowed()) throw Error("浏览器导入已关闭");
      const canonical = fs.realpathSync(directory), p = profile(canonical, "chrome", "Chromium 配置文件", path.dirname(canonical));
      if (!p.hasHistory && !p.hasExtensions) throw Error("此文件夹没有 History 或 Extensions，请选择浏览器配置文件夹");
      chosen.set(canonical, p); list(); return { profilePath: canonical };
    },
    async import(request) {
      if (disposed || busy || !allowed()) throw Error("已有导入任务正在进行，或浏览器导入已关闭");
      const p = authorized.get(request?.profilePath);
      if (!p || p.source !== request.source) throw Error("浏览器配置文件已变化，请重新选择");
      const current = profile(p.profilePath, p.source, p.appName, p.rootPath);
      if (current.identity.dev !== p.identity.dev || current.identity.ino !== p.identity.ino) throw Error("浏览器配置文件身份已变化，请重新选择");
      if (request.importCookies || request.importPasswords) throw Error("Cookie 与密码迁移尚未完成");
      if (request.importExtensions && (p.source !== "chrome" || !extensionRoot || request.allowUnverifiedExtensions !== true)) throw Error("扩展导入需要确认所选配置文件及未验证扩展");
      if (request.importHistory !== true && request.importExtensions !== true) throw Error("请选择浏览历史或扩展");
      busy = true;
      try {
        const history = request.importHistory ? await readHistory(p.profilePath) : null;
        if (disposed || !allowed()) throw Error("浏览器导入已关闭");
        const finalInfo = fs.statSync(p.profilePath);
        if (finalInfo.dev !== p.identity.dev || finalInfo.ino !== p.identity.ino) throw Error("源配置文件在导入时已变化");
        const result = { source: p.source, profilePath: p.profilePath, localSnapshot: history?.files ?? [] };
        if (request.importExtensions) result.extensions = await require("./rea-extension-import.cjs").importExtensions({
          profile: p.profilePath, targetRoot: extensionRoot,
          install: plan => require("./rea-browser-extensions.cjs").importExtension(targetSession, plan),
          isClosed: () => disposed || !allowed() });
        if (disposed || !allowed()) return result;
        if (history) {
          const counts = require("./rea-browser-history.cjs").importVisits(targetSession, history.rows);
          result.history = { status: history.stats.failed ? "partial-success" : "success", ...history.stats, ...counts };
        }
        return result;
      } finally { busy = false; }
    },
    dispose() { disposed = true; chosen.clear(); authorized.clear(); },
  };
}
function install(electron) {
  const { app, session, ipcMain, BrowserWindow, dialog } = electron; let importer;
  function patch(s) {
    if (s !== session.fromPartition(PARTITION) || s.browserProfileImporter) return;
    const base = path.join(os.homedir(), "Library/Application Support");
    importer = createImporter({ targetSession: s,
      extensionRoot: path.join(process.env.REA_PROVIDER_HOME, "browser-extensions/imported"),
      roots: [{ root: path.join(base, "Google/Chrome"), source: "chrome", appName: "Chrome" },
        { root: path.join(base, "com.openai.atlas/browser-data/host"), source: "atlas", appName: "Atlas" }],
      allowed: () => !isClosing(),
      chooseDirectory: async owner => {
        const result = await dialog.showOpenDialog(owner, { title: "选择浏览器配置文件夹", buttonLabel: "选择配置文件", properties: ["openDirectory"] });
        return result.canceled ? null : result.filePaths[0];
      } });
    s.browserProfileImporter = importer;
  }
  app.on("session-created", patch); app.whenReady().then(() => patch(session.fromPartition(PARTITION)));
  ipcMain.handle(CHOOSE, async (event, request) => {
    const frame = event.senderFrame;
    if (isClosing() || event.sender.isDestroyed() || frame !== event.sender.mainFrame || frame?.url.split("?")[0] !== "app://-/index.html") throw Error("Invalid browser import owner");
    const owner = BrowserWindow.fromWebContents(event.sender); if (!owner || owner.isDestroyed()) throw Error("Browser import window closed");
    // The original importer discovers its own profiles. Only our fallback
    // owns the extra directory picker; keep unlisted paths out of native import.
    if (request != null) {
      if (typeof request !== "object" || Array.isArray(request) || request.type !== "capabilities" || Object.keys(request).some(key => key !== "type")) throw Error("Invalid browser import request");
      return { chooseSupported: typeof importer?.choose === "function" };
    }
    if (typeof importer?.choose !== "function") throw Error("请从浏览器列表中选择原生导入支持的配置文件");
    return importer.choose(owner);
  });
  ownCleanup(() => { importer?.dispose(); ipcMain.removeHandler(CHOOSE); app.off("session-created", patch); });
}
module.exports = { install, createImporter, readHistory, stableCopy };
