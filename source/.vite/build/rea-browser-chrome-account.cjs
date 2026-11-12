"use strict";

// Main-process official Chrome account adapter. No launch, profile file read,
// sign-in, or credential access occurs when this module is imported.
const { randomUUID } = require("node:crypto");
const { accountObservation } = require("./rea-browser-management-completion.cjs");
const ID = /^(?:default|[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12})$/;
const HASH = /^[0-9a-f]{64}$/;
const SOURCE = "official-chrome-runtime";
const BRIDGE_SCHEMA = "ChatNPDOfficialChromeAccountBridge.v1";
const MANAGEMENT_BRIDGE_SCHEMA = "ChatNPDOfficialChromeManagementBridge.v1";
const MANAGEMENT_METHOD_ARITIES = Object.freeze({ showSyncPassphraseDialog: 0, startSyncingWithEmail: 2, startKeyRetrieval: 0, startSignIn: 1 });
// Verified official settings_shared/BUILD.gn and current people_page imports.
// Runtime exports and Browser.getVersion are checked; no Owl enum is reused.
const PROXY_PATH = "chrome://settings/settings.js";
const CR_PATH = "chrome://resources/js/cr.js";
const LOAD_TIME_DATA_PATH = "chrome://resources/js/load_time_data.js";
const NATIVE_SIGNIN_HOSTS = new Set(["chrome-signin", "signin-dice-web-intercept.top-chrome", "signin-email-confirmation", "signin-error", "history-sync-optin", "managed-user-profile-notice", "profile-picker"]);
const object = value => value != null && typeof value === "object" && !Array.isArray(value);
const own = (value, key) => Object.prototype.hasOwnProperty.call(value, key);
const boolean = value => typeof value === "boolean" ? value : null;
const text = (value, max = 128) => typeof value === "string" && value.length <= max && !/[\u0000-\u001f\u007f]/.test(value) ? value.trim() : null;
const email = value => { const result = text(value, 320); return result && /^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(result) ? result : null; };
const failure = (code, message) => Object.assign(Error(message), { code });
const ERROR_MESSAGES = Object.freeze({
  chrome_account_unavailable: "Chrome 账号状态暂时无法读取",
  chrome_account_detached: "Chrome 账号控制页连接已解除",
  chrome_account_owner_changed: "浏览器资料归属已变化，请重新打开账号入口",
  chrome_account_module_unavailable: "当前 Chrome 账号接口尚未确认",
  chrome_account_signin_disabled: "这套 Chrome 资料当前不允许登录",
  chrome_account_user_action_required: "请通过账号入口明确发起操作",
  chrome_account_busy: "这套 Chrome 账号操作正在进行",
  chrome_account_native_pending: "请在同一套 Chrome 资料的原生确认窗口继续操作",
  chrome_account_cleanup_pending: "Chrome 账号控制页关闭尚未确认",
  chrome_account_canceled: "Chrome 账号操作已取消",
  chrome_account_closed: "Chrome 账号服务已关闭",
  chrome_account_management_fence_unavailable: "账号设置已打开，原生确认动作的窗口归属接线尚未完成",
  chrome_account_management_dialog_fence_unavailable: "当前 Chrome 确认窗口的呈现接线尚未完成",
  chrome_account_management_confirmation_unavailable: "请先完成当前 Chrome 原生确认，确认结束状态尚未取得",
  chrome_account_management_action_unavailable: "这次账号操作未获确认，请查看当前页面后再继续"
});
function safeError(error) {
  let code = error?.code;
  if (code === "chrome_target_detached" || code === "chrome_target_detachedFromTarget" || code === "chrome_engine_lease_expired") code = "chrome_account_detached";
  if (code === "chrome_command_canceled" || code === "chrome_engine_canceled") code = "chrome_account_canceled";
  if (!own(ERROR_MESSAGES, code)) code = "chrome_account_unavailable";
  return { code, reason: ERROR_MESSAGES[code] };
}
function validBinding(binding) {
  return object(binding) && ID.test(binding.profileId ?? "") && HASH.test(binding.nativeProfileOwnerKey ?? "") &&
    Number.isSafeInteger(binding.engineGeneration) && binding.engineGeneration > 0 &&
    /^Chrome\/\d+(?:\.\d+){1,4}$/.test(binding.browserVersion ?? "");
}
function safePrefs(input) {
  if (!object(input)) return null;
  const result = {};
  for (const key of ["syncAllDataTypes", "customPassphraseAllowed", "encryptAllData", "localSyncEnabled", "passphraseRequired", "trustedVaultKeysRequired"])
    if (typeof input[key] === "boolean") result[key] = input[key];
  for (const type of ["apps", "autofill", "bookmarks", "cookies", "extensions", "passwords", "payments", "preferences", "productComparison", "readingList", "savedTabGroups", "tabs", "themes", "typedUrls", "wifiConfigurations"])
    for (const suffix of ["Registered", "Synced", "Managed"]) if (typeof input[type + suffix] === "boolean") result[type + suffix] = input[type + suffix];
  return result;
}
function unavailable(binding, error) {
  return { schema: "ChatNPDOfficialChromeAccountState.v1", source: SOURCE, profileId: binding?.profileId ?? null,
    engineGeneration: binding?.engineGeneration ?? null, nativeProfileOwnerKey: binding?.nativeProfileOwnerKey ?? null,
    actualBrowserVersion: binding?.browserVersion ?? null, available: false, ...safeError(error), observedAt: Date.now(),
    account: { state: "unknown", source: SOURCE }, sync: { state: "unknown", cloudDataTransferVerified: false },
    entryAction: "sign-in", nativeFlow: { phase: "unavailable", requestSent: false, requiresUserConfirmation: false } };
}

function projectNativeAccountState(payload, binding) {
  if (!validBinding(binding) || payload?.schema !== BRIDGE_SCHEMA || !object(payload.status) || !object(payload.enums?.SignedInState) || !object(payload.enums?.StatusAction))
    return unavailable(binding, failure("chrome_account_module_unavailable", ""));
  const states = payload.enums.SignedInState, actions = payload.enums.StatusAction, status = payload.status;
  const requiredStates = ["SIGNED_OUT", "SIGNED_IN", "SYNCING"];
  if (requiredStates.some(key => !Number.isInteger(states[key])) || new Set(requiredStates.map(key => states[key])).size !== requiredStates.length || typeof actions.NO_ACTION !== "string")
    return unavailable(binding, failure("chrome_account_module_unavailable", ""));
  let state = "unknown";
  if (status.signedInState === states.SIGNED_OUT) state = "signed-out";
  else if (status.signedInState === states.SIGNED_IN) state = "signed-in";
  else if (status.signedInState === states.SYNCING) state = "signed-in";
  else if (Number.isInteger(states.SIGNED_IN_PAUSED) && status.signedInState === states.SIGNED_IN_PAUSED) state = "paused";
  else if (Number.isInteger(states.WEB_ONLY_SIGNED_IN) && status.signedInState === states.WEB_ONLY_SIGNED_IN) state = "web-only";
  const stored = Array.isArray(payload.accounts) && payload.accounts.length <= 50 ? payload.accounts.filter(object) : [];
  const primaries = stored.filter(row => row.isPrimaryAccount === true && email(row.email));
  const authenticatedEmail = email(status.signedInUsername), primary = primaries.length === 1 ? primaries[0] : null;
  const coherent = primaries.length <= 1 && (!authenticatedEmail || !primary || email(primary.email) === authenticatedEmail);
  const selected = coherent ? primary ?? (authenticatedEmail ? stored.find(row => email(row.email) === authenticatedEmail) : null) : null;
  const identityEmail = coherent && ["signed-in", "paused"].includes(state) ? authenticatedEmail ?? email(selected?.email) : null;
  const account = { state, source: SOURCE, primaryIdentityCoherent: coherent,
    ...(identityEmail ? { email: identityEmail } : {}), ...(identityEmail && text(selected?.fullName ?? selected?.givenName) ? { displayName: text(selected.fullName ?? selected.givenName) } : {}) };
  let syncState = "unknown";
  if (boolean(status.firstSetupInProgress) === true) syncState = "setup-required";
  else if (boolean(status.hasError) === true) syncState = "error";
  else if (status.signedInState === states.SYNCING && status.disabled === false && status.hasError === false && status.syncSystemEnabled === true) syncState = "on";
  else if (state !== "unknown" && (status.disabled === true || status.signedInState !== states.SYNCING)) syncState = "off";
  const reasonNames = { REAUTHENTICATE: "reauthenticate", UPGRADE_CLIENT: "upgrade-client", ENTER_PASSPHRASE: "enter-passphrase",
    RETRIEVE_TRUSTED_VAULT_KEYS: "retrieve-trusted-vault-keys", CONFIRM_SYNC_SETTINGS: "confirm-sync-settings", SHOW_BOOKMARKS_LIMIT_HELP_ARTICLE: "bookmarks-limit" };
  let nativeReason = "none";
  for (const [key, reason] of Object.entries(reasonNames)) if (typeof actions[key] === "string" && status.statusAction === actions[key]) nativeReason = reason;
  if (status.statusAction != null && !Object.values(actions).includes(status.statusAction)) nativeReason = "unknown";
  const reauthenticate = state === "paused" || nativeReason === "reauthenticate" || status.hasUnrecoverableError === true;
  const flags = { signinAllowed: boolean(payload.flags?.signinAllowed), signinAllowedOnNextStartup: boolean(payload.flags?.signinAllowedOnNextStartup),
    isDasherlessProfile: boolean(payload.flags?.isDasherlessProfile), replaceSyncPromosWithSignInPromos: boolean(payload.flags?.replaceSyncPromosWithSignInPromos) };
  return { schema: "ChatNPDOfficialChromeAccountState.v1", source: SOURCE, profileId: binding.profileId,
    engineGeneration: binding.engineGeneration, nativeProfileOwnerKey: binding.nativeProfileOwnerKey, actualBrowserVersion: binding.browserVersion,
    available: true, observedAt: Date.now(), revision: Number.isSafeInteger(payload.revision) ? payload.revision : 0,
    account, sync: { state: syncState, nativeReason, disabled: boolean(status.disabled), managed: boolean(status.managed), hasError: boolean(status.hasError),
      hasPasswordsOnlyError: boolean(status.hasPasswordsOnlyError), hasUnrecoverableError: boolean(status.hasUnrecoverableError), firstSetupInProgress: boolean(status.firstSetupInProgress),
      syncSystemEnabled: boolean(status.syncSystemEnabled), preferencesObserved: payload.preferencesObserved === true,
      preferences: safePrefs(payload.preferences), cloudDataTransferVerified: false, scope: "chrome-native-full-sync-status-and-user-selection" },
    accountDataStorage: { state: "unknown", passwords: "unknown", passkeys: "unknown", cloudDataTransferVerified: false },
    flags, capabilities: { nativeProxyObserved: payload.interfaceReady === true, storedAccountsObserved: Array.isArray(payload.accounts),
      signInAccessPointObserved: Number.isInteger(payload.enums?.ChromeSigninAccessPoint?.SETTINGS), nativeConfirmationInPageFramesVerified: false },
    entryAction: reauthenticate ? "reauthenticate" : state === "signed-in" ? "manage" : "sign-in",
    nativeFlow: { phase: "idle", requestSent: false, requiresUserConfirmation: false } };
}

