import { XVt as reactRuntime } from "./app-shared-2cae01273bae.js";
import { Ust as browserPages } from "./app-initial-feb30b196d11.js";

// Logical Tab selection is distinct from the native guest's immutable Session.
const records = new Map(), listeners = new Set(), pending = new Map();
const keyFor = route => JSON.stringify([route.conversationId,route.browserTabId]);
const validRoute = route => typeof route?.conversationId === "string" && !!route.conversationId
  && typeof route?.browserTabId === "string" && !!route.browserTabId;
const emit = () => { for (const listener of [...listeners]) listener(); };
const bridge = () => globalThis.electronBridge?.reaBrowserProfiles;
const errorText = error => String(error?.message ?? error ?? "无法打开此网页")
  .replace(/^Error invoking remote method '[^']+': (?:Error: )?/,"").slice(0,1000);

function accept(route,snapshot,navigation) {
  if (!validRoute(route)) return;
  const key=keyFor(route), previous=records.get(key);
  if (snapshot && previous?.snapshot && snapshot.revision < previous.snapshot.revision) return;
  records.set(key,{snapshot:snapshot??previous?.snapshot??null,
    navigation:navigation??previous?.navigation??null});

  emit();
}

function publish(route,snapshot,navigation,selectionChanged=false) {
  window.dispatchEvent(new CustomEvent("chatnpd-browser-profile-navigation",{
    detail:{route,snapshot,navigation,selectionChanged}}));
}

if (typeof window !== "undefined") window.addEventListener("chatnpd-browser-profile-navigation",event=>{
  const {route,snapshot,navigation,selectionChanged}=event.detail??{};
  if (!validRoute(route)) return;
  // prepareTabProfile has already reset this exact native page. Drop only its
  // renderer host, so the next embedded mount attaches the selected Session.
  if (selectionChanged && snapshot?.selectionChange?.requiresEmbeddedRebuild) {
    browserPages?.pages?.disposeHost?.(route.conversationId,route.browserTabId,"web");
  }
  accept(route,snapshot,navigation);
});

export function readBrowserProfileRouteSnapshot(route) {
  return validRoute(route) ? records.get(keyFor(route))?.snapshot ?? null : null;
}
export async function refreshBrowserProfileRouteSnapshot(route) {
  if(!validRoute(route)||typeof bridge()?.list!=="function")throw Error("浏览器资料入口尚未就绪。");
  const snapshot=await bridge().list({route:{conversationId:route.conversationId,browserTabId:route.browserTabId}});
  if(snapshot?.tabRoute?.conversationId!==route.conversationId||snapshot?.tabRoute?.browserTabId!==route.browserTabId)
    throw Error("浏览器资料回复的标签归属已变化。");
  accept(route,snapshot);return snapshot;
}
export function subscribeBrowserProfileRouteSnapshot(route,callback) {
  if(!validRoute(route)||typeof callback!=="function")return()=>{};
  let previous=readBrowserProfileRouteSnapshot(route);
  const update=()=>{const next=readBrowserProfileRouteSnapshot(route);if(next!==previous){previous=next;callback();}};
  listeners.add(update);return()=>listeners.delete(update);
}
export function useBrowserProfileRouteSnapshot(route) {
  const R=reactRuntime(),conversationId=route?.conversationId,browserTabId=route?.browserTabId;
  const ownedRoute=R.useMemo(()=>({conversationId,browserTabId}),[conversationId,browserTabId]);
  const subscribe=R.useCallback(callback=>subscribeBrowserProfileRouteSnapshot(ownedRoute,callback),[ownedRoute]);
  const read=R.useCallback(()=>readBrowserProfileRouteSnapshot(ownedRoute),[ownedRoute]);
  return R.useSyncExternalStore(subscribe,read,read);
}

