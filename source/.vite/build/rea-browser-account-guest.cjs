"use strict";

// Original Ai/DQe/kQe use a DOM guest, not a standalone WebContentsView. This
// private owner uses the same guest creation/security contract. It does not
// register a user tab or pretend to be an original Settings route.
const alive=value=>value && typeof value.isDestroyed==="function" && !value.isDestroyed();
const INTERNAL_URLS=new Set(["chrome://version/","chrome://settings/","chrome://settings/addresses"]);
const MARKER="about:blank#chatnpd-account-guest";
const TIMEOUT=8000;

async function createNativeAccountGuest({electron,profiles,profileId}) {
  const profile=profiles.getProfile(profileId),session=profiles.resolveProfileSession(profileId);
  if(profile?.browserKind!=="embedded" || profiles.profileIdForSession(session)!==profile.id || !profiles.isBrowserSession(session)) throw Error("native-guest-profile-mismatch");
  const partition=require("./rea-browser-profiles-runtime.cjs").partitionForSession(session);
  if(typeof partition!=="string" || !partition.startsWith("persist:")) throw Error("native-guest-partition-unavailable");
  let owner,contents,instanceId,closed=false,attachAttempted=false,resolveAttach,rejectAttach,timer;
  const deadline=Date.now()+TIMEOUT;
  const navigation=require("./rea-browser-account-navigation.cjs"),stats=navigation.navigationStats();
  async function beforeDeadline(operation) {
    const remaining=deadline-Date.now();if(remaining<=0)throw Error("native-guest-attach-timeout");
    let timeout;
    try {return await Promise.race([operation(),new Promise((_resolve,reject)=>{timeout=setTimeout(()=>reject(Error("native-guest-attach-timeout")),remaining);})]);}
    finally {clearTimeout(timeout);}
  }
  const attached=new Promise((resolve,reject)=>{resolveAttach=resolve;rejectAttach=reject;});
  // Attach failures may occur while loading the owned host; keep its rejection
  // handled until the sequential load reaches the attach await.
  attached.catch(()=>{});
  const finishFailure=code=>rejectAttach(Error(code));
  function dispose() {
    if(closed)return;
    closed=true;clearTimeout(timer);
    let guestCloseRequested=false;
    if(alive(contents)) {
      try {contents.close({waitForBeforeUnload:false});guestCloseRequested=true;} catch { /* Still close this private owner; report native guest state below. */ }
    }
    if(alive(owner)) {
      owner.webContents.removeListener("will-attach-webview",willAttach);
      owner.webContents.removeListener("did-attach-webview",didAttach);
      owner.destroy();
    }
    return {ownerDestroyed:owner ? !alive(owner) : null,guestDestroyed:contents ? !alive(contents) : null,guestCloseRequested};
  }
  function willAttach(event,preferences,params) {
    if(closed || attachAttempted || params.partition!==partition || params.src!==MARKER || !Number.isInteger(Number(params.instanceId)) || Number(params.instanceId)<=0) {
      event.preventDefault();finishFailure("native-guest-attach-contract-invalid");return;
    }
    attachAttempted=true;instanceId=Number(params.instanceId);
    params.partition=partition;preferences.session=session;
    delete preferences.preload;delete params.disablewebsecurity;delete params.webpreferences;delete params.allowpopups;
    Object.assign(preferences,{sandbox:true,devTools:true,nodeIntegration:false,nodeIntegrationInSubFrames:false,
      nodeIntegrationInWorker:false,contextIsolation:true,webSecurity:true,allowRunningInsecureContent:false,
      webviewTag:false,plugins:false,disablePopups:true,transparent:false});
  }
  function didAttach(_event,guest) {
    if(closed || contents || !attachAttempted || !alive(guest) || guest.session!==session || Number(guest.viewInstanceId)!==instanceId || guest.getType?.()!=="webview") {
      if(alive(guest))guest.close({waitForBeforeUnload:false});finishFailure("native-guest-owner-contract-invalid");return;
    }
    contents=guest;
    contents.setWindowOpenHandler(()=>({action:"deny"}));
    contents.on("will-navigate",(event,url)=>navigation.allowControlledNavigation(event,url,target=>target===MARKER || INTERNAL_URLS.has(target),stats));
    contents.once("dom-ready",()=>{clearTimeout(timer);resolveAttach(guest);});
    contents.once("did-fail-load",()=>finishFailure("native-guest-initial-load-failed"));
  }
  try {
    owner=new electron.BrowserWindow({show:false,width:800,height:600,webPreferences:{sandbox:true,nodeIntegration:false,
      nodeIntegrationInSubFrames:false,nodeIntegrationInWorker:false,contextIsolation:true,webSecurity:true,
      allowRunningInsecureContent:false,webviewTag:true,plugins:false}});
    owner.webContents.setWindowOpenHandler(()=>({action:"deny"}));
    owner.webContents.on("will-attach-webview",willAttach);
    owner.webContents.on("did-attach-webview",didAttach);
    owner.once("closed",()=>finishFailure("native-guest-host-closed"));
    timer=setTimeout(()=>finishFailure("native-guest-attach-timeout"),Math.max(1,deadline-Date.now()));
    await beforeDeadline(()=>owner.loadURL("data:text/html;charset=utf-8,"+encodeURIComponent("<!doctype html><html><head><meta charset=\"utf-8\"></head><body><div id=\"account-host\"></div></body></html>")));
    if(!alive(owner) || closed)throw Error("native-guest-host-closed");
    await beforeDeadline(()=>owner.webContents.executeJavaScript(`(() => {
      if(location.protocol!=="data:")throw Error("owned-guest-host-required");
      const host=document.getElementById("account-host");if(!host || host.children.length)throw Error("owned-guest-host-invalid");
      const guest=document.createElement("webview");guest.setAttribute("partition",${JSON.stringify(partition)});
      guest.setAttribute("src",${JSON.stringify(MARKER)});guest.style.width="800px";guest.style.height="600px";host.appendChild(guest);
      return true;
    })()`));
    await attached;
    if(!alive(contents) || closed || contents.session!==session)throw Error("native-guest-owner-contract-invalid");
    return {owner,contents,session,profileId:profile.id,instanceId,dispose,getNavigationState:()=>({...stats}),
      async load(url) {
        if(!INTERNAL_URLS.has(url) || closed || !alive(contents) || contents.session!==session || profiles.profileIdForSession(session)!==profile.id)throw Error("native-guest-navigation-contract-invalid");
        let timeout;
        try {await Promise.race([contents.loadURL(url),new Promise((_resolve,reject)=>{timeout=setTimeout(()=>reject(Error("native-guest-navigation-timeout")),TIMEOUT);})]);}
        finally {clearTimeout(timeout);}
        if(!alive(contents) || contents.session!==session || profiles.profileIdForSession(session)!==profile.id)throw Error("native-guest-navigation-contract-invalid");
        const actual=contents.getURL();
        const settingsPage=require("./rea-browser-account-settings-page.cjs").isTrustedNativeSettingsPage;
        // Inputs remain the fixed internal allowlist. Native Settings may replace
        // its route during load; that does not change the account Profile.
        if(actual!==url && !(settingsPage(url) && settingsPage(actual)))throw Error("native-guest-navigation-contract-invalid");
      }};
  } catch(error) {dispose();throw error;}
}

module.exports={createNativeAccountGuest};
