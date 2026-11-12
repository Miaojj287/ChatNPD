// Research candidate. Uses only the current main-owned route snapshot and the
// narrow Chrome frame bridge. Its DOM is a presentation and local input proxy.
import {XVt as reactRuntime,YNt as jsxRuntime} from "./app-shared-2cae01273bae.js";
import {ChromePageSurface} from "./rea-browser-chrome-surface.js";
import {readBrowserProfileRouteSnapshot,refreshBrowserProfileRouteSnapshot,subscribeBrowserProfileRouteSnapshot,useBrowserProfileRouteSnapshot} from "./rea-browser-profiles-navigation.js";
import {browserProfileSelectedId} from "./rea-browser-profiles-state.js";

const focusHandlers = new Map();
const detachedCursorParents = new WeakMap();
const presentations = new Map(),presentationWaiters = new Map();
const routeKey = route => JSON.stringify([route?.conversationId,route?.browserTabId]);
const token = value => typeof value === "string" && value.length>0 && value.length<=512 && !/[\u0000-\u0020\u007f]/.test(value);
const validRoute = route => token(route?.conversationId) && token(route?.browserTabId);
const sameRoute = (a,b) => validRoute(a) && validRoute(b) && a.conversationId===b.conversationId && a.browserTabId===b.browserTabId;
const validEngineGeneration = value => Number.isSafeInteger(value) && value>0 || token(value);

export function chromePageChoice(snapshot,route) {
  if(!validRoute(route) || !snapshot || !sameRoute(snapshot.tabRoute,route))return {kind:"pending",ready:false};
  const profileId=browserProfileSelectedId(snapshot);
  if(!token(profileId))return {kind:"pending",ready:false};
  // Profile browserEngineChoice is an intent object, never the running Tab.
  // Only main's actual same-route backend selects the displayed surface.
  if(snapshot.selectedTabBackendKind==="embedded")return {kind:"embedded",ready:true,profileId};
  if(snapshot.selectedTabBackendKind!=="official-chrome")return {kind:"pending",ready:false,profileId};
  const page=snapshot.officialChromePage;
  const ready=page?.backendKind==="official-chrome" && sameRoute(page.route,route) && page.profileId===profileId &&
    validEngineGeneration(page.engineGeneration) && token(page.targetGeneration) &&
    Number.isSafeInteger(page.documentGeneration) && page.documentGeneration>=0 && page.closed===false;
  return {kind:"official-chrome",ready,profileId,page:ready?page:null,pageReported:page!=null,pageClosed:page?.closed===true,
    ordinaryCursorAllowed:ready && page.role==="page" && page.surfacePurpose==="browse",
    presentationKey:ready?JSON.stringify([page.engineGeneration,page.targetGeneration,page.role??"page",page.surfacePurpose??"browse"]):null};
}

export const readChromePageChoice = route => chromePageChoice(readBrowserProfileRouteSnapshot(route),route);

export async function readChromePageChoiceForRoute(route) {
  const snapshot=await refreshBrowserProfileRouteSnapshot(route);
  return chromePageChoice(snapshot,route);
}

