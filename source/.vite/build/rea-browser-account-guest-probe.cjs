"use strict";

const fs=require("node:fs"),path=require("node:path"),{createHash}=require("node:crypto");
const {createNativeAccountGuest}=require("./rea-browser-account-guest.cjs");
const OWNER_SCRIPT=`(async()=>{
  if(location.protocol!=="chrome:" || location.hostname!=="version")throw Error("native-version-page-required");
  const element=document.getElementById("profile_path");if(!element)throw Error("native-profile-path-node-missing");
  const read=()=>element.textContent?.trim()??"";if(read())return read();
  return await new Promise((resolve,reject)=>{
    let observer,timer,done=false;const finish=(value,error)=>{if(done)return;done=true;clearTimeout(timer);observer?.disconnect();error?reject(Error(error)):resolve(value);};
    observer=new MutationObserver(()=>{const value=read();if(value)finish(value);});observer.observe(element,{childList:true,subtree:true,characterData:true});
    timer=setTimeout(()=>finish(null,"native-profile-path-timeout"),4000);const value=read();if(value)finish(value);
  });
})()`;

async function readNativeAccountGuestProbe({electron,profiles,pagePolicy,profileId,expectedOwnerKey=null}) {
  const result={schema:"ChatNPDNativeAccountGuestProbe.v1",profileId,status:"unavailable",scope:"owned-dom-guest-version-owner-and-settings-admission",
    originalManagerRoute:false,accountStateRead:false,signInDispatched:false,websiteNavigation:false};
  let control,lease,stage="initialization",timer;
  const gateBefore=pagePolicy.state();
  try {
    if(!electron.app.isReady() || !/^156\./.test(process.versions.chrome??"") || !pagePolicy.available)throw Error("native-guest-runtime-unavailable");
    lease=pagePolicy.acquire();
    stage="guest-attach";control=await createNativeAccountGuest({electron,profiles,profileId});
    result.contentsType=control.contents.getType();result.sameSession=control.contents.session===control.session;result.instanceIdObserved=control.instanceId>0;
    stage="version-page";await control.load("chrome://version/");
    stage="profile-owner";
    let displayPath;
    try {displayPath=await Promise.race([control.contents.executeJavaScript(OWNER_SCRIPT),new Promise((_resolve,reject)=>{timer=setTimeout(()=>reject(Error("native-profile-path-timeout")),5000);})]);}
    finally {clearTimeout(timer);}
    if(control.contents.isDestroyed() || control.contents.session!==control.session || control.contents.getURL()!=="chrome://version/" ||
      typeof displayPath!=="string" || displayPath.length>4096 || /[\u0000-\u001f\u007f]/.test(displayPath) || !path.isAbsolute(displayPath))throw Error("native-profile-owner-unavailable");
    const realPath=fs.realpathSync.native(displayPath),storagePath=control.session.storagePath;
    if(!fs.statSync(realPath).isDirectory() || typeof storagePath!=="string" || !path.isAbsolute(storagePath))throw Error("native-profile-owner-unavailable");
    const relative=path.relative(fs.realpathSync.native(storagePath),realPath);
    if(relative===".." || relative.startsWith(".."+path.sep) || path.isAbsolute(relative))throw Error("native-profile-owner-outside-session");
    const key=createHash("sha256").update("ChatNPD.native-browser-profile-owner.v1\0").update(realPath).digest("hex");
    result.profileOwner={state:"observed",key,previousOwnerMatched:typeof expectedOwnerKey==="string"?key===expectedOwnerKey:null};
    if(expectedOwnerKey && key!==expectedOwnerKey)throw Error("native-profile-owner-changed");
    stage="settings-root-page";await control.load("chrome://settings/");
    result.status="observed";result.settingsAdmitted=true;
    return result;
  } catch(error) {
    const code=String(error?.code??error?.message??"").match(/\bERR_(?:INVALID_URL|BLOCKED_BY_CLIENT|ACCESS_DENIED|ABORTED|FAILED)\b/)?.[0] ??
      (/^native-[a-z-]{1,100}$/.test(error?.message??"")?error.message:"native-account-guest-unavailable");
    result.failureStage=stage;result.error={code};result.settingsAdmitted=stage==="settings-root-page"?false:null;
    return result;
  } finally {
    clearTimeout(timer);
    try {result.cleanup=control?.dispose()??{ownerDestroyed:null,guestDestroyed:null};} catch {result.cleanup={state:"close-unconfirmed"};}
    try {lease?.release();} catch {result.gateRelease="unconfirmed";}
    result.pageGate={before:gateBefore,after:pagePolicy.state()};
  }
}

module.exports={readNativeAccountGuestProbe};
