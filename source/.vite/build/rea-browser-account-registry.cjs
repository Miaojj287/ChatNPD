"use strict";

// Chromium 156 ChromeUrlsHandler::GetUrls returns the real WebUIConfigMap for
// this BrowserContext. Settings is not one of its synthetic legacy URLs.
const URL = "chrome://chrome-urls/";
const SCRIPT = `(async () => {
  if (location.protocol !== "chrome:" || location.hostname !== "chrome-urls" || location.pathname !== "/") throw Error("native-registry-page-required");
  const {browserProxyFactory} = await import("./chrome_urls.mojom-webui.js");
  const {urlsData} = await browserProxyFactory.getInstance().handler.getUrls();
  if (!urlsData || !Array.isArray(urlsData.webuiUrls) || urlsData.webuiUrls.length > 2048) throw Error("native-registry-contract-invalid");
  const rows = urlsData.webuiUrls.filter(row => row && (row.url === "chrome://settings/" || row.url === "chrome://settings"));
  if (rows.length > 1) throw Error("native-registry-settings-ambiguous");
  const row = rows[0];
  if (row && (typeof row.enabled !== "boolean" || typeof row.internal !== "boolean")) throw Error("native-registry-contract-invalid");
  return {contract:"chromium-webui-config-map-156",settings:{registered:rows.length === 1,enabled:row ? row.enabled : null,internal:row ? row.internal : null}};
})()`;
const alive = value => value && typeof value.isDestroyed === "function" && !value.isDestroyed();

async function readNativeAccountRegistry({electron,profiles,pagePolicy,profileId}) {
  const profile = profiles.getProfile(profileId);
  if (!profile || profile.browserKind !== "embedded") throw Error("embedded-profile-required");
  const id = profile.id;
  let lease,view,contents,timer,stage="initialization";
  const result = {schema:"ChatNPDNativeAccountRegistry.v1",profileId:id,status:"unavailable",contract:"chromium-webui-config-map-156",
    scope:"same-session-native-webui-config-settings-only",accountStateRead:false,signInDispatched:false,settingsNavigation:false};
  const gateBefore=pagePolicy?.state?.();
  try {
    if (!electron.app.isReady() || !/^156\./.test(process.versions.chrome ?? "")) throw Error("native-registry-runtime-unavailable");
    if (!pagePolicy?.available) throw Error("native-account-page-policy-unavailable");
    const session = profiles.resolveProfileSession(id);
    if (!session || profiles.profileIdForSession(session)!==id || !profiles.isBrowserSession(session)) throw Error("native-profile-session-mismatch");
    lease = pagePolicy.acquire();
    view = new electron.WebContentsView({webPreferences:{session,sandbox:true,nodeIntegration:false,contextIsolation:true}});
    contents=view.webContents;
    const type=typeof contents.getType === "function" ? contents.getType() : null;
    result.contentsType=typeof type === "string" && /^[a-z-]{1,40}$/.test(type) ? type : null;
    if (!alive(contents) || contents.session!==session) throw Error("native-registry-contents-invalid");
    contents.setWindowOpenHandler(()=>({action:"deny"}));
    const navigation=require("./rea-browser-account-navigation.cjs"),stats=navigation.navigationStats();
    contents.on("will-navigate",(event,url)=>navigation.allowControlledNavigation(event,url,target=>target===URL,stats));
    const bounded = promise => Promise.race([promise,new Promise((_resolve,reject)=>{timer=setTimeout(()=>reject(Error("native-registry-timeout")),8000);})]).finally(()=>clearTimeout(timer));
    stage="registry-page";
    await bounded(contents.loadURL(URL));
    if (!alive(contents) || contents.session!==session || contents.getURL()!==URL) throw Error("native-registry-contents-mismatch");
    stage="registry-contract";
    const raw=await bounded(contents.executeJavaScript(SCRIPT));
    if (!alive(contents) || contents.session!==session || contents.getURL()!==URL || profiles.profileIdForSession(session)!==id) throw Error("native-registry-contents-mismatch");
    if (raw?.contract!==result.contract || typeof raw.settings?.registered!=="boolean" ||
        (raw.settings.enabled!==null && typeof raw.settings.enabled!=="boolean") ||
        (raw.settings.internal!==null && typeof raw.settings.internal!=="boolean")) throw Error("native-registry-contract-invalid");
    Object.assign(result,{status:"observed",settings:raw.settings,sameSession:true});
    return result;
  } catch(error) {
    const allowed=new Set(["native-registry-runtime-unavailable","native-account-page-policy-unavailable","native-profile-session-mismatch",
      "native-registry-contents-invalid","native-registry-timeout","native-registry-contents-mismatch","native-registry-contract-invalid"]);
    const nativeCode=error?.code ?? String(error?.message??"").match(/\bERR_(?:INVALID_URL|BLOCKED_BY_CLIENT|ACCESS_DENIED|ABORTED|FAILED)\b/)?.[0];
    const code=allowed.has(error?.message)?error.message:
      ["ERR_INVALID_URL","ERR_BLOCKED_BY_CLIENT","ERR_ACCESS_DENIED","ERR_ABORTED","ERR_FAILED"].includes(nativeCode)?nativeCode:"native-registry-unavailable";
    Object.assign(result,{failureStage:stage,error:{code}});
    return result;
  } finally {
    clearTimeout(timer);
    try {if(alive(contents))contents.close({waitForBeforeUnload:false});} catch {result.cleanup="contents-close-unconfirmed";}
    try {lease?.release();} catch {result.cleanup="gate-release-unconfirmed";}
    const gateAfter=pagePolicy?.state?.();
    result.pageGate={before:gateBefore ?? null,after:gateAfter ?? null};
    if (!result.cleanup) result.cleanup=contents ? (alive(contents)?"owned-contents-close-requested-and-lease-released":"owned-contents-destroyed-and-lease-released") : "no-contents-created-lease-released";
    result.ownedContentsDestroyed=contents ? !alive(contents) : null;
    view=null;
  }
}

module.exports={readNativeAccountRegistry};
