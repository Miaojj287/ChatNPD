"use strict";

// Pure projection of the 156 People WebUI contract. The caller must establish
// the Session/WebContents -> local profile binding and actual native replies.
// This helper performs no IO, account lookup, token handling or native call.
// Exact upstream source: settings_shared/people_page/sync_browser_proxy.ts,
// tag 156.0.8078.48, SHA256 58f165bf3f2560ffc82d1431efdbd2e40c385d85f5d84cd0fd1caa13a12abf29.
const NATIVE_ACCOUNT_CONTRACT = Object.freeze({
  id:"chromium-settings-people-156",version:"156.0.8078.48",
  sourceSha256:"58f165bf3f2560ffc82d1431efdbd2e40c385d85f5d84cd0fd1caa13a12abf29",
  statusMessage:"SyncSetupGetSyncStatus",statusEvent:"sync-status-changed",
  accountMessage:"SyncSetupGetStoredAccounts",preferencesEvent:"sync-prefs-changed"
});
const SIGNED_IN_STATE = Object.freeze({
  SIGNED_OUT:0,SIGNED_IN:1,SYNCING:2,SIGNED_IN_PAUSED:3,WEB_ONLY_SIGNED_IN:4
});
const CHROME_SIGNIN_ACCESS_POINT = Object.freeze({SETTINGS:0,SETTINGS_YOUR_SAVED_INFO:1});
const STATUS_ACTION = Object.freeze({
  NO_ACTION:"noAction",REAUTHENTICATE:"reauthenticate",UPGRADE_CLIENT:"upgradeClient",
  ENTER_PASSPHRASE:"enterPassphrase",RETRIEVE_TRUSTED_VAULT_KEYS:"retrieveTrustedVaultKeys",
  CONFIRM_SYNC_SETTINGS:"confirmSyncSettings",SHOW_BOOKMARKS_LIMIT_HELP_ARTICLE:"showBookmarksLimitHelpArticle"
});
const ACTIONS = new Set(Object.values(STATUS_ACTION));
const ACCOUNT_STATES = Object.freeze(["signed-out","signed-in","signed-in","signed-in-paused","web-only"]);
const FLAG_KEYS = Object.freeze(["syncSystemEnabled","disabled","managed","hasError",
  "hasPasswordsOnlyError","hasUnrecoverableError","firstSetupInProgress","supervisedUser","syncCookiesSupported"]);
const PREFERENCE_TYPES = Object.freeze(["apps","autofill","bookmarks","cookies","extensions",
  "readingList","passwords","payments","preferences","productComparison","savedTabGroups",
  "tabs","themes","typedUrls","wifiConfigurations"]);
const object = value => value !== null && typeof value === "object" && !Array.isArray(value);
const boolean = value => typeof value === "boolean" ? value : null;
const text = (value,limit = 256) => typeof value === "string" && !/[\u0000-\u001f\u007f]/.test(value)
  ? value.trim().slice(0,limit) || null : null;

function serviceError(value) {
  if (value == null) return null;
  const candidate = typeof value === "string" ? value : value.code;
  const code = typeof candidate === "string" && /^[A-Za-z0-9_-]{1,80}$/.test(candidate) ? candidate : "NATIVE_STATUS_ERROR";
  // Native errors can contain private endpoints or tokens. The UI receives
  // the actual safe code and fixed copy rather than arbitrary service text.
  return {code,message:code === "ERR_INVALID_URL" ? "原生账号状态入口目前不可用。" : "无法读取原生账号与同步状态。"};
}

function projectPreferences(input,accepted) {
  const observed = accepted && input.source.syncPrefsResponse === "observed" && object(input.syncPrefs);
  const prefs = observed ? input.syncPrefs : {};
  return {
    observed,
    syncAllDataTypes:boolean(prefs.syncAllDataTypes),localSyncEnabled:boolean(prefs.localSyncEnabled),
    passphraseRequired:boolean(prefs.passphraseRequired),trustedVaultKeysRequired:boolean(prefs.trustedVaultKeysRequired),
    encryptAllData:boolean(prefs.encryptAllData),
    types:Object.fromEntries(PREFERENCE_TYPES.map(type => [type,{
      registered:boolean(prefs[type+"Registered"]),selected:boolean(prefs[type+"Synced"]),managed:boolean(prefs[type+"Managed"])
    }]))
  };
}