export async function routeBrowserProfileNavigation(route,url,navigateOriginal,notifyError,onHandled) {
  if (url === "") return await navigateOriginal();
  if (!validRoute(route) || typeof bridge()?.navigate !== "function") {
    const message="浏览账号导航尚未就绪，请重新打开 ChatNPD。";
    publish(route,null,{url,status:"failed",error:message});
    notifyError?.(message);
    return "page-unavailable";
  }
  const key=keyFor(route);
  // One explicit address commit at a time for this Tab. Never retry an unknown
  // completion and never fall back to another profile when preparation fails.
  if (pending.has(key)) return "page-unavailable";
  const task={}; pending.set(key,task);
  publish(route,null,{url,status:"opening",error:""});
  try {
    const result=await bridge().navigate({route:{...route},url});
    const snapshot=result?.snapshot??result;
    const opened=result?.opened;
    if(opened?.schema==="ChatNPDChromeOpened.v1") {
      const selected=snapshot?.selectedTabProfileId??snapshot?.selectedProfileId;
      if(result?.handled!==true || opened.handled!==true || opened.backendKind!=="official-chrome" ||
        opened.surfacePurpose!=="browse" || !["chrome-page-ready","chrome-operation-pending"].includes(opened.status) ||
        opened.route?.conversationId!==route.conversationId || opened.route?.browserTabId!==route.browserTabId ||
        snapshot?.tabRoute?.conversationId!==route.conversationId || snapshot?.tabRoute?.browserTabId!==route.browserTabId ||
        opened.profileId!==selected || snapshot?.selectedTabBackendKind!=="official-chrome" ||
        snapshot.officialChromePage && (snapshot.officialChromePage.role!=="page" || snapshot.officialChromePage.surfacePurpose!=="browse" ||
          snapshot.officialChromePage.profileId!==selected || snapshot.officialChromePage.route?.conversationId!==route.conversationId ||
          snapshot.officialChromePage.route?.browserTabId!==route.browserTabId))
        throw Error("网页回复的资料或标签归属尚未确认。");
      publish(route,snapshot,null);
      // Main already restored the ordinary target and accepted this address.
      // Only finish local editing; never dispatch a second native navigation.
      return typeof onHandled==="function" ? await onHandled({route,url,snapshot}) : "accepted";
    }
    if (result?.handled !== false) throw Error("此资料尚未准备好内置网页，当前网页保留。");
    publish(route,snapshot,null);
    return await navigateOriginal();
  } catch(error) {
    const message=errorText(error);
    publish(route,null,{url,status:"failed",error:message});
    notifyError?.(message);
    return "page-unavailable";
  } finally { if(pending.get(key)===task)pending.delete(key); }
}

export function useBrowserProfileDisplaySnapshot(route,original,empty=original) {
  const R=reactRuntime(), key=keyFor(route);
  const subscribe=R.useCallback(listener=>{listeners.add(listener);return()=>listeners.delete(listener);},[]);
  const get=R.useCallback(()=>records.get(key)??null,[key]);
  const record=R.useSyncExternalStore(subscribe,get,get);
  R.useEffect(()=>{
    let alive=true,readTicket=0;
    const api=bridge(); if(!validRoute(route)||typeof api?.list!=="function")return;
    const update=async({activate=false}={})=>{
      const ticket=++readTicket;
      try {
        const active=activate && route.isVisible===true && document.visibilityState!=="hidden";
        const snapshot=active&&typeof api.markTabActive==="function"
          ?await api.markTabActive({route:{conversationId:route.conversationId,browserTabId:route.browserTabId}})
          :await api.list({route:{conversationId:route.conversationId,browserTabId:route.browserTabId}});
        if(alive&&ticket===readTicket)accept(route,snapshot);
      }catch(error){if(alive&&ticket===readTicket)publish(route,null,{status:"failed",error:errorText(error)});}
    };
    void update({activate:true});
    // Marking an active Tab itself broadcasts. Notifications only update the
    // snapshot; they never mark it active again and create an IPC echo loop.
    const off=api.subscribe?.(snapshot=>{
      if(!alive)return;
      if(snapshot?.tabRoute?.conversationId===route.conversationId && snapshot.tabRoute.browserTabId===route.browserTabId) {
        readTicket++;accept(route,snapshot);
      } else void update();
    });
    const focus=()=>{if(route.isVisible===true)void update({activate:true});};
    window.addEventListener("focus",focus);
    return()=>{alive=false;off?.();window.removeEventListener("focus",focus);};
  },[key,route.isVisible]);
  // Every profile browses inside ChatNPD. Native page state is the sole source
  // for address, loading, security, history, and persisted Tab descriptors.
  return original;
}
