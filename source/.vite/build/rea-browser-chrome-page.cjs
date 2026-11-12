"use strict";

// The selected Chrome backend owns actual documents and persistent profiles.
// Native Tab services depend on the engine's verified native Browser membership;
// page frames alone never establish password, history or WebAuthn support.
// No renderer receives a pipe, debugger endpoint or an arbitrary CDP method.
const {randomUUID} = require("node:crypto");
const {browserUrl} = require("./rea-browser-chrome-engine.cjs");
const MAX_FRAME_BYTES = 8 * 1024 * 1024;
const MAX_INPUT_TEXT = 65536;
const MAX_RECENT_FRAMES = 8;
const object = value => value && typeof value === "object" && !Array.isArray(value);
const own = (value,key) => Object.prototype.hasOwnProperty.call(value,key);
const validString = (value,max=512) => typeof value === "string" && value.length > 0 && value.length <= max && !/[\u0000-\u001f\u007f]/.test(value);
const fault = (code,message) => Object.assign(Error(message),{code});
function routeValue(value) {
  if (!object(value) || !validString(value.conversationId) || !validString(value.browserTabId))
    throw fault("chrome_page_route_invalid","浏览器标签归属无效");
  return Object.freeze({conversationId:value.conversationId,browserTabId:value.browserTabId});
}
const routeKey = route => JSON.stringify([route.conversationId,route.browserTabId]);
function controlURL(value) {
  if (value==="about:blank") return value;
  if (typeof value!=="string" || value.length>16384 || /[\u0000-\u001f\u007f]/.test(value)) throw fault("chrome_page_control_url_invalid","账号控制页地址无效");
  let url;try {url=new URL(value);}catch {throw fault("chrome_page_control_url_invalid","账号控制页地址无效");}
  if (url.username||url.password) throw fault("chrome_page_control_url_invalid","账号控制页地址无效");
  if (url.protocol==="chrome:" && !url.port && !url.search && new Set(["settings","signin","chrome-signin","sync-confirmation","signin-error","profile-customization"]).has(url.hostname)) return url.href;
  if (url.protocol==="https:" && url.hostname==="accounts.google.com") return url.href;
  throw fault("chrome_page_control_url_invalid","账号页已离开其控制流程");
}
const pageURL=(page,value)=>page.role==="account-control"?controlURL(value):browserUrl(value);
function borrowedControl(value,profileId) {
  if (!object(value) || value.backendKind!=="official-chrome" || value.role!=="account-control" || value.sourceSchema!=="ChatNPDOfficialChromeAccountState.v1" || value.profileId!==profileId || value.ownsEngineLease!==false || value.lifecycleOwner!=="chrome-account-service" || typeof value.releasePresentation!=="function" || typeof value.lease?.targetInfo!=="function" || typeof value.lease?.sendCommand!=="function" || !object(value.target)) throw fault("chrome_page_control_owner_invalid","账号页显示归属尚未就绪");
  const actual=value.lease.targetInfo(value.target.targetId);
  if (actual.profileId!==profileId || actual.engineGeneration!==value.engineGeneration || actual.targetGeneration!==value.target.targetGeneration || actual.nativeProfileOwnerKey!==value.nativeProfileOwnerKey || actual.sessionAttached!==true || !["account-control","native-account-control"].includes(actual.role)) throw fault("chrome_page_control_owner_invalid","账号页连接归属已变化");
  return {lease:value.lease,target:actual,holder:value};
}

function viewportValue(value) {
  if (!object(value) || !Number.isInteger(value.width) || !Number.isInteger(value.height) ||
      value.width < 32 || value.height < 32 || value.width > 8192 || value.height > 8192 ||
      !Number.isFinite(value.deviceScaleFactor) || value.deviceScaleFactor < .5 || value.deviceScaleFactor > 4)
    throw fault("chrome_page_viewport_invalid","浏览器画面尺寸无效");
  return Object.freeze({width:value.width,height:value.height,deviceScaleFactor:value.deviceScaleFactor});
}
function joinedSignal(signals) {
  const controller=new AbortController(),bindings=[],selected=signals.filter(Boolean);
  for(const signal of selected)if(typeof signal.aborted!=="boolean" || typeof signal.addEventListener!=="function" || typeof signal.removeEventListener!=="function")
    throw fault("chrome_page_signal_invalid","浏览器取消参数无效");
  for(const signal of selected) {
    if(signal.aborted){controller.abort();break;}
    const listener=()=>controller.abort();signal.addEventListener("abort",listener,{once:true});bindings.push([signal,listener]);
  }
  return {signal:controller.signal,dispose(){for(const [signal,listener] of bindings)signal.removeEventListener("abort",listener);}};
}
function modifiers(value) {
  if(!Number.isInteger(value) || value<0 || value>15)throw fault("chrome_page_input_invalid","浏览器按键状态无效");
  return value;
}
function inputCommand(event,viewport) {
  if(object(event) && own(event,"kind")) {
    if(event.kind==="mouse")event={...event,action:event.type,type:"mouse"};
    else if(event.kind==="wheel")event={...event,action:"mouseWheel",type:"mouse"};
    else if(event.kind==="key")event={...event,action:event.type,type:"key"};
    else if(event.kind==="text")event={...event,type:"text"};
    else if(event.kind==="ime") {
      if(event.phase==="end")event={type:"text",text:event.text};
      else if(event.phase==="cancel")event={type:"composition",text:"",selectionStart:0,selectionEnd:0};
      else if(["start","update"].includes(event.phase))event={...event,type:"composition"};
      else throw fault("chrome_page_input_invalid","浏览器输入法阶段无效");
    }else throw fault("chrome_page_input_invalid","浏览器输入类型无效");
  }
  if(!object(event) || !validString(event.type,32))throw fault("chrome_page_input_invalid","浏览器输入无效");
  if(event.type==="mouse") {
    if(!["mousePressed","mouseReleased","mouseMoved","mouseWheel"].includes(event.action) ||
        !Number.isFinite(event.x) || !Number.isFinite(event.y) || event.x<0 || event.y<0 || event.x>viewport.width || event.y>viewport.height)
      throw fault("chrome_page_input_invalid","浏览器鼠标位置无效");
    const params={type:event.action,x:event.x,y:event.y,modifiers:modifiers(event.modifiers??0)};
    if(event.button!=null){if(!["none","left","middle","right","back","forward"].includes(event.button))throw fault("chrome_page_input_invalid","浏览器鼠标按键无效");params.button=event.button;}
    if(event.buttons!=null){if(!Number.isInteger(event.buttons)||event.buttons<0||event.buttons>31)throw fault("chrome_page_input_invalid","浏览器鼠标按键无效");params.buttons=event.buttons;}
    if(event.clickCount!=null){if(!Number.isInteger(event.clickCount)||event.clickCount<0||event.clickCount>3)throw fault("chrome_page_input_invalid","浏览器点击次数无效");params.clickCount=event.clickCount;}
    if(event.action==="mouseWheel") {
      if(!Number.isFinite(event.deltaX)||!Number.isFinite(event.deltaY)||Math.abs(event.deltaX)>32768||Math.abs(event.deltaY)>32768)
        throw fault("chrome_page_input_invalid","浏览器滚动距离无效");
      params.deltaX=event.deltaX;params.deltaY=event.deltaY;
    }
    return {method:"Input.dispatchMouseEvent",params};
  }
  if(event.type==="key") {
    if(!["rawKeyDown","keyDown","keyUp","char"].includes(event.action))throw fault("chrome_page_input_invalid","浏览器按键事件无效");
    const params={type:event.action,modifiers:modifiers(event.modifiers??0)};
    for(const key of ["key","code","text","unmodifiedText"])if(own(event,key)) {
      const value=event[key];
      if(typeof value!=="string"||value.length>(key.includes("Text")||key==="text"?4096:128)||value.includes("\0"))
        throw fault("chrome_page_input_invalid","浏览器按键内容无效");
      params[key]=value;
    }
    for(const key of ["windowsVirtualKeyCode","nativeVirtualKeyCode"])if(own(event,key)) {
      if(!Number.isInteger(event[key])||event[key]<0||event[key]>65535)throw fault("chrome_page_input_invalid","浏览器按键编码无效");params[key]=event[key];
    }
    if(own(event,"autoRepeat")){if(typeof event.autoRepeat!=="boolean")throw fault("chrome_page_input_invalid","浏览器重复按键状态无效");params.autoRepeat=event.autoRepeat;}
    if(own(event,"location")){if(!Number.isInteger(event.location)||event.location<0||event.location>3)throw fault("chrome_page_input_invalid","浏览器按键位置无效");params.location=event.location;}
    return {method:"Input.dispatchKeyEvent",params};
  }
  if(event.type==="text") {
    if(typeof event.text!=="string"||event.text.length>MAX_INPUT_TEXT||event.text.includes("\0"))throw fault("chrome_page_input_invalid","浏览器文本输入无效");
    return {method:"Input.insertText",params:{text:event.text}};
  }
  if(event.type==="composition") {
    if(typeof event.text!=="string"||event.text.length>MAX_INPUT_TEXT||event.text.includes("\0")||
        !Number.isInteger(event.selectionStart)||!Number.isInteger(event.selectionEnd)||event.selectionStart<0||
        event.selectionEnd<event.selectionStart||event.selectionEnd>event.text.length)
      throw fault("chrome_page_input_invalid","浏览器输入法内容无效");
    return {method:"Input.imeSetComposition",params:{text:event.text,selectionStart:event.selectionStart,selectionEnd:event.selectionEnd}};
  }
  throw fault("chrome_page_input_invalid","此浏览器输入暂不可用");
}

