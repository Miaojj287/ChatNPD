"use strict";

const { EventEmitter } = require("node:events");
const fs = require("node:fs");
const path = require("node:path");
const Database = require("better-sqlite3");
const sessions = new WeakMap();
const pages = new WeakMap();
const DAY = 86400000;

function browserSession(session) {
  return require("./rea-browser-profiles.cjs").isBrowserSession(session);
}

function normalizeURL(value) {
  if (typeof value !== "string" || value.length > 32768) return null;
  try {
    const url = new URL(value);
    if (!["http:", "https:"].includes(url.protocol)) return null;
    url.username = "";
    url.password = "";
    return url.href;
  } catch { return null; }
}

function interval(timeRange, now = Date.now()) {
  if (timeRange == null || timeRange === "allTime") return { start: 0, end: Number.MAX_SAFE_INTEGER };
  const duration = { lastHour: 3600000, lastDay: DAY, lastWeek: 7 * DAY, lastMonth: 28 * DAY }[timeRange];
  if (duration == null) throw new TypeError("Unknown browser history time range");
  return { start: now - duration, end: now + 1 };
}

function dayBounds(time) {
  const start = new Date(time); start.setHours(0, 0, 0, 0);
  const end = new Date(start); end.setDate(end.getDate() + 1);
  return [start.getTime(), end.getTime()];
}

function recordIcon(contents, rawPageURL, rawIconURL) {
  const state = sessions.get(contents.session);
  if (!state || state.closed() || contents.isDestroyed()) return;
  const pageURL = normalizeURL(rawPageURL), iconURL = normalizeURL(rawIconURL);
  if (!pageURL || !iconURL || pageURL !== normalizeURL(contents.getURL())) return;
  if (!state.db.prepare("SELECT 1 FROM visits WHERE url=? LIMIT 1").get(pageURL)) return;
  state.db.prepare("INSERT INTO favicons(url,icon_url) VALUES (?,?) ON CONFLICT(url) DO UPDATE SET icon_url=excluded.icon_url,png=CASE WHEN icon_url=excluded.icon_url THEN png ELSE NULL END").run(pageURL, iconURL);
  state.changed();
}

function importVisits(session, rows) {
  const state = sessions.get(session);
  if (!state || state.closed()) throw Error("目标浏览器历史尚未就绪");
  if (!Array.isArray(rows) || rows.length > 500000) throw Error("历史导入数量无效");
  const insert = state.db.prepare("INSERT INTO visits(url,title,visit_time,is_actor) VALUES (?,?,?,0)");
  const existing = state.db.prepare("SELECT 1 FROM visits WHERE url=? AND visit_time=? LIMIT 1");
  let imported = 0, skippedExisting = 0;
  state.db.transaction(() => {
    for (const row of rows) {
      if (normalizeURL(row.url) !== row.url || !Number.isSafeInteger(row.visitTime) || typeof row.title !== "string") throw Error("导入历史格式无效");
      if (existing.get(row.url, row.visitTime)) { skippedExisting++; continue; }
      insert.run(row.url, row.title, row.visitTime); imported++;
    }
  })();
  if (imported) state.changed();
  return { imported, skippedExisting };
}

