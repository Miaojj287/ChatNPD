"use strict";

// Candidate main-only bridge. Root supplies the existing application-window
// ownership and current-route/idle checks before registering it publicly.
const CHANNEL="chatnpd:chrome-page";
const FRAME_CHANNEL="chatnpd:chrome-page-frame";
const STATE_CHANNEL="chatnpd:chrome-page-state";
const alive=value=>value&&typeof value.isDestroyed==="function"&&!value.isDestroyed();
const object=value=>value&&typeof value==="object"&&!Array.isArray(value);
const message=operation=>({mount:"浏览器画面未能连接。",resize:"浏览器画面尺寸未能更新。",input:"当前网页未能接收输入。",
  ackFrame:"浏览器画面尚未就绪。",releaseInput:"浏览器输入结束状态尚未确认。",detach:"浏览器画面解除状态尚未确认。"})[operation]??"浏览器画面操作无效。";
function installChromeViewBridge({electron,backend,resolveOwner,authorizeRoute}) {
  if(typeof electron?.ipcMain?.handle!=="function"||!backend||typeof resolveOwner!=="function"||typeof authorizeRoute!=="function")
    throw Error("Chrome 画面必须通过现有应用窗口和标签权限服务连接");
  const bindings=new Map(),ownerListeners=new Map();let disposed=false;
  function safeBinding(request) {
    if(!object(request))throw Error("浏览器画面归属无效");
    const value={};
    for(const key of ["viewToken","route","profileId","mountId","engineGeneration","targetGeneration","mountGeneration","viewportGeneration","documentGeneration"])
      if(Object.prototype.hasOwnProperty.call(request,key))value[key]=request[key];
    return value;
  }
  function tracked(request,owner) {
    const binding=bindings.get(request?.viewToken);
    if(!binding||binding.owner!==owner)throw Error("浏览器画面不属于此窗口");
    return binding;
  }
  async function detachOwned(binding,value=binding.value) {
    if(binding.cleanupPromise)return binding.cleanupPromise;binding.detaching=true;
    binding.cleanupPromise=Promise.resolve().then(()=>backend.detach(value,binding.owner)).then(result=>{
      if(result?.detached===true&&result.inputReleased===true&&(!Object.prototype.hasOwnProperty.call(result,"closed")||result.closed===true)&&bindings.get(value.viewToken)===binding)bindings.delete(value.viewToken);
      return result;
    });const task=binding.cleanupPromise;
    try{return await task;}finally{if(binding.cleanupPromise===task)binding.cleanupPromise=null;}
  }
  function observeOwner(owner) {
    if(ownerListeners.has(owner))return;
    const destroyed=()=>{
      const listeners=ownerListeners.get(owner);
      if(listeners) {
        owner.removeListener("closed",listeners.closed);
        owner.webContents?.removeListener("destroyed",listeners.contentsDestroyed);
        owner.webContents?.removeListener("render-process-gone",listeners.processGone);
      }
      ownerListeners.delete(owner);
      for(const [token,binding] of [...bindings])if(binding.owner===owner) {
        binding.ownerEnded=true;
        Promise.resolve().then(()=>detachOwned(binding)).catch(()=>{});
      }
    };
    owner.once("closed",destroyed);
    owner.webContents.once("destroyed",destroyed);
    owner.webContents.on("render-process-gone",destroyed);
    ownerListeners.set(owner,{closed:destroyed,contentsDestroyed:destroyed,processGone:destroyed});
  }
  electron.ipcMain.handle(CHANNEL,async(event,request)=>{
    const op=request?.op;
    if(disposed||!object(request)||!["mount","resize","input","ackFrame","releaseInput","detach"].includes(op))throw Error(message(op));
    let owner;
    try{
      owner=resolveOwner(event);
      if(!alive(owner)||!alive(owner.webContents))throw Error("浏览器窗口已关闭");
      if(op==="mount") {
        if(authorizeRoute(owner,request.route,request.profileId,"mount")!==true)throw Error("此窗口未拥有当前浏览器标签");
        const value=await backend.mount({route:request.route,profileId:request.profileId,mountId:request.mountId,viewport:request.viewport},owner);
        // The source document can disappear while Chrome prepares a view.
        let stillOwned=false;
        try {stillOwned=!disposed&&alive(owner)&&alive(owner.webContents)&&resolveOwner(event)===owner&&authorizeRoute(owner,request.route,request.profileId,"mount")===true;} catch {}
        const binding={owner,value};bindings.set(value.viewToken,binding);
        if(!stillOwned) {binding.ownerEnded=true;await detachOwned(binding).catch(()=>{});throw Error("浏览器窗口已关闭");}
        observeOwner(owner);return value;
      }
      const binding=tracked(request,owner),value=safeBinding(request);
      if(binding.detaching&&op!=="detach"&&op!=="releaseInput")throw Error("浏览器画面仍在解除");
      if(op!=="detach"&&op!=="releaseInput"&&authorizeRoute(owner,binding.value.route,binding.value.profileId,op)!==true)
        throw Error("当前浏览器标签正在移交或操作");
      if(op==="resize") {
        const result=await backend.resize({...value,viewport:request.viewport},owner);
        if(bindings.get(value.viewToken)!==binding||binding.detaching||!alive(owner)||!alive(owner.webContents)) {
          await detachOwned(binding,result).catch(()=>{});throw Error("浏览器画面已解除");
        }
        binding.value=result;return result;
      }
      if(op==="releaseInput")return await backend.releaseInputForView(value,owner);
      if(op==="input")return await backend.input({...value,frameSequence:request.frameSequence,event:request.event},owner);
      if(op==="ackFrame")return await backend.ackFrame({...value,frameSequence:request.frameSequence},owner);
      return await detachOwned(binding,value);
    }catch(error){
      // Protocol and URL exception messages are not copied into renderer IPC.
      const code=typeof error?.code==="string"&&/^chrome_[a-z0-9_]{1,120}$/.test(error.code)?error.code:"chrome_page_operation_failed";
      throw Object.assign(Error(message(op)),{code});
    }
  });
  function frame(owner,value) {
    if(disposed||!alive(owner)||!alive(owner.webContents))return;
    const binding=bindings.get(value?.viewToken);
    if(!binding||binding.owner!==owner||binding.detaching||binding.ownerEnded)return;
    try {owner.webContents.send(FRAME_CHANNEL,value);} catch {}
  }
  function state(owner,value) {
    if(disposed||!alive(owner)||!alive(owner.webContents))return;
    let permitted=false;
    try {permitted=authorizeRoute(owner,value?.route,value?.profileId,"state")===true;} catch {}
    if(permitted)try {owner.webContents.send(STATE_CHANNEL,value);} catch {}
  }
  async function dispose() {
    disposed=true;electron.ipcMain.removeHandler(CHANNEL);
    for(const [owner,listeners] of ownerListeners) {
      owner.removeListener("closed",listeners.closed);
      owner.webContents?.removeListener("destroyed",listeners.contentsDestroyed);
      owner.webContents?.removeListener("render-process-gone",listeners.processGone);
    }
    ownerListeners.clear();
    const owned=[...bindings.values()];
    await Promise.allSettled(owned.map(binding=>detachOwned(binding)));
    return {disposed:bindings.size===0,retainedViews:bindings.size};
  }
  return {frame,state,dispose};
}
module.exports={installChromeViewBridge,CHANNEL,FRAME_CHANNEL,STATE_CHANNEL};
