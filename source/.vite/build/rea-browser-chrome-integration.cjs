"use strict";

// Main-only coordinator. Imports do not launch a browser or read Profile data.
// Root installs this with the real BrowserHostManager, original native hooks,
// and the matching Profile/Engine/Account/Page candidates in one source batch.
const fs = require("node:fs"), path = require("node:path"), os = require("node:os");
const { randomUUID } = require("node:crypto");
const { createChromeEngineService, browserUrl } = require("./rea-browser-chrome-engine.cjs");
const { createChromeAccountService } = require("./rea-browser-chrome-account.cjs");
const { createChromePageBackend } = require("./rea-browser-chrome-page.cjs");
const { installChromeViewBridge } = require("./rea-browser-chrome-view-bridge.cjs");
const { accountObservation, managementCompletion } = require("./rea-browser-management-completion.cjs");
const alive = value => !!value && typeof value.isDestroyed === "function" && !value.isDestroyed();
const object = value => value !== null && typeof value === "object" && !Array.isArray(value);
const text = (value, maximum = 512) => typeof value === "string" && value.length > 0 && value.length <= maximum && !/[\u0000-\u001f\u007f]/.test(value);
const fault = (code, message) => Object.assign(Error(message), { code });
const routeKey = route => JSON.stringify([route.conversationId, route.browserTabId]);
const pendingAuthentication = value => value?.nativeFlow?.requiresUserConfirmation === true ||
  ["dispatching", "awaiting-user", "verification-pending", "awaiting-native-confirmation"].includes(value?.nativeFlow?.phase);
let currentIntegration = null;

function routeValue(value) {
  if (!object(value) || !text(value.conversationId) || !text(value.browserTabId)) throw fault("chrome_integration_route_invalid", "浏览器标签页归属无效");
  return Object.freeze({ conversationId: value.conversationId, browserTabId: value.browserTabId });
}
function safeOpened({ profileId, route = null, backendKind, status, handled = true, surfacePurpose = "browse", needsNativeWindow = false, reason = null }) {
  return { schema: "ChatNPDChromeOpened.v1", profileId, route, backendKind, status, handled, surfacePurpose,
    needsNativeWindow, ...(text(reason, 160) ? { reason } : {}) };
}
function safePageState(value, purpose = "browse") {
  if (!object(value) || value.backendKind !== "official-chrome" || !text(value.profileId) ||
      !Number.isSafeInteger(value.engineGeneration) || value.engineGeneration < 1 || !text(value.targetGeneration) ||
      !Number.isSafeInteger(value.documentGeneration) || value.documentGeneration < 1) return null;
  let route; try { route = routeValue(value.route); } catch { return null; }
  const result = { backendKind: "official-chrome", route, profileId: value.profileId, engineGeneration: value.engineGeneration,
    targetGeneration: value.targetGeneration, documentGeneration: value.documentGeneration, closed: value.closed === true,
    loading: value.loading === true, role: purpose === "browse" ? "page" : "account-control", surfacePurpose: purpose };
  if (purpose === "browse") {
    try { result.url = browserUrl(value.url); } catch { result.url = "about:blank"; }
    if (typeof value.title === "string") result.title = value.title.slice(0, 512);
  }
  if (/^chrome_[a-z0-9_]{1,120}$/.test(value.error?.code ?? "")) result.error = { code: value.error.code };
  return result;
}

