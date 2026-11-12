"use strict";

// The original Settings People page talks to this Profile's IdentityManager
// and SyncService. Keep that bridge inside an owned chrome://settings page;
// website cookies and renderer-supplied account records never enter it.
const PEOPLE_URL = "chrome://settings/people";
const SETTINGS_ROOT_URL = "chrome://settings/";
const VERSION_URL = "chrome://version/";
const ADDRESSES_URL = "chrome://settings/addresses";
const fs = require("node:fs"), path = require("node:path"), {createHash} = require("node:crypto");
const CONTRACT = "chromium-settings-people-156";
const MAX_READ_MS = 10000, CACHE_MS = 15000;
const SYNC_FIELDS = ["disabled", "hasError", "hasPasswordsOnlyError", "hasUnrecoverableError", "managed",
  "firstSetupInProgress", "supervisedUser", "syncCookiesSupported", "syncSystemEnabled"];
const PREF_FIELDS = ["syncAllDataTypes", "localSyncEnabled", "passphraseRequired", "trustedVaultKeysRequired",
  "passwordsRegistered", "passwordsSynced", "passwordsManaged", "typedUrlsRegistered", "typedUrlsSynced",
  "typedUrlsManaged", "tabsRegistered", "tabsSynced", "tabsManaged", "bookmarksRegistered", "bookmarksSynced",
  "bookmarksManaged", "autofillRegistered", "autofillSynced", "autofillManaged"];
const STATUS_ACTIONS = new Set(["noAction", "reauthenticate", "upgradeClient", "enterPassphrase",
  "retrieveTrustedVaultKeys", "confirmSyncSettings", "showBookmarksLimitHelpArticle"]);
