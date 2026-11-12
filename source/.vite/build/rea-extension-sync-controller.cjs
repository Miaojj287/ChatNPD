"use strict";
const { createStore } = require("./rea-extension-sync-store.cjs");
const CHANNEL = "chatnpd:extension:sync", CHANGED = CHANNEL + ":changed";
function createController({ electron, session, home, isClosing }) {
  const { ipcMain, app } = electron, contexts = new Map(), workers = new Map(); let disposed = false;
  const nativeHost = require("./rea-browsing-data.cjs").hasOriginalBrowserData(session);
  const workerApi = nativeHost ? null : session.serviceWorkers;
  const hasWorkerHooks = typeof workerApi?.on === "function" && typeof workerApi?.off === "function"
    && typeof workerApi?.getAllRunning === "function" && typeof workerApi?.getWorkerFromVersionID === "function";
  const idFor = url => { try { const u = new URL(url); return u.protocol === "chrome-extension:" && /^[a-p]{32}$/.test(u.host) ? u.host : null; } catch { return null; } };
  const store = createStore({ home, notify: (id, message) => {
    for (const [key, context] of contexts) {
      if (!context.alive()) contexts.delete(key);
      else if (context.id === id) { try { context.send(message); } catch { contexts.delete(key); } }
    }
  } });
  function invoke(context, method, args, trusted) {
    if (disposed || isClosing() || !context.alive()) throw Error("Extension storage context closed");
    const extension = session.extensions.getExtension(context.id);
    if (!extension || !(extension.manifest.permissions ?? []).includes("storage") || typeof trusted !== "boolean") throw Error("Extension storage permission denied");
    if (!Array.isArray(args) || Buffer.byteLength(JSON.stringify(args)) > 1024 * 1024) throw Error("Storage request exceeds message limit");
    if (method === "subscribe") { if (!trusted || !Array.isArray(args) || args.length) throw Error("Invalid storage subscription"); contexts.set(context.key, context); return; }
    return store.call(context.id, trusted, method, args);
  }
  function frame(event) {
    const contents = event.sender, source = event.senderFrame, id = idFor(source?.url);
    if (!id || !contents || contents.isDestroyed() || contents.session !== session || source.detached) throw Error("Invalid extension storage owner");
    return { key: `frame:${contents.id}:${source.processId}:${source.routingId}`, id,
      alive: () => !contents.isDestroyed() && !source.detached && idFor(source.url) === id,
      send: message => source.send(CHANGED, message) };
  }
  const handler = (event, method, args, trusted) => invoke(frame(event), method, args, trusted);
  const removeFrameHandler = require("./rea-session-ipc.cjs").registerSessionHandler(ipcMain, CHANNEL, session, handler);
  function bind(details) {
    if (!hasWorkerHooks) return;
    const worker = workerApi.getWorkerFromVersionID(details.versionId);
    if (!worker || worker.isDestroyed() || workers.has(worker.versionId)) return;
    if (typeof worker.ipc?.handle !== "function" || typeof worker.ipc?.removeHandler !== "function" || typeof worker.send !== "function") return;
    const id = idFor(worker.scriptURL); if (!id) return;
    const context = { key: `worker:${worker.versionId}`, id, alive: () => !worker.isDestroyed() && idFor(worker.scriptURL) === id,
      send: message => worker.send(CHANGED, message) };
    worker.ipc.handle(CHANNEL, (_event, method, args, trusted) => invoke(context, method, args, trusted)); workers.set(worker.versionId, { worker, extensionId: id });
  }
  function stop(versionId) { contexts.delete(`worker:${versionId}`); const worker = workers.get(versionId)?.worker; worker?.ipc.removeHandler(CHANNEL); workers.delete(versionId); }
  const running = details => { if (details.runningStatus === "stopped") stop(details.versionId); else if (["starting", "running"].includes(details.runningStatus)) bind(details); };
  if (hasWorkerHooks) { workerApi.on("running-status-changed", running); for (const versionId of Object.keys(workerApi.getAllRunning())) bind({ versionId: Number(versionId) }); }
  const unloaded = (_event, extension) => {
    for (const [key, c] of contexts) if (c.id === extension.id) contexts.delete(key);
    for (const [versionId, binding] of workers) if (binding.extensionId === extension.id) stop(versionId);
  };
  session.extensions.on("extension-unloaded", unloaded);
  const destroyed = (_event, contents) => contents.once("destroyed", () => { for (const [key, c] of contexts) if (!c.alive()) contexts.delete(key); });
  app.on("web-contents-created", destroyed);
  return { store, dispose() { disposed = true; removeFrameHandler(); if (hasWorkerHooks) workerApi.off("running-status-changed", running); session.extensions.off("extension-unloaded", unloaded); app.off("web-contents-created", destroyed); for (const id of [...workers.keys()]) stop(id); contexts.clear(); } };
}
module.exports = { createController };