function installChromeBrowserIntegration({ electron, profiles, profileApi, home, windowManager, browserHostManager,
  runtime, nativeHooks, resourcesPath = process.resourcesPath, onChromeDownload = null,
  factories = { createChromeEngineService, createChromeAccountService, createChromePageBackend, installChromeViewBridge } } = {}) {
  if (!electron?.app || !profiles || !profileApi?.registry || !windowManager || !browserHostManager?.windows ||
      !runtime || !nativeHooks || !path.isAbsolute(home || "") ||
      ["getRegistryForChromeEngine", "chooseGoogleEngine", "chooseBrowsingEngine", "browserEnvironmentIntent", "browserEngineChoice", "getProfile", "profileIdForTab", "selectedProfileIdForTab"].some(name => typeof profiles[name] !== "function") ||
      ["open", "readAccount", "getAccountState", "signIn", "prepareTabProfile", "completeTabProfile"].some(name => typeof nativeHooks[name] !== "function"))
    throw fault("chrome_integration_configuration_invalid", "浏览器原生资料和页面服务尚未连接");
  if (currentIntegration) return currentIntegration;
  const records = new Map(), transitions = new Map(), actions = new Map(), viewOwners = new Map(), retiredViews = new Map(), forcedNativeRoutes = new Map(), activeDownloads = new Map(), pendingOperations = new Set(), receiptOwners = new WeakMap(), originalPages = new WeakMap(), originalNativeFactories = new WeakMap();
  const lifetime = new AbortController(); let engine = null, account = null, ordinary = null, accountPages = null, bridge = null;
  let disposed = false, quitting = false, quitPromise = null;
  const signInPresentations = new Map(), signInWatchers = new Map();
  const broadcast = () => { if (!disposed) try { profiles.notifyNativeAccountState(); } catch {} };
  function live() { if (disposed || quitting) throw fault("chrome_integration_closed", "浏览器服务正在关闭"); }
  function track(promise) {
    const task = Promise.resolve(promise); pendingOperations.add(task);
    task.then(() => pendingOperations.delete(task), () => pendingOperations.delete(task)); return task;
  }
  function operation(record, kind, externalSignal, callback) {
    live(); if (record.operation || record.closing || transitions.has(record.key)) throw fault("chrome_integration_route_busy", "此网页正在更新或移交");
    const controller = new AbortController(), abort = () => controller.abort();
    lifetime.signal.addEventListener("abort", abort, { once: true }); externalSignal?.addEventListener("abort", abort, { once: true });
    if (externalSignal?.aborted || lifetime.signal.aborted) abort();
    const task = { kind, controller, promise: null }; record.operation = task;
    task.promise = track(Promise.resolve().then(() => callback(controller.signal)).catch(error=>{settleDeferredMounts(record,error);record.materializeError=/^chrome_[a-z0-9_]+$/.test(error?.code??"")?error.code:"chrome_integration_page_unavailable";publishOriginalState(record);throw error;}).finally(() => {
      lifetime.signal.removeEventListener("abort", abort); externalSignal?.removeEventListener("abort", abort);
      if (record.operation === task) record.operation = null;
      if(!record.operation&&!transitions.has(record.key)&&record.ordinaryState&&!record.ordinaryState.closed)settleDeferredMounts(record);
      broadcast();
    })); return task.promise;
  }
  function canonical(id) { return profiles.getProfile(id).id; }
  function ordinaryNavigationURL(value) {
    try { const href=browserUrl(value); return href==="about:blank"?null:href; } catch { return null; }
  }
  function intendedChrome(id) {return profiles.browserEnvironmentIntent(id)?.kind==="official-chrome";}
  // Ordinary pages always render in the profile's own persistent in-app
  // partition. A hidden Chrome window delivers no screencast frames, so an
  // official Chrome profile is used only for its Google account step.
  function ordinaryChrome() {return false;}
  function establishOrdinaryChoice(context,id,url) {
    ensureSelected(context,id);
    const previous=profiles.browserEngineChoice(id);
    const choice=previous??profiles.chooseBrowsingEngine(id,profileApi.registry.snapshot().revision,{url}).engineChoice;
    const record=records.get(routeKey(context.route));
    if(record) {
      if(record.profileId!==id||record.choiceId!==null&&record.choiceId!==choice.choiceId)throw fault("chrome_integration_profile_changed","此网页的浏览器环境选择已变化");
      record.choiceId=choice.choiceId;
    }
    return choice;
  }
  function settleDeferredMounts(record,error=null) {
    for(const wait of [...record.pendingMounts??[]])error?wait.reject(error):wait.resolve();
  }
  function awaitOrdinaryMaterialization(record) {
    if(record.ordinaryState&&!record.ordinaryState.closed)return Promise.resolve();
    return new Promise((resolve,reject)=>{
      const finish=error=>{if(!record.pendingMounts?.has(wait))return;record.pendingMounts.delete(wait);lifetime.signal.removeEventListener("abort",closed);owner.removeListener("closed",closed);error?reject(error):resolve();};
      const owner=record.owner,wait={resolve:()=>finish(),reject:finish},closed=()=>finish(fault("chrome_integration_page_unavailable","空白网页显示已解除"));
      record.pendingMounts??=new Set();record.pendingMounts.add(wait);
      lifetime.signal.addEventListener("abort",closed,{once:true});owner.once("closed",closed);
      if(lifetime.signal.aborted||record.closing||records.get(record.key)!==record)closed();
    });
  }
  function locate(owner, inputRoute, { current = false } = {}) {
    const window = runtime.ownerWindow(electron, owner), route = routeValue(inputRoute);
    if (!alive(window) || !alive(window.webContents)) throw fault("chrome_integration_owner_closed", "浏览器窗口已关闭");
    const matches = [];
    for (const state of browserHostManager.windows.values()) {
      if (state.window !== window && state.tabSourceWindow?.window !== window) continue;
      for (const thread of state.threads.values()) if (thread.conversationId === route.conversationId && thread.browserTabId === route.browserTabId)
        matches.push({ owner: window, state, thread, route });
    }
    if (matches.length !== 1) throw fault("chrome_integration_route_unavailable", "此标签页正在移交或尚未建立");
    if (current) {
      const selected = browserHostManager.getCurrentWindowState(window.webContents);
      if (!selected || selected.activeConversationId !== route.conversationId || selected.activeBrowserTabId !== route.browserTabId)
        throw fault("chrome_integration_route_not_current", "请在当前浏览器标签页操作");
    }
    return matches[0];
  }
  function contextKey(owner, route) {
    const window = runtime.ownerWindow(electron, owner);
    const context = route ? profileApi.routeContexts.get(routeKey(route)) ?? profileApi.contexts.get(window) : profileApi.contexts.get(window);
    return context?.key ?? "general";
  }
  function ensureSelected(context, id) {
    if (profiles.isRetiredTab(context.route) || profiles.profileIdForTab(context.route) !== id ||
        profiles.selectedProfileIdForTab(context.route, context.owner) !== id)
      throw fault("chrome_integration_profile_changed", "此标签页的浏览器资料已变化");
  }
  function guestFor(context) { const contents = context.thread.page?.view?.webContents; return alive(contents) ? contents : null; }
  function checkIdle(context, id, { accountFlow = false, agentOperation = false } = {}) {
    if (!alive(context.owner) || context.state.isClosing || context.state.pendingWindowTransfer || context.thread.pendingWindowTransfer ||
        context.thread.pendingTeardown || windowManager.appQuitting || profileApi.removing)
      throw fault("chrome_integration_route_busy", "此网页正在移交或关闭");
    if (!agentOperation && (context.thread.isBrowserUseActive || context.thread.isAgentControllingBrowser || context.thread.page?.isAgentInitiatedLoad) ||
        context.thread.isTabCaptureActive || context.thread.pendingCommentModeActivation || context.thread.snapshot?.isTweaksEditorOpen ||
        browserHostManager.comments?.hasActiveEditor?.(context.state.owner, context.route.conversationId, context.route.browserTabId, context.thread))
      throw fault("chrome_integration_route_busy", "此网页有正在进行的操作或编辑");
    if (browserHostManager.downloadStore.hasActiveDownloadForRoute(context.route) ||
        [...activeDownloads.values()].some(value => value.profileId === id && routeKey(value.route) === routeKey(context.route)))
      throw fault("chrome_integration_download_busy", "请先完成或取消此网页的下载");
    if (!accountFlow && account && pendingAuthentication(account.checkedSnapshot(id)))
      throw fault("chrome_integration_account_pending", "请先完成此资料的 Google 原生确认");
  }
  function recordFor(context, id, { create = false } = {}) {
    const key = routeKey(context.route), existing = records.get(key);
    if (existing) {
      if (existing.profileId !== id) throw fault("chrome_integration_profile_changed", "此网页仍属于原浏览器资料");
      if (existing.owner !== context.owner && [...viewOwners.values()].some(value => value.record === existing))
        throw fault("chrome_integration_transfer_pending", "原窗口的网页显示尚未移交");
      existing.owner = context.owner; return existing;
    }
    if (!create) return null;
    if (records.size >= 1000) throw fault("chrome_integration_tab_limit", "已打开的浏览器标签过多");
    const choice = profiles.browserEngineChoice(id);
    if ((!choice&&!intendedChrome(id)) || choice&&choice.kind !== "official-chrome" || guestFor(context)) throw fault("chrome_integration_native_guest_retained", "此原生网页保留当前登录环境");
    const record = { key, route: context.route, profileId: id, owner: context.owner, backendKind: "official-chrome", choiceId: choice?.choiceId??null,
      phase: "deferred",pendingMounts:new Set(), presented: "ordinary", ordinaryState: null, accountState: null, accountHolder: null,
      accountPurpose: null, pendingAccount: false, operation: null, closing: false, committed: false };
    records.set(key, record); return record;
  }
  function assertBackendRoute(inputRoute, id, plane) {
    try {
      if (disposed) return false;
      const route = routeValue(inputRoute), record = records.get(routeKey(route));
      if (!record || record.profileId !== id || record.backendKind !== "official-chrome" || record.closing) return false;
      const transition=transitions.get(record.key);
      if(transition&&!(plane==="ordinary"&&transition.phase==="materializing"&&transition.destinationRecord===record&&transition.profileId===id))return false;
      const context = locate(record.owner, route); ensureSelected(context, id);
      const choice = profiles.browserEngineChoice(id);
      // The actual committed record owns its backend. A later preference does
      // not replace an existing native guest or a retained Chrome page.
      return !!choice && (plane === "ordinary" || record.pendingAccount || !!record.accountHolder);
    } catch { return false; }
  }
  function engineRegistry() {
    const source = profiles.getRegistryForChromeEngine();
    return Object.freeze({ resolveLocalProfileId: id => source.resolveLocalProfileId(id), getLegacyProfile: id => source.getLegacyProfile(id), get(id) {
      const row = source.get(id);
      const preserved = row.legacyChromeProfileId ? source.getLegacyProfile(row.legacyChromeProfileId) : null;
      if (preserved?.chromeSource !== "desktop") return row;
      // This explicit connection uses a new managed root under the logical ID.
      // The real registry and retained desktop records are never rewritten.
      const own = { ...row }; delete own.legacyChromeProfileId; delete own.chromeSource; delete own.chromeProfileDirectory;
      return own;
    } });
  }
  function checkAction(action, { current = true } = {}) {
    if (!action || actions.get(action.profileId) !== action || disposed || quitting || action.controller.signal.aborted)
      throw fault("chrome_integration_action_retired", "Google 账号操作已解除");
    if (profileApi.registry.snapshot().revision !== action.revision || contextKey(action.owner, action.route) !== action.contextKey)
      throw fault("chrome_integration_profile_changed", "账号操作期间资料或项目已变化");
    if (action.route) {
      const context = locate(action.owner, action.route, { current }); ensureSelected(context, action.profileId); checkIdle(context, action.profileId, { accountFlow: true });
      return context;
    }
    if (!alive(action.owner) || profiles.selectedProfileIdForWindow(action.owner) !== action.profileId)
      throw fault("chrome_integration_profile_changed", "设置窗口的当前浏览器资料已变化");
    return null;
  }
  function serviceState(plane, value) {
    const key = routeKey(routeValue(value.route)), record = records.get(key);
    if (!record || record.profileId !== value.profileId) return;
    const purpose = plane === "ordinary" ? "browse" : record.accountPurpose ?? "people";
    const state = safePageState(value, purpose); if (!state) return;
    const previous = plane === "ordinary" ? record.ordinaryState : record.accountState;
    if (previous && (previous.engineGeneration !== state.engineGeneration || previous.targetGeneration !== state.targetGeneration)) return;
    if (plane === "ordinary") record.ordinaryState = state; else record.accountState = state;
    if (plane === "ordinary") { publishOriginalState(record); updateOriginalNavigation(record); }
    if (record.presented === plane && !record.operation && !transitions.has(key)) broadcast();
  }
  function serviceClosed(plane, value) {
    const record = records.get(routeKey(routeValue(value.route))); if (!record || record.profileId !== value.profileId) return;
    const expected = plane === "ordinary" ? record.ordinaryState : record.accountState;
    if (expected && (value.engineGeneration != null && value.engineGeneration !== expected.engineGeneration ||
        value.targetGeneration != null && value.targetGeneration !== expected.targetGeneration)) return;
    const backend = plane === "ordinary" ? ordinary : accountPages;
    // Older backend callbacks may omit target generations. Never let that
    // callback retire a new target now resident at the same logical route.
    let resident = null; try { resident = backend?.state({ route: record.route }); } catch {}
    if (resident && resident.closed !== true) return;
    if (plane === "account" && value.released === true) { record.accountHolder = null; record.accountState = null; record.accountPurpose = null; record.pendingAccount = false; record.accountHiddenAfterFrame = false; record.presented = "ordinary"; }
    if (plane === "ordinary" && value.released === true && value.nativeClosed === true) record.ordinaryState = null;
    if (!record.operation) broadcast();
  }
  // Main-only certificates bind native management to one actual account-frame input.
  // They retain no event text, email, passphrase, or clock-based intent window.
  const managementInputs = new Map(), managementCloseOwners = new Map(), managementWatches = new Map();
  const managementMethods = new Set(["showSyncPassphraseDialog", "startSyncingWithEmail", "startKeyRetrieval", "startSignIn"]);
  async function reapReturnedWatch(id) {
    const held=managementWatches.get(id);if(!held?.returnedToApp)return;
    const stopped=held.watcher?await held.watcher.close():{exited:true};
    if(stopped.exited===true&&managementWatches.get(id)===held)managementWatches.delete(id);
  }
  function notifyManagementObservation(held, sequence, kind) {
    const notify = held?.kind === "signin" ? account?.notifyNativeFlowObservation : account?.notifyManagementObservation;
    if (!held || !held.dispatchRecorded || managementWatches.get(held.profileId) !== held ||
        !Number.isSafeInteger(sequence) || sequence <= (held.notifications[kind] ?? -1) ||
        typeof notify !== "function") return;
    const result = notify({ profileId: held.profileId, actionId: held.actionId,
      engineGeneration: held.engineGeneration, nativeProfileOwnerKey: held.nativeProfileOwnerKey });
    if (result?.accepted === true) held.notifications[kind] = sequence;
  }
  function managementInputKind(event) {
    if (!object(event)) return null;
    const kind = event.kind ?? event.type, action = event.kind ? event.type : event.action;
    if (kind === "mouse" && action === "mouseReleased" && event.button === "left") return "pointer";
    if (kind === "key" && ["keyDown", "rawKeyDown", "keyUp"].includes(action) &&
        ["Enter", " ", "Space", "Spacebar"].includes(event.key ?? event.code)) return "keyboard";
    return null;
  }
  function checkManagementInput(ticket) {
    live(); const record = ticket.record, tracked = ticket.tracked;
    if (managementInputs.get(record.key) !== ticket || records.get(record.key) !== record ||
        record.closing || record.presented !== "account" || record.accountPurpose !== "sync" ||
        transitions.has(record.key) || viewOwners.get(ticket.viewToken) !== tracked || tracked.detaching ||
        tracked.record !== record || tracked.plane !== "account" || tracked.owner !== ticket.owner ||
        !alive(ticket.owner) || ticket.owner.isVisible?.() !== true)
      throw fault("chrome_integration_management_input_changed", "账号操作所属页面已变化");
    const context = locate(ticket.owner, record.route, { current: true });
    ensureSelected(context, record.profileId); checkIdle(context, record.profileId, { accountFlow: true });
    const holder = record.accountHolder, target = holder?.lease?.targetInfo(holder?.target?.targetId);
    if (!holder || target?.role !== "account-control" || target.sessionAttached !== true ||
        holder.target.targetId !== ticket.targetId || target.targetId !== ticket.targetId ||
        target.targetGeneration !== ticket.targetGeneration || target.engineGeneration !== ticket.engineGeneration ||
        target.profileId !== record.profileId || target.nativeProfileOwnerKey !== ticket.nativeProfileOwnerKey ||
        ["mountId", "mountGeneration", "viewportGeneration"].some(key => tracked.binding[key] !== ticket[key]) ||
        accountPages.state({ route: record.route }).documentGeneration !== ticket.documentGeneration)
      throw fault("chrome_integration_management_input_changed", "账号操作的实际文档或资料已变化");
    return target;
  }
  async function beforeManagementAction(id, binding) {
    const route = routeValue(binding?.route), ticket = managementInputs.get(routeKey(route));
    if (!ticket || ticket.record.profileId !== id || ticket.inputActionId !== binding.inputActionId ||
        ticket.consumed || !ticket.pending && ticket.inputAccepted !== true ||
        binding.source !== "official-chrome-runtime" || binding.stage !== "before-native-management-window" ||
        !managementMethods.has(binding.method) || !text(binding.managementActionId, 128)) return false;
    checkManagementInput(ticket);
    if (actions.has(id) || ticket.record.operation || binding.targetId !== ticket.targetId ||
        binding.targetGeneration !== ticket.targetGeneration || binding.engineGeneration !== ticket.engineGeneration ||
        binding.nativeProfileOwnerKey !== ticket.nativeProfileOwnerKey ||
        ["viewToken", "mountId", "mountGeneration", "viewportGeneration", "documentGeneration", "frameSequence"].some(key => binding[key] !== ticket[key]) ||
        binding.settingsDocument?.frameId !== ticket.settingsDocument?.frameId ||
        binding.settingsDocument?.loaderId !== ticket.settingsDocument?.loaderId) return false;
    const actual = engine.snapshot().profiles.find(value => value.profileId === id && value.state === "ready");
    if (!actual || actual.engineGeneration !== binding.engineGeneration || actual.nativeProfileOwnerKey !== binding.nativeProfileOwnerKey ||
        actual.browserVersion !== binding.actualBrowserVersion || actual.nativeProfileOwnerObserved !== true || actual.ownedProcess !== true) return false;
    ticket.consumed = true;
    const guard = { kind: "native-management-input", controller: new AbortController(), promise: null };
    ticket.guard = guard;
    ticket.record.operation = guard;
    let released = false, actionWatch = null;
    const validateCurrent = () => {
      if (released || ticket.record.operation !== guard) throw fault("chrome_integration_management_input_changed", "账号操作已解除");
      checkManagementInput(ticket); return true;
    };
    const release = () => {
      if (released) return; released = true;
      if (ticket.record.operation === guard) ticket.record.operation = null;
      if (managementInputs.get(ticket.record.key) === ticket) managementInputs.delete(ticket.record.key);
      broadcast();
    };
    try {
      await reapReturnedWatch(id);validateCurrent();
      if (managementWatches.has(id)) throw fault("chrome_integration_management_confirmation_pending", "请先完成此资料的账号确认");
      const holder = ticket.record.accountHolder;
      const before = accountObservation(getOfficialChromeAccountState(id));
      if (!before || typeof holder?.lease?.createNativeConfirmationWatch !== "function" || typeof holder.lease.createAccountTargetWatch !== "function")
        throw fault("chrome_integration_management_confirmation_unavailable", "原生账号确认连接尚未就绪");
      let watcher = null, accessibilityUnavailable = false;
      try { watcher = await holder.lease.createNativeConfirmationWatch({ targetId: ticket.targetId, userAction: true,
        signal: lifetime.signal, onState: value => { if (value.closureObserved === true || value.presenceObserved === true)
          notifyManagementObservation(actionWatch, value.eventSequence, "native"); } }); }
      catch (error) {
        // Only the helper's exact no-permission result permits this optional
        // observer to be absent. Protocol/owner/cleanup failures still reject.
        if (error.code !== "chrome_native_confirmation_accessibility_unavailable" || error.observerStopPending === true) throw error;
        accessibilityUnavailable = true;
      }
      actionWatch = { kind:"management", watcher, holder, owner: ticket.owner, route: ticket.record.route,
        profileId: id, actionId: binding.managementActionId, method: binding.method,
        targetId: ticket.targetId, targetGeneration: ticket.targetGeneration,
        engineGeneration: ticket.engineGeneration, nativeProfileOwnerKey: ticket.nativeProfileOwnerKey,
        prepared: false, dispatchRecorded: false, action: null, targetWatcher: null, before, notifications: {}, accessibilityUnavailable };
      // Retain this exact observer independently of the visible account view.
      // A detach, guard release or pending close is not a native UI terminal.
      managementWatches.set(id, actionWatch);
      validateCurrent();
      if (watcher) actionWatch.action = await watcher.beginAction({ actionId: actionWatch.actionId,
        targetId: ticket.targetId, targetGeneration: ticket.targetGeneration, method: binding.method });
      validateCurrent();
      actionWatch.targetWatcher = await holder.lease.createAccountTargetWatch({ targetId: ticket.targetId,
        actionId: actionWatch.actionId, userAction: true, signal: lifetime.signal,
        onChange: value => notifyManagementObservation(actionWatch, value.sequence, "targets") });
      validateCurrent();
      return { allowed: true, validateCurrent,
        async beforeDispatch() {
          validateCurrent();
          if (managementWatches.get(id) !== actionWatch || actionWatch.prepared || !actionWatch.action && !actionWatch.accessibilityUnavailable)
            throw fault("chrome_integration_management_input_changed", "账号确认所属操作已变化");
          await actionWatch.targetWatcher.prepareDispatch();
          const prepared = watcher ? await watcher.prepareDispatch(actionWatch.actionId, actionWatch.action.token) :
            { dispatchPrepared: true, actionId: actionWatch.actionId, localObservationAvailable: false };
          const targetState = await actionWatch.targetWatcher.sample();
          if (!targetState.inventoryComplete || targetState.currentCandidateCount !== 0 || targetState.pendingCandidateCount !== 0)
            throw fault("chrome_integration_management_confirmation_pending", "账号页面还有待完成的确认");
          validateCurrent(); actionWatch.prepared = prepared.dispatchPrepared === true; return prepared;
        },
        recordDispatch(receipt) {
          if (managementWatches.get(id) !== actionWatch || !actionWatch.prepared || actionWatch.dispatchRecorded || receipt?.dispatchAttempted !== true)
            throw fault("chrome_integration_management_input_changed", "账号操作实际调用尚未确认");
          // The original method may itself navigate or close the settings view.
          // Keep its actual bound dispatch receipt even after that UI change;
          // this does not grant another method call or a completion claim.
          const actual = engine.snapshot().profiles.find(value => value.profileId === id && value.state === "ready");
          if (!actual || actual.engineGeneration !== actionWatch.engineGeneration || actual.nativeProfileOwnerKey !== actionWatch.nativeProfileOwnerKey)
            throw fault("chrome_integration_management_input_changed", "账号操作原生连接已变化");
          actionWatch.targetWatcher.recordDispatch(receipt);
          const recorded = watcher ? watcher.recordDispatch(actionWatch.actionId, actionWatch.action.token, receipt) :
            { recorded: true, actionId: actionWatch.actionId, authenticationCompleted: false };
          actionWatch.dispatchRecorded = recorded.recorded === true; return recorded;
        }, release };
    } catch (error) {
      // No native method/window has been admitted by this guard yet. Stop only
      // our observer, and keep pending helper cleanup owned by its Engine lease.
      if (actionWatch && !actionWatch.prepared) {
        actionWatch.targetWatcher?.close();
        const stopped = actionWatch.watcher ? await actionWatch.watcher.close().catch(() => ({ exited: false })) : { exited: true };
        if (stopped.exited === true && managementWatches.get(id) === actionWatch) managementWatches.delete(id);
      }
      release(); throw error;
    }
  }
  async function confirmManagementNativeFlowEnded(id, binding) {
    const held = managementWatches.get(id);
    if (!held || held.profileId !== id || held.actionId !== binding.actionId || held.method !== binding.method ||
        held.targetId !== binding.targetId || held.targetGeneration !== binding.targetGeneration ||
        held.engineGeneration !== binding.engineGeneration || held.nativeProfileOwnerKey !== binding.nativeProfileOwnerKey ||
        JSON.stringify(held.route) !== JSON.stringify(routeValue(binding.route)) || !held.action && !held.accessibilityUnavailable || !held.dispatchRecorded)
      return { ended: false, noNativeConfirmationUI: null, code: "chrome_integration_management_confirmation_pending" };
    const localRead = held.watcher ? held.watcher.localClosure(held.actionId, held.action.token) : Promise.resolve({ profileId: id,
      actionId: held.actionId, engineGeneration: held.engineGeneration, nativeProfileOwnerKey: held.nativeProfileOwnerKey,
      originalDispatchObserved: held.dispatchRecorded, localCoverageComplete: false, accessibilityPermissionUnavailable: true, observerId: null });
    const [local, targets] = await Promise.all([localRead, held.targetWatcher.sample()]);
    const after = binding.accountObservation;
    const result = managementCompletion({ owner: { profileId: id, actionId: held.actionId, targetId: held.targetId,
      targetGeneration: held.targetGeneration, engineGeneration: held.engineGeneration, nativeProfileOwnerKey: held.nativeProfileOwnerKey },
      method: held.method, before: held.before, after, native: local, targets, reason: binding.reason ?? null });
    return result;
  }
  async function beforeSignIn(id, binding) {
    const action=actions.get(id);checkAction(action);
    const actual=engine.snapshot().profiles.find(value=>value.profileId===id&&value.state==="ready");
    if(binding.source!=="official-chrome-runtime"||!actual||actual.engineGeneration!==binding.engineGeneration||
        actual.nativeProfileOwnerKey!==binding.nativeProfileOwnerKey||actual.browserVersion!==binding.actualBrowserVersion||
        actual.nativeProfileOwnerObserved!==true||actual.ownedProcess!==true||
        JSON.stringify(routeValue(binding.route))!==JSON.stringify(action.route))return false;
    if(binding.stage!=="before-native-dispatch")return true;
    await reapReturnedWatch(id);checkAction(action);
    // Sign-in runs in this profile's Chrome window; the Tab stays an in-app page.
    const record=records.get(routeKey(action.route))??null,lease=binding.lease;
    if(binding.actionId!==action.id||managementWatches.has(id)||typeof lease?.createAccountTargetWatch!=="function"||
        typeof lease?.createNativeConfirmationWatch!=="function")return false;
    const before=binding.accountObservation;
    const validateCurrent=()=>{
      checkAction(action);
      const target=lease.targetInfo(binding.targetId);
      if(target.targetId!==binding.targetId||
          target.targetGeneration!==binding.targetGeneration||target.role!=="account-control"||target.sessionAttached!==true||
          target.profileId!==id||target.engineGeneration!==binding.engineGeneration||target.nativeProfileOwnerKey!==binding.nativeProfileOwnerKey||
          lease.profileId!==id||lease.engineGeneration!==binding.engineGeneration||lease.nativeProfileOwnerKey!==binding.nativeProfileOwnerKey)
        throw fault("chrome_integration_profile_changed","登录页面所属资料已变化");
      return true;
    };
    validateCurrent();
    if(!before||before.profileId!==id||before.engineGeneration!==binding.engineGeneration||before.nativeProfileOwnerKey!==binding.nativeProfileOwnerKey)return false;
    let held=null,watcher=null,targetWatcher=null,accessibilityUnavailable=false,released=false;
    const stopUnsent=async()=>{
      targetWatcher?.close();
      const stopped=watcher?await watcher.close():{exited:true};
      if(stopped.exited===true&&managementWatches.get(id)===held)managementWatches.delete(id);
      return stopped;
    };
    try {
      try { watcher=await lease.createNativeConfirmationWatch({targetId:binding.targetId,userAction:true,signal:lifetime.signal,
        onState:value=>{if(value.closureObserved===true||value.presenceObserved===true)notifyManagementObservation(held,value.eventSequence,"native");}}); }
      catch(error){if(error.code!=="chrome_native_confirmation_accessibility_unavailable"||error.observerStopPending===true)throw error;accessibilityUnavailable=true;}
      validateCurrent();
      held={kind:"signin",watcher,holder:{lease},record,owner:action.owner,route:action.route,profileId:id,
        actionId:action.id,method:"startSignIn",targetId:binding.targetId,targetGeneration:binding.targetGeneration,
        engineGeneration:binding.engineGeneration,nativeProfileOwnerKey:binding.nativeProfileOwnerKey,
        before,accessibilityUnavailable,prepared:false,dispatchRecorded:false,action:null,targetWatcher:null,notifications:{}};
      managementWatches.set(id,held);
      if(watcher)held.action=await watcher.beginAction({actionId:action.id,targetId:held.targetId,targetGeneration:held.targetGeneration,method:"startSignIn"});
      validateCurrent();
      targetWatcher=await lease.createAccountTargetWatch({targetId:held.targetId,actionId:action.id,userAction:true,signal:lifetime.signal,
        onChange:value=>notifyManagementObservation(held,value.sequence,"targets")});held.targetWatcher=targetWatcher;
      validateCurrent();
      return {allowed:true,validateCurrent:()=>{if(released)throw fault("chrome_integration_action_retired","登录操作已解除");return validateCurrent();},
        async beforeDispatch(){
          validateCurrent();if(released||managementWatches.get(id)!==held||held.prepared)throw fault("chrome_integration_action_retired","登录操作已变化");
          await targetWatcher.prepareDispatch();
          const prepared=watcher?await watcher.prepareDispatch(held.actionId,held.action.token):{dispatchPrepared:true,actionId:held.actionId};
          const targets=await targetWatcher.sample();validateCurrent();
          if(!targets.inventoryComplete||targets.currentCandidateCount!==0||targets.pendingCandidateCount!==0)
            throw fault("chrome_integration_management_confirmation_pending","此资料还有待完成的账号确认");
          held.prepared=prepared.dispatchPrepared===true;return prepared;
        },
        recordDispatch(receipt){
          const current=engine.snapshot().profiles.find(value=>value.profileId===id&&value.state==="ready");
          if(managementWatches.get(id)!==held||!held.prepared||held.dispatchRecorded||receipt?.dispatchAttempted!==true||
              !current||current.engineGeneration!==held.engineGeneration||current.nativeProfileOwnerKey!==held.nativeProfileOwnerKey)
            throw fault("chrome_integration_action_retired","登录调用所属资料已变化");
          targetWatcher.recordDispatch(receipt);
          const recorded=watcher?watcher.recordDispatch(held.actionId,held.action.token,receipt):{recorded:true,actionId:held.actionId};
          held.dispatchRecorded=recorded.recorded===true;return recorded;
        },
        async release(options){released=true;if(!held.dispatchRecorded&&options?.effectMayHaveOccurred!==true)await stopUnsent();}
      };
    } catch(error){await stopUnsent().catch(()=>{});throw error;}
  }
  async function confirmNativeFlowEnded(id,binding) {
    const held=managementWatches.get(id);
    if(held?.kind!=="signin"||binding.source!=="official-chrome-runtime")return {ended:false};
    return confirmManagementNativeFlowEnded(id,{...binding,method:"startSignIn"});
  }
  async function onNativeSignInEnded(id,completion) {
    const held=managementWatches.get(id);
    if(held?.kind!=="signin"||completion.actionId!==held.actionId||completion.scope!=="same-profile-management-action"||
        JSON.stringify(routeValue(completion.route))!==JSON.stringify(held.route))return {returnedToApp:false};
    const record=records.get(routeKey(held.route));
    // Wait for an admitted display/Tab operation to settle before restoring
    // its ordinary page. Never move a different Tab selected by the user.
    if(record&&(record!==held.record||record.profileId!==id||record.operation||transitions.has(record.key)))return {returnedToApp:false};
    const hidden=await held.holder.lease.hidePresentation({signal:lifetime.signal});
    if(hidden?.hidden!==true||hidden.ownedProcess!==true||hidden.onScreenWindows!==0)
      throw fault("chrome_integration_management_return_pending","Google 登录窗口尚未返回应用");
    if(record?.accountPurpose==="signin") {
      await detachViews(record,"account");
      const closed=await accountPages.close({route:record.route,reason:"native-signin-ended"});
      if(closed.closed!==true)return {returnedToApp:false};
      record.accountHolder=null;record.accountState=null;record.accountPurpose=null;record.pendingAccount=false;
      record.accountHiddenAfterFrame=false;record.presented="ordinary";record.phase="ready";
      publishOriginalState(record);settleDeferredMounts(record);broadcast();
    }
    held.targetWatcher.close();
    held.returnedToApp=true;
    const presentation=signInPresentations.get(id);signInPresentations.delete(id);
    if(presentation)await presentation.releasePresentation?.().catch(()=>{});
    const stopped=held.watcher?await held.watcher.close():{exited:true};
    if(stopped.exited===true&&managementWatches.get(id)===held)managementWatches.delete(id);
    broadcast();
    return {returnedToApp:true,observerCleanupPending:stopped.exited!==true};
  }
  async function onManagementEnded(id, completion) {
    const held = managementWatches.get(id);
    if (completion.schema === "ChatNPDChromeJavaScriptDialogCompletion.v1" && completion.source === "official-chrome-runtime" &&
        completion.ended === true && completion.scope === "same-profile-chrome-javascript-dialog" &&
        completion.nativeJavascriptDialogClosedObserved === true && completion.noNativeConfirmationUI === null) {
      const key = routeKey(routeValue(completion.route)), record = records.get(key), closing = managementCloseOwners.get(key);
      const holder = record?.accountHolder ?? closing?.holder;
      const dialog = account.checkedSnapshot(id)?.nativeFlow?.managementDialog;
      if (!holder || holder.profileId !== id || holder.target.targetId !== completion.targetId ||
          holder.target.targetGeneration !== completion.targetGeneration || holder.engineGeneration !== completion.engineGeneration ||
          holder.nativeProfileOwnerKey !== completion.nativeProfileOwnerKey || dialog?.actionId !== completion.actionId || dialog.open !== false)
        throw fault("chrome_integration_management_input_changed", "账号页面确认结束归属已变化");
      const candidates = await holder.lease.nativeSigninCandidates({ signal: lifetime.signal });
      if (candidates.length) return { returnedToApp: false };
      const hidden = await holder.lease.hidePresentation({ signal: lifetime.signal });
      return { returnedToApp: hidden?.hidden === true && hidden.ownedProcess === true && hidden.onScreenWindows === 0 };
    }
    if (!held || completion.ended !== true || completion.actionId !== held.actionId ||
        completion.engineGeneration !== held.engineGeneration || completion.nativeProfileOwnerKey !== held.nativeProfileOwnerKey)
      throw fault("chrome_integration_management_input_changed", "账号操作结束归属已变化");
    const hidden = await held.holder.lease.hidePresentation({ signal: lifetime.signal });
    if (hidden?.hidden !== true || hidden.ownedProcess !== true || hidden.onScreenWindows !== 0)
      throw fault("chrome_integration_management_return_pending", "Google 账号窗口尚未返回应用");
    held.targetWatcher.close();
    held.returnedToApp=true;
    const stopped = held.watcher ? await held.watcher.close() : { exited: true };
    if (stopped.exited === true && managementWatches.get(id) === held) managementWatches.delete(id);
    return { returnedToApp: true, observerCleanupPending: stopped.exited !== true };
  }
  function beforeManagementDialog(id, binding) {
    const route = routeValue(binding?.route), key = routeKey(route), record = records.get(key);
    const closeOwner = managementCloseOwners.get(key);
    const holder = record?.accountHolder ?? closeOwner?.holder, owner = record?.owner ?? closeOwner?.owner;
    if (binding.source !== "official-chrome-runtime" || binding.stage !== "before-native-management-dialog-window" ||
        !["beforeunload", "alert", "confirm", "prompt"].includes(binding.dialogType) || !text(binding.actionId, 128) ||
        !holder || !alive(owner) || owner.isVisible?.() !== true ||
        record?.profileId !== id && closeOwner?.profileId !== id) return false;
    if (typeof holder.lease.accountLifecycleTarget !== "function") return false;
    const lifecycle = holder.lease.accountLifecycleTarget({ targetId: binding.targetId, targetGeneration: binding.targetGeneration,
      engineGeneration: binding.engineGeneration, nativeProfileOwnerKey: binding.nativeProfileOwnerKey });
    let released = false;
    const validateCurrent = () => {
      live(); if (released || !alive(owner) || owner.isVisible?.() !== true ||
          holder.profileId !== id || holder.engineGeneration !== binding.engineGeneration ||
          holder.nativeProfileOwnerKey !== binding.nativeProfileOwnerKey || holder.target.targetId !== binding.targetId ||
          holder.target.targetGeneration !== binding.targetGeneration) throw fault("chrome_integration_management_dialog_changed", "账号确认所属资料已变化");
      const dialog = account.checkedSnapshot(id)?.nativeFlow?.managementDialog, target = lifecycle.targetInfo();
      if (dialog?.open !== true || dialog.actionId !== binding.actionId || dialog.dialogType !== binding.dialogType ||
          dialog.settingsDocument?.frameId !== binding.settingsDocument?.frameId ||
          dialog.settingsDocument?.loaderId !== binding.settingsDocument?.loaderId || target.role !== "account-control" ||
          target.sessionAttached !== true || target.targetGeneration !== binding.targetGeneration ||
          target.engineGeneration !== binding.engineGeneration || target.nativeProfileOwnerKey !== binding.nativeProfileOwnerKey)
        throw fault("chrome_integration_management_dialog_changed", "账号确认已关闭或文档已变化");
      const actual = engine.snapshot().profiles.find(value => value.profileId === id && value.state === "ready");
      if (!actual || actual.engineGeneration !== binding.engineGeneration || actual.nativeProfileOwnerKey !== binding.nativeProfileOwnerKey ||
          actual.browserVersion !== binding.actualBrowserVersion || actual.nativeProfileOwnerObserved !== true || actual.ownedProcess !== true)
        throw fault("chrome_integration_management_dialog_changed", "账号确认的原生连接已变化");
      if (record?.accountHolder === holder) {
        if (records.get(key) !== record || record.presented !== "account") throw fault("chrome_integration_management_dialog_changed", "账号确认页面已移交");
        const context = locate(owner, route, { current: true }); ensureSelected(context, id);
      } else if (!closeOwner || managementCloseOwners.get(key) !== closeOwner || closeOwner.holder !== holder ||
                 closeOwner.profileId !== id || closeOwner.owner !== owner || canonical(id) !== id)
        throw fault("chrome_integration_management_dialog_changed", "账号页面关闭归属已变化");
      return true;
    };
    validateCurrent();
    return { allowed: true, validateCurrent, release() { released = true; } };
  }
  async function inputAccountManagement(input, owner, tracked) {
    const inputKind = managementInputKind(input.event);
    if (!inputKind || tracked.plane !== "account" || tracked.record.accountPurpose !== "sync")
      return tracked.backend.input(input, owner);
    if (typeof account?.armManagementInput !== "function" || typeof account?.settleManagementInput !== "function")
      throw fault("chrome_integration_management_input_unavailable", "账号页面操作接线尚未就绪");
    const record = tracked.record, target = record.accountHolder?.target;
    const ticket = { record, tracked, owner, viewToken: input.viewToken, inputActionId: randomUUID(),
      profileId: record.profileId, route: record.route, targetId: target?.targetId, targetGeneration: target?.targetGeneration,
      engineGeneration: target?.engineGeneration, nativeProfileOwnerKey: record.accountHolder?.nativeProfileOwnerKey,
      mountId: input.mountId, mountGeneration: input.mountGeneration, viewportGeneration: input.viewportGeneration,
      documentGeneration: input.documentGeneration, frameSequence: input.frameSequence, pending: true, inputAccepted: false, consumed: false, settingsDocument: null };
    if (managementInputs.get(record.key)?.pending) throw fault("chrome_integration_management_input_busy", "上一账号操作正在处理");
    managementInputs.set(record.key, ticket);
    const params = { profileId: ticket.profileId, route: ticket.route, targetId: ticket.targetId,
      targetGeneration: ticket.targetGeneration, inputActionId: ticket.inputActionId, inputKind,
      viewToken: ticket.viewToken, mountId: ticket.mountId, mountGeneration: ticket.mountGeneration,
      viewportGeneration: ticket.viewportGeneration, documentGeneration: ticket.documentGeneration, frameSequence: ticket.frameSequence };
    let armed = false, settled = false;
    try {
      checkManagementInput(ticket);
      const result = await account.armManagementInput(params);
      if (result?.armed !== true || result.targetId !== ticket.targetId || result.targetGeneration !== ticket.targetGeneration ||
          result.engineGeneration !== ticket.engineGeneration || result.nativeProfileOwnerKey !== ticket.nativeProfileOwnerKey ||
          !text(result.settingsDocument?.frameId) || !text(result.settingsDocument?.loaderId))
        throw fault("chrome_integration_management_input_changed", "账号页面操作归属未确认");
      ticket.settingsDocument = result.settingsDocument; armed = true; checkManagementInput(ticket);
      const inputResult = await tracked.backend.input(input, owner);
      ticket.pending = false; ticket.inputAccepted = inputResult?.accepted === true;
      const ending = await account.settleManagementInput({ ...params, inputAccepted: ticket.inputAccepted }); settled = ending?.settled === true;
      if (settled && ending.nativeActionRequested === false && !ticket.consumed && managementInputs.get(record.key) === ticket) managementInputs.delete(record.key);
      return inputResult;
    } finally {
      ticket.pending = false;
      if (armed && !settled) await account.settleManagementInput({ ...params, inputAccepted: false }).catch(() => {});
      if (!ticket.inputAccepted && managementInputs.get(record.key) === ticket) managementInputs.delete(record.key);
    }
  }
  function services() {
    live(); if (engine) return;
    // Keep an unused profile engine warm for five minutes so reopening a page
    // does not repeat a cold Chrome start.
    engine = factories.createChromeEngineService({ home, registry: engineRegistry(), resourcesPath, idleTimeoutMs: 300000 });
    account = factories.createChromeAccountService({ engineService: engine, beforeManagementAction, beforeManagementDialog,
      confirmManagementNativeFlowEnded, onManagementEnded, beforeSignIn, confirmNativeFlowEnded, onNativeSignInEnded });
    const callbacks = plane => ({ engineService: engine, assertRoute: (route, id) => assertBackendRoute(route, id, plane),
      onState: value => serviceState(plane, value), onClosed: value => serviceClosed(plane, value), onFrame(owner, value) {
        const tracked = viewOwners.get(value.viewToken);
        if (tracked?.backend === (plane === "ordinary" ? ordinary : accountPages) && tracked.owner === owner && tracked.record.presented === plane)
          bridge?.frame(owner, value);
      }, onDownload: plane === "ordinary" ? download => {
        const record = records.get(routeKey(routeValue(download.route)));
        if (!record || record.profileId !== download.profileId || record.ordinaryState?.engineGeneration !== download.engineGeneration ||
            record.ordinaryState?.targetGeneration !== download.targetGeneration || !text(download.guid)) return;
        if (download.kind === "started") {
          if (activeDownloads.size >= 1000) return;
          activeDownloads.set(download.guid, { profileId: record.profileId, route: record.route });
        } else if (["completed", "canceled"].includes(download.state)) activeDownloads.delete(download.guid);
        if (typeof onChromeDownload === "function") try { onChromeDownload(download); } catch {}
      } : () => {} });
    ordinary = factories.createChromePageBackend(callbacks("ordinary")); accountPages = factories.createChromePageBackend(callbacks("account"));
    account.onChange(() => { if (!disposed) broadcast(); });
  }
  function nativeState(id) {
    try {
      const state = nativeHooks.getAccountState(id);
      return state?.schemaVersion === 1 && state.contractId === "chromium-settings-people-156" && state.profileId === id &&
        state.native?.observed === true && state.native.profileOwner?.state === "observed" ? state : null;
    } catch { return null; }
  }
  function getOfficialChromeAccountState(id) {
    try {
      id = canonical(id); if (!account || typeof account.checkedSnapshot !== "function") return null;
      const state = account.checkedSnapshot(id);
      if (state?.schema !== "ChatNPDOfficialChromeAccountState.v1" || state.source !== "official-chrome-runtime" || state.profileId !== id) return null;
      if (state.available !== true) return state;
      const actual = engine.snapshot().profiles.find(value => value.profileId === id && value.state === "ready");
      return actual && actual.nativeProfileOwnerObserved === true && actual.ownedProcess === true &&
        actual.engineGeneration === state.engineGeneration && actual.nativeProfileOwnerKey === state.nativeProfileOwnerKey &&
        actual.browserVersion === state.actualBrowserVersion ? state : null;
    } catch { return null; }
  }
  // Snapshot enrichment asks this for every profile row on every broadcast;
  // reuse the filesystem answer briefly instead of three lstat calls per row.
  let officialEntryCache = null;
  function officialEntryInstalled() {
    if (officialEntryCache && Date.now() - officialEntryCache.at < 5000) return officialEntryCache.value;
    const value = officialEntryInstalledNow(); officialEntryCache = { at: Date.now(), value }; return value;
  }
  function officialEntryInstalledNow() {
    if (process.platform !== "darwin") return false;
    try {
      const directory = resourcesPath ? path.join(resourcesPath, "native", "rea-browser-google-chrome") : path.resolve(__dirname, "../../native/rea-browser-google-chrome");
      const helper = fs.lstatSync(path.join(directory, "ChatNPD Chrome Profile"), { throwIfNoEntry: false });
      return !!helper?.isFile() && !helper.isSymbolicLink() && ["/Applications/Google Chrome.app", path.join(os.homedir(), "Applications/Google Chrome.app")]
        .some(file => { const value = fs.lstatSync(file, { throwIfNoEntry: false }); return value?.isDirectory() && !value.isSymbolicLink(); });
    } catch { return false; }
  }
  function getGoogleEntry(id, { owner = null, route = null } = {}) {
    id = canonical(id); let record = route ? records.get(routeKey(routeValue(route))) : null;
    if (record?.profileId !== id) record = null;
    const original = nativeState(id), choice = profiles.browserEngineChoice(id), connect = officialEntryInstalled();
    // This entry offers the official connection; it does not change the actual
    // Tab backend. A retained embedded guest moves only after the explicit
    // Google action completes its original beforeunload/prepare transaction.
    const selected="official-chrome";
    const actual = selected === "official-chrome" ? getOfficialChromeAccountState(id) : original;
    let action = "sign-in";
    if (selected === "official-chrome") action = pendingAuthentication(actual) ? "continue" : actual?.entryAction === "reauthenticate" ? "reauthenticate" : actual?.entryAction === "manage" ? "manage" : "sign-in";
    else action = actual?.account?.requiresReauthentication === true ? "reauthenticate" : actual?.account?.signedIn === true ? "manage" : "sign-in";
    return { schema: "ChatNPDGoogleEntry.v1", entryBackendKind: selected, entryAvailable: selected === "embedded" ? typeof nativeHooks.signIn === "function" : connect,
      canConnectOfficialChrome: connect, needsOfficialChoice: selected === "official-chrome" && !choice, action,
      nativePolicyState: original?.signIn?.allowed === true ? "allowed" : original?.signIn?.allowed === false ? "disabled" : "unknown" };
  }
  function tabBackendKind(owner, inputRoute) {
    try {
      const context = locate(owner, inputRoute), record = records.get(routeKey(context.route));
      return record && !record.closing && record.profileId === profiles.profileIdForTab(context.route) ? record.backendKind : "embedded";
    } catch { return "unavailable"; }
  }
  function officialChromePage(owner, inputRoute) {
    try { const context = locate(owner, inputRoute), record = records.get(routeKey(context.route)); if (record) ensureSelected(context, record.profileId); return record ?
      record.presented === "account" ? record.accountState : record.ordinaryState : null; } catch { return null; }
  }
  function currentPageURL(owner, inputRoute) {
    if (inputRoute) {
      const context = locate(owner, inputRoute), record = records.get(routeKey(context.route));
      if (record) ensureSelected(context, record.profileId);
      if (record?.backendKind === "official-chrome") return record.ordinaryState?.url ?? null;
    }
    return nativeHooks.currentPageURL(owner, inputRoute);
  }
  async function detachViews(record, plane = null) {
    const selected = [...viewOwners.entries()].filter(([, value]) => value.record === record && (!plane || value.plane === plane));
    for (const [token, value] of selected) {
      const result = await value.backend.detach(value.binding, value.owner);
      if (result?.detached !== true || result.inputReleased !== true || value.plane === "account" && result.closed !== true)
        throw fault("chrome_integration_detach_pending", "原网页显示解除尚未确认");
      viewOwners.delete(token); retiredViews.set(token, { owner: value.owner, result });
      if (retiredViews.size > 2048) retiredViews.delete(retiredViews.keys().next().value);
    }
  }
  async function ordinaryPage(record, signal, requestedURL = null) {
    const context=locate(record.owner,record.route);ensureSelected(context,record.profileId);
    const choice=profiles.browserEngineChoice(record.profileId);
    if(!choice||choice.kind!=="official-chrome")throw fault("chrome_integration_page_deferred","请通过实际网页导航建立此资料环境");
    if(record.choiceId===null)record.choiceId=choice.choiceId;
    if(record.choiceId!==choice.choiceId)throw fault("chrome_integration_profile_changed","此网页的浏览器环境选择已变化");
    services();
    if (!record.ordinaryState || record.ordinaryState.closed) {
      const url = requestedURL ?? profileApi.registry.tabNavigation(record.route)?.url;
      let initial = "about:blank"; try { initial = browserUrl(url); } catch {}
      record.ordinaryState = safePageState(await ordinary.materialize({ route: record.route, profileId: record.profileId, url: initial, signal }), "browse");
      if (!record.ordinaryState || record.ordinaryState.closed) throw fault("chrome_integration_page_unavailable", "Chrome 网页实际物化尚未完成");
      if (!record.committed&&!transitions.has(record.key)) {
        profileApi.registry.commitTabBackend(record.route, { profileId: record.profileId, kind: "official-chrome", choiceId: record.choiceId }, { completed: true });
        record.committed = true;
      }
      const context = locate(record.owner, record.route);
      if (!context.thread.page&&!transitions.has(record.key)) browserHostManager.materializeThreadPageState(context.state, context.thread,
        { kind: "fresh", page: { url: record.ordinaryState.url, title: record.ordinaryState.title ?? "", backendKind: "official-chrome" } });
      publishOriginalState(record);
    }
    // A cached ordinary target can return from native sign-in/manage with the
    // OS window still shown. Verify its real hidden state before reusing it.
    await ordinary.ensureHidden({route:record.route,signal});
    record.phase="ready";record.materializeError=null;publishOriginalState(record);
    return record.ordinaryState;
  }
  async function leaveAccount(record, signal) {
    const purpose = record.accountPurpose;
    // The account owner survives display detach and a pending close prompt.
    // This permit is created only inside the original main close/navigation path.
    if (purpose === "sync" && record.accountHolder) managementCloseOwners.set(record.key,
      { owner: record.owner, route: record.route, profileId: record.profileId, holder: record.accountHolder });
    await detachViews(record, "account");
    if (record.accountHolder || record.accountState) {
      const closed = await accountPages.close({ route: record.route, reason: "account-surface-left" });
      if (closed.closed !== true) throw fault("chrome_integration_detach_pending", "账号页面显示解除尚未确认");
    }
    record.accountHolder = null; record.accountState = null; record.accountPurpose = null; record.pendingAccount = false; record.accountHiddenAfterFrame = false; record.presented = "ordinary";
    const accountState = account?.checkedSnapshot(record.profileId);
    if (purpose === "sync" && account && (accountState?.nativeFlow?.managementConfirmationPending === true || !pendingAuthentication(accountState))) {
      const finished = await account.finish({ profileId: record.profileId, userAction: true, signal });
      record.accountContinuationPending = finished.released !== true;
      if (finished.released === true) managementCloseOwners.delete(record.key);
      // finish verifies native state/setup and actual lease retirement. A
      // pending result retains the account visibility owner and continuation.
    }
    // Leaving the display does not cancel native authentication. Its account
    // service owns the original native flow until actual completion/quit.
  }
  async function presentAccount(record, holder, purpose, signal, { needsNativeWindow = false } = {}) {
    services(); await detachViews(record, "ordinary");
    let existing = record.accountHolder;
    if (existing && (existing.target.targetId !== holder.target.targetId || existing.target.targetGeneration !== holder.target.targetGeneration)) { await leaveAccount(record, signal); existing = null; }
    record.pendingAccount = true; record.accountPurpose = purpose;
    try {
      const state = await accountPages.materialize({ route: record.route, profileId: record.profileId, signal, controlPresentation: holder });
      if (existing && existing !== holder) {
        const released = await holder.releasePresentation();
        if (released?.released !== true) throw fault("chrome_integration_detach_pending", "重复账号页面显示解除尚未确认");
      }
      record.accountHolder = existing ?? holder;
      record.accountHiddenAfterFrame = false;
      record.accountState = safePageState(state, purpose); record.presented = "account"; record.phase = "ready";
      return safeOpened({ profileId: record.profileId, route: record.route, backendKind: "official-chrome", status: "chrome-account-page-ready", surfacePurpose: purpose, needsNativeWindow });
    } catch (error) {
      if (record.accountHolder !== holder) await Promise.resolve(holder.releasePresentation()).catch(() => {});
      throw error;
    } finally { record.pendingAccount = false; }
  }
  async function ensureAccountRoute(action) {
    if (action.route) return checkAction(action);
    checkAction(action);
    // The original producer creates/registers the logical tab and supplies its
    // real opening receipt. No invented Tab or synthetic adopted-page ack.
    const opened = await nativeHooks.open({ profileId: action.profileId, owner: action.owner, url: "about:blank#chatnpd-new-tab", newWindow: false, presentation: "tab" });
    const window = electron.BrowserWindow.getAllWindows().find(value => alive(value) && value.id === opened?.windowId);
    const route = window && opened?.presentation === "tab" ? routeValue(opened.route) : null;
    if (!window || !route) throw fault("chrome_integration_browser_entry_required", "请在现有浏览器的菜单中继续 Google 账号操作");
    const context = locate(window, route, { current: true }); ensureSelected(context, action.profileId);
    action.owner = window; action.route = context.route; action.contextKey = contextKey(window, context.route); action.revision = profileApi.registry.snapshot().revision;
    return checkAction(action);
  }
  async function chooseOfficial(action) {
    checkAction(action);
    if (profiles.browserEngineChoice(action.profileId)) return;
    if (!officialEntryInstalled()) throw fault("chrome_integration_official_unavailable", "请先安装官方 Google Chrome，再使用此账号入口");
    // The explicit single Google entry is the authorized engine choice. The
    // actual old webpage still uses its original beforeunload transaction.
    profiles.chooseGoogleEngine(action.profileId, action.revision, { userAction: true });
    action.revision = profileApi.registry.snapshot().revision;
  }
  async function withAction(input, operation) {
    live(); if (input?.userAction !== true) throw fault("chrome_integration_user_action_required", "请通过 Google 账号入口明确操作");
    const id = canonical(input.profileId), owner = runtime.ownerWindow(electron, input.owner), route = input.route ? routeValue(input.route) : null;
    if (!alive(owner) || actions.has(id)) throw fault("chrome_integration_action_busy", "此资料的 Google 账号操作正在进行");
    const action = { profileId: id, owner, requestedOwner: owner, route, contextKey: contextKey(owner, route), revision: profileApi.registry.snapshot().revision,
      id: randomUUID(), controller: new AbortController() };
    const abort = () => action.controller.abort(); input.signal?.addEventListener("abort", abort, { once: true }); lifetime.signal.addEventListener("abort", abort, { once: true });
    if (input.signal?.aborted || lifetime.signal.aborted) abort(); actions.set(id, action);
    action.promise = track(Promise.resolve().then(() => { checkAction(action); return operation(action); }));
    try {
      const result = await action.promise;
      if (result?.schema === "ChatNPDChromeOpened.v1" && result.backendKind === "official-chrome" && action.route)
        receiptOwners.set(result, { owner: action.owner, requestedOwner: action.requestedOwner, route: action.route, profileId: id });
      return result;
    }
    finally { input.signal?.removeEventListener("abort", abort); lifetime.signal.removeEventListener("abort", abort); if (actions.get(id) === action) actions.delete(id); const record = action.route && records.get(routeKey(action.route)); if (record?.operation === action) record.operation = null; if(record&&!record.operation&&!transitions.has(record.key)&&record.ordinaryState&&!record.ordinaryState.closed)settleDeferredMounts(record);
      const held=managementWatches.get(id);if(held?.kind==="signin"&&held.dispatchRecorded)account?.notifyNativeFlowObservation?.({profileId:id,actionId:held.actionId,engineGeneration:held.engineGeneration,nativeProfileOwnerKey:held.nativeProfileOwnerKey});
      broadcast(); }
  }
  async function signIn(input) {
    return withAction(input, async action => {
      await chooseOfficial(action);
      await ensureAccountRoute(action);
      services(); checkAction(action);
      const opened = (status, extra = {}) => safeOpened({ profileId: action.profileId, route: action.route, backendKind: "official-chrome", status, ...extra });
      const state = await account.read({ profileId: action.profileId, signal: action.controller.signal, refresh: true }); checkAction(action);
      if (state.available !== true) return opened("chrome-operation-pending", { handled: false, surfacePurpose: "people", reason: "account-state-unavailable" });
      if (state.entryAction === "manage" && (state.nativeFlow?.managementConfirmationPending === true || !pendingAuthentication(state))) {
        // Chrome's own account settings in its real window; the Tab is unchanged.
        const managed = await account.manage({ profileId: action.profileId, route: action.route, userAction: true, signal: action.controller.signal }); checkAction(action);
        if (managed.handled !== true) throw fault("chrome_integration_account_unavailable", "Google 账号设置尚未就绪");
        await account.presentManagementWindow({ profileId: action.profileId, userAction: true, signal: action.controller.signal }); checkAction(action);
        return opened("chrome-native-window-handoff", { surfacePurpose: "sync", needsNativeWindow: true, reason: "account-settings-in-chrome" });
      }
      const requested = pendingAuthentication(state) ? state : await account.signIn({ profileId: action.profileId, userAction: true,
        userActionId: action.id, route: action.route, signal: action.controller.signal }); checkAction(action);
      if (requested.requestSent !== true && requested.nativeFlow?.requestSent !== true)
        return opened("chrome-operation-pending", { handled: false, surfacePurpose: "people", reason: requested.code ?? "native-signin-not-dispatched" });
      // Chrome's Google sign-in must run in a visible Chrome window: a hidden
      // window delivers no frames, and passkeys/2FA use native dialogs.
      // Chrome opens its accounts.google.com tab asynchronously; wait briefly for
      // it so that tab, not the settings page behind it, comes to the front.
      let holder;
      for (let attempt = 0; attempt < 15; attempt++) {
        holder = await account.nativeFlowPresentation({ profileId: action.profileId, route: action.route, userAction: true, signal: action.controller.signal }); checkAction(action);
        if (holder?.lease || !["native-target-not-observed", "native-presentation-busy"].includes(holder?.nativeHandoff?.reasonCode)) break;
        await new Promise(resolve => setTimeout(resolve, 400));
      }
      if (holder?.lease && holder?.target && typeof holder.presentNativeTarget === "function") {
        try { await holder.presentNativeTarget({ userAction: true, signal: action.controller.signal }); }
        catch (error) { await holder.releasePresentation?.().catch(() => {}); throw error; }
        signInPresentations.set(action.profileId, holder); watchSignIn(action.profileId);
        return opened("chrome-native-window-handoff", { surfacePurpose: "signin", needsNativeWindow: true, reason: "google-signin-in-chrome" });
      }
      const presentation = await account.presentNativeWindow({ profileId: action.profileId, route: action.route, userAction: true, signal: action.controller.signal }); checkAction(action);
      if (presentation?.presented === true && presentation.verified === true) {
        watchSignIn(action.profileId);
        return opened("chrome-native-window-handoff", { surfacePurpose: "signin", needsNativeWindow: true, reason: holder?.nativeHandoff?.reasonCode ?? "native-browser-membership-unavailable" });
      }
      return opened("chrome-operation-pending", { handled: false, surfacePurpose: "signin", reason: "native-window-presentation-unverified" });
    });
  }
  // Re-read the native account while a sign-in is pending so completion or
  // cancellation is noticed even when Chrome sends no page event.
  function watchSignIn(id) {
    if (signInWatchers.has(id)) return;
    const started = Date.now();
    const timer = setInterval(async () => {
      if (disposed || Date.now() - started > 30 * 60000) { clearInterval(timer); signInWatchers.delete(id); return; }
      const value = await account.read({ profileId: id, refresh: true }).catch(() => null);
      if (value && value.nativeFlow?.requiresUserConfirmation !== true) { clearInterval(timer); signInWatchers.delete(id); broadcast(); }
    }, 2500);
    timer.unref?.(); signInWatchers.set(id, timer);
  }
  // Returning to ChatNPD hides a Chrome account window that has no pending
  // Google confirmation (for example account settings the user left open).
  async function returnToApp() {
    if (!account || disposed) return;
    try { await account.hideIdleWindows?.(); } catch {}
  }
  async function readAccount(input) {
    return track(readAccountActual(input));
  }
  async function readAccountActual(input) {
    live();
    const id = canonical(input.profileId), entry = getGoogleEntry(id, input);
    if(input.force!==true)return entry.entryBackendKind==="official-chrome"?getOfficialChromeAccountState(id):nativeState(id);
    if(entry.entryBackendKind==="official-chrome"&&!profiles.browserEngineChoice(id))return getOfficialChromeAccountState(id);
    if (entry.entryBackendKind !== "official-chrome") return nativeHooks.readAccount(input);
    const context = input.route ? locate(input.owner, input.route, { current: true }) : null;
    if (context) ensureSelected(context, id);
    // List/menu enrichment is a pure cache lookup. It never acquires a new
    // official browser process after a user changes a future preference.
    services();
    const state = await account.read({ profileId: id, signal: input.signal, refresh: input.force === true });
    if (context) ensureSelected(locate(context.owner, context.route, { current: true }), id);
    return state;
  }
  async function navigateTab(input) {
    const context = locate(input.owner, input.route, { current: true }), id = canonical(input.profileId); ensureSelected(context, id);
    const url=browserUrl(input.url);let record=recordFor(context,id);
    if(!record) {
      if(!ordinaryChrome(id))return nativeHooks.navigateTab(input);
      if(!ordinaryNavigationURL(url)) {
        if(guestFor(context))return {handled:false,deferred:true};
        record=recordFor(context,id,{create:true});
        return {status:"deferred",handled:true,backendKind:"official-chrome",profileId:id,browserTabId:record.route.browserTabId,url,
          opened:safeOpened({profileId:id,route:record.route,backendKind:"official-chrome",status:"chrome-operation-pending",reason:"blank-page-deferred"})};
      }
      establishOrdinaryChoice(context,id,url);
      if(guestFor(context)) {
        await prepareTabProfile({owner:context.owner,route:context.route,profileId:id,forceOfficial:true,signal:input.signal});
        await completeTabProfile({owner:context.owner,route:context.route,profileId:id,committed:true,navigationURL:url,signal:input.signal});
        record=recordFor(locate(context.owner,context.route,{current:true}),id);
      } else record=recordFor(context,id,{create:true});
    }
    checkIdle(context, id, { accountFlow: true });
    if(!record.ordinaryState&&!ordinaryNavigationURL(url))return {status:"deferred",handled:true,backendKind:"official-chrome",profileId:id,browserTabId:record.route.browserTabId,url,
      opened:safeOpened({profileId:id,route:record.route,backendKind:"official-chrome",status:"chrome-operation-pending",reason:"blank-page-deferred"})};
    if(!profiles.browserEngineChoice(id))establishOrdinaryChoice(context,id,url);
    if (record.operation) throw fault("chrome_integration_route_busy", "此网页正在更新");
    return operation(record, "navigate", input.signal, async signal => {
      await leaveAccount(record, signal); const existing = record.ordinaryState && !record.ordinaryState.closed;
      await ordinaryPage(record, signal, url);
      if (existing) record.ordinaryState = safePageState(await ordinary.navigate({ route: record.route, url, signal }), "browse");
      return { status: "navigation-requested", handled: true, backendKind: "official-chrome", profileId: id, browserTabId: record.route.browserTabId, url,
        opened: safeOpened({ profileId: id, route: record.route, backendKind: "official-chrome", status: "chrome-page-ready" }) };
    });
  }
  async function navigateForRoute(input) {
    const context = locate(input.owner, input.route, { current: true }), id = canonical(input.profileId); ensureSelected(context, id);
    const record = recordFor(context, id);
    if (!record&&!ordinaryChrome(id)) return { handled: false };
    const result = await navigateTab({ ...input, owner: context.owner, route: context.route, profileId: id });
    return result.handled===true?{ handled: true, opened: result.opened }:{handled:false};
  }
  function getChromeOpenedContext(opened, requestOwner) {
    const receipt = receiptOwners.get(opened);
    if (!receipt || receipt.requestedOwner !== runtime.ownerWindow(electron, requestOwner) || !alive(receipt.owner))
      throw fault("chrome_integration_opened_owner_invalid", "账号打开回执的真实窗口归属无效");
    const context = locate(receipt.owner, receipt.route, { current: true }); ensureSelected(context, receipt.profileId);
    return { window: context.owner, route: context.route, context: profileApi.routeContexts.get(context.route && routeKey(context.route)) ?? profileApi.contexts.get(context.owner) ?? { key: "general", label: "新网页", cwd: null } };
  }
  async function open(input) {
    live(); const id = canonical(input.profileId);
    if (!input.newWindow) {
      const window = profiles.profileWindows(id).find(value => alive(value));
      const route = window && profiles.profileWindowRoute(window), record = route && records.get(routeKey(route));
      if (record && record.profileId === id) {
        if (input.url != null) await navigateTab({ owner: window, route, profileId: id, url: input.url, signal: input.signal });
        if (window.isMinimized()) window.restore(); window.show(); window.focus();
        return { status: input.url == null ? "focused" : "navigation-requested", windowId: window.id };
      }
    }
    // This is the original logical-tab producer, including its actual attach
    // completion receipt. Native backends preserve their existing path.
    return track(nativeHooks.open({ ...input, profileId: id }));
  }
  async function remove(input) {
    live(); const id = canonical(input.profileId);
    const owned = [...records.values()].filter(record => record.profileId === id);
    if (actions.has(id) || owned.some(record => record.operation || transitions.has(record.key)) ||
        [...activeDownloads.values()].some(value => value.profileId === id)) throw fault("chrome_integration_profile_busy", "此资料还有进行中的网页操作或下载");
    const state = account?.checkedSnapshot(id);
    if (pendingAuthentication(state)) throw fault("chrome_integration_account_pending", "请先完成此资料的 Google 账号确认，再删除资料");
    for (const record of owned) {
      const context = locate(record.owner, record.route);
      if (context.thread.isBrowserUseActive || context.thread.isAgentControllingBrowser || context.thread.pendingWindowTransfer ||
          context.thread.pendingTeardown || browserHostManager.downloadStore.hasActiveDownloadForRoute(record.route))
        throw fault("chrome_integration_profile_busy", "此资料还有进行中的网页操作或移交");
    }
    return track((async () => {
      for (const record of owned) {
        const closed = await closeRouteActual({ owner: record.owner, route: record.route, applicationQuit: true });
        if (closed.closed !== true) throw fault("chrome_integration_retire_pending", "此资料的旧 Chrome 网页尚未完成关闭");
      }
      if (account) {
        const released = await account.finish({ profileId: id, userAction: true, signal: input.signal });
        if (released.released !== true) throw fault("chrome_integration_account_pending", "此资料的 Google 确认或账号资源尚未释放");
      }
      return nativeHooks.remove({ ...input, profileId: id });
    })());
  }
  async function prepareTabProfile(input) {
    return track(prepareTabProfileTransaction(input));
  }
  function assertDestinationReady(id, context, input) {
    const active = actions.get(id);
    const own = input.forceOfficial === true && active?.owner === context.owner && active.route && routeKey(active.route) === routeKey(context.route);
    if (active && !own || account && account.ordinaryCreationReadiness(id)?.allowed !== true)
      throw fault("chrome_integration_destination_account_pending", "目标资料还有 Google 或系统确认，请完成后再切换；当前网页保留");
  }
  async function releaseDestinationReservation(task) {
    const reserved = task.destinationLease; if (!reserved) return;
    const released = await reserved.release();
    if (released?.released !== true) throw fault("chrome_integration_destination_release_pending", "目标资料的预留连接解除尚未确认");
    if (task.destinationLease === reserved) task.destinationLease = null;
  }
  async function rollbackTransition(task) {
    task.phase = "rolling-back";
    if(task.destinationRecord&&task.destinationRecord!==task.old&&records.get(task.destinationRecord.key)===task.destinationRecord) {
      settleDeferredMounts(task.destinationRecord,fault("chrome_integration_profile_changed","网页环境切换已恢复原资料"));
      await detachViews(task.destinationRecord,"ordinary");
      const closed=ordinary?await ordinary.close({route:task.route,reason:"profile-backend-rollback"}):{closed:true};
      if(closed.closed!==true)throw fault("chrome_integration_rollback_pending","目标网页连接解除尚未确认");
      records.delete(task.destinationRecord.key);
    }
    if(task.previousSelectionProfileId&&profiles.selectedProfileIdForTab(task.route,task.owner)!==task.previousSelectionProfileId)
      profileApi.registry.select(task.previousSelectionProfileId,profileApi.routeContexts.get(routeKey(task.route))??profileApi.contexts.get(task.owner)??{key:"general"},profileApi.registry.snapshot().revision,{route:task.route});
    profileApi.registry.restoreTabBackend(task.route, task.previousBackend);
    const current = profiles.profileIdForTab(task.route);
    if (current && current !== task.previousProfileId) profiles.unbindTab(task.route, current);
    if (task.previousProfileId) profiles.bindTab(task.route, task.previousProfileId);
    if (task.previousNativeOverride) forcedNativeRoutes.set(routeKey(task.route), task.previousNativeOverride);
    else forcedNativeRoutes.delete(routeKey(task.route));
    if (task.old) {
      if (!task.chromeRetired) { records.set(task.old.key, task.old); await releaseDestinationReservation(task); return; }
      // The user approved reopening; preserve actual backend identity and URL,
      // never restore old page/form snapshots into a different environment.
      records.set(task.old.key, { ...task.old, owner: task.owner, phase: "selected", ordinaryState: null, accountState: null,
        accountHolder: null, accountPurpose: null, accountHiddenAfterFrame: false, pendingAccount: false, presented: "ordinary", operation: null, closing: false });
    } else if (task.nativePrepared) {
      const rolledBack = await nativeHooks.completeTabProfile({ owner: task.owner, route: task.route, profileId: task.profileId, committed: false });
      if (rolledBack?.completed !== true) throw fault("chrome_integration_rollback_pending", "原网页资料恢复尚未确认");
      task.nativePrepared = false;
    }
    await releaseDestinationReservation(task);
  }
  async function prepareTabProfileTransaction(input) {
    live();
    const context = locate(input.owner, input.route, { current: true }), id = canonical(input.profileId), key = routeKey(context.route);
    const old = records.get(key);let choice = profiles.browserEngineChoice(id);const destination = input.forceOfficial===true&&(choice?.kind === "official-chrome"||intendedChrome(id)) ? "official-chrome" : "embedded";
    if (old?.closing) throw fault("chrome_integration_retire_pending", "原 Chrome 网页的关闭尚未确认，资料归属保持原值");
    if (old && old.profileId === id && old.choiceId === choice?.choiceId && old.backendKind === destination)
      return { status: "unchanged", profileId: id, url: old.ordinaryState?.url ?? "about:blank", physicalChanged: false, requiresEmbeddedRebuild: false };
    checkIdle(context, old?.profileId ?? profiles.profileIdForTab(context.route));
    if (destination === "official-chrome") assertDestinationReady(id, context, input);
    if (old?.operation) throw fault("chrome_integration_route_busy", "此标签页正在更新");
    if (transitions.has(key)) throw fault("chrome_integration_route_busy", "此标签页正在切换资料");
    const task = { owner: context.owner, route: context.route, profileId: id, old, destination, choiceId: choice?.choiceId ?? null,
      context, nativePrepared: false, token: null, chromeRetired: false, committed: false, phase: "preparing",
      destinationLease: null,
      previousProfileId: profiles.profileIdForTab(context.route), previousSelectionProfileId: profiles.selectedProfileIdForTab(context.route, context.owner),
      previousBackend: profileApi.registry.tabBackend(context.route),
      previousNativeOverride: forcedNativeRoutes.get(key) ?? null,
      url: old?.ordinaryState?.url ?? currentPageURL(context.owner, context.route) ?? "about:blank" };
    transitions.set(key, task);
    try {
      if(destination==="official-chrome"&&!choice&&ordinaryNavigationURL(task.url)) {
        choice=profiles.chooseBrowsingEngine(id,profileApi.registry.snapshot().revision,{url:task.url}).engineChoice;task.choiceId=choice.choiceId;
      }
      task.deferredDestination=destination==="official-chrome"&&!ordinaryNavigationURL(task.url)&&input.forceOfficial!==true;
      if (destination === "official-chrome"&&!task.deferredDestination) {
        services(); assertDestinationReady(id, context, input);
        task.destinationLease = await engine.acquireProfile({ profileId: id, signal: input.signal ?? lifetime.signal });
        assertDestinationReady(id, context, input); checkIdle(context, task.previousProfileId, { accountFlow: input.forceOfficial === true });
      }
      if (!old) {
        if (nativeHooks.supportsChromeBackendTransitions !== true) throw fault("chrome_integration_transition_unavailable", "原网页资料移交服务尚未连接");
        const prepared = await nativeHooks.prepareTabProfile({ ...input, profileId: id, forceBackendChange: destination === "official-chrome",
          destinationBackendKind: destination, deferPageMaterialization: destination === "official-chrome" });
        task.nativePrepared = prepared?.status === "prepared"; task.url = prepared?.url ?? task.url;
        task.nativeUnchanged = prepared?.status === "unchanged";
        if (!task.nativePrepared && prepared?.status !== "unchanged") throw fault("chrome_integration_transition_unavailable", "原生网页资料移交尚未确认");
      } else {
        const answer = task.url === "about:blank" ? { response: 1 } : await electron.dialog.showMessageBox(context.owner, { type: "question", title: "切换浏览器资料",
          message: "切换资料将重新打开当前网页", detail: "未提交的网页输入可能丢失，请先保存需要的内容。原聊天和其它标签页保留。", buttons: ["取消", "继续切换"], defaultId: 0, cancelId: 0, noLink: true });
        if (answer.response !== 1) throw fault("chrome_integration_choice_canceled", "已取消切换，当前网页和资料保持原样");
        checkIdle(context, old.profileId); task.token = runtime.beginTabTransition(context.route, id);
        await leaveAccount(old); await detachViews(old, "ordinary");
        const closed = ordinary ? await ordinary.close({ route: old.route, reason: "profile-backend-transition" }) : { closed: true, nativeClosed: true };
        if (closed.closed !== true || old.ordinaryState && closed.nativeClosed !== true) throw fault("chrome_integration_retire_pending", "原 Chrome 网页关闭尚未确认，资料选择保持原值");
        task.chromeRetired = true;settleDeferredMounts(old,fault("chrome_integration_profile_changed","空白网页已切换资料"));
        records.delete(key); browserHostManager.reset(context.state.owner, context.route.conversationId, context.route.browserTabId);
        if (task.previousProfileId) profiles.unbindTab(context.route, task.previousProfileId); profiles.bindTab(context.route, id);
      }
      task.phase = "prepared";
      return { status: task.nativeUnchanged ? "unchanged" : "prepared", profileId: id, url: task.url, physicalChanged: !task.nativeUnchanged,
        requiresEmbeddedRebuild: !task.nativeUnchanged && destination !== "official-chrome",
        requiresBrowserSurfaceRebuild: !task.nativeUnchanged, destinationBackendKind: destination };
    } catch (error) {
      try { await rollbackTransition(task); }
      catch { task.phase = "rollback-pending"; broadcast(); throw fault("chrome_integration_rollback_pending", "原网页资料恢复尚未确认，请保留此标签页后重试"); }
      transitions.delete(key); if (task.token) runtime.finishTabTransition(task.token); throw error;
    }
  }
  async function completeTabProfile(input) {
    return track(completeTabProfileTransaction(input));
  }
  async function completeTabProfileTransaction(input) {
    const route = routeValue(input.route), key = routeKey(route), task = transitions.get(key);
    if (!task) return nativeHooks.completeTabProfile(input);
    if (task.owner !== runtime.ownerWindow(electron, input.owner) || task.profileId !== canonical(input.profileId)) throw fault("chrome_integration_profile_changed", "资料移交回执归属不符");
    let completed = false;
    try {
      if (input.committed !== true) { await rollbackTransition(task); completed = true; return { completed: true, rolledBack: true }; }
      if(task.destination==="official-chrome") {
        const context=locate(task.owner,route),record=recordFor(context,task.profileId,{create:true});
        task.destinationRecord=record;task.phase="materializing";
        const requested=ordinaryNavigationURL(input.navigationURL??task.url);
        if(requested) {
          if(!profiles.browserEngineChoice(task.profileId))establishOrdinaryChoice(context,task.profileId,requested);
          try {await ordinaryPage(record,input.signal??lifetime.signal,requested);}
          catch(error) {await rollbackTransition(task);completed=true;throw error;}
        }
        task.phase="completion-pending";
      }
      if (task.nativePrepared) {
        const receipt = await nativeHooks.completeTabProfile(input);
        if (receipt?.completed !== true) throw fault("chrome_integration_transition_unavailable", "原网页资料移交尚未完成");
        task.nativePrepared = false;
      }
      if (input.committed === true) {
        if (task.destination === "official-chrome") {
          forcedNativeRoutes.delete(key);
          const record = recordFor(locate(task.owner, route), task.profileId, { create: true });
          if(record.ordinaryState&&!record.ordinaryState.closed) {
            profileApi.registry.commitTabBackend(route, { profileId: task.profileId, kind: task.destination, choiceId: record.choiceId }, { completed: true });
            record.committed = true;
          } else profileApi.registry.restoreTabBackend(route,null);
          if(!task.context.thread.page)browserHostManager.materializeThreadPageState(task.context.state,task.context.thread,
            {kind:"fresh",page:{url:record.ordinaryState?.url??"about:blank",title:record.ordinaryState?.title??"",backendKind:"official-chrome"}});
        } else {
          profileApi.registry.commitTabBackend(route, { profileId: task.profileId, kind: "embedded", choiceId: null }, { completed: true });
          if (task.old && !task.nativeUnchanged) browserHostManager.materializeThreadPageState(task.context.state, task.context.thread,
            { kind: "fresh", page: { url: task.url, title: "", backendKind: "embedded" } });
        }
      }
      const windowRoute = profiles.profileWindowRoute(task.owner);
      if (windowRoute && routeKey(windowRoute) === key) profiles.bindWindow(task.owner, task.profileId, { route });
      await releaseDestinationReservation(task);
      task.committed = true; completed = true; return { completed: true, backendKind: task.destination };
    } catch (error) { task.phase = "completion-pending"; throw error; }
    finally { if (completed) { transitions.delete(key); if (task.token) runtime.finishTabTransition(task.token); const record=records.get(key);if(record&&!record.operation&&record.ordinaryState&&!record.ordinaryState.closed)settleDeferredMounts(record); } broadcast(); }
  }
  function resolveOwner(event) {
    const contents = event?.sender, frame = event?.senderFrame;
    if (!alive(contents) || frame !== contents.mainFrame || frame?.parent != null || contents.session !== electron.session.defaultSession || electron.webContents.fromId(contents.id) !== contents)
      throw fault("chrome_integration_owner_invalid", "此页面不能操作浏览器画面");
    const url = new URL(frame.url);
    if (url.protocol !== "app:" || url.hostname !== "-" || !["/index.html", "/detached-window.html"].includes(url.pathname)) throw fault("chrome_integration_owner_invalid", "此页面不能操作浏览器画面");
    const owner = electron.BrowserWindow.fromWebContents(contents); if (!alive(owner) || owner.webContents !== contents) throw fault("chrome_integration_owner_invalid", "浏览器窗口已关闭");
    return owner;
  }
  function authorizeRoute(owner, inputRoute, id, operation) {
    try {
      live(); const context = locate(owner, inputRoute, { current: true }); ensureSelected(context, id);
      const record = recordFor(context, id), ticket = record && managementInputs.get(record.key);
      const managementObservation = ["state", "ackFrame"].includes(operation) && record?.presented === "account" &&
        ticket?.consumed === true && ticket.owner === owner && ticket.guard === record.operation &&
        record.operation?.kind === "native-management-input" && record.accountHolder?.target?.targetId === ticket.targetId &&
        record.accountHolder?.target?.targetGeneration === ticket.targetGeneration && record.profileId === ticket.profileId;
      // Observation retains the backend's current view/document/frame checks.
      // It cannot grant another input or extend the native action certificate.
      if (!record || record.operation && !managementObservation || transitions.has(record.key)) return false;
      if (!["state", "ackFrame", "mount", "resize"].includes(operation)) checkIdle(context, id, { accountFlow: true });
      return true;
    } catch { return false; }
  }
  function view(input, owner, { cleanup = false, operationName = "input" } = {}) {
    const tracked = viewOwners.get(input?.viewToken);
    if (!tracked || tracked.owner !== owner) throw fault("chrome_integration_view_changed", "网页显示不属于此窗口");
    if (!cleanup && (tracked.detaching || tracked.record.presented !== tracked.plane || !authorizeRoute(owner, tracked.binding.route, tracked.binding.profileId, operationName)))
      throw fault("chrome_integration_view_changed", "当前网页显示已变化");
    return tracked;
  }
  const facade = {
    async mount(input, owner) {
      return track(facade.mountActual(input, owner));
    },
    async mountActual(input, owner) {
      const context = locate(owner, input.route, { current: true }), id = canonical(input.profileId); ensureSelected(context, id);
      const record = recordFor(context, id); if (!record) throw fault("chrome_integration_page_not_selected", "此标签页仍使用原生浏览器");
      if (record.presented !== "account") await awaitOrdinaryMaterialization(record);
      ensureSelected(locate(owner,input.route,{current:true}),id);
      const backend = record.presented === "account" ? accountPages : ordinary;
      const binding = await backend.mount(input, owner);
      viewOwners.set(binding.viewToken, { backend, plane: record.presented, record, owner, binding });
      if (!authorizeRoute(owner, input.route, id, "mount")) { await facade.detach(binding, owner).catch(() => {}); throw fault("chrome_integration_profile_changed", "画面挂载期间资料已变化"); }
      return binding;
    },
    async resize(input, owner) { const tracked = view(input, owner, { operationName: "resize" }); const binding = await tracked.backend.resize(input, owner); tracked.binding = binding; return binding; },
    async input(input, owner) { const tracked = view(input, owner); return inputAccountManagement(input, owner, tracked); },
    async ackFrame(input, owner) {
      const tracked = view(input, owner, { operationName: "ackFrame" }), result = await tracked.backend.ackFrame(input, owner);
      // A painted webpage cannot establish that Chrome/OS confirmation UI is
      // absent or represented in the frame. Keep the actual native UI visible.
      return result;
    },
    async releaseInputForView(input, owner) { return view(input, owner, { cleanup: true }).backend.releaseInputForView(input, owner); },
    async detach(input, owner) {
      const tracked = viewOwners.get(input?.viewToken);
      if (!tracked) {
        const previous = retiredViews.get(input?.viewToken);
        if (previous?.owner === owner) return { ...previous.result, alreadyDetached: true };
        throw fault("chrome_integration_view_changed", "此网页显示解除没有已确认回执");
      }
      if (tracked.owner !== owner) throw fault("chrome_integration_view_changed", "网页显示不属于此窗口");
      if(tracked.detachPromise)return tracked.detachPromise;tracked.detaching=true;
      tracked.detachPromise=Promise.resolve().then(()=>tracked.backend.detach(input,owner)).then(result=>{
        if(result.detached===true&&result.inputReleased===true&&(tracked.plane!=="account"||result.closed===true)&&viewOwners.get(input.viewToken)===tracked){
          viewOwners.delete(input.viewToken);retiredViews.set(input.viewToken,{owner,result});
          if(retiredViews.size>2048)retiredViews.delete(retiredViews.keys().next().value);
        }
        return result;
      });const task=tracked.detachPromise;
      try{return await task;}finally{if(tracked.detachPromise===task)tracked.detachPromise=null;}
    }
  };
  bridge = factories.installChromeViewBridge({ electron, backend: facade, resolveOwner, authorizeRoute });
  function getPageForBrowserUse({ owner, route: inputRoute, routeKey: sourceRouteKey, pageKey } = {}) {
    const context = locate(owner, inputRoute), id = profiles.profileIdForTab(context.route); ensureSelected(context, id);
    const record = recordFor(context, id); if (!record || record.presented === "account" || transitions.has(record.key))
      throw fault("chrome_integration_iab_page_unavailable", "此页面不在当前 Agent 网页权限中");
    if (record.operation?.kind === "materialize") return null;
    if (record.operation) throw fault("chrome_integration_iab_page_unavailable", "当前网页正在更新");
    if (!text(sourceRouteKey, 2048) || !text(pageKey, 2048)) throw fault("chrome_integration_iab_page_unavailable", "原浏览器任务路由尚未就绪");
    if (!record.ordinaryState) return null;
    const binding = ordinary.getPhysicalCdpBinding({ route: record.route });
    if (binding.role !== "page" || binding.profileId !== id || ordinary.isNativeLive({ route: record.route, binding }) !== true)
      throw fault("chrome_integration_iab_page_unavailable", "Chrome 网页实际归属已变化");
    // Inventory retains the real physical page even when its current document
    // is denied by IAB. The original command policy refreshes the document.
    let url = "about:blank"; try { url = browserUrl(binding.committedUrl); } catch {}
    return { backendKind: "official-chrome", browserTabId: record.route.browserTabId, pageKey, routeKey: sourceRouteKey,
      url, title: record.ordinaryState.title ?? "", active: context.state.activeConversationId === context.route.conversationId && context.state.activeBrowserTabId === context.route.browserTabId, binding, backend: ordinary,
      closePage: () => closeRoute({ owner: context.owner, route: context.route, browserUse: true }) };
  }
  async function ensureBrowserUsePage({ owner, route: inputRoute, routeKey: sourceRouteKey, pageKey, url = null, signal } = {}) {
    live(); const context = locate(owner, inputRoute), id = profiles.profileIdForTab(context.route); ensureSelected(context, id);
    const record = recordFor(context, id, { create: true });
    if (record.presented === "account") throw fault("chrome_integration_iab_account_surface", "请先离开账号确认页，再让 Agent 操作普通网页");
    if (!text(sourceRouteKey, 2048) || !text(pageKey, 2048)) throw fault("chrome_integration_iab_page_unavailable", "原浏览器任务路由尚未建立");
    if (record.operation?.kind === "materialize") await record.operation.promise;
    checkIdle(context, id, { accountFlow: true, agentOperation: true });
    const explicitURL=ordinaryNavigationURL(url);
    if(!profiles.browserEngineChoice(id)&&explicitURL)establishOrdinaryChoice(context,id,explicitURL);
    await operation(record, "browser-use-open", signal, async joined => {
      const requested = url == null ? null : browserUrl(url), existing = record.ordinaryState && !record.ordinaryState.closed;
      await ordinaryPage(record, joined, requested);
      if (existing && requested) record.ordinaryState = safePageState(await ordinary.navigate({ route: record.route, url: requested, signal: joined }), "browse");
      await ordinary.readCdpBinding({ route: record.route, signal: joined });
    });
    return getPageForBrowserUse({ owner: context.owner, route: context.route, routeKey: sourceRouteKey, pageKey });
  }
  function getBrowserUseBackendKind({ owner, route } = {}) { return tabBackendKind(owner, route); }
  function configureOriginalPage({ windowState, thread, request, page } = {}) {
    if (!windowState || !thread || !page) return false;
    const route = { conversationId: thread.conversationId, browserTabId: thread.browserTabId };
    const inherited=profiles.inheritLogicalSelection(route,windowState.owner);
    if(profiles.profileIdForTab(route)==null)profiles.bindTab(route,inherited);
    const forced = request?.kind === "fresh" && request.page?.backendKind === "embedded" ? "embedded" : null;
    const target = { owner: windowState.owner, route, restore: request?.kind === "cold-restore",
      sourceContents: page.view?.webContents, ...(forced ? { forceBackendKind: forced } : {}) };
    // Only this original synchronous page factory can carry the permit. The
    // route resolver's public Session callers cannot forge it or keep it.
    if (forced) originalNativeFactories.set(target, { windowState, thread, page });
    let kind;
    try { kind = resolveBrowserBackend(electron, target); }
    finally { originalNativeFactories.delete(target); }
    if (kind === "embedded") {
      if (forced) forcedNativeRoutes.set(routeKey(route), { profileId: profiles.profileIdForTab(route) });
      return false;
    }
    if (kind !== "official-chrome") throw fault("chrome_integration_page_unavailable", "此网页的已保存浏览器环境尚未恢复");
    const context = locate(windowState.owner, route), id = profiles.profileIdForTab(route), record = recordFor(context, id);
    if (!record) throw fault("chrome_integration_page_unavailable", "Chrome 网页资料尚未绑定");
    page.backendKind = "official-chrome"; page.isColdRestore = false; page.isSuspended = false; page.serializedPageState = null;
    originalPages.set(page, record); record.originalPage = page;
    if (!record.ordinaryState && !record.operation && !transitions.has(record.key)) {
      let url = request?.kind === "fresh" ? request.page?.url : request?.snapshot?.url;
      try { url = browserUrl(url); } catch { url = "about:blank"; }
      if(!ordinaryNavigationURL(url)){record.phase="deferred";return true;}
      establishOrdinaryChoice(context,id,url);
      operation(record, "materialize", null, signal => ordinaryPage(record, signal, url)).catch(error => {
        if (records.get(record.key) !== record) return;
        record.materializeError = /^chrome_[a-z0-9_]+$/.test(error?.code ?? "") ? error.code : "chrome_integration_page_unavailable"; publishOriginalState(record);broadcast();
      });
    }
    return true;
  }
  function publishOriginalState(record) {
    const page = record.originalPage;
    if (!page || originalPages.get(page) !== record || records.get(record.key) !== record) return;
    try {
      const context = locate(record.owner, record.route); if (context.thread.page !== page) return;
      const state = record.ordinaryState;
      if(!state){page.isLoading=false;page.isMainFrameLoading=false;page.isWaitingForResponse=false;browserHostManager.syncThreadState(context.state,record.route.conversationId,context.thread);return;}
      page.url = state.url; page.pendingUrl = state.url; page.title = state.title ?? ""; page.fallbackTitle = page.title;
      page.isLoading = state.loading === true; page.isMainFrameLoading = page.isLoading; page.isWaitingForResponse = false;
      browserHostManager.syncThreadState(context.state, record.route.conversationId, context.thread);
      browserHostManager.browserUse?.resolveOpenRequests(context.state);
    } catch { /* A genuine window transfer keeps the actual Chrome target. */ }
  }
  function updateOriginalNavigation(record) {
    const state = record.ordinaryState;
    if (!ordinary || !state || state.closed || state.loading || record.closing || transitions.has(record.key)) return;
    const stamp = JSON.stringify([state.engineGeneration, state.targetGeneration, state.documentGeneration, state.url]);
    if (record.navigationStamp === stamp) return;
    record.navigationStamp = stamp; record.navigationState = null;
    track(ordinary.navigationState({ route: record.route, signal: lifetime.signal })).then(value => {
      if (records.get(record.key) !== record || record.navigationStamp !== stamp || value?.engineGeneration !== state.engineGeneration || value.targetGeneration !== state.targetGeneration) return;
      record.navigationState = { canGoBack: value.canGoBack === true, canGoForward: value.canGoForward === true };
      publishOriginalState(record);
      // Record only the ordinary target's observed committed URL. Account
      // control/GAIA targets are never written to the remembered-tab store.
      try { const actual = ordinary.getPhysicalCdpBinding({ route: record.route }); const url = browserUrl(actual.committedUrl);
        profiles.rememberTab(record.route, { url, title: record.ordinaryState.title ?? "" });
      } catch {}
    }).catch(() => {});
  }
  function originalPageKind(page) { const record = originalPages.get(page); return record && records.get(record.key) === record ? "official-chrome" : "embedded"; }
  function originalPageSnapshot({ windowState, thread, page, webTabType } = {}) {
    const record = originalPages.get(page); if (!record || records.get(record.key) !== record) return null;
    const state = record.ordinaryState;
    let committedUrl = ""; try { committedUrl = ordinary.getCdpBinding({ route: record.route }).committedUrl ?? ""; } catch {}
    return { ...thread.snapshot, tabType: webTabType, isSuspended: false, title: state?.title ?? page.title ?? "",
      url: state?.url ?? page.pendingUrl ?? "about:blank", committedUrl, backendKind: "official-chrome",
      isLoading: state?.loading === true, isWaitingForResponse: false, canGoBack: record.navigationState?.canGoBack === true,
      canGoForward: record.navigationState?.canGoForward === true, faviconUrl: null, securityState: null,
      isAudible: false, isAudioMuted: false, isCapturingUserMedia: false,
      siteToolsAvailability: { webMcp: "unavailable", annotations: "unavailable" }, webMcpToolsRevision: 0,
      ...(record.materializeError ? { loadError: { code: record.materializeError } } : {}) };
  }
  function navigateOriginalPage({ page, url, source, initiator } = {}) {
    const record = originalPages.get(page); if (!record) return false;
    const href = browserUrl(url), context = locate(record.owner, record.route); ensureSelected(context, record.profileId);
    if(!record.ordinaryState&&!ordinaryNavigationURL(href)){page.url=href;page.pendingUrl=href;return true;}
    if(!profiles.browserEngineChoice(record.profileId))establishOrdinaryChoice(context,record.profileId,href);
    checkIdle(context, record.profileId, { accountFlow: true, agentOperation: source === "browser_use" && initiator === "browser_use" });
    operation(record, "navigate", null, async signal => {
      await leaveAccount(record, signal); const exists = !!record.ordinaryState;
      await ordinaryPage(record, signal, href);
      if (exists) record.ordinaryState = safePageState(await ordinary.navigate({ route: record.route, url: href, signal }), "browse");
      publishOriginalState(record); return true;
    }).catch(error => { record.materializeError = /^chrome_[a-z0-9_]+$/.test(error?.code ?? "") ? error.code : "chrome_integration_page_unavailable"; publishOriginalState(record); });
    return true;
  }
  async function originalPageAction({ page, action, ignoreCache = false } = {}) {
    const record = originalPages.get(page); if (!record) return { handled: false };
    const context = locate(record.owner, record.route); ensureSelected(context, record.profileId); checkIdle(context, record.profileId, { accountFlow: true });
    if (!["back", "forward", "reload", "stop", "close"].includes(action)) throw fault("chrome_integration_page_action_invalid", "浏览器页面操作无效");
    if (action === "close") return closeRoute({ owner: record.owner, route: record.route });
    return operation(record, action, null, async signal => {
      if(!record.ordinaryState)return {handled:true,deferred:true};
      await leaveAccount(record, signal); await ordinaryPage(record, signal);
      const state = ["back", "forward"].includes(action) ? await ordinary.history({ route: record.route, direction: action, signal }) :
        action === "reload" ? await ordinary.reload({ route: record.route, ignoreCache, signal }) :
          await ordinary.stop({ route: record.route, signal });
      if (state?.backendKind === "official-chrome") record.ordinaryState = safePageState(state, "browse");
      publishOriginalState(record); return { handled: true };
    });
  }
  function queueOriginalPageAction(input) {
    if (originalPageKind(input?.page) !== "official-chrome") return false;
    track(originalPageAction(input)).catch(error => {
      const record = originalPages.get(input.page);
      if (record && records.get(record.key) === record) { record.materializeError = /^chrome_[a-z0-9_]+$/.test(error?.code ?? "") ? error.code : "chrome_integration_page_unavailable"; publishOriginalState(record); }
    }); return true;
  }
  async function closeOriginalWindow(windowId) {
    const owned = [...records.values()].filter(record => record.owner?.id === windowId);
    return track((async () => {
      for (const record of owned) {
        record.operation?.controller?.abort();
        if (record.operation?.promise) await record.operation.promise.catch(() => {});
        await closeRouteActual({ owner: record.owner, route: record.route, applicationQuit: true });
      }
      return { closed: owned.every(record => !records.has(record.key)) };
    })());
  }
  function pageForOriginalHost({ windowState, conversationId, browserTabId, pageKey, routeKey: sourceRouteKey } = {}) {
    const tabId = browserTabId ?? windowState?.activeBrowserTabId; if (!windowState || !tabId) return null;
    const route = { conversationId, browserTabId: tabId }, kind = tabBackendKind(windowState.owner, route);
    if (kind === "embedded") return null;
    if (kind !== "official-chrome") throw fault("chrome_integration_iab_page_unavailable", "此原浏览器任务页面的环境归属不可用");
    return getPageForBrowserUse({ owner: windowState.owner, route, pageKey, routeKey: sourceRouteKey });
  }
  function confirmNativeAttachment(contents, inputRoute) {
    const route = routeValue(inputRoute), key = routeKey(route), expected = forcedNativeRoutes.get(key);
    if (!expected) return { confirmed: false };
    if (!alive(contents) || profiles.profileIdForSession(contents.session) !== expected.profileId || profiles.profileIdForTab(route) !== expected.profileId)
      throw fault("chrome_integration_native_guest_changed", "原生网页资料恢复归属不符");
    profileApi.registry.commitTabBackend(route, { profileId: expected.profileId, kind: "embedded", choiceId: null }, { completed: true });
    forcedNativeRoutes.delete(key); return { confirmed: true };
  }
  function resolveBrowserBackend(electronValue, target) {
    try {
      if (electronValue !== electron) return "unavailable";
      if (!target?.route) return "embedded";
      const route = routeValue(target.route), owner = runtime.ownerWindow(electron, target.owner);
      if (!alive(owner) || profiles.isRetiredTab(route)) return "unavailable";
      const directExisting = target.existingContents ?? target.sourceContents;
      if (alive(directExisting)) {
        const sourceId = profiles.profileIdForSession(directExisting.session);
        if (!sourceId && directExisting.session !== electron.session.defaultSession) return "unavailable";
        if (sourceId && profiles.isBrowserSession(directExisting.session)) return "embedded";
      }
      let context;
      try { context = locate(owner, route); }
      catch {
        // The original native host may request its Session just before the
        // logical thread is registered. Only an already bound, trusted native
        // row may take that startup path; an official row remains deferred.
        const bound = profiles.profileIdForTab(route); if (!bound) return "unavailable";
        const saved = profileApi.registry.tabBackend(route), choice = profiles.browserEngineChoice(bound);
        if(target.restore===true) {
          if(!saved||saved.kind==="embedded")return "embedded";
          return "embedded";
        }
        return "embedded";
      }
      const id = profiles.profileIdForTab(context.route) ?? profiles.selectedProfileIdForTab(context.route, context.owner);
      const transition = transitions.get(routeKey(context.route));
      if (transition) {
        const factory = originalNativeFactories.get(target);
        const rollback = transition.phase === "rolling-back";
        const factoryProfileId = rollback ? transition.previousProfileId : transition.profileId;
        const factoryPhase = rollback || ["preparing", "prepared", "completion-pending"].includes(transition.phase);
        const unmountedShell = context.thread.page == null || rollback && context.thread.page?.view?.webContents == null &&
          !originalPages.has(context.thread.page);
        const selectedProfileId = profiles.selectedProfileIdForTab(context.route, context.owner);
        const selectionIntent = profileApi.selectionIntents?.get(routeKey(context.route));
        const selectionOwned = selectedProfileId === transition.profileId ||
          selectedProfileId === transition.previousSelectionProfileId && selectionIntent?.profileId === transition.profileId;
        // restoreFresh constructs the original detached page shell before the
        // source factory assigns thread.page. It does not attach a Session.
        // Admit only that exact embedded shell owned by this transaction.
        if (factory && target.forceBackendKind === "embedded" && target.restore !== true && factoryPhase &&
            (rollback || transition.destination === "embedded") && transition.owner === context.owner &&
            routeKey(transition.route) === routeKey(context.route) && factory.windowState === context.state &&
            factory.thread === context.thread && unmountedShell && factory.page?.view?.webContents == null &&
            factoryProfileId != null && profiles.profileIdForTab(context.route) === factoryProfileId &&
            selectionOwned)
          return "embedded";
        if(!rollback&&transition.destination==="official-chrome"&&transition.destinationRecord===records.get(routeKey(context.route))&&transition.profileId===id&&target.forceBackendKind==null&&selectionOwned)return "official-chrome";
        return "transition";
      }
      const existing = target.existingContents ?? target.sourceContents ?? guestFor(context);
      if (alive(existing) && profiles.isBrowserSession(existing.session)) return "embedded";
      const record = records.get(routeKey(context.route)); if (record) return record.backendKind;
      if (target.forceBackendKind === "embedded") return "embedded";
      if (target.forceBackendKind != null) return "unavailable";
      const forcedNative = forcedNativeRoutes.get(routeKey(context.route));
      if (forcedNative?.profileId === id) return "embedded";
      const saved = profileApi.registry.tabBackend(context.route), choice = profiles.browserEngineChoice(id);
      if (target.restore === true) {
        // A tab saved on the former Chrome page backend reopens in-app with
        // the same profile; its Chrome profile keeps the Google account.
        return "embedded";
      }
      if (!ordinaryChrome(id)) return "embedded";
      recordFor(context, id, { create: true }); return "official-chrome";
    } catch { return "unavailable"; }
  }
  async function closeRoute({ owner, route: inputRoute, applicationQuit = false, browserUse = false } = {}) {
    return track(closeRouteActual({ owner, route: inputRoute, applicationQuit, browserUse }));
  }
  async function closeRouteActual({ owner, route: inputRoute, applicationQuit = false, browserUse = false } = {}) {
    const route = routeValue(inputRoute), record = records.get(routeKey(route)); if (!record) return { closed: true, handled: false };
    if (!applicationQuit) { const context = locate(owner, route); ensureSelected(context, record.profileId); checkIdle(context, record.profileId, { accountFlow: true, agentOperation: browserUse === true }); }
    if (record.operation || transitions.has(record.key)) throw fault("chrome_integration_route_busy", "此网页正在更新或移交");
    await leaveAccount(record); await detachViews(record, "ordinary");
    record.closing = true;settleDeferredMounts(record,fault("chrome_integration_page_unavailable","空白网页显示已关闭"));
    const closed = ordinary ? await ordinary.close({ route, reason: "logical-tab-closed" }) : { closed: true, nativeClosed: true };
    if (closed.closed === true) records.delete(record.key); else record.phase = "retire-pending";
    broadcast(); return { ...closed, handled: true };
  }
  async function prepareWindowTransfer({ owner, route: inputRoute } = {}) {
    const context = locate(owner, inputRoute), record = records.get(routeKey(context.route)); if (!record) return { handled: false };
    ensureSelected(context, record.profileId); checkIdle(context, record.profileId, { accountFlow: true }); await leaveAccount(record); await detachViews(record, "ordinary");
    return { handled: true, profileId: record.profileId, route: record.route, backendKind: "official-chrome", ordinaryTargetPreserved: !!record.ordinaryState };
  }
  function completeWindowTransfer({ owner, route: inputRoute } = {}) {
    const context = locate(owner, inputRoute), record = records.get(routeKey(context.route)); if (!record) return { handled: false };
    ensureSelected(context, record.profileId); record.owner = context.owner; broadcast(); return { handled: true };
  }
  async function dispose({ applicationQuit = false } = {}) {
    if (disposed) return { disposed: true, retainedProcesses: 0 }; if (quitPromise) return quitPromise;
    if (!applicationQuit && account && [...records.values()].some(record => pendingAuthentication(account.checkedSnapshot(record.profileId))))
      return { disposed: false, retainedAuthentications: true };
    quitting = true; lifetime.abort(); for (const action of actions.values()) action.controller.abort();
    quitPromise = (async () => {
      // Abort and join all admitted actions, creations and route mutations
      // before disposing Account/Page/Engine. A synchronous cleanup hook is
      // never used as the completion authority for Chrome shutdown.
      while (pendingOperations.size) await Promise.allSettled([...pendingOperations]);
      const bridgeViews=await bridge.dispose();
      const accountViews = accountPages ? await accountPages.dispose() : { disposed: true };
      const ordinaryViews = ordinary ? await ordinary.dispose() : { disposed: true };
      const accounts = account ? await account.dispose({ applicationQuit }) : { disposed: true, retainedAuthentications: 0 };
      const engines = engine ? await engine.dispose() : { disposed: true, retainedProcesses: 0 };
      if (bridgeViews.disposed===true && accounts.disposed && accountViews.disposed && ordinaryViews.disposed && engines.retainedProcesses === 0) {
        await nativeHooks.dispose?.(); records.clear(); transitions.clear(); viewOwners.clear(); retiredViews.clear(); forcedNativeRoutes.clear(); activeDownloads.clear(); managementWatches.clear(); disposed = true; currentIntegration = null;
      }
      return { disposed, retainedViewBindings:bridgeViews.retainedViews??0,retainedAccountViews: accountViews.retainedPages ?? 0, retainedOrdinaryPages: ordinaryViews.retainedPages ?? 0,
        retainedAuthentications: accounts.retainedAuthentications ?? 0, retainedProcesses: engines.retainedProcesses ?? 0 };
    })(); const result = await quitPromise; if (!result.disposed) quitPromise = null; return result;
  }
  const hooks = { ...nativeHooks, readAccount, signIn, returnToApp, getOfficialChromeAccountState, getGoogleEntry, tabBackendKind, officialChromePage,
    currentPageURL, navigateTab, navigateForRoute, getChromeOpenedContext, open, remove, prepareTabProfile, completeTabProfile, dispose };
  const integration = { hooks, facade, resolveBrowserBackend, getPageForBrowserUse, getBrowserUseBackendKind, ensureBrowserUsePage,
    configureOriginalPage, originalPageKind, originalPageSnapshot, navigateOriginalPage, originalPageAction, queueOriginalPageAction, closeOriginalWindow, pageForOriginalHost, confirmNativeAttachment,
    closeRoute, prepareWindowTransfer, completeWindowTransfer, prepareApplicationQuit: () => dispose({ applicationQuit: true }), dispose,
    snapshot: () => ({ disposed, quitting, officialRoutes: records.size, pendingTransitions: transitions.size, presentations: viewOwners.size }) };
  currentIntegration = integration; return integration;
}

function resolveBrowserBackend(electron, target) { return currentIntegration?.resolveBrowserBackend(electron, target) ?? "embedded"; }
function activeIntegration() { return currentIntegration; }
module.exports = { installChromeBrowserIntegration, resolveBrowserBackend, activeIntegration, safeOpened, safePageState };