function notifyPresentation(key) {for(const callback of [...presentationWaiters.get(key)??[]])callback();}
function matchingPresentation(route,{painted=false}={}) {
  const choice=readChromePageChoice(route),value=presentations.get(routeKey(route)),binding=value?.state?.binding;
  if(choice.kind!=="official-chrome" || choice.pageClosed || choice.pageReported&&!choice.ready || !binding || !sameRoute(binding.route,route) ||
    binding.profileId!==choice.profileId || !validEngineGeneration(binding.engineGeneration) || !token(binding.targetGeneration) ||
    choice.ready && (binding.engineGeneration!==choice.page.engineGeneration || binding.targetGeneration!==choice.page.targetGeneration ||
      binding.documentGeneration!==choice.page.documentGeneration) ||
    painted && value.state.inputReady!==true)return null;
  return binding;
}
export function waitChromePageSurface(route,{painted=false,timeoutMs=20000}={}) {
  if(!validRoute(route))return Promise.reject(Error("浏览器标签归属无效。"));
  const key=routeKey(route);
  return new Promise((resolve,reject)=>{
    let timer,off,done=false;
    const finish=(error,value)=>{if(done)return;done=true;clearTimeout(timer);off?.();
      const rows=presentationWaiters.get(key);rows?.delete(check);if(!rows?.size)presentationWaiters.delete(key);
      error?reject(error):resolve(value);};
    const check=()=>{const choice=readChromePageChoice(route);
      if(choice.kind==="embedded"){finish(Error("浏览器引擎已变化。"));return;}
      const binding=matchingPresentation(route,{painted});if(binding)finish(null,binding);};
    let rows=presentationWaiters.get(key);if(!rows)presentationWaiters.set(key,rows=new Set());rows.add(check);
    off=subscribeBrowserProfileRouteSnapshot(route,check);
    timer=setTimeout(()=>finish(Error("浏览器画面未及时就绪。")),Math.max(1,Math.min(20000,timeoutMs)));
    check();
  });
}
export function chromePageTransferDescriptor(route) {
  const choice=readChromePageChoice(route),observed=choice.ready?choice.page:matchingPresentation(route);
  if(choice.kind!=="official-chrome" || !observed)return null;
  return {schema:"ChatNPDChromePageTransfer.v1",route:{conversationId:route.conversationId,browserTabId:route.browserTabId},
    profileId:choice.profileId,engineGeneration:observed.engineGeneration,targetGeneration:observed.targetGeneration};
}
export async function acceptChromePageTransfer(route,packet) {
  const expected=chromePageTransferDescriptor(route),value=packet?.data?.chromePageTransfer;
  if(packet?.kind!=="browser" || !expected || value?.schema!==expected.schema || !sameRoute(value.route,expected.route) ||
    value.profileId!==expected.profileId || value.engineGeneration!==expected.engineGeneration || value.targetGeneration!==expected.targetGeneration)
    throw Error("浏览器窗口转移的资料归属尚未确认。");
  // Main's original broker must authenticate this descriptor and the new
  // frame owner. No Electron adoption token or native confirmation target is
  // copied. Success here requires the actual same-target painted frame receipt.
  return await waitChromePageSurface(route,{painted:true});
}

export function subscribeChromePageRoute(route,callback) {
  return subscribeBrowserProfileRouteSnapshot(route,callback);
}

export function focusChromePageOrNative(route,focusNative) {
  const choice=readChromePageChoice(route);
  if(choice.kind==="embedded")return focusNative?.();
  if(choice.kind==="official-chrome" && !choice.pageClosed)return focusHandlers.get(routeKey(route))?.()===true;
  return false;
}

export function syncChromePageNativeGuest(host,webviewRef,route,syncNative,{viewport,bounds,scale=1}={}) {
  const choice=readChromePageChoice(route);
  const cursor=host?.getCursorOverlayHost?.(),previous=host&&detachedCursorParents.get(host);
  if(choice.kind==="embedded") {
    if(cursor && previous){previous.parent?.append(cursor);cursor.style.cssText=previous.style;detachedCursorParents.delete(host);}
    return syncNative();
  }
  // ERn/NT detach and detachFromDom are observed original public methods. They
  // remove this presentation without calling dispose/close or any Chrome API.
  // Main owns preservation of the old target during an actual backend change.
  host?.detach?.(webviewRef,host.getMountGeneration?.());
  host?.detachFromDom?.();
  if(cursor && viewport) {
    if(!previous)detachedCursorParents.set(host,{parent:cursor.parentElement,style:cursor.style.cssText});
    if(cursor.parentElement!==viewport)viewport.append(cursor);
    if(bounds && Number.isFinite(bounds.width) && Number.isFinite(bounds.height) && Number.isFinite(scale)) {
      // Same properties as original hRn cursor-overlay layout; existing cursor
      // renderer/asset is retained, no replacement artwork or page DOM read.
      Object.assign(cursor.style,{height:`${bounds.height}px`,left:"0",overflow:"hidden",pointerEvents:"none",position:"absolute",top:"0",
        transform:scale===1?"":`scale(${scale})`,transformOrigin:"top left",willChange:scale===1?"":"transform",width:`${bounds.width}px`,zIndex:"1"});
    }
    cursor.style.visibility=choice.ordinaryCursorAllowed?"":"hidden";
  }
  return false;
}

