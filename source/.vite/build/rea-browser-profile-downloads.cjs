"use strict";

// Keep the original download pipeline intact, with one H$e per real Session.
// The application's restart/tab-budget observers see the aggregate; renderer
// downloads methods and notifications retain their originating profile.
const profiles = require("./rea-browser-profiles.cjs");
const adapters = new WeakMap();
const PROFILE = "__chatnpdBrowserProfileId";
const methods = new Set(["acknowledge", "cancel", "clearHistory", "downloadUrl", "getSnapshot", "open", "pause", "removeFromHistory", "resume", "searchHistory", "showDownloadsFolder", "showInFolder"]);
function originProfile(origin) {
  try {
    if (!origin || origin.isDestroyed?.()) return null;
    const id = profiles.profileIdForContents(origin);
    if (!id) return null;
    profiles.getProfile(id); return id;
  } catch { return null; }
}
function stripProfile(value) {
  const { [PROFILE]: _profile, ...result } = value;
  return result;
}
function filterSnapshotForOrigin(origin, snapshot) {
  const id = originProfile(origin), downloads = Array.isArray(snapshot?.downloads) && id
    ? snapshot.downloads.filter(row => (row?.[PROFILE] ?? profiles.DEFAULT_ID) === id).map(stripProfile) : [];
  const ids = new Set(downloads.map(row => row.id));
  return { ...snapshot, downloads, unacknowledgedIds: (snapshot?.unacknowledgedIds ?? []).filter(value => ids.has(value)) };
}
function filterLifecycleForOrigin(origin, event) {
  const id = originProfile(origin);
  return id && event && (event[PROFILE] ?? profiles.DEFAULT_ID) === id ? stripProfile(event) : null;
}
function scopeRpcView(origin, view) {
  const call = (name,args) => Reflect.apply(view[name],view,args);
  return {
    stateChanged(snapshot) { return call("stateChanged",[filterSnapshotForOrigin(origin,snapshot)]); },
    lifecycleChanged(event) { const selected = filterLifecycleForOrigin(origin,event); return selected ? call("lifecycleChanged",[selected]) : Promise.resolve(); },
    onRpcBroken(...args) { return call("onRpcBroken",args); },
    [Symbol.dispose]() { const dispose = view[Symbol.dispose]; if (typeof dispose === "function") return Reflect.apply(dispose,view,[]); }
  };
}
function scopePublisherViews(original,electron) {
  const cache = new Map();
  return {
    *values() {
      const present = new Set();
      for (const [contentsId,view] of original) {
        present.add(contentsId); let entry = cache.get(contentsId);
        if (!entry || entry.source !== view) {
          const wrapped = Object.create(null);
          Object.defineProperty(wrapped,"services",{ get() {
            return Promise.resolve(view.services).then(service => {
              const origin = electron.webContents.fromId(contentsId);
              return { downloads: scopeRpcView(origin,service.downloads),
                [Symbol.dispose]() { const dispose=service[Symbol.dispose]; if(typeof dispose==="function")return Reflect.apply(dispose,service,[]); } };
            });
          } });
          entry={source:view,wrapped}; cache.set(contentsId,entry);
        }
        yield entry.wrapped;
      }
      for (const id of cache.keys()) if (!present.has(id)) cache.delete(id);
    }
  };
}
function multiplex(defaultStore,{electron,createStore}) {
  if (!defaultStore || typeof createStore !== "function" || !electron?.session) throw TypeError("Browser profile download factory is unavailable");
  if (adapters.has(defaultStore)) return adapters.get(defaultStore).facade ?? defaultStore;
  const stores = new Map([[profiles.DEFAULT_ID,defaultStore]]), bindings = new Map();
  let disposed=false,onChange=null,onLifecycle=null,onActive=null;
  const sharedSavePaths=defaultStore.activeSavePaths;
  function wire(store,id) {
    store.activeSavePaths=sharedSavePaths;
    store.setChangeListener(()=>onChange?.());
    store.setLifecycleEventListener(event=>onLifecycle?.({...event,[PROFILE]:id}));
    store.setActiveDownloadChangeListener(()=>onActive?.());
    return store;
  }
  wire(defaultStore,profiles.DEFAULT_ID);
  function storeForProfile(id) {
    if(disposed)throw Error("浏览器下载服务已关闭"); profiles.getProfile(id);
    let store=stores.get(id);
    if(!store){store=wire(createStore(),id);stores.set(id,store);}
    return store;
  }
  function registerSession(args) {
    const session=args?.browserSession,id=profiles.profileIdForSession(session);
    if(!id||!profiles.isBrowserSession(session))throw Error("下载会话不属于浏览器资料");
    const previous=bindings.get(session);if(previous)return previous.store;
    const store=storeForProfile(id);
    if(store.browserSession&&store.browserSession!==session)throw Error("浏览器资料下载会话归属冲突");
    const before=new Set(session.listeners("will-download"));
    store.registerSession(args);
    const listeners=session.listeners("will-download").filter(listener=>!before.has(listener));
    const binding={id,session,store,listeners};bindings.set(session,binding);
    require("./rea-profile-service-lifecycle.cjs").registerProfileCleanup(session,()=>retireProfile(id));
    return store;
  }
  function releaseBinding(binding) {
    binding.store.unsubscribeDownloadHistoryChanged?.();binding.store.unsubscribeDownloadHistoryChanged=null;
    for(const listener of binding.listeners)binding.session.removeListener("will-download",listener);
    binding.store.setChangeListener(null);binding.store.setLifecycleEventListener(null);binding.store.setActiveDownloadChangeListener(null);
    binding.store.browserSession=null;bindings.delete(binding.session);
  }
  function retireProfile(id) {
    const store=stores.get(id);if(!store)return;
    if(store.liveDownloads.size)throw Error("此资料仍有下载正在进行，请停止下载后再删除");
    // B$e owns a temporary view and a 60-second admission timer before an
    // item reaches liveDownloads. Finish only this store's pending admissions.
    for(const pending of [...(store.linkDownloads?.pending?.values() ?? [])])pending.finish(false);
    for(const binding of [...bindings.values()])if(binding.id===id)releaseBinding(binding);
    if(id!==profiles.DEFAULT_ID)stores.delete(id);
  }
  async function getSnapshot() {
    const results=await Promise.all([...stores].map(async([id,store])=>{
      try{profiles.getProfile(id);}catch{return null;}
      const snapshot=await store.getSnapshot();
      try{profiles.getProfile(id);}catch{return null;}
      return {id,snapshot};
    }));
    const downloads=[],unacknowledgedIds=[];
    for(const result of results)if(result){downloads.push(...result.snapshot.downloads.map(row=>({...row,[PROFILE]:result.id})));unacknowledgedIds.push(...result.snapshot.unacknowledgedIds);}
    downloads.sort((a,b)=>b.startedAtMs-a.startedAtMs);
    return {capturedAtMs:Date.now(),downloads,unacknowledgedIds:[...new Set(unacknowledgedIds)]};
  }
  const aggregate={
    registerSession,getSnapshot,storeForProfile,retireProfile,
    getRestartBlockers(){return [...new Set([...stores.values()].flatMap(store=>store.getRestartBlockers()))];},
    hasActiveDownloadForRoute(route){return [...stores.values()].some(store=>store.hasActiveDownloadForRoute(route));},
    reassignActiveDownloadRoute(from,to){for(const store of stores.values())store.reassignActiveDownloadRoute(from,to);},
    setChangeListener(listener){onChange=listener;},setLifecycleEventListener(listener){onLifecycle=listener;},setActiveDownloadChangeListener(listener){onActive=listener;},
    get liveDownloads(){return new Map([...stores.values()].flatMap(store=>[...store.liveDownloads]));},
    get activeSavePaths(){return sharedSavePaths;},
    get browserSession(){return defaultStore.browserSession;},
    dispose(){if(disposed)return;disposed=true;for(const store of stores.values())for(const pending of [...(store.linkDownloads?.pending?.values() ?? [])])pending.finish(false);for(const binding of [...bindings.values()])releaseBinding(binding);onChange=onLifecycle=onActive=null;}
  };
  const facade=new Proxy(aggregate,{get(target,key,receiver){if(key in target)return Reflect.get(target,key,receiver);const value=defaultStore[key];return typeof value==="function"?value.bind(defaultStore):value;}});
  aggregate.facade=facade;
  adapters.set(facade,aggregate);adapters.set(defaultStore,aggregate);
  require("./rea-native-lifetime.cjs").ownCleanup(aggregate.dispose);
  return facade;
}
function viewForOrigin(store,origin) {
  const adapter=adapters.get(store);if(!adapter)return store;
  return new Proxy(Object.create(null),{get(_target,key){
    if(typeof key!=="string"||!methods.has(key))return undefined;
    return (...args)=>{const id=originProfile(origin);if(!id)throw Error("下载窗口的浏览器资料已关闭或变更");
      const selected=adapter.storeForProfile(id),method=selected[key];if(typeof method!=="function")throw Error("下载操作不可用");return Reflect.apply(method,selected,args);};
  }});
}
module.exports={multiplex,viewForOrigin,scopeRpcView,scopePublisherViews,filterSnapshotForOrigin,filterLifecycleForOrigin};
