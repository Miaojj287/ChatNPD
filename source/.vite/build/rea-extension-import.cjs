"use strict";
const fs = require("node:fs");
const fsp = require("node:fs/promises");
const path = require("node:path");
const { createHash, createPublicKey } = require("node:crypto");
const MAX_FILES = 15000, MAX_BYTES = 128 * 1024 * 1024;
class ImportFailure extends Error { constructor(reason) { super(reason); this.reason = reason; } }
const fail = reason => { throw new ImportFailure(reason); };
function same(a, b) { return a.dev === b.dev && a.ino === b.ino && a.size === b.size && a.mtimeMs === b.mtimeMs && a.ctimeMs === b.ctimeMs; }
function json(file) {
  const fd = fs.openSync(file, fs.constants.O_RDONLY | fs.constants.O_NOFOLLOW);
  try {
    const before = fs.fstatSync(fd); if (!before.isFile() || before.size > 16 * 1024 * 1024) fail("invalid_metadata");
    const data = fs.readFileSync(fd, "utf8"), after = fs.fstatSync(fd);
    if (!same(before, after) || !same(before, fs.lstatSync(file))) fail("profile_changed");
    return { value: JSON.parse(data), file, info: before };
  } finally { fs.closeSync(fd); }
}
function settings(directory) {
  const preferences = json(path.join(directory, "Preferences"));
  const securePath = path.join(directory, "Secure Preferences");
  const secure = fs.existsSync(securePath) ? json(securePath) : null;
  const entries = secure?.value.extensions?.settings ?? preferences.value.extensions?.settings ?? {};
  const pinned = preferences.value.extensions?.pinned_extensions ?? [];
  if (!entries || typeof entries !== "object" || Array.isArray(entries) || Object.keys(entries).length > 200 ||
      !Array.isArray(pinned) || pinned.some(id => typeof id !== "string")) fail("invalid_metadata");
  return { entries, pinned, sources: [preferences, ...secure ? [secure] : []] };
}
function extensionID(key) {
  if (typeof key !== "string" || !/^[A-Za-z0-9+/]+={0,2}$/.test(key)) fail("invalid_manifest");
  const bytes = Buffer.from(key, "base64");
  try { createPublicKey({ key: bytes, format: "der", type: "spki" }); } catch { fail("invalid_manifest"); }
  return createHash("sha256").update(bytes).digest("hex").slice(0, 32).replace(/[0-9a-f]/g, n => String.fromCharCode(97 + parseInt(n, 16)));
}
function directoryInProfile(profile, relative) {
  if (typeof relative !== "string" || path.isAbsolute(relative)) fail("invalid_metadata");
  const pieces = relative.split(/[\\/]/);
  if (pieces.some(p => !p || p === "." || p === "..")) fail("invalid_metadata");
  const segments = pieces[0] === "Extensions" ? pieces : ["Extensions", ...pieces];
  let current = profile;
  for (const segment of segments) {
    current = path.join(current, segment); let info; try { info = fs.lstatSync(current); } catch { fail("missing_files"); }
    if (!info.isDirectory() || info.isSymbolicLink()) fail("invalid_files");
  }
  return current;
}
function list(value) {
  if (!Array.isArray(value) || value.some(s => typeof s !== "string")) fail("invalid_permissions");
  return [...new Set(value)];
}
function validatePermissions(manifest, saved) {
  if (saved.withholding_permissions === true || saved.withholding_permissions != null && saved.withholding_permissions !== false ||
      saved.incognito === true || saved.allow_file_access === true || saved.file_access === true ||
      (saved.content_settings?.length ?? 0) > 0 || (saved.incognito_content_settings?.length ?? 0) > 0) fail("unsupported_permissions");
  const active = saved.active_permissions;
  if (!active || typeof active !== "object") fail("invalid_permissions");
  const allPermissions = list(manifest.permissions ?? []), requiredApi = allPermissions.filter(p => !p.includes("://") && p !== "<all_urls>");
  const declaredHosts = [...allPermissions.filter(p => p.includes("://") || p === "<all_urls>"), ...list(manifest.host_permissions ?? []),
    ...(manifest.content_scripts ?? []).flatMap(s => list(s.matches ?? []))];
  const api = list(active.api ?? []), hosts = [...list(active.explicit_host ?? []), ...list(active.scriptable_host ?? [])];
  if (requiredApi.some(p => !api.includes(p)) || api.some(p => !requiredApi.includes(p)) ||
      declaredHosts.some(p => !hosts.includes(p)) || hosts.some(p => !declaredHosts.includes(p)) ||
      (active.manifest_permissions?.length ?? 0) > 0 || (manifest.optional_permissions?.length ?? 0) > 0 ||
      (manifest.optional_host_permissions?.length ?? 0) > 0 || (saved.runtime_granted_permissions?.explicit_host?.length ?? 0) > 0) fail("unsupported_permissions");
  if (manifest.requirements || manifest.import || manifest.export || manifest.native_modules) fail("unsupported_requirements");
}
function enabled(saved) {
  if (saved.state === 0 || saved.state === 1) return saved.state === 1;
  if (Array.isArray(saved.disable_reasons) && saved.disable_reasons.every(n => Number.isInteger(n) && n > 0)) return saved.disable_reasons.length === 0;
  if (Number.isInteger(saved.disable_reasons) && saved.disable_reasons >= 0) return saved.disable_reasons === 0;
  fail("invalid_permissions");
}
function extension(profile, id, saved, pinned) {
  if (!/^[a-p]{32}$/.test(id) || !saved || typeof saved !== "object") fail("invalid_metadata");
  if ([4, 6, 9].includes(saved.location)) fail("managed_extension");
  if (saved.location === 5 || saved.location === 10) fail("chrome_component");
  if (saved.location !== 1 || saved.from_bookmark) fail("unsupported_installation");
  const source = directoryInProfile(profile, saved.path);
  const manifest = json(path.join(source, "manifest.json")).value;
  if (![2, 3].includes(manifest.manifest_version) || typeof manifest.name !== "string" ||
      !/^\d+(?:\.\d+){0,3}$/.test(manifest.version ?? "") || manifest.app || manifest.theme ||
      extensionID(manifest.key) !== id || manifest.key !== saved.manifest?.key || manifest.version !== saved.manifest?.version ||
      manifest.manifest_version !== saved.manifest?.manifest_version) fail("invalid_manifest");
  validatePermissions(manifest, saved);
  return { id, source, manifest, enabled: enabled(saved), pinned: pinned.includes(id), name: manifest.name,
    permissionSummary: [...new Set([...(manifest.permissions ?? []), ...(manifest.host_permissions ?? []),
      ...(manifest.content_scripts ?? []).flatMap(s => s.matches ?? [])])] };
}
async function snapshotTree(source, destination) {
  const recorded = [], hash = createHash("sha256"); let files = 0, bytes = 0;
  async function copy(from, to, relative, depth) {
    if (depth > 20) fail("invalid_files");
    const before = await fsp.lstat(from);
    if (before.isSymbolicLink() || (!before.isFile() && !before.isDirectory())) fail("invalid_files");
    if (recorded.length >= MAX_FILES) fail("invalid_files");
    recorded.push({ file: from, info: before });
    if (before.isDirectory()) {
      await fsp.mkdir(to, { mode: 0o700 });
      for (const name of (await fsp.readdir(from)).sort()) await copy(path.join(from, name), path.join(to, name), relative + "/" + name, depth + 1);
    } else {
      files++; bytes += before.size;
      if (files > MAX_FILES || bytes > MAX_BYTES || before.size > 32 * 1024 * 1024) fail("invalid_files");
      const input = await fsp.open(from, fs.constants.O_RDONLY | fs.constants.O_NOFOLLOW); let output;
      try {
        if (!same(before, await input.stat())) fail("profile_changed");
        output = await fsp.open(to, "wx", 0o600); const buffer = Buffer.alloc(1024 * 1024); let at = 0;
        hash.update(relative + "\0" + before.size + "\0");
        while (at < before.size) {
          const { bytesRead } = await input.read(buffer, 0, Math.min(buffer.length, before.size - at), at);
          if (!bytesRead) fail("profile_changed");
          const chunk = buffer.subarray(0, bytesRead); hash.update(chunk);
          let written = 0; while (written < bytesRead) written += (await output.write(chunk, written, bytesRead - written, at + written)).bytesWritten;
          at += bytesRead;
        }
        if (!same(before, await input.stat())) fail("profile_changed");
      } finally { await input.close(); await output?.close(); }
    }
    if (!same(before, await fsp.lstat(from))) fail("profile_changed");
  }
  await copy(source, destination, "", 0);
  const verifySource = async () => { for (const record of recorded) if (!same(record.info, await fsp.lstat(record.file))) fail("profile_changed"); };
  await verifySource();
  return { files, bytes, sha256: hash.digest("hex"), verifySource };
}
async function importExtensions({ profile, targetRoot, install, isClosed = () => false }) {
  const profileInfo = await fsp.lstat(profile);
  if (!profileInfo.isDirectory() || profileInfo.isSymbolicLink() || await fsp.realpath(profile) !== profile) fail("invalid_metadata");
  const data = settings(profile), keys = Object.keys(data.entries);
  const result = { status: "success", discovered: keys.length, imported: 0, skippedExisting: 0, skippedInvalid: 0, failed: 0, failures: [] };
  await fsp.mkdir(targetRoot, { recursive: true, mode: 0o700 });
  for (const id of keys) {
    if (isClosed()) { result.failed++; result.failures.push({ id, reason: "profile_closed" }); continue; }
    let temp;
    try {
      const plan = extension(profile, id, data.entries[id], data.pinned);
      temp = await fsp.mkdtemp(path.join(targetRoot, ".import-"));
      const directory = path.join(temp, "extension"), receipt = await snapshotTree(plan.source, directory);
      const storage = await require("./rea-extension-storage-import.cjs").snapshot({ profile, id, temporaryRoot: temp, snapshotTree });
      if (extensionID(json(path.join(directory, "manifest.json")).value.key) !== id) fail("invalid_manifest");
      for (const source of data.sources) if (!same(source.info, fs.lstatSync(source.file))) fail("profile_changed");
      const currentProfile = await fsp.lstat(profile);
      if (!currentProfile.isDirectory() || currentProfile.isSymbolicLink() || currentProfile.dev !== profileInfo.dev || currentProfile.ino !== profileInfo.ino) fail("profile_changed");
      if (isClosed()) fail("profile_closed");
      const verifySources = async () => {
        await receipt.verifySource(); await storage?.tree?.verifySource(); await storage?.sync?.tree.verifySource();
        for (const source of data.sources) if (!same(source.info, fs.lstatSync(source.file))) fail("profile_changed");
      };
      const syncCompatibility = require("./rea-extension-sync-package.cjs").prepare(directory);
      const outcome = await install({ ...plan, path: directory, tree: receipt, storage, verifySources, syncCompatibility });
      if (outcome === "existing") result.skippedExisting++;
      else if (outcome === "imported") { result.imported++; temp = null; }
      else fail("install_failed");
    } catch (error) {
      const reason = error.reason ?? "install_failed";
      if (["managed_extension", "chrome_component", "unsupported_installation"].includes(reason)) result.skippedInvalid++;
      else result.failed++;
      result.failures.push({ id, name: typeof data.entries[id]?.manifest?.name === "string" ? data.entries[id].manifest.name : undefined, reason });
    } finally { if (temp) await fsp.rm(temp, { recursive: true, force: true }); }
  }
  if (result.failed || result.skippedInvalid) result.status = result.imported || result.skippedExisting ? "partial-success" : "failed";
  return result;
}
module.exports = { importExtensions, settings, extension, extensionID, snapshotTree, ImportFailure };
