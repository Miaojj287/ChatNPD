"use strict";
const { performance } = require("node:perf_hooks");
let debuggerLeaseFactory = null;
function setDebuggerLeaseFactory(factory) {
  if (typeof factory !== "function") throw new TypeError("Debugger lease factory must be a function");
  debuggerLeaseFactory = factory;
}

function createNetworkMeter() {
  const owners = new Map();
  function stop(contents) {
    const state = owners.get(contents); if (!state) return;
    owners.delete(contents); state.closed = true;
    contents.debugger.off("message", state.message); contents.debugger.off("detach", state.detached);
    contents.off("destroyed", state.destroyed);
    state.events.length = 0; state.requests.clear();
    state.cleanup = Promise.resolve(state.starting).catch(() => {}).then(async () => {
      try {
        if (state.sessionId && !contents.isDestroyed() && contents.debugger.isAttached()) {
          await contents.debugger.sendCommand("Target.detachFromTarget", { sessionId: state.sessionId });
        }
      } catch { /* A closed renderer already released its protocol session. */ }
      finally { state.lease?.[Symbol.dispose](); state.lease = null; }
    });
  }
  function observe(contents) {
    const old = owners.get(contents);
    if (old?.pid === contents.getOSProcessId()) return;
    if (old) stop(contents);
    if (!debuggerLeaseFactory) return;
    const state = { pid: contents.getOSProcessId(), lease: null, sessionId: null, ready: false, closed: false,
      started: performance.now(), events: [], requests: new Map() };
    const record = value => {
      if (!Number.isFinite(value) || value <= 0) return;
      const now = performance.now(); state.events.push({ at: now, bytes: value });
      while (state.events.length && state.events[0].at < now - 2000) state.events.shift();
    };
    state.message = (_event, method, params, sessionId) => {
      if (method === "Target.detachedFromTarget" && params.sessionId === state.sessionId) { stop(contents); return; }
      if (sessionId !== state.sessionId) return;
      if (state.closed || !state.ready) return;
      if (method === "Network.requestWillBeSent") {
        if (!/^https?:/.test(params.request?.url ?? "")) return;
        // A redirect starts another transfer under the same request ID.
        if (params.redirectResponse) {
          const prior = state.requests.get(params.requestId);
          if (prior && !prior.cached) record(Math.max(0, (params.redirectResponse.encodedDataLength ?? 0) - prior.bytes));
        }
        if (state.requests.size >= 2000) { state.ready = false; return; }
        state.requests.set(params.requestId, { bytes: 0, cached: false });
      } else {
        const request = state.requests.get(params.requestId); if (!request) return;
        if (method === "Network.requestServedFromCache") request.cached = true;
        else if (method === "Network.responseReceived") request.cached ||= params.response?.fromDiskCache || params.response?.fromServiceWorker || false;
        else if (method === "Network.dataReceived" && !request.cached) {
          const bytes = params.encodedDataLength;
          if (Number.isFinite(bytes) && bytes > 0) { request.bytes += bytes; record(bytes); }
        } else if (method === "Network.loadingFinished") {
          if (!request.cached) record(Math.max(0, (params.encodedDataLength ?? 0) - request.bytes));
          state.requests.delete(params.requestId);
        } else if (method === "Network.loadingFailed") state.requests.delete(params.requestId);
      }
    };
    state.detached = () => stop(contents);
    state.destroyed = () => stop(contents);
    owners.set(contents, state);
    contents.debugger.on("message", state.message); contents.debugger.on("detach", state.detached); contents.once("destroyed", state.destroyed);
    try {
      state.lease = debuggerLeaseFactory(contents);
      state.starting = (async () => {
        const { targetInfo } = await contents.debugger.sendCommand("Target.getTargetInfo");
        if (state.closed) return;
        const { sessionId } = await contents.debugger.sendCommand("Target.attachToTarget", { targetId: targetInfo.targetId, flatten: true });
        state.sessionId = sessionId;
        if (state.closed) return;
        await contents.debugger.sendCommand("Network.enable", {}, sessionId);
        if (!state.closed) { state.started = performance.now(); state.ready = true; }
      })().catch(() => stop(contents));
    } catch { stop(contents); }
  }
  return {
    sync(contentsList) {
      const current = new Set(contentsList);
      for (const contents of owners.keys()) if (!current.has(contents)) stop(contents);
      for (const contents of current) observe(contents);
    },
    rate(contents) {
      const state = owners.get(contents);
      if (!state?.ready || !state.lease || contents.isDestroyed() || state.pid !== contents.getOSProcessId()) return null;
      const now = performance.now();
      while (state.events.length && state.events[0].at < now - 1000) state.events.shift();
      const seconds = Math.min(1, (now - state.started) / 1000);
      return seconds < 0.25 ? null : Math.round(state.events.reduce((total, event) => total + event.bytes, 0) / seconds);
    },
    stop() { for (const contents of [...owners.keys()]) stop(contents); },
  };
}
module.exports = { createNetworkMeter, setDebuggerLeaseFactory };
