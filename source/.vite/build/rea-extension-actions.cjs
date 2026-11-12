"use strict";

/** Own Chrome action state across extension pages, worker restarts and real tabs. */
const { randomUUID } = require("node:crypto");
const path = require("node:path");
const CHANNEL = "chatnpd:extension:action";
const CLICK = "chatnpd:extension:action:click";

function createController({ electron, session, resource, iconFor, isClosing, isPinned }) {
  const { ipcMain, nativeImage, webContents, BrowserWindow } = electron;
  const nativeHost = require("./rea-browsing-data.cjs").hasOriginalBrowserData(session);
  const workerApi = nativeHost ? null : session.serviceWorkers;
  const hasWorkerHooks = typeof workerApi?.on === "function" && typeof workerApi?.off === "function"
    && typeof workerApi?.getAllRunning === "function" && typeof workerApi?.getWorkerFromVersionID === "function"
    && typeof workerApi?.startWorkerForScope === "function";
  const profiles = new Map(), contexts = new Map(), workerBindings = new Map(), pending = new Map(), observed = new Map();
  let disposed = false, activeTab = null;
  const isTab = contents => !!contents && !contents.isDestroyed() && contents.session === session &&
    ["webview", "browserView"].includes(contents.getType()) && /^(https?:|chrome-extension:)/.test(contents.getURL());
  const tab = id => {
    if (!Number.isInteger(id) || id < 0) throw Error("Invalid tab ID");
    const contents = webContents.fromId(id);
    if (!isTab(contents)) throw Error(`No tab with id: ${id}`);
    return contents;
  };
  const extensionId = url => {
    try { const u = new URL(url); return u.protocol === "chrome-extension:" && /^[a-p]{32}$/.test(u.host) ? u.host : null; }
    catch { return null; }
  };
  const liveExtension = id => {
    if (disposed || isClosing()) throw Error("Extension action is shutting down");
    const extension = session.extensions.getExtension(id);
    if (!extension) throw Error("Extension is not enabled");
    return extension;
  };
  function profile(extension) {
    let value = profiles.get(extension.id);
    if (!value) {
      value = { defaults: Object.create(null), tabs: new Map(), grants: new Map() };
      profiles.set(extension.id, value);
    }
    return value;
  }
  function current(extension, tabId) {
    const manifest = extension.manifest.action ?? extension.manifest.browser_action ?? extension.manifest.page_action;
    if (!manifest) throw Error("Extension does not declare an action");
    const p = profile(extension);
    return { title: manifest.default_title ?? extension.name, popup: manifest.default_popup ?? "",
      text: "", backgroundColor: [85, 85, 85, 255], textColor: [255, 255, 255, 255],
      enabled: manifest.default_state !== "disabled" && !extension.manifest.page_action, icon: null,
      ...p.defaults, ...(tabId == null ? {} : p.tabs.get(tabId)) };
  }
  function changed(id, tabId) {
    session.extensions.emit("extension-action-updated", {}, { extensionId: id, webContentsId: tabId ?? null });
  }
  function color(value) {
    if (!Array.isArray(value) || ![3, 4].includes(value.length) ||
        value.some(v => !Number.isInteger(v) || v < 0 || v > 255)) throw Error("Invalid badge color");
    return [...value.slice(0, 3), value[3] ?? 255];
  }
  const encodedColor = c => (c[3] << 24) | (c[0] << 16) | (c[1] << 8) | c[2];
  function matchesURL(pattern, url) {
    if (pattern === "<all_urls>") return /^(https?|file|ftp):/.test(url);
    if (typeof pattern !== "string") return false;
    const match = /^(\*|https?|file|ftp):\/\/([^/]*)(\/.*)$/.exec(pattern);
    if (!match) return false;
    const target = new URL(url), scheme = target.protocol.slice(0, -1);
    const glob = value => new RegExp("^" + value.replace(/[.+?^${}()|[\]\\]/g, "\\$&").replace(/\*/g, ".*") + "$");
    return (match[1] === "*" ? ["http", "https"].includes(scheme) : match[1] === scheme) &&
      (match[2] === "*" || match[2] === target.hostname || match[2] === target.host || match[2].startsWith("*.") &&
        (target.hostname === match[2].slice(2) || target.hostname.endsWith(match[2].slice(1)))) &&
      glob(match[3]).test(target.pathname + target.search);
  }
  function canReadLocation(extension, contents) {
    const permissions = extension.manifest.permissions ?? [];
    const patterns = [...(extension.manifest.host_permissions ?? []), ...permissions];
    return permissions.includes("tabs") || profile(extension).grants.get(contents.id) === new URL(contents.getURL()).origin ||
      patterns.some(pattern => matchesURL(pattern, contents.getURL()));
  }
  function tabInfo(extension, contents) {
    const parent = BrowserWindow.fromWebContents(contents.hostWebContents ?? contents);
    const info = { id: contents.id, windowId: parent?.id ?? -1, active: activeTab === contents.id,
      highlighted: activeTab === contents.id, pinned: false, incognito: false,
      status: contents.isLoading() ? "loading" : "complete", audible: contents.isCurrentlyAudible(),
      mutedInfo: { muted: contents.isAudioMuted() } };
    if (canReadLocation(extension, contents)) { info.title = contents.getTitle(); info.url = contents.getURL(); }
    return info;
  }
  function queryTabs(extension, details, context) {
    const active = activeTab == null ? null : webContents.fromId(activeTab);
    const currentWindow = context.windowId?.() ?? (active ? BrowserWindow.fromWebContents(active.hostWebContents ?? active)?.id : null);
    const bools = ["active", "audible", "highlighted", "pinned", "muted", "currentWindow", "lastFocusedWindow"];
    for (const key of bools) if (details[key] != null && typeof details[key] !== "boolean") throw Error(`Invalid tabs.query ${key}`);
    if (details.windowId != null && !Number.isInteger(details.windowId)) throw Error("Invalid tabs.query windowId");
    const urls = details.url == null ? null : typeof details.url === "string" ? [details.url] : details.url;
    if (urls && (!Array.isArray(urls) || urls.some(p => typeof p !== "string" || !p.includes("://") && p !== "<all_urls>"))) throw Error("Invalid tabs.query URL patterns");
    if (details.title != null && typeof details.title !== "string") throw Error("Invalid tabs.query title");
    const titlePattern = details.title == null ? null : new RegExp("^" + details.title.replace(/[.+?^${}()|[\]\\]/g, "\\$&").replace(/\*/g, ".*") + "$");
    return webContents.getAllWebContents().filter(isTab).map(contents => ({ contents, info: tabInfo(extension, contents) }))
      .filter(({ contents, info }) => bools.every(key => details[key] == null ||
        (key === "muted" ? info.mutedInfo.muted : key === "currentWindow" || key === "lastFocusedWindow"
          ? info.windowId === currentWindow : info[key]) === details[key]) &&
        (details.windowId == null ? true : info.windowId === (details.windowId === -2 ? currentWindow : details.windowId)) &&
        (details.status == null || info.status === details.status) &&
        (details.windowType == null || details.windowType === "normal") &&
        (!urls || canReadLocation(extension, contents) && urls.some(pattern => matchesURL(pattern, contents.getURL()))) &&
        (!titlePattern || info.title != null && titlePattern.test(info.title)))
      .map(({ info }) => info).sort((a, b) => a.id - b.id);
  }
  function popupPath(extension, value) {
    if (typeof value !== "string" || value.length > 4096) throw Error("Invalid popup path");
    if (value === "") return "";
    const url = new URL(value, `chrome-extension://${extension.id}/`);
    if (url.protocol !== "chrome-extension:" || url.host !== extension.id || url.username || url.password || url.port) {
      throw Error("Popup must belong to this extension");
    }
    const relative = decodeURIComponent(url.pathname).replace(/^\//, "");
    if (!resource(extension, relative)) throw Error("Popup file does not exist in this extension");
    return relative + url.search + url.hash;
  }
  function icon(extension, details) {
    if (details.path != null) {
      const options = typeof details.path === "string" ? [details.path] : Object.entries(details.path)
        .sort(([a], [b]) => Math.abs(Number(a) - 32) - Math.abs(Number(b) - 32)).map(([,v]) => v);
      for (const candidate of options) {
        const file = resource(extension, candidate);
        if (file) { const image = nativeImage.createFromPath(file); if (!image.isEmpty()) return image; }
      }
      throw Error("Invalid action icon path");
    }
    const image = details.imageData;
    if (!image || !Number.isInteger(image.width) || !Number.isInteger(image.height) || image.width <= 0 ||
        image.height <= 0 || image.width > 512 || image.height > 512 || !Array.isArray(image.data) ||
        image.data.length !== image.width * image.height * 4 || image.data.some(v => !Number.isInteger(v) || v < 0 || v > 255)) {
      throw Error("Invalid action icon pixels");
    }
    const bgra = Buffer.alloc(image.data.length);
    for (let i = 0; i < bgra.length; i += 4) {
      const alpha = image.data[i + 3];
      bgra[i] = Math.round(image.data[i + 2] * alpha / 255);
      bgra[i + 1] = Math.round(image.data[i + 1] * alpha / 255);
      bgra[i + 2] = Math.round(image.data[i] * alpha / 255); bgra[i + 3] = alpha;
    }
    return nativeImage.createFromBitmap(bgra, { width: image.width, height: image.height, scaleFactor: image.width / 32 });
  }
  async function invoke(context, method, details = {}) {
    const extension = liveExtension(context.extensionId);
    if (!context.alive()) throw Error("Extension context is no longer active");
    if (contexts.get(context.key) !== context) {
      if (contexts.has(context.key)) dropContext(context.key);
      contexts.set(context.key, context);
      context.bind?.();
    }
    if (method === "ready") return undefined;
    if (method === "listen") {
      if (!Number.isInteger(details.count) || details.count < 0 || details.count > 1000) throw Error("Invalid action listener count");
      context.listenerCount = details.count; return undefined;
    }
    if (method === "ack") {
      const entry = pending.get(details.requestId);
      if (entry?.contextKey === context.key) { pending.delete(details.requestId); clearTimeout(entry.timer); entry.end?.(); }
      return undefined;
    }
    if (method === "queryTabs") return queryTabs(extension, details, context);
    if (method === "getTab") return tabInfo(extension, tab(details.tabId));
    const tabId = details.tabId;
    if (tabId != null) tab(tabId);
    const state = current(extension, tabId);
    const getters = { getTitle: "title", getPopup: "popup", getBadgeText: "text",
      getBadgeBackgroundColor: "backgroundColor", getBadgeTextColor: "textColor", isEnabled: "enabled" };
    if (method in getters) {
      const value = state[getters[method]];
      return method === "getPopup" && value ? new URL(value, `chrome-extension://${extension.id}/`).href : value;
    }
    if (method === "getUserSettings") return { isOnToolbar: isPinned(extension.id) };
    if (method === "openPopup") {
      const target = activeTab != null && isTab(webContents.fromId(activeTab)) ? webContents.fromId(activeTab) : null;
      const window = target ? BrowserWindow.fromWebContents(target.hostWebContents ?? target) : null;
      if (!target || details.windowId != null && details.windowId !== window?.id) throw Error("No active browser tab for this window");
      if (!current(extension, target.id).popup) throw Error("Extension action has no popup");
      const result = await target.triggerExtensionAction(extension.id, { userGesture: false });
      if (result !== "triggered") throw Error("Unable to open action popup");
      return undefined;
    }
    const p = profile(extension);
    const patch = Object.create(null);
    let field;
    switch (method) {
      case "setTitle":
        field = "title"; if (typeof details.title !== "string" || details.title.length > 4096) throw Error("Invalid action title");
        patch.title = details.title; break;
      case "setPopup": field = "popup"; patch.popup = popupPath(extension, details.popup); break;
      case "setBadgeText":
        field = "text";
        if (details.text !== null && (typeof details.text !== "string" || details.text.length > 4096)) throw Error("Invalid badge text");
        patch.text = details.text ?? ""; break;
      case "setBadgeBackgroundColor": field = "backgroundColor"; patch.backgroundColor = color(details.color); break;
      case "setBadgeTextColor": field = "textColor"; patch.textColor = color(details.color); break;
      case "setIcon": field = "icon"; patch.icon = icon(extension, details); break;
      case "enable": case "show": field = "enabled"; patch.enabled = true; break;
      case "disable": case "hide": field = "enabled"; patch.enabled = false; break;
      default: throw Error("Unsupported extension action method");
    }
    const destination = tabId == null ? p.defaults : p.tabs.get(tabId) ?? Object.create(null);
    if (method === "setBadgeText" && tabId != null && details.text === null) delete destination.text;
    else destination[field] = patch[field];
    if (tabId != null) p.tabs.set(tabId, destination);
    changed(extension.id, tabId); return undefined;
  }
  function frameContext(event) {
    const contents = event.sender, frame = event.senderFrame;
    const id = extensionId(frame?.url);
    if (!id || contents.session !== session || contents.isDestroyed()) throw Error("Invalid extension action owner");
    const key = `frame:${frame.frameTreeNodeId}`;
    const existing = contexts.get(key);
    if (existing?.extensionId === id && existing.alive()) return existing;
    if (existing) dropContext(key);
    const onDestroyed = () => {
      if (contexts.get(key) === context) dropContext(key);
    };
    const context = { key, extensionId: id, listenerCount: 0,
      alive: () => !contents.isDestroyed() && !frame.isDestroyed() && extensionId(frame.url) === id,
      bind: () => contents.once("destroyed", onDestroyed),
      cleanup: () => contents.off("destroyed", onDestroyed),
      windowId: () => {
        const window = BrowserWindow.fromWebContents(contents.hostWebContents ?? contents);
        return window?.getParentWindow?.()?.id ?? window?.id;
      },
      send: payload => frame.send(CLICK, payload) };
    return context;
  }
  const handle = (event, method, details) => invoke(frameContext(event), method, details);
  const removeFrameHandler = require("./rea-session-ipc.cjs").registerSessionHandler(ipcMain, CHANNEL, session, handle);
  function bindWorker(details) {
    if (!hasWorkerHooks) return;
    const worker = workerApi.getWorkerFromVersionID(details.versionId);
    if (!worker || worker.isDestroyed()) { dropContext(`worker:${details.versionId}`); return; }
    if (typeof worker.ipc?.handle !== "function" || typeof worker.ipc?.removeHandler !== "function"
      || typeof worker.send !== "function" || typeof worker.startTask !== "function") return;
    const id = extensionId(worker.scriptURL);
    if (!id || workerBindings.has(worker.versionId)) return;
    const key = `worker:${worker.versionId}`;
    const context = { key, extensionId: id, listenerCount: 0,
      alive: () => !disposed && !worker.isDestroyed() && extensionId(worker.scriptURL) === id,
      send: payload => worker.send(CLICK, payload), startTask: () => worker.startTask() };
    const listener = (_event, method, details) => invoke(context, method, details);
    worker.ipc.handle(CHANNEL, listener); workerBindings.set(worker.versionId, { worker, extensionId: id });
  }
  function dropContext(key) {
    const context = contexts.get(key);
    contexts.delete(key);
    context?.cleanup?.();
    for (const [id, entry] of pending) if (entry.contextKey === key) {
      pending.delete(id); clearTimeout(entry.timer); entry.end?.();
    }
    if (key.startsWith("worker:")) {
      const versionId = Number(key.slice(7)), worker = workerBindings.get(versionId)?.worker;
      worker?.ipc.removeHandler(CHANNEL); workerBindings.delete(versionId);
    }
  }
  function workerChanged(details) {
    if (details.runningStatus === "stopped") dropContext(`worker:${details.versionId}`);
    else if (["starting", "running"].includes(details.runningStatus)) bindWorker(details);
  }
  if (hasWorkerHooks) {
    workerApi.on("running-status-changed", workerChanged);
    for (const versionId of Object.keys(workerApi.getAllRunning())) bindWorker({ versionId: Number(versionId) });
  }
  const loaded = (_event, extension) => { profiles.delete(extension.id); changed(extension.id); };
  const unloaded = (_event, extension) => {
    profiles.delete(extension.id);
    for (const [key, context] of contexts) if (context.extensionId === extension.id) dropContext(key);
    for (const [versionId, binding] of workerBindings) if (binding.extensionId === extension.id) dropContext(`worker:${versionId}`);
    changed(extension.id);
  };
  session.extensions.on("extension-loaded", loaded); session.extensions.on("extension-unloaded", unloaded);

  function observeTab(contents) {
    if (observed.has(contents)) return;
    const clear = destinationURL => {
      for (const [id, p] of profiles) {
        let sameOrigin = false;
        try { sameOrigin = destinationURL != null && p.grants.get(contents.id) === new URL(destinationURL).origin; } catch { /* Invalid navigation revokes access. */ }
        if (!sameOrigin) p.grants.delete(contents.id);
        if (p.tabs.delete(contents.id)) changed(id, contents.id);
      }
    };
    const navigate = (_event, url, inPlace, mainFrame) => { if (mainFrame && !inPlace) clear(url); };
    const destroyed = () => {
      clear(); if (activeTab === contents.id) activeTab = null;
      observed.delete(contents);
      for (const [key, context] of contexts) if (key.startsWith("frame:") && !context.alive()) dropContext(key);
    };
    observed.set(contents, () => { contents.off("did-start-navigation", navigate); contents.off("destroyed", destroyed); });
    contents.on("did-start-navigation", navigate); contents.once("destroyed", destroyed);
  }
  async function triggerClick(extension, contents) {
    if (!isTab(contents) || !current(extension, contents.id).enabled) return "invalid-target";
    activeTab = contents.id;
    if (extension.manifest.background?.service_worker) {
      if (!hasWorkerHooks || typeof workerApi.startWorkerForScope !== "function") return "popup-failed";
      await workerApi.startWorkerForScope(`chrome-extension://${extension.id}/`);
    }
    // Startup completes independently of registration of extension JS listeners.
    const end = Date.now() + 1500;
    let recipients;
    do {
      liveExtension(extension.id);
      recipients = [...contexts.values()].filter(c => c.extensionId === extension.id && c.listenerCount && c.alive());
      if (recipients.length) break;
      await new Promise(resolve => setTimeout(resolve, 20));
    } while (Date.now() < end && isTab(contents));
    if (!isTab(contents)) return "invalid-target";
    if (!recipients.length) return extension.manifest.side_panel ? "side-panel-unsupported" : "popup-failed";
    grantUserGesture(extension, contents);
    const clickTab = tabInfo(extension, contents);
    for (const context of recipients) {
      const requestId = randomUUID(), lease = context.startTask?.();
      const finish = () => { pending.delete(requestId); lease?.end(); };
      const timer = setTimeout(finish, 30000); timer.unref?.();
      pending.set(requestId, { contextKey: context.key, timer, end: () => lease?.end() });
      try { context.send({ requestId, tab: clickTab }); }
      catch { clearTimeout(timer); finish(); }
    }
    return "triggered";
  }
  function dispose() {
    if (disposed) return; disposed = true;
    removeFrameHandler(); if (hasWorkerHooks) workerApi.off("running-status-changed", workerChanged);
    session.extensions.off("extension-loaded", loaded); session.extensions.off("extension-unloaded", unloaded);
    for (const key of [...contexts.keys()]) dropContext(key);
    for (const { worker } of workerBindings.values()) worker.ipc.removeHandler(CHANNEL);
    workerBindings.clear(); profiles.clear();
    for (const cleanup of observed.values()) cleanup(); observed.clear();
  }
  function grantUserGesture(extension, contents) {
    if (isTab(contents) && extension.manifest.permissions?.includes("activeTab")) {
      profile(extension).grants.set(contents.id, new URL(contents.getURL()).origin);
    }
  }
  return { dispose, observeTab, triggerClick, popupPath, grantUserGesture,
    snapshot(extension, contents) {
      if (isTab(contents)) activeTab = contents.id;
      const state = current(extension, contents.id);
      return { ...extension, visible: state.enabled, title: state.title, hasPopup: !!state.popup,
        popup: state.popup, badgeText: state.text, icon: state.icon ?? iconFor(extension),
        effectiveBadgeColors: { backgroundColor: encodedColor(state.backgroundColor), textColor: encodedColor(state.textColor) } };
    } };
}
module.exports = { createController };