function attach(session, electron, root) {
  if (!browserSession(session)) return sessions.get(session) ?? null;
  const existing = sessions.get(session); if (existing) return existing;
  const nativeSearch = session.searchHistory?.bind(session);
  const nativeRemoveEntries = session.removeBrowsingHistoryEntries?.bind(session);
  const nativeTopSites = session.topSites;
  const nativeFavicons = session.faviconService;
  const compat = require("./rea-browser-data-compat.cjs");
  if (typeof root !== "string" || !path.isAbsolute(root)) throw new Error("Browser history requires an absolute profile root");
  const directory = path.join(require("./rea-browser-profiles.cjs").dataHomeForSession(session, root), "browser-history");
  fs.mkdirSync(directory, { recursive: true, mode: 0o700 });
  const file = path.join(directory, "history.sqlite");
  const db = new Database(file);
  fs.chmodSync(file, 0o600);
  db.pragma("journal_mode = WAL");
  db.exec(`CREATE TABLE IF NOT EXISTS visits (
    id INTEGER PRIMARY KEY, url TEXT NOT NULL, title TEXT NOT NULL,
    visit_time INTEGER NOT NULL, is_actor INTEGER NOT NULL CHECK(is_actor IN (0,1))
  ); CREATE INDEX IF NOT EXISTS visits_time ON visits(visit_time DESC, id DESC);
  CREATE INDEX IF NOT EXISTS visits_url_time ON visits(url, visit_time);
  CREATE TABLE IF NOT EXISTS blocked_top_sites (url TEXT PRIMARY KEY);
  CREATE TABLE IF NOT EXISTS favicons (url TEXT PRIMARY KEY, icon_url TEXT NOT NULL, png BLOB);`);
  const topSites = new EventEmitter();
  let closed = false;
  const state = { db, file, session, electron, topSites, nativeHistory: !!nativeSearch, pendingIcons: new Map(), iconControllers: new Map(), disposers: new Set(), closed: () => closed };
  sessions.set(session, state);
  const changed = () => {
    if (closed) return;
    session.emit("browsing-history-changed");
    topSites.emit("changed", getTopSites());
    nativeTopSites?.emit?.("changed");
  };
  function getTopSites() {
    if (closed) return [];
    return db.prepare(`SELECT v.url, (SELECT title FROM visits t WHERE t.url=v.url ORDER BY visit_time DESC,id DESC LIMIT 1) AS title
      FROM visits v LEFT JOIN blocked_top_sites b ON v.url=b.url WHERE b.url IS NULL
      GROUP BY v.url ORDER BY count(*) DESC, max(visit_time) DESC LIMIT 8`).all();
  }
  topSites.get = async () => getTopSites();
  topSites.addBlockedUrl = async url => {
    if (closed) throw Error("Browser history is closed");
    const normalized = normalizeURL(url); if (!normalized) throw new TypeError("Invalid top site URL");
    db.prepare("INSERT OR IGNORE INTO blocked_top_sites VALUES (?)").run(normalized); changed();
  };
  topSites.removeBlockedUrl = async url => {
    if (closed) throw Error("Browser history is closed");
    const normalized = normalizeURL(url); if (!normalized) throw new TypeError("Invalid top site URL");
    db.prepare("DELETE FROM blocked_top_sites WHERE url=?").run(normalized); changed();
  };
  session.topSites ??= topSites;
  if (nativeTopSites) {
    const get = nativeTopSites.get?.bind(nativeTopSites), add = nativeTopSites.addBlockedUrl?.bind(nativeTopSites), remove = nativeTopSites.removeBlockedUrl?.bind(nativeTopSites);
    if (get) nativeTopSites.get = async (...args) => {
      const native = await get(...args); if (closed) return native;
      return compat.topSites(native, getTopSites(), db.prepare("SELECT url FROM blocked_top_sites").all().map(row => row.url));
    };
    if (add) nativeTopSites.addBlockedUrl = async url => { const normalized = normalizeURL(url); if (!normalized) throw TypeError("Invalid top site URL"); await add(normalized); await topSites.addBlockedUrl(normalized); };
    if (remove) nativeTopSites.removeBlockedUrl = async url => { const normalized = normalizeURL(url); if (!normalized) throw TypeError("Invalid top site URL"); await remove(normalized); await topSites.removeBlockedUrl(normalized); };
  }
  session.getBrowsingDataSettings ??= async () => ({
    history: { enabled: true }, dataRemovalPermitted: { history: true, downloads: true },
    nativeTimeRangeSupported: false,
    siteSettingsTimeRangeSupported: true,
  });
  const legacySearch = async (options = {}) => {
    if (closed) throw new Error("Browser history is closed");
    const { startTime = 0, endTime = Number.MAX_SAFE_INTEGER, maxResults = 100,
      offset = 0, text = "", visitSource = "all", deduplicateByDay = false } = options;
    if (![startTime, endTime].every(Number.isFinite) || !Number.isSafeInteger(maxResults) || maxResults < 0 ||
      !Number.isSafeInteger(offset) || offset < 0 || typeof text !== "string" ||
      !["all", "agent", "other"].includes(visitSource)) throw new TypeError("Invalid browser history query");
    const query = text.trim().toLocaleLowerCase();
    const actor = visitSource === "agent" ? 1 : visitSource === "other" ? 0 : -1;
    const rows = db.prepare(`SELECT url,title,visit_time AS visitTime,is_actor AS isActorVisit FROM visits
      WHERE visit_time>=? AND visit_time<? AND (?=-1 OR is_actor=?) ORDER BY visit_time DESC,id DESC`).iterate(startTime, endTime, actor, actor);
    const result = [], seen = new Set(); let skipped = 0;
    for (const row of rows) {
      if (query && !`${row.title} ${row.url}`.toLocaleLowerCase().includes(query)) continue;
      const key = `${row.url}\0${new Date(row.visitTime).toDateString()}`;
      if (deduplicateByDay && seen.has(key)) continue;
      seen.add(key);
      if (skipped++ < offset) continue;
      result.push({ ...row, isActorVisit: row.isActorVisit === 1, lastVisitTime: row.visitTime });
      if (maxResults > 0 && result.length >= maxResults) break;
    }
    return result;
  };
  session.searchHistory = nativeSearch ? async (options = {}) => {
    // Apply pagination and day deduplication after combining both stores so
    // neither store can consume the other store's first page.
    const { offset: _offset, ...nativeOptions } = options;
    const [native, legacy] = await Promise.all([
      nativeSearch({ ...nativeOptions, maxResults: 0, deduplicateByDay: false }),
      legacySearch({ ...options, maxResults: 0, offset: 0, deduplicateByDay: false }),
    ]);
    return compat.visits(native, legacy, options);
  } : legacySearch;
  session.removeBrowsingHistoryEntries = async entries => {
    if (closed || !Array.isArray(entries)) throw new TypeError("Invalid browser history deletion");
    const selected = entries.map(entry => {
      const url = normalizeURL(entry?.url);
      if (!url || !Number.isFinite(entry.visitTime)) throw new TypeError("Invalid browser history entry");
      return { url, day: dayBounds(entry.visitTime) };
    });
    const remove = db.prepare("DELETE FROM visits WHERE url=? AND visit_time>=? AND visit_time<?");
    // Native deletion must succeed before deleting the compatibility rows.
    // Otherwise a failed original operation must leave the old records visible.
    if (nativeRemoveEntries) await nativeRemoveEntries(entries);
    if (closed) throw Error("Browser history is closed");
    db.transaction(() => { for (const entry of selected) remove.run(entry.url, ...entry.day); })();
    db.prepare("DELETE FROM favicons WHERE url NOT IN (SELECT url FROM visits)").run();
    changed();
  };
  const originalClear = session.clearData?.bind(session);
  session.clearData = async options => {
    require("./rea-browsing-data.cjs").normalize(options, { originalHost: !!nativeSearch });
    const clearHistory = options?.dataTypes == null || options.dataTypes.includes("history");
    const range = clearHistory ? interval(options?.timeRange) : null;
    const nativeTypes = options?.dataTypes?.filter(type => type !== "history");
    if (nativeSearch) await originalClear?.(options);
    else if (nativeTypes == null || nativeTypes.length) await originalClear?.(nativeTypes == null ? options : { ...options, dataTypes: nativeTypes });
    if (range && !closed) {
      db.prepare("DELETE FROM visits WHERE visit_time>=? AND visit_time<?").run(range.start, range.end);
      db.prepare("DELETE FROM favicons WHERE url NOT IN (SELECT url FROM visits)").run(); changed();
    }
  };
  const empty = () => electron.nativeImage.createEmpty();
  const image = row => row?.png ? electron.nativeImage.createFromBuffer(row.png) : empty();
  const favicon = async destination => {
    if (closed) return empty();
    const url = normalizeURL(destination); if (!url) return empty();
    const row = db.prepare("SELECT icon_url,png FROM favicons WHERE url=?").get(url);
    if (!row) return empty();
    if (row.png) return image(row);
    if (state.pendingIcons.has(url)) return state.pendingIcons.get(url);
    const controller = new AbortController(), timer = setTimeout(() => controller.abort(), 3000);
    state.iconControllers.set(url, controller);
    const request = (async () => {
      try {
        const response = await session.fetch(row.icon_url, { signal: controller.signal });
        if (!response.ok || Number(response.headers.get("content-length") || 0) > 262144) return empty();
        const reader = response.body.getReader(); const chunks = []; let bytes = 0;
        for (;;) {
          const { done, value } = await reader.read(); if (done) break;
          bytes += value.length; if (bytes > 262144) { await reader.cancel(); return empty(); }
          chunks.push(Buffer.from(value));
        }
        const icon = electron.nativeImage.createFromBuffer(Buffer.concat(chunks));
        if (icon.isEmpty() || closed) return empty();
        const png = icon.toPNG(); if (png.length > 262144) return empty();
        db.prepare("UPDATE favicons SET png=? WHERE url=? AND icon_url=?").run(png, url, row.icon_url);
        return icon;
      } catch { return empty(); }
      finally { clearTimeout(timer); state.pendingIcons.delete(url); state.iconControllers.delete(url); }
    })();
    state.pendingIcons.set(url, request); return request;
  };
  session.faviconService ??= {
    getFavicon: favicon,
    getFaviconForIconURL: async iconURL => {
      if (closed) return empty();
      const row = db.prepare("SELECT url,png FROM favicons WHERE icon_url=? LIMIT 1").get(iconURL);
      return row ? row.png ? image(row) : favicon(row.url) : empty();
    },
  };
  if (nativeFavicons) {
    for (const method of ["getFavicon", "getFaviconForIconURL"]) {
      const get = nativeFavicons[method]?.bind(nativeFavicons);
      if (!get) continue;
      nativeFavicons[method] = async (...args) => {
        const icon = await get(...args);
        if (closed) return icon ?? empty();
        if (icon && !icon.isEmpty()) return icon;
        if (method === "getFavicon") return favicon(args[0]);
        const row = db.prepare("SELECT url,png FROM favicons WHERE icon_url=? LIMIT 1").get(args[0]);
        return row ? row.png ? image(row) : favicon(row.url) : icon ?? empty();
      };
    }
  }
  state.changed = changed;
  state.dispose = require("./rea-native-lifetime.cjs").ownCleanup(() => {
    if (closed) return; closed = true;
    for (const controller of state.iconControllers.values()) controller.abort();
    for (const dispose of [...state.disposers]) dispose();
    topSites.removeAllListeners(); db.close();
  });
  require("./rea-profile-service-lifecycle.cjs").registerProfileCleanup(session, state.dispose);
  return state;
}