// This function is serialized into the dedicated official settings control page.
// It projects only requested native account/status flags and never reads secrets.
async function installBrowserBridge({ key, bindingName, schema, proxyPath, crPath, loadTimeDataPath }) {
  const nativePage = () => location.protocol === "chrome:" && location.hostname === "settings";
  const fail = code => ({ ok: false, code });
  if (!nativePage()) return fail("chrome_account_module_unavailable");
  if (globalThis[key]?.schema === schema) return { ok: true, interfaceReady: true };
  try {
    let importTimer;
    const [module, cr, data] = await Promise.race([Promise.all([import(proxyPath), import(crPath), import(loadTimeDataPath)]),
      new Promise((_resolve, reject) => { importTimer = setTimeout(() => reject(Error("module-deadline")), 4000); })]).finally(() => clearTimeout(importTimer));
    if (!nativePage() || typeof module.SyncBrowserProxyImpl?.getInstance !== "function" || typeof cr.addWebUiListener !== "function" || typeof cr.removeWebUiListener !== "function")
      return fail("chrome_account_module_unavailable");
    const proxy = module.SyncBrowserProxyImpl.getInstance();
    if (["getSyncStatus", "getStoredAccounts", "sendSyncPrefsChanged", "startSignIn"].some(name => typeof proxy[name] !== "function") ||
        !module.SignedInState || !module.StatusAction || !module.ChromeSigninAccessPoint) return fail("chrome_account_module_unavailable");
    const enumObject = (input, names) => Object.fromEntries(names.filter(name => ["number", "string"].includes(typeof input[name])).map(name => [name, input[name]]));
    const enums = { SignedInState: enumObject(module.SignedInState, ["SIGNED_OUT", "SIGNED_IN", "SYNCING", "SIGNED_IN_PAUSED", "WEB_ONLY_SIGNED_IN"]),
      StatusAction: enumObject(module.StatusAction, ["NO_ACTION", "REAUTHENTICATE", "UPGRADE_CLIENT", "ENTER_PASSPHRASE", "RETRIEVE_TRUSTED_VAULT_KEYS", "CONFIRM_SYNC_SETTINGS", "SHOW_BOOKMARKS_LIMIT_HELP_ARTICLE"]),
      ChromeSigninAccessPoint: enumObject(module.ChromeSigninAccessPoint, ["SETTINGS"]) };
    const state = { revision: 0, status: null, accounts: null, preferences: null, preferencesObserved: false, disposed: false, readPending: null, actionId: null, dispatched: false, prefWaiter: null };
    const booleanFields = ["disabled", "hasError", "hasPasswordsOnlyError", "hasUnrecoverableError", "managed", "firstSetupInProgress", "supervisedUser", "syncSystemEnabled", "syncCookiesSupported"];
    const label = (value, max = 320) => typeof value === "string" && value.length <= max && !/[\u0000-\u001f\u007f]/.test(value) ? value.trim() : null;
    const projectStatus = input => {
      if (!input || typeof input !== "object" || Array.isArray(input)) return null;
      const output = {};
      for (const name of booleanFields) if (typeof input[name] === "boolean") output[name] = input[name];
      if (Number.isInteger(input.signedInState)) output.signedInState = input.signedInState;
      if (typeof input.statusAction === "string" && Object.values(enums.StatusAction).includes(input.statusAction)) output.statusAction = input.statusAction;
      if (label(input.signedInUsername)) output.signedInUsername = label(input.signedInUsername);
      return output;
    };
    const projectAccounts = input => Array.isArray(input) && input.length <= 50 ? input.filter(value => value && typeof value === "object" && !Array.isArray(value)).map(value => ({
      email: label(value.email), ...(label(value.fullName, 128) ? { fullName: label(value.fullName, 128) } : {}), ...(label(value.givenName, 128) ? { givenName: label(value.givenName, 128) } : {}),
      ...(typeof value.isPrimaryAccount === "boolean" ? { isPrimaryAccount: value.isPrimaryAccount } : {})
    })).filter(value => value.email) : null;
    const projectPrefs = input => {
      if (!input || typeof input !== "object" || Array.isArray(input)) return null;
      const output = {}, fixed = ["syncAllDataTypes", "customPassphraseAllowed", "encryptAllData", "localSyncEnabled", "passphraseRequired", "trustedVaultKeysRequired"];
      for (const name of fixed) if (typeof input[name] === "boolean") output[name] = input[name];
      for (const type of ["apps", "autofill", "bookmarks", "cookies", "extensions", "passwords", "payments", "preferences", "productComparison", "readingList", "savedTabGroups", "tabs", "themes", "typedUrls", "wifiConfigurations"])
        for (const suffix of ["Registered", "Synced", "Managed"]) if (typeof input[type + suffix] === "boolean") output[type + suffix] = input[type + suffix];
      return output;
    };
    const notify = event => {
      if (state.disposed || !nativePage()) return;
      state.revision++;
      if (typeof globalThis[bindingName] === "function") { try { globalThis[bindingName](JSON.stringify({ revision: state.revision, event })); } catch {} }
    };
    const changed = (previous, value) => JSON.stringify(previous) !== JSON.stringify(value);
    const handles = [cr.addWebUiListener("sync-status-changed", value => { const next = projectStatus(value), different = changed(state.status, next); state.status = next; if (different) notify("sync-status-changed"); }),
      cr.addWebUiListener("stored-accounts-updated", value => { const next = projectAccounts(value), different = changed(state.accounts, next); state.accounts = next; if (different) notify("stored-accounts-updated"); }),
      cr.addWebUiListener("sync-prefs-changed", value => { const next = projectPrefs(value), different = changed(state.preferences, next); state.preferences = next; state.preferencesObserved = next !== null; state.prefWaiter?.(); if (different) notify("sync-prefs-changed"); })];
    const getFlag = name => {
      try { return data.loadTimeData.valueExists(name) && typeof data.loadTimeData.getBoolean(name) === "boolean" ? data.loadTimeData.getBoolean(name) : null; } catch { return null; }
    };
    const getNextStartupPref = () => new Promise(resolve => {
      let done = false; const finish = value => { if (done) return; done = true; clearTimeout(timer); resolve(typeof value === "boolean" ? value : null); }, timer = setTimeout(() => finish(null), 1500);
      if (typeof chrome.settingsPrivate?.getPref !== "function") return finish(null);
      try { chrome.settingsPrivate.getPref("signin.allowed_on_next_startup", value => { const failed = !!chrome.runtime?.lastError; finish(failed ? null : value?.value); }); } catch { finish(null); }
    });
    const snapshot = flags => ({ schema, revision: state.revision, interfaceReady: true, enums, flags, status: state.status, accounts: state.accounts,
      preferences: state.preferences, preferencesObserved: state.preferencesObserved });
    const flags = async () => ({ signinAllowed: getFlag("signinAllowed"), signinAllowedOnNextStartup: await getNextStartupPref(),
      isDasherlessProfile: getFlag("isDasherlessProfile"), replaceSyncPromosWithSignInPromos: getFlag("replaceSyncPromosWithSignInPromos") });
    const bounded = async task => {
      let timer;
      try { return await Promise.race([task, new Promise((_resolve, reject) => { timer = setTimeout(() => reject(Error("bounded-read")), 6000); })]); }
      finally { clearTimeout(timer); }
    };
    const read = async () => {
      if (!nativePage() || state.disposed) return fail("chrome_account_module_unavailable");
      if (state.readPending) return state.readPending;
      state.readPending = (async () => {
        try {
          const [status, accounts, nativeFlags] = await bounded(Promise.all([proxy.getSyncStatus(), proxy.getStoredAccounts(), flags()]));
          if (!nativePage() || state.disposed) return fail("chrome_account_module_unavailable");
          const nextStatus = projectStatus(status), nextAccounts = projectAccounts(accounts);
          const statusChanged = changed(state.status, nextStatus), accountsChanged = changed(state.accounts, nextAccounts);
          state.status = nextStatus; state.accounts = nextAccounts;
          if (statusChanged || accountsChanged) notify(statusChanged ? "sync-status-changed" : "stored-accounts-updated");
          // Request the real native prefs notification without navigating to
          // syncSetup or invoking didNavigateToSyncPage during a read.
          let prefsTimer;
          const prefsReady = state.preferencesObserved ? null : new Promise(resolve => { state.prefWaiter = resolve; prefsTimer = setTimeout(resolve, 800); });
          try { proxy.sendSyncPrefsChanged(); if (prefsReady) await prefsReady; }
          finally { clearTimeout(prefsTimer); state.prefWaiter = null; }
          return { ok: true, value: snapshot(nativeFlags) };
        } catch { return fail("chrome_account_unavailable"); }
      })().finally(() => { state.readPending = null; });
      return state.readPending;
    };
    globalThis[key] = Object.freeze({ schema, read,
      prepareSignIn: async () => {
        const result = await read(); if (!result.ok) return result;
        const status = result.value.status, accessPoint = enums.ChromeSigninAccessPoint.SETTINGS;
        if (!Number.isInteger(accessPoint) || result.value.flags.signinAllowed == null) return fail("chrome_account_module_unavailable");
        if (result.value.flags.signinAllowed === false || result.value.flags.signinAllowedOnNextStartup === false)
          return fail("chrome_account_signin_disabled");
        const authNeeded = status.signedInState === enums.SignedInState.SIGNED_OUT || status.signedInState === enums.SignedInState.SIGNED_IN_PAUSED ||
          status.signedInState === enums.SignedInState.WEB_ONLY_SIGNED_IN || status.statusAction === enums.StatusAction.REAUTHENTICATE || status.hasUnrecoverableError === true;
        return { ok: true, ready: authNeeded, value: result.value };
      },
      dispatchSignIn: async actionId => {
        if (!nativePage() || state.disposed || typeof actionId !== "string" || actionId.length > 128) return fail("chrome_account_module_unavailable");
        if (state.dispatched) return { ok: true, requestSent: true, repeated: true };
        const fresh = await read(); if (!fresh.ok) return fresh;
        if (fresh.value.flags.signinAllowed == null) return fail("chrome_account_module_unavailable");
        if (fresh.value.flags.signinAllowed === false || fresh.value.flags.signinAllowedOnNextStartup === false) return fail("chrome_account_signin_disabled");
        const current = fresh.value.status;
        const stillNeeded = current && (current.signedInState === enums.SignedInState.SIGNED_OUT || current.signedInState === enums.SignedInState.SIGNED_IN_PAUSED ||
          current.signedInState === enums.SignedInState.WEB_ONLY_SIGNED_IN || current.statusAction === enums.StatusAction.REAUTHENTICATE || current.hasUnrecoverableError === true);
        if (!stillNeeded) return { ok: true, requestSent: false, alreadySignedIn: true, completed: false, value: fresh.value };
        const accessPoint = enums.ChromeSigninAccessPoint.SETTINGS;
        const signinAllowed = getFlag("signinAllowed");
        if (!Number.isInteger(accessPoint) || signinAllowed == null) return fail("chrome_account_module_unavailable");
        if (signinAllowed === false) return fail("chrome_account_signin_disabled");
        state.actionId = actionId; state.dispatched = true;
        // Native handler owns Dice/BrowserCollection and the GAIA flow. Do not
        // extract, navigate, or adopt the URL/native tab into this hidden page.
        try { proxy.startSignIn(accessPoint); return { ok: true, dispatchAttempted: true, requestSent: true, completed: false, actualAccessPointValue: accessPoint, accessPointName: "SETTINGS" }; }
        catch { return { ok: false, dispatchAttempted: true, code: "chrome_account_unavailable", effectMayHaveOccurred: true }; }
      },
      resetAction: actionId => { if (!state.disposed && state.actionId === actionId) { state.dispatched = false; state.actionId = null; } return { ok: true }; },
      dispose: () => { state.disposed = true; state.prefWaiter?.(); for (const handle of handles) cr.removeWebUiListener(handle); delete globalThis[key]; return { disposed: true }; }
    });
    return { ok: true, interfaceReady: true };
  } catch { return fail("chrome_account_module_unavailable"); }
}

// Research candidate: these two management callbacks require main integration
// wiring. Native management methods remain undispatched without both callbacks.
async function installManagementBridge({ key, bindingName, schema, proxyPath, methodArities }) {
  const nativePage = () => location.protocol === "chrome:" && location.hostname === "settings";
  const fail = code => ({ ok: false, code });
  if (!nativePage()) return fail("chrome_account_module_unavailable");
  if (globalThis[key]?.schema === schema) return globalThis[key].inspection();
  let importTimer, restore;
  try {
    const module = await Promise.race([import(proxyPath), new Promise((_resolve, reject) => {
      importTimer = setTimeout(() => reject(Error("management-module-deadline")), 4000);
    })]).finally(() => clearTimeout(importTimer));
    if (!nativePage() || typeof module.SyncBrowserProxyImpl?.getInstance !== "function") return fail("chrome_account_module_unavailable");
    const proxy = module.SyncBrowserProxyImpl.getInstance(), methods = Object.keys(methodArities);
    if (methods.some(name => typeof proxy[name] !== "function" || proxy[name].length !== methodArities[name])) return fail("chrome_account_module_unavailable");
    const wrappers = new Map(), pending = new Map();
    let disposed = false, revision = 0, armedInput = null, trustedEvent = null;
    const now = () => performance.now();
    const notify = (event, value = {}) => {
      if (disposed || !nativePage() || typeof globalThis[bindingName] !== "function") return;
      try { globalThis[bindingName](JSON.stringify({ schema, event, revision: ++revision, ...value })); } catch {}
    };
    const trustedAction = event => {
      if (!armedInput || event.isTrusted !== true || navigator.userActivation?.isActive !== true) return;
      const value = { inputActionId: armedInput.inputActionId, inputKind: armedInput.inputKind, event };
      trustedEvent = value;
      // The exact trusted DOM event's synchronous dispatch stack grants the
      // method request. A timestamp/recent-click heuristic never grants it.
      queueMicrotask(() => { if (trustedEvent === value) trustedEvent = null; });
    };
    const remove = record => { clearTimeout(record.timer); if (pending.get(record.actionId) === record) pending.delete(record.actionId); };
    function request(receiver, method, args) {
      if (disposed || !nativePage() || receiver !== proxy || module.SyncBrowserProxyImpl.getInstance() !== proxy) return;
      const gesture = trustedEvent;
      // Do not create a main-side user action from a page timer or a programmatic
      // proxy call. Method arguments stay in this exact Chrome document.
      if (!gesture || gesture.event.isTrusted !== true || armedInput?.inputActionId !== gesture.inputActionId || pending.size > 0) {
        notify("management-action-blocked", { method, code: "chrome_account_management_action_unavailable" }); return;
      }
      trustedEvent = null; armedInput = null;
      const actionId = crypto.randomUUID(), record = { actionId, method, args, receiver, inputActionId: gesture.inputActionId,
        inputKind: gesture.inputKind, inputAccepted: false, deadline: now() + 12000, timer: null };
      record.timer = setTimeout(() => { if (pending.get(actionId) !== record) return; remove(record);
        notify("management-action-expired", { actionId, method, dispatchAttempted: false }); }, 12000);
      pending.set(actionId, record);
      notify("management-native-action-request", { actionId, method, argumentCount: args.length,
        inputActionId: gesture.inputActionId, inputKind: gesture.inputKind, trustedUserActionObserved: true });
    }
    if (!Object.isExtensible(proxy)) throw Error("management-proxy-not-extensible");
    const originals = methods.map(method => {
      const ownDescriptor = Object.getOwnPropertyDescriptor(proxy, method), original = proxy[method];
      if (ownDescriptor && (ownDescriptor.get || ownDescriptor.set || ownDescriptor.configurable !== true)) throw Error("management-proxy-descriptor");
      return { method, ownDescriptor, original };
    });
    restore = () => {
      for (const record of pending.values()) clearTimeout(record.timer); pending.clear(); armedInput = null; trustedEvent = null;
      document.removeEventListener("click", trustedAction, true); document.removeEventListener("keydown", trustedAction, true);
      document.removeEventListener("keyup", trustedAction, true);
      let restored = true;
      for (const [method, record] of wrappers) {
        if (proxy[method] !== record.wrapper) { restored = false; continue; }
        if (record.ownDescriptor) Object.defineProperty(proxy, method, record.ownDescriptor); else delete proxy[method];
      }
      disposed = true; return { disposed: true, originalMethodsRestored: restored };
    };
    for (const { method, ownDescriptor, original } of originals) {
      let wrapper;
      // These methods are void in the acquired Chrome 156 proxy source. Keep
      // their exact arity/return shape. Dispatch is deferred until main has
      // prepared the exact native window; the original chrome.send is untouched.
      if (method === "startSyncingWithEmail") wrapper = function(email, isDefaultPromoAccount) { request(this, method, Array.from(arguments)); };
      else if (method === "startSignIn") wrapper = function(accessPoint) { request(this, method, Array.from(arguments)); };
      else wrapper = function() { request(this, method, Array.from(arguments)); };
      Object.defineProperty(proxy, method, { value: wrapper, configurable: true, writable: true, enumerable: ownDescriptor?.enumerable ?? false });
      wrappers.set(method, { original, wrapper, ownDescriptor });
    }
    document.addEventListener("click", trustedAction, true); document.addEventListener("keydown", trustedAction, true);
    document.addEventListener("keyup", trustedAction, true);
    const bridge = Object.freeze({ schema,
      inspection: () => ({ ok: !disposed && nativePage(), interfaceReady: !disposed && nativePage(), methods,
        originalVoidSignaturesPreserved: true, nativeActionDispatchDeferred: true, authorizationResultsProjected: false }),
      armInput(inputActionId, inputKind) {
        if (disposed || !nativePage() || armedInput || pending.size || typeof inputActionId !== "string" ||
            !/^[0-9a-f-]{36}$/.test(inputActionId) || typeof inputKind !== "string") return { armed: false };
        armedInput = { inputActionId, inputKind }; return { armed: true, inputActionId };
      },
      settleInput(inputActionId, inputAccepted) {
        if (typeof inputAccepted !== "boolean") return { settled: false };
        if (armedInput?.inputActionId === inputActionId) armedInput = null;
        const record = [...pending.values()].find(value => value.inputActionId === inputActionId);
        if (record) {
          record.inputAccepted = inputAccepted;
          if (!inputAccepted) { remove(record); return { settled: true, inputAccepted: false, nativeActionRequested: false }; }
          return { settled: true, inputAccepted: true, nativeActionRequested: true, managementActionId: record.actionId,
            method: record.method, argumentCount: record.args.length, inputKind: record.inputKind };
        }
        return { settled: true, inputAccepted, nativeActionRequested: false };
      },
      dispatch(actionId) {
        const record = pending.get(actionId);
        if (!record || record.inputAccepted !== true || disposed || !nativePage() || now() > record.deadline || module.SyncBrowserProxyImpl.getInstance() !== proxy ||
            proxy[record.method] !== wrappers.get(record.method)?.wrapper) return { ok: false, dispatchAttempted: false, code: "chrome_account_management_action_unavailable" };
        remove(record);
        notify("management-native-action-dispatching", { actionId, method: record.method });
        try {
          const result = Reflect.apply(wrappers.get(record.method).original, record.receiver, record.args);
          // A void proxy receipt proves the call attempt only. It does not
          // establish Chrome/GAIA authorization, sync consent or UI completion.
          notify("management-native-action-dispatched", { actionId, method: record.method, dispatchAttempted: true });
          return { ok: result === undefined, dispatchAttempted: true, originalVoidResultObserved: result === undefined,
            effectMayHaveOccurred: true, authorizationCompleted: false };
        } catch { notify("management-native-action-dispatch-unknown", { actionId, method: record.method, dispatchAttempted: true });
          return { ok: false, dispatchAttempted: true, effectMayHaveOccurred: true, code: "chrome_account_management_action_unavailable" }; }
      },
      reject(actionId, code) {
        const record = pending.get(actionId); if (!record) return { rejected: false, dispatchAttempted: false };
        remove(record); notify("management-action-rejected", { actionId, method: record.method, dispatchAttempted: false,
          code: typeof code === "string" ? code : "chrome_account_management_action_unavailable" });
        return { rejected: true, dispatchAttempted: false };
      },
      dispose() {
        if (disposed) return { disposed: true };
        return restore();
      }
    });
    globalThis[key] = bridge; return bridge.inspection();
  } catch { try { restore?.(); } catch {} return fail("chrome_account_module_unavailable"); }
}

