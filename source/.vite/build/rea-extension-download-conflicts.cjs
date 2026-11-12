"use strict";
const fs = require("node:fs"), path = require("node:path");
const { randomUUID } = require("node:crypto");
const { relativeFilename } = require("./rea-extension-download-options.cjs");
const targets = new WeakMap();

function parentGuard(directory) {
  const stat = fs.statSync(directory), realPath = fs.realpathSync(directory);
  if (!stat.isDirectory()) throw Error("Download parent is not a directory");
  return () => {
    const current = fs.statSync(directory);
    if (!current.isDirectory() || current.dev !== stat.dev || current.ino !== stat.ino
      || fs.realpathSync(directory) !== realPath) throw Error("Download parent directory changed");
  };
}
function downloadParents(root, components) {
  const guards = [parentGuard(root)], realRoot = fs.realpathSync(root);
  let directory = root;
  for (const component of components) {
    for (const check of guards) check();
    directory = path.join(directory, component);
    let stat = fs.lstatSync(directory, { throwIfNoEntry: false });
    if (!stat) {
      try { fs.mkdirSync(directory, { mode: 0o700 }); }
      catch (error) { if (error.code !== "EEXIST") throw error; }
      stat = fs.lstatSync(directory);
    }
    if (!stat.isDirectory() || stat.isSymbolicLink()) throw Error("Download subdirectory is not a local directory");
    const relative = path.relative(realRoot, fs.realpathSync(directory));
    if (relative === ".." || relative.startsWith(".." + path.sep) || path.isAbsolute(relative))
      throw Error("Download subdirectory leaves Downloads");
    guards.push(parentGuard(directory));
  }
  return { directory, check: () => { for (const guard of guards) guard(); } };
}

function occupied(store, candidate) {
  const normalized = candidate.toLowerCase();
  // Match Chromium's case-insensitive active-reservation check. The live map
  // retains duplicate targets while a save dialog is awaiting a user choice.
  return [...store.activeSavePaths].some(value => value.toLowerCase() === normalized)
    || [...store.liveDownloads.values()].some(value => typeof value.path === "string" && value.path.toLowerCase() === normalized);
}
function reserve(store, filename, action, native) {
  const nested = typeof filename === "string" && filename.includes("/");
  if (!nested && (action == null || action === "uniquify")) return { path: store.reserveSavePath(filename), prompt: false };
  if (action != null && !["uniquify", "overwrite", "prompt"].includes(action)) throw Error("Invalid download conflict action");
  const root = store.getDownloadDirectory();
  if (typeof root !== "string" || !path.isAbsolute(root)) throw Error("Download directory is unavailable");
  const relative = nested ? relativeFilename(filename) : path.basename(filename.trim());
  const parts = relative.split("/"), parents = downloadParents(root, parts.slice(0, -1));
  const name = parts.at(-1);
  if (!name || name === "." || name === "..") throw Error("Download filename is unavailable");
  let target = path.join(parents.directory, name);
  if (action == null || action === "uniquify") {
    const parsed = path.parse(name);
    for (let index = 0; ; index++) {
      parents.check();
      target = path.join(parents.directory, index === 0 ? name : `${parsed.name} (${index})${parsed.ext}`);
      if (!fs.lstatSync(target, { throwIfNoEntry: false }) && !occupied(store, target)) break;
    }
  }
  const active = occupied(store, target);
  const prompt = active || action === "prompt" && fs.existsSync(target);
  parents.check();
  store.activeSavePaths.add(target);
  if (!native?.item) return { path: target, prompt };
  try { return stageNativeDownload(store, native, target, prompt || native.promptForSave === true, parents.check); }
  catch (error) { store.activeSavePaths.delete(target); throw error; }
}

function stageNativeDownload(store, { electron, item, webContents }, target, prompt, checkParents) {
  if (typeof item.setSavePath !== "function" || prompt && (typeof item.pause !== "function"
    || typeof electron?.dialog?.showSaveDialog !== "function"))
    throw Error("Native download target selection is unavailable");
  const staging = path.join(path.dirname(target), ".chatnpd-download-" + randomUUID() + ".crdownload");
  const entry = { target, staging, prompting: prompt, failed: false, closed: false, checkTargetParent: checkParents };
  targets.set(item, entry);
  const updateTarget = selected => {
    // A system save dialog explicitly authorizes a different location. Keep
    // its selected parent identity, without imposing the request's root there.
    const selectedGuard = selected === target ? checkParents : parentGuard(path.dirname(selected));
    selectedGuard();entry.checkTargetParent = selectedGuard;
    const record = store.liveDownloads.get(item.getGUID());
    if (record) {
      // Another dialog may reserve the same path. Its live record remains the
      // authority even if the Set loses a duplicate key during this transition.
      store.activeSavePaths.delete(record.path);store.activeSavePaths.add(selected);
      record.path = selected;record.filename = path.basename(selected);
    }
    entry.target = selected;
  };
  const commit = (_event, state) => {
    entry.closed = true;entry.prompting = false;
    if (state !== "completed") return;
    try {
      checkParents();entry.checkTargetParent();
      // Preserve the old file while bytes arrive. Native DownloadItem writes
      // the staging file; completion performs the target rename, as Chromium
      // normally does from its .crdownload intermediate path.
      try { fs.renameSync(staging, entry.target); }
      catch (error) {
        if (error.code !== "EXDEV") throw error;
        const copied = path.join(path.dirname(entry.target), ".chatnpd-download-" + randomUUID() + ".crdownload");
        try {
          fs.copyFileSync(staging, copied, fs.constants.COPYFILE_EXCL);
          fs.renameSync(copied, entry.target);fs.unlinkSync(staging);
        } finally { fs.rmSync(copied, { force: true }); }
      }
      item.setSavePath(entry.target);
    } catch { entry.failed = true; }
  };
  item.prependOnceListener("done", commit);
  item.once("destroyed", () => { entry.closed = true;entry.prompting = false; });
  checkParents();
  item.setSavePath(staging);
  if (prompt) {
    item.pause();
    queueMicrotask(async () => {
      try {
        if (entry.closed || item.getState() !== "progressing") return;
        const owner = webContents?.getOwnerBrowserWindow?.() ?? electron.BrowserWindow?.fromWebContents(webContents);
        const result = owner && !owner.isDestroyed()
          ? await electron.dialog.showSaveDialog(owner, { defaultPath: target })
          : await electron.dialog.showSaveDialog({ defaultPath: target });
        if (entry.closed || item.getState() !== "progressing") return;
        if (result.canceled || typeof result.filePath !== "string" || !path.isAbsolute(result.filePath)) { item.cancel();return; }
        updateTarget(result.filePath);entry.prompting = false;
        // A user-confirmed path can explicitly replace an active target, as in
        // the shipped desktop confirmation flow. Automatic overwrite cannot.
        if (item.isPaused() && item.canResume()) item.resume();
        else throw Error("Download could not resume after target selection");
      } catch {
        entry.prompting = false;entry.failed = true;
        if (!entry.closed) try { item.cancel(); } catch {}
      }
    });
  }
  return { path: target, prompt: false, nativeHandled: true };
}
function targetPath(item) { return targets.get(item)?.target ?? item.getSavePath(); }
function queryState(item) { return targets.get(item)?.failed ? "interrupted" : item.getState(); }
function awaitingTarget(item) { return targets.get(item)?.prompting === true; }
function targetFailed(item) { return targets.get(item)?.failed === true; }
module.exports = { occupied, reserve, targetPath, queryState, awaitingTarget, targetFailed };