function track(contents, electron, root) {
  if (!contents || contents.isDestroyed() || pages.has(contents) || !browserSession(contents.session)) return;
  const state = attach(contents.session, electron, root); if (!state || state.closed()) return;
  // The original runtime records new visits itself. Keep the old SQLite as a
  // compatibility store without recording every native visit a second time.
  if (state.nativeHistory) return;
  let visit = null;
  const navigate = (_event, rawURL, isMainFrame = true) => {
    if (!isMainFrame || state.closed()) return;
    const url = normalizeURL(rawURL); if (!url) { visit = null; return; }
    const actor = require("./rea-browser-webcontents.cjs").browserState(contents)?.agentActive === true;
    const title = String(contents.getTitle() || "").slice(0, 4096);
    const inserted = state.db.prepare("INSERT INTO visits(url,title,visit_time,is_actor) VALUES (?,?,?,?)").run(url, title, Date.now(), actor ? 1 : 0);
    visit = { id: inserted.lastInsertRowid, url }; state.changed();
  };
  const title = (_event, value) => {
    if (!visit || state.closed() || visit.url !== normalizeURL(contents.getURL())) return;
    state.db.prepare("UPDATE visits SET title=? WHERE id=?").run(String(value || "").slice(0, 4096), visit.id); state.changed();
  };
  const icons = (_event, urls) => {
    if (!visit || state.closed()) return;
    const iconURL = Array.isArray(urls) ? urls.map(normalizeURL).find(Boolean) : null;
    if (!iconURL) return;
    recordIcon(contents, visit.url, iconURL);
  };
  const dispose = () => {
    contents.removeListener("did-navigate", navigate); contents.removeListener("did-navigate-in-page", navigate);
    contents.removeListener("page-title-updated", title); contents.removeListener("page-favicon-updated", icons);
    contents.removeListener("destroyed", dispose); state.disposers.delete(dispose); pages.delete(contents);
  };
  pages.set(contents, dispose); state.disposers.add(dispose);
  contents.on("did-navigate", navigate); contents.on("did-navigate-in-page", navigate);
  contents.on("page-title-updated", title); contents.on("page-favicon-updated", icons); contents.once("destroyed", dispose);
}

function install(electron, root) {
  electron.app.on("session-created", session => attach(session, electron, root));
  electron.app.on("web-contents-created", (_event, contents) => track(contents, electron, root));
  electron.app.whenReady().then(() => { for (const contents of electron.webContents.getAllWebContents()) track(contents, electron, root); });
  electron.ipcMain.on("chatnpd:browser-favicon", (event, message) => {
    if (event.senderFrame !== event.sender.mainFrame || !browserSession(event.sender.session)) return;
    if (!message || typeof message.pageURL !== "string" || typeof message.iconURL !== "string") return;
    recordIcon(event.sender, message.pageURL, message.iconURL);
  });
}

module.exports = { attach, track, install, interval, dayBounds, normalizeURL, recordIcon, importVisits };