const alive = contents => contents && typeof contents.isDestroyed === "function" && !contents.isDestroyed();
function closeControl(contents) {
  try { if (alive(contents)) contents.close({waitForBeforeUnload:false}); } catch { /* The native page may already be tearing down. */ }
}
function isPeoplePage(value) {
  return require("./rea-browser-account-settings-page.cjs").isTrustedNativeSettingsPage(value);
}
function isVersionPage(value) {
  try {
    const url=new URL(value);
    return url.protocol === "chrome:" && url.hostname === "version" && ["","/"].includes(url.pathname) &&
      !url.port && !url.username && !url.password && !url.search;
  } catch { return false; }
}
function text(value, limit = 512) {
  return typeof value === "string" && value.length <= limit && !/[\u0000-\u001f\u007f]/.test(value) ? value : undefined;
}
function cleanStatus(value) {
  if (!value || typeof value !== "object" || Array.isArray(value)) throw Error("native-status-contract-invalid");
  const result = {};
  for (const key of SYNC_FIELDS) if (typeof value[key] === "boolean") result[key] = value[key];
  if (Number.isInteger(value.signedInState) && value.signedInState >= 0 && value.signedInState <= 4) result.signedInState = value.signedInState;
  for (const key of ["signedInUsername", "statusText", "statusActionText"]) {
    const safe = text(value[key]); if (safe !== undefined) result[key] = safe;
  }
  if (STATUS_ACTIONS.has(value.statusAction)) result.statusAction = value.statusAction;
  return result;
}
function cleanAccounts(value) {
  if (!Array.isArray(value) || value.length > 64) return undefined;
  const accounts = [];
  for (const row of value) {
    if (!row || typeof row !== "object" || Array.isArray(row)) return undefined;
    const email = text(row.email, 320); if (email === undefined) return undefined;
    const account = { email };
    for (const key of ["fullName", "givenName"]) {
      const safe = text(row[key]); if (safe !== undefined) account[key] = safe;
    }
    if (typeof row.isPrimaryAccount === "boolean") account.isPrimaryAccount = row.isPrimaryAccount;
    accounts.push(account);
  }
  return accounts;
}
function cleanPrefs(value) {
  if (!value || typeof value !== "object" || Array.isArray(value)) return undefined;
  const result = {};
  for (const key of PREF_FIELDS) if (typeof value[key] === "boolean") result[key] = value[key];
  return result;
}
function cleanNarrowSigninPolicy(value) {
  const names = [["signinAllowed", "signin.allowed"], ["signinAllowedOnNextStartup", "signin.allowed_on_next_startup"]];
  const empty = key => ({ key, observed: false, type: null, value: null, controlledByPresent: null,
    controlledBy: null, enforcementPresent: null, enforcement: null, metadataVerified: false, reason: "native-policy-pref-unavailable" });
  const accepted = value && value.contract === "chromium-settings-signin-policy-156" && value.version === 1;
  const prefs = {};
  for (const [name, key] of names) {
    const row = accepted && value.prefs?.[name];
    if (!row || row.key !== key || row.observed !== true || row.type !== "BOOLEAN" || typeof row.value !== "boolean" ||
        typeof row.controlledByPresent !== "boolean" || typeof row.enforcementPresent !== "boolean" ||
        row.controlledByPresent && !["USER_POLICY","DEVICE_POLICY","EXTENSION","OWNER","PRIMARY_USER","PARENT","CHILD_RESTRICTION"].includes(row.controlledBy) ||
        row.enforcementPresent && !["ENFORCED","RECOMMENDED","PARENT_SUPERVISED"].includes(row.enforcement) ||
        row.metadataVerified !== true) {
      prefs[name] = empty(key); continue;
    }
    prefs[name] = { key, observed: true, type: "BOOLEAN", value: row.value,
      controlledByPresent: row.controlledByPresent, controlledBy: row.controlledByPresent ? row.controlledBy : null,
      enforcementPresent: row.enforcementPresent, enforcement: row.enforcementPresent ? row.enforcement : null,
      metadataVerified: true, reason: null };
  }
  return { contract: "chromium-settings-signin-policy-156", version: 1,
    scope: "two-fixed-native-profile-preferences-and-guest-flag", prefs,
    isGuest: { observed: accepted && typeof value.isGuest === "boolean", value: accepted && typeof value.isGuest === "boolean" ? value.isGuest : null },
    observed: prefs.signinAllowed.observed || prefs.signinAllowedOnNextStartup.observed };
}
function readNarrowSigninStartup(electron) {
  const result = { scope: "current-process-fixed-startup-options", observed: false,
    browserProcess: process.type === "browser", chrome156: /^156\./.test(process.versions.chrome || ""),
    appReady: null, allowBrowserSignin: { specified: null, value: null }, experimentalAiStableChannel: { specified: null } };
  try {
    const line = electron.app.commandLine;
    const specified = line.hasSwitch("allow-browser-signin"), marker = line.hasSwitch("experimental-ai-stable-channel");
    const raw = specified ? line.getSwitchValue("allow-browser-signin") : null;
    const flag = typeof raw === "string" ? raw.toLowerCase() : null;
    result.allowBrowserSignin = { specified: typeof specified === "boolean" ? specified : null,
      value: specified === true && flag === "true" ? true : specified === true && flag === "false" ? false : null };
    result.experimentalAiStableChannel = { specified: typeof marker === "boolean" ? marker : null };
    result.appReady = electron.app.isReady();
    result.observed = typeof specified === "boolean" && typeof marker === "boolean";
  } catch { /* Optional current startup metadata never downgrades native Status. */ }
  return result;
}

