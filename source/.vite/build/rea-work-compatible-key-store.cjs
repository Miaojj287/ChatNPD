"use strict";
// Pure on import. Only an authenticated compatible request loads this store.
const fs = require("node:fs"), path = require("node:path");
const { randomBytes, randomUUID, createHash } = require("node:crypto");
const MAX_BYTES = 65536, FORMAT = "chatnpd-work-compatible-os-key-v2";
const record = value => value !== null && typeof value === "object" && !Array.isArray(value);
const fail = () => { throw Object.assign(Error("工作模型本地私有上下文的系统保护或文件身份未确认，原上下文保留；未替换密钥或重发请求"), { code: "WORK_COMPATIBLE_KEY" }); };
const hash = value => createHash("sha256").update(value).digest("hex");
const fingerprint = info => [info.dev, info.ino, info.uid, info.mode, info.nlink, info.size, info.mtimeMs, info.ctimeMs];
const same = (left, right) => JSON.stringify(fingerprint(left)) === JSON.stringify(fingerprint(right));
const owner = info => typeof process.getuid === "function" && info.uid === process.getuid();
function createCompatibleKeyStore({ home, protection } = {}) {
  if (typeof process.getuid !== "function" || !Number.isInteger(fs.constants.O_NOFOLLOW)
    || typeof home !== "string" || !path.isAbsolute(home) || !record(protection)
    || ["isAsyncEncryptionAvailable", "encryptStringAsync", "decryptStringAsync"].some(name => typeof protection[name] !== "function")) fail();
  home = path.resolve(home);
  const directory = path.join(home, "rea-work-compatible-context-v2"), file = path.join(directory, "master-key.os-protected.json");
  const homeHash = hash(home), uid = process.getuid();
  let closed = false, material = null, loading = null;
  const active = assertCurrent => { if (closed || typeof assertCurrent !== "function") fail(); assertCurrent(); };
  function checkedDirectory(filename) {
    const info = fs.lstatSync(filename, { throwIfNoEntry: false });
    if (!info || !info.isDirectory() || info.isSymbolicLink() || !owner(info) || info.mode & 0o077 || fs.realpathSync(filename) !== filename) fail();
    return info;
  }
  function currentDirectories(snapshot) {
    const nowHome = checkedDirectory(home), nowDirectory = checkedDirectory(directory);
    if (snapshot && ["dev", "ino", "uid", "mode"].some(key => nowHome[key] !== snapshot.home[key] || nowDirectory[key] !== snapshot.directory[key])) fail();
    return { home: nowHome, directory: nowDirectory };
  }
  function initializeDirectory() {
    checkedDirectory(home);
    try { fs.mkdirSync(directory, { mode: 0o700 }); } catch (error) { if (error.code !== "EEXIST") throw error; }
    return currentDirectories();
  }
  function readEnvelope(snapshot) {
    currentDirectories(snapshot);
    const initial = fs.lstatSync(file, { throwIfNoEntry: false });
    if (!initial) return null;
    if (!initial.isFile() || initial.isSymbolicLink() || !owner(initial) || initial.mode & 0o077 || initial.nlink !== 1 || initial.size <= 0 || initial.size > MAX_BYTES) fail();
    let fd, bytes;
    try {
      fd = fs.openSync(file, fs.constants.O_RDONLY | fs.constants.O_NOFOLLOW);
      const before = fs.fstatSync(fd); if (!same(initial, before)) fail();
      const buffer = Buffer.alloc(MAX_BYTES + 1), size = fs.readSync(fd, buffer, 0, buffer.length, 0);
      bytes = buffer.subarray(0, size); const after = fs.fstatSync(fd), named = fs.lstatSync(file);
      if (size > MAX_BYTES || after.size > MAX_BYTES) fail();
      if (!same(before, after) || !same(after, named) || bytes.length !== after.size) fail();
      currentDirectories(snapshot);
      const value = JSON.parse(new TextDecoder("utf-8", { fatal: true }).decode(bytes));
      if (!record(value) || Object.keys(value).sort().join(",") !== "ciphertext,format,version" || value.version !== 2 || value.format !== FORMAT
        || typeof value.ciphertext !== "string" || !/^[A-Za-z0-9+/]+={0,2}$/.test(value.ciphertext)) fail();
      const ciphertext = Buffer.from(value.ciphertext, "base64");
      if (ciphertext.length < 16 || ciphertext.length > MAX_BYTES || ciphertext.toString("base64") !== value.ciphertext) { ciphertext.fill(0); fail(); }
      return { ciphertext, snapshot: after, digest: hash(bytes) };
    } finally { bytes?.fill(0); if (fd !== undefined) fs.closeSync(fd); }
  }
  async function available(assertCurrent) {
    active(assertCurrent);
    if (await protection.isAsyncEncryptionAvailable() !== true) fail();
    active(assertCurrent);
  }
  async function decode(envelope, snapshot, assertCurrent) {
    let decoded, key, stableOwner;
    try {
      await available(assertCurrent);
      decoded = await protection.decryptStringAsync(envelope.ciphertext); active(assertCurrent);
      if (!record(decoded) || typeof decoded.result !== "string" || Buffer.byteLength(decoded.result) > 2048) fail();
      const value = JSON.parse(decoded.result);
      if (!record(value) || Object.keys(value).sort().join(",") !== "adapter,homeHash,key,owner,uid,version" || value.version !== 2
        || value.adapter !== FORMAT || value.homeHash !== homeHash || value.uid !== uid
        || typeof value.key !== "string" || typeof value.owner !== "string") fail();
      key = Buffer.from(value.key, "base64"), stableOwner = Buffer.from(value.owner, "base64");
      if (key.length !== 32 || stableOwner.length !== 32 || key.toString("base64") !== value.key || stableOwner.toString("base64") !== value.owner) fail();
      const current = readEnvelope(snapshot);
      try { if (!current || current.digest !== envelope.digest || !same(current.snapshot, envelope.snapshot)) fail(); }
      finally { current?.ciphertext.fill(0); }
      active(assertCurrent);
      const result = { version: 2, key, owner: stableOwner, homeHash,
        guard: { directories: snapshot, file: envelope.snapshot, digest: envelope.digest } };
      key = stableOwner = null; return result;
    } finally { key?.fill(0); stableOwner?.fill(0); envelope.ciphertext.fill(0); decoded = null; }
  }
  async function create(snapshot, assertCurrent) {
    const key = randomBytes(32), stableOwner = randomBytes(32);
    let encrypted, bytes, fd, temporary, temporaryIdentity;
    const removeTemporary = () => {
      if (!temporary || !temporaryIdentity) return;
      currentDirectories(snapshot);
      const named = fs.lstatSync(temporary, { throwIfNoEntry: false });
      if (named && (!named.isFile() || named.isSymbolicLink() || !owner(named) || named.dev !== temporaryIdentity.dev || named.ino !== temporaryIdentity.ino)) fail();
      if (named) fs.unlinkSync(temporary);
      temporary = undefined;
    };
    try {
      active(assertCurrent);
      // New encrypted local state only. Existing ciphertext reads never ask the
      // OS facade to initialize or replace its encryption key.
      await protection.ensureEncryptionKeyForNewStore?.(); await available(assertCurrent);
      encrypted = await protection.encryptStringAsync(JSON.stringify({ version: 2, adapter: FORMAT, homeHash, uid,
        key: key.toString("base64"), owner: stableOwner.toString("base64") }));
      active(assertCurrent); currentDirectories(snapshot);
      if (!Buffer.isBuffer(encrypted) || encrypted.length < 16 || encrypted.length > MAX_BYTES / 2) fail();
      bytes = Buffer.from(JSON.stringify({ version: 2, format: FORMAT, ciphertext: encrypted.toString("base64") }) + "\n");
      temporary = path.join(directory, ".master-key-" + randomUUID() + ".tmp");
      fd = fs.openSync(temporary, fs.constants.O_WRONLY | fs.constants.O_CREAT | fs.constants.O_EXCL | fs.constants.O_NOFOLLOW, 0o600);
      temporaryIdentity = fs.fstatSync(fd);
      fs.writeFileSync(fd, bytes); fs.fsyncSync(fd);
      const written = fs.fstatSync(fd);
      if (!written.isFile() || !owner(written) || written.nlink !== 1 || written.mode & 0o077 || written.size !== bytes.length) fail();
      fs.closeSync(fd); fd = undefined;
      active(assertCurrent); currentDirectories(snapshot);
      // Atomic no-replace publication. A competing valid writer wins once;
      // its existing OS ciphertext is read rather than overwritten/rekeyed.
      try { fs.linkSync(temporary, file); } catch (error) { if (error.code !== "EEXIST") throw error; }
      removeTemporary();
      const directoryFd = fs.openSync(directory, fs.constants.O_RDONLY | fs.constants.O_NOFOLLOW);
      try { fs.fsyncSync(directoryFd); } finally { fs.closeSync(directoryFd); }
      const published = readEnvelope(snapshot); if (!published) fail();
      return await decode(published, snapshot, assertCurrent);
    } finally { key.fill(0); stableOwner.fill(0); encrypted?.fill(0); bytes?.fill(0); if (fd !== undefined) fs.closeSync(fd); removeTemporary(); }
  }
  function check(assertCurrent) {
    active(assertCurrent); if (!material) fail();
    currentDirectories(material.guard.directories);
    const named = fs.lstatSync(file, { throwIfNoEntry: false });
    if (!named || !same(named, material.guard.file)) fail();
  }
  return Object.freeze({
    async load({ assertCurrent } = {}) {
      active(assertCurrent);
      if (!material) {
        loading ??= (async () => { const snapshot = initializeDirectory(), envelope = readEnvelope(snapshot); let result;
          try { result = envelope ? await decode(envelope, snapshot, assertCurrent) : await create(snapshot, assertCurrent); active(assertCurrent); return material = result; }
          catch (error) { result?.key.fill(0); result?.owner.fill(0); if (error.code === "WORK_COMPATIBLE_KEY") throw error; fail(); }
        })().finally(() => { loading = null; });
        await loading;
      }
      check(assertCurrent);
      return { version: 2, key: Buffer.from(material.key), owner: Buffer.from(material.owner), homeHash: material.homeHash };
    },
    check({ assertCurrent } = {}) { check(assertCurrent); },
    close() { closed = true; material?.key.fill(0); material?.owner.fill(0); material = null; },
  });
}
module.exports = { createCompatibleKeyStore };
