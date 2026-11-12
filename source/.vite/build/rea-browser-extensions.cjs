"use strict";

/** Local extension lifecycle and the toolbar contract used by the fixed client. */
const fs = require("node:fs");
const path = require("node:path");
const { randomUUID, createHash } = require("node:crypto");
const { ownCleanup, isClosing } = require("./rea-native-lifetime.cjs");
const { createController } = require("./rea-extension-actions.cjs");
const PARTITION = "persist:codex-browser-app";
const MANAGER = "chatnpd-extensions://manager/";
const CHANNEL = "chatnpd:extensions:manage";
const states = new WeakMap();
let installed = false;

function manifestAt(directory) {
  const root = fs.realpathSync(directory);
  if (!fs.statSync(root).isDirectory()) throw Error("请选择扩展文件夹");
  const file = path.join(root, "manifest.json");
  const size = fs.statSync(file, { throwIfNoEntry: false })?.size;
  if (size == null) throw Error("此文件夹没有 manifest.json，请选择扩展文件夹");
  if (size > 1024 * 1024) throw Error("扩展清单过大");
  const manifest = JSON.parse(fs.readFileSync(file, "utf8"));
  if (![2, 3].includes(manifest.manifest_version) || typeof manifest.name !== "string" ||
      typeof manifest.version !== "string" || ["theme", "app", "export"].some(k => k in manifest)) {
    throw Error("请选择有效的浏览器扩展");
  }
  return { root, manifest };
}

function resource(extension, relative) {
  if (typeof relative !== "string" || path.isAbsolute(relative)) return null;
  try {
    const file = fs.realpathSync(path.resolve(extension.path, relative));
    const rel = path.relative(fs.realpathSync(extension.path), file);
    return rel && !rel.startsWith(".." + path.sep) && rel !== ".." && !path.isAbsolute(rel)
      && fs.statSync(file).isFile() ? file : null;
  } catch { return null; }
}