// The fixed Owl/Codex Settings HTML loads settings.js. Its entry barrel
// exports the original SyncBrowserProxyImpl and enums from shared.rollup.js.
// This is one verified native module path, not a resolver or arbitrary evaluate
// endpoint. Only the main process runs it after actual page/Profile checks.
const SNAPSHOT_FAILURE_STAGES = Object.freeze({
  page:"native-snapshot-page-required",
  "people-import":"native-people-import-unavailable",
  "load-time-import":"native-load-time-import-unavailable",
  "listener-import":"native-listener-import-unavailable",
  "enum-contract":"native-enum-contract-invalid",
  "proxy-contract":"native-proxy-contract-invalid",
  "signin-policy":"native-signin-policy-unavailable",
  "prefs-request":"native-prefs-request-unavailable",
  "status-request":"native-status-request-unavailable",
  "status-reply":"native-status-reply-unavailable",
  "snapshot-deadline":"native-snapshot-deadline"
});
const SNAPSHOT_SCRIPT = `(async () => {
  const failures=${JSON.stringify(SNAPSHOT_FAILURE_STAGES)};
  let stage="page",deadline;
  const failed=key=>({contract:"${CONTRACT}",failure:{stage:key,code:failures[key]}});
  const bounded=(promise,ms,key)=>new Promise((resolve,reject)=>{
    let settled=false;
    const timer=setTimeout(()=>{if(settled)return;settled=true;reject({snapshotStage:key});},ms);
    Promise.resolve(promise).then(value=>{if(settled)return;settled=true;clearTimeout(timer);resolve(value);},()=>{
      if(settled)return;settled=true;clearTimeout(timer);reject({snapshotStage:key});
    });
  });
  const run=async()=>{
    try {
      if (location.protocol !== "chrome:" || location.hostname !== "settings" || location.port || location.search) return failed("page");
      stage="people-import";
      const {SyncBrowserProxyImpl,SignedInState,PrefsBrowserProxy}=await import("chrome://settings/settings.js");
      stage="load-time-import";
      const {loadTimeData}=await import("chrome://resources/js/load_time_data.js");
      stage="listener-import";
      const cr=await import("chrome://resources/js/cr.js");
      stage="enum-contract";
      if (!SignedInState || [SignedInState.SIGNED_OUT, SignedInState.SIGNED_IN, SignedInState.SYNCING, SignedInState.SIGNED_IN_PAUSED, SignedInState.WEB_ONLY_SIGNED_IN].some((value,index) => value !== index)) return failed(stage);
      stage="proxy-contract";
      if (typeof SyncBrowserProxyImpl?.getInstance !== "function") return failed(stage);
      const proxy=SyncBrowserProxyImpl.getInstance();
      if (!proxy || typeof proxy.getSyncStatus!=="function" || typeof proxy.getStoredAccounts!=="function" || typeof proxy.sendSyncPrefsChanged!=="function" || typeof cr.addWebUiListener!=="function" || typeof cr.removeWebUiListener!=="function") return failed(stage);
      stage="signin-policy";
      let signinAllowed=null;
      if (loadTimeData.valueExists("signinAllowed")) signinAllowed=loadTimeData.getBoolean("signinAllowed");
      stage="prefs-request";
      const prefsTask=new Promise(resolve=>{
        let listener,timer,done=false;
        const finish=value=>{
          if(done)return;done=true;clearTimeout(timer);
          try {if(listener)cr.removeWebUiListener(listener);} catch {}
          resolve(value);
        };
        try {
          listener=cr.addWebUiListener("sync-prefs-changed",value=>finish({observed:true,value}));
          timer=setTimeout(()=>finish({observed:false}),1200);
          proxy.sendSyncPrefsChanged();
        } catch {finish({observed:false});}
      });
      const narrowSigninPolicyTask=(async()=>{
        const unavailable=key=>({key,observed:false,type:null,value:null,controlledByPresent:null,controlledBy:null,
          enforcementPresent:null,enforcement:null,metadataVerified:false,reason:"native-policy-pref-unavailable"});
        let guest=null, browserPrefs=null;
        try { if(loadTimeData.valueExists("isGuest")) {const value=loadTimeData.getBoolean("isGuest");if(typeof value==="boolean")guest=value;} } catch {}
        try {if(typeof PrefsBrowserProxy?.getInstance==="function")browserPrefs=PrefsBrowserProxy.getInstance();} catch {}
        const read=async key=>{
          if(!browserPrefs||typeof browserPrefs.getPref!=="function")return unavailable(key);
          try {
            const row=await bounded(Promise.resolve().then(()=>browserPrefs.getPref(key)),1200,"narrow-signin-policy");
            const api=chrome.settingsPrivate;
            if(!row||typeof row!=="object"||Array.isArray(row)||row.key!==key||api?.PrefType?.BOOLEAN!=="BOOLEAN"||
                row.type!==api.PrefType.BOOLEAN||typeof row.value!=="boolean")return unavailable(key);
            const controlledByPresent=Object.hasOwn(row,"controlledBy"),enforcementPresent=Object.hasOwn(row,"enforcement");
            const controlledNames=["USER_POLICY","DEVICE_POLICY","EXTENSION","OWNER","PRIMARY_USER","PARENT","CHILD_RESTRICTION"];
            const enforcementNames=["ENFORCED","RECOMMENDED","PARENT_SUPERVISED"];
            if(controlledByPresent&&!controlledNames.some(name=>typeof api.ControlledBy?.[name]==="string"&&api.ControlledBy[name]===row.controlledBy)||
                enforcementPresent&&!enforcementNames.some(name=>typeof api.Enforcement?.[name]==="string"&&api.Enforcement[name]===row.enforcement))
              return unavailable(key);
            return {key,observed:true,type:"BOOLEAN",value:row.value,controlledByPresent,
              controlledBy:controlledByPresent?row.controlledBy:null,enforcementPresent,
              enforcement:enforcementPresent?row.enforcement:null,metadataVerified:true,reason:null};
          } catch {return unavailable(key);}
        };
        const [signinAllowed,signinAllowedOnNextStartup]=await Promise.all([
          read("signin.allowed"),read("signin.allowed_on_next_startup")]);
        return {contract:"chromium-settings-signin-policy-156",version:1,isGuest:guest,prefs:{signinAllowed,signinAllowedOnNextStartup}};
      })().catch(()=>({contract:"chromium-settings-signin-policy-156",version:1,isGuest:null,prefs:{}}));
      stage="status-request";
      const statusPromise=proxy.getSyncStatus();
      let accountsTask;
      try {accountsTask=bounded(proxy.getStoredAccounts(),1200,"status-reply").then(value=>({observed:true,value}),()=>({observed:false}));}
      catch {accountsTask=Promise.resolve({observed:false});}
      stage="status-reply";
      const [syncStatus,accounts,prefs,narrowSigninPolicy]=await Promise.all([bounded(statusPromise,6000,"status-reply"),accountsTask,prefsTask,narrowSigninPolicyTask]);
      return {contract:"${CONTRACT}",syncStatus,signinAllowed,accounts,prefs,narrowSigninPolicy};
    } catch(error) {
      const key=Object.hasOwn(failures,error?.snapshotStage)?error.snapshotStage:stage;
      return failed(key);
    }
  };
  try {return await Promise.race([run(),new Promise(resolve=>{deadline=setTimeout(()=>resolve(failed(stage)),8500);})]);}
  finally {clearTimeout(deadline);}
})()`;
const SIGNIN_SCRIPT = `(async () => {
  if (location.protocol !== "chrome:" || location.hostname !== "settings" || location.port || location.search) throw Error("native-page-required");
  const {SyncBrowserProxyImpl, ChromeSigninAccessPoint} = await import("chrome://settings/settings.js");
  if (ChromeSigninAccessPoint.SETTINGS !== 0) throw Error("native-access-point-contract-invalid");
  SyncBrowserProxyImpl.getInstance().startSignIn(ChromeSigninAccessPoint.SETTINGS);
  return {requestSent:true};
})()`;
const PROFILE_PATH_SCRIPT = `(async () => {
  if (location.protocol !== "chrome:" || location.hostname !== "version") throw Error("native-version-page-required");
  const element=document.getElementById("profile_path");
  if (!element) throw Error("native-profile-path-node-missing");
  const read=()=>typeof element.textContent === "string" ? element.textContent.trim() : "";
  if (read()) return read();
  return await new Promise((resolve,reject)=>{
    let done=false,observer,timer;
    const finish=(value,error)=>{if(done)return;done=true;clearTimeout(timer);observer?.disconnect();error?reject(error):resolve(value);};
    observer=new MutationObserver(()=>{const value=read();if(value)finish(value);});
    observer.observe(element,{childList:true,subtree:true,characterData:true});
    timer=setTimeout(()=>finish(null,Error("native-profile-path-timeout")),4000);
    const value=read();if(value)finish(value);
  });
})()`;

