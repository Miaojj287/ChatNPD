// Candidate for the actual mainIntegration DTOs. A profile's preferred engine
// never chooses a running Tab, and an opened view never proves authentication.
import {officialChromeAccountView} from "./rea-browser-official-account-adapter.js";

const ACTIONS=new Set(["sign-in","reauthenticate","manage","continue"]);
const STATUSES=new Set(["chrome-account-page-ready","chrome-native-window-handoff","chrome-page-ready","chrome-operation-pending"]);
const PURPOSES=new Set(["browse","people","sync","signin"]);
const token=value=>typeof value==="string" && value.length>0 && value.length<=512 && !/[\u0000-\u0020\u007f]/.test(value);
const routeValid=value=>token(value?.conversationId)&&token(value?.browserTabId);
const sameRoute=(a,b)=>routeValid(a)&&routeValid(b)&&a.conversationId===b.conversationId&&a.browserTabId===b.browserTabId;
const unavailableNote=reason=>reason==="account-state-unavailable" ? "Google 账号状态暂不可用，请稍后刷新。" :
  reason==="native-window-presentation-unverified" ? "这套资料的 Chrome 窗口尚未确认显示，请稍后刷新。" :
  reason==="native-signin-not-dispatched" ? "Google 登录请求尚未确认，请查看账号状态。" : "暂时无法打开 Google 账号页。";

export function googleEntryState(profile) {
  const value=profile?.googleEntry;
  if(value?.schema!=="ChatNPDGoogleEntry.v1" || !["embedded","official-chrome"].includes(value.entryBackendKind) ||
    typeof value.entryAvailable!=="boolean" || !ACTIONS.has(value.action))return null;
  return {entryBackendKind:value.entryBackendKind,entryAvailable:value.entryAvailable,
    canConnectOfficialChrome:value.canConnectOfficialChrome===true,needsOfficialChoice:value.needsOfficialChoice===true,
    action:value.action,nativePolicyState:["allowed","disabled","unknown"].includes(value.nativePolicyState)?value.nativePolicyState:"unknown"};
}

export function googleEntryLabel(profile) {
  const entry=googleEntryState(profile);
  if(entry?.entryBackendKind!=="official-chrome")return null;
  const actual=officialChromeAccountView(profile);
  if(actual?.available || actual?.pending)return actual.loginLabel;
  switch(entry.action) {
    case "reauthenticate": return "重新登录 Google 账号";
    case "manage": return "管理 Google 账号";
    case "continue": return "继续 Google 登录";
    default: return "登录 Google 账号";
  }
}

export function googleEntryIdentity(profile) {
  const entry=googleEntryState(profile);
  return entry?.entryBackendKind==="official-chrome" ? officialChromeAccountView(profile)?.identityNote ?? "" : null;
}

export function googleEntrySyncNote(profile) {
  const entry=googleEntryState(profile);
  if(entry?.entryBackendKind!=="official-chrome")return null;
  const actual=officialChromeAccountView(profile);
  if(actual?.available && actual.syncState==="on")return "同步已开启：Chrome 同步密码、通行密钥和历史。";
  if(actual?.available && actual.syncState==="off")return "同步未开启。";
  if(actual?.available && actual.syncState==="setup-required")return "请完成同步设置。";
  if(actual?.available && actual.syncState==="error")return "同步需要处理，请查看账号页。";
  if(actual?.available && actual.accountState==="signed-in" && !actual.pending)return "同步状态尚未确认。";
  return actual?.pending ? "Google 登录正在 Chrome 窗口中进行。" :
    "登录 Chrome 后，此资料由 Chrome 同步密码、通行密钥和历史；ChatNPD 网页中的网站请在网页内登录，按资料保留。";
}

export function chromeGoogleOpenedReceipt(opened,{profileId,route,snapshot}={}) {
  // Native allowed sign-in keeps its original receipt and display fields.
  // This adapter only handles the independently selected official backend.
  if(opened?.schema!=="ChatNPDChromeOpened.v1" || opened.backendKind==="embedded")return null;
  if(opened.backendKind!=="official-chrome" || opened.profileId!==profileId || !routeValid(opened.route) ||
    route && !sameRoute(route,opened.route) || !STATUSES.has(opened.status) || !PURPOSES.has(opened.surfacePurpose) ||
    !sameRoute(snapshot?.tabRoute,opened.route) || (snapshot?.selectedTabProfileId??snapshot?.selectedProfileId)!==profileId)
    return {error:"Google 账号页的资料或标签归属尚未确认。",notice:"",route:null};
  // Main emits this status only after exact owned-profile window presentation.
  // It does not establish a particular sign-in target or successful login.
  if(opened.status==="chrome-native-window-handoff")return opened.handled===true && opened.needsNativeWindow===true ?
    {error:"",notice:opened.surfacePurpose==="sync" || opened.surfacePurpose==="people" ?
      "已在这套资料的 Chrome 窗口打开 Google 账号设置，可管理同步、密码和通行密钥；回到 ChatNPD 即收起。" :
      "已打开这套资料的 Chrome 登录窗口（用于 Chrome 账号与同步）。完成或关闭后回到 ChatNPD，当前网页保持不变。",route:opened.route} :
    {error:unavailableNote("native-window-presentation-unverified"),notice:"",route:opened.route};
  if(opened.handled!==true)return {error:unavailableNote(opened.reason),notice:"",route:opened.route};
  if(opened.status==="chrome-account-page-ready" && opened.surfacePurpose==="sync" && opened.needsNativeWindow===true)
    return {error:"",notice:"请在这套资料的 Chrome 窗口中完成账号或同步确认。",route:opened.route};
  if(opened.status==="chrome-operation-pending")return {error:"",notice:"Google 账号操作正在进行。",route:opened.route};
  // A main account/page descriptor selects a manual view. Account status and
  // positive-frame readiness come from their independent actual contracts.
  return {error:"",notice:opened.status==="chrome-account-page-ready" ? "正在打开 Google 账号页。" : "正在打开网页。",route:opened.route};
}
