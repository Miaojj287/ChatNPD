import {t as initializeUnsavedSettings,r as originalUnsavedSettings} from "./settings-unsaved-state-807d2bc8a763.js";
import { XVt as reactRuntime,SIt as originalAppDispatcher } from "./app-shared-2cae01273bae.js";
import { MQ as createOriginalBrowserTab,uot as lookupOriginalBrowserTab,Ust as originalBrowserPages,wKt as originalWorkingDirectory,jKt as originalHost } from "./app-initial-feb30b196d11.js";
import { createBrowserProfileOpenBridge } from "./rea-browser-profiles-runtime.js";

// Called unconditionally by the original primary-window BrowserOpenHandler,
// which already initialized these original tab and RouteScope dependencies.
const openBridges = new WeakMap();
export function useBrowserProfilesRuntimeBridge(scope) {
  const R = reactRuntime(), bridge = globalThis.electronBridge?.reaBrowserProfiles;
  R.useEffect(() => {
    if (!bridge || typeof bridge.onOpenRequest !== "function" || typeof bridge.ackOpen !== "function") return;
    let handler = openBridges.get(bridge);
    if (!handler) {
      handler = createBrowserProfileOpenBridge({bridge,createTab:createOriginalBrowserTab,
        lookupTab:lookupOriginalBrowserTab,browserPages:originalBrowserPages,
        prepareUsableScope:scope=>{
          initializeUnsavedSettings();
          if(scope.get(originalUnsavedSettings).size)throw Error("设置还有未保存的修改，请先保存，再打开浏览器资料。");
          originalAppDispatcher.dispatchHostMessage({type:"navigate-to-route",path:"/",state:{project:null}});
        },
        moveTab:async(...args) => {
          const original = await import("./transfer-3bf36caa8fb4.js");
          return original.moveTabToNewWindow(...args);
        }});
      openBridges.set(bridge,handler);
    }
    const unregister = handler.register(scope);
    let contextKey,offContext;
    if(typeof bridge.setContext==="function"){
      const update=trackedScope=>{
        if(/^\/settings(?:\/|$)/.test(scope.value?.pathname??"")||scope.value?.persistentWorkspace?.key==="/settings")return;
        if(scope.value?.routeKind==="other"&&scope.value.persistentWorkspace==null)return;
        // Read through the scope supplied by watch so original project/cwd
        // atoms remain subscribed after the initial route is mounted.
        const reader=trackedScope??scope;
        let context;try{context={cwd:reader.get(originalWorkingDirectory),hostId:reader.get(originalHost)};}catch{return;}
        const key=JSON.stringify(context);if(key===contextKey)return;contextKey=key;
        queueMicrotask(()=>{if(mounted)Promise.resolve(bridge.setContext({context})).catch(()=>{});});
      };
      try{offContext=scope.watch(update);}catch{}
    }
    let mounted = true,unsubscribe;
    const retire = snapshot => { if (mounted) handler.retireTabs(snapshot?.retiredTabs); };
    if (typeof bridge.subscribe === "function") {
      try { unsubscribe = bridge.subscribe(retire); } catch { /* Initial list below remains available. */ }
    }
    if (typeof bridge.list === "function") Promise.resolve().then(() => bridge.list()).then(retire,() => {});
    return () => {
      mounted = false;
      if(typeof offContext==="function")offContext();
      if (typeof unsubscribe === "function") unsubscribe();
      unregister();
    };
  },[bridge,scope]);
}
