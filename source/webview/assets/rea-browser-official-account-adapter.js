// Candidate only. Root copies this independent adapter with its exact public
// call sites when the actual official Chrome main-process hooks are integrated.
const ACCOUNT_SCHEMA = "ChatNPDOfficialChromeAccountState.v1";
const SOURCE = "official-chrome-runtime";
const ID = /^(?:default|[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12})$/;
const HASH = /^[0-9a-f]{64}$/;
const VERSION = /^Chrome\/\d+(?:\.\d+){1,4}$/;
const PENDING = new Set(["dispatching","awaiting-user","verification-pending","awaiting-native-confirmation"]);
const ACCOUNT_STATES = new Set(["unknown","signed-out","signed-in","paused","web-only"]);
const SYNC_STATES = new Set(["unknown","on","off","setup-required","error"]);
const plain = value => value != null && typeof value === "object" && !Array.isArray(value);
const safeText = (value,max=500) => typeof value === "string" && value.length <= max && !/[\u0000-\u001f\u007f]/.test(value) ? value.trim() : "";

function projectView(value,profileId) {
  if(!plain(value) || !ID.test(profileId ?? "") || value.schema !== ACCOUNT_SCHEMA || value.source !== SOURCE || value.profileId !== profileId)
    return null;
  const nativeBindingObserved = Number.isSafeInteger(value.engineGeneration) && value.engineGeneration > 0 &&
    HASH.test(value.nativeProfileOwnerKey ?? "") && VERSION.test(value.actualBrowserVersion ?? "");
  const readable = nativeBindingObserved && value.available === true && value.stale !== true;
  const accountState = readable && ACCOUNT_STATES.has(value.account?.state) ? value.account.state : "unknown";
  const syncState = readable && SYNC_STATES.has(value.sync?.state) ? value.sync.state : "unknown";
  const nativeFlow = plain(value.nativeFlow) ? value.nativeFlow : {};
  const pending = PENDING.has(nativeFlow.phase) || nativeFlow.requiresUserConfirmation === true;
  const requestSent = nativeFlow.requestSent === true || value.requestSent === true;
  const authenticationCompleted = readable && accountState === "signed-in" && value.account?.primaryIdentityCoherent === true && value.entryAction !== "reauthenticate";
  const nativeWindowRequired = pending && nativeFlow.originalNativeWindowRequired === true;
  let entryAction = "read",loginLabel = "Google 账号…";
  if(pending) {
    entryAction = "continue";
    loginLabel = authenticationCompleted ? "继续确认 Google 账号" : "继续 Google 登录";
  }else if(readable) {
    if(value.entryAction === "reauthenticate" || accountState === "paused") {
      entryAction = "reauthenticate";loginLabel = "重新登录 Google 账号";
    }else if(value.entryAction === "manage" && accountState === "signed-in") {
      entryAction = "manage";loginLabel = "管理 Google 账号";
    }else if(["signed-out","web-only"].includes(accountState)) {
      entryAction = "sign-in";loginLabel = "登录 Google 账号";
    }
  }
  // A managed signed-in account may remain manageable while new sign-in is
  // disabled. Pending native confirmation must remain reachable as well.
  const loginRestricted = readable && !pending && entryAction !== "manage" &&
    (value.flags?.signinAllowed === false || value.flags?.signinAllowedOnNextStartup === false);
  const identityObserved = readable && ["signed-in","paused"].includes(accountState) && value.account?.primaryIdentityCoherent === true;
  const identityNote = identityObserved ? [safeText(value.account?.displayName,128),safeText(value.account?.email,320)].filter(Boolean).join(" · ") : "";
  let syncNote;
  if(pending && nativeWindowRequired) syncNote = authenticationCompleted ?
    "Google 浏览器登录已确认，请在此资料的 Chrome 原生窗口完成剩余确认。" :
    "请在此资料的 Chrome 原生窗口继续 Google 登录。";
  else if(!readable) syncNote = value.stale === true ? "Google 账号状态需刷新。" :
    safeText(value.reason) || "Google 浏览器账号与同步状态尚未确认。";
  else if(syncState === "on") syncNote = "Chrome 同步已开启（密码、通行密钥、历史由 Chrome 同步）。";
  else if(syncState === "off") syncNote = "已登录 Chrome，同步未开启；可在“管理 Google 账号”中开启。";
  else if(syncState === "setup-required") syncNote = "Google 同步设置待确认。";
  else if(syncState === "error") {
    switch(value.sync?.nativeReason) {
      case "reauthenticate": syncNote = "Google 同步需要重新登录。";break;
      case "enter-passphrase": syncNote = "Google 同步需要确认加密口令。";break;
      case "retrieve-trusted-vault-keys": syncNote = "Google 同步需要恢复加密密钥。";break;
      case "upgrade-client": syncNote = "Google 同步需要更新 Chrome。";break;
      case "confirm-sync-settings": syncNote = "Google 同步设置需要确认。";break;
      default: syncNote = value.sync?.hasPasswordsOnlyError === true ? "Chrome 报告了密码同步错误。" : "Chrome 报告了需要处理的同步错误。";
    }
  }else syncNote = "Google 原生同步状态尚未确认。";
  return Object.freeze({schema:"ChatNPDOfficialChromeAccountView.v1",source:SOURCE,profileId,
    nativeBindingObserved,available:readable,stale:value.stale === true,accountState,syncState,
    entryAction,loginLabel,loginRestricted,identityNote,syncNote,pending,requestSent,
    authenticationCompleted,nativeWindowRequired,
    // Flags/preferences describe native selection only. Current source 98af
    // deliberately carries no password, passkey or cloud transfer proof.
    cloudDataTransferVerified:false,passwordsVerified:false,passkeysVerified:false,historyVerified:false});
}

export function officialChromeAccountView(profile) {
  // This named field is filled by a validated main-only service snapshot. Do
  // not read/convert the old Owl nativeAccountState or renderer website data.
  return projectView(profile?.officialChromeAccountState,profile?.id);
}

export function officialChromeAccountReceipt(opened,profileId) {
  const view = projectView(opened,profileId);
  if(!view)return null;
  let notice="",error="";
  if(view.pending) {
    notice=view.nativeWindowRequired ? view.authenticationCompleted ?
      "Google 浏览器登录已确认，请在此资料的 Chrome 原生窗口完成剩余确认。" :
      "请在此资料的 Chrome 原生窗口继续 Google 登录。" :
      view.requestSent ? "Google 登录请求已发出，确认界面的显示仍待核对。" : "Google 账号操作正在进行。";
    if(opened.handled === false) error="Google 账号操作状态尚未确认，请查看此资料的原生确认窗口。";
  }else if(opened.handled === false || opened.available !== true) {
    error=safeText(opened.reason) || "此资料的 Google 账号操作暂未完成。";
  }else if(view.authenticationCompleted) {
    notice=view.entryAction === "manage" || opened.entryAction === "manage" ?
      "此资料的 Google 账号设置已就绪。" : "已登录 Google 账号。";
  }else if(view.requestSent) notice="Google 登录请求已发出，登录结果尚未确认。";
  else notice=view.syncNote;
  return Object.freeze({view,notice,error});
}