function createChromePageBackend({engineService,assertRoute,onState=()=>{},onFrame=()=>{},onClosed=()=>{},onDownload=()=>{}}) {
  if(typeof engineService?.acquireProfile!=="function"||typeof engineService?.onEvent!=="function"||typeof assertRoute!=="function")throw fault("chrome_page_backend_invalid","浏览器页面服务尚未连接");
  const pages=new Map(),pending=new Map(),views=new Map(),viewRetirements=new Map(),lifetime=new AbortController();let disposed=false;
  function current(page) {
    if(disposed||page.closed||pages.get(page.key)!==page)throw fault("chrome_page_closed","浏览器标签已关闭");
    if(assertRoute(page.route,page.profileId)!==true)throw fault("chrome_page_profile_changed","此标签的浏览器资料已变化");
    const target=page.lease.targetInfo(page.target.targetId);
    if(target.engineGeneration!==page.target.engineGeneration||target.targetGeneration!==page.target.targetGeneration||
        target.nativeProfileOwnerKey!==page.lease.nativeProfileOwnerKey)throw fault("chrome_page_owner_changed","浏览器页面归属已变化");
    return page;
  }
  function state(page) {
    return {backendKind:"official-chrome",route:page.route,profileId:page.profileId,engineGeneration:page.target.engineGeneration,
      targetGeneration:page.target.targetGeneration,documentGeneration:page.documentGeneration,url:page.url,title:page.title,
      loading:page.loading,error:page.error,closed:page.closed,role:page.role};
  }
  function notify(callback,...args) {
    try{const result=callback(...args);if(result?.catch)result.catch(()=>{});}catch{/* Consumers cannot interrupt owned target cleanup. */}
  }
  function publish(page) {
    const value=state(page);notify(onState,value);
    for(const listener of page.iabStateListeners??[])notify(listener,value);
  }
  function ordinary(page) {
    current(page);
    if(page.role!=="page"||page.ownsEngineLease!==true||page.target.role!=="page")
      throw fault("chrome_page_iab_control_rejected","账号控制页不属于网页工具");
    return page;
  }
  function getPhysicalCdpBinding({route}) {
    const page=ordinary(pageFor(route)),native=page.lease.getCdpBinding(page.target.targetId);
    if(native.targetGeneration!==page.target.targetGeneration||native.profileId!==page.profileId||native.nativeProfileOwnerKey!==page.lease.nativeProfileOwnerKey)
      throw fault("chrome_page_owner_changed","网页工具的原生归属已变化");
    page.lastPhysicalCdpBinding=Object.freeze({...native,route:page.route,role:"page",documentGeneration:page.documentGeneration,
      committedUrl:typeof page.committedUrl==="string"?page.committedUrl:null,frameId:page.mainFrameId??null,loaderId:page.mainLoaderId??null});
    return page.lastPhysicalCdpBinding;
  }
  function getCdpBinding({route}) {
    const page=ordinary(pageFor(route)),native=getPhysicalCdpBinding({route});
    browserUrl(page.committedUrl);
    if(!validString(page.mainFrameId,512)||!validString(page.mainLoaderId,512))throw fault("chrome_page_iab_document_unknown","实际主网页文档尚未确认");
    if(native.targetGeneration!==page.target.targetGeneration||native.profileId!==page.profileId||native.nativeProfileOwnerKey!==page.lease.nativeProfileOwnerKey)
      throw fault("chrome_page_owner_changed","网页工具的原生归属已变化");
    page.lastCdpBinding=Object.freeze({...native,route:page.route,role:"page",documentGeneration:page.documentGeneration,
      committedUrl:page.committedUrl,frameId:page.mainFrameId,loaderId:page.mainLoaderId});
    return page.lastCdpBinding;
  }
  function sameCdpBinding(left,right,{document=true}={}) {
    return left?.backendKind==="official-chrome"&&left.role==="page"&&right?.role==="page"&&
      routeKey(routeValue(left.route))===routeKey(routeValue(right.route))&&
      ["profileId","engineGeneration","targetGeneration","nativeProfileOwnerKey","targetId","rootSessionId"].every(key=>left[key]===right[key])&&
      (!document||left.documentGeneration===right.documentGeneration);
  }
  function subscribeOwnedPageClosed(expected,callback) {
    const page=ordinary(pageFor(expected?.route));
    if(typeof callback!=="function"||!sameCdpBinding(expected,getCdpBinding({route:page.route})))
      throw fault("chrome_page_owner_changed","网页关闭订阅归属无效");
    const listener=notice=>{if(sameCdpBinding(expected,notice.binding,{document:false}))notify(callback,notice);};
    page.iabCloseListeners.add(listener);let removed=false;
    return ()=>{if(!removed){removed=true;page.iabCloseListeners.delete(listener);}};
  }
  function notifyOwnedPageClosed(page,reason,nativeClosed) {
    if(page.role!=="page"||page.iabClosedNotified||!page.lastCdpBinding)return;
    page.iabClosedNotified=true;
    const binding=Object.freeze({...page.lastCdpBinding,documentGeneration:page.documentGeneration});
    const notice=Object.freeze({binding,rootClosed:true,reason,nativeClosed});
    for(const callback of [...page.iabCloseListeners])notify(callback,notice);
    page.iabCloseListeners.clear();
  }
  function resolveRelatedSession({route},selection) {
    const page=ordinary(pageFor(route));
    return Object.freeze({...page.lease.resolveRelatedSession(page.target.targetId,selection),route:page.route,documentGeneration:page.documentGeneration,role:"page"});
  }
  async function readRelatedSession({route},selection,options={}) {
    const page=ordinary(pageFor(route)),source=await page.lease.readRelatedSession(page.target.targetId,selection,options);
    ordinary(page);return Object.freeze({...source,route:page.route,documentGeneration:page.documentGeneration,role:"page"});
  }
  function observeRootFrame(page,frame) {
    if(!object(frame)||!validString(frame.id,512)||typeof frame.url!=="string")throw fault("chrome_page_iab_document_unknown","实际主网页文档尚未确认");
    const loader=typeof frame.loaderId==="string"?frame.loaderId:null;
    const changed=page.mainLoaderId!=null&&(page.mainLoaderId!==loader||page.mainFrameId!==frame.id);
    page.mainFrameId=frame.id;page.mainLoaderId=loader;page.committedUrl=frame.url;
    if(changed){page.documentGeneration++;page.knownFrames.clear();page.drawnFrame=null;page.latestFrame=null;page.heldKeys.clear();page.heldButtons.clear();page.composing=false;}
    return changed;
  }
  async function readCdpBinding({route,signal,timeoutMs=5000}) {
    const page=ordinary(pageFor(route)),tree=await send(page,"Page.getFrameTree",{},{signal,timeoutMs});
    ordinary(page);observeRootFrame(page,tree.frameTree?.frame);return getCdpBinding({route});
  }
  function resolveEventSource({route},event) {
    const page=ordinary(pageFor(route)),source=page.lease.resolveEventSource(page.target.targetId,event);
    return source?Object.freeze({...source,route:page.route,documentGeneration:page.documentGeneration,role:"page"}):null;
  }
  function subscribeState({route},callback) {
    const page=ordinary(pageFor(route));if(typeof callback!=="function")throw fault("chrome_page_listener_invalid","网页状态订阅无效");
    page.iabStateListeners.add(callback);return ()=>page.iabStateListeners.delete(callback);
  }
  function subscribeCdp({route},callback) {
    const page=ordinary(pageFor(route));if(typeof callback!=="function")throw fault("chrome_page_listener_invalid","网页事件订阅无效");
    const release=page.lease.subscribeTarget(page.target.targetId,callback,{includeDescendants:true});
    const off=()=>{if(page.iabSubscriptions.delete(off))release();};page.iabSubscriptions.add(off);return off;
  }
  async function installIabNavigationPolicy({route,owner,validateUrl}) {
    const page=ordinary(pageFor(route));
    if(typeof owner!=="symbol"||typeof validateUrl!=="function")throw fault("chrome_page_policy_invalid","网页工具导航授权无效");
    if(page.iabPolicy?.owner===owner&&!page.iabPolicy.closed){page.iabPolicy.validateUrl=validateUrl;return {installed:true};}
    if(page.iabPolicy)await releaseIabNavigationPolicy({route,owner:page.iabPolicy.owner});
    const policy={owner,validateUrl,closed:false,pending:new Set(),off:null};page.iabPolicy=policy;
    policy.off=page.lease.subscribeTarget(page.target.targetId,event=>{
      if(event.method!=="Fetch.requestPaused"||!validString(event.params?.requestId,512))return;
      const params=event.params,requestId=params.requestId;let allowed=false;
      try{ordinary(page);allowed=!policy.closed&&page.iabPolicy===policy&&policy.validateUrl(params.request?.url)===true;}catch{}
      const promise=page.lease.sendCommand(page.target.targetId,allowed?"Fetch.continueRequest":"Fetch.failRequest",
        allowed?{requestId}:{requestId,errorReason:"BlockedByClient"},{timeoutMs:5000}).catch(()=>{});
      policy.pending.add(promise);promise.finally(()=>policy.pending.delete(promise)).catch(()=>{});
    },{includeDescendants:false});
    try{await send(page,"Fetch.enable",{patterns:[{resourceType:"Document",requestStage:"Request"}]},{timeoutMs:5000});return {installed:true};}
    catch(error){policy.closed=true;policy.off();if(page.iabPolicy===policy)page.iabPolicy=null;throw error;}
  }
  async function releaseIabNavigationPolicy({route,owner}) {
    const page=pages.get(routeKey(routeValue(route))),policy=page?.iabPolicy;
    if(!policy||policy.owner!==owner)return {released:true,alreadyReleased:true};
    policy.closed=true;policy.off?.();await Promise.allSettled([...policy.pending]);
    await page.lease.sendCommand(page.target.targetId,"Fetch.disable",{},{timeoutMs:5000});
    if(page.iabPolicy===policy)page.iabPolicy=null;return {released:true};
  }
  async function send(page,method,params={},options={}) {
    current(page);const joined=joinedSignal([lifetime.signal,page.controller.signal,options.signal]);
    try{return await page.lease.sendCommand(page.target.targetId,method,params,{...options,signal:joined.signal});}
    finally{joined.dispose();}
  }
  function documentChanged(page,frame) {
    observeRootFrame(page,frame);let reachable=false;
    try{page.url=pageURL(page,frame.url);reachable=true;}catch{
      try{page.url=pageURL(page,frame.unreachableUrl);}catch{}
    }
    page.error=reachable?null:{code:"chrome_page_navigation_failed"};page.loading=reachable;publish(page);
  }
  function binding(page) {
    const view=page.view;
    return {viewToken:view.token,route:page.route,profileId:page.profileId,mountId:view.mountId,
      engineGeneration:page.target.engineGeneration,targetGeneration:page.target.targetGeneration,mountGeneration:page.mountGeneration,
      viewportGeneration:page.viewportGeneration,documentGeneration:page.documentGeneration,viewport:page.viewport};
  }
  function retirementFor(input,owner) {
    const retired=object(input)&&viewRetirements.get(input.viewToken);if(!retired)return null;
    const saved=retired.binding;
    if(retired.owner!==owner||["profileId","mountId","engineGeneration","targetGeneration","mountGeneration"].some(key=>input[key]!==saved[key])||routeKey(routeValue(input.route))!==routeKey(routeValue(saved.route)))
      throw fault("chrome_page_view_changed","浏览器画面清理归属已变化");
    return retired;
  }
  function rememberRetirement(page) {
    if(!page.view)return null;const token=page.view.token;
    const value={page,owner:page.view.owner,binding:binding(page),result:null,promise:null};
    viewRetirements.set(token,value);page.pendingViewRetirement=token;return value;
  }
  function completeRetirement(page,result) {
    for(const value of viewRetirements.values())if(value.page===page){value.result=Object.freeze({...result});value.page=null;}
    page.pendingViewRetirement=null;
    if(viewRetirements.size>2048)for(const [token,value]of viewRetirements){if(value.result)viewRetirements.delete(token);if(viewRetirements.size<=2048)break;}
  }
  function viewFor(input,owner,{frame=false,immutable=false}={}) {
    const page=object(input)&&views.get(input.viewToken);
    if(!page){const retired=immutable?retirementFor(input,owner):null;if(retired?.page)return retired.page;throw fault("chrome_page_view_closed","浏览器画面已解除");}
    if(!immutable)current(page);const view=page.view;
    if(!immutable&&page.pendingViewRetirement)throw fault("chrome_page_view_closed","浏览器画面仍在解除");
    if(!view || view.owner!==owner||input.profileId!==page.profileId||input.mountId!==view.mountId||
        input.engineGeneration!==page.target.engineGeneration||input.targetGeneration!==page.target.targetGeneration||
        input.mountGeneration!==page.mountGeneration||!immutable&&input.viewportGeneration!==page.viewportGeneration||
        routeKey(routeValue(input.route))!==page.key)throw fault("chrome_page_view_changed","浏览器画面归属已变化");
    if(frame&&(input.documentGeneration!==page.documentGeneration||!Number.isSafeInteger(input.frameSequence)||
        !page.knownFrames.has(input.frameSequence)))throw fault("chrome_page_frame_stale","网页已更新，请在新画面中操作");
    return page;
  }
  function emitFrame(page,data,metadata,format="jpeg") {
    if(!page.view||page.resizing||page.closed||typeof data!=="string"||data.length>Math.ceil(MAX_FRAME_BYTES*4/3)||!/^[A-Za-z0-9+/]*={0,2}$/.test(data))return;
    try{current(page);}catch{return;}
    page.latestFrame={data,metadata,format,documentGeneration:page.documentGeneration,viewportGeneration:page.viewportGeneration};
    const sequence=++page.frameSequence,snapshot=binding(page);
    page.knownFrames.set(sequence,{documentGeneration:page.documentGeneration,viewportGeneration:page.viewportGeneration});
    while(page.knownFrames.size>MAX_RECENT_FRAMES)page.knownFrames.delete(page.knownFrames.keys().next().value);
    const safeMetadata={};
    for(const key of ["offsetTop","pageScaleFactor","deviceWidth","deviceHeight","scrollOffsetX","scrollOffsetY"])
      if(Number.isFinite(metadata?.[key]))safeMetadata[key]=metadata[key];
    const frame={schemaVersion:1,...snapshot,sequence,format,data,metadata:safeMetadata,
      sourceRect:{x:0,y:0,width:page.viewport.width,height:page.viewport.height}};
    try{const result=onFrame(page.view.owner,frame);if(result?.catch)result.catch(()=>{});}catch{/* A detached view cannot stop Chrome's stream. */}
  }
  async function title(page) {
    const generation=page.documentGeneration;
    try{
      const result=await send(page,"Runtime.evaluate",{expression:"String(document.title).slice(0,1024)",returnByValue:true},{timeoutMs:3000});
      if(result.exceptionDetails||typeof result.result?.value!=="string")return;
      current(page);if(page.documentGeneration!==generation)return;page.title=result.result.value;publish(page);
    }catch{/* Navigation can replace a context while its title is read. */}
  }
  function pageEvent(page,event) {
    const {method,params={}}=event;
    if(method==="Target.targetDestroyed") {
      if(params.targetId===page.target.targetId) {
        // This subscription belongs to the captured target/generation. Once
        // Chrome destroys it there is no remaining input or screencast to stop.
        page.nativeTargetDestroyedObserved=true;
        page.heldKeys.clear();page.heldButtons.clear();page.cleanupCommands?.clear();page.composing=false;page.streaming=false;
        void retire(page,"native-target-closed",false).then(result=>{
          if(!result.closed&&pages.get(page.key)===page)return retire(page,"native-target-closed",false);
        }).catch(()=>{});
      }
      return;
    }
    if(page.closed)return;
    if(method==="Page.screencastFrame") {
      // Always acknowledge the real Chrome frame; application paint acknowledgements
      // are separately used to reject input based on an old document or viewport.
      if(Number.isInteger(params.sessionId))void page.lease.sendCommand(page.target.targetId,"Page.screencastFrameAck",{sessionId:params.sessionId},{timeoutMs:3000}).catch(()=>{});
      const meta=params.metadata;
      if(meta?.offsetTop===0&&meta.deviceWidth===page.viewport?.width&&meta.deviceHeight===page.viewport?.height)emitFrame(page,params.data,meta);
      return;
    }
    if(method==="Target.detachedFromTarget") {
      if(params.sessionId===page.target.sessionId)void retire(page,"native-session-detached",true).catch(()=>{});
      return;
    }
    if(method==="Page.frameNavigated") {
      const value=params.frame;if(!value)return;
      page.frameIds.add(value.id);
      if(!value.parentId){page.frameIds=new Set([value.id]);documentChanged(page,value);}
    }else if(method==="Page.navigatedWithinDocument"&&params.frameId===page.mainFrameId) {
      page.committedUrl=params.url;try{page.url=browserUrl(params.url);}catch{}publish(page);
    }else if(method==="Page.frameStartedLoading"&&params.frameId===page.mainFrameId) {
      page.loading=true;publish(page);
    }else if(method==="Page.frameStoppedLoading"&&params.frameId===page.mainFrameId||method==="Page.loadEventFired") {
      page.loading=false;publish(page);void title(page);
    }else if(method==="Page.frameDetached")page.frameIds.delete(params.frameId);
  }
  function browserEvent(page,event) {
    try{current(page);}catch{return;}
    const params=event.params??{},owner={route:page.route,profileId:page.profileId,engineGeneration:page.target.engineGeneration,
      nativeProfileOwnerKey:page.lease.nativeProfileOwnerKey,targetGeneration:page.target.targetGeneration};
    if(event.method==="Browser.downloadWillBegin"&&page.frameIds.has(params.frameId)&&validString(params.guid)) {
      const value={guid:params.guid,frameId:params.frameId};
      for(const key of ["url","suggestedFilename"])if(typeof params[key]==="string"&&params[key].length<=16384&&!/[\u0000-\u001f\u007f]/.test(params[key]))value[key]=params[key];
      page.downloads.add(params.guid);notify(onDownload,{kind:"started",...value,...owner});
    }else if(event.method==="Browser.downloadProgress"&&page.downloads.has(params.guid)) {
      const value={guid:params.guid};
      if(["inProgress","completed","canceled"].includes(params.state))value.state=params.state;
      for(const key of ["totalBytes","receivedBytes"])if(Number.isFinite(params[key])&&params[key]>=0&&params[key]<=Number.MAX_SAFE_INTEGER)value[key]=params[key];
      notify(onDownload,{kind:"progress",...value,...owner});
      if(params.state==="completed"||params.state==="canceled")page.downloads.delete(params.guid);
    }
  }
  async function materialize({route:input,profileId,url="about:blank",signal,controlPresentation=null}={}) {
    if(disposed)throw fault("chrome_page_backend_closed","浏览器页面服务已关闭");
    const borrowed=controlPresentation===null?null:borrowedControl(controlPresentation,profileId);
    let route,key;
    try {
      route=routeValue(input);key=routeKey(route);
      if(assertRoute(route,profileId)!==true)throw fault("chrome_page_profile_changed","此标签的浏览器资料已变化");
      const existing=pages.get(key);
      if(existing) {
        if(existing.profileId!==profileId || !!borrowed!==(existing.ownsEngineLease===false) || borrowed&&existing.target.targetId!==borrowed.target.targetId)throw fault("chrome_page_profile_changed","请先解除旧资料网页");
        current(existing);
        if(borrowed)await Promise.resolve(borrowed.holder.releasePresentation());
        return state(existing);
      }
      const opening=pending.get(key);
      if(opening) {
        if(opening.profileId!==profileId || !!borrowed!==opening.borrowed || borrowed&&(opening.borrowedTargetId!==borrowed.target.targetId||opening.borrowedTargetGeneration!==borrowed.target.targetGeneration))throw fault("chrome_page_profile_changed","此标签正在创建另一套资料网页");
        if(borrowed)await Promise.resolve(borrowed.holder.releasePresentation());
        return opening.promise;
      }
    } catch(error) {
      if(borrowed)await Promise.resolve().then(()=>borrowed.holder.releasePresentation()).catch(()=>{});
      throw error;
    }
    const task={profileId,borrowed:!!borrowed,borrowedTargetId:borrowed?.target.targetId??null,borrowedTargetGeneration:borrowed?.target.targetGeneration??null,promise:null,controller:new AbortController()};pending.set(key,task);
    task.promise=(async()=>{
      let lease,page,joined;
      try{
        joined=joinedSignal([lifetime.signal,task.controller.signal,signal]);
        lease=borrowed?borrowed.lease:await engineService.acquireProfile({profileId,signal:joined.signal});
        if(disposed||joined.signal.aborted||assertRoute(route,profileId)!==true)throw fault("chrome_page_profile_changed","此标签的浏览器资料已变化");
        const target=borrowed?borrowed.target:await lease.createTarget({url:browserUrl(url),signal:joined.signal});
        page={key,route,profileId,lease,target,role:borrowed?"account-control":"page",ownsEngineLease:!borrowed,controlHolder:borrowed?.holder??null,
          controller:new AbortController(),url:borrowed?"about:blank":browserUrl(url),title:"",loading:false,error:null,
          documentGeneration:1,closed:false,view:null,viewport:null,mountGeneration:0,viewportGeneration:0,frameSequence:0,
          resizing:false,streaming:false,knownFrames:new Map(),drawnFrame:null,frameIds:new Set(),downloads:new Set(),subscriptions:[],
          heldKeys:new Map(),heldButtons:new Map(),composing:false,presentationPromise:null,inputPromise:null,transitioning:false,latestFrame:null,
          lastCdpBinding:null,iabCloseListeners:new Set(),iabStateListeners:new Set(),iabSubscriptions:new Set(),iabClosedNotified:false,iabPolicy:null,committedUrl:null,mainLoaderId:null};
        if(disposed||joined.signal.aborted||assertRoute(route,profileId)!==true)throw fault("chrome_page_profile_changed","此标签的浏览器资料已变化");
        pages.set(key,page);
        page.subscriptions.push(lease.subscribeTarget(target.targetId,event=>pageEvent(page,event),{includeDescendants:false}));
        page.subscriptions.push(lease.subscribeBrowser(event=>browserEvent(page,event)));
        const tree=await send(page,"Page.getFrameTree",{},{signal:joined.signal,timeoutMs:5000});
        const collect=node=>{if(node?.frame){page.frameIds.add(node.frame.id);for(const child of node.childFrames??[])collect(child);}};collect(tree.frameTree);
        if(tree.frameTree?.frame){observeRootFrame(page,tree.frameTree.frame);try{page.url=pageURL(page,tree.frameTree.frame.url);}catch{}}
        if(page.role==="page")getCdpBinding({route:page.route});
        await title(page);publish(page);return state(page);
      }catch(error){if(page){await retire(page,"creation-failed",true);}else if(borrowed){await Promise.resolve().then(()=>borrowed.holder.releasePresentation()).catch(()=>{});}else if(lease){await lease.release().catch(()=>{});}throw error;}
      finally{joined?.dispose();if(pending.get(key)===task)pending.delete(key);}
    })();return task.promise;
  }
  function pageFor(route) {const page=pages.get(routeKey(routeValue(route)));if(!page)throw fault("chrome_page_not_ready","浏览器网页尚未建立");return current(page);}
  async function ensureHidden({route,signal}={}) {
    const page=ordinary(pageFor(route)),generation=page.target.targetGeneration;
    if(typeof page.lease.hidePresentation!=="function")throw fault("chrome_page_presentation_unavailable","普通网页显示整理能力尚未连接");
    const value=await page.lease.hidePresentation({signal});
    ordinary(page);
    if(page.target.targetGeneration!==generation||value?.hidden!==true||value.ownedProcess!==true||value.onScreenWindows!==0)
      throw fault("chrome_page_presentation_unavailable","普通网页原生窗口隐藏尚未确认，导航未发起");
    return {hidden:true,profileId:page.profileId,engineGeneration:page.target.engineGeneration,targetGeneration:generation};
  }
  async function navigate({route,url,signal}) {
    const page=pageFor(route);
    if(page.role==="account-control")throw fault("chrome_page_control_navigation_rejected","账号页导航由原生账号流程管理");
    await ensureHidden({route,signal});page.transitioning=true;
    let result;
    try{await releaseInput(page);result=await send(page,"Page.navigate",{url:browserUrl(url)},{signal,timeoutMs:15000});}
    finally{page.transitioning=false;}
    if(result.errorText){page.error={code:"chrome_page_navigation_failed"};page.loading=false;publish(page);throw fault("chrome_page_navigation_failed","网页未能打开");}
    return state(page);
  }
  async function history({route,direction,signal}) {
    if(!["back","forward"].includes(direction))throw fault("chrome_page_history_invalid","浏览记录操作无效");
    const page=pageFor(route);if(page.role==="page")await ensureHidden({route,signal});
    const value=await send(page,"Page.getNavigationHistory",{},{signal,timeoutMs:5000});
    if(!Number.isInteger(value.currentIndex)||!Array.isArray(value.entries))throw fault("chrome_page_history_unavailable","浏览记录暂不可用");
    const entry=value.entries[value.currentIndex+(direction==="back"?-1:1)];
    if(!entry)return {changed:false,...state(page)};
    if(!Number.isInteger(entry.id))throw fault("chrome_page_history_unavailable","浏览记录暂不可用");
    page.transitioning=true;
    try{await releaseInput(page);await send(page,"Page.navigateToHistoryEntry",{entryId:entry.id},{signal,timeoutMs:10000});}
    finally{page.transitioning=false;}
    return {changed:true,...state(page)};
  }
  function presentation(page,operation) {
    const task=Promise.resolve(page.presentationPromise).catch(()=>{}).then(operation);page.presentationPromise=task;
    return task.finally(()=>{if(page.presentationPromise===task)page.presentationPromise=null;});
  }
  function sameView(page,token) {
    current(page);if(page.view?.token!==token)throw fault("chrome_page_view_changed","浏览器画面挂载已变化");
  }
  async function setViewport(page,viewport,token) {
    sameView(page,token);page.resizing=true;page.knownFrames.clear();page.drawnFrame=null;page.latestFrame=null;
    try{
      await releaseInput(page);sameView(page,token);
      if(page.streaming){await send(page,"Page.stopScreencast",{},{timeoutMs:5000});page.streaming=false;}
      sameView(page,token);
      await send(page,"Emulation.setDeviceMetricsOverride",{width:viewport.width,height:viewport.height,deviceScaleFactor:viewport.deviceScaleFactor,mobile:false},{timeoutMs:5000});
      sameView(page,token);page.viewport=viewport;page.viewportGeneration++;
      await send(page,"Page.startScreencast",{format:"jpeg",quality:85,maxWidth:Math.min(8192,Math.ceil(viewport.width*viewport.deviceScaleFactor)),
        maxHeight:Math.min(8192,Math.ceil(viewport.height*viewport.deviceScaleFactor)),everyNthFrame:1},{timeoutMs:5000});page.streaming=true;
    }finally{page.resizing=false;}
  }
  async function mount({route,profileId,mountId,viewport},owner) {
    if(!owner||!validString(mountId))throw fault("chrome_page_view_invalid","浏览器画面挂载无效");
    const page=pageFor(route);if(page.profileId!==profileId)throw fault("chrome_page_profile_changed","浏览器画面资料已变化");
    if(page.view||page.pendingViewRetirement)throw fault("chrome_page_view_in_use","浏览器画面正在另一处显示或解除，请先完成移交");
    if(page.role==="page")await ensureHidden({route});
    page.view={token:randomUUID(),mountId,owner};page.mountGeneration++;views.set(page.view.token,page);
    const view=page.view;
    try{await presentation(page,()=>setViewport(page,viewportValue(viewport),view.token));sameView(page,view.token);return binding(page);}
    catch(error){views.delete(view.token);if(page.view===view)page.view=null;throw error;}
  }
  async function resize(input,owner) {
    const page=viewFor(input,owner),token=page.view.token;
    await presentation(page,()=>setViewport(page,viewportValue(input.viewport),token));sameView(page,token);return binding(page);
  }
  async function firstFrame(page,token) {
    sameView(page,token);
    const latest=page.latestFrame;
    if(latest&&latest.documentGeneration===page.documentGeneration&&latest.viewportGeneration===page.viewportGeneration) {
      emitFrame(page,latest.data,latest.metadata,latest.format);return;
    }
    const doc=page.documentGeneration,viewport=page.viewportGeneration;
    const value=await send(page,"Page.captureScreenshot",{format:"jpeg",quality:85,fromSurface:true,captureBeyondViewport:false},{timeoutMs:10000});
    sameView(page,token);
    if(page.documentGeneration!==doc||page.viewportGeneration!==viewport)return;
    emitFrame(page,value.data,{offsetTop:0,pageScaleFactor:1,deviceWidth:page.viewport.width,deviceHeight:page.viewport.height},"jpeg");
  }
  async function ackFrame(input,owner) {
    if(input.frameSequence===0) {
      const page=viewFor(input,owner),token=page.view.token;
      await firstFrame(page,token);return {accepted:true,ready:true};
    }
    const page=viewFor(input,owner,{frame:true});
    if(page.drawnFrame!=null&&input.frameSequence<page.drawnFrame)return {accepted:false,reason:"older-frame"};
    page.drawnFrame=input.frameSequence;return {accepted:true};
  }
  function inputOperation(page,operation) {
    const task=Promise.resolve(page.inputPromise).catch(()=>{}).then(operation);page.inputPromise=task;
    return task.finally(()=>{if(page.inputPromise===task)page.inputPromise=null;});
  }
  async function input(request,owner) {
    const page=viewFor(request,owner,{frame:true});
    return inputOperation(page,async()=>{
      viewFor(request,owner,{frame:true});
      if(page.resizing||page.transitioning||page.drawnFrame!==request.frameSequence)throw fault("chrome_page_frame_stale","请等待当前网页画面更新");
      const command=inputCommand(request.event,page.viewport),params=command.params;let key,held;
      if(command.method==="Input.dispatchKeyEvent") {
        key=params.code??params.key??String(params.windowsVirtualKeyCode??0);
        if(params.type==="rawKeyDown"||params.type==="keyDown") {
          if(page.heldKeys.size>=64&&!page.heldKeys.has(key))throw fault("chrome_page_input_limit","浏览器按键队列已满");
          const release={type:"keyUp",modifiers:0};
          for(const field of ["code","key","windowsVirtualKeyCode","nativeVirtualKeyCode","location"])if(own(params,field))release[field]=params[field];
          page.heldKeys.set(key,release);
        }else if(params.type==="keyUp")held=page.heldKeys.get(key);
      }else if(command.method==="Input.dispatchMouseEvent") {
        key=params.button;
        if(params.type==="mousePressed")page.heldButtons.set(key,{type:"mouseReleased",x:params.x,y:params.y,button:key,buttons:0,clickCount:0,modifiers:0});
        else if(params.type==="mouseReleased")held=page.heldButtons.get(key);
      }else if(command.method==="Input.imeSetComposition")page.composing=true;
      await send(page,command.method,params,{timeoutMs:5000});
      if(command.method==="Input.dispatchKeyEvent"&&params.type==="keyUp"&&page.heldKeys.get(key)===held)page.heldKeys.delete(key);
      if(command.method==="Input.dispatchMouseEvent"&&params.type==="mouseReleased"&&page.heldButtons.get(key)===held)page.heldButtons.delete(key);
      if(command.method==="Input.insertText"||command.method==="Input.imeSetComposition"&&params.text==="")page.composing=false;
      return {accepted:true};
    });
  }
  function cleanupCommand(page,key,method,params,confirmed) {
    page.cleanupCommands??=new Map();const prior=page.cleanupCommands.get(key);if(prior)return prior.promise;
    const task={dispatched:false,confirmed:false,promise:null};page.cleanupCommands.set(key,task);
    const done=()=>{if(page.cleanupCommands.get(key)!==task||task.confirmed)return;task.confirmed=true;confirmed();page.cleanupCommands.delete(key);};
    const noEffect=()=>{if(page.cleanupCommands.get(key)===task)page.cleanupCommands.delete(key);};
    task.promise=Promise.resolve().then(()=>page.lease.sendCommand(page.target.targetId,method,params,{timeoutMs:3000,
      onDispatched:()=>{task.dispatched=true;},onLateResult:done,onLateError:noEffect})).then(value=>{done();return value;}).catch(error=>{
      if(!task.dispatched&&error?.effectMayHaveOccurred!==true||Number.isInteger(error?.protocolCode))noEffect();
      throw error;
    });task.promise.catch(()=>{});return task.promise;
  }
  async function releaseInput(page) {
    return inputOperation(page,async()=>{
      const operations=[];
      for(const [key,params] of page.heldKeys)operations.push((async()=>{
        await cleanupCommand(page,"key:"+String(key),"Input.dispatchKeyEvent",params,()=>{if(page.heldKeys.get(key)===params)page.heldKeys.delete(key);});
      })());
      for(const [key,params] of page.heldButtons)operations.push((async()=>{
        await cleanupCommand(page,"button:"+String(key),"Input.dispatchMouseEvent",params,()=>{if(page.heldButtons.get(key)===params)page.heldButtons.delete(key);});
      })());
      if(page.composing)operations.push((async()=>{
        await cleanupCommand(page,"composition","Input.imeSetComposition",{text:"",selectionStart:0,selectionEnd:0},()=>{page.composing=false;});
      })());
      const results=await Promise.allSettled(operations);
      if(results.some(value=>value.status==="rejected"))throw fault("chrome_page_input_release_unconfirmed","浏览器输入结束状态尚未确认");
      return {released:true};
    });
  }
  async function detach(input,owner) {
    let retired=retirementFor(input,owner);
    if(retired?.result)return {...retired.result,alreadyDetached:true};
    if(!retired){const page=viewFor(input,owner,{immutable:true});retired=rememberRetirement(page);views.delete(page.view.token);page.view=null;page.knownFrames.clear();page.drawnFrame=null;}
    if(retired.promise)return retired.promise;
    const page=retired.page;
    retired.promise=(async()=>{
      const targetGone=page.nativeTargetDestroyedObserved===true;
      let inputReleased=page.engineProcessExited===true||targetGone,streamStopped=!page.streaming;
      if(!page.engineProcessExited&&!targetGone)await presentation(page,async()=>{
        try{await releaseInput(page);inputReleased=true;}catch{}
        if(page.streaming)try{await cleanupCommand(page,"screencast-stop","Page.stopScreencast",{},()=>{page.streaming=false;});streamStopped=true;}catch{}
      });
      if(!inputReleased||!streamStopped)return {detached:false,inputReleased,streamStopped,closed:false,retirementPending:true};
      let result={detached:true,inputReleased:true,streamStopped:true};
      if(page.ownsEngineLease===false)result={...result,...await retire(page,"account-presentation-detached",false)};
      if(page.ownsEngineLease!==false||result.closed===true)completeRetirement(page,result);
      return result;
    })();const task=retired.promise;
    try{return await task;}finally{if(retired.promise===task)retired.promise=null;}
  }
  async function capture({route,signal}) {
    const page=pageFor(route),value=await send(page,"Page.captureScreenshot",{format:"png",fromSurface:true,captureBeyondViewport:false},{signal,timeoutMs:10000});
    if(typeof value.data!=="string"||value.data.length>Math.ceil(MAX_FRAME_BYTES*4/3))throw fault("chrome_page_capture_unavailable","浏览器截图暂不可用");
    return {backendKind:"official-chrome",profileId:page.profileId,route:page.route,format:"png",data:value.data};
  }
  async function executeCdp({route,method,params,sessionId,signal,timeoutMs}) {
    // This interface is main-only and must be called after the original IAB
    // session/turn/permission contract. It is not registered as renderer IPC.
    const page=ordinary(pageFor(route)),actual=resolveRelatedSession({route},sessionId?{sessionId}:{});
    return send(page,method,params,{sessionId:actual.sessionId,signal,timeoutMs});
  }
  async function releaseInputForView(input,owner) {
    const retired=retirementFor(input,owner);if(retired?.result)return {released:true,alreadyReleased:true};
    const page=viewFor(input,owner,{immutable:true});return releaseInput(page);
  }
  async function releaseInputForIab({route}) {return releaseInput(ordinary(pageFor(route)));}
  async function executeInputCdp({route,method,params={},sessionId,signal,timeoutMs,assertCurrent}) {
    const page=ordinary(pageFor(route));
    if(!["Input.dispatchMouseEvent","Input.dispatchKeyEvent","Input.insertText"].includes(method)||!object(params)||typeof assertCurrent!=="function")
      throw fault("chrome_page_input_invalid","网页工具输入参数无效");
    const selected=resolveRelatedSession({route},sessionId?{sessionId}:{});
    if(selected.sessionId!==page.target.sessionId)throw fault("chrome_page_input_invalid","输入只能使用实际主网页连接");
    return inputOperation(page,async()=>{
      assertCurrent();ordinary(page);let key,held;
      if(method==="Input.dispatchKeyEvent") {
        key=params.code??params.key??String(params.windowsVirtualKeyCode??0);
        if(params.type==="rawKeyDown"||params.type==="keyDown") {
          if(page.heldKeys.size>=64&&!page.heldKeys.has(key))throw fault("chrome_page_input_limit","网页按键队列已满");
          const release={type:"keyUp",modifiers:0};
          for(const name of ["code","key","windowsVirtualKeyCode","nativeVirtualKeyCode","location"])if(own(params,name))release[name]=params[name];
          page.heldKeys.set(key,release);
        }else if(params.type==="keyUp")held=page.heldKeys.get(key);
      }else if(method==="Input.dispatchMouseEvent") {
        key=params.button;
        if(params.type==="mousePressed")page.heldButtons.set(key,{type:"mouseReleased",x:params.x,y:params.y,button:key,buttons:0,clickCount:0,modifiers:0});
        else if(params.type==="mouseReleased")held=page.heldButtons.get(key);
      }
      const value=await send(page,method,params,{sessionId:selected.sessionId,signal,timeoutMs});
      assertCurrent();
      if(method==="Input.dispatchKeyEvent"&&params.type==="keyUp"&&page.heldKeys.get(key)===held)page.heldKeys.delete(key);
      if(method==="Input.dispatchMouseEvent"&&params.type==="mouseReleased"&&page.heldButtons.get(key)===held)page.heldButtons.delete(key);
      if(method==="Input.insertText")page.composing=false;
      return value;
    });
  }
  async function executeNavigationCdp({route,method,params={},sessionId,signal,timeoutMs,assertCurrent}) {
    const page=ordinary(pageFor(route));
    if(!["Page.navigate","Page.navigateToHistoryEntry","Page.reload"].includes(method)||!object(params)||typeof assertCurrent!=="function")
      throw fault("chrome_page_iab_navigation_invalid","网页工具导航参数无效");
    const selected=resolveRelatedSession({route},sessionId?{sessionId}:{});
    if(selected.sessionId!==page.target.sessionId)throw fault("chrome_page_iab_navigation_invalid","导航只能使用实际主网页连接");
    if(method==="Page.navigate")browserUrl(params.url);
    if(method==="Page.navigateToHistoryEntry"&&!Number.isInteger(params.entryId))throw fault("chrome_page_history_invalid","浏览记录入口无效");
    await ensureHidden({route,signal});assertCurrent();page.transitioning=true;
    try {
      await releaseInput(page);assertCurrent();
      const value=await send(page,method,method==="Page.reload"?{ignoreCache:params.ignoreCache===true}:params,{sessionId:selected.sessionId,signal,timeoutMs});
      assertCurrent();return value;
    }finally {page.transitioning=false;}
  }
  function observeEngineClosure(notice) {
    if(notice?.type!=="engine-closed"||notice.connectionClosed!==true||typeof notice.actualProcessExit!=="boolean")return;
    for(const page of [...pages.values()]) {
      if(page.profileId!==notice.profileId||page.target.engineGeneration!==notice.engineGeneration||page.lease.nativeProfileOwnerKey!==notice.nativeProfileOwnerKey)continue;
      page.engineConnectionClosed=true;page.engineProcessExited=page.engineProcessExited===true||notice.actualProcessExit;
      page.error={code:page.engineProcessExited?"chrome_process_exited":"chrome_page_connection_unavailable"};
      page.closed=true;page.controller.abort();
      if(page.view){rememberRetirement(page);views.delete(page.view.token);page.view=null;}
      page.knownFrames.clear();page.drawnFrame=null;page.latestFrame=null;
      // A pipe loss revokes Page operations and paints but preserves native
      // target/Session/closeTask cleanup authority until real root exit.
      if(!page.engineProcessExited){publish(page);continue;}
      page.heldKeys.clear();page.heldButtons.clear();page.cleanupCommands?.clear();page.composing=false;page.streaming=false;
      notifyOwnedPageClosed(page,"native-engine-exited",true);publish(page);
      // Join an already admitted close before one exit-backed retirement. It
      // cannot redispatch native close after the exact root has exited.
      Promise.resolve(retire(page,"native-engine-exited",false)).then(result=>{
        if(!result.closed&&pages.get(page.key)===page)return retire(page,"native-engine-exited",false);
      }).catch(()=>{}).finally(()=>{if(disposed&&pages.size===0)offEngine();});
    }
  }
  const offEngine=engineService.onEvent(observeEngineClosure);
  async function retire(page,reason,closeNative) {
    if(page.closePromise)return page.closePromise;
    page.closePromise=(async()=>{
      // The private binding was captured while native target/session were ready.
      // Actual native detach/destroy remains reportable after live lookup fails.
      if(reason==="native-target-closed"||reason==="native-session-detached")notifyOwnedPageClosed(page,reason,reason==="native-target-closed");
      page.closed=true;page.controller.abort();if(page.view){rememberRetirement(page);views.delete(page.view.token);page.view=null;}
      if(page.iabPolicy)await releaseIabNavigationPolicy({route:page.route,owner:page.iabPolicy.owner}).catch(()=>{});
      // Keep the captured target's destruction subscription during pending
      // retirement. Detach or a failed cleanup command cannot prove it gone.
      if(page.ownsEngineLease===false) {
        const targetGone=page.nativeTargetDestroyedObserved===true;
        let inputReleased=page.engineProcessExited===true||targetGone,streamStopped=!page.streaming;
        if(!page.engineProcessExited&&!targetGone)await presentation(page,async()=>{
          try {await releaseInput(page);inputReleased=true;} catch {}
          if(page.streaming)try {await page.lease.sendCommand(page.target.targetId,"Page.stopScreencast",{},{timeoutMs:5000});page.streaming=false;streamStopped=true;} catch {}
        }).catch(()=>{});
        let holderReleased=false;
        if(inputReleased&&streamStopped)try {holderReleased=(await page.controlHolder.releasePresentation()).released===true;} catch {}
        if(holderReleased&&pages.get(page.key)===page){for(const off of page.subscriptions.splice(0))try{off();}catch{}completeRetirement(page,{detached:true,closed:true,inputReleased,streamStopped,nativeClosed:false,accountOwnerPreserved:true});pages.delete(page.key);}
        publish(page);notify(onClosed,{route:page.route,profileId:page.profileId,engineGeneration:page.target.engineGeneration,targetGeneration:page.target.targetGeneration,documentGeneration:page.documentGeneration,role:page.role,reason,nativeClosed:false,released:holderReleased,accountOwnerPreserved:true});
        return {closed:holderReleased,nativeClosed:false,released:holderReleased,inputReleased,streamStopped,accountOwnerPreserved:true};
      }
      let nativeClosed=page.engineProcessExited===true||!closeNative;
      if(closeNative&&!page.engineProcessExited)try{nativeClosed=(await page.lease.closeTarget(page.target.targetId)).closed===true;}catch{}
      if(page.engineProcessExited)nativeClosed=true;
      if(nativeClosed)notifyOwnedPageClosed(page,reason,true);
      for(const off of [...page.iabSubscriptions])try{off();}catch{}
      page.iabStateListeners.clear();
      const released=await page.lease.release().catch(()=>({released:false}));
      if(nativeClosed&&released.released){for(const off of page.subscriptions.splice(0))try{off();}catch{}completeRetirement(page,{detached:true,closed:true,inputReleased:true,streamStopped:true,nativeClosed:true,released:true});if(pages.get(page.key)===page)pages.delete(page.key);}
      publish(page);notify(onClosed,{route:page.route,profileId:page.profileId,engineGeneration:page.target.engineGeneration,targetGeneration:page.target.targetGeneration,documentGeneration:page.documentGeneration,role:page.role,reason,nativeClosed,released:released.released===true});
      return {closed:nativeClosed&&released.released===true,nativeClosed,released:released.released===true};
    })();const result=await page.closePromise;if(!result.closed)page.closePromise=null;return result;
  }
  async function close({route,reason="logical-tab-closed",binding:expected}) {
    const key=routeKey(routeValue(route)),opening=pending.get(key);
    if(opening){opening.controller.abort();await opening.promise.catch(()=>{});}
    const page=pages.get(key);
    if(page&&expected&&!sameCdpBinding(expected,page.lastPhysicalCdpBinding??page.lastCdpBinding,{document:false}))throw fault("chrome_page_owner_changed","关闭请求属于另一代原生网页");
    return page?retire(page,reason,true):{closed:true,alreadyClosed:true};
  }
  async function dispose() {
    disposed=true;lifetime.abort();await Promise.allSettled([...pending.values()].map(value=>value.promise));
    const results=await Promise.all([...pages.values()].map(page=>retire(page,"application-closing",true)));if(pages.size===0)offEngine();return {disposed:results.every(value=>value.closed),retainedPages:pages.size};
  }
  return {materialize,navigate,history,mount,resize,ackFrame,input,detach,capture,executeCdp,close,dispose,
    ensureHidden,getPhysicalCdpBinding,getCdpBinding,readCdpBinding,resolveRelatedSession,readRelatedSession,resolveEventSource,subscribeOwnedPageClosed,subscribeState,subscribeCdp,
    releaseInputForView,releaseInputForIab,executeNavigationCdp,executeInputCdp,
    installIabNavigationPolicy,releaseIabNavigationPolicy,
    relatedTargets:({route})=>{const page=ordinary(pageFor(route));return page.lease.relatedTargets(page.target.targetId);},
    detachRelatedSession:({route},selection,options)=>{const page=ordinary(pageFor(route));return page.lease.detachRelatedSession(page.target.targetId,selection,options);},
    isNativeLive:({route,binding:expected}={})=>{
      try{const page=ordinary(pageFor(route)),actual=page.lease.getCdpBinding(page.target.targetId);
        return !expected||["profileId","engineGeneration","targetGeneration","nativeProfileOwnerKey","targetId","rootSessionId"].every(key=>actual[key]===expected[key]);
      }catch{return false;}
    },
    isLive:({route,binding:expected}={})=>{try{const actual=getCdpBinding({route});return !expected||sameCdpBinding(expected,actual);}catch{return false;}},
    state:({route})=>state(pageFor(route)),reload:async({route,signal,ignoreCache=false})=>{
      if(typeof ignoreCache!=="boolean")throw fault("chrome_page_reload_invalid","刷新缓存参数无效");
      const page=pageFor(route);if(page.role==="page")await ensureHidden({route,signal});page.transitioning=true;
      try{await releaseInput(page);await send(page,"Page.reload",{ignoreCache},{signal,timeoutMs:10000});return state(current(page));}finally{page.transitioning=false;}
    },
    navigationState:async({route,signal})=>{
      const page=pageFor(route),result=await send(page,"Page.getNavigationHistory",{},{signal,timeoutMs:5000});current(page);
      if(!Array.isArray(result.entries)||!Number.isInteger(result.currentIndex)||result.currentIndex<0||result.currentIndex>=result.entries.length)
        throw fault("chrome_page_history_invalid","原生浏览记录状态尚未确认");
      return {...state(page),currentIndex:result.currentIndex,canGoBack:result.currentIndex>0,canGoForward:result.currentIndex<result.entries.length-1};
    },
    stop:({route,signal})=>send(pageFor(route),"Page.stopLoading",{},{signal,timeoutMs:5000}),
    };
}

module.exports={createChromePageBackend,viewportValue,inputCommand,MAX_FRAME_BYTES};
