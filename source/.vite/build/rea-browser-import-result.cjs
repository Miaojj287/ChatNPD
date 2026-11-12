"use strict";

// Post-processing of the native browser profile importer's result.
// 1. Chrome's built-in components (Gemini, Web Store, Network Speech...) are
//    not user extensions; they are never importable and are not failures.
// 2. When the native history import fails because the source Chrome is still
//    running, read a private copy of its History database instead and merge
//    the visits into the target profile's history store.
const fs = require("node:fs");
const fsp = require("node:fs/promises");
const os = require("node:os");
const path = require("node:path");
const Database = require("better-sqlite3");

const CHROME_EPOCH = 11644473600000000n;
const MAX_BYTES = 512 * 1024 * 1024, MAX_VISITS = 500000;
const SKIPPED_REASONS = new Set(["chrome_component"]);

function failed(value) {
  return !!value && (value.failed > 0 || value.error != null || value.status != null && !["success", "missing"].includes(value.status));
}

// Chrome keeps bookkeeping records for removed extensions: an ID with no
// location, files or manifest. They have no name and are not installed.
const leftover = row => row?.reason === "invalid_metadata" && (typeof row.name !== "string" || !row.name.trim() || row.name === row.id);
const hidden = row => SKIPPED_REASONS.has(row?.reason) || leftover(row);

function hideComponents(extensions) {
  if (!extensions || !Array.isArray(extensions.failures)) return extensions;
  const skipped = extensions.failures.filter(hidden);
  if (!skipped.length) return extensions;
  const failures = extensions.failures.filter(row => !hidden(row));
  const next = { ...extensions, failures,
    skippedInvalid: Math.max(0, (extensions.skippedInvalid ?? 0) - skipped.length),
    discovered: Math.max(0, (extensions.discovered ?? 0) - skipped.length) };
  if (!failures.length && !(next.failed > 0) && next.error == null && next.status && next.status !== "success") next.status = "success";
  return next;
}

// Copy one SQLite file. A running Chrome may write while we copy; retry a few
// times and accept the final copy (SQLite recovery runs on the private copy).
async function copyQuietly(source, destination) {
  for (let attempt = 0; attempt < 4; attempt++) {
    const before = await fsp.lstat(source);
    if (!before.isFile() || before.isSymbolicLink() || before.size > MAX_BYTES) throw Error("浏览历史数据库无效或过大");
    await fsp.copyFile(source, destination);
    const after = await fsp.lstat(source);
    if (after.size === before.size && after.mtimeMs === before.mtimeMs) return;
    await new Promise(resolve => setTimeout(resolve, 150));
  }
}

async function readRunningHistory(profilePath) {
  const real = fs.realpathSync(profilePath);
  if (real !== profilePath) throw Error("浏览器配置文件目录无效");
  const temp = await fsp.mkdtemp(path.join(os.tmpdir(), "chatnpd-history-import-"));
  let db;
  try {
    const source = path.join(profilePath, "History"), copy = path.join(temp, "History");
    // Copy the journal first: it must not be newer than the main file.
    for (const suffix of ["-journal", "-wal"]) {
      if (fs.existsSync(source + suffix)) await copyQuietly(source + suffix, copy + suffix);
    }
    await copyQuietly(source, copy);
    // Writable open on the private copy lets SQLite roll back a hot journal.
    db = new Database(copy, { fileMustExist: true });
    db.pragma("query_only = ON"); db.defaultSafeIntegers(true);
    for (const [table, columns] of [["urls", ["id", "url", "title"]], ["visits", ["id", "url", "visit_time"]]]) {
      const names = db.pragma(`table_info(${table})`).map(c => c.name);
      if (columns.some(c => !names.includes(c))) throw Error("所选文件不是兼容的 Chrome 浏览历史数据库");
    }
    const count = Number(db.prepare("SELECT count(*) AS count FROM visits").get().count);
    const rows = [], stats = { discovered: count, skippedInvalid: 0 };
    const normalizeURL = require("./rea-browser-history.cjs").normalizeURL;
    const query = db.prepare("SELECT v.visit_time AS time,u.url,u.title FROM visits v LEFT JOIN urls u ON u.id=v.url ORDER BY v.visit_time DESC,v.id DESC LIMIT ?");
    for (const row of query.iterate(MAX_VISITS)) {
      const visitTime = typeof row.time === "bigint" ? Number((row.time - CHROME_EPOCH) / 1000n) : NaN;
      const url = normalizeURL(row.url);
      if (!url || !Number.isSafeInteger(visitTime) || visitTime < 0 || visitTime > Date.now() + 86400000) { stats.skippedInvalid++; continue; }
      rows.push({ url, title: typeof row.title === "string" ? row.title.slice(0, 4096) : "", visitTime });
    }
    return { rows: rows.reverse(), stats };
  } finally { try { db?.close(); } catch {} await fsp.rm(temp, { recursive: true, force: true }); }
}

async function importHistoryFallback(session, request) {
  const { rows, stats } = await readRunningHistory(request.profilePath);
  const history = require("./rea-browser-history.cjs");
  const { imported, skippedExisting } = history.importVisits(session, rows);
  return { status: "success", discovered: stats.discovered, imported, skippedExisting, skippedInvalid: stats.skippedInvalid, failed: 0 };
}

async function finish(session, request, result, logger) {
  let next = { ...result };
  if (next.extensions) next.extensions = hideComponents(next.extensions);
  if (request?.importHistory === true && request.source === "chrome" && (next.history == null || failed(next.history))) {
    try { next.history = await importHistoryFallback(session, request); }
    catch (error) { logger?.warning?.("History import fallback failed", { safe: { message: String(error?.message ?? "").slice(0, 200) } }); }
  }
  return next;
}

module.exports = { finish, hideComponents, readRunningHistory };
