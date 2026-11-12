"use strict";

// Keep ChatNPD's existing stores visible alongside the original native APIs.
// These functions operate on supplied snapshots; they never open a profile.
const unique = values => [...new Set(values)];
function page(rows, { offset = 0, maxResults = 100 } = {}) {
  if (!Number.isSafeInteger(offset) || offset < 0 || !Number.isSafeInteger(maxResults) || maxResults < 0) throw TypeError("Invalid browser history pagination");
  return rows.slice(offset, maxResults > 0 ? offset + maxResults : undefined);
}
function arrays(nativeRows, legacyRows) {
  if (!Array.isArray(nativeRows) || !Array.isArray(legacyRows)) throw Error("Browser history snapshot is unavailable");
}
function visits(nativeRows, legacyRows, options = {}) {
  arrays(nativeRows, legacyRows);
  const rows = new Map();
  for (const row of [...legacyRows, ...nativeRows]) {
    const visitTime = row?.visitTime ?? row?.lastVisitTime;
    if (typeof row?.url !== "string" || !Number.isFinite(visitTime)) continue;
    rows.set(`${row.url}\0${visitTime}`, { ...row, visitTime, lastVisitTime: row.lastVisitTime ?? visitTime });
  }
  const sorted = [...rows.values()].sort((a, b) => b.visitTime - a.visitTime || a.url.localeCompare(b.url));
  const seen = new Set();
  return page(options.deduplicateByDay ? sorted.filter(row => {
    const key = `${row.url}\0${new Date(row.visitTime).toDateString()}`;
    if (seen.has(key)) return false; seen.add(key); return true;
  }) : sorted, options);
}
function downloads(nativeRows, legacyRows) {
  arrays(nativeRows, legacyRows);
  const rows = new Map();
  for (const row of [...legacyRows, ...nativeRows]) if (typeof row?.guid === "string" && row.guid) rows.set(row.guid, { ...row });
  return [...rows.values()].sort((a, b) => b.startTime - a.startTime || a.guid.localeCompare(b.guid));
}
function downloadQuery(rows, options = {}) {
  const text = String(options.text ?? "").toLowerCase();
  return page(rows.filter(row => [row.filename, row.url, row.savePath].some(value => String(value ?? "").toLowerCase().includes(text))), options);
}
function downloadStore({ nativeRead, legacyRead, nativeRemove, legacyRemove }) {
  const native = async () => nativeRead ? await nativeRead() : [];
  return {
    read: async () => downloads(await native(), legacyRead()),
    async remove(guid) {
      const rows = await native(); arrays(rows, []);
      const nativeHas = rows.some(row => row.guid === guid);
      if (nativeHas && (!nativeRemove || await nativeRemove(guid) !== true)) return false;
      const legacyRemoved = await legacyRemove(guid);
      return nativeHas || legacyRemoved;
    },
  };
}
function toolbar(nativeState, entries, isLive, ready) {
  const original = nativeState ?? {}, local = new Map(entries.map(entry => [entry.id, entry]));
  const nativePins = Array.isArray(original.pinnedExtensionIds) ? original.pinnedExtensionIds : [];
  const nativeStored = Array.isArray(original.storedPinnedExtensionIds) ? original.storedPinnedExtensionIds : nativePins;
  const forced = Array.isArray(original.forcePinnedExtensionIds) ? original.forcePinnedExtensionIds : [];
  return { ...original, ready: ready && original.ready !== false,
    pinnedExtensionIds: unique([...nativePins.filter(id => !local.has(id) || local.get(id).pinned), ...forced, ...entries.filter(entry => entry.enabled && entry.pinned && isLive(entry.id)).map(entry => entry.id)]),
    storedPinnedExtensionIds: unique([...nativeStored.filter(id => !local.has(id) || local.get(id).pinned), ...entries.filter(entry => entry.pinned).map(entry => entry.id)]),
    forcePinnedExtensionIds: original.forcePinnedExtensionIds ?? [] };
}
function topSites(nativeRows, legacyRows, blockedUrls) {
  arrays(nativeRows, legacyRows); const blocked = new Set(blockedUrls), seen = new Set();
  return [...nativeRows, ...legacyRows].filter(row => {
    if (typeof row?.url !== "string" || blocked.has(row.url) || seen.has(row.url)) return false;
    seen.add(row.url); return true;
  }).map(row => ({ ...row }));
}
module.exports = { visits, downloads, downloadQuery, downloadStore, toolbar, topSites };
