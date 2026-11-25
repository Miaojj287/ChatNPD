"use strict";

// Called from the original Browser Use (P4e) constructor. The official Chrome
// page backend this adapter used to route was removed on 2026-11-19, so no tab,
// session or request is ever a Chrome page and every call stays on the original
// in-app CDP path. Only adjustInfo is reached unconditionally.
function createChromeIabAdapter() {
  const no = () => false;
  const unavailable = () => { throw Object.assign(Error("Chrome page backend has been removed"), { code: "chrome_iab_removed" }); };
  return Object.freeze({
    isChrome: no, isLive: no, sessionIsChrome: no, newTabIsChrome: no, tabIsChrome: no, requestIsChrome: no,
    adjustInfo: (_session, value) => value, unsupported: unavailable,
    current: unavailable, mark: unavailable, update: unavailable, serialize: unavailable, registerState: unavailable,
    unregisterState: unavailable, registerEvents: unavailable, unregisterEvents: unavailable, detach: unavailable,
    restoreClipboards: unavailable, remove: unavailable, clearRuntime: unavailable, close: unavailable, release: unavailable,
    create: unavailable, ready: unavailable, requireLive: unavailable, execute: unavailable, send: unavailable,
    historyUrl: unavailable, frameTargets: unavailable, emulated: unavailable, committed: unavailable, mouse: unavailable,
    list: unavailable, updateNavigation: unavailable, acquirePaint: unavailable, releasePaint: unavailable,
    attachRelated: unavailable, detachRelated: unavailable,
  });
}
module.exports = { createChromeIabAdapter };
