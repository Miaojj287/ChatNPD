"use strict";
const fs = require("node:fs"), path = require("node:path"), { randomUUID } = require("node:crypto");
const CHANNEL = "chatnpd:extension:downloads", EVENT = CHANNEL + ":event";
const TOKEN = "__chatnpdExtensionDownloadToken", controllers = new WeakMap(), hosts = new WeakMap();
const idFor = value => { try { const url = new URL(value); return url.protocol === "chrome-extension:" && /^[a-p]{32}$/.test(url.host) ? url.host : null; } catch { return null; } };
const options = value => require("./rea-extension-download-options.cjs").options(value);
const nativeRecords = require("./rea-extension-download-record.cjs");
const downloadTargets = require("./rea-extension-download-conflicts.cjs");
function createController({ electron, session, home, isClosing = () => false, metadata }) {
  if (controllers.has(session)) return controllers.get(session);
  if (!metadata && (typeof home !== "string" || !path.isAbsolute(home))) throw Error("Extension download index needs an absolute app data root");
  const nativeHost = require("./rea-browsing-data.cjs").hasOriginalBrowserData(session);
  const workerApi = nativeHost ? null : session.serviceWorkers;
  const hasWorkerHooks = typeof workerApi?.on === "function" && typeof workerApi?.off === "function"
    && typeof workerApi?.getAllRunning === "function" && typeof workerApi?.getWorkerFromVersionID === "function";
  const contexts = new Map(), workers = new Map(), requests = new Map(), blobRequests = new Map(), prepared = new WeakMap(), live = new Map();
  let disposed = false, nextId = 1, owners = new Map(), historyQueue = Promise.resolve();
  const responseHeaders = require("./rea-response-header-dispatch.cjs");
  const headerRegistration = responseHeaders.addDownloadTransform(session, (details, headers) => {
    if (disposed || isClosing() || details.resourceType !== "mainFrame" || !Number.isInteger(details.statusCode)
      || !Number.isSafeInteger(details.id) || !Number.isSafeInteger(details.webContentsId)) return null;
    const request = [...requests.values()].find(value => value.method === "POST" && value.nativeStarted
      && value.item == null && !value.error && value.contents?.id === details.webContentsId);
    if (!request || request.contents.isDestroyed() || request.contents.session !== session) return null;
    try { permit(request.context); options({ url: details.url }); } catch { return null; }
    if (request.responseRequestId != null && request.responseRequestId !== details.id) return null;
    request.responseRequestId = details.id;
    if ([401, 407].includes(details.statusCode)) {
      queueMicrotask(() => request.fail(Error("Download server authentication was not accepted; provide valid request headers")));
      return { cancel: true };
    }
    if (details.statusCode < 200 || details.statusCode >= 300 || [204, 205].includes(details.statusCode)) return null;
    request.responseForced = true;
    return { responseHeaders: responseHeaders.attachmentHeaders(headers) };
  });
  const snapshots = new Map(), deleting = new Set(), cancelWaits = new Map();
  const MAX_RECORDS = 2000;
  const queries = require("./rea-extension-download-query.cjs").createDownloadQuery();
  const file = metadata ? null : path.join(home, "browser-extensions", "download-owners.json");
  const read = () => {
    if (metadata) return metadata.read();
    if (!fs.existsSync(file)) return null;
    if (fs.statSync(file).size > 1048576) throw Error("Extension download ownership index exceeds its limit");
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
      if (![1, 2].includes(value.version) || !Number.isSafeInteger(value.nextId) || value.nextId < 1 || !Array.isArray(value.owners) || value.owners.length > MAX_RECORDS || value.owners.some(r => !Number.isSafeInteger(r.id) || r.id < 1 || r.id >= value.nextId || typeof r.guid !== "string" || !r.guid || r.guid.length > 128 || value.version === 1 && !/^[a-p]{32}$/.test(r.extensionId) || r.extensionId != null && !/^[a-p]{32}$/.test(r.extensionId) || r.opened != null && typeof r.opened !== "boolean") || new Set(value.owners.map(r => r.id)).size !== value.owners.length || new Set(value.owners.map(r => r.guid)).size !== value.owners.length) throw Error("Invalid extension download ownership index");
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
    for (const fail of [...(cancelWaits.get(key) ?? [])]) fail(Error("Extension download context closed while erasing"));
    for (const request of requests.values()) if (request.context.key === key && request.id == null) request.fail(Error("Extension download context closed"));
  }
  function notify(type, value) {
    for (const [key, context] of contexts) {
      try { permit(context); context.send({ type, value }); }
      catch { drop(key); }
    }
  }
  function commit(candidate, candidateNextId = nextId) {
    // Take the current map only after an awaited operation completes. Native
    // admissions may have allocated IDs while that operation was pending.
    write({ version: 2, nextId: candidateNextId, owners: [...candidate.values()] });
    owners = candidate; nextId = candidateNextId;
  }
  function assign(guid, extensionId) {
    const existing = [...owners.values()].find(owner => owner.guid === guid);
    if (existing) return existing;
    if (typeof guid !== "string" || !guid || guid.length > 128 || nextId >= Number.MAX_SAFE_INTEGER || owners.size >= MAX_RECORDS) throw Error("Native download identity or ownership limit reached");
    const owner = { id: nextId, guid, ...(extensionId ? { extensionId } : {}) };
    const candidate = new Map(owners); candidate.set(owner.id, owner); commit(candidate, nextId + 1);
    return owner;
  }
  function fromHistory(row, owner) {
    const state = row.state === "completed" ? "complete" : row.state === "progressing" ? "in_progress" : "interrupted";
    const filename = row.savePath || row.filename;
    const native = nativeRecords.historyNative(row, owner);
    return { id: owner.id, ...(owner.extensionId ? { byExtensionId: owner.extensionId } : {}), url: native.url ?? row.url, ...native, filename, state,
      bytesReceived: row.receivedBytes, totalBytes: row.totalBytes, fileSize: row.totalBytes,
      startTime: new Date(row.startTime * 1000).toISOString(), ...(row.endTime ? { endTime: new Date(row.endTime * 1000).toISOString() } : {}),
      paused: false, canResume: false, exists: typeof row.savePath === "string" && path.isAbsolute(row.savePath) && fs.existsSync(row.savePath), opened: owner.opened === true,
      ...(row.state === "cancelled" ? { error: "USER_CANCELED" } : row.state === "interrupted" ? { error: "FILE_FAILED" } : {}) };
  }
  function record(item, owner) {
    const state = downloadTargets.queryState(item);
    const native = nativeRecords.liveNative(item);
    return { id: owner.id, ...(owner.extensionId ? { byExtensionId: owner.extensionId } : {}), ...native, filename: downloadTargets.targetPath(item) || item.getFilename(),
      state: state === "completed" ? "complete" : state === "progressing" ? "in_progress" : "interrupted",
      bytesReceived: item.getReceivedBytes(), totalBytes: item.getTotalBytes(), fileSize: item.getTotalBytes(),
      startTime: new Date(item.getStartTime() * 1000).toISOString(), paused: item.isPaused?.() === true, canResume: item.canResume?.() === true,
      exists: !!downloadTargets.targetPath(item) && fs.existsSync(downloadTargets.targetPath(item)), opened: owner.opened === true,
      ...(state === "cancelled" ? { error: "USER_CANCELED" } : state === "interrupted" ? { error: "FILE_FAILED" } : {}) };
  }
  function observe(value) {
    const previous = snapshots.get(value.id); snapshots.set(value.id, value);
    if (!previous) return;
    const delta = { id: value.id };
    for (const key of ["filename", "state", "paused", "canResume", "bytesReceived", "totalBytes", "error", "exists", "opened", "endTime", "mime", "finalUrl"]) if (previous[key] !== value[key]) delta[key] = { previous: previous[key], current: value[key] };
    if (Object.keys(delta).length > 1) notify("changed", delta);
  }
  function erased(id) {
    if (!snapshots.delete(id)) return;
    notify("erased", id);
  }
  async function readHistory(context) {
    if (typeof session.getDownloadHistory !== "function") throw Error("Native download history is unavailable");
    const history = await session.getDownloadHistory();
    if (context) permit(context); else if (disposed || isClosing()) throw Error("Extension downloads closed");
    if (!Array.isArray(history) || history.length > MAX_RECORDS || history.some(row => !row || typeof row.guid !== "string" || !row.guid || row.guid.length > 128) || new Set(history.map(row => row.guid)).size !== history.length) throw Error("Invalid native download history");
    const present = new Set(history.map(row => row.guid));
    for (const owner of owners.values()) if (!present.has(owner.guid) && !live.has(owner.id) && !deleting.has(owner.id)) erased(owner.id);
    // Prune absent identities; nextId remains monotonic and is never reused.
    const candidate = new Map([...owners].filter(([id, owner]) => present.has(owner.guid) || live.has(id) || deleting.has(id)));
    let changed = candidate.size !== owners.size, candidateNextId = nextId;
    const indexed = new Map([...candidate.values()].map(owner => [owner.guid, owner]));
    for (const row of history) if (!indexed.has(row.guid)) {
      if (candidateNextId >= Number.MAX_SAFE_INTEGER || candidate.size >= MAX_RECORDS) throw Error("Download history identity limit reached");
      const owner = { id: candidateNextId++, guid: row.guid }; candidate.set(owner.id, owner); indexed.set(row.guid, owner); changed = true;
    }
    if (changed) commit(candidate, candidateNextId);
    const rows = new Map(history.map(row => [row.guid, row]));
    const result = [];
    // Native history order is the default Chrome query order; do not replace it
    // with ownership-allocation order or force most-recent-first.
    const orderedOwners = [...history.map(row => owners.get(indexed.get(row.guid).id)),
      ...[...owners.values()].filter(owner => !present.has(owner.guid))];
    for (const owner of orderedOwners) {
      const entry = live.get(owner.id), row = rows.get(owner.guid);
      const value = entry ? record(entry.item, owner) : row ? fromHistory(row, owner) : null;
      if (value) {
        const facts = entry ? nativeRecords.liveNative(entry.item) : nativeRecords.historyNative(row, owner);
        observe(value); result.push({ owner, row, entry, value, native: nativeRecords.queryNative(entry ? downloadTargets.queryState(entry.item) : row.state, facts) });
      }
    }
    return result;
  }
  function queued(context, operation) {
    const lease = context?.startTask?.();
    const run = historyQueue.then(() => { if (context) permit(context); else if (disposed || isClosing()) return; return operation(); });
    historyQueue = run.catch(() => {});
    return run.finally(() => endLease(lease));
  }
  async function resolve(context, id) {
    if (!Number.isSafeInteger(id) || id < 1) throw Error("Invalid download ID");
    const found = (await readHistory(context)).find(row => row.owner.id === id);
    if (!found) throw Error("Unknown download ID");
    return found;
  }
  async function discardActive(context, found) {
    const entry = live.get(found.owner.id);
    if (!entry) {
      if (found.row?.state === "progressing") throw Error("Native active download is unavailable for erasure");
      return;
    }
    const item = entry.item;
    const terminal = () => ["completed", "cancelled", "interrupted"].includes(item.getState()) && item.canResume?.() !== true;
    if (terminal()) return;
    if (typeof item.cancel !== "function") throw Error("Native download cancellation is unavailable for erasure");
    // Electron 42.3 cancel invokes Chromium Cancel(true). It discards partial
    // state and invalidates DownloadFile callbacks, then emits done for terminal
    // items. Await that event so the history and original manager's once(done)
    // listeners drain before removing the history GUID.
    await new Promise((resolve, reject) => {
      let settled = false;
      const waiting = cancelWaits.get(context.key) ?? new Set(); cancelWaits.set(context.key, waiting);
      const cleanup = () => {
        clearTimeout(timer); item.off("done", done); item.off("destroyed", destroyed); waiting.delete(fail);
        if (!waiting.size) cancelWaits.delete(context.key);
      };
      const fail = error => { if (settled) return; settled = true; cleanup(); reject(error); };
      const done = () => {
        if (settled) return;
        try { if (!terminal()) throw Error("Native download did not reach a terminal state while erasing"); }
        catch (error) { fail(error); return; }
        settled = true; cleanup(); resolve();
      };
      const destroyed = () => fail(Error("Native download disappeared before erasure was confirmed"));
      const timer = setTimeout(() => fail(Error("Native download cancellation timed out while erasing")), 10000); timer.unref?.();
      waiting.add(fail); item.once("done", done); item.once("destroyed", destroyed);
      try { permit(context); item.cancel(); } catch (error) { fail(error); }
    });
    permit(context);
    if (!terminal() || live.has(found.owner.id)) throw Error("Native download completion was not confirmed before erasing history");
    if (item.getState() === "cancelled") {
      // Electron 42.3's delegate uses the selected savePath for both target and
      // intermediate_path. Await native cleanup of that exact path; never guess
      // a suffix or delete a partial file from JavaScript. A completion race
      // leaves the completed file intact, matching Chromium Remove.
      const intermediatePath = item.getSavePath();
      if (intermediatePath) {
        if (!path.isAbsolute(intermediatePath)) throw Error("Native partial download path is invalid");
        const deadline = Date.now() + 10000;
        while (fs.existsSync(intermediatePath)) {
          permit(context);
          if (Date.now() >= deadline) throw Error("Native partial download cleanup was not confirmed while erasing");
          await new Promise(resolve => setTimeout(resolve, 25));
        }
      }
      permit(context);
    }
  }
  function filePath(found) {
    const value = found.entry ? downloadTargets.targetPath(found.entry.item) : found.row?.savePath;
    if (typeof value !== "string" || !path.isAbsolute(value) || value.includes("\0")) throw Error("Download file path is unavailable");
    return value;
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
    const login = (event, ...args) => {
      if (request.method !== "POST" || request.id != null || request.error) return;
      event.preventDefault();
      const callback = args.at(-1); if (typeof callback === "function") callback();
      request.fail(Error("Download server authentication was not accepted; provide valid request headers"));
    };
    contents.once("destroyed", closed);
    contents.on("login", login);
    request.cleanupHost = () => { contents.off("destroyed", closed); contents.off("login", login); };
    return true;
  }
  function consumeBlobDownload(item, contents) {
    const pending = blobRequests.get(contents?.id);
    if (!pending) return null;
    const originalUrl = item.getURLChain()[0] ?? item.getURL();
    const request = pending.get(originalUrl);
    if (!request) return null;
    try {
      permit(request.context);
      if (request.contents !== contents || contents.session !== session || contents.isDestroyed()
        || request.context.sourceContents !== contents || request.error || request.item)
        throw Error("Invalid extension blob download owner");
      require("./rea-extension-blob-url.cjs").extensionBlobUrl(originalUrl, request.context.extensionId);
      request.item = item; prepared.set(item, request);
      return request.options;
    } catch (error) { request.fail(error); return null; }
  }
  async function downloadBlob(context, input, headers) {
    // Electron's browser-side API derives its process, origin and partition from
    // the real main frame. An empty hidden WebContents cannot stand in for it.
    const contents = context.sourceContents;
    if (!contents || contents.isDestroyed() || contents.session !== session
      || idFor(contents.getURL()) !== context.extensionId)
      throw Error("Blob downloads require the calling extension's own main-frame page; service workers and child frames need a page");
    const url = require("./rea-extension-blob-url.cjs").extensionBlobUrl(input.url, context.extensionId);
    let pending = blobRequests.get(contents.id);
    if (pending?.has(url)) throw Error("This extension blob download is already starting");
    if (requests.size >= 32) throw Error("Too many pending extension downloads");
    if (!pending) { pending = new Map(); blobRequests.set(contents.id, pending); }
    let resolve, reject, timer;
    const outcome = new Promise((accept, fail) => { resolve = accept; reject = fail; });
    const request = { context, options: { ...input, url }, id: null, item: null, contents,
      error: null, leaseEnded: true,
      fail(error) { if (this.error || this.id != null) return; this.error = error; reject(error); try { this.item?.cancel(); } catch {} },
      accepted() { resolve(true); } };
    const token = randomUUID(); requests.set(token, request); pending.set(url, request);
    const destroyed = () => request.fail(Error("Extension blob source closed before download start"));
    contents.once("destroyed", destroyed);
    timer = setTimeout(() => request.fail(Error("Extension blob download start timed out; the object URL may have been revoked")), 30000); timer.unref?.();
    try {
      permit(context);
      contents.downloadURL(url, headers ? { headers: { ...headers } } : undefined);
      headers = undefined;
      await outcome;
      if (request.error) throw request.error;
      if (request.id == null) throw Error("Native extension blob download did not start");
      return request.id;
    } catch (error) { request.fail(error); throw error; }
    finally {
      clearTimeout(timer); contents.off("destroyed", destroyed);
      requests.delete(token); pending.delete(url); if (!pending.size) blobRequests.delete(contents.id);
      // Never destroy the source popup or webpage on success, error or cancel.
    }
  }
  function nativeDownloadOptions(hostOptions, contents) {
    const token = hostOptions?.[TOKEN];
    if (token == null) return undefined;
    const request = requests.get(token);
    if (!request || request.error || request.contents !== contents || contents.session !== session
      || contents.isDestroyed() || hostOptions.url !== request.options.url)
      throw Error("Invalid extension download native owner");
    permit(request.context);
    const headers = request.headers; request.headers = undefined;
    return headers ? { headers: { ...headers } } : undefined;
  }
  function hostPreferences(hostOptions) {
    const token = hostOptions?.[TOKEN]; if (token == null) return {};
    const request = requests.get(token);
    if (!request || request.error || request.contents || hostOptions.url !== request.options.url) throw Error("Invalid extension download host request");
    permit(request.context);
    return request.method === "POST" ? { javascript: false } : {};
  }
  function startHostDownload(hostOptions, contents) {
    const token = hostOptions?.[TOKEN];
    if (token == null) { contents.downloadURL(hostOptions.url); return; }
    const request = requests.get(token);
    if (!request || request.nativeStarted) throw Error("Extension download request was already started");
    const native = nativeDownloadOptions(hostOptions, contents);
    request.nativeStarted = true;
    if (request.method !== "POST") { contents.downloadURL(hostOptions.url, native); return; }
    if (!headerRegistration.supported) throw Error("Native POST download response handling is unavailable");
    const body = request.body; request.body = undefined;
    require("./rea-extension-download-post.cjs").startPostDownload({ contents, url: hostOptions.url, headers: native?.headers, body,
      isCurrent: () => requests.get(token) === request && !request.error && !disposed && !isClosing() && request.context.alive(),
      fail: error => request.fail(error), hasItem: () => request.item != null, hasResponse: () => request.responseForced === true });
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
  function failedHostDownload(item, error) {
    const request = prepared.get(item);
    if (request) request.fail(error instanceof Error ? error : Error("Native download target selection failed"));
  }
  function startedHostDownload(item, contents) {
    const request = prepared.get(item);
    if (request?.id != null) return true;
    try {
      if (request) {
        if (request.contents !== contents || request.error) throw request.error ?? Error("Invalid extension download native owner");
        permit(request.context);
      }
      if (disposed || isClosing() || contents.session !== session || contents.isDestroyed()) throw Error("Native download context closed");
      load();
      const owner = assign(item.getGUID(), request?.context.extensionId ?? idFor(contents.getURL?.()));
      if (live.has(owner.id)) throw Error("Native download identity was already assigned");
      const initial = record(item, owner); snapshots.set(owner.id, initial);
      if (request) request.id = owner.id;
      let finished = false;
      const update = () => {
        if (finished) return;
        try { observe(record(item, owners.get(owner.id) ?? owner)); } catch {}
      };
      const finish = () => { if (finished) return; update(); finished = true; live.delete(owner.id); item.off("updated", update); item.off("done", finish); item.off("destroyed", finish); if (request) endRequestLease(request); };
      live.set(owner.id, { item, owner, update, finish }); item.on("updated", update); item.once("done", finish); item.once("destroyed", finish);
      queueMicrotask(() => { if (!disposed) notify("created", initial); });
      request?.accepted?.();
      return true;
    } catch (error) {
      if (request) { request.fail(error); return false; }
      // A bridge indexing failure must not reject an ordinary browser download
      // already accepted by the application's download manager.
      console.error("[extension-downloads] native observation failed", error.message); return true;
    }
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
    return { key, extensionId, sourceContents: frame.parent == null && idFor(contents.getURL()) === extensionId ? contents : null, scaleFactor: () => {
      const window = contents.getOwnerBrowserWindow?.() ?? electron.BrowserWindow?.fromWebContents(contents);
      if (!window || window.isDestroyed()) return 1;
      return electron.screen?.getDisplayMatching(window.getBounds())?.scaleFactor ?? 1;
    }, visible: () => {
      const window = contents.getOwnerBrowserWindow?.() ?? electron.BrowserWindow?.fromWebContents(contents);
      return !!window && !window.isDestroyed() && window.isVisible();
    }, alive: () => !contents.isDestroyed() && !frame.detached && frame.processId === processId && frame.routingId === routingId && idFor(frame.url) === extensionId,
      send: message => frame.send(EVENT, message), bind() { contents.once("destroyed", closed); contents.on("did-start-navigation", navigated); },
      cleanup() { contents.off("destroyed", closed); contents.off("did-start-navigation", navigated); } };
  }
  async function invoke(context, method, details) {
    permit(context); load();
    if (contexts.get(context.key) !== context) { contexts.set(context.key, context); context.bind?.(); }
    if (method === "subscribe") { if (details != null && Object.keys(details).length) throw Error("Invalid download subscription"); return; }
    if (method === "download") {
      const { headers, method: requestMethod = "GET", body, ...input } = options(details);
      if (input.url.startsWith("blob:")) return downloadBlob(context, input, headers);
      const host = hosts.get(session); if (!host) throw Error("Native extension downloads are unavailable");
      if (requests.size >= 32) throw Error("Too many pending extension downloads");
      let reject, timer;
      const failure = new Promise((_resolve, fail) => { reject = fail; });
      const request = { context, options: input, headers, method: requestMethod, body, nativeStarted: false, id: null, item: null, contents: null, abort: null, error: null, lease: context.startTask?.(), leaseEnded: false,
        fail(error) { if (this.error || this.id != null) return; this.error = error; this.body = undefined; this.headers = undefined; reject(error); try { this.item?.cancel(); } catch {} try { this.abort?.(); } catch {} endRequestLease(this); } };
      const token = randomUUID(); requests.set(token, request);
      timer = setTimeout(() => request.fail(Error("Extension download start timed out")), 30000); timer.unref?.();
      try {
        const accepted = await Promise.race([Promise.resolve().then(() => host({ url: input.url, [TOKEN]: token })), failure]);
        if (request.error) throw request.error;
        if (accepted !== true || request.id == null) throw Error("Native extension download did not start");
        return request.id;
      } catch (error) { request.fail(error); throw error; }
      finally { clearTimeout(timer); request.cleanupHost?.(); request.body = undefined; request.headers = undefined; requests.delete(token); if (request.id == null) endRequestLease(request); }
    }
    if (["cancel", "pause", "resume"].includes(method)) {
      await queued(context, () => readHistory(context));
      if (!Number.isSafeInteger(details) || !owners.has(details)) throw Error("Unknown download ID");
      const entry = live.get(details); if (!entry) throw Error("Download is no longer active");
      if (method === "cancel") { entry.item.cancel(); return; }
      if (downloadTargets.awaitingTarget(entry.item)) throw Error("Download is waiting for its save location");
      if (entry.item.getState() !== "progressing") throw Error("Only active downloads can pause or resume");
      if (method === "resume" && (!entry.item.isPaused() || !entry.item.canResume())) throw Error("Download is not paused and resumable");
      if (typeof entry.item[method] !== "function") throw Error("Native download pause or resume is unavailable");
      permit(context); entry.item[method](); entry.update(); return;
    }
    if (method === "search" || method === "erase") {
      if (method === "erase" && (!details || typeof details !== "object" || Array.isArray(details))) throw Error("Download erase requires a query object");
      const query = queries.validate(details);
      return queued(context, async () => {
        const rows = queries.search(await readHistory(context), query);
        if (method === "search") return rows.map(row => row.value);
        if (typeof session.removeDownloadFromHistory !== "function") throw Error("Native download history removal is unavailable");
        const removed = [];
        try {
          for (const found of rows) {
            permit(context); deleting.add(found.owner.id);
            await discardActive(context, found);
            permit(context);
            const terminalHistory = await session.getDownloadHistory(); permit(context);
            if (live.has(found.owner.id) || terminalHistory.some(row => row.guid === found.owner.guid && row.state === "progressing")) throw Error("Native download is still active while erasing history");
            const accepted = await session.removeDownloadFromHistory(found.owner.guid);
            permit(context);
            const remaining = await session.getDownloadHistory(); permit(context);
            if (accepted !== true || remaining.some(row => row.guid === found.owner.guid)) throw Error("Download history entry could not be removed");
            const candidate = new Map(owners); candidate.delete(found.owner.id); commit(candidate);
            erased(found.owner.id); removed.push(found.owner.id);
          }
        } finally { for (const found of rows) deleting.delete(found.owner.id); }
        return removed;
      });
    }
    if (method === "getFileIcon") {
      const { iconOptions, readFileIcon } = require("./rea-extension-download-file-icon.cjs");
      const input = iconOptions(details);
      return queued(context, async () => {
        const found = await resolve(context, input.id), filename = filePath(found);
        const isCurrent = () => {
          permit(context);
          if (owners.get(input.id)?.guid !== found.owner.guid) throw Error("Download was removed while reading its icon");
          const entry = live.get(input.id);
          if (entry && downloadTargets.targetPath(entry.item) !== filename) throw Error("Download target changed while reading its icon");
        };
        const icon = await readFileIcon({ app: electron.app, filename, size: input.size,
          scaleFactor: context.scaleFactor?.() ?? 1, isCurrent });
        const current = await resolve(context, input.id);
        if (current.owner.guid !== found.owner.guid || filePath(current) !== filename)
          throw Error("Download target changed while reading its icon");
        return icon;
      });
    }
    if (["open", "show", "removeFile"].includes(method)) {
      let id = details;
      if (method === "open") {
        if (!details || typeof details !== "object" || Object.keys(details).some(key => !["id", "userGesture"].includes(key))) throw Error("Invalid download open request");
        id = details.id;
        const openExtension = permit(context);
        if (!openExtension.manifest.permissions?.includes("downloads.open")) throw Error("Extension downloads.open permission denied");
        if (openExtension.manifest.permissions?.includes("debugger")) throw Error("Opening downloads from a debugger-enabled extension requires native confirmation unavailable in this browser");
        if (details.userGesture !== true || context.visible?.() !== true) throw Error("Opening a download requires a user gesture in a visible extension page");
      }
      return queued(context, async () => {
        const found = await resolve(context, id), filename = filePath(found);
        if (method !== "show" && found.value.state !== "complete") throw Error("Download is not complete");
        const stat = await fs.promises.lstat(filename).catch(error => { if (error.code === "ENOENT") throw Error("Download file was already deleted"); throw error; });
        if (!stat.isFile() && !stat.isSymbolicLink()) throw Error("Downloaded path is not a file");
        permit(context);
        if (method === "removeFile") {
          const current = await resolve(context, id);
          if (current.value.state !== "complete" || filePath(current) !== filename) throw Error("Download changed before removing its file");
          permit(context); await fs.promises.unlink(filename);
          // The history remains. Observe its actual filesystem existence, even
          // if another process has subsequently recreated the same path.
          await readHistory(context); return;
        }
        if (method === "show") {
          if (typeof electron.shell?.showItemInFolder !== "function") throw Error("Native file manager is unavailable");
          electron.shell.showItemInFolder(filename); return;
        }
        if (!permit(context).manifest.permissions?.includes("downloads.open")) throw Error("Extension downloads.open permission denied");
        if (context.visible?.() !== true) throw Error("Extension download page is no longer visible");
        if (typeof electron.shell?.openPath !== "function") throw Error("Native file opening is unavailable");
        const failure = await electron.shell.openPath(filename); permit(context);
        if (typeof failure !== "string" || failure) throw Error(failure || "Native download open result was not confirmed");
        const owner = owners.get(id);
        if (!owner || owner.guid !== found.owner.guid) throw Error("Download was removed while opening");
        if (!owner.opened) {
          const candidate = new Map(owners); candidate.set(id, { ...owner, opened: true }); commit(candidate);
          observe({ ...found.value, opened: true });
        }
      });
    }
    throw Error("Unsupported extension download method");
  }
  const removeFrameHandler = require("./rea-session-ipc.cjs").registerSessionHandler(electron.ipcMain, CHANNEL, session, (event, method, details) => invoke(contextForFrame(event), method, details));
  function stop(versionId) { const key = `worker:${versionId}`; drop(key); const worker = workers.get(versionId)?.worker; worker?.ipc.removeHandler(CHANNEL); workers.delete(versionId); }
  function bindWorker(details) {
    if (!hasWorkerHooks) return;
    const worker = workerApi.getWorkerFromVersionID(details.versionId), extensionId = idFor(worker?.scriptURL);
    if (!extensionId || worker.isDestroyed() || workers.has(worker.versionId)) return;
    if (typeof worker.ipc?.handle !== "function" || typeof worker.ipc?.removeHandler !== "function"
      || typeof worker.send !== "function" || typeof worker.startTask !== "function") return;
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
  const historyChanged = () => {
    queued(null, () => readHistory()).catch(error => { if (!disposed && !isClosing()) console.error("[extension-downloads] history observation failed", error.message); });
  };
  session.on("download-history-changed", historyChanged);
  if (hasWorkerHooks) workerApi.on("running-status-changed", running); session.extensions.on("extension-unloaded", unloaded);
  // Index existing native history without inventing onCreated events for it.
  load(); historyChanged();
  if (hasWorkerHooks) for (const id of Object.keys(workerApi.getAllRunning())) bindWorker({ versionId: Number(id) });
  const controller = { consumeBlobDownload, nativeDownloadOptions, hostPreferences, startHostDownload, bindHostDownload, validateHostDownload, hostOptions, failedHostDownload, startedHostDownload, dispose() {
    if (disposed) return; disposed = true; removeFrameHandler(); session.off("download-history-changed", historyChanged); if (hasWorkerHooks) workerApi.off("running-status-changed", running); session.extensions.off("extension-unloaded", unloaded);
    headerRegistration.dispose();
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
function failedHostDownload(item, contents, error) { controllers.get(contents?.session)?.failedHostDownload(item, error); }
function startedHostDownload(item, contents) { return controllers.get(contents?.session)?.startedHostDownload(item, contents) ?? true; }
module.exports = { consumeBlobDownload: (item, contents) => controllers.get(contents?.session)?.consumeBlobDownload(item, contents) ?? null, hostPreferences: (session, input) => controllers.get(session)?.hostPreferences(input) ?? {}, startHostDownload: (session, input, contents) => { const controller = controllers.get(session); if (controller) controller.startHostDownload(input, contents); else if (input?.[TOKEN] != null) throw Error("Extension downloads closed"); else contents.downloadURL(input.url); }, nativeDownloadOptions: (session, input, contents) => controllers.get(session)?.nativeDownloadOptions(input, contents), createController, setNativeHost, bindHostDownload, validateHostDownload, hostOptions, failedHostDownload, startedHostDownload, validateOptions: options, CHANNEL, EVENT };
