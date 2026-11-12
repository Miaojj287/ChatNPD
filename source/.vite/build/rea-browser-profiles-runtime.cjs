"use strict";

// Called only by the original main-process browser ownership chain. A browser
// guest keeps its original Session through native detach/restore operations.
const profiles = require("./rea-browser-profiles.cjs");
const pageBindings = new WeakMap();
const tabTransitions = new Map();

function routeKey(route) {
  if (!route || typeof route.conversationId !== "string" || !route.conversationId.trim() || route.conversationId.length > 512 ||
      typeof route.browserTabId !== "string" || !route.browserTabId.trim() || route.browserTabId.length > 512 ||
      /[\u0000-\u001f\u007f]/.test(route.conversationId + route.browserTabId)) throw Error("浏览器标签页归属无效");
  return JSON.stringify([route.conversationId,route.browserTabId]);
}

function beginTabTransition(route,profileId) {
  const key = routeKey(route);
  if (tabTransitions.has(key)) throw Error("此标签页正在切换浏览器资料，请稍后重试");
  const token = {key,profileId}; tabTransitions.set(key,token); return token;
}
function finishTabTransition(token) {
  if (token && tabTransitions.get(token.key) === token) tabTransitions.delete(token.key);
}

function logicalProfileForTarget(electron,target) {
  if (!target?.route) return null;
  const window = ownerWindow(electron,target.owner);
  const inherited = typeof profiles.inheritLogicalSelection === "function" ? profiles.inheritLogicalSelection(target.route,window) : null;
  const id = typeof inherited === "string" ? inherited : profiles.selectedProfileIdForTab?.(target.route,window);
  return typeof id === "string" ? profiles.getProfile(id) : null;
}

function rememberedURL(value) {
  if (typeof value !== "string" || value.length > 16384 || /[\u0000-\u001f]/.test(value)) return null;
  try {
    const url = new URL(value);
    if (url.username || url.password || !["http:", "https:", "chrome:", "about:"].includes(url.protocol)) return null;
    return url.href;
  } catch { return null; }
}

function rememberPage(contents, route) {
  const current = pageBindings.get(contents);
  if (current?.route.conversationId === route.conversationId && current.route.browserTabId === route.browserTabId) return;
  current?.dispose();
  const ownerRoute = { conversationId: route.conversationId, browserTabId: route.browserTabId };
  let disposed = false;
  const save = () => {
    try {
      if (disposed || !usableContents(contents) || profiles.profileIdForSession(contents.session) !== profiles.profileIdForTab(ownerRoute)) return;
      const url = rememberedURL(contents.getURL?.());
      if (url == null || typeof profiles.rememberTab !== "function") return;
      const title = contents.getTitle?.() ?? "";
      profiles.rememberTab(ownerRoute, { url, title: typeof title === "string" ? title.slice(0,1024) : "" });
    }
    catch { /* Remembering a URL must not interrupt the original page lifecycle. */ }
  };
  const navigate = () => save();
  const inPage = (_event, _url, isMainFrame) => { if (isMainFrame === true) save(); };
  const title = () => save();
  const dispose = () => {
    if (disposed) return;
    disposed = true;
    contents.removeListener("did-navigate", navigate);
    contents.removeListener("did-navigate-in-page", inPage);
    contents.removeListener("page-title-updated", title);
    contents.removeListener("destroyed", dispose);
    if (pageBindings.get(contents)?.dispose === dispose) pageBindings.delete(contents);
  };
  pageBindings.set(contents, { route: ownerRoute, dispose });
  contents.on("did-navigate", navigate);
  contents.on("did-navigate-in-page", inPage);
  contents.on("page-title-updated", title);
  contents.once("destroyed", dispose);
  save();
}

function usableContents(contents) {
  return contents != null && typeof contents.isDestroyed === "function" && !contents.isDestroyed();
}

function ownerWindow(electron, owner) {
  if (owner == null) return null;
  if (owner.webContents != null && typeof owner.isDestroyed === "function") return owner.isDestroyed() ? null : owner;
  if (!usableContents(owner)) return null;
  const window = electron.BrowserWindow.fromWebContents(owner.hostWebContents ?? owner);
  return window != null && !window.isDestroyed() ? window : null;
}

