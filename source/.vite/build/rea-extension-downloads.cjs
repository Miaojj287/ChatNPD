"use strict";
const fs = require("node:fs"), path = require("node:path"), { randomUUID } = require("node:crypto");
const CHANNEL = "chatnpd:extension:downloads", EVENT = CHANNEL + ":event";
const TOKEN = "__chatnpdExtensionDownloadToken", controllers = new WeakMap(), hosts = new WeakMap();
const idFor = value => { try { const url = new URL(value); return url.protocol === "chrome-extension:" && /^[a-p]{32}$/.test(url.host) ? url.host : null; } catch { return null; } };
function options(value) {
  if (!value || typeof value !== "object" || Array.isArray(value) || Object.keys(value).some(k => !["url", "filename", "saveAs", "conflictAction"].includes(k))) throw Error("Unsupported download options");
  if (typeof value.url !== "string" || value.url.length > 32768) throw Error("Invalid download URL");
  const url = new URL(value.url);
  if (!["http:", "https:"].includes(url.protocol) || url.username || url.password) throw Error("Download URL must be HTTP or HTTPS without credentials");
  url.hash = "";
  if (value.filename != null && (typeof value.filename !== "string" || Buffer.byteLength(value.filename) > 255 || !value.filename.trim() || value.filename !== value.filename.trim() || /[\\/:\x00-\x1f\x7f]/.test(value.filename) || [".", ".."].includes(value.filename))) throw Error("Download filename must be a plain filename");
  if (value.saveAs != null && typeof value.saveAs !== "boolean") throw Error("Invalid download saveAs");
  if (value.conflictAction != null && value.conflictAction !== "uniquify") throw Error("Only uniquify download conflicts are supported");
  return { url: url.href, filename: value.filename, saveAs: value.saveAs === true };
}
function createController({ electron, session, home, isClosing = () => false, metadata }) {
  if (controllers.has(session)) return controllers.get(session);
  if (!metadata && (typeof home !== "string" || !path.isAbsolute(home))) throw Error("Extension download index needs an absolute app data root");
  const contexts = new Map(), workers = new Map(), requests = new Map(), prepared = new WeakMap(), live = new Map();
  let disposed = false, nextId = 1, owners = new Map();
  const file = metadata ? null : path.join(home, "browser-extensions", "download-owners.json");
  const read = () => {
    if (metadata) return metadata.read();
    if (!fs.existsSync(file)) return null;
    if (fs.statSync(file).size > 262144) throw Error("Extension download ownership index exceeds its limit");
    return JSON.parse(fs.readFileSync(file, "utf8"));
  };
  const write = value => {
    if (metadata) return metadata.write(value);
    fs.mkdirSync(path.dirname(file), { recursive: true, mode: 0o700 });
    const temporary = file + "." + randomUUID() + ".tmp";
    try { fs.writeFileSync(temporary, JSON.stringify(value) + "\n", { flag: "wx", mode: 0o600 }); fs.renameSync(temporary, file); }
    finally { fs.rmSync(temporary, { force: true }); }
  };
  let loaded = false;
  function load() {
    if (loaded) return;
    const value = read();
    if (value != null) {
      if (value.version !== 1 || !Number.isSafeInteger(value.nextId) || value.nextId < 1 || !Array.isArray(value.owners) || value.owners.length > 500 || value.owners.some(r => !Number.isSafeInteger(r.id) || r.id < 1 || r.id >= value.nextId || typeof r.guid !== "string" || !r.guid || r.guid.length > 128 || !/^[a-p]{32}$/.test(r.extensionId)) || new Set(value.owners.map(r => r.id)).size !== value.owners.length || new Set(value.owners.map(r => r.guid)).size !== value.owners.length) throw Error("Invalid extension download ownership index");
      nextId = value.nextId; owners = new Map(value.owners.map(r => [r.id, r]));
    }
    loaded = true;
  }
  function permit(context) {
    if (disposed || isClosing() || !context.alive()) throw Error("Extension download context closed");
    const extension = session.extensions.getExtension(context.extensionId);
    if (!extension || !extension.manifest.permissions?.includes("downloads")) throw Error("Extension downloads permission denied");
    return extension;
  }
  const endLease = lease => { try { lease?.end(); } catch {} };
  const endRequestLease = request => { if (!request.leaseEnded) { request.leaseEnded = true; endLease(request.lease); } };
  function drop(key) {
    const context = contexts.get(key); contexts.delete(key); context?.cleanup?.();
    for (const request of requests.values()) if (request.context.key === key && request.id == null) request.fail(Error("Extension download context closed"));
  }
  function notify(extensionId, type, value) {
    for (const [key, context] of contexts) {
      try { permit(context); if (context.extensionId === extensionId) context.send({ type, value }); }
      catch { drop(key); }
    }
  }
  function record(item, owner) {
    const state = item.getState();
    return { id: owner.id, byExtensionId: owner.extensionId, url: item.getURL(), filename: item.getSavePath() || item.getFilename(),
      state: state === "completed" ? "complete" : state === "progressing" ? "in_progress" : "interrupted",
      bytesReceived: item.getReceivedBytes(), totalBytes: item.getTotalBytes(), fileSize: item.getTotalBytes(),
      startTime: new Date(item.getStartTime() * 1000).toISOString(), paused: item.isPaused?.() === true,
      ...(state === "cancelled" ? { error: "USER_CANCELED" } : state === "interrupted" ? { error: "FILE_FAILED" } : {}) };
  }
  function bindHostDownload(hostOptions, contents, abort) {
    const token = hostOptions?.[TOKEN]; if (token == null) return true;
    const request = requests.get(token);
    if (!request || request.contents || contents.session !== session || contents.isDestroyed()) return false;
    try { permit(request.context); } catch (error) { request.fail(error); return false; }
    request.contents = contents;
    let aborted = false;
    request.abort = () => { if (!aborted) { aborted = true; abort(); } };
    const closed = () => request.fail(Error("Native extension download source closed before start"));
    contents.once("destroyed", closed);
    request.cleanupHost = () => contents.off("destroyed", closed);
    return true;
  }
  function validateHostDownload(item, contents, hostOptions) {
    const token = hostOptions?.[TOKEN]; if (token == null) return true;
    const request = requests.get(token);
    try {
      if (!request || request.error || request.contents !== contents || contents.session !== session || contents.isDestroyed() || (item.getURLChain()[0] ?? item.getURL()) !== request.options.url) throw request?.error ?? Error("Invalid extension download native owner");
      permit(request.context); options({ url: item.getURL() });
      request.item = item; prepared.set(item, request); return true;
    } catch (error) { request?.fail(error); return false; }
  }
  function hostOptions(item) { const request = prepared.get(item); return request && !request.error ? request.options : null; }
  function startedHostDownload(item, contents) {
    const request = prepared.get(item); if (!request) return true;
    if (request.id != null) return true;
    try {
      if (request.contents !== contents || request.error) throw request.error ?? Error("Invalid extension download native owner");
      permit(request.context); load();
      const guid = item.getGUID(); if (typeof guid !== "string" || !guid || guid.length > 128 || nextId >= Number.MAX_SAFE_INTEGER) throw Error("Invalid native download identity");
      if ([...owners.values()].some(owner => owner.guid === guid)) throw Error("Native download identity was already assigned");
      const owner = { id: nextId, guid, extensionId: request.context.extensionId };
      const candidate = new Map(owners); candidate.set(owner.id, owner);
      while (candidate.size > 500) { const old = [...candidate.keys()].find(id => id !== owner.id && !live.has(id)); if (old == null) throw Error("Extension download ownership limit reached"); candidate.delete(old); }
      const initial = record(item, owner);
      write({ version: 1, nextId: nextId + 1, owners: [...candidate.values()] }); owners = candidate; nextId++; request.id = owner.id;
      let previous = initial, finished = false;
      const update = () => {
        if (finished) return;
        let current;
        try { current = record(item, owner); } catch { current = { ...previous, state: "interrupted", error: "FILE_FAILED" }; }
        const delta = { id: owner.id };
        for (const key of ["filename", "state", "paused", "bytesReceived", "totalBytes", "error"]) if (previous[key] !== current[key]) delta[key] = { previous: previous[key], current: current[key] };
        previous = current; if (Object.keys(delta).length > 1) notify(owner.extensionId, "changed", delta);
      };
      const finish = () => { if (finished) return; update(); finished = true; live.delete(owner.id); item.off("updated", update); item.off("done", finish); item.off("destroyed", finish); endRequestLease(request); };
      live.set(owner.id, { item, owner, update, finish }); item.on("updated", update); item.once("done", finish); item.once("destroyed", finish);
      queueMicrotask(() => { if (!disposed) notify(owner.extensionId, "created", initial); });
      return true;
    } catch (error) { request.fail(error); return false; }
  }
  function contextForFrame(event) {
    const contents = event.sender, frame = event.senderFrame, extensionId = idFor(frame?.url);
    if (!extensionId || contents.session !== session || contents.isDestroyed() || frame.detached) throw Error("Invalid extension download owner");
    const processId = frame.processId, routingId = frame.routingId, key = `frame:${contents.id}:${processId}:${routingId}`;
    const existing = contexts.get(key); if (existing?.alive()) return existing;
    if (existing) drop(key);
    const closed = () => drop(key), navigated = (_event, _url, inPlace, mainFrame, pid, rid) => {
      if (!inPlace && (mainFrame && frame.parent == null || pid === processId && rid === routingId)) closed();
    };
    return { key, extensionId, alive: () => !contents.isDestroyed() && !frame.detached && frame.processId === processId && frame.routingId === routingId && idFor(frame.url) === extensionId,
      send: message => frame.send(EVENT, message), bind() { contents.once("destroyed", closed); contents.on("did-start-navigation", navigated); },
      cleanup() { contents.off("destroyed", closed); contents.off("did-start-navigation", navigated); } };
  }
  async function invoke(context, method, details) {
    permit(context); load();
    if (contexts.get(context.key) !== context) { contexts.set(context.key, context); context.bind?.(); }
    if (method === "subscribe") { if (details != null && Object.keys(details).length) throw Error("Invalid download subscription"); return; }
    if (method === "download") {
      const input = options(details), host = hosts.get(session); if (!host) throw Error("Native extension downloads are unavailable");
      if (requests.size >= 32) throw Error("Too many pending extension downloads");
      let reject, timer;
      const failure = new Promise((_resolve, fail) => { reject = fail; });
      const request = { context, options: input, id: null, item: null, contents: null, abort: null, error: null, lease: context.startTask?.(), leaseEnded: false,
        fail(error) { if (this.error || this.id != null) return; this.error = error; reject(error); try { this.item?.cancel(); } catch {} try { this.abort?.(); } catch {} endRequestLease(this); } };
      const token = randomUUID(); requests.set(token, request);
      timer = setTimeout(() => request.fail(Error("Extension download start timed out")), 30000); timer.unref?.();
      try {
        const accepted = await Promise.race([Promise.resolve().then(() => host({ url: input.url, [TOKEN]: token })), failure]);
        if (request.error) throw request.error;
        if (accepted !== true || request.id == null) throw Error("Native extension download did not start");
        return request.id;
      } catch (error) { request.fail(error); throw error; }
      finally { clearTimeout(timer); request.cleanupHost?.(); requests.delete(token); if (request.id == null) endRequestLease(request); }
    }
    if (["cancel", "pause", "resume"].includes(method)) {
      if (!Number.isSafeInteger(details) || owners.get(details)?.extensionId !== context.extensionId) throw Error("Unknown extension download ID");
      const entry = live.get(details); if (!entry) throw Error("Extension download is no longer active");
      if (method === "cancel") { entry.item.cancel(); return; }
      if (entry.item.getState() !== "progressing") throw Error("Only active downloads can pause or resume");
      if (method === "resume" && (!entry.item.isPaused() || !entry.item.canResume())) throw Error("Extension download is not paused and resumable");
      if (typeof entry.item[method] !== "function") throw Error("Native download pause or resume is unavailable");
      entry.item[method]();
      // Some native pauses do not produce another data chunk. Read actual state
      // immediately; the cached snapshot also deduplicates any updated event.
      entry.update(); return;
    }
    if (method === "search") {
      const query = details ?? {};
      if (typeof query !== "object" || Array.isArray(query) || Object.keys(query).some(k => !["id", "query", "state", "limit"].includes(k)) || query.id != null && !Number.isSafeInteger(query.id) || query.query != null && (!Array.isArray(query.query) || query.query.length > 16 || query.query.some(v => typeof v !== "string" || v.length > 1024)) || query.state != null && !["in_progress", "complete", "interrupted"].includes(query.state) || query.limit != null && (!Number.isSafeInteger(query.limit) || query.limit < 0 || query.limit > 500)) throw Error("Unsupported download search options");
      const history = await session.getDownloadHistory(); permit(context);
      const rows = new Map(history.map(r => [r.guid, r])), result = [];
      for (const owner of owners.values()) {
        if (owner.extensionId !== context.extensionId || query.id != null && owner.id !== query.id) continue;
        const entry = live.get(owner.id), row = rows.get(owner.guid);
        const value = entry ? record(entry.item, owner) : row ? { id: owner.id, byExtensionId: owner.extensionId, url: row.url, filename: row.savePath || row.filename,
          state: row.state === "completed" ? "complete" : row.state === "progressing" ? "in_progress" : "interrupted", bytesReceived: row.receivedBytes, totalBytes: row.totalBytes, startTime: new Date(row.startTime * 1000).toISOString(),
          ...(row.state === "cancelled" ? { error: "USER_CANCELED" } : row.state === "interrupted" ? { error: "FILE_FAILED" } : {}) } : null;
        if (value && (query.state == null || value.state === query.state) && (query.query ?? []).every(text => `${value.url} ${value.filename}`.toLowerCase().includes(text.toLowerCase()))) result.push(value);
      }
      return result.sort((a, b) => b.id - a.id).slice(0, query.limit === 0 ? undefined : query.limit ?? 100);
    }
    throw Error("Unsupported extension download method");
  }
  electron.ipcMain.handle(CHANNEL, (event, method, details) => invoke(contextForFrame(event), method, details));
  function stop(versionId) { const key = `worker:${versionId}`; drop(key); const worker = workers.get(versionId)?.worker; worker?.ipc.removeHandler(CHANNEL); workers.delete(versionId); }
  function bindWorker(details) {
    const worker = session.serviceWorkers.getWorkerFromVersionID(details.versionId), extensionId = idFor(worker?.scriptURL);
    if (!extensionId || worker.isDestroyed() || workers.has(worker.versionId)) return;
    const context = { key: `worker:${worker.versionId}`, extensionId, alive: () => !disposed && !worker.isDestroyed() && idFor(worker.scriptURL) === extensionId,
      send: message => worker.send(EVENT, message), startTask: () => worker.startTask() };
    worker.ipc.handle(CHANNEL, (_event, method, details) => invoke(context, method, details)); workers.set(worker.versionId, { worker, extensionId });
  }
  const running = details => { if (details.runningStatus === "stopped") stop(details.versionId); else if (["starting", "running"].includes(details.runningStatus)) bindWorker(details); };
  const unloaded = (_event, extension) => {
    for (const [key, context] of contexts) if (context.extensionId === extension.id) drop(key);
    for (const [id, binding] of workers) if (binding.extensionId === extension.id) stop(id);
    for (const request of requests.values()) if (request.context.extensionId === extension.id && request.id == null) request.fail(Error("Extension unloaded before download start"));
  };
  session.serviceWorkers.on("running-status-changed", running); session.extensions.on("extension-unloaded", unloaded);
  for (const id of Object.keys(session.serviceWorkers.getAllRunning())) bindWorker({ versionId: Number(id) });
  const controller = { bindHostDownload, validateHostDownload, hostOptions, startedHostDownload, dispose() {
    if (disposed) return; disposed = true; electron.ipcMain.removeHandler(CHANNEL); session.serviceWorkers.off("running-status-changed", running); session.extensions.off("extension-unloaded", unloaded);
    for (const key of [...contexts.keys()]) drop(key); for (const id of [...workers.keys()]) stop(id);
    for (const request of requests.values()) request.fail(Error("Extension downloads closed")); requests.clear();
    for (const entry of live.values()) { entry.finish(); } live.clear(); controllers.delete(session);
  } };
  controllers.set(session, controller); return controller;
}
function setNativeHost(session, download) { if (typeof download !== "function") throw TypeError("Native download host must be a function"); hosts.set(session, download); }
function bindHostDownload(session, options, contents, abort) { return options?.[TOKEN] == null || controllers.get(session)?.bindHostDownload(options, contents, abort) === true; }
function validateHostDownload(item, contents, options) { return options?.[TOKEN] == null || controllers.get(contents?.session)?.validateHostDownload(item, contents, options) === true; }
function hostOptions(item, contents) { return controllers.get(contents?.session)?.hostOptions(item) ?? null; }
function startedHostDownload(item, contents) { return controllers.get(contents?.session)?.startedHostDownload(item, contents) ?? true; }
module.exports = { createController, setNativeHost, bindHostDownload, validateHostDownload, hostOptions, startedHostDownload, validateOptions: options, CHANNEL, EVENT };
