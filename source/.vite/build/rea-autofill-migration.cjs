"use strict";
// Inert helpers. The legacy envelope is opened only by an explicit store import.
const fs = require("node:fs"), path = require("node:path"), { createHash } = require("node:crypto");
const FINGERPRINT = ["dev", "ino", "uid", "size", "mtimeMs", "ctimeMs"];
const identity = stat => Object.fromEntries(FINGERPRINT.map(key => [key, stat[key]]));
const sameIdentity = (stat, expected) => stat?.isFile() && !stat.isSymbolicLink() && FINGERPRINT.every(key => stat[key] === expected?.[key]);
const digest = bytes => createHash("sha256").update(bytes).digest("hex");
function readBytes(fd, size) {
  const bytes = Buffer.alloc(size); let offset = 0;
  while (offset < size) {
    const count = fs.readSync(fd, bytes, offset, size - offset, offset);
    if (!count) { bytes.fill(0); throw Error("旧记录文件在读取时已变化，请重试"); }
    offset += count;
  }
  return bytes;
}
function captureFile(source, maxBytes, label) {
  const before = fs.lstatSync(source, { throwIfNoEntry: false });
  if (!before) throw Error(label + "文件不存在");
  if (!before.isFile() || before.isSymbolicLink() || before.size > maxBytes || typeof process.getuid === "function" && before.uid !== process.getuid()) throw Error(label + "文件无效");
  const fd = fs.openSync(source, fs.constants.O_RDONLY | fs.constants.O_NOFOLLOW); let bytes, closed = false;
  try {
    if (!sameIdentity(fs.fstatSync(fd), identity(before))) throw Error(label + "文件在读取时已变化，请重试");
    bytes = readBytes(fd, before.size);
    const sourceIdentity = identity(before), sourceSha256 = digest(bytes);
    const assertUnchanged = () => {
      if (closed || !sameIdentity(fs.lstatSync(source, { throwIfNoEntry: false }), sourceIdentity) || !sameIdentity(fs.fstatSync(fd), sourceIdentity)) throw Error(label + "文件已变化，未迁入，请重试");
      const current = readBytes(fd, before.size);
      try { if (digest(current) !== sourceSha256) throw Error(label + "文件已变化，未迁入，请重试"); }
      finally { current.fill(0); }
    };
    assertUnchanged();
    return { bytes, sourceIdentity, sourceSha256, assertUnchanged,
      dispose() { if (closed) return; closed = true; bytes.fill(0); fs.closeSync(fd); } };
  } catch (error) { bytes?.fill(0); fs.closeSync(fd); throw error; }
}
function captureLegacy({ source, target, maxBytes }) {
  if (typeof source !== "string" || typeof target !== "string" || !path.isAbsolute(source) || !path.isAbsolute(target) ||
      source !== path.resolve(source) || target !== path.resolve(target) || path.basename(source) !== "vault.json" ||
      path.basename(target) !== "vault-chatnpd.json" || path.dirname(source) !== path.dirname(target) ||
      fs.realpathSync(path.dirname(source)) !== path.dirname(source)) throw Error("旧记录迁入路径无效");
  return captureFile(source, maxBytes, "旧记录");
}
function captureTarget({ file, maxBytes }) {
  if (fs.lstatSync(file, { throwIfNoEntry: false })) return captureFile(file, maxBytes, "当前记录");
  let closed = false;
  return { bytes: null, assertUnchanged() {
    if (closed || fs.lstatSync(file, { throwIfNoEntry: false })) throw Error("其他页面已保存当前记录，未迁入，请刷新后重试");
  }, dispose() { closed = true; } };
}
function mergeRecords(current, legacy, contactFields) {
  const rows = [...current], byId = new Map(rows.map(row => [row.id, row]));
  const content = row => JSON.stringify(row.kind === "password"
    ? [row.kind, row.website, row.username, row.password, row.note]
    : [row.kind, ...contactFields.map(key => row[key])]);
  const passwordKey = row => JSON.stringify([new URL(row.website).origin, row.username]);
  const passwords = new Map(rows.filter(row => row.kind === "password").map(row => [passwordKey(row), row]));
  const contacts = new Set(rows.filter(row => row.kind === "contact").map(content));
  const counts = { imported: 0, importedPasswords: 0, importedContacts: 0, duplicates: 0, conflicts: 0 };
  for (const row of legacy) {
    const existing = byId.get(row.id) ?? (row.kind === "password" ? passwords.get(passwordKey(row)) : null);
    if (existing) { counts[content(existing) === content(row) ? "duplicates" : "conflicts"]++; continue; }
    if (row.kind === "contact" && contacts.has(content(row))) { counts.duplicates++; continue; }
    const copy = { ...row }; rows.push(copy); byId.set(copy.id, copy); counts.imported++;
    if (copy.kind === "password") { passwords.set(passwordKey(copy), copy); counts.importedPasswords++; }
    else { contacts.add(content(copy)); counts.importedContacts++; }
  }
  return { records: rows, counts };
}
function alreadyImported(metadata, source) {
  if (!metadata || !/^[a-f0-9]{64}$/.test(metadata.sourceSha256 ?? "") || !metadata.sourceIdentity) return false;
  try { return sameIdentity(fs.lstatSync(source, { throwIfNoEntry: false }), metadata.sourceIdentity); }
  catch { return false; }
}
module.exports = { captureLegacy, captureTarget, mergeRecords, alreadyImported };