function profileIdForTarget(electron, target) {
  if (typeof target === "string") {
    return profiles.getProfile(target).id;
  }
  if (target != null && typeof target !== "object") throw Error("浏览器资料目标无效");
  const existing = target?.existingContents ?? target?.sourceContents;
  if (usableContents(existing)) {
    const id = profiles.profileIdForSession(existing.session);
    // A removed profile's guest may still be finishing native destruction.
    // Its unrecognized private Session must never fall back to the default
    // profile for history, autocomplete or a replacement page.
    if (id == null && existing.session !== electron.session.defaultSession) return null;
    if (id != null && profiles.isBrowserSession(existing.session)) return id;
    if (id != null) return id;
  }
  const route = target?.route;
  if (route != null) {
    const id = profiles.profileIdForTab(route);
    if (id != null) return id;
    // All pages from the pre-profile app belong to the retained default store.
    // New profile pages are bound by the trusted open-tab command first.
    if (target.restore === true) return profiles.DEFAULT_ID;
  }
  if (target?.profileId != null) {
    return profiles.getProfile(target.profileId).id;
  }
  const window = ownerWindow(electron, target?.owner ?? (usableContents(target) ? target : null));
  if (window != null) {
    const selected=profiles.selectedProfileIdForWindow(window);
    return profiles.getProfile(selected).id;
  }
  const selected=profiles.getActiveProfileId();
  return profiles.getProfile(selected).id;
}

function resolveSession(electron, target) {
  if(target?.route){
    const backend=require("./rea-browser-chrome-integration.cjs").resolveBrowserBackend(electron,target);
    if(backend!=="embedded")return null;
  }
  if (target?.route && profiles.isRetiredTab(target.route)) return null;
  // A guest's immutable native Session cannot be changed in place. Keep every
  // attach out while its old guest is being released and the binding changes.
  if (target?.route && tabTransitions.has(routeKey(target.route))) return null;
  const logical=logicalProfileForTarget(electron,target);
  const id = logical?.id??profileIdForTarget(electron, target);
  if (id == null) return null;
  const existing = target?.existingContents ?? target?.sourceContents;
  if(usableContents(existing)&&profiles.isBrowserSession(existing.session)&&profiles.profileIdForSession(existing.session)!==id)return null;
  if(usableContents(existing)&&!profiles.isBrowserSession(existing.session)&&existing.session!==electron.session.defaultSession)return null;
  const session = usableContents(existing) && profiles.isBrowserSession(existing.session)
    ? existing.session : profiles.resolveProfileSession(id);
  if (profiles.profileIdForSession(session) !== id) throw Error("浏览器资料会话归属不一致");
  if (target?.route != null) profiles.bindTab(target.route, id);
  return session;
}

function partitionForSession(session) {
  const id = profiles.profileIdForSession(session);
  if (id == null || !profiles.isBrowserSession(session)) throw Error("页面不属于浏览器资料");
  return profiles.partitionForProfile(id);
}

function bindAttachedContents(contents, route) {
  if (!usableContents(contents)) throw Error("浏览器页面已关闭");
  const id = profiles.profileIdForSession(contents.session);
  if (id == null || !profiles.isBrowserSession(contents.session)) throw Error("浏览器页面的资料会话无效");
  if(profiles.selectedProfileIdForTab(route)!==id)throw Error("原网页Session不属于此标签页选中的本地资料");
  profiles.bindTab(route, id);
  require("./rea-browser-chrome-integration.cjs").activeIntegration()?.confirmNativeAttachment(contents,route);
  rememberPage(contents, route);
  return id;
}

function inheritTabProfile(sourceContents, sourceRoute, destinationRoute) {
  const id = usableContents(sourceContents) && profiles.isBrowserSession(sourceContents.session)
    ? profiles.profileIdForSession(sourceContents.session) : profiles.profileIdForTab(sourceRoute);
  if (id == null) throw Error("源浏览器标签页的资料归属无效");
  if(profiles.selectedProfileIdForTab(sourceRoute)!==id)throw Error("源网页Session不属于当前本地资料，不能跨资料复制");
  profiles.bindTab(destinationRoute, id);
  return id;
}

function bindDetachedWindow(window, request) {
  if (request?.content?.kind !== "browser") return null;
  const route = request.content.data;
  const id = profiles.profileIdForTab(route) ?? profiles.inheritLogicalSelection(route,window);
  profiles.bindTab(route, id);
  profiles.bindWindow(window, id, { route });
  return id;
}

module.exports = { ownerWindow, profileIdForTarget, resolveSession, partitionForSession, rememberedURL, routeKey, beginTabTransition, finishTabTransition,
  bindAttachedContents, inheritTabProfile, bindDetachedWindow };