function install(electron, legacyHome) {
  if (installed) return;
  installed = true;
  const { app, session, webContents, BrowserWindow, Menu, dialog, ipcMain, nativeImage } = electron;
  electron.protocol.registerSchemesAsPrivileged([{ scheme: "chatnpd-extensions",
    privileges: { standard: true, secure: true, supportFetchAPI: true } }]);
  function patchSession(s) {
    if (states.has(s)) return states.get(s);
    // The manager and persisted user extensions belong only to the browser profile.
    const browser = require("./rea-browser-profiles.cjs").isBrowserSession(s);
    const api = s.extensions;
    if (!browser || !api || typeof api.loadExtension !== "function") return null;
    const home = require("./rea-browser-profiles.cjs").dataHomeForSession(s, legacyHome);
    const registryFile = path.join(home, "browser-extensions", "registry.json");

    function write(entries, previous = null) {
      fs.mkdirSync(path.dirname(registryFile), { recursive: true, mode: 0o700 });
      const temp = registryFile + "." + randomUUID() + ".tmp";
      try {
        fs.writeFileSync(temp, JSON.stringify(previous ? { ...previous, version: 1, entries } : { version: 1, entries }, null, 2) + "\n", { mode: 0o600, flag: "wx" });
        fs.renameSync(temp, registryFile);
      } finally { fs.rmSync(temp, { force: true }); }
    }

    const state = { session: s, api, entries: [], ready: false, busy: false, queue: Promise.resolve(), errors: new Map(),
      popups: new Map(), menus: new Map(), touchedIds: new Set(), pinImportAttempts: new Set(), closing: false };
    states.set(s, state);
    const load = api.loadExtension.bind(api), remove = api.removeExtension.bind(api);
    const nativeToolbar = api.getExtensionToolbarState?.bind(api);
    const nativePin = api.setExtensionPinned?.bind(api);
    // Detect before installing our compatibility methods. The original host
    // owns its Chrome APIs; stock preloads must not replace that native state.
    const nativeExtensionApi = require("./rea-browsing-data.cjs").hasOriginalBrowserData(s);
    const onLoaded = (_event, extension) => state.touchedIds.add(extension.id);
    api.on("extension-loaded", onLoaded);
    const enqueue = fn => {
      const task = state.queue.then(async () => {
        if (state.closing || isClosing()) throw Error("应用正在退出");
        state.busy = true;
        try { return await fn(); } finally { state.busy = false; }
      });
      state.queue = task.catch(() => {});
      return task;
    };
    // The original host emits its own event. Do not invent a native payload.
    const notify = () => { if (!nativeExtensionApi) api.emit("pinned-extensions-changed", {}, state.toolbar()); };
    const closeExtension = id => {
      for (const [target, popup] of [...state.popups]) if (popup.id === id) popup.close();
      for (const [menuId, menu] of [...state.menus]) if (menu.extensionId === id) menu.close();
    };
    state.toolbar = nativeExtensionApi ? () => {
      if (!nativeToolbar) throw Error("原生扩展工具栏暂不可用");
      return nativeToolbar();
    } : () => require("./rea-browser-data-compat.cjs").toolbar(nativeToolbar?.(), state.entries, id => !!api.getExtension(id), state.ready);
    state.actions = createController({ electron, session: s, resource, iconFor,
      isClosing: () => state.closing || isClosing(), isPinned: id => state.toolbar().pinnedExtensionIds.includes(id) });
    state.syncStorage = require("./rea-extension-sync-controller.cjs").createController({ electron, session: s, home, isClosing: () => state.closing || isClosing() });
    state.downloads = require("./rea-extension-downloads.cjs").createController({ electron, session: s, home, isClosing: () => state.closing || isClosing() });
    if (!nativeExtensionApi) {
    api.getExtensionToolbarState = state.toolbar;
    api.setExtensionPinned = (id, pinned) => {
      if (!state.ready || state.closing || state.busy || typeof pinned !== "boolean") return "invalid-target";
      const entry = state.entries.find(e => e.id === id);
      if (!entry) return nativePin?.(id, pinned) ?? "invalid-extension";
      if (!api.getExtension(id)) return "invalid-extension";
      if (entry.pinned === pinned) return "unchanged";
      const nativeBefore = nativeToolbar?.().pinnedExtensionIds?.includes(id) ?? entry.pinned;
      if (nativePin) {
        const result = nativePin(id, pinned);
        if (!["updated", "unchanged"].includes(result)) return result;
      }
      const entries = state.entries.map(e => e.id === id ? { ...e, pinned } : e);
      try { write(entries); }
      catch (error) { try { nativePin?.(id, nativeBefore); } catch {} throw error; }
      state.entries = entries; notify(); return "updated";
    };
    }
    api.getExtensionCounts ??= async () => {
      await state.queue;
      return { enabled: api.getAllExtensions().length,
        disabled: state.entries.filter(e => !e.enabled || state.errors.has(e.id)).length,
        terminated: 0 };
    };
    const nativePinSupported = nativeExtensionApi && !!nativeToolbar && !!nativePin;
    const pinCandidates = entries => nativePinSupported ? entries.filter(entry => entry.pinned && entry.nativePinImported !== true &&
      !state.pinImportAttempts.has(entry.id) && !!api.getExtension(entry.id)) : [];
    state.list = () => {
      const toolbar = nativePinSupported ? nativeToolbar() : null;
      return { ready: state.ready, nativePinSupported, legacyPinCandidates: pinCandidates(state.entries).map(entry => ({ id: entry.id, name: api.getExtension(entry.id)?.name ?? entry.name })), extensions: state.entries.map(entry => {
      const live = api.getExtension(entry.id);
      let manifest = live?.manifest;
      try { manifest ??= manifestAt(entry.path).manifest; } catch { /* Display failed restoration. */ }
      const icon = live ? iconFor(live) : nativeImage.createEmpty();
      return { id: entry.id, name: live?.name ?? manifest?.name ?? entry.name, version: manifest?.version ?? "",
        description: manifest?.description ?? "", enabled: entry.enabled && !!live,
        requestedEnabled: entry.enabled, pinned: nativePinSupported ? toolbar.pinnedExtensionIds.includes(entry.id) || toolbar.storedPinnedExtensionIds.includes(entry.id) : entry.pinned,
        forcePinned: nativePinSupported && toolbar.forcePinnedExtensionIds.includes(entry.id), error: state.errors.get(entry.id) ?? null,
        iconDataUrl: icon.isEmpty() ? null : icon.toDataURL(), permissions: permissions(manifest ?? {}) };
    }) }; };
    state.importLegacyPins = (parent, current) => enqueue(async () => {
      if (!nativePinSupported || !state.ready || state.registryError) throw Error("旧固定项迁入暂不可用");
      const stat = fs.lstatSync(registryFile, { throwIfNoEntry: false });
      if (!stat?.isFile() || stat.isSymbolicLink() || stat.size > 4 * 1024 * 1024 || typeof process.getuid === "function" && stat.uid !== process.getuid()) throw Error("旧扩展记录文件无效");
      const originalBytes = fs.readFileSync(registryFile), saved = JSON.parse(originalBytes.toString("utf8"));
      if (saved.version !== 1 || !Array.isArray(saved.entries) || saved.entries.length > 200 ||
          saved.entries.some(entry => !/^[a-p]{32}$/.test(entry.id) || !path.isAbsolute(entry.path) || typeof entry.name !== "string" || typeof entry.enabled !== "boolean" || typeof entry.pinned !== "boolean") ||
          new Set(saved.entries.map(entry => entry.id)).size !== saved.entries.length) throw Error("旧扩展注册表无效");
      const beforeHash = createHash("sha256").update(originalBytes).digest("hex");
      const unchanged = () => {
        const now = fs.lstatSync(registryFile, { throwIfNoEntry: false });
        return now?.isFile() && !now.isSymbolicLink() && ["dev", "ino", "uid", "size", "mtimeMs", "ctimeMs"].every(key => now[key] === stat[key]) &&
          createHash("sha256").update(fs.readFileSync(registryFile)).digest("hex") === beforeHash;
      };
      const candidates = pinCandidates(saved.entries);
      if (!candidates.length) return { imported: 0, marked: 0, failed: 0, cancelled: false, markerSaved: true };
      const options = { type: "question", title: "迁入旧固定项", message: `将 ${candidates.length} 个旧固定项固定到原生工具栏？`,
        detail: candidates.map(entry => api.getExtension(entry.id)?.name ?? entry.name).join("\n") + "\n只恢复这些旧固定项，不会取消其它固定。后续以原生工具栏操作为准，旧选择不会自动重放。",
        buttons: ["取消", "迁入固定项"], defaultId: 0, cancelId: 0, noLink: true };
      const answer = parent ? await dialog.showMessageBox(parent, options) : await dialog.showMessageBox(options);
      if (answer.response !== 1) return { imported: 0, marked: 0, failed: 0, cancelled: true, markerSaved: true };
      if (state.closing || isClosing() || !current() || !unchanged()) throw Error("页面或旧记录已变化，未迁入固定项");
      const imported = new Set(); let failed = 0;
      for (const entry of candidates) {
        if (state.closing || isClosing() || !current()) { failed += candidates.length - imported.size - failed; break; }
        if (!api.getExtension(entry.id)) { failed++; continue; }
        try {
          const result = nativePin(entry.id, true);
          if (["updated", "unchanged"].includes(result)) { imported.add(entry.id); state.pinImportAttempts.add(entry.id); }
          else failed++;
        } catch { failed++; }
      }
      if (!imported.size) return { imported: 0, marked: 0, failed, cancelled: false, markerSaved: true };
      const entries = saved.entries.map(entry => imported.has(entry.id) ? { ...entry, nativePinImported: true } : entry);
      try {
        if (!unchanged()) throw Error("旧扩展注册表已变化");
        write(entries, saved); state.entries = entries;
        return { imported: imported.size, marked: imported.size, failed, cancelled: false, markerSaved: true };
      } catch {
        // Native changes succeeded. Never roll them back for a legacy marker.
        return { imported: imported.size, marked: 0, failed, cancelled: false, markerSaved: false,
          warning: "固定状态已经更改，但旧记录迁入标记未保存。没有回滚原生固定，也不会自动重试；请检查旧扩展记录。" };
      }
    });

    state.loadSelected = parent => enqueue(async () => {
      const choice = await dialog.showOpenDialog(parent, { title: "加载浏览器扩展", buttonLabel: "选择扩展",
        properties: ["openDirectory"] });
      if (choice.canceled || choice.filePaths.length !== 1) return { canceled: true };
      const { root, manifest } = manifestAt(choice.filePaths[0]);
      const old = state.entries.find(e => e.path === root);
      if (old) return { existing: old.id };
      const consent = await dialog.showMessageBox(parent, { type: "question", title: "加载扩展",
        message: `加载“${manifest.name}”？`, detail: `扩展请求访问：\n${permissions(manifest).join("\n") || "未声明额外权限"}`,
        buttons: ["取消", "加载扩展"], defaultId: 0, cancelId: 0, noLink: true });
      if (consent.response !== 1) return { canceled: true };
      if (state.closing) return { canceled: true };
      const extension = await load(root, { allowFileAccess: false });
      if (state.closing) { remove(extension.id); return { canceled: true }; }
      const entry = { id: extension.id, name: extension.name, path: root, enabled: true, pinned: false };
      const entries = [...state.entries.filter(e => e.id !== extension.id), entry];
      try { write(entries); } catch (error) { remove(extension.id); throw error; }
      state.entries = entries; state.errors.delete(entry.id); notify();
      return { installed: entry.id };
    });
    state.importExtension = plan => enqueue(async () => {
      if (!state.ready || state.registryError) throw Error("扩展系统尚未就绪");
      if (state.entries.some(e => e.id === plan.id) || api.getExtension(plan.id)) return "existing";
      let loaded = false, storage;
      try {
        await plan.verifySources?.();
        storage = await require("./rea-extension-storage-import.cjs").install({ session: s,
          electronData: require("./rea-environment.cjs").sessionData, home, plan, touchedIds: state.touchedIds });
        if (plan.enabled) {
          const extension = await load(plan.path, { allowFileAccess: false });
          if (extension.id !== plan.id) { remove(extension.id); throw Error("扩展身份已变化"); }
          loaded = true;
        }
        if (state.closing || isClosing()) throw Error("应用正在退出");
        const entry = { id: plan.id, name: plan.name, path: plan.path, enabled: plan.enabled, pinned: plan.pinned,
          imported: true, sourceTreeSha256: plan.tree.sha256, ...(storage.receipt ? { importedStorage: storage.receipt } : {}) };
        if (plan.syncCompatibility) entry.syncCompatibility = plan.syncCompatibility;
        const entries = [...state.entries, entry]; write(entries);
        // Registry commit is durable. A leftover journal can be finalized on
        // startup; it must never trigger rollback of an already committed item.
        try { storage.commit(); } catch { /* Recovery verifies the registry. */ }
        state.entries = entries; state.errors.delete(entry.id); notify(); return "imported";
      } catch (error) { if (loaded) remove(plan.id); storage?.rollback(); throw error; }
    });
    state.setEnabled = (id, enabled) => enqueue(async () => {
      if (typeof enabled !== "boolean") throw Error("扩展启用状态无效");
      const entry = state.entries.find(e => e.id === id);
      if (!entry) throw Error("找不到扩展");
      if (enabled === entry.enabled && !!api.getExtension(id) === enabled) return;
      const wasLoaded = !!api.getExtension(id);
      if (enabled) {
        const x = await load(manifestAt(entry.path).root, { allowFileAccess: false });
        if (x.id !== id) { remove(x.id); throw Error("扩展身份已改变，请移除后重新加载"); }
        if (state.closing) { remove(id); throw Error("应用正在退出"); }
      } else { closeExtension(id); remove(id); }
      const entries = state.entries.map(e => e.id === id ? { ...e, enabled } : e);
      try { write(entries); }
      catch (error) {
        if (!wasLoaded) remove(id);
        else if (!api.getExtension(id)) await load(entry.path, { allowFileAccess: false });
        throw error;
      }
      state.entries = entries; state.errors.delete(id); notify();
    });
    state.remove = (id, parent) => enqueue(async () => {
      const entry = state.entries.find(e => e.id === id);
      if (!entry) return;
      const consent = await dialog.showMessageBox(parent, { type: "question", title: "移除扩展",
        message: `移除“${entry.name}”？`, detail: "扩展源文件会保留。", buttons: ["取消", "移除"],
        defaultId: 0, cancelId: 0, noLink: true });
      if (consent.response !== 1) return;
      if (state.closing) return;
      const entries = state.entries.filter(e => e.id !== id);
      write(entries); closeExtension(id); remove(id); state.entries = entries;
      state.errors.delete(id); notify();
    });

    s.registerPreloadScript({ type: "frame", filePath: path.join(__dirname, "rea-extensions-manager-preload.cjs") });
    if (!nativeExtensionApi) {
      const types = typeof s.serviceWorkers?.getWorkerFromVersionID === "function" ? ["frame", "service-worker"] : ["frame"];
      for (const type of types) {
        s.registerPreloadScript({ type, filePath: path.join(__dirname, "rea-extension-actions-preload.cjs") });
        s.registerPreloadScript({ type, filePath: path.join(__dirname, "rea-extension-sync-preload.cjs") });
        s.registerPreloadScript({ type, filePath: path.join(__dirname, "rea-extension-downloads-preload.cjs") });
      }
    }
    s.protocol.handle("chatnpd-extensions", request => {
      const url = new URL(request.url);
      const files = new Map([["/", "extensions.html"], ["/manager.js", "extensions.js"], ["/manager.css", "extensions.css"]]);
      const file = files.get(url.pathname);
      if (url.host !== "manager" || !file || request.method !== "GET") return new Response("Not found", { status: 404 });
      const mime = file.endsWith(".html") ? "text/html" : file.endsWith(".css") ? "text/css" : "text/javascript";
      return new Response(fs.readFileSync(path.join(__dirname, "extensions-manager", file)), { headers: {
        "content-type": mime + "; charset=utf-8", "content-security-policy": "default-src 'none'; script-src 'self'; style-src 'self'; img-src data:; connect-src 'none'; frame-src 'none'; base-uri 'none'; form-action 'none'",
        "cache-control": "no-store" } });
    });
    state.queue = (async () => {
      try {
        if (fs.existsSync(registryFile)) {
          const saved = JSON.parse(fs.readFileSync(registryFile, "utf8"));
          if (saved.version !== 1 || !Array.isArray(saved.entries) || saved.entries.length > 200 ||
              saved.entries.some(e => !/^[a-p]{32}$/.test(e.id) || !path.isAbsolute(e.path) ||
                typeof e.name !== "string" || typeof e.enabled !== "boolean" || typeof e.pinned !== "boolean") ||
              new Set(saved.entries.map(e => e.id)).size !== saved.entries.length) throw Error("扩展注册表无效");
          state.entries = saved.entries;
        }
        // The native extension store owns restoration and the user's choices
        // in chrome://extensions. A legacy record is not an instruction to
        // load or recover that extension again without a user action.
        if (!nativeExtensionApi) {
          require("./rea-extension-storage-import.cjs").recover({ session: s,
            electronData: require("./rea-environment.cjs").sessionData, home, entries: state.entries });
          for (const entry of state.entries.filter(e => e.enabled)) {
            if (state.closing) break;
            try {
              const x = await load(manifestAt(entry.path).root, { allowFileAccess: false });
              if (state.closing || isClosing()) { remove(x.id); break; }
              if (x.id !== entry.id) { remove(x.id); throw Error("扩展身份已改变，请重新加载"); }
            } catch (error) { state.errors.set(entry.id, error.message); }
          }
        }
      } catch (error) { state.registryError = error.message; }
      if (!state.closing && !isClosing()) { state.ready = true; notify(); }
    })();
    state.dispose = ownCleanup(() => {
      state.closing = true;
      state.actions.dispose();
      state.syncStorage.dispose();
      state.downloads.dispose();
      api.off("extension-loaded", onLoaded);
      for (const popup of [...state.popups.values()]) popup.close();
      for (const menu of [...state.menus.values()]) menu.close();
      s.protocol.unhandle("chatnpd-extensions");
    });
    require("./rea-profile-service-lifecycle.cjs").registerProfileCleanup(s, state.dispose);
    return state;
  }

  function permissions(manifest) {
    return [...(manifest.permissions ?? []), ...(manifest.host_permissions ?? []),
      ...(manifest.content_scripts ?? []).flatMap(e => e.matches ?? [])].filter(e => typeof e === "string").slice(0, 100);
  }
  function iconFor(extension) {
    const action = extension.manifest.action ?? extension.manifest.browser_action ?? extension.manifest.page_action;
    const value = action?.default_icon ?? extension.manifest.icons;
    const candidates = typeof value === "string" ? [value] : Object.entries(value ?? {})
      .sort(([a], [b]) => Math.abs(Number(a) - 32) - Math.abs(Number(b) - 32)).map(([,v]) => v);
    for (const candidate of candidates) {
      const file = resource(extension, candidate);
      if (file) { const icon = nativeImage.createFromPath(file); if (!icon.isEmpty()) return icon; }
    }
    return nativeImage.createEmpty();
  }
  function patchContents(contents) {
    const state = patchSession(contents.session);
    if (!state || contents.isDestroyed()) return;
    const targetValid = () => !state.closing && !contents.isDestroyed() &&
      ["webview", "browserView"].includes(contents.getType()) && /^(https?:|chrome-extension:)/.test(contents.getURL());
    state.actions.observeTab(contents);
    contents.getExtensionActions ??= () => state.api.getAllExtensions().flatMap(extension => {
      const a = extension.manifest.action ?? extension.manifest.browser_action ?? extension.manifest.page_action;
      if (!a) return [];
      return [state.actions.snapshot(extension, contents)];
    });
    contents.triggerExtensionAction ??= async (id, options = {}) => {
      if (!targetValid()) return "invalid-target";
      const extension = state.api.getExtension(id);
      if (!extension) return "invalid-extension";
      const action = state.actions.snapshot(extension, contents);
      if (!action.visible) return "disabled-extension";
      if (options.userGesture !== false) state.actions.grantUserGesture(extension, contents);
      const existing = state.popups.get(contents);
      if (!action.popup) {
        existing?.close();
        return state.actions.triggerClick(extension, contents);
      }
      const popupURL = new URL(action.popup, `chrome-extension://${id}/`);
      const file = resource(extension, decodeURIComponent(popupURL.pathname).replace(/^\//, ""));
      if (!file) return "popup-failed";
      if (existing?.id === id) {
        // An extension's openPopup request should keep its current popup open.
        // Only the user's toolbar activation toggles that popup closed.
        if (options.userGesture === false && !existing.window.isDestroyed()) return "triggered";
        existing.close(); return "triggered";
      }
      existing?.close();
      const parent = BrowserWindow.fromWebContents(contents.hostWebContents ?? contents);
      if (!parent || parent.isDestroyed()) return "invalid-target";
      const anchor = options.anchorRect;
      const bounds = parent.getContentBounds();
      const display = electron.screen.getDisplayMatching(parent.getBounds()).workArea;
      const width = 320, height = 260;
      const screenAnchor = {
        right: bounds.x + (Number.isFinite(anchor?.x) ? anchor.x + (Number.isFinite(anchor.width) ? anchor.width : 0) : bounds.width - 12),
        top: bounds.y + (Number.isFinite(anchor?.y) ? anchor.y - 4 : 60),
        bottom: bounds.y + (Number.isFinite(anchor?.y) ? anchor.y + (Number.isFinite(anchor.height) ? anchor.height : 0) + 4 : 64),
      };
      const { x, y } = require("./rea-extension-popup.cjs").preferredBounds({ width, height }, display, screenAnchor);
      const popup = new BrowserWindow({ parent, x: Math.round(x), y: Math.round(y), width, height,
        show: false, frame: false, resizable: false, minimizable: false, maximizable: false, fullscreenable: false,
        skipTaskbar: true, backgroundColor: "#ffffff", webPreferences: { session: state.session,
          sandbox: true, nodeIntegration: false, contextIsolation: true, enablePreferredSizeMode: true,
          preload: path.join(__dirname, "rea-extension-popup-preload.cjs") } });
      let closed = false;
      const stopSizing = require("./rea-extension-popup.cjs").followPreferredSize({ window: popup, screen: electron.screen, anchor: screenAnchor });
      const event = type => { if (!contents.isDestroyed()) contents.emit(type, {}, { extensionId: id }); };
      const cleanup = () => {
        if (closed) return; closed = true;
        stopSizing();
        if (state.popups.get(contents)?.window === popup) state.popups.delete(contents);
        contents.off("did-start-navigation", onNavigate); contents.off("destroyed", close);
        parent.off("closed", close); event("extension-action-popup-closed");
      };
      const close = () => { cleanup(); if (!popup.isDestroyed()) popup.destroy(); };
      const onNavigate = (_event, _url, _inPlace, isMainFrame) => { if (isMainFrame) close(); };
      state.popups.set(contents, { id, window: popup, close });
      popup.once("closed", cleanup); popup.on("blur", close);
      contents.on("did-start-navigation", onNavigate); contents.once("destroyed", close); parent.once("closed", close);
      popup.webContents.setWindowOpenHandler(() => ({ action: "deny" }));
      popup.webContents.on("will-navigate", (e, url) => {
        if (!url.startsWith(`chrome-extension://${id}/`)) e.preventDefault();
      });
      popup.webContents.on("before-input-event", (event, input) => { if (input.type === "keyDown" && input.key === "Escape" && !input.isComposing) { event.preventDefault(); close(); } });
      event("extension-action-popup-opening");
      popup.once("ready-to-show", () => {
        if (closed || !targetValid()) return close();
        popup.showInactive(); event("extension-action-popup-opened");
      });
      popup.loadURL(`chrome-extension://${id}/${path.relative(extension.path, file).split(path.sep).map(encodeURIComponent).join("/")}${popupURL.search}${popupURL.hash}`)
        .catch(close);
      return "triggered";
    };
    contents.beginExtensionActionContextMenu ??= id => {
      if (!targetValid()) return { status: "invalid-target" };
      const extension = state.api.getExtension(id);
      if (!extension) return { status: "invalid-extension" };
      const entry = state.entries.find(e => e.id === id);
      if (!entry) return { status: "invalid-extension" };
      const menuId = randomUUID();
      const close = () => {
        if (!state.menus.delete(menuId)) return;
        contents.off("destroyed", close); contents.off("did-start-navigation", onNavigate);
        if (!contents.isDestroyed()) contents.emit("extension-action-context-menu-closed", {}, { menuId });
      };
      const onNavigate = (_e, _url, _inPlace, mainFrame) => { if (mainFrame) close(); };
      state.menus.set(menuId, { extensionId: id, owner: contents, close });
      contents.once("destroyed", close); contents.on("did-start-navigation", onNavigate);
      return { status: "opened", menuId, items: [
        { type: "checkbox", commandId: 1, label: "固定到工具栏", enabled: true, actionable: true, checked: entry.pinned },
        { type: "normal", commandId: 2, label: "移除扩展", enabled: true, actionable: true },
      ] };
    };
    contents.executeExtensionActionContextMenuCommand ??= (menuId, command) => {
      const menu = state.menus.get(menuId);
      if (!menu || menu.owner !== contents || !targetValid()) return false;
      const entry = state.entries.find(e => e.id === menu.extensionId);
      if (!entry || ![1, 2].includes(command)) return false;
      if (command === 1) state.api.setExtensionPinned(entry.id, !entry.pinned);
      else state.remove(entry.id, BrowserWindow.fromWebContents(contents.hostWebContents ?? contents))
        .catch(() => {});
      menu.close(); return true;
    };
    contents.closeExtensionActionContextMenu ??= menuId => {
      const menu = state.menus.get(menuId); if (menu?.owner === contents) menu.close();
    };
    contents.showExtensionActionContextMenu ??= (id, options) => new Promise(resolve => {
      const result = contents.beginExtensionActionContextMenu(id, options);
      if (result.status !== "opened") return resolve(result.status);
      const done = (_e, e) => {
        if (e.menuId !== result.menuId) return;
        contents.off("extension-action-context-menu-closed", done); resolve("closed");
      };
      contents.on("extension-action-context-menu-closed", done);
      Menu.buildFromTemplate(result.items.map(item => ({ type: item.type, label: item.label,
        checked: item.checked, enabled: item.enabled,
        click: () => contents.executeExtensionActionContextMenuCommand(result.menuId, item.commandId) })))
        .popup({ window: BrowserWindow.fromWebContents(contents.hostWebContents ?? contents),
          callback: () => contents.closeExtensionActionContextMenu(result.menuId) });
    });
  }

  ipcMain.handle(CHANNEL, async (event, request) => {
    const frame = event.senderFrame;
    const state = states.get(event.sender.session);
    if (!state || frame?.url !== MANAGER || frame.parent != null || event.sender.isDestroyed()) throw Error("Invalid extension manager owner");
    await state.queue;
    if (state.registryError) throw Error(state.registryError);
    const parent = BrowserWindow.fromWebContents(event.sender.hostWebContents ?? event.sender);
    switch (request?.type) {
      case "list": return state.list();
      case "load": await state.loadSelected(parent); break;
      case "enable": await state.setEnabled(request.id, request.enabled); break;
      case "remove": await state.remove(request.id, parent); break;
      case "pin": {
        const result = state.api.setExtensionPinned(request.id, request.pinned);
        if (state.list().nativePinSupported && !["updated", "unchanged"].includes(result)) throw Error("原生固定操作未完成：" + result);
        break;
      }
      case "import-legacy-pins": {
        const current = () => !isClosing() && !event.sender.isDestroyed() && event.sender.mainFrame === frame && frame.url === MANAGER && (!parent || !parent.isDestroyed());
        const pinMigration = await state.importLegacyPins(parent, current);
        return { ...state.list(), pinMigration };
      }
      default: throw Error("Unknown extension manager operation");
    }
    return state.list();
  });
  app.on("session-created", patchSession);
  app.on("web-contents-created", (_event, contents) => patchContents(contents));
  app.whenReady().then(() => {
    patchSession(session.fromPartition(PARTITION));
    for (const contents of webContents.getAllWebContents()) patchContents(contents);
  });
  ownCleanup(() => ipcMain.removeHandler(CHANNEL));
}

async function importExtension(session, plan) {
  const state = states.get(session); if (!state) throw Error("扩展系统尚未就绪");
  await state.queue; return state.importExtension(plan);
}
module.exports = { install, importExtension, managerURL: MANAGER };
