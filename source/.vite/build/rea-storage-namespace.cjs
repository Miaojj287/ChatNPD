"use strict";
// Pure on import. No safeStorage getter, credential read or migration runs here.
const fs = require("node:fs"), path = require("node:path"), { randomUUID } = require("node:crypto");
const APP_NAME = "ChatNPD";
const COPY_ENTRIES = Object.freeze(["Preferences", "Local Storage", "IndexedDB", "Session Storage", "WebStorage", "Local Extension Settings", "Session Extension Settings", "Extension State", "Service Worker", "blob_storage", "databases", "Sessions"]);
const CRYPTO_EXCLUSIONS = Object.freeze(["Cookies", "Cookies-journal", "Cookies-wal", "Cookies-shm", "Local State", "Login Data", "Login Data-journal", "Login Data-wal", "Login Data-shm", "Network"]);
function absolute(value, label) {
  if (typeof value !== "string" || !path.isAbsolute(value)) throw new TypeError(label + " must be absolute");
  return path.resolve(value);
}
function namespacePaths({ dataRoot, codexHome }) {
  dataRoot = absolute(dataRoot, "dataRoot"); codexHome = absolute(codexHome, "codexHome");
  return Object.freeze({ appName: APP_NAME, userData: path.join(dataRoot, "electron"), legacySessionData: path.join(dataRoot, "electron"), sessionData: path.join(dataRoot, "electron-session-chatnpd-v1"),
    legacyVault: path.join(codexHome, "browser-autofill", "vault.json"), vault: path.join(codexHome, "browser-autofill", "vault-chatnpd.json") });
}
function createLazySafeStorage(electron, { expectedSessionData, waitMs = 1000 } = {}) {
  let target = null, closed = false;
  let nativeBindingMissing = false;
  let checks = 0, lastAvailability = null, lastAvailabilityType = null, lastWaitMs = null;
  if (expectedSessionData != null) expectedSessionData = absolute(expectedSessionData, "expectedSessionData");
  function getTarget() {
    if (closed) throw Error("加密服务已关闭");
    if (electron.app.getName() !== APP_NAME || expectedSessionData != null && path.resolve(electron.app.getPath("sessionData")) !== expectedSessionData) throw Error("加密存储身份尚未隔离");
    if (target) return target;
    try { target = electron.safeStorage; }
    catch (error) {
      const fallback = require("./rea-safe-storage-fallback.cjs");
      if (!fallback.isMissingSafeStorageBinding(error)) throw error;
      nativeBindingMissing = true;
      target = fallback.createSafeStorage(electron, { expectedSessionData });
    }
    return target;
  }
  const facade = {
    async ensureEncryptionKeyForNewStore() {
      const storage = getTarget();
      // Only the explicit first save of a new ChatNPD store invokes this.
      // Existing ciphertext reads never initialize a replacement key.
      if (nativeBindingMissing && typeof storage.ensureEncryptionKeyForNewStore === "function")
        await storage.ensureEncryptionKeyForNewStore();
    },
    async isAsyncEncryptionAvailable() {
      const storage = getTarget();
      if (typeof storage.isAsyncEncryptionAvailable !== "function") return false;
      const started = Date.now();
      const stop = Date.now() + Math.max(0, Math.min(1500, Number.isFinite(waitMs) ? waitMs : 1000));
      while (!closed) {
        const available = storage.isAsyncEncryptionAvailable();
        checks += 1; lastAvailabilityType = typeof available;
        // Electron 42 returns a boolean; newer runtimes return a Promise.
        // Never treat a Promise object itself as encryption availability.
        if (available != null && typeof available.then === "function") {
          let timer;
          try { lastAvailability = await Promise.race([available,
            new Promise(resolve => { timer = setTimeout(() => resolve(false), Math.max(0, stop - Date.now())); })]); }
          finally { clearTimeout(timer); }
        } else lastAvailability = available;
        lastWaitMs = Date.now() - started;
        if (lastAvailability === true) return true;
        if (Date.now() >= stop) return false;
        await new Promise(resolve => setTimeout(resolve, 20));
      }
      return false;
    },
    encryptStringAsync(...args) { const storage = getTarget(); return Reflect.apply(storage.encryptStringAsync, storage, args); },
    decryptStringAsync(...args) { const storage = getTarget(); return Reflect.apply(storage.decryptStringAsync, storage, args); },
    diagnostics() {
      // Inspect only the already acquired object. This never initializes an
      // encryptor, reads credentials, or invokes the synchronous keychain API.
      return { appReady: electron.app.isReady(), isolatedName: electron.app.getName() === APP_NAME,
        isolatedSessionData: expectedSessionData == null || path.resolve(electron.app.getPath("sessionData")) === expectedSessionData,
        targetAcquired: target != null, nativeBindingMissing, closed, checks, lastAvailability, lastAvailabilityType, lastWaitMs,
        asyncAvailabilityMethod: target == null ? null : typeof target.isAsyncEncryptionAvailable,
        asyncEncryptMethod: target == null ? null : typeof target.encryptStringAsync,
        asyncDecryptMethod: target == null ? null : typeof target.decryptStringAsync };
    },
    dispose() { closed = true; if (nativeBindingMissing) target?.dispose(); target = null; }
  };
  return Object.freeze(facade);
}
function legacyStorageState({ legacyVault, vault }) {
  const old = fs.lstatSync(absolute(legacyVault, "legacyVault"), { throwIfNoEntry: false });
  const current = fs.lstatSync(absolute(vault, "vault"), { throwIfNoEntry: false });
  if (old?.isSymbolicLink() || current?.isSymbolicLink()) throw Error("加密存储路径无效");
  return Object.freeze({ legacyVaultPresent: old?.isFile() === true, currentVaultPresent: current?.isFile() === true,
    legacyMigrationRequired: old?.isFile() === true, legacyAutomaticDecrypt: false, legacyRecordsAvailable: false });
}
function prepareSessionNamespace({ legacySessionData, sessionData, applicationStopped = false }) {
  if (applicationStopped !== true) throw Error("Only copy session storage after the application has stopped");
  const source = absolute(legacySessionData, "legacySessionData"), destination = absolute(sessionData, "sessionData");
  if (source === destination || destination.startsWith(source + path.sep)) throw Error("New session namespace must be separate");
  const sourceStat = fs.lstatSync(source, { throwIfNoEntry: false });
  if (!sourceStat?.isDirectory() || sourceStat.isSymbolicLink()) throw Error("Legacy session root must be a real directory");
  if (fs.lstatSync(destination, { throwIfNoEntry: false })) throw Error("New session namespace already exists; do not overwrite");
  const stage = path.join(path.dirname(destination), ".chatnpd-session-stage-" + randomUUID());
  fs.mkdirSync(stage, { mode: 0o700 });
  let files = 0, bytes = 0; const copiedEntries = [];
  function copy(from, to, depth = 0) {
    if (depth > 64 || files > 100000) throw Error("Session copy exceeds metadata budget");
    const stat = fs.lstatSync(from);
    if (stat.isSymbolicLink() || !stat.isFile() && !stat.isDirectory()) throw Error("Session copy contains unsupported filesystem entry");
    if (stat.isDirectory()) {
      fs.mkdirSync(to, { mode: 0o700 });
      for (const name of fs.readdirSync(from)) copy(path.join(from, name), path.join(to, name), depth + 1);
    } else {
      fs.copyFileSync(from, to, fs.constants.COPYFILE_EXCL);
      fs.chmodSync(to, 0o600); files += 1; bytes += stat.size;
    }
  }
  function context(from, to, label) {
    for (const entry of COPY_ENTRIES) {
      const origin = path.join(from, entry);
      if (!fs.lstatSync(origin, { throwIfNoEntry: false })) continue;
      copy(origin, path.join(to, entry)); copiedEntries.push({ context: label, entry });
    }
  }
  try {
    context(source, stage, "default");
    const partitions = path.join(source, "Partitions"), partStat = fs.lstatSync(partitions, { throwIfNoEntry: false });
    if (partStat) {
      if (!partStat.isDirectory() || partStat.isSymbolicLink()) throw Error("Partition root must be a real directory");
      const next = path.join(stage, "Partitions"); fs.mkdirSync(next, { mode: 0o700 });
      for (const name of fs.readdirSync(partitions)) {
        const from = path.join(partitions, name), stat = fs.lstatSync(from);
        if (!stat.isDirectory() || stat.isSymbolicLink()) throw Error("Partition must be a real directory");
        const to = path.join(next, name); fs.mkdirSync(to, { mode: 0o700 }); context(from, to, name);
      }
    }
    const receipt = { version: 1, appName: APP_NAME, legacyRetained: true, legacyAutomaticDecrypt: false, legacyCookieMigrationRequired: true, copiedEntries, fileCount: files, byteCount: bytes };
    fs.writeFileSync(path.join(stage, ".chatnpd-session-namespace.json"), JSON.stringify(receipt, null, 2) + "\n", { flag: "wx", mode: 0o600 });
    fs.renameSync(stage, destination);
    return receipt;
  } catch (error) { fs.rmSync(stage, { recursive: true, force: true }); throw error; }
}
module.exports = { APP_NAME, COPY_ENTRIES, CRYPTO_EXCLUSIONS, namespacePaths, createLazySafeStorage, legacyStorageState, prepareSessionNamespace };