export function ChromePageSlot({conversationId,browserTabId,isVisible=true,viewportSize,deviceScaleFactor,
  inert=false,children,overlay,onError,onStatus,onHostShortcut,onNativeReady}) {
  const R=reactRuntime(),J=jsxRuntime(),host=R.useRef(null),lastState=R.useRef(null);
  const route=R.useMemo(()=>({conversationId,browserTabId}),[conversationId,browserTabId]);
  const snapshot=useBrowserProfileRouteSnapshot(route),choice=chromePageChoice(snapshot,route);
  const key=routeKey(route),latest=R.useRef(null);latest.current={onError,onStatus,onNativeReady};
  const [mountRevision,setMountRevision]=R.useState(0);
  const presentationKey=R.useMemo(()=>JSON.stringify([key,choice.profileId,mountRevision]),[key,choice.profileId,mountRevision]);
  const presentationOwner=R.useMemo(()=>Symbol("chrome-page-slot"),[presentationKey]);
  R.useLayoutEffect(()=>{
    const binding=lastState.current?.binding;
    // The first lazy mount creates the Page DTO. Do not remount when that DTO
    // reports the same actual target we just mounted. Only a real target or
    // engine replacement needs a fresh presentation mount.
    if(choice.kind==="official-chrome" && choice.ready && binding && sameRoute(binding.route,route) && binding.profileId===choice.profileId &&
      (binding.engineGeneration!==choice.page.engineGeneration || binding.targetGeneration!==choice.page.targetGeneration))setMountRevision(value=>value+1);
  },[key,choice.kind,choice.profileId,choice.page?.engineGeneration,choice.page?.targetGeneration]);
  R.useLayoutEffect(()=>{if(choice.kind==="embedded" && choice.ready)latest.current.onNativeReady?.();},[key,choice.kind,choice.ready,choice.profileId]);
  R.useEffect(()=>()=>{if(presentations.get(key)?.owner===presentationOwner)presentations.delete(key);notifyPresentation(key);},[key,presentationOwner]);
  R.useEffect(()=>{if(choice.kind!=="official-chrome" || choice.pageClosed){
    if(presentations.get(key)?.owner===presentationOwner)presentations.delete(key);lastState.current=null;notifyPresentation(key);
  }},[key,choice.kind,choice.pageClosed,presentationOwner]);
  R.useEffect(()=>{
    if(choice.kind!=="official-chrome" || choice.pageClosed || !isVisible)return;
    const focus=()=>{
      if(!matchingPresentation(route,{painted:true}) || !lastState.current?.inputReady || !sameRoute(lastState.current.binding?.route,route) ||
        lastState.current.binding?.profileId!==choice.profileId)return false;
      // This is this component's local keyboard proxy, never page DOM/AX.
      const proxy=host.current?.querySelector("textarea[aria-label='网页键盘输入']");
      if(!proxy || proxy.disabled)return false;
      proxy.focus({preventScroll:true});return document.activeElement===proxy;
    };
    focusHandlers.set(key,focus);
    return()=>{if(focusHandlers.get(key)===focus)focusHandlers.delete(key);};
  },[key,choice.kind,choice.pageClosed,choice.profileId,presentationKey,isVisible]);
  if(choice.kind==="embedded")return children??null;
  if(choice.kind!=="official-chrome" || choice.pageClosed || !choice.ready)return null;
  return J.jsxs(R.Fragment,{children:[
    J.jsx("div",{ref:host,"data-chrome-page-slot":"",style:{position:"absolute",inset:0},children:
      J.jsx(ChromePageSurface,{conversationId,browserTabId,profileId:choice.profileId,isVisible,inert,viewportSize,deviceScaleFactor,
        presentationKey,onHostShortcut,
        onStatus:value=>{lastState.current=value;presentations.set(key,{owner:presentationOwner,state:value});notifyPresentation(key);latest.current.onStatus?.(value);},
        onError:message=>latest.current.onError?.(message)})}),
    // Account/settings/sign-in are manual surfaces. The cursor from the cached
    // ordinary Agent page remains hidden until that page is presented again.
    choice.ordinaryCursorAllowed ? overlay??null : null
  ]});
}
