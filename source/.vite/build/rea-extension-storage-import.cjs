"use strict";
const fs = require("node:fs"), fsp = require("node:fs/promises"), path = require("node:path"), { randomUUID } = require("node:crypto");
const { readStore } = require("./rea-extension-store.cjs");
const syncStore = require("./rea-extension-sync-store.cjs");
function failure(reason) { const e = Error(reason); e.reason = reason; throw e; }
function directory(file) { const info = fs.lstatSync(file, { throwIfNoEntry: false }); if (info && (!info.isDirectory() || info.isSymbolicLink())) failure("invalid_storage"); return info; }
async function snapshot({ profile, id, temporaryRoot, snapshotTree }) {
  for (const name of ["Local Extension Settings", "Sync Extension Settings"]) directory(path.join(profile, name));
  const sync = path.join(profile, "Sync Extension Settings", id);
  let savedSync;
  if (directory(sync)) {
    const destination = path.join(temporaryRoot, "sync-store"), tree = await snapshotTree(sync, destination);
    let data;
    try { data = readStore(destination, { includeValues: true }); syncStore.validate(data.values); }
    catch { failure("invalid_storage_sync"); }
    savedSync = { path: destination, tree, data };
  }
  const local = path.join(profile, "Local Extension Settings", id);
  if (!directory(local)) return savedSync ? { sync: savedSync } : null;
  const destination = path.join(temporaryRoot, "local-store"), tree = await snapshotTree(local, destination);
  const data = readStore(destination);
  return { path: destination, tree, data, ...(savedSync ? { sync: savedSync } : {}) };
}
function journal(file, value) {
  const temp = file + "." + randomUUID() + ".tmp";
  try { fs.writeFileSync(temp, JSON.stringify(value), { flag: "wx", mode: 0o600 }); fs.renameSync(temp, file); }
  finally { fs.rmSync(temp, { force: true }); }
}
function expectedPath(session, electronData) {
  const actual = session.getStoragePath?.() ?? session.storagePath;
  const profiles = require("./rea-browser-profiles.cjs"), id = profiles.profileIdForSession(session);
  if (!id || !profiles.isBrowserSession(session)) failure("storage_profile_mismatch");
  const expected = path.join(electronData, "Partitions", profiles.partitionForProfile(id).slice(8));
  if (actual !== expected || !directory(actual) || fs.realpathSync(actual) !== actual) failure("storage_profile_mismatch");
  return actual;
}
function recover({ session, electronData, home, entries }) {
  const file = path.join(home, "browser-extensions", "store-import-journal.json");
  if (!fs.existsSync(file)) return;
  const value = JSON.parse(fs.readFileSync(file, "utf8")), root = expectedPath(session, electronData);
  const paths = value.version === 1 ? [{ kind: "local", destination: value.destination }] : value.destinations;
  if (![1, 2].includes(value.version) || !/^[a-p]{32}$/.test(value.id) || !Array.isArray(paths) || !paths.length || paths.length > 2 ||
      new Set(paths.map(p => p.kind)).size !== paths.length || paths.some(p => p.destination !== (p.kind === "local" ? path.join(root, "Local Extension Settings", value.id) : p.kind === "sync" ? path.dirname(syncStore.fileFor(home, value.id)) : null)) ||
      !value.extensionPath?.startsWith(path.join(home, "browser-extensions", "imported") + path.sep)) failure("invalid_storage");
  const committed = entries.some(e => e.id === value.id && e.path === value.extensionPath && e.imported);
  for (const item of paths) if (!committed && directory(item.destination)) {
    // A process exit between storage installation and registry commit must not
    // destroy newly written data. Preserve it before retrying a fresh import.
    const backup = path.join(home, "browser-extensions", "recovered-store-imports");
    fs.mkdirSync(backup, { recursive: true, mode: 0o700 });
    fs.renameSync(item.destination, path.join(backup, value.id + "." + item.kind + "." + randomUUID()));
  }
  fs.rmSync(file);
}
async function install({ session, electronData, home, plan, touchedIds }) {
  if (!plan.storage) return { commit() {}, rollback() {} };
  const root = expectedPath(session, electronData), destinations = [], receipt = {};
  if (plan.storage.path) {
    const data = readStore(plan.storage.path); if (data.semanticSha256 !== plan.storage.data.semanticSha256) failure("invalid_storage");
    receipt.local = { keys: data.keys, sourceSha256: data.semanticSha256 };
    destinations.push({ kind: "local", source: plan.storage.path, destination: path.join(root, "Local Extension Settings", plan.id) });
  }
  if (plan.storage.sync) {
    const data = readStore(plan.storage.sync.path, { includeValues: true });
    if (data.semanticSha256 !== plan.storage.sync.data.semanticSha256) failure("invalid_storage");
    let state; try { state = syncStore.empty(data.values); } catch { failure("invalid_storage_sync"); }
    receipt.sync = { keys: data.keys, sourceSha256: data.semanticSha256, cloudSync: false };
    destinations.push({ kind: "sync", state, destination: path.dirname(syncStore.fileFor(home, plan.id)) });
  }
  if (touchedIds.has(plan.id)) failure("storage_conflict");
  for (const item of destinations) {
    const parent = path.dirname(item.destination); directory(parent); fs.mkdirSync(parent, { recursive: true, mode: 0o700 });
    if (fs.realpathSync(parent) !== parent) failure("invalid_storage");
    if (fs.existsSync(item.destination)) failure("storage_conflict");
  }
  const file = path.join(home, "browser-extensions", "store-import-journal.json");
  if (fs.existsSync(file)) failure("storage_conflict");
  journal(file, { version: 2, id: plan.id, extensionPath: plan.path, destinations: destinations.map(({ kind, destination }) => ({ kind, destination })) });
  const owned = [];
  try {
    for (const item of destinations) {
      await fsp.mkdir(item.destination, { mode: 0o700 }); owned.push(item.destination);
      if (item.kind === "local") await fsp.rename(item.source, item.destination);
      else syncStore.write(path.join(item.destination, "state.json"), item.state);
    }
  } catch (error) { for (const destination of owned) await fsp.rm(destination, { recursive: true, force: true }); fs.rmSync(file, { force: true }); throw error; }
  return {
    receipt,
    commit() { fs.rmSync(file, { force: true }); },
    rollback() {
      // The native ValueStore may retain handles after unload. The journal
      // makes this directory recoverable before any load on the next startup.
      if (!touchedIds.has(plan.id)) { for (const destination of owned) fs.rmSync(destination, { recursive: true, force: true }); fs.rmSync(file, { force: true }); }
    },
  };
}
module.exports = { snapshot, install, recover };
