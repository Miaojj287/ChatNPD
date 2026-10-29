"use strict";

const fs = require("node:fs");
const path = require("node:path");
const {performance} = require("node:perf_hooks");
const EXPECTED_BUNDLE_ID = "com.miaoyijun.chatnpd";

function mapAuthorizationStatus(raw) {
  switch (raw) {
    case 0: return {permission:"not-determined", authorizationStatus:"not-determined"};
    case 1: return {permission:"denied", authorizationStatus:"denied"};
    case 2: return {permission:"granted", authorizationStatus:"authorized"};
    case 3: return {permission:"granted", authorizationStatus:"provisional"};
    // Ephemeral (4) is unavailable on macOS, so do not invent authorization.
    default: return {permission:"unknown", authorizationStatus:null};
  }
}

function canonicalPath(value) {
  try { return fs.realpathSync(value); } catch { return null; }
}

function createPermissionReader({app, platform = process.platform,
  processType = process.type, resourcesPath = process.resourcesPath,
  loadNative = () => require("chatnpd-notification-permissions"),
  resolvePath = canonicalPath, now = () => performance.now(),
  timeoutMs = 1800, pollMs = 25} = {}) {
  let closing = false;
  let native;
  let pending;
  let lastSnapshot = null;
  const snapshot = (reason, identity = {}, rawStatus = null) => {
    identity ??= {};
    const mapped = mapAuthorizationStatus(rawStatus);
    return Object.freeze({source:"macos-usernotifications", permission:reason ? "unknown" : mapped.permission,
      available:!reason && mapped.permission !== "unknown", reason:reason || (mapped.permission === "unknown" ? "unknown-native-status" : null),
      authorizationStatus:reason ? null : mapped.authorizationStatus, nativeAuthorizationStatus:rawStatus,
      identityVerified:identity.identityVerified === true, bundleId:identity.bundleId ?? null,
      bundlePath:identity.bundlePath ?? null, observedAt:new Date().toISOString()});
  };
  function finish(state, value) {
    if (pending !== state) return;
    clearTimeout(state.timer);
    if (state.requestId != null) {
      try { native.cancel(state.requestId); } catch { /* Environment may be exiting. */ }
    }
    pending = undefined;
    lastSnapshot = value;
    state.resolve(value);
  }
  function unavailable(reason, identity) {
    return Promise.resolve(lastSnapshot = snapshot(reason, identity));
  }
  function getPermissionSnapshot() {
    if (closing) return unavailable("app-quitting");
    if (pending) return pending.promise;
    if (platform !== "darwin") return unavailable("unsupported-platform");
    if (processType !== "browser" || !app) return unavailable("not-electron-main");
    if (!app.isReady()) return unavailable("app-not-ready");
    if (!resourcesPath || path.basename(resourcesPath) !== "Resources" ||
        path.basename(path.dirname(resourcesPath)) !== "Contents") return unavailable("invalid-resources-path");
    const bundlePath = resolvePath(path.resolve(resourcesPath, "../.."));
    if (!bundlePath || path.extname(bundlePath) !== ".app") return unavailable("invalid-bundle-path");
    try { native ??= loadNative(); } catch { return unavailable("native-reader-unavailable"); }

    let resolve;
    const promise = new Promise(done => { resolve = done; });
    const state = {promise, resolve, requestId:null, timer:null, startedAt:now(), identity:null};
    pending = state;
    try {
      const identity = native.begin(bundlePath);
      state.identity = identity;
      state.requestId = identity?.requestId;
      if (pending !== state || closing) {
        if (state.requestId != null) native.cancel(state.requestId);
        return promise;
      }
      if (identity?.identityVerified !== true || identity.bundleId !== EXPECTED_BUNDLE_ID ||
          identity.bundlePath !== bundlePath) {
        finish(state, snapshot("bundle-identity-mismatch", {...identity, identityVerified:false}));
      } else if (identity.available !== true || !Number.isSafeInteger(state.requestId) || state.requestId < 1) {
        finish(state, snapshot(identity.reason || "native-query-unavailable", identity));
      } else {
        const poll = () => {
          if (pending !== state) return;
          try {
            const result = native.poll(state.requestId);
            if (result?.pending === false) {
              const raw = Number.isInteger(result.rawStatus) ? result.rawStatus : null;
              finish(state, snapshot(result.reason || null, identity, raw));
              return;
            }
            if (result?.pending !== true) {
              finish(state, snapshot("invalid-native-result", identity));
              return;
            }
            if (now() - state.startedAt >= timeoutMs) {
              finish(state, snapshot("native-query-timeout", identity));
              return;
            }
            state.timer = setTimeout(poll, pollMs);
            state.timer.unref?.();
          } catch { finish(state, snapshot("native-query-error", identity)); }
        };
        poll();
      }
    } catch { finish(state, snapshot("native-query-error", state.identity)); }
    return promise;
  }
  function dispose() {
    if (closing) return;
    closing = true;
    if (pending) finish(pending, snapshot("app-quitting", pending.identity));
  }
  return Object.freeze({getPermissionSnapshot,
    getPermissionStatus:async () => (await getPermissionSnapshot()).permission,
    getLastPermissionSnapshot:() => lastSnapshot, dispose});
}

let reader;
function currentReader() {
  if (!reader) {
    let app;
    try { app = require("electron").app; } catch {}
    reader = createPermissionReader({app});
    require("./rea-native-lifetime.cjs").ownCleanup(reader.dispose);
  }
  return reader;
}

module.exports = {
  getPermissionStatus:() => currentReader().getPermissionStatus(),
  getPermissionSnapshot:() => currentReader().getPermissionSnapshot(),
  getLastPermissionSnapshot:() => reader?.getLastPermissionSnapshot() ?? null,
  createPermissionReader, mapAuthorizationStatus,
};