/**
 * Input:
 *   profileId: the application's exact local profile id.
 *   source: {kind:'people-sync-status', authority:'native-runtime',
 *     contract:NATIVE_ACCOUNT_CONTRACT.id, profileId, profileBound:true,
 *     response:'observed'|'unavailable'|'no-response'|'error',
 *     storedAccountsResponse?:'observed', syncPrefsResponse?:'observed',
 *     evidenceId?:string, observedAt?:string}.
 *   syncStatus: the actual getSyncStatus reply; signinAllowed: actual same
 *     profile loadTimeData value (boolean or null).
 *   storedAccounts/syncPrefs: actual same-profile replies/events, optional.
 *   error: failed status-read error, or null. A failed read suppresses cached
 *     values. Action failures belong to the caller's separate action state.
 *
 * No caller-supplied import, Drive, OIDC, website account or transfer proof is
 * accepted as browser identity, native sync service or completed data sync.
 */
function normalizeNativeBrowserAccount(input = {}) {
  if (!object(input)) input = {};
  const source = object(input.source) ? input.source : {};
  const profileId = text(input.profileId),sourceProfileId = text(source.profileId);
  const error = serviceError(input.error ?? input.serviceError);
  let nativeState = "unknown",reason = "native-source-missing";
  const bound = source.kind === "people-sync-status" && source.authority === "native-runtime" &&
    source.contract === NATIVE_ACCOUNT_CONTRACT.id && source.profileBound === true &&
    profileId !== null && input.profileId === profileId && source.profileId === input.profileId;
  let accepted = false;
  if (!bound) {
    nativeState = "source-rejected";
    reason = !profileId || !sourceProfileId ? "profile-binding-missing" : sourceProfileId !== profileId
      ? "profile-mismatch" : "native-provenance-unconfirmed";
  } else if (error) {
    nativeState = error.code === "ERR_INVALID_URL" ? "unavailable" : "error";
    reason = "native-status-read-failed";
  } else if (source.response === "observed" && object(input.syncStatus)) {
    nativeState = "observed";reason = null;accepted = true;
  } else if (["unavailable","no-response","error"].includes(source.response)) {
    nativeState = source.response;reason = "native-status-not-observed";
  } else {
    nativeState = "no-response";reason = "native-status-reply-missing";
  }
  const status = accepted ? input.syncStatus : {};
  const flags = Object.fromEntries(FLAG_KEYS.map(key => [key,boolean(status[key])]));
  const numericState = Number.isSafeInteger(status.signedInState) ? status.signedInState : null;
  const knownAccountState = numericState !== null && Object.hasOwn(ACCOUNT_STATES,numericState);
  const accountState = knownAccountState ? ACCOUNT_STATES[numericState] : "unknown";
  const hasBrowserIdentity = knownAccountState && [SIGNED_IN_STATE.SIGNED_IN,SIGNED_IN_STATE.SYNCING,SIGNED_IN_STATE.SIGNED_IN_PAUSED].includes(numericState);
  const username = hasBrowserIdentity ? text(status.signedInUsername) : null;
  const action = ACTIONS.has(status.statusAction) ? status.statusAction : null;
  const preferences = projectPreferences({...input,source},accepted);
  const issues = [];
  if (accepted && numericState !== null && !knownAccountState) issues.push("unmapped-signed-in-state");
  if (flags.managed === true && flags.disabled === false || flags.hasPasswordsOnlyError === true && flags.hasError === false ||
      flags.syncSystemEnabled === false && (flags.disabled === false || flags.managed === true || flags.firstSetupInProgress === true))
    issues.push("conflicting-native-sync-flags");

  // Stored accounts include secondary accounts. Never pick the first row,
  // infer a browser identity from a cookie jar, or promote WEB_ONLY_SIGNED_IN.
  let name = null,email = null;
  if (hasBrowserIdentity && accepted && source.storedAccountsResponse === "observed" && Array.isArray(input.storedAccounts)) {
    const primary = input.storedAccounts.filter(account => object(account) && account.isPrimaryAccount === true);
    if (primary.length === 1) {
      const primaryEmail = text(primary[0].email);
      if (primaryEmail && (!username || primaryEmail.toLocaleLowerCase("en-US") === username.toLocaleLowerCase("en-US"))) {
        email = primaryEmail;name = text(primary[0].fullName);
      } else if (primaryEmail && username) issues.push("primary-account-mismatch");
    } else if (primary.length > 1) issues.push("ambiguous-primary-account");
  }
  const requiresReauthentication = numericState === SIGNED_IN_STATE.SIGNED_IN_PAUSED ? true :
    hasBrowserIdentity && flags.hasError === true && action === STATUS_ACTION.REAUTHENTICATE ? true :
    hasBrowserIdentity && (flags.hasError === false || action !== null && action !== STATUS_ACTION.REAUTHENTICATE) ? false : null;
  let syncState = "unknown";
  if (accepted && !issues.includes("conflicting-native-sync-flags")) {
    if (flags.syncSystemEnabled === false) syncState = "unavailable";
    else if (flags.managed === true) syncState = "policy-disabled";
    else if (flags.disabled === true) syncState = "disabled";
    else if (flags.hasError === true || flags.hasUnrecoverableError === true ||
      preferences.passphraseRequired === true || preferences.trustedVaultKeysRequired === true) syncState = "attention";
    else if (flags.firstSetupInProgress === true) syncState = "setup";
    else if (preferences.localSyncEnabled === true && flags.syncSystemEnabled === true && flags.disabled === false &&
      flags.managed === false && flags.hasError === false && flags.hasUnrecoverableError === false &&
      flags.firstSetupInProgress === false) syncState = "local-only";
    else if (knownAccountState && numericState !== SIGNED_IN_STATE.SYNCING) syncState = "not-enabled";
    else if (numericState === SIGNED_IN_STATE.SYNCING && flags.syncSystemEnabled === true && flags.disabled === false &&
      flags.managed === false && flags.hasError === false && flags.hasUnrecoverableError === false &&
      flags.firstSetupInProgress === false && action === STATUS_ACTION.NO_ACTION) syncState = "enabled";
  }
  const signinAllowed = accepted ? boolean(input.signinAllowed) : null;
  return {
    schemaVersion:1,contractId:NATIVE_ACCOUNT_CONTRACT.id,profileId,
    observedAt:text(input.observedAt ?? source.observedAt,64),
    native:{state:nativeState,observed:accepted,reason,source:{
      kind:text(source.kind,80),authority:text(source.authority,80),contract:text(source.contract,80),
      profileId:sourceProfileId,profileBound:source.profileBound === true,evidenceId:text(source.evidenceId,256)
    }},
    account:{state:accountState,observed:knownAccountState,nativeSignedInState:numericState,
      signedIn:knownAccountState ? hasBrowserIdentity : null,requiresReauthentication,
      username,name,email,identityObserved:hasBrowserIdentity && (username !== null || email !== null)},
    signIn:{allowed:signinAllowed,state:signinAllowed === true ? "allowed" : signinAllowed === false ? "disabled" : "unknown"},
    sync:{state:syncState,observed:accepted,flags,statusAction:action,reportedText:text(status.statusText,1024),preferences,
      // SyncStatus.SYNCING expresses native identity/sync consent. The People
      // handler also folds a paused sync identity into it and exposes hasError.
      // Neither this enum nor SyncPrefs selections proves datatype transfer.
      dataTransferState:"not-observed",dataTransferVerified:null,cloudAuthorizationState:"not-observed"},
    error,issues
  };
}

module.exports = {NATIVE_ACCOUNT_CONTRACT,SIGNED_IN_STATE,CHROME_SIGNIN_ACCESS_POINT,STATUS_ACTION,normalizeNativeBrowserAccount};