function createNativeBrowserAccountReader({ electron, profiles, pagePolicy, onStateChanged = () => {}, beforeSignIn = () => true, settingsEntryURL = SETTINGS_ROOT_URL, controlFactory = null }) {
  if (![SETTINGS_ROOT_URL,ADDRESSES_URL].includes(settingsEntryURL) || (controlFactory!==null && typeof controlFactory!=="function")) throw Error("native-control-entry-contract-invalid");
  const cached = new Map(), pending = new Map(), controls = new Set(), profileOwners=new Map(), nativeOwners=new Map();
  let disposed = false, sequence = 0;
  const normalize = input => require("./rea-browser-account-state.cjs").normalizeNativeBrowserAccount(input);
  const validProfile = value => {
    if (disposed) throw Error("browser-account-reader-closed");
    const profile = profiles.getProfile(value);
    if (!profile || profile.browserKind !== "embedded") throw Error("embedded-profile-required");
    return profile.id;
  };
  function store(id, state) {
    cached.set(id, {state,at:Date.now()});
    try { onStateChanged(id, state); } catch { /* Display notifications do not own the native state. */ }
    return state;
  }
  function source(id, response) {
    return {kind:"people-sync-status",authority:"native-runtime",contract:CONTRACT,profileId:id,profileBound:true,response};
  }
  function unknown(id, code) {
    return normalize({profileId:id,source:source(id,"unavailable"),error:{code},observedAt:new Date().toISOString()});
  }
  function check(contents, id, session) {
    if (disposed || !alive(contents) || contents.session !== session || profiles.profileIdForSession(session) !== id ||
        !profiles.isBrowserSession(session) || !isPeoplePage(contents.getURL())) throw Error("native-profile-page-mismatch");
  }
  function ownedProfile(id,session) {
    const owner=profileOwners.get(id);
    return owner?.session === session && nativeOwners.get(owner.key)?.size === 1 ? owner : null;
  }
  async function readNativeOwner(contents,id,session) {
    if (disposed || !alive(contents) || contents.session !== session || profiles.profileIdForSession(session) !== id ||
        !profiles.isBrowserSession(session) || !isVersionPage(contents.getURL())) throw Error("native-profile-version-mismatch");
    const displayPath=await contents.executeJavaScript(PROFILE_PATH_SCRIPT);
    if (disposed || !alive(contents) || contents.session !== session || !isVersionPage(contents.getURL())) throw Error("native-profile-version-mismatch");
    if (typeof displayPath !== "string" || displayPath.length > 4096 || /[\u0000-\u001f\u007f]/.test(displayPath) || !path.isAbsolute(displayPath)) throw Error("native-profile-owner-unavailable");
    let realPath;
    try {
      realPath=fs.realpathSync.native(displayPath);
      if (!fs.statSync(realPath).isDirectory()) throw Error();
    } catch { throw Error("native-profile-owner-unavailable"); }
    let sessionPath;
    try {
      const value=session.storagePath;
      if (typeof value !== "string" || !path.isAbsolute(value) || value.length>4096 || /[\u0000-\u001f\u007f]/.test(value)) throw Error();
      sessionPath=fs.realpathSync.native(value);
    } catch { throw Error("native-profile-storage-owner-unavailable"); }
    const relative=path.relative(sessionPath,realPath);
    if (relative.startsWith(".."+path.sep) || relative === ".." || path.isAbsolute(relative)) throw Error("native-profile-owner-outside-session");
    const key=createHash("sha256").update("ChatNPD.native-browser-profile-owner.v1\0").update(realPath).digest("hex");
    const previous=profileOwners.get(id);
    if (previous && previous.key !== key) {
      nativeOwners.get(previous.key)?.delete(id);
      if (!nativeOwners.get(previous.key)?.size) nativeOwners.delete(previous.key);
    }
    profileOwners.set(id,{session,key});
    if (!nativeOwners.has(key)) nativeOwners.set(key,new Set());
    const owners=nativeOwners.get(key);owners.add(id);
    if (owners.size !== 1) {
      for (const other of owners) store(other,unknown(other,"native-profile-owner-collision"));
      throw Error("native-profile-owner-collision");
    }
    return key;
  }
  async function readFromContents(profileId, contents) {
    const id = validProfile(profileId), session = contents?.session;
    check(contents, id, session);
    const profileOwner=ownedProfile(id,session);
    if (!profileOwner) throw Error("native-profile-owner-unconfirmed");
    if (typeof contents.executeJavaScript !== "function") throw Error("native-script-bridge-unavailable");
    let timer;
    try {
      const raw = await Promise.race([
        contents.executeJavaScript(SNAPSHOT_SCRIPT),
        new Promise((_resolve,reject) => { timer = setTimeout(() => reject(Error("native-account-read-timeout")),MAX_READ_MS); })]);
      check(contents, id, session);
      if (!raw || raw.contract !== CONTRACT) throw Error("native-response-contract-invalid");
      if (raw.failure) {
        const key=raw.failure.stage;
        if (typeof key!=="string" || !Object.hasOwn(SNAPSHOT_FAILURE_STAGES,key) || raw.failure.code!==SNAPSHOT_FAILURE_STAGES[key]) throw Error("native-response-contract-invalid");
        const error=Error(raw.failure.code);error.nativeSnapshotStage=key;throw error;
      }
      const syncStatus = cleanStatus(raw.syncStatus);
      const storedAccounts = raw.accounts?.observed === true ? cleanAccounts(raw.accounts.value) : undefined;
      const syncPrefs = raw.prefs?.observed === true ? cleanPrefs(raw.prefs.value) : undefined;
      const state=normalize({profileId:id,source:{...source(id,"observed"),
        storedAccountsResponse:storedAccounts ? "observed" : "unavailable",syncPrefsResponse:syncPrefs ? "observed" : "unavailable"},
        syncStatus,signinAllowed:typeof raw.signinAllowed === "boolean" ? raw.signinAllowed : null,
        storedAccounts,syncPrefs,observedAt:new Date().toISOString()});
      state.native.profileOwner={state:"observed",key:profileOwner.key};
      state.narrowSigninPolicy=cleanNarrowSigninPolicy(raw.narrowSigninPolicy);
      state.narrowSigninPolicy.startup=readNarrowSigninStartup(electron);
      return state;
    } finally { clearTimeout(timer); }
  }
  async function run(profileId, {force = false,action = false} = {}) {
    const id = validProfile(profileId), previous = cached.get(id);
    if (!action && !force && previous && Date.now() - previous.at < CACHE_MS) return previous.state;
    if (pending.has(id)) {
      const existing=pending.get(id);
      if (action && !existing.action) return existing.promise.then(()=>run(id,{force:true,action:true}));
      if (!action && existing.action) return existing.promise.then(()=>cached.get(id)?.state ?? unknown(id,"native-account-not-read"));
      return existing.promise;
    }
    const task = {sequence:++sequence,promise:null,action};
    pending.set(id,task);
    task.promise = (async () => {
      let control,lease,stage="initialization";
      try {
        if (!electron.app.isReady()) throw Error("native-browser-not-ready");
        if (!/^156\./.test(process.versions.chrome ?? "")) throw Error("native-browser-contract-version-mismatch");
        if (!controlFactory && typeof electron.WebContentsView !== "function") throw Error("native-control-view-unavailable");
        if (!pagePolicy?.available) throw Error("native-account-page-policy-unavailable");
        lease=pagePolicy.acquire();
        const session = profiles.resolveProfileSession(id);
        if (!session || profiles.profileIdForSession(session) !== id || !profiles.isBrowserSession(session)) throw Error("native-profile-session-mismatch");
        if (controlFactory) {
          control=await controlFactory({electron,profiles,profileId:id});
          if (control?.session!==session || control?.profileId!==id) throw Error("native-control-view-invalid");
          control.id=id;
        } else {
          const view = new electron.WebContentsView({webPreferences:{session,nodeIntegration:false,contextIsolation:true,sandbox:true}});
          control = {view,contents:view.webContents,id,session};
        }
        const contents = control.contents; controls.add(control);
        if (!alive(contents) || contents.session !== session || typeof contents.setWindowOpenHandler !== "function") throw Error("native-control-view-invalid");
        contents.setWindowOpenHandler(() => ({action:"deny"}));
        const navigation=require("./rea-browser-account-navigation.cjs");
        control.accountNavigation=navigation.navigationStats();
        contents.on("will-navigate", (event,url) => navigation.allowControlledNavigation(event,url,target=>isPeoplePage(target)||isVersionPage(target),control.accountNavigation));
        const load=async url=>{
          let timer;
          try { await Promise.race([typeof control.load==="function"?control.load(url):contents.loadURL(url),new Promise((_resolve,reject)=>{
            timer=setTimeout(()=>reject(Error("native-people-page-timeout")),MAX_READ_MS);
          })]); } finally { clearTimeout(timer); }
        };
        stage="version-page";await load(VERSION_URL);
        stage="profile-owner";
        await readNativeOwner(contents,id,session);
        stage=settingsEntryURL===ADDRESSES_URL?"settings-addresses-page":"settings-root-page";await load(settingsEntryURL);
        stage=action?"signin-action":"account-status";
        if (disposed || pending.get(id) !== task) return unknown(id,"native-profile-read-retired");
        if (action) return await requestSignInFromContents(id,contents);
        return store(id,await readFromContents(id,contents));
      } catch (error) {
        const failure=require("./rea-browser-account-failure.cjs").failureIdentity(error);
        const state = unknown(id,failure.code);
        state.error={...state.error,...failure};
        state.native.failurePage=require("./rea-browser-account-failure.cjs").pageFailureState(control?.contents,control?.session,settingsEntryURL);
        state.native.failurePage.accountNavigation=control?.accountNavigation?{...control.accountNavigation}:null;
        state.native.failurePage.guestNavigation=control?.getNavigationState?.()??null;
        state.native.failureStage=stage;
        if (typeof error?.nativeSnapshotStage==="string" && Object.hasOwn(SNAPSHOT_FAILURE_STAGES,error.nativeSnapshotStage)) state.native.snapshotFailureStage=error.nativeSnapshotStage;
        if(["settings-root-page","settings-addresses-page","account-status","signin-action"].includes(stage)){
          const owner=control&&ownedProfile(id,control.session);
          if(owner)state.native.profileOwner={state:"observed",key:owner.key};
        }
        if (!disposed && pending.get(id) === task) store(id,state);
        return action ? {status:"native-signin-unavailable",profileId:id,state,accountConfirmed:false,targetBinding:"not-dispatched"} : state;
      } finally {
        if (control) { controls.delete(control); try { typeof control.dispose==="function"?control.dispose():closeControl(control.contents); } catch { /* Gate and pending cleanup still run when native contents teardown fails. */ } }
        try { lease?.release(); } catch { /* A native page gate release must not corrupt the Profile response. */ }
        if (pending.get(id) === task) pending.delete(id);
      }
    })();
    return task.promise;
  }
  function invalidate(profileId) {
    const id = validProfile(profileId); cached.delete(id); pending.delete(id);
    const owner=profileOwners.get(id);profileOwners.delete(id);
    if (owner) {nativeOwners.get(owner.key)?.delete(id);if (!nativeOwners.get(owner.key)?.size) nativeOwners.delete(owner.key);}
    for (const control of [...controls]) if (control.id === id) {
      controls.delete(control); typeof control.dispose==="function"?control.dispose():closeControl(control.contents);
    }
  }
  function dispose() {
    if (disposed) return;
    disposed = true; cached.clear(); pending.clear();profileOwners.clear();nativeOwners.clear();
    for (const control of controls) typeof control.dispose==="function"?control.dispose():closeControl(control.contents);
    controls.clear();
  }
  async function requestSignInFromContents(profileId,contents) {
    const id=validProfile(profileId),session=contents?.session;
    check(contents,id,session);
    const state=store(id,await readFromContents(id,contents));
    if (beforeSignIn(id) !== true) return {status:"native-signin-blocked",profileId:id,state,
      reason:"native-account-action-target-changed",accountConfirmed:false,targetBinding:"not-dispatched"};
    if (!state.native.observed || !state.account.observed) return {status:"native-signin-blocked",profileId:id,state,
      reason:"native-account-status-required",accountConfirmed:false,targetBinding:"not-dispatched"};
    if (state.signIn.allowed !== true) return {status:"native-signin-blocked",profileId:id,state,
      reason:"native-browser-signin-not-allowed",accountConfirmed:false,targetBinding:"not-dispatched"};
    if (state.account.signedIn === true && state.account.requiresReauthentication !== true) {
      return {status:"native-account-settings-ready",profileId:id,state};
    }
    // The upstream action chooses a native tabbed Browser for this Profile.
    // The caller must keep the actual Dice WebContents when binding the result
    // to an application Tab; a copied Gaia URL is not a signin-flow transfer.
    let timer;
    try {
      const reply=await Promise.race([contents.executeJavaScript(SIGNIN_SCRIPT,true),new Promise((_resolve,reject)=>{
        timer=setTimeout(()=>reject(Error("native-signin-dispatch-unconfirmed")),MAX_READ_MS);
      })]);
      if (reply?.requestSent !== true) throw Error("native-signin-dispatch-unconfirmed");
      return {status:"native-signin-requested",profileId:id,state,
        accountConfirmed:false,targetBinding:"native-profile-browser-not-yet-observed"};
    } catch {
      // A context may close after the native action was already dispatched.
      // Preserve that uncertainty, never retry or expose arbitrary V8 errors.
      return {status:"native-signin-dispatch-unconfirmed",profileId:id,state,
        accountConfirmed:false,targetBinding:"native-profile-browser-not-yet-observed"};
    } finally { clearTimeout(timer); }
  }
  return {read(profileId,options={}) {return run(profileId,{force:options.force===true});},
    requestSignIn(profileId) {return run(profileId,{force:true,action:true});},
    readFromContents,snapshot(profileId) { const id = validProfile(profileId); return cached.get(id)?.state ?? unknown(id,"native-account-not-read"); },
    requestSignInFromContents,invalidate,dispose};
}
module.exports = {createNativeBrowserAccountReader,PEOPLE_URL,SETTINGS_ROOT_URL,ADDRESSES_URL,CONTRACT};
