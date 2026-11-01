"use strict";

/** Restore Owl's download-history boundary on stock Electron for this isolated app. */
const { createHash, randomUUID } = require("node:crypto");
const fs = require("node:fs");
const path = require("node:path");

const MAX_ITEMS = 500;
const MAX_FILE_BYTES = 2 * 1024 * 1024;
const states = new WeakMap();

function safeState(item) {
  try { return require("./rea-extension-download-conflicts.cjs").queryState(item); } catch { return "progressing"; }
}

function snapshot(item, guid, previous) {
  const now = Math.floor(Date.now() / 1000);
  const state = safeState(item);
  const startTime = item.getStartTime?.() || previous?.startTime || now;
  const endTime = item.getEndTime?.() || (state === "progressing" ? 0 : now);
  const savePath = require("./rea-extension-download-conflicts.cjs").targetPath(item) || previous?.savePath || "";
  const filename = savePath ? path.basename(savePath) : item.getFilename?.() || previous?.filename || "";
  const urlChain = item.getURLChain?.() ?? previous?.urlChain;
  const mimeType = item.getMimeType?.() ?? previous?.mimeType;
  return {
    guid,
    url: item.getURL?.() || previous?.url || "",
    ...(Array.isArray(urlChain) && urlChain.every(value => typeof value === "string") ? { urlChain: [...urlChain] } : {}),
    ...(typeof mimeType === "string" ? { mimeType } : {}),
    filename,
    savePath,
    state,
    startTime,
    endTime,
    receivedBytes: item.getReceivedBytes?.() ?? previous?.receivedBytes ?? 0,
    totalBytes: item.getTotalBytes?.() ?? previous?.totalBytes ?? 0,
  };
}

function load(file) {
  if (file == null || !fs.existsSync(file)) return [];
  const size = fs.statSync(file).size;
  if (size > MAX_FILE_BYTES) throw new Error("REA download history exceeds its size limit");
  const value = JSON.parse(fs.readFileSync(file, "utf8"));
  if (!Array.isArray(value) || value.length > MAX_ITEMS) throw new Error("REA download history is invalid");
  return value.filter((row) =>
    row && typeof row.guid === "string" && typeof row.url === "string" &&
    typeof row.savePath === "string" && typeof row.filename === "string" &&
    ["progressing", "completed", "cancelled", "interrupted"].includes(row.state) &&
    Number.isFinite(row.startTime) && Number.isFinite(row.endTime),
  ).map((row) => row.state === "progressing"
    ? { ...row, state: "interrupted", endTime: Math.floor(Date.now() / 1000) }
    : row);
}

function attach(session, root, { ephemeral = false } = {}) {
  if (states.has(session)) return states.get(session);
  const storagePath = !ephemeral && session.getStoragePath?.();
  const key = storagePath && createHash("sha256").update(storagePath).digest("hex").slice(0, 16);
  const directory = path.join(root, "download-history");
  const file = key ? path.join(directory, `${key}.json`) : null;
  const records = new Map(load(file).map((row) => [row.guid, row]));
  const originalClearData = session.clearData?.bind(session);
  let flushTimer = null;
  const persist = () => {
    if (file == null) return;
    const temporary = `${file}.${randomUUID()}.tmp`;
    try {
      fs.mkdirSync(directory, { recursive: true, mode: 0o700 });
      fs.writeFileSync(temporary, JSON.stringify([...records.values()]), { mode: 0o600, flag: "wx" });
      fs.renameSync(temporary, file);
    } finally {
      try { fs.unlinkSync(temporary); } catch (error) { if (error.code !== "ENOENT") throw error; }
    }
  };
  const changed = () => {
    session.emit("download-history-changed");
    if (file == null || flushTimer != null) return;
    flushTimer = setTimeout(() => {
      flushTimer = null;
      try {
        persist();
      } catch (error) {
        console.error("[rea-download-history] persistence failed", error?.message ?? String(error));
      }
    }, 250);
    flushTimer.unref?.();
  };
  const upsert = (item, guid) => {
    const row = snapshot(item, guid, records.get(guid));
    records.delete(guid);
    records.set(guid, row);
    while (records.size > MAX_ITEMS) records.delete(records.keys().next().value);
    changed();
  };
  session.prependListener("will-download", (_event, item) => {
    const guid = item.getGUID?.() || randomUUID();
    if (typeof item.getGUID !== "function") item.getGUID = () => guid;
    upsert(item, guid);
    item.on("updated", () => upsert(item, guid));
    item.once("done", () => upsert(item, guid));
  });
  if (typeof session.getDownloadHistory !== "function") {
    session.getDownloadHistory = async () => [...records.values()].map((row) => ({ ...row }));
  }
  if (typeof session.searchDownloadHistory !== "function") {
    session.searchDownloadHistory = async ({ text = "", maxResults = 100, offset = 0 } = {}) => {
      const query = String(text).toLowerCase();
      return [...records.values()]
        .filter((row) => [row.filename, row.url, row.savePath].some((value) => value.toLowerCase().includes(query)))
        .sort((a, b) => b.startTime - a.startTime)
        .slice(Math.max(0, offset), maxResults > 0 ? Math.max(0, offset) + maxResults : undefined)
        .map((row) => ({ ...row }));
    };
  }
  if (typeof session.removeDownloadFromHistory !== "function") {
    session.removeDownloadFromHistory = async (guid) => {
      const removed = records.delete(guid);
      if (removed) changed();
      return removed;
    };
  }
  if (typeof originalClearData === "function") {
    session.clearData = async (options) => {
      if (path.basename(session.getStoragePath?.() || "") === "codex-browser-app") require("./rea-browsing-data.cjs").normalize(options);
      await originalClearData(options);
      if (options?.dataTypes == null || options.dataTypes.includes("downloads")) {
        const { start, end } = require("./rea-browser-history.cjs").interval(options?.timeRange);
        let removed = false;
        for (const [guid, row] of records) {
          const at = (row.endTime || row.startTime) * 1000;
          if (row.state !== "progressing" && at >= start && at < end) { records.delete(guid); removed = true; }
        }
        if (removed) {
          if (flushTimer != null) { clearTimeout(flushTimer); flushTimer = null; }
          persist(); session.emit("download-history-changed");
        }
      }
    };
  }
  const state = { records, file };
  states.set(session, state);
  if ([...records.values()].some((row) => row.state === "interrupted")) changed();
  return state;
}

function install(electron, root) {
  electron.app.on("session-created", (session) => attach(session, root));
  electron.app.whenReady().then(() => attach(electron.session.defaultSession, root));
}

module.exports = { attach, install, snapshot };