function createChromeAccountService({ engineService, beforeSignIn, confirmNativeFlowEnded, onNativeSignInEnded, beforeManagementAction, beforeManagementDialog, onManagementEnded,
  confirmManagementNativeFlowEnded, maxProfiles = 8, cacheMs = 2000, readIdleMs = 15000 } = {}) {
  if (!engineService || typeof engineService.acquireProfile !== "function" || typeof engineService.resolveManagedProfile !== "function" ||
      typeof beforeSignIn !== "function" || confirmNativeFlowEnded != null && typeof confirmNativeFlowEnded !== "function" ||
      onNativeSignInEnded != null && typeof onNativeSignInEnded !== "function" ||
      beforeManagementAction != null && typeof beforeManagementAction !== "function" ||
      beforeManagementDialog != null && typeof beforeManagementDialog !== "function" ||
      confirmManagementNativeFlowEnded != null && typeof confirmManagementNativeFlowEnded !== "function" ||
      !Number.isInteger(maxProfiles) || maxProfiles < 1 || maxProfiles > 50 || !Number.isInteger(cacheMs) || cacheMs < 0 || cacheMs > 5000 ||
      !Number.isInteger(readIdleMs) || readIdleMs < 1000 || readIdleMs > 60000) throw failure("chrome_account_module_unavailable", ERROR_MESSAGES.chrome_account_module_unavailable);
  const entries = new Map(), acquiring = new Map(), listeners = new Set(), lifetime = new AbortController(); let disposed = false, quitting = false;
  const pendingPhase = entry => ["dispatching", "awaiting-user", "verification-pending", "awaiting-native-confirmation"].includes(entry.phase);
  const authenticated = result => result?.available === true && result.account?.state === "signed-in" && result.account.primaryIdentityCoherent !== false && result.entryAction !== "reauthenticate";
  const sourceBinding = lease => ({ profileId: lease.profileId, engineGeneration: lease.engineGeneration, nativeProfileOwnerKey: lease.nativeProfileOwnerKey, browserVersion: lease.version?.product });
  const phaseState = entry => ({ phase: entry.phase, requestSent: entry.requestSent, requiresUserConfirmation: pendingPhase(entry)||entry.managementConfirmationPending===true, managementConfirmationPending:entry.managementConfirmationPending===true,
    authenticationCompleted: authenticated(entry.cached), syncSetupPending: entry.cached?.sync?.firstSetupInProgress === true,
    nativeTargetsObserved: entry.nativeObserved, activeNativeTargetCandidates: entry.nativeTargets.size, nativeTargetsAdopted: false,
    originalNativeWindowRequired: pendingPhase(entry) || entry.managementConfirmationPending === true,
    managementBridgeReady: entry.managementBridgeReady === true,
    managementNativeActionFenceConnected: typeof beforeManagementAction === "function",
    managementDialogFenceConnected: typeof beforeManagementDialog === "function",
    managementNativeCompletionFenceConnected: typeof confirmManagementNativeFlowEnded === "function",
    managementControlDestroyedObserved: entry.manageControl === null && entry.managementDestroyedControl?.nativeTargetDestroyed === true,
    managementAction: entry.managementAction ? { method: entry.managementAction.method, phase: entry.managementAction.phase,
      managementActionId: entry.managementAction.actionId,
      dispatchAttempted: entry.managementAction.dispatchAttempted === true, effectMayHaveOccurred: entry.managementAction.effectMayHaveOccurred === true,
      nativeDispatchPrepared: entry.managementAction.nativeDispatchPrepared === true,
      nativeDispatchReceiptRecorded: entry.managementAction.nativeDispatchReceiptRecorded === true,
      nativeWindowPresented: entry.managementAction.nativeWindowPresented === true,
      nativeWindowPresentationVerified: entry.managementAction.nativeWindowPresentationVerified === true,
      ...(entry.managementAction.error ? safeError(entry.managementAction.error) : {}) } : null,
    managementJavascriptDialogOpen: entry.managementJavascriptDialogOpen === true,
    managementDialog: entry.managementDialog ? { actionId: entry.managementDialog.actionId,
      dialogType: entry.managementDialog.dialogType, phase: entry.managementDialog.phase, open: entry.managementDialog.open === true,
      settingsDocument: entry.managementDialog.document ? { ...entry.managementDialog.document } : null,
      nativeWindowPresented: entry.managementDialog.nativeWindowPresented === true,
      nativeWindowPresentationVerified: entry.managementDialog.nativeWindowPresentationVerified === true,
      presentationAttempted: entry.managementDialog.presentationAttempted === true,
      closedBeforePresentation: entry.managementDialog.closedBeforePresentation === true,
      replayObserved: entry.managementDialog.replayObserved === true,
      ...(entry.managementDialog.error ? safeError(entry.managementDialog.error) : {}) } : null,
    ...(entry.managementLastActionError ? { managementActionError: { ...safeError(entry.managementLastActionError),
      managementActionId: entry.managementLastActionId } } : {}),
    nativeConfirmationInPageFramesVerified: false,
    controlPresentationHeld: entry.presentationHolders.size > 0, nativePresentationHeld: [...entry.nativePresentations.values()].some(value => value.holders.size > 0) });
  function live() { if (disposed || quitting) throw failure("chrome_account_closed", ERROR_MESSAGES.chrome_account_closed); }
  function emit(entry) {
    const value = snapshotEntry(entry); for (const callback of [...listeners]) { try { const result = callback(structuredClone(value)); if (result?.then) Promise.resolve(result).catch(() => {}); } catch {} }
  }
  function canonical(id) { if (typeof id !== "string" || !ID.test(id)) throw failure("chrome_account_owner_changed", ERROR_MESSAGES.chrome_account_owner_changed); return engineService.resolveManagedProfile(id).logicalProfileId; }
  function snapshotEntry(entry) {
    const value = entry.cached ? structuredClone(entry.cached) : unavailable(entry.binding, failure("chrome_account_unavailable", ""));
    value.nativeFlow = phaseState(entry); value.stale = Date.now() - (entry.cachedAt ?? 0) > cacheMs; return value;
  }
  function checkEntry(entry) {
    const state = entry.lease.snapshot();
    if (entry.retired || !validBinding(entry.binding) || state.state !== "ready" || state.engineGeneration !== entry.binding.engineGeneration ||
        state.nativeProfileOwnerKey !== entry.binding.nativeProfileOwnerKey || state.profileId !== entry.binding.profileId || state.nativeProfileOwnerObserved !== true)
      throw failure("chrome_account_owner_changed", ERROR_MESSAGES.chrome_account_owner_changed);
    if (entry.control) { const target = entry.lease.targetInfo(entry.control.targetId); if (target.sessionAttached !== true || target.role !== "account-control" || target.targetGeneration !== entry.control.targetGeneration) throw failure("chrome_account_detached", ERROR_MESSAGES.chrome_account_detached); }
    // People has its own live target fence while a newer Sync target closes.
    // Management operations use managementTarget's separate strict fence.
    // A targetInfo failure never clears either descriptor or proves closure.
  }
  async function evaluate(entry, expression, { signal, timeoutMs = 10000, userGesture = false } = {}) {
    checkEntry(entry); if (signal?.aborted || lifetime.signal.aborted) throw failure("chrome_account_canceled", ERROR_MESSAGES.chrome_account_canceled);
    const result = await entry.lease.sendCommand(entry.control.targetId, "Runtime.evaluate", { expression, returnByValue: true, awaitPromise: true, userGesture }, { signal, timeoutMs });
    checkEntry(entry);
    if (result?.exceptionDetails || !object(result?.result?.value)) throw failure("chrome_account_module_unavailable", ERROR_MESSAGES.chrome_account_module_unavailable);
    return result.result.value;
  }
  function clearIdle(entry) { if (entry.idleTimer) clearTimeout(entry.idleTimer); entry.idleTimer = null; }
  function idle(entry) {
    clearIdle(entry); if (entry.retired || pendingPhase(entry) || entry.manageControl || entry.managementConfirmationPending || entry.managementActionPromise || entry.managementDialogPromise || entry.managementBridgePromise || entry.presentationHolders.size || entry.nativePresentations.size || entry.nativePresentationPromise || entry.actionPromise || entry.readPromise) return;
    entry.idleTimer = setTimeout(() => { entry.idleTimer = null; if (!pendingPhase(entry) && !entry.manageControl && !entry.presentationHolders.size && !entry.nativePresentations.size && !entry.nativePresentationPromise && !entry.actionPromise && !entry.readPromise) releaseEntry(entry).catch(() => {}); }, readIdleMs);
    entry.idleTimer.unref?.();
  }
  function invalidate(entry, event) {
    entry.cachedAt = 0;
    if (entry.readPromise) entry.rereadRequested = true;
    if ((pendingPhase(entry) || entry.managementConfirmationPending) && !entry.notifyTimer) {
      entry.notifyTimer = setTimeout(() => { entry.notifyTimer = null; readEntry(entry).catch(() => {}); }, 100);
      entry.notifyTimer.unref?.();
    }
    if (event === "detached") entry.cached = unavailable(entry.binding, failure("chrome_account_detached", ""));
    emit(entry);
  }
  function nativeEvent(entry, event) {
    if (entry.retired || !object(event.params) || !pendingPhase(entry) && !entry.requestSent && !entry.manageControl) return;
    if (event.method === "Target.targetDestroyed") {
      if (entry.nativeTargets.delete(event.params.targetId)) { invalidate(entry, "native-target-closed"); }
      return;
    }
    const info = event.params.targetInfo;
    if (!object(info) || typeof info.targetId !== "string" || !["page", "other", "tab", "webview"].includes(info.type) || info.targetId === entry.control?.targetId || info.targetId === entry.manageControl?.targetId) return;
    try { if (entry.lease.isOwnedOrdinaryTarget?.(info.targetId) === true) return; } catch { entry.nativeCoverageLimited = true; return; }
    // Only metadata predicates are retained. A matching URL is a candidate,
    // not proof of native Dice/window ownership; the original target stays put.
    let googleCandidate = false, ordinaryNavigation = false;
    try {
      const url = new URL(info.url);
      googleCandidate = url.protocol === "https:" && url.hostname === "accounts.google.com" || url.protocol === "chrome:" &&
        (NATIVE_SIGNIN_HOSTS.has(url.hostname) || /^(?:signin|sign-in|sync-confirmation)/.test(url.hostname));
      ordinaryNavigation = ["https:", "http:", "chrome:"].includes(url.protocol) && !googleCandidate;
    } catch {}
    if (googleCandidate) {
      if (entry.nativeTargets.size >= 32 && !entry.nativeTargets.has(info.targetId)) { entry.nativeCoverageLimited = true; return; }
      entry.nativeTargets.set(info.targetId, { targetId: info.targetId, sameEngineObserved: true, nativeOwnershipConfirmed: false }); entry.nativeObserved = true;
      if (entry.phase === "completed") { entry.phase = "awaiting-native-confirmation"; clearIdle(entry); }
      invalidate(entry, "native-target-observed");
    } else if (ordinaryNavigation && entry.nativeTargets.delete(info.targetId)) {
      // Keep the original tab intact when Chrome turns it into an ordinary
      // page; it no longer blocks the authentication completion decision.
      invalidate(entry, "native-target-left-confirmation");
    }
  }
  async function getEntry(profileId, signal) {
    live(); const id = canonical(profileId), previous = entries.get(id);
    if (previous && !previous.retired) { checkEntry(previous); clearIdle(previous); return previous; }
    if (acquiring.has(id)) return acquiring.get(id);
    if (entries.size >= maxProfiles) {
      const unused = [...entries.values()].find(entry => !pendingPhase(entry) && !entry.manageControl && !entry.presentationHolders.size && !entry.nativePresentations.size && !entry.nativePresentationPromise && !entry.actionPromise && !entry.readPromise);
      if (unused) await releaseEntry(unused);
      if (entries.size >= maxProfiles) throw failure("chrome_account_busy", ERROR_MESSAGES.chrome_account_busy);
    }
    const promise = (async () => {
      const lease = await engineService.acquireProfile({ profileId: id, signal }), binding = sourceBinding(lease);
      const entry = { id, lease, binding, control: null, manageControl: null, managementDestroyedControl:null, cached: null, cachedAt: 0, phase: "idle", requestSent: false,
        bridgeKey: "__chatnpdOfficialChromeAccount_" + randomUUID().replaceAll("-", ""), bindingName: "chatnpdOfficialChromeAccount_" + randomUUID().replaceAll("-", ""),
        ready: false, retired: false, nativeTargets: new Map(), nativeObserved: false, nativeCoverageLimited: false, presentationHolders: new Set(), nativePresentations: new Map(), nativePresentationPromise: null, actionId: null, actionPromise: null, readPromise: null,
        idleTimer: null, notifyTimer: null, subscriptions: [], nativeVisibilityHolder: null, managementConfirmationPending:false,
        managementAction:null, managementActionPromise:null, managementBridgePromise:null, managementBridgeReady:false,
        managementDialog:null, managementDialogPromise:null, managementDialogOpeningEvents:new WeakSet(), managementDialogClosingEvents:new WeakSet(),
        managementDocumentEpoch:0, managementBridgeDocument:null, managementBridgeEpoch:null, managementRoute:null,
        managementJavascriptDialogOpen:false, managementJavascriptDialogClosedObserved:false,
        managementLastActionError:null, managementLastActionId:null, managementRequests:new Set(), managementRevision:0,
        managementInputs:new Map(),
        managementBridgeKey:"__chatnpdOfficialChromeManagement_"+randomUUID().replaceAll("-",""),
        managementBindingName:"chatnpdOfficialChromeManagement_"+randomUUID().replaceAll("-",""),
        documentEpoch:0, bridgeDocument:null, bridgeEpoch:null,
        signInRoute:null, signInTarget:null, signInDispatchPrepared:false, signInDispatchRecorded:false };
      try {
        live(); if (signal?.aborted) throw failure("chrome_account_canceled", ERROR_MESSAGES.chrome_account_canceled);
        if (!validBinding(binding)) throw failure("chrome_account_owner_changed", ERROR_MESSAGES.chrome_account_owner_changed);
        entry.control = await lease.createControlTarget({ purpose: "people", nativeBrowserTab: true, signal });
        checkEntry(entry);
        entry.subscriptions.push(lease.subscribeBrowser(event => nativeEvent(entry, event)));
        entry.subscriptions.push(lease.subscribeTarget(entry.control.targetId, event => {
          if (event.method === "Target.detachedFromTarget" || event.method === "Target.targetDestroyed") { entry.ready = false; invalidate(entry, "detached"); }
          if (event.method === "Runtime.executionContextsCleared" || event.method === "Page.frameNavigated" && !event.params.frame?.parentId) { entry.ready = false;entry.documentEpoch++; invalidate(entry, "native-document-changed"); }
          if (event.method === "Runtime.bindingCalled" && event.params.name === entry.bindingName && typeof event.params.payload === "string" && event.params.payload.length < 1024) {
            try { const data = JSON.parse(event.params.payload); if (Number.isSafeInteger(data.revision) && ["sync-status-changed", "stored-accounts-updated", "sync-prefs-changed"].includes(data.event)) invalidate(entry, data.event); } catch {}
          }
        }, { includeDescendants: false }));
        entries.set(id, entry); return entry;
      } catch (error) { await lease.release().catch(() => {}); throw error; }
    })(); acquiring.set(id, promise);
    try { return await promise; } finally { if (acquiring.get(id) === promise) acquiring.delete(id); }
  }
  function settingsDocument(tree) {
    const frame=tree?.frameTree?.frame;
    if(!frame||frame.parentId||!text(frame.id,512)||!text(frame.loaderId,512))return null;
    try{const url=new URL(frame.url);if(url.protocol!=="chrome:"||url.hostname!=="settings")return null;}catch{return null;}
    return {frameId:frame.id,loaderId:frame.loaderId};
  }
  const sameSettingsDocument=(left,right)=>left&&right&&left.frameId===right.frameId&&left.loaderId===right.loaderId;
  async function readSettingsDocument(entry,signal,timeoutMs=3000) {
    checkEntry(entry);
    const tree=await entry.lease.sendCommand(entry.control.targetId,"Page.getFrameTree",{},{signal,timeoutMs});checkEntry(entry);
    return settingsDocument(tree);
  }
  async function waitSettingsDocument(entry,signal,deadline) {
    while(Date.now()<deadline) {
      checkEntry(entry);if(signal?.aborted||lifetime.signal.aborted)throw failure("chrome_account_canceled",ERROR_MESSAGES.chrome_account_canceled);
      const epoch=entry.documentEpoch;
      try{
        const before=await readSettingsDocument(entry,signal,Math.max(1,Math.min(3000,deadline-Date.now())));
        if(before){
          const ready=await evaluate(entry,'(()=>({ok:location.protocol==="chrome:"&&location.hostname==="settings"&&(document.readyState==="interactive"||document.readyState==="complete")}))()',{signal,timeoutMs:Math.max(1,Math.min(3000,deadline-Date.now()))});
          const after=await readSettingsDocument(entry,signal,Math.max(1,Math.min(3000,deadline-Date.now())));
          if(ready.ok===true&&sameSettingsDocument(before,after)&&epoch===entry.documentEpoch)return after;
        }
      }catch(error){
        if(signal?.aborted||lifetime.signal.aborted||["chrome_account_owner_changed","chrome_account_detached","chrome_account_closed","chrome_account_canceled"].includes(error?.code))throw error;
      }
      await new Promise(resolve=>{const timer=setTimeout(done,Math.max(1,Math.min(75,deadline-Date.now())));function done(){clearTimeout(timer);signal?.removeEventListener("abort",done);lifetime.signal.removeEventListener("abort",done);resolve();}signal?.addEventListener("abort",done,{once:true});lifetime.signal.addEventListener("abort",done,{once:true});});
    }
    throw failure("chrome_account_module_unavailable",ERROR_MESSAGES.chrome_account_module_unavailable);
  }
  async function ensureBridge(entry, signal) {
    checkEntry(entry);const deadline=Date.now()+12000;
    for(let attempt=0;attempt<2;attempt++) {
      const document=await waitSettingsDocument(entry,signal,deadline),epoch=entry.documentEpoch;
      if(entry.ready&&sameSettingsDocument(entry.bridgeDocument,document)&&entry.bridgeEpoch===epoch)return;
      entry.ready=false;
      await entry.lease.sendCommand(entry.control.targetId,"Runtime.addBinding",{name:entry.bindingName},{signal,timeoutMs:Math.max(1,Math.min(5000,deadline-Date.now()))});
      const args={key:entry.bridgeKey,bindingName:entry.bindingName,schema:BRIDGE_SCHEMA,proxyPath:PROXY_PATH,crPath:CR_PATH,loadTimeDataPath:LOAD_TIME_DATA_PATH};
      let result;
      try{result=await evaluate(entry,"("+installBrowserBridge.toString()+")("+JSON.stringify(args)+")",{signal,timeoutMs:Math.max(1,Math.min(10000,deadline-Date.now()))});}
      catch(error){if(attempt===0&&epoch!==entry.documentEpoch)continue;throw error;}
      const committed=await readSettingsDocument(entry,signal,Math.max(1,Math.min(3000,deadline-Date.now())));
      if(!sameSettingsDocument(document,committed)||epoch!==entry.documentEpoch){if(attempt===0)continue;throw failure("chrome_account_module_unavailable",ERROR_MESSAGES.chrome_account_module_unavailable);}
      if(!result.ok||!result.interfaceReady)throw failure(result.code==="chrome_account_module_unavailable"?result.code:"chrome_account_unavailable",ERROR_MESSAGES.chrome_account_module_unavailable);
      entry.bridgeDocument=committed;entry.bridgeEpoch=epoch;entry.ready=true;return;
    }
  }
  function bridgeCall(entry, name, args = []) {
    return `(async()=>{if(location.protocol!=="chrome:"||location.hostname!=="settings")return {ok:false,code:"chrome_account_module_unavailable"};const bridge=globalThis[${JSON.stringify(entry.bridgeKey)}];if(!bridge||bridge.schema!==${JSON.stringify(BRIDGE_SCHEMA)}||typeof bridge[${JSON.stringify(name)}]!=="function")return {ok:false,code:"chrome_account_module_unavailable"};return await bridge[${JSON.stringify(name)}](...${JSON.stringify(args)});})()`;
  }
  function managementLifecycle(entry) {
    if (disposed || quitting) throw failure("chrome_account_closed", ERROR_MESSAGES.chrome_account_closed);
    checkEntry(entry);
    if (!entry.manageControl) throw failure("chrome_account_module_unavailable", ERROR_MESSAGES.chrome_account_module_unavailable);
    if (typeof entry.lease.accountLifecycleTarget !== "function") throw failure("chrome_account_module_unavailable", ERROR_MESSAGES.chrome_account_module_unavailable);
    const handle = entry.lease.accountLifecycleTarget({ targetId:entry.manageControl.targetId,
      targetGeneration:entry.manageControl.targetGeneration, engineGeneration:entry.binding.engineGeneration,
      nativeProfileOwnerKey:entry.binding.nativeProfileOwnerKey });
    if (!object(handle) || ["targetInfo", "readFrameTree", "presentNativeTarget", "presentOwnedProfileWindow"].some(name => typeof handle[name] !== "function"))
      throw failure("chrome_account_module_unavailable", ERROR_MESSAGES.chrome_account_module_unavailable);
    return handle;
  }
  function managementTarget(entry) {
    const target = managementLifecycle(entry).targetInfo();
    if (target.role !== "account-control" || target.sessionAttached !== true || target.targetGeneration !== entry.manageControl.targetGeneration ||
        target.nativeBrowserMembershipObserved !== true || target.profileId !== entry.id || target.engineGeneration !== entry.binding.engineGeneration ||
        target.nativeProfileOwnerKey !== entry.binding.nativeProfileOwnerKey) throw failure("chrome_account_owner_changed", ERROR_MESSAGES.chrome_account_owner_changed);
    return target;
  }
  function managementDestroyedTarget(entry) {
    checkEntry(entry);
    const receipt = entry.managementDestroyedControl;
    if (entry.manageControl !== null || !object(receipt) || receipt.nativeTargetDestroyed !== true ||
        receipt.source !== SOURCE || receipt.scope !== "same-profile-same-generation-managed-target-destroyed" ||
        receipt.event !== "Target.targetDestroyed" || receipt.profileId !== entry.id ||
        receipt.engineGeneration !== entry.binding.engineGeneration || receipt.nativeProfileOwnerKey !== entry.binding.nativeProfileOwnerKey ||
        !/^[A-Za-z0-9_.:-]{1,512}$/.test(receipt.targetId ?? "") || !/^[A-Za-z0-9_.:-]{1,512}$/.test(receipt.targetGeneration ?? "")) return null;
    return Object.freeze({ ...receipt, cleanupIdentityOnly:true, controlPresentationReady:false });
  }
  function managementEndTarget(entry) {
    if (entry.manageControl) return managementTarget(entry);
    const retired = managementDestroyedTarget(entry);
    if (!retired) throw failure("chrome_account_detached", ERROR_MESSAGES.chrome_account_detached);
    return retired;
  }
  function observeManagementTargetDestroyed(entry, event, observation) {
    const control = observation?.control, binding = observation?.binding;
    if (event.method !== "Target.targetDestroyed" || !control || entry.manageControl !== control || event.params?.targetId !== control.targetId ||
        control.profileId !== entry.id || control.engineGeneration !== entry.binding.engineGeneration ||
        control.nativeProfileOwnerKey !== entry.binding.nativeProfileOwnerKey || control.role !== "account-control" ||
        binding?.profileId !== entry.id || binding.engineGeneration !== entry.binding.engineGeneration || binding.nativeProfileOwnerKey !== entry.binding.nativeProfileOwnerKey) return false;
    const state = entry.lease.snapshot();
    if (state.state !== "ready" || state.profileId !== entry.id || state.engineGeneration !== binding.engineGeneration ||
        state.nativeProfileOwnerKey !== binding.nativeProfileOwnerKey || state.nativeProfileOwnerObserved !== true) return false;
    // The callback was registered for this exact target/session incarnation.
    // Do not reconstruct destruction from getTargetInfo errors or URL absence.
    entry.managementDestroyedControl = Object.freeze({ source: SOURCE, event: "Target.targetDestroyed",
      scope: "same-profile-same-generation-managed-target-destroyed", profileId: entry.id,
      engineGeneration: binding.engineGeneration, nativeProfileOwnerKey: binding.nativeProfileOwnerKey,
      targetId: control.targetId, targetGeneration: control.targetGeneration, nativeTargetDestroyed:true });
    entry.manageControl = null; entry.managementBridgeReady = false; entry.managementDocumentEpoch++; entry.managementRevision = 0;
    entry.managementDialog?.controller.abort();
    for (const input of entry.managementInputs.values()) { input.completed = true; input.accepted = false; input.settle(false); }
    entry.managementInputs.clear();
    if (entry.managementConfirmationPending && entry.managementAction) entry.managementAction.phase = "verification-pending";
    invalidate(entry, "management-target-destroyed"); return true;
  }
  function managementError(entry, error, actionId) {
    entry.managementLastActionError = error;
    entry.managementLastActionId = typeof actionId === "string" && /^[0-9a-f-]{36}$/.test(actionId) ? actionId : randomUUID();
  }
  async function managementEvaluate(entry, expression, { signal, timeoutMs = 5000, userGesture = false } = {}) {
    const before = managementTarget(entry);
    const result = await entry.lease.sendCommand(before.targetId, "Runtime.evaluate", { expression, returnByValue: true, awaitPromise: true, userGesture }, { signal, timeoutMs });
    const after = managementTarget(entry);
    if (before.targetGeneration !== after.targetGeneration || result?.exceptionDetails || !object(result?.result?.value))
      throw failure("chrome_account_module_unavailable", ERROR_MESSAGES.chrome_account_module_unavailable);
    return result.result.value;
  }
  async function managementDispatchReceipt(entry, actionId, { signal, timeoutMs = 5000 } = {}) {
    const target = managementTarget(entry);
    const result = await entry.lease.sendCommand(target.targetId, "Runtime.evaluate", {
      expression: managementCall(entry, "dispatch", [actionId]), returnByValue: true, awaitPromise: true, userGesture: true,
    }, { signal, timeoutMs });
    // The original method can navigate or destroy this settings document.
    // Preserve its actual receipt; Main validates the bound action/watch/owner.
    if (result?.exceptionDetails || !object(result?.result?.value))
      throw failure("chrome_account_module_unavailable", ERROR_MESSAGES.chrome_account_module_unavailable);
    return result.result.value;
  }
  async function managementDocument(entry, signal) {
    const target = managementTarget(entry), epoch = entry.managementDocumentEpoch;
    const handle = managementLifecycle(entry);
    const tree = await handle.readFrameTree({ signal });
    const after = managementTarget(entry);
    if (after.targetId !== target.targetId || after.targetGeneration !== target.targetGeneration)
      throw failure("chrome_account_owner_changed", ERROR_MESSAGES.chrome_account_owner_changed);
    if (epoch !== entry.managementDocumentEpoch) return null;
    return settingsDocument(tree);
  }
  function managementCall(entry, name, args = []) {
    if (!["inspection", "armInput", "settleInput", "dispatch", "reject", "dispose"].includes(name)) throw failure("chrome_account_module_unavailable", ERROR_MESSAGES.chrome_account_module_unavailable);
    return `(async()=>{if(location.protocol!=="chrome:"||location.hostname!=="settings")return {ok:false,code:"chrome_account_module_unavailable"};const bridge=globalThis[${JSON.stringify(entry.managementBridgeKey)}];if(!bridge||bridge.schema!==${JSON.stringify(MANAGEMENT_BRIDGE_SCHEMA)}||typeof bridge[${JSON.stringify(name)}]!=="function")return {ok:false,code:"chrome_account_module_unavailable"};return await bridge[${JSON.stringify(name)}](...${JSON.stringify(args)});})()`;
  }
  async function ensureManagementBridge(entry, signal) {
    if (entry.managementBridgePromise) return entry.managementBridgePromise;
    const task = (async () => {
      const deadline = Date.now() + 12000;
      while (Date.now() < deadline) {
        if (signal?.aborted || lifetime.signal.aborted) throw failure("chrome_account_canceled", ERROR_MESSAGES.chrome_account_canceled);
        const document = await managementDocument(entry, signal), epoch = entry.managementDocumentEpoch;
        if (document) {
          if (entry.managementBridgeReady && entry.managementBridgeEpoch === epoch && sameSettingsDocument(document, entry.managementBridgeDocument)) return;
          const ready = await managementEvaluate(entry, '(()=>({ok:document.readyState==="interactive"||document.readyState==="complete"}))()', { signal });
          if (ready.ok) {
            const target = managementTarget(entry);
            await entry.lease.sendCommand(target.targetId, "Runtime.addBinding", { name: entry.managementBindingName }, { signal, timeoutMs: 5000 });
            const result = await managementEvaluate(entry, "(" + installManagementBridge.toString() + ")(" + JSON.stringify({
              key: entry.managementBridgeKey, bindingName: entry.managementBindingName, schema: MANAGEMENT_BRIDGE_SCHEMA,
              proxyPath: PROXY_PATH, methodArities: MANAGEMENT_METHOD_ARITIES }) + ")", { signal, timeoutMs: 6000 });
            const committed = await managementDocument(entry, signal);
            if (epoch === entry.managementDocumentEpoch && sameSettingsDocument(document, committed)) {
              if (result.ok !== true || result.interfaceReady !== true || !Array.isArray(result.methods) ||
                  Object.keys(MANAGEMENT_METHOD_ARITIES).some(name => !result.methods.includes(name))) throw failure("chrome_account_module_unavailable", ERROR_MESSAGES.chrome_account_module_unavailable);
              entry.managementBridgeDocument = committed; entry.managementBridgeEpoch = epoch; entry.managementBridgeReady = true; return;
            }
          }
        }
        await new Promise(resolve => setTimeout(resolve, 75));
      }
      throw failure("chrome_account_module_unavailable", ERROR_MESSAGES.chrome_account_module_unavailable);
    })();
    entry.managementBridgePromise = task;
    try { return await task; } finally { if (entry.managementBridgePromise === task) entry.managementBridgePromise = null; }
  }
  function managementInputIdentity(entry, input) {
    const target = managementTarget(entry), route = nativePresentationRoute(input.route);
    const sameRoute = JSON.stringify(route) === JSON.stringify(entry.managementRoute);
    if (!sameRoute || input.targetId !== target.targetId || input.targetGeneration !== target.targetGeneration ||
        typeof input.inputActionId !== "string" || !/^[0-9a-f-]{36}$/.test(input.inputActionId) ||
        !["pointer", "keyboard"].includes(input.inputKind) ||
        ["viewToken", "mountId"].some(name => typeof input[name] !== "string" || !/^[A-Za-z0-9_.:-]{1,512}$/.test(input[name])) ||
        ["mountGeneration", "viewportGeneration", "documentGeneration", "frameSequence"].some(name => !Number.isSafeInteger(input[name]) || input[name] < 1))
      throw failure("chrome_account_owner_changed", ERROR_MESSAGES.chrome_account_owner_changed);
    return { schema: "ChatNPDChromeManagementInput.v1", profileId: entry.id, ...entry.binding, route,
      targetId: target.targetId, targetGeneration: target.targetGeneration, inputActionId: input.inputActionId, inputKind: input.inputKind,
      viewToken: input.viewToken, mountId: input.mountId, mountGeneration: input.mountGeneration,
      viewportGeneration: input.viewportGeneration, documentGeneration: input.documentGeneration, frameSequence: input.frameSequence };
  }
  async function armManagementInput(input = {}) {
    live(); const entry = entries.get(canonical(input.profileId));
    if (!entry || !entry.managementBridgeReady || entry.managementConfirmationPending || entry.managementActionPromise || pendingPhase(entry))
      throw failure("chrome_account_busy", ERROR_MESSAGES.chrome_account_busy);
    const identity = managementInputIdentity(entry, input), document = await managementDocument(entry, input.signal);
    if (!sameSettingsDocument(document, entry.managementBridgeDocument) || entry.managementBridgeEpoch !== entry.managementDocumentEpoch ||
        entry.managementInputs.has(identity.inputActionId) || entry.managementInputs.size >= 32) throw failure("chrome_account_owner_changed", ERROR_MESSAGES.chrome_account_owner_changed);
    let settle;
    const record = { identity, document, epoch: entry.managementDocumentEpoch, completed: false, accepted: false, consumed: false,
      settlement: new Promise(resolve => { settle = resolve; }), settle: value => settle(value) };
    entry.managementInputs.set(identity.inputActionId, record);
    try {
      const result = await managementEvaluate(entry, managementCall(entry, "armInput", [identity.inputActionId, identity.inputKind]), { signal: input.signal });
      if (result.armed !== true || result.inputActionId !== identity.inputActionId || record.epoch !== entry.managementDocumentEpoch)
        throw failure("chrome_account_management_action_unavailable", ERROR_MESSAGES.chrome_account_management_action_unavailable);
      return { ...identity, settingsDocument: document, armed: true };
    } catch (error) { record.completed = true; record.settle(false); entry.managementInputs.delete(identity.inputActionId); throw error; }
  }
  async function settleManagementInput(input = {}) {
    live(); const entry = entries.get(canonical(input.profileId));
    if (!entry || typeof input.inputAccepted !== "boolean") throw failure("chrome_account_owner_changed", ERROR_MESSAGES.chrome_account_owner_changed);
    const identity = managementInputIdentity(entry, input), record = entry.managementInputs.get(identity.inputActionId);
    if (!record || JSON.stringify(record.identity) !== JSON.stringify(identity) || record.completed) throw failure("chrome_account_owner_changed", ERROR_MESSAGES.chrome_account_owner_changed);
    try {
      const result = await managementEvaluate(entry, managementCall(entry, "settleInput", [identity.inputActionId, input.inputAccepted]), { signal: input.signal });
      if (result.settled !== true || result.inputAccepted !== input.inputAccepted || record.epoch !== entry.managementDocumentEpoch)
        throw failure("chrome_account_management_action_unavailable", ERROR_MESSAGES.chrome_account_management_action_unavailable);
      record.completed = true; record.accepted = input.inputAccepted; record.settle(input.inputAccepted);
      if (result.nativeActionRequested === true && input.inputAccepted) queueManagementRequest(entry, {
        actionId: result.managementActionId, method: result.method, argumentCount: result.argumentCount,
        inputActionId: identity.inputActionId, inputKind: result.inputKind, trustedUserActionObserved: true });
      else entry.managementInputs.delete(identity.inputActionId);
      return { ...identity, settingsDocument: record.document, settled: true, inputAccepted: input.inputAccepted,
        nativeActionRequested: result.nativeActionRequested === true };
    } catch (error) { record.completed = true; record.accepted = false; record.settle(false); entry.managementInputs.delete(identity.inputActionId); throw error; }
  }
  async function managementGuard(entry, record, stage) {
    if (typeof beforeManagementAction !== "function" || typeof confirmManagementNativeFlowEnded !== "function")
      throw failure("chrome_account_management_fence_unavailable", ERROR_MESSAGES.chrome_account_management_fence_unavailable);
    const target = managementTarget(entry), input = record.input;
    const result = await beforeManagementAction(entry.id, { source: SOURCE, ...entry.binding, actualBrowserVersion: entry.binding.browserVersion,
      route: entry.managementRoute, targetId: target.targetId, targetGeneration: target.targetGeneration,
      settingsDocument: record.document, inputActionId: input.identity.inputActionId, managementActionId: record.actionId,
      method: record.method, inputKind: input.identity.inputKind, viewToken: input.identity.viewToken, mountId: input.identity.mountId,
      mountGeneration: input.identity.mountGeneration, viewportGeneration: input.identity.viewportGeneration,
      documentGeneration: input.identity.documentGeneration, frameSequence: input.identity.frameSequence, stage });
    if (!object(result) || result.allowed !== true || ["release", "validateCurrent", "beforeDispatch", "recordDispatch"].some(name => typeof result[name] !== "function")) {
      if (object(result) && typeof result.release === "function") await Promise.resolve().then(() => result.release()).catch(() => {});
      throw failure("chrome_account_owner_changed", ERROR_MESSAGES.chrome_account_owner_changed);
    }
    const guard = { release: () => result.release(), validateCurrent: () => result.validateCurrent(),
      beforeDispatch: () => result.beforeDispatch(), recordDispatch: receipt => result.recordDispatch(receipt) };
    try { managementTarget(entry); if (guard.validateCurrent() !== true) throw failure("chrome_account_owner_changed", ERROR_MESSAGES.chrome_account_owner_changed);
      return guard; } catch (error) { await Promise.resolve().then(guard.release).catch(() => {}); throw error; }
  }
  function queueManagementRequest(entry, data) {
    const input = entry.managementInputs.get(data.inputActionId);
    if (!entry.managementBridgeReady || !input || entry.managementRequests.has(data.actionId) ||
        typeof data.actionId !== "string" || !/^[0-9a-f-]{36}$/.test(data.actionId) || !own(MANAGEMENT_METHOD_ARITIES, data.method) ||
        data.argumentCount !== MANAGEMENT_METHOD_ARITIES[data.method] || data.inputKind !== input.identity.inputKind ||
        data.trustedUserActionObserved !== true || input.epoch !== entry.managementDocumentEpoch) return;
    entry.managementRequests.add(data.actionId);
    while (entry.managementRequests.size > 128) entry.managementRequests.delete(entry.managementRequests.values().next().value);
    if (entry.managementActionPromise || entry.managementConfirmationPending || pendingPhase(entry)) {
      managementError(entry, failure("chrome_account_busy", ERROR_MESSAGES.chrome_account_busy), data.actionId);
      void managementEvaluate(entry, managementCall(entry, "reject", [data.actionId, "chrome_account_busy"])).catch(() => {}); emit(entry); return;
    }
    const record = { actionId: data.actionId, method: data.method, input, document: input.document, epoch: input.epoch,
      phase: "waiting-for-input-receipt", dispatchAttempted: false, effectMayHaveOccurred: false,
      nativeDispatchPrepared: false, nativeDispatchReceiptRecorded: false,
      nativeWindowPresented: false, nativeWindowPresentationVerified: false, presentationAttempted: false, ownsVisibilityHold: false, error: null };
    entry.managementAction = record; entry.managementLastActionError = null; entry.managementLastActionId = null; clearIdle(entry);
    const task = (async () => {
      let guard, inputTimer;
      try {
        const accepted = await Promise.race([input.settlement, new Promise(resolve => { inputTimer = setTimeout(() => resolve(false), 12000); })]);
        if (accepted !== true || input.accepted !== true || input.consumed || record.epoch !== entry.managementDocumentEpoch)
          throw failure("chrome_account_management_action_unavailable", ERROR_MESSAGES.chrome_account_management_action_unavailable);
        guard = await managementGuard(entry, record, "before-native-management-window");
        if (record.epoch !== entry.managementDocumentEpoch || !sameSettingsDocument(record.document, await managementDocument(entry)))
          throw failure("chrome_account_owner_changed", ERROR_MESSAGES.chrome_account_owner_changed);
        input.consumed = true; record.phase = "preparing-native-window"; entry.managementConfirmationPending = true;
        record.ownsVisibilityHold = !entry.nativeVisibilityHolder; holdNativeVisibility(entry); emit(entry);
        record.presentationAttempted = true;
        await entry.lease.presentNativeTarget({ targetId: entry.manageControl.targetId, userAction: true });
        const presented = await entry.lease.presentOwnedProfileWindow({ targetId: entry.manageControl.targetId, userAction: true });
        managementTarget(entry);
        if (presented.windowPresented !== true || presented.presentationVerified !== true || presented.profileId !== entry.id ||
            presented.engineGeneration !== entry.binding.engineGeneration || presented.nativeProfileOwnerKey !== entry.binding.nativeProfileOwnerKey)
          throw failure("chrome_account_owner_changed", ERROR_MESSAGES.chrome_account_owner_changed);
        record.nativeWindowPresented = true; record.nativeWindowPresentationVerified = true;
        if (record.epoch !== entry.managementDocumentEpoch || !sameSettingsDocument(record.document, await managementDocument(entry)))
          throw failure("chrome_account_owner_changed", ERROR_MESSAGES.chrome_account_owner_changed);
        const prepared = await guard.beforeDispatch();
        if (!object(prepared) || prepared.dispatchPrepared !== true || prepared.actionId !== record.actionId)
          throw failure("chrome_account_management_action_unavailable", ERROR_MESSAGES.chrome_account_management_action_unavailable);
        record.nativeDispatchPrepared = true;
        if (record.epoch !== entry.managementDocumentEpoch || !sameSettingsDocument(record.document, await managementDocument(entry)))
          throw failure("chrome_account_owner_changed", ERROR_MESSAGES.chrome_account_owner_changed);
        if (guard.validateCurrent() !== true) throw failure("chrome_account_owner_changed", ERROR_MESSAGES.chrome_account_owner_changed);
        record.phase = "dispatching"; record.dispatchAttempted = true;
        const result = await managementDispatchReceipt(entry, record.actionId);
        record.dispatchAttempted = result.dispatchAttempted === true; record.effectMayHaveOccurred = result.effectMayHaveOccurred === true;
        if (result.dispatchAttempted === true) {
          // Record this actual proxy receipt before examining ok. A failed or
          // effect-unknown call is still a call attempt, never authorization.
          const recorded = await guard.recordDispatch(Object.freeze({ ok: result.ok === true, dispatchAttempted: true,
            effectMayHaveOccurred: result.effectMayHaveOccurred === true, originalVoidResultObserved: result.originalVoidResultObserved === true,
            authorizationCompleted: false }));
          if (!object(recorded) || recorded.recorded !== true || recorded.actionId !== record.actionId)
            throw failure("chrome_account_management_action_unavailable", ERROR_MESSAGES.chrome_account_management_action_unavailable);
          record.nativeDispatchReceiptRecorded = true;
        }
        if (result.dispatchAttempted !== true || result.ok !== true) throw failure("chrome_account_management_action_unavailable", ERROR_MESSAGES.chrome_account_management_action_unavailable);
        record.phase = record.epoch === entry.managementDocumentEpoch && entry.manageControl ? "awaiting-native-confirmation" : "verification-pending";
        invalidate(entry, "management-native-dispatched");
      } catch (error) {
        record.error = error; managementError(entry, error, record.actionId);
        await managementEvaluate(entry, managementCall(entry, "reject", [record.actionId, safeError(error).code])).catch(() => {});
        // Only the definitely undispatched, never-presented preparation can
        // unwind automatically. A shown/unknown native window needs real UI
        // closure evidence even when no account/status change was observed.
        if (!record.dispatchAttempted && !record.presentationAttempted) {
          if (record.ownsVisibilityHold) await releaseNativeVisibility(entry).catch(() => {});
          entry.managementConfirmationPending = false; record.phase = "not-dispatched";
        } else { entry.managementConfirmationPending = true; record.phase = "verification-pending"; }
        emit(entry);
      } finally {
        clearTimeout(inputTimer); if (guard) await Promise.resolve().then(guard.release).catch(() => {});
        entry.managementInputs.delete(input.identity.inputActionId);
      }
    })();
    entry.managementActionPromise = task;
    void task.finally(() => { if (entry.managementActionPromise === task) entry.managementActionPromise = null; idle(entry); }).catch(() => {});
  }
  function assertManagementDialog(entry, record) {
    const target = managementTarget(entry);
    if (entry.managementDialog !== record || record.open !== true || entry.managementJavascriptDialogOpen !== true ||
        record.controller.signal.aborted || record.epoch !== entry.managementDocumentEpoch ||
        target.targetId !== record.targetId || target.targetGeneration !== record.targetGeneration)
      throw failure("chrome_account_canceled", ERROR_MESSAGES.chrome_account_canceled);
    return target;
  }
  async function checkManagementDialog(entry, record, guard) {
    assertManagementDialog(entry, record);
    const document = await managementDocument(entry, record.controller.signal);
    assertManagementDialog(entry, record);
    if (!sameSettingsDocument(document, record.document)) throw failure("chrome_account_owner_changed", ERROR_MESSAGES.chrome_account_owner_changed);
    if (guard && guard.validateCurrent() !== true) throw failure("chrome_account_owner_changed", ERROR_MESSAGES.chrome_account_owner_changed);
  }
  async function managementDialogGuard(entry, record) {
    if (typeof beforeManagementDialog !== "function") throw failure("chrome_account_management_dialog_fence_unavailable", ERROR_MESSAGES.chrome_account_management_dialog_fence_unavailable);
    assertManagementDialog(entry, record);
    let onAbort, received = null, claimed = false, discarded = false;
    const discard = value => {
      if (claimed || discarded || !object(value) || typeof value.release !== "function") return;
      discarded = true; void Promise.resolve().then(() => value.release()).catch(() => {});
    };
    const signal = record.controller.signal;
    const admission = Promise.resolve().then(() => {
      assertManagementDialog(entry, record);
      return beforeManagementDialog(entry.id, { source: SOURCE, ...entry.binding, actualBrowserVersion: entry.binding.browserVersion,
        route: entry.managementRoute, targetId: record.targetId, targetGeneration: record.targetGeneration,
        settingsDocument: { ...record.document }, actionId: record.actionId, dialogType: record.dialogType,
        stage: "before-native-management-dialog-window" });
    }).then(value => { received = value; if (signal.aborted || !record.open) discard(value); return value; });
    const aborted = new Promise((_resolve, reject) => {
      onAbort = () => reject(failure("chrome_account_canceled", ERROR_MESSAGES.chrome_account_canceled));
      if (signal.aborted) onAbort(); else signal.addEventListener("abort", onAbort, { once: true });
    });
    try {
      const value = await Promise.race([admission, aborted]);
      if (!object(value) || value.allowed !== true || typeof value.validateCurrent !== "function" || typeof value.release !== "function")
        throw failure("chrome_account_management_dialog_fence_unavailable", ERROR_MESSAGES.chrome_account_management_dialog_fence_unavailable);
      assertManagementDialog(entry, record);
      if (value.validateCurrent() !== true) throw failure("chrome_account_owner_changed", ERROR_MESSAGES.chrome_account_owner_changed);
      claimed = true; return { validateCurrent: () => value.validateCurrent(), release: () => value.release() };
    } finally { signal.removeEventListener("abort", onAbort); if (!claimed) discard(received); }
  }
  function beginManagementDialog(entry, event) {
    if (!object(event) || entry.managementDialogOpeningEvents.has(event)) return;
    entry.managementDialogOpeningEvents.add(event);
    const dialogType = ["beforeunload", "alert", "confirm", "prompt"].includes(event.params?.type) ? event.params.type : "unknown";
    const previous = entry.managementDialog;
    if (previous?.open) {
      if (previous.epoch === entry.managementDocumentEpoch && previous.dialogType === dialogType) previous.replayObserved = true;
      else { previous.phase = "verification-pending"; previous.error = failure("chrome_account_owner_changed", ERROR_MESSAGES.chrome_account_owner_changed);
        managementError(entry, previous.error, previous.actionId); }
      emit(entry); return;
    }
    let target;
    try { target = managementTarget(entry); }
    catch (error) { entry.managementConfirmationPending = true; managementError(entry, error); emit(entry); return; }
    const ownsVisibilityHold = !entry.nativeVisibilityHolder;
    const record = { actionId: randomUUID(), dialogType, targetId: target.targetId, targetGeneration: target.targetGeneration,
      epoch: entry.managementDocumentEpoch, document: null, open: true, phase: "waiting-for-native-dialog-window",
      controller: new AbortController(), promise: null, timeout: null, replayObserved: false, presentationAttempted: false,
      nativeWindowPresented: false, nativeWindowPresentationVerified: false, closedBeforePresentation: false,
      ownsVisibilityHold, error: null };
    entry.managementDialog = record; entry.managementJavascriptDialogOpen = true; entry.managementJavascriptDialogClosedObserved = false;
    entry.managementConfirmationPending = true; clearIdle(entry);
    try { holdNativeVisibility(entry); }
    catch (error) { record.error = error; record.phase = "verification-pending"; managementError(entry, error, record.actionId); emit(entry); return; }
    if (!entry.managementAction || ["not-dispatched", "ended"].includes(entry.managementAction.phase)) entry.managementAction = {
      actionId: record.actionId, method: "javascript-dialog", phase: "native-dialog-open", dispatchAttempted: false,
      effectMayHaveOccurred: false, ownsVisibilityHold, nativeWindowPresented: false, nativeWindowPresentationVerified: false };
    record.timeout = setTimeout(() => record.controller.abort(), 12000); record.timeout.unref?.(); emit(entry);
    const task = (async () => {
      let guard;
      try {
        assertManagementDialog(entry, record);
        record.document = await managementDocument(entry, record.controller.signal);
        assertManagementDialog(entry, record);
        if (!record.document || dialogType === "unknown") throw failure("chrome_account_module_unavailable", ERROR_MESSAGES.chrome_account_module_unavailable);
        emit(entry);
        guard = await managementDialogGuard(entry, record);
        await checkManagementDialog(entry, record, guard);
        const lifecycle = managementLifecycle(entry);
        record.phase = "preparing-native-dialog-window"; emit(entry);
        // Only this actual Opening event can reach these calls. No frame,
        // state read, URL predicate or replay re-presents the native window.
        record.presentationAttempted = true;
        await lifecycle.presentNativeTarget({ userAction: true, signal: record.controller.signal });
        await checkManagementDialog(entry, record, guard);
        const presented = await lifecycle.presentOwnedProfileWindow({ userAction: true, signal: record.controller.signal });
        await checkManagementDialog(entry, record, guard);
        if (presented?.windowPresented !== true || presented.presentationVerified !== true || presented.profileId !== entry.id ||
            presented.engineGeneration !== entry.binding.engineGeneration || presented.nativeProfileOwnerKey !== entry.binding.nativeProfileOwnerKey)
          throw failure("chrome_account_owner_changed", ERROR_MESSAGES.chrome_account_owner_changed);
        record.nativeWindowPresented = true; record.nativeWindowPresentationVerified = true; record.phase = "native-dialog-window-presented";
        if (entry.managementAction?.actionId === record.actionId) {
          entry.managementAction.nativeWindowPresented = true; entry.managementAction.nativeWindowPresentationVerified = true;
          entry.managementAction.phase = "awaiting-native-confirmation";
        }
        if (entry.managementLastActionId === record.actionId) { entry.managementLastActionError = null; entry.managementLastActionId = null; }
        emit(entry);
      } catch (error) {
        if (!record.open) {
          record.closedBeforePresentation = !record.presentationAttempted;
          record.phase = record.presentationAttempted ? "closed-during-presentation" : "closed-before-presentation";
          // The real Closed event cancels late presentation. It is still not
          // a complete observation of every Chrome/OS confirmation surface.
        } else {
          record.error = error; record.phase = record.presentationAttempted ? "verification-pending" : "presentation-blocked";
          managementError(entry, error, record.actionId);
        }
        entry.managementConfirmationPending = true; emit(entry);
      } finally {
        clearTimeout(record.timeout); record.timeout = null;
        if (guard) await Promise.resolve().then(guard.release).catch(() => {});
      }
    })();
    record.promise = task; entry.managementDialogPromise = task;
    void task.finally(() => { if (entry.managementDialogPromise === task) entry.managementDialogPromise = null; idle(entry); }).catch(() => {});
  }
  function closeManagementDialog(entry, event) {
    if (!object(event) || entry.managementDialogClosingEvents.has(event)) return;
    entry.managementDialogClosingEvents.add(event);
    const record = entry.managementDialog;
    if (!record?.open) return;
    record.open = false; record.closedBeforePresentation = !record.presentationAttempted; record.controller.abort();
    record.phase = record.nativeWindowPresentationVerified ? "closed-awaiting-native-end" :
      record.presentationAttempted ? "closed-during-presentation" : "closed-before-presentation";
    entry.managementJavascriptDialogOpen = false; entry.managementJavascriptDialogClosedObserved = true;
    entry.managementConfirmationPending = true; emit(entry);
  }
  function managementTargetEvent(entry, event, observation) {
    if (entry.retired) return;
    if (event.method === "Target.targetDestroyed") { observeManagementTargetDestroyed(entry, event, observation); return; }
    if (!observation || entry.manageControl !== observation.control || observation.binding.engineGeneration !== entry.binding.engineGeneration ||
        observation.binding.nativeProfileOwnerKey !== entry.binding.nativeProfileOwnerKey) return;
    if (event.method === "Runtime.executionContextsCleared" || event.method === "Page.frameNavigated" && !event.params?.frame?.parentId) {
      entry.managementDocumentEpoch++; entry.managementBridgeReady = false; entry.managementRevision = 0;
      if (entry.managementDialog) entry.managementDialog.controller.abort();
      for (const input of entry.managementInputs.values()) { input.completed = true; input.accepted = false; input.settle(false); }
      entry.managementInputs.clear();
      if (entry.managementConfirmationPending && entry.managementAction) entry.managementAction.phase = "verification-pending";
      emit(entry);
    } else if (["Target.detachedFromTarget", "Target.targetDestroyed"].includes(event.method)) {
      if (entry.managementDialog) entry.managementDialog.controller.abort();
      entry.managementBridgeReady = false; invalidate(entry, "management-target-detached");
    } else if (event.method === "Runtime.bindingCalled" && event.params?.name === entry.managementBindingName &&
               typeof event.params.payload === "string" && event.params.payload.length < 1024) {
      try {
        const data = JSON.parse(event.params.payload);
        if (data.schema !== MANAGEMENT_BRIDGE_SCHEMA || !Number.isSafeInteger(data.revision) || data.revision <= entry.managementRevision) return;
        entry.managementRevision = data.revision;
        if (data.event === "management-native-action-request") queueManagementRequest(entry, data);
        else if (["management-action-blocked", "management-action-expired", "management-action-rejected"].includes(data.event)) {
          managementError(entry, failure(own(ERROR_MESSAGES, data.code) ? data.code : "chrome_account_management_action_unavailable", ""), data.actionId); emit(entry);
        }
      } catch {}
    } else if (event.method === "Page.javascriptDialogOpening") {
      beginManagementDialog(entry, event);
    } else if (event.method === "Page.javascriptDialogClosed") {
      closeManagementDialog(entry, event);
    }
  }
  async function confirmManagementEnd(entry, result, reason) {
    if (!entry.managementConfirmationPending) return true;
    const destroyed = managementDestroyedTarget(entry);
    if (entry.managementActionPromise || entry.managementDialogPromise || entry.managementJavascriptDialogOpen && !destroyed || !result.available || result.sync.firstSetupInProgress !== false ||
        typeof confirmManagementNativeFlowEnded !== "function" || !entry.managementAction) return false;
    const record = entry.managementAction, target = managementEndTarget(entry);
    if (record.method === "javascript-dialog") {
      const dialog = entry.managementDialog;
      if (!dialog || dialog.actionId !== record.actionId || dialog.open || entry.managementJavascriptDialogClosedObserved !== true ||
          typeof onManagementEnded !== "function") return false;
      const confirmed = Object.freeze({ schema: "ChatNPDChromeJavaScriptDialogCompletion.v1", source: SOURCE,
        ...entry.binding, actionId: record.actionId, method: "javascript-dialog", ended: true,
        targetId: target.targetId, targetGeneration: target.targetGeneration, route: entry.managementRoute,
        scope: "same-profile-chrome-javascript-dialog", nativeJavascriptDialogClosedObserved: true,
        noNativeConfirmationUI: null, cloudDataTransferVerified: false });
      if (record.ownsVisibilityHold) await releaseNativeVisibility(entry);
      const returned = await onManagementEnded(entry.id, confirmed);
      if (returned?.returnedToApp !== true) return false;
      entry.managementConfirmationPending = false; record.phase = "ended";
      entry.managementLastActionError = null; entry.managementLastActionId = null; emit(entry); return true;
    }
    const confirmed = await confirmManagementNativeFlowEnded(entry.id, { source: SOURCE, ...entry.binding, route: entry.managementRoute,
      actionId: record.actionId, method: record.method, targetId: target.targetId, targetGeneration: target.targetGeneration, reason,
      dialogActionId: entry.managementDialog?.actionId ?? null,
      managedTargetDestroyedObserved: target.nativeTargetDestroyed === true,
      managedTargetDestructionScope: target.nativeTargetDestroyed === true ? target.scope : null,
      nativeJavascriptDialogClosedObserved: entry.managementJavascriptDialogClosedObserved === true,
      accountObservation: accountObservation(result) });
    const after = managementEndTarget(entry);
    if (after.targetId !== target.targetId || after.targetGeneration !== target.targetGeneration) return false;
    if (!object(confirmed) || confirmed.schema !== "ChatNPDChromeManagementCompletion.v1" || confirmed.source !== SOURCE ||
        confirmed.ended !== true || confirmed.noNativeConfirmationUI !== null || confirmed.method !== record.method ||
        confirmed.scope !== "same-profile-management-action" || confirmed.actionId !== record.actionId ||
        confirmed.engineGeneration !== entry.binding.engineGeneration || confirmed.nativeProfileOwnerKey !== entry.binding.nativeProfileOwnerKey ||
        confirmed.observation?.kind !== "exact-chrome-management-action-lifecycle" || confirmed.observation.terminalObserved !== true ||
        confirmed.observation.originalDispatchObserved !== true || confirmed.observation.candidateSetSettled !== true ||
        confirmed.observation.candidateInventoryComplete !== true || confirmed.observation.candidateLifecycleCovered !== true ||
        confirmed.observation.accountRevision !== result.revision || confirmed.observation.globalUIAbsenceClaimed !== false ||
        !["native-widget-destroyed", "native-target-lifecycle", "native-account-state-transition", "user-finish-request"].includes(confirmed.observation.terminalSource) ||
        confirmed.observation.terminalSource === "user-finish-request" && reason !== "user-finish-request" ||
        !(confirmed.observation.nativeWidgetCoverageComplete === true && confirmed.observation.nativeWidgetScopeClear === true ||
          confirmed.observation.accessibilityPermissionUnavailable === true && (confirmed.observation.nativeServiceTerminalObserved === true ||
            ["native-target-lifecycle", "user-finish-request"].includes(confirmed.observation.terminalSource)))) return false;
    if (record.ownsVisibilityHold) await releaseNativeVisibility(entry);
    if (typeof onManagementEnded !== "function") return false;
    const returned = await onManagementEnded(entry.id, confirmed);
    if (returned?.returnedToApp !== true) return false;
    record.accountOutcome = confirmed.accountOutcome; record.nativeServiceRequirementResolved = confirmed.nativeServiceRequirementResolved === true;
    entry.managementConfirmationPending = false; record.phase = "ended"; entry.managementLastActionError = null; entry.managementLastActionId = null; emit(entry); return true;
  }
  async function releaseNativeVisibility(entry) {
    const holder=entry.nativeVisibilityHolder;if(!holder)return {released:true};
    const result=await holder.release();if(result?.released!==true)throw failure("chrome_account_cleanup_pending",ERROR_MESSAGES.chrome_account_cleanup_pending);
    if(entry.nativeVisibilityHolder===holder)entry.nativeVisibilityHolder=null;return result;
  }
  function holdNativeVisibility(entry) {
    checkEntry(entry);if(entry.nativeVisibilityHolder)return;
    if(typeof entry.lease.holdNativePresentation!=="function")throw failure("chrome_account_unavailable",ERROR_MESSAGES.chrome_account_unavailable);
    const holder=entry.lease.holdNativePresentation({userAction:true});
    if(holder?.held!==true||holder.profileId!==entry.id||holder.engineGeneration!==entry.binding.engineGeneration||holder.nativeProfileOwnerKey!==entry.binding.nativeProfileOwnerKey||typeof holder.release!=="function")
      throw failure("chrome_account_owner_changed",ERROR_MESSAGES.chrome_account_owner_changed);
    entry.nativeVisibilityHolder=holder;
  }
  async function confirmEnd(entry, result, reason) {
    if (!pendingPhase(entry) || entry.requestSent !== true || !result.available) return false;
    if (entry.actionPromise || entry.nativePresentationPromise) return false;
    const loginComplete = authenticated(result);
    if (loginComplete) entry.phase = "awaiting-native-confirmation";
    if (result.sync.firstSetupInProgress !== false) return false;
    let canceled = false;
    if (typeof confirmNativeFlowEnded === "function") {
      const confirmed = await confirmNativeFlowEnded(entry.id, { ...entry.binding, actionId: entry.actionId, reason,
        route:entry.signInRoute, targetId:entry.signInTarget?.targetId, targetGeneration:entry.signInTarget?.targetGeneration,
        accountState: result.account.state, accountObservation:accountObservation(result), source: SOURCE });
      checkEntry(entry);
      if (!object(confirmed) || confirmed.schema !== "ChatNPDChromeManagementCompletion.v1" || confirmed.source !== SOURCE ||
          confirmed.ended !== true || confirmed.method !== "startSignIn" || confirmed.actionId !== entry.actionId ||
          confirmed.targetId !== entry.signInTarget?.targetId || confirmed.targetGeneration !== entry.signInTarget?.targetGeneration ||
          confirmed.engineGeneration !== entry.binding.engineGeneration || confirmed.nativeProfileOwnerKey !== entry.binding.nativeProfileOwnerKey ||
          confirmed.scope !== "same-profile-management-action" || confirmed.noNativeConfirmationUI !== null ||
          confirmed.observation?.originalDispatchObserved !== true || confirmed.observation.terminalObserved !== true ||
          confirmed.observation.candidateSetSettled !== true || confirmed.observation.candidateInventoryComplete !== true ||
          confirmed.observation.candidateLifecycleCovered !== true || confirmed.observation.accountRevision !== result.revision ||
          confirmed.observation.globalUIAbsenceClaimed !== false || entry.signInDispatchRecorded !== true ||
          confirmed.observation.kind!=="exact-chrome-management-action-lifecycle" ||
          !["native-widget-destroyed","native-target-lifecycle","native-account-state-transition","user-finish-request"].includes(confirmed.observation.terminalSource) ||
          confirmed.observation.terminalSource==="user-finish-request"&&reason!=="user-finish-request" ||
          !(confirmed.observation.nativeWidgetCoverageComplete===true&&confirmed.observation.nativeWidgetScopeClear===true||
            confirmed.observation.accessibilityPermissionUnavailable===true&&(confirmed.observation.nativeServiceTerminalObserved===true||
              ["native-target-lifecycle","user-finish-request"].includes(confirmed.observation.terminalSource))) ||
          typeof onNativeSignInEnded !== "function") return false;
      // Closing the original ceremony while still signed out/paused cancels
      // this attempt. A primary-account transition is required for success.
      canceled = !loginComplete;
      if (loginComplete && confirmed.nativeServiceRequirementResolved !== true) return false;
      await releaseNativeVisibility(entry);
      const returned = await onNativeSignInEnded(entry.id, { ...confirmed, route:entry.signInRoute, canceled });
      if (returned?.returnedToApp !== true) return false;
    } else {
      // Native primary account state confirms login independently of full sync.
      // Remaining actual GAIA/Chrome sign-in/history/account-confirmation targets
      // still hold the original flow. A native success needs no invented callback.
      if (entry.nativeTargets.size || entry.nativeCoverageLimited) return false;
      canceled = !loginComplete && result.account.state === "signed-out" && (entry.nativeObserved || reason === "user-finish-request");
      if (!loginComplete && !canceled) return false;
    }
    await releaseNativeVisibility(entry);
    entry.phase = canceled ? "canceled" : "completed"; entry.requestSent=false; entry.nativeTargets.clear(); entry.nativeCoverageLimited = false;
    await evaluate(entry, bridgeCall(entry, "resetAction", [entry.actionId])).catch(() => {});
    emit(entry); return true;
  }
  async function readEntry(entry, { signal, refresh = true } = {}) {
    checkEntry(entry); clearIdle(entry);
    if (!refresh && entry.cached && Date.now() - entry.cachedAt <= cacheMs) return snapshotEntry(entry);
    if (entry.readPromise) return entry.readPromise;
    entry.readPromise = (async () => {
      try {
        let result;
        for(let attempt=0;attempt<2;attempt++){
          await ensureBridge(entry,signal);const epoch=entry.documentEpoch;
          try{result=await evaluate(entry,bridgeCall(entry,"read"),{signal});}
          catch(error){if(attempt===0&&epoch!==entry.documentEpoch){entry.ready=false;continue;}throw error;}
          if(epoch!==entry.documentEpoch){entry.ready=false;if(attempt===0)continue;throw failure("chrome_account_module_unavailable",ERROR_MESSAGES.chrome_account_module_unavailable);}
          break;
        }
        if (!result.ok) throw failure(own(ERROR_MESSAGES, result.code) ? result.code : "chrome_account_unavailable", ERROR_MESSAGES.chrome_account_unavailable);
        entry.cached = projectNativeAccountState(result.value, entry.binding); entry.cachedAt = Date.now();
        if (!entry.cached.available) throw failure("chrome_account_module_unavailable", ERROR_MESSAGES.chrome_account_module_unavailable);
        try { await confirmManagementEnd(entry, entry.cached, "native-state-updated"); }
        catch (error) { managementError(entry, error, entry.managementAction?.actionId); }
        await confirmEnd(entry, entry.cached, "native-state-updated"); emit(entry); return snapshotEntry(entry);
      } catch (error) { entry.cached = unavailable(entry.binding, error); entry.cachedAt = Date.now(); if (entry.requestSent && pendingPhase(entry)) entry.phase = "verification-pending"; emit(entry); return snapshotEntry(entry); }
    })().finally(() => { entry.readPromise = null;
      const reread = entry.rereadRequested; entry.rereadRequested = false;
      if (reread && !entry.retired && !disposed && !quitting && (pendingPhase(entry) || entry.managementConfirmationPending)) invalidate(entry, "native-observation-after-read");
      else idle(entry);
    }); return entry.readPromise;
  }
  async function gate(entry, route, stage) {
    const result = await beforeSignIn(entry.id, { source:SOURCE, profileId:entry.id,
      engineGeneration: entry.binding.engineGeneration, nativeProfileOwnerKey: entry.binding.nativeProfileOwnerKey,
      actualBrowserVersion: entry.binding.browserVersion, route, stage, actionId:entry.actionId,
      targetId:entry.control?.targetId, targetGeneration:entry.control?.targetGeneration,
      accountObservation:accountObservation(entry.cached), lease:entry.lease });
    const release = result === true ? () => {} : typeof result === "function" ? result : object(result) && result.allowed !== false && typeof result.release === "function" ? options => result.release(options) : null;
    if (!release) throw failure("chrome_account_busy", ERROR_MESSAGES.chrome_account_busy);
    // Existing presentation callers retain the callable release contract;
    // the dispatch caller also receives the original main-only guard methods.
    if(object(result))for(const name of ["validateCurrent","beforeDispatch","recordDispatch"])
      if(typeof result[name]==="function")release[name]=(...args)=>result[name](...args);
    try { checkEntry(entry); return release; } catch (error) { try { await release(); } catch {} throw error; }
  }
  async function signInDispatchReceipt(entry, guard, signal, submitted) {
    checkEntry(entry); guard.validateCurrent?.();
    const document=await readSettingsDocument(entry,signal), epoch=entry.documentEpoch;
    if(!sameSettingsDocument(document,entry.bridgeDocument)||epoch!==entry.bridgeEpoch)
      throw failure("chrome_account_owner_changed",ERROR_MESSAGES.chrome_account_owner_changed);
    if(typeof confirmNativeFlowEnded==="function") {
      if(["validateCurrent","beforeDispatch","recordDispatch"].some(name=>typeof guard[name]!=="function"))
        throw failure("chrome_account_module_unavailable",ERROR_MESSAGES.chrome_account_module_unavailable);
      const ready=await guard.beforeDispatch();
      if(ready?.dispatchPrepared!==true||ready.actionId!==entry.actionId)
        throw failure("chrome_account_owner_changed",ERROR_MESSAGES.chrome_account_owner_changed);
      entry.signInDispatchPrepared=true;
    }
    const after=await readSettingsDocument(entry,signal);checkEntry(entry);guard.validateCurrent?.();
    if(epoch!==entry.documentEpoch||!sameSettingsDocument(document,after)||signal?.aborted)
      throw failure("chrome_account_owner_changed",ERROR_MESSAGES.chrome_account_owner_changed);
    submitted();
    const reply=await entry.lease.sendCommand(entry.control.targetId,"Runtime.evaluate",{
      expression:bridgeCall(entry,"dispatchSignIn",[entry.actionId]),returnByValue:true,awaitPromise:true,userGesture:true
    },{signal,timeoutMs:10000});
    // Preserve the actual invocation receipt even if Chrome changed its own
    // document. Navigation is not evidence that the invocation did not happen.
    if(reply?.exceptionDetails||!object(reply?.result?.value))
      throw failure("chrome_account_module_unavailable",ERROR_MESSAGES.chrome_account_module_unavailable);
    const result=reply.result.value;
    if(result.dispatchAttempted===true&&typeof guard.recordDispatch==="function") {
      const recorded=await guard.recordDispatch({ok:result.ok===true,dispatchAttempted:true,
        requestSent:result.requestSent===true,effectMayHaveOccurred:result.effectMayHaveOccurred===true,authorizationCompleted:false});
      entry.signInDispatchRecorded=recorded?.recorded===true;
      if(!entry.signInDispatchRecorded)throw failure("chrome_account_owner_changed",ERROR_MESSAGES.chrome_account_owner_changed);
    }
    return result;
  }
  async function signIn({ profileId, userAction, userActionId, route, signal } = {}) {
    live(); if (userAction !== true) return unavailable({ profileId }, failure("chrome_account_user_action_required", ""));
    let entry, releaseGuard, ownsAction = false, dispatchSubmitted=false, dispatchReceiptReceived=false;
    try {
      entry = await getEntry(profileId, signal);
      if (pendingPhase(entry) || entry.actionPromise) return { ...snapshotEntry(entry), handled: true, repeated: true, completed: false };
      clearIdle(entry);
      entry.actionPromise = (async () => {
        const state = await readEntry(entry, { signal }); if (!state.available) return { ...state, handled: false, completed: false };
        releaseGuard = await gate(entry, route, "after-native-read");
        const prepared = await evaluate(entry, bridgeCall(entry, "prepareSignIn"), { signal });
        await releaseGuard(); releaseGuard = null;
        if (!prepared.ok) throw failure(own(ERROR_MESSAGES, prepared.code) ? prepared.code : "chrome_account_unavailable", ERROR_MESSAGES.chrome_account_unavailable);
        if (!prepared.ready) { entry.cached = projectNativeAccountState(prepared.value, entry.binding); entry.cachedAt = Date.now(); return { ...snapshotEntry(entry), handled: true, alreadySignedIn: true, entryAction: "manage", completed: false }; }
        entry.actionId = text(userActionId, 128) || randomUUID();
        entry.signInRoute=nativePresentationRoute(route);
        entry.signInTarget=Object.freeze({targetId:entry.control.targetId,targetGeneration:entry.control.targetGeneration});
        entry.signInDispatchPrepared=false;entry.signInDispatchRecorded=false;
        releaseGuard = await gate(entry, entry.signInRoute, "before-native-dispatch");
        if (signal?.aborted) throw failure("chrome_account_canceled", ERROR_MESSAGES.chrome_account_canceled);
        holdNativeVisibility(entry);
        entry.phase = "dispatching"; entry.requestSent = false;
        // Keep the same account lease and original control throughout native
        // authentication; events/reads never redispatch this action.
        const result = await signInDispatchReceipt(entry,releaseGuard,signal,()=>{dispatchSubmitted=true;});dispatchReceiptReceived=true;
        entry.requestSent = result.requestSent === true || result.effectMayHaveOccurred === true;
        entry.phase = entry.requestSent ? "awaiting-user" : "idle";
        if(!entry.requestSent)await releaseNativeVisibility(entry);
        if (!result.ok) throw failure(own(ERROR_MESSAGES, result.code) ? result.code : "chrome_account_unavailable", ERROR_MESSAGES.chrome_account_unavailable);
        if (!entry.requestSent && result.value) { entry.cached = projectNativeAccountState(result.value, entry.binding); entry.cachedAt = Date.now(); }
        invalidate(entry, "sign-in-requested");
        return { ...snapshotEntry(entry), handled: true, requestSent: entry.requestSent, alreadySignedIn: result.alreadySignedIn === true, completed: false, source: SOURCE,
          ...(Number.isInteger(result.actualAccessPointValue) ? { actionReceipt: { source: SOURCE, accessPointName: "SETTINGS", actualAccessPointValue: result.actualAccessPointValue, completionVerified: false } } : {}) };
      })(); ownsAction = true;
      return await entry.actionPromise;
    } catch (error) {
      if (entry && entry.phase === "dispatching") {
        entry.requestSent = dispatchSubmitted; entry.phase = dispatchSubmitted ? "verification-pending" : "idle";
        if(!dispatchSubmitted)try{await releaseNativeVisibility(entry);}catch{}
      }
      const state = entry ? snapshotEntry(entry) : unavailable({ profileId }, error); return { ...state, ...safeError(error), handled: false, completed: false };
    } finally { if (releaseGuard) { try { await releaseGuard({effectMayHaveOccurred:dispatchSubmitted&&!dispatchReceiptReceived}); } catch {} }
      if (entry && ownsAction) { entry.actionPromise = null; if(pendingPhase(entry))invalidate(entry,"native-signin-dispatch-settled");else idle(entry); } }
  }
  async function manage({ profileId, route, userAction, signal } = {}) {
    live(); if (userAction !== true) return unavailable({ profileId }, failure("chrome_account_user_action_required", ""));
    let entry,releaseGuard;
    try {
      entry = await getEntry(profileId, signal); clearIdle(entry);
      if (pendingPhase(entry)) return { ...snapshotEntry(entry), handled: true, nativeConfirmationPending: true, completed: false };
      if (entry.managementActionPromise) throw failure("chrome_account_busy", ERROR_MESSAGES.chrome_account_busy);
      const requestedRoute = nativePresentationRoute(route);
      if (entry.managementRoute && JSON.stringify(requestedRoute) !== JSON.stringify(entry.managementRoute) &&
          (entry.managementConfirmationPending || entry.presentationHolders.size)) throw failure("chrome_account_busy", ERROR_MESSAGES.chrome_account_busy);
      entry.managementRoute = requestedRoute;
      if (!entry.manageControl && entry.managementConfirmationPending && managementDestroyedTarget(entry))
        return { ...snapshotEntry(entry), handled:false, code:"chrome_account_native_pending", reason:ERROR_MESSAGES.chrome_account_native_pending,
          nativeConfirmationPending:true, managementControlDestroyed:true, controlPresentationReady:false, completed:false };
      if (!entry.manageControl) {
        entry.manageControl = await entry.lease.createControlTarget({ purpose: "sync", nativeBrowserTab: true, signal });
        entry.managementDestroyedControl = null;
        const observation = Object.freeze({ control:entry.manageControl, binding:Object.freeze({ ...entry.binding }) });
        entry.subscriptions.push(entry.lease.subscribeTarget(entry.manageControl.targetId, event => managementTargetEvent(entry, event, observation), { includeDescendants: false }));
      }
      managementTarget(entry);
      // Opening an idle settings page does not require a native window. The
      // real Chrome route may redirect syncSetup to people; keep that route.
      if (!entry.managementConfirmationPending) {
        releaseGuard = await gate(entry, requestedRoute, "before-embedded-management-presentation");
        await ensureManagementBridge(entry, signal); managementTarget(entry);
      }
      return { ...snapshotEntry(entry), handled: true, requestSent: false, completed: false, entryAction: "manage", controlTarget: entry.manageControl,
        controlPresentationReady:true, nativeWindowPresented:entry.managementAction?.nativeWindowPresented === true,
        nativeWindowPresentationVerified:entry.managementAction?.nativeWindowPresentationVerified === true,
        nativeConfirmationInPageFramesVerified:false };
    } catch (error) { return { ...(entry ? snapshotEntry(entry) : unavailable({ profileId }, error)), ...safeError(error), handled: false }; }
    finally{if(releaseGuard)try{await releaseGuard();}catch{}}
  }
  // Show this profile's real Chrome window on its account settings page. Chrome
  // owns all controls there; returning to ChatNPD hides it again.
  async function presentManagementWindow({ profileId, userAction, signal } = {}) {
    live(); if (userAction !== true) throw failure("chrome_account_user_action_required", ERROR_MESSAGES.chrome_account_user_action_required);
    const entry = entries.get(canonical(profileId));
    if (!entry?.manageControl) throw failure("chrome_account_unavailable", ERROR_MESSAGES.chrome_account_unavailable);
    await entry.lease.presentNativeTarget({ targetId: entry.manageControl.targetId, userAction: true, signal });
    entry.managementWindowShown = true; return { presented: true };
  }
  // Hide account windows left open after Google settings. A pending sign-in
  // or confirmation keeps its window (Chrome rejects hide while it is held).
  async function hideIdleWindows() {
    for (const entry of entries.values()) {
      if (entry.retired || !entry.managementWindowShown || pendingPhase(entry) || entry.nativeVisibilityHolder) continue;
      try { const hidden = await entry.lease.hidePresentation({}); if (hidden?.hidden === true) entry.managementWindowShown = false; } catch {}
    }
  }
  function nativePresentationRoute(route) {
    if (!object(route) || ["conversationId", "browserTabId"].some(name => typeof route[name] !== "string" ||
        !route[name].trim() || route[name].length > 512 || /[\u0000-\u001f\u007f]/.test(route[name])))
      throw failure("chrome_account_owner_changed", ERROR_MESSAGES.chrome_account_owner_changed);
    return Object.freeze({ conversationId: route.conversationId, browserTabId: route.browserTabId });
  }
  function nativeHandoff(entry, profileId, reasonCode, candidateCount = null, error = null) {
    const reasons = {
      "user-action-required": "请通过 Google 账号入口明确继续操作",
      "native-signin-not-requested": "此资料尚未发起原生登录，请使用当前账号入口",
      "native-target-not-observed": "登录请求已提交，实际登录页面尚未确认",
      "multiple-native-targets": "账号确认页面候选不唯一，请在同一套 Chrome 资料的原窗口继续",
      "native-target-coverage-unavailable": "当前账号确认页面的范围尚未确认",
      "native-browser-membership-unavailable": "账号页面的原生浏览器归属尚未确认，请在原窗口继续",
      "native-target-changed": "账号确认页面已变化，请重新打开同一资料的账号入口",
      "native-presentation-busy": "此资料的账号页面显示正在处理，请稍后继续",
      "native-presentation-route-in-use": "此资料的账号确认页面正在另一标签显示，请继续原页面",
      "native-presentation-cleanup-pending": "账号页面显示解除尚未确认，原生登录窗口仍保留",
      "account-owner-unavailable": "此资料的账号连接归属尚未就绪，请继续原生确认窗口"
    };
    const state = entry ? snapshotEntry(entry) : unavailable({ profileId }, error || failure("chrome_account_unavailable", ""));
    return { ...state, ...(error ? safeError(error) : {}), handled: false, purpose: "signin", presentationAvailable: false, completed: false,
      nativeHandoff: { required: entry?.requestSent === true, reasonCode, reason: reasons[reasonCode] || reasons["account-owner-unavailable"],
        candidateCount: Number.isSafeInteger(candidateCount) && candidateCount >= 0 ? candidateCount : null,
        nativeTabClosedByPresentation: false, nativeBrowserMembershipObserved: false, diceIdentityVerified: false,
        nativeFramePresentationVerified: false, authenticationCompleted: authenticated(entry?.cached), cloudDataTransferVerified: false } };
  }
  function checkNativePresentation(entry, actionId) {
    checkEntry(entry);
    if (disposed || quitting || entry.requestSent !== true || typeof actionId !== "string" || entry.actionId !== actionId)
      throw failure(quitting || disposed ? "chrome_account_closed" : "chrome_account_owner_changed",
        quitting || disposed ? ERROR_MESSAGES.chrome_account_closed : ERROR_MESSAGES.chrome_account_owner_changed);
  }
  function nativeCandidates(value) {
    if (!Array.isArray(value) || value.length > 32 || value.some(candidate => !object(candidate) ||
        typeof candidate.targetId !== "string" || !/^[A-Za-z0-9_.:-]{1,512}$/.test(candidate.targetId) ||
        candidate.googleSigninCandidate !== true || candidate.diceIdentityVerified !== false)) return null;
    return [...new Map(value.map(candidate => [candidate.targetId, { targetId: candidate.targetId }])).values()];
  }
  function retainedNativeTarget(entry, target, targetId) {
    if (!object(target) || target.targetId !== targetId || target.backendKind !== "official-chrome" ||
        target.role !== "native-account-control" || target.ownedTarget !== false ||
        target.nativeBrowserMembershipObserved !== true || target.diceIdentityVerified !== false)
      throw failure("chrome_account_owner_changed", ERROR_MESSAGES.chrome_account_owner_changed);
    const actual = entry.lease.targetInfo(targetId);
    if (actual.targetId !== targetId || actual.profileId !== entry.id || actual.engineGeneration !== entry.binding.engineGeneration ||
        actual.nativeProfileOwnerKey !== entry.binding.nativeProfileOwnerKey || actual.targetGeneration !== target.targetGeneration ||
        actual.role !== "native-account-control" || actual.ownedTarget !== false || actual.sessionAttached !== true ||
        actual.nativeBrowserMembershipObserved !== true || actual.diceIdentityVerified !== false)
      throw failure("chrome_account_owner_changed", ERROR_MESSAGES.chrome_account_owner_changed);
    return actual;
  }
  async function releaseNativeRecord(entry, record) {
    if (entry.retired) return { released: true, accountOwnerRetired: true, accountLeaseReleased: false, nativeTabClosedByPresentation: false };
    const result = await entry.lease.closeTarget(record.target.targetId);
    // The engine's ownedTarget:false branch detaches only. An unconfirmed
    // outcome keeps this record/holder so an idle read cannot release its owner.
    if (result?.closed !== true || result.detached !== true && result.alreadyClosed !== true && result.processExited !== true)
      return { released: false, code: "chrome_account_cleanup_pending", accountLeaseReleased: false, nativeTabClosedByPresentation: false };
    if (entry.nativePresentations.get(record.target.targetId) === record) entry.nativePresentations.delete(record.target.targetId);
    for (const holder of record.holders) entry.presentationHolders.delete(holder);
    record.holders.clear();
    return { released: true, accountLeaseReleased: false, nativeTabClosedByPresentation: false,
      nativeDebuggerDetached: result.detached === true, nativeTabPreserved: result.nativeTabPreserved === true,
      ...(result.alreadyClosed === true || result.processExited === true ? { nativeTargetAlreadyGone: true } : {}) };
  }
  function nativeDescriptor(entry, record, route, actionId) {
    if (entry.presentationHolders.size >= 8 || record.releasing)
      throw failure("chrome_account_busy", ERROR_MESSAGES.chrome_account_busy);
    const actual = retainedNativeTarget(entry, record.target, record.target.targetId);
    const holder = randomUUID(); record.holders.add(holder); entry.presentationHolders.add(holder); clearIdle(entry);
    let released = false, releasing = null;
    const releasePresentation = () => {
      if (released || entry.retired || !entry.presentationHolders.has(holder))
        return Promise.resolve({ released: true, alreadyReleased: true, accountLeaseReleased: false, nativeTabClosedByPresentation: false });
      if (releasing) return releasing;
      releasing = (async () => {
        if (record.holders.size > 1) {
          record.holders.delete(holder); entry.presentationHolders.delete(holder); released = true;
          return { released: true, accountLeaseReleased: false, nativeTabClosedByPresentation: false, nativeDebuggerDetached: false };
        }
        record.releasing = true;
        try {
          const result = await releaseNativeRecord(entry, record);
          if (result.released) released = true;
          return result;
        } catch {
          return { released: false, code: "chrome_account_cleanup_pending", accountLeaseReleased: false, nativeTabClosedByPresentation: false };
        } finally { record.releasing = false; }
      })().finally(() => { releasing = null; if (!entry.retired && !disposed && !quitting) idle(entry); });
      return releasing;
    };
    const checkDescriptor = () => {
      if (released || releasing || entry.retired || !entry.presentationHolders.has(holder) ||
          entry.nativePresentations.get(record.target.targetId) !== record)
        throw failure("chrome_account_detached", ERROR_MESSAGES.chrome_account_detached);
      checkNativePresentation(entry, actionId); retainedNativeTarget(entry, record.target, record.target.targetId);
    };
    return Object.freeze({ backendKind: "official-chrome", role: "account-control", purpose: "signin",
      sourceSchema: "ChatNPDOfficialChromeAccountState.v1", source: SOURCE, profileId: entry.id,
      engineGeneration: entry.binding.engineGeneration, nativeProfileOwnerKey: entry.binding.nativeProfileOwnerKey,
      lease: entry.lease, target: actual, ownsEngineLease: false, ownedTarget: false, lifecycleOwner: "chrome-account-service",
      nativeBrowserMembershipObserved: true, diceIdentityVerified: false, nativeFramePresentationVerified: false,
      releasePresentation, requestClose: options => finish({ ...options, profileId: entry.id }),
      nativeFlow: () => phaseState(entry), accountState: () => snapshotEntry(entry),
      hidePresentation: async ({ signal } = {}) => {
        checkDescriptor();
        return entry.lease.hidePresentation({ signal });
      },
      presentNativeTarget: async ({ userAction, signal } = {}) => {
        if (userAction !== true) throw failure("chrome_account_user_action_required", ERROR_MESSAGES.chrome_account_user_action_required);
        checkDescriptor();
        const guard = await gate(entry, route, "before-native-window-presentation");
        try { checkDescriptor(); return await entry.lease.presentNativeTarget({ targetId: record.target.targetId, userAction: true, signal }); }
        finally { await guard(); }
      } });
  }
  async function presentNativeWindow({ profileId, route: inputRoute, userAction, signal } = {}) {
    let entry, guard;
    try {
      live();if(userAction!==true)throw failure("chrome_account_user_action_required",ERROR_MESSAGES.chrome_account_user_action_required);
      const route=nativePresentationRoute(inputRoute);entry=entries.get(canonical(profileId));
      if(!entry||!entry.requestSent)return {presented:false,verified:false,code:"chrome_account_native_pending"};
      const actionId=entry.actionId;checkNativePresentation(entry,actionId);
      if(typeof entry.lease.presentOwnedProfileWindow!=="function")return {presented:false,verified:false,code:"chrome_account_unavailable"};
      guard=await gate(entry,route,"before-native-window-presentation");checkNativePresentation(entry,actionId);
      const result=await entry.lease.presentOwnedProfileWindow({targetId:entry.control.targetId,userAction:true,signal});checkNativePresentation(entry,actionId);
      if(result?.windowPresented!==true||result.presentationVerified!==true||result.profileId!==entry.id||
        result.engineGeneration!==entry.binding.engineGeneration||result.nativeProfileOwnerKey!==entry.binding.nativeProfileOwnerKey)
        return {presented:false,verified:false,code:"chrome_account_owner_changed"};
      return {presented:true,verified:true};
    }catch(error){return {presented:false,verified:false,...safeError(error)};}
    finally{if(guard)try{await guard();}catch{}}
  }
  async function nativeFlowPresentation({ profileId, route: inputRoute, userAction, signal } = {}) {
    let entry, route, releaseGuard, record, createdRecord = false, ownsTask = false, actionId;
    if (userAction !== true) return nativeHandoff(null, profileId, "user-action-required", null, failure("chrome_account_user_action_required", ""));
    try {
      live(); route = nativePresentationRoute(inputRoute);
      entry = entries.get(canonical(profileId));
      if (!entry || entry.requestSent !== true) return nativeHandoff(entry, profileId, "native-signin-not-requested");
      actionId = entry.actionId; checkNativePresentation(entry, actionId);
      if (entry.nativePresentationPromise || entry.actionPromise) return nativeHandoff(entry, profileId, "native-presentation-busy");
      if (["nativeSigninCandidates", "retainNativeTarget", "hidePresentation", "presentNativeTarget"].some(name => typeof entry.lease[name] !== "function"))
        return nativeHandoff(entry, profileId, "native-browser-membership-unavailable");
      const routeKey = JSON.stringify([route.conversationId, route.browserTabId]);
      clearIdle(entry);
      entry.nativePresentationPromise = (async () => {
        releaseGuard = await gate(entry, route, "before-native-presentation");
        const candidates = nativeCandidates(await entry.lease.nativeSigninCandidates({ signal }));
        checkNativePresentation(entry, actionId);
        if (!candidates) return nativeHandoff(entry, profileId, "native-target-coverage-unavailable");
        if (!candidates.length) return nativeHandoff(entry, profileId, "native-target-not-observed", 0);
        if (candidates.length !== 1) return nativeHandoff(entry, profileId, "multiple-native-targets", candidates.length);
        const targetId = candidates[0].targetId;
        const busy = [...entry.nativePresentations.values()].find(value => value.holders.size > 0 &&
          (value.routeKey !== routeKey || value.target.targetId !== targetId));
        if (busy) return nativeHandoff(entry, profileId, "native-presentation-route-in-use", 1);
        record = entry.nativePresentations.get(targetId);
        if (record?.releasing) return nativeHandoff(entry, profileId, "native-presentation-busy", 1);
        if (!record) {
          if (entry.nativePresentations.size >= 8 || entry.presentationHolders.size >= 8)
            return nativeHandoff(entry, profileId, "native-presentation-busy", 1);
          const target = await entry.lease.retainNativeTarget({ targetId, purpose: "sign-in", signal });
          // Register cleanup immediately after retain: later cancellation or a
          // target race must not lose an attached original native Tab session.
          record = { target, routeKey, actionId, holders: new Set(), releasing: false };
          entry.nativePresentations.set(targetId, record); createdRecord = true;
        }
        checkNativePresentation(entry, actionId);
        retainedNativeTarget(entry, record.target, targetId);
        const currentCandidates = nativeCandidates(await entry.lease.nativeSigninCandidates({ signal }));
        checkNativePresentation(entry, actionId);
        if (!currentCandidates || currentCandidates.length !== 1 || currentCandidates[0].targetId !== targetId)
          throw failure("chrome_account_owner_changed", ERROR_MESSAGES.chrome_account_owner_changed);
        if (record.routeKey !== routeKey || record.actionId !== actionId)
          throw failure("chrome_account_owner_changed", ERROR_MESSAGES.chrome_account_owner_changed);
        return nativeDescriptor(entry, record, route, actionId);
      })(); ownsTask = true;
      return await entry.nativePresentationPromise;
    } catch (error) {
      let cleanupPending = false;
      if (createdRecord && record && !record.holders.size) {
        try { cleanupPending = !(await releaseNativeRecord(entry, record)).released; } catch { cleanupPending = true; }
      }
      return nativeHandoff(entry, profileId, cleanupPending ? "native-presentation-cleanup-pending" :
        error?.code === "chrome_account_owner_changed" ? "native-target-changed" : "native-browser-membership-unavailable", null, error);
    } finally {
      if (releaseGuard) { try { await releaseGuard(); } catch {} }
      if (entry && ownsTask) { entry.nativePresentationPromise = null; if(pendingPhase(entry))invalidate(entry,"native-signin-presentation-settled");else idle(entry); }
    }
  }

  function controlPresentation({ profileId, purpose = "people" } = {}) {
    // Main-only borrowed presentation. Root must not register this object as
    // renderer IPC or let a frame detach release the account owner's lease.
    live(); const entry = entries.get(canonical(profileId));
    if (!entry) throw failure("chrome_account_unavailable", ERROR_MESSAGES.chrome_account_unavailable);
    checkEntry(entry);
    const control = purpose === "people" ? entry.control : purpose === "sync" ? entry.manageControl : null;
    if (!control) throw failure("chrome_account_module_unavailable", ERROR_MESSAGES.chrome_account_module_unavailable);
    const target = entry.lease.targetInfo(control.targetId);
    if (target.role !== "account-control" || target.sessionAttached === false) throw failure("chrome_account_detached", ERROR_MESSAGES.chrome_account_detached);
    if (entry.presentationHolders.size >= 8) throw failure("chrome_account_busy", ERROR_MESSAGES.chrome_account_busy);
    const holder = randomUUID(); entry.presentationHolders.add(holder); clearIdle(entry);
    let presentationReleased = false;
    const releasePresentation = () => {
      if (presentationReleased) return { released: true, alreadyReleased: true, accountLeaseReleased: false };
      presentationReleased = true; const removed = entry.presentationHolders.delete(holder);
      if (!entry.retired && !disposed && !quitting) idle(entry);
      return { released: true, alreadyReleased: !removed, accountLeaseReleased: false };
    };
    return Object.freeze({ backendKind: "official-chrome", role: "account-control", sourceSchema: "ChatNPDOfficialChromeAccountState.v1", source: SOURCE,
      profileId: entry.id, engineGeneration: entry.binding.engineGeneration, nativeProfileOwnerKey: entry.binding.nativeProfileOwnerKey,
      lease: entry.lease, target, ownsEngineLease: false, lifecycleOwner: "chrome-account-service",
      releasePresentation, requestClose: options => finish({ ...options, profileId: entry.id }), nativeFlow: () => phaseState(entry) });
  }
  async function releaseEntry(entry, { applicationQuit = false, explicitClose = false } = {}) {
    clearIdle(entry); if (entry.notifyTimer) clearTimeout(entry.notifyTimer); entry.notifyTimer = null;
    if (entry.retired) return { released: true };
    if (!applicationQuit && (pendingPhase(entry) || entry.managementConfirmationPending || entry.managementActionPromise || entry.managementDialogPromise || entry.managementBridgePromise || entry.managementInputs.size ||
        entry.actionPromise || entry.readPromise || entry.nativePresentationPromise || entry.nativeTargets.size || !explicitClose && (entry.manageControl || entry.presentationHolders.size || entry.nativePresentations.size))) return { released: false, code: "chrome_account_native_pending" };
    for (const input of entry.managementInputs.values()) { input.completed = true; input.accepted = false; input.settle(false); }
    entry.managementInputs.clear();
    // Do not dispose either live page bridge before native close completes.
    // A pending Sync close may expose beforeunload and still needs People reads.
    // Confirmed target destruction disposes its document; the Engine retires
    // subscriptions/lease only after Sync then People actually close.
    const result = await entry.lease.release();
    if (!result.released) return { released: false, code: "chrome_account_cleanup_pending" };
    await releaseNativeVisibility(entry);
    entry.retired = true; entry.presentationHolders.clear(); entry.nativePresentations.clear(); for (const off of entry.subscriptions) off(); entry.subscriptions = [];
    if (entries.get(entry.id) === entry) entries.delete(entry.id); return { released: true };
  }
  async function finish({ profileId, userAction, signal } = {}) {
    live(); if (userAction !== true) return { released: false, code: "chrome_account_user_action_required" };
    const entry = entries.get(canonical(profileId)); if (!entry) return { released: true };
    const result = await readEntry(entry, { signal });
    if (!await confirmManagementEnd(entry, result, "user-finish-request")) {
      managementError(entry, failure("chrome_account_management_confirmation_unavailable", ""), entry.managementAction?.actionId); emit(entry);
      return { released:false, code:"chrome_account_native_pending" };
    }
    await confirmEnd(entry, result, "user-finish-request");
    if (!result.available || result.sync.firstSetupInProgress !== false) {
      if(entry.manageControl){entry.managementConfirmationPending=true;emit(entry);}
      return { released: false, code: "chrome_account_native_pending" };
    }
    const released=await releaseEntry(entry, { explicitClose: true });
    if(!released.released&&entry.manageControl){entry.managementConfirmationPending=true;emit(entry);}
    return released;
  }
  async function dispose({ applicationQuit = false } = {}) {
    if (disposed) return { disposed: true, retainedAuthentications: 0 };
    if (applicationQuit) quitting = true;
    for (const entry of entries.values()) entry.managementDialog?.controller.abort();
    for (const entry of entries.values()) for (const input of entry.managementInputs.values()) input.settle(false);
    await Promise.allSettled([...acquiring.values()]);
    await Promise.allSettled([...entries.values()].map(entry => entry.nativePresentationPromise).filter(Boolean));
    await Promise.allSettled([...entries.values()].flatMap(entry => [entry.managementActionPromise, entry.managementDialogPromise, entry.managementBridgePromise]).filter(Boolean));
    await Promise.allSettled([...entries.values()].flatMap(entry => [entry.readPromise,entry.actionPromise]).filter(Boolean));
    const results = [];
    for (const entry of entries.values()) { try { results.push(await releaseEntry(entry, { applicationQuit })); } catch { results.push({ released: false, code: "chrome_account_cleanup_pending" }); } }
    const retained = results.filter(result => !result.released).length;
    if (!retained || applicationQuit) { disposed = true; lifetime.abort(); listeners.clear(); }
    return { disposed, retainedAuthentications: retained, applicationQuit };
  }
  return Object.freeze({
    read: async ({ profileId, signal, refresh = false } = {}) => {
      let entry;
      try { entry = await getEntry(profileId, signal); return await readEntry(entry, { signal, refresh }); }
      catch (error) {
        if (!entry) { entry = entries.get(profileId); if (!entry) { try { entry = entries.get(canonical(profileId)); } catch {} } }
        if (entry) { entry.cached = unavailable(entry.binding, error); entry.cachedAt = Date.now(); if (entry.requestSent && pendingPhase(entry)) entry.phase = "verification-pending"; return snapshotEntry(entry); }
        return unavailable({ profileId }, error);
      }
    },
    signIn, manage, presentManagementWindow, hideIdleWindows, controlPresentation, nativeFlowPresentation, presentNativeWindow, finish, dispose,
    // Main-only APIs. Never register these as renderer IPC.
    armManagementInput, settleManagementInput,
    ordinaryCreationReadiness: profileId => {
      let entry;
      try {entry=entries.get(canonical(profileId));if(!entry)return {allowed:true};checkEntry(entry);
        return {allowed:!pendingPhase(entry)&&!entry.nativeVisibilityHolder&&!entry.managementConfirmationPending&&!entry.managementActionPromise&&!entry.actionPromise};
      }catch{return {allowed:false,code:"chrome_account_owner_changed"};}
    },
    snapshot: profileId => { const entry = entries.get(profileId); return entry ? snapshotEntry(entry) : unavailable({ profileId }, failure("chrome_account_unavailable", "")); },
    checkedSnapshot: profileId => {
      let entry;
      try {const id=canonical(profileId);entry=entries.get(id);if(!entry)return unavailable({profileId:id},failure("chrome_account_unavailable",""));checkEntry(entry);return snapshotEntry(entry);}
      catch(error){return unavailable(entry?.binding??{profileId},error);}
    },
    notifyNativeFlowObservation(input = {}) {
      if(disposed||quitting)return {accepted:false};
      const entry=entries.get(input.profileId);
      if(!entry||entry.retired||!pendingPhase(entry)||entry.actionId!==input.actionId||entry.signInDispatchRecorded!==true||
          entry.binding.engineGeneration!==input.engineGeneration||entry.binding.nativeProfileOwnerKey!==input.nativeProfileOwnerKey)return {accepted:false};
      checkEntry(entry);invalidate(entry,"native-signin-observation");return {accepted:true};
    },
    notifyManagementObservation(input = {}) {
      if (disposed || quitting) return { accepted: false };
      const entry = entries.get(input.profileId), action = entry?.managementAction;
      if (!entry || entry.retired || action?.actionId !== input.actionId || action.nativeDispatchReceiptRecorded !== true ||
          entry.binding.engineGeneration !== input.engineGeneration || entry.binding.nativeProfileOwnerKey !== input.nativeProfileOwnerKey)
        return { accepted: false };
      checkEntry(entry); invalidate(entry, "native-management-observation"); return { accepted: true };
    },
    onChange: callback => { live(); if (typeof callback !== "function" || listeners.size >= 128) throw failure("chrome_account_busy", ERROR_MESSAGES.chrome_account_busy); listeners.add(callback); return () => listeners.delete(callback); }
  });
}

module.exports = { createChromeAccountService, projectNativeAccountState };
