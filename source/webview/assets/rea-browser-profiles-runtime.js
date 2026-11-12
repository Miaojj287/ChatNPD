// The application still owns browser tab construction, guest adoption, and detach.
// This bridge selects a mounted original RouteScope and asks that original chain
// to create one new, previously bound tab. It does not create a chat/model task.
export function createBrowserProfileOpenBridge({ bridge,createTab,lookupTab,browserPages,moveTab,prepareUsableScope } = {}) {
  const scopes = new Set(), handled = new Set(), retiredRoutes = new Map(), retiringByScope = new WeakMap();
  let unsubscribe, active = null, disposed = false;
  const scopeWaiters=new Set();
  const usableScope=scope=>typeof scope?.get==="function"&&typeof scope?.watch==="function"&&
    ["home","new-thread-panel","client-local-thread","local-thread","remote-thread","chatgpt-thread"].includes(scope.value?.routeKind)&&
    (scope.value.routeKind!=="client-local-thread"||scope.value.persistentWorkspace!=null);
  const latestUsableScope=()=>Array.from(scopes).map(row=>row.scope).findLast(usableScope);
  const notifyScopeWaiters=()=>{for(const notify of [...scopeWaiters])notify();};
  async function waitForUsableScope(previous,signal,deadline){
    if(typeof prepareUsableScope!=="function")throw Error("请先回到首页，再打开浏览器资料。");
    await prepareUsableScope(previous);
    return await new Promise((resolve,reject)=>{
      let timer,settled=false;
      const finish=(error,scope)=>{if(settled)return;settled=true;clearTimeout(timer);scopeWaiters.delete(check);signal.removeEventListener("abort",abort);error?reject(error):resolve(scope);};
      const abort=()=>finish(Error("浏览器资料操作已取消。"));
      const check=()=>{if(signal.aborted||disposed){abort();return;}const scope=latestUsableScope();if(scope)finish(null,scope);};
      timer=setTimeout(()=>finish(Error("首页浏览器入口未及时就绪，请稍后重试。")),Math.max(1,deadline-Date.now()));
      scopeWaiters.add(check);signal.addEventListener("abort",abort,{once:true});check();
    });
  }
  const validId = value => typeof value === "string" && /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i.test(value);
  function requestValid(request) {
    return request && validId(request.requestId) && validId(request.browserTabId) &&
      (request.profileId === "default" || validId(request.profileId)) &&
      request.conversationId === "browser-profile-"+request.profileId &&
      (request.presentation==null||request.presentation==="window"||request.presentation==="tab"&&["about:blank","about:blank#chatnpd-new-tab"].includes(request.url)) &&
      typeof request.url === "string" && request.url.length <= 16384 &&
      (request.url === "about:blank" || request.url === "about:blank#chatnpd-new-tab" || /^(?:https?|chrome):\/\//i.test(request.url));
  }
  const scopeAlive = scope => !disposed && Array.from(scopes).some(row => row.scope === scope);
  function retiredRouteValid(route) {
    return route && validId(route.profileId) && validId(route.browserTabId) &&
      typeof route.conversationId === "string" && !!route.conversationId.trim() &&
      route.conversationId.length <= 512 && !/[\u0000-\u001f\u007f-\u009f]/.test(route.conversationId);
  }
  function retireForScope(scope) {
    if (!scopeAlive(scope)) return;
    let retiring = retiringByScope.get(scope);
    if (!retiring) { retiring = new Set(); retiringByScope.set(scope,retiring); }
    for (const [tabId,route] of retiredRoutes) {
      if (retiring.has(tabId)) continue;
      try {
        const found = lookupTab(scope,tabId);
        if (!found || found.browserTabId !== tabId || typeof found.controller?.closeTab !== "function") continue;
        const stored = scope.get(found.controller.tabById$,found.tab.tabId);
        if (!stored || stored.dndId !== found.tab.dndId) continue;
        const conversationId = stored.props?.browserConversationId;
        if (conversationId != null && conversationId !== route.conversationId) continue;
        retiring.add(tabId);
        let result;
        try { result = found.controller.closeTab(scope,found.tab.tabId,{recordCloseUndo:false}); }
        catch { retiring.delete(tabId); continue; }
        Promise.resolve(result).catch(() => {}).finally(() => { retiring.delete(tabId); });
      } catch { /* A retained RouteScope can be disposing; other tabs stay intact. */ }
    }
  }
  function watchRetired(registration) {
    if (typeof registration.offRetired === "function") registration.offRetired();
    registration.offRetired = undefined;
    if (!retiredRoutes.size || disposed) return;
    let scheduled = false;
    const queue = () => {
      if (scheduled) return; scheduled = true;
      queueMicrotask(() => { scheduled = false; if (scopes.has(registration)) retireForScope(registration.scope); });
    };
    try {
      registration.offRetired = registration.scope.watch(() => {
        // Depend on the original storedTabs$ so restored deleted tabs are also
        // retired after startup; actions run after the read-only watch callback.
        for (const tabId of retiredRoutes.keys()) lookupTab(registration.scope,tabId);
        queue();
      });
    } catch { /* The next mounted original scope will receive the tombstones. */ }
    queue();
  }
  async function acknowledge(request,success,error) {
    if (typeof bridge?.ackOpen !== "function") return;
    try { await bridge.ackOpen({requestId:request.requestId,success,...error ? {error} : {}}); }
    catch { /* The owner or pending request may already have closed. */ }
  }
  function registeredMainTab(scope,request,signal,deadline) {
    return new Promise((resolve,reject)=>{
      let settled=false,timer,offPages,offScope,inFlight=false,changedWhilePending=false,created=null;
      const finish=(error,found)=>{
        if(settled)return;settled=true;clearTimeout(timer);
        if(typeof offPages==="function")offPages();if(typeof offScope==="function")offScope();
        signal.removeEventListener("abort",abort);error?reject(error):resolve(found);
      };
      const abort=()=>finish(Error("浏览器资料操作已取消。"));
      const queueCheck=()=>{if(settled)return;if(inFlight){changedWhilePending=true;return;}queueMicrotask(check);};
      async function check() {
        if(settled)return;
        if(signal.aborted||!scopeAlive(scope)){abort();return;}
        if(inFlight){changedWhilePending=true;return;}
        let found;
        try {
          found=lookupTab(scope,request.browserTabId);
          if(!found||found.browserTabId!==request.browserTabId)return;
          const stored=scope.get(found.controller.tabById$,found.tab.tabId);
          if(!stored||stored.dndId!==found.tab.dndId||stored.props?.browserConversationId!==request.conversationId||stored.props?.browserTabId!==request.browserTabId) {
            finish(Error("浏览器标签页归属已变化，请重新打开资料。"));return;
          }
          if(!created)created={tabId:found.tab.tabId,dndId:found.tab.dndId};
          if(created.tabId!==found.tab.tabId||created.dndId!==found.tab.dndId){finish(Error("浏览器标签页已变化，请重新打开资料。"));return;}
          if(typeof browserPages.getSnapshot!=="function"){finish(Error("浏览器标签页状态尚未连接。"));return;}
          const snapshot=browserPages.getSnapshot(request.conversationId,request.browserTabId);
          if(!snapshot||typeof snapshot!=="object")return;
          if(typeof bridge?.ackOpen!=="function"){finish(Error("浏览器资料登记服务尚未就绪。"));return;}
          // This is a proposal after the original Tab/snapshot appears. Main
          // rechecks its actual Thread/Page, source window, route and Profile.
          // No native target, frame or account success is acknowledged here.
          inFlight=true;changedWhilePending=false;
          const receipt=await bridge.ackOpen({requestId:request.requestId,success:true,presentation:"tab"});
          if(settled)return;
          if(signal.aborted||!scopeAlive(scope)){abort();return;}
          const current=lookupTab(scope,request.browserTabId),storedNow=current&&scope.get(current.controller.tabById$,current.tab.tabId);
          if(!current||current.tab.tabId!==created.tabId||current.tab.dndId!==created.dndId||storedNow?.dndId!==created.dndId||
            storedNow.props?.browserConversationId!==request.conversationId||storedNow.props?.browserTabId!==request.browserTabId) {
            finish(Error("浏览器标签页登记期间归属已变化。"));return;
          }
          if(receipt?.accepted===true&&receipt.tabRegistered===true){finish(null,current);return;}
          if(receipt?.accepted!==false||receipt.pending!==true)finish(Error("浏览器标签页尚未完成主窗口登记。"));
        }catch{finish(Error("浏览器标签页主窗口登记未能完成。"));}
        finally {inFlight=false;if(!settled&&changedWhilePending){changedWhilePending=false;queueMicrotask(check);}}
      }
      timer=setTimeout(()=>finish(Error("浏览器资料标签页未及时就绪，请稍后重试。")),Math.max(1,deadline-Date.now()));
      signal.addEventListener("abort",abort,{once:true});
      try {
        offPages=browserPages.subscribe(queueCheck);
        offScope=scope.watch(()=>{lookupTab(scope,request.browserTabId);queueCheck();});
        queueCheck();
      }catch{finish(Error("浏览器资料标签页状态尚未就绪。"));}
    });
  }
  function attached(scope,request,signal,deadline) {
    return new Promise((resolve,reject) => {
      let settled = false, timer,offPages,offScope;
      function finish(error,value) {
        if (settled) return; settled = true; clearTimeout(timer);
        if (typeof offPages === "function") offPages();
        if (typeof offScope === "function") offScope();
        signal.removeEventListener("abort",abort);
        error ? reject(error) : resolve(value);
      }
      function abort() { finish(Error("浏览器资料操作已取消。")); }
      function check() {
        if (settled) return;
        if (signal.aborted || !scopeAlive(scope)) { abort(); return; }
        try {
          const found = lookupTab(scope,request.browserTabId);
          if (!found || !browserPages.pages.hasAttachedWebview(request.conversationId,request.browserTabId)) return;
          if (scope.get(found.controller.tabById$,found.tab.tabId)?.dndId !== found.tab.dndId) {
            finish(Error("浏览器标签页已变化，请重新打开资料。")); return;
          }
          if (!found.tab.tabType?.windowTransfer?.canTransfer(scope,found.tab.props)) return;
          finish(null,found);
        } catch { finish(Error("浏览器标签页尚不能打开为独立窗口。")); }
      }
      timer = setTimeout(() => finish(Error("浏览器资料窗口未及时就绪，请稍后重试。")),Math.max(1,deadline-Date.now()));
      signal.addEventListener("abort",abort,{once:true});
      try {
        offPages = browserPages.subscribe(check);
        offScope = scope.watch(() => {
          // Read original storedTabs$ inside the watcher so it observes tab
          // creation/closure as well as guest attachment notifications.
          lookupTab(scope,request.browserTabId);
          queueMicrotask(check);
        });
        check();
      } catch { finish(Error("浏览器资料窗口尚未就绪，请稍后重试。")); }
    });
  }
  async function open(request) {
    if (disposed || !requestValid(request)) return;
    if (handled.has(request.requestId)) return;
    handled.add(request.requestId);
    while (handled.size > 100) handled.delete(handled.values().next().value);
    if (active) { await acknowledge(request,false,"另一套浏览器资料正在打开，请稍后重试。"); return; }
    const previous = Array.from(scopes).at(-1)?.scope;
    if (!previous) { await acknowledge(request,false,"请回到主窗口，再打开浏览器资料。"); return; }
    const task = {requestId:request.requestId,scope:null,controller:new AbortController()}; active = task;
    const deadline = Date.now()+20000;
    try {
      const scope=latestUsableScope()??await waitForUsableScope(previous,task.controller.signal,deadline);
      task.scope=scope;
      const tabId = createTab(scope,{browserConversationId:request.conversationId,browserTabId:request.browserTabId,
        initialUrl:request.url,revealAndFocus:true,source:"manual",initiator:"app_menu",target:"right"});
      if (tabId !== request.browserTabId) throw Error("无法创建浏览器资料标签页。");
      if(request.presentation==="tab") {
        await registeredMainTab(scope,request,task.controller.signal,deadline);
        return;
      }
      const found = await attached(scope,request,task.controller.signal,deadline);
      if (!scopeAlive(scope) || task.controller.signal.aborted) throw Error("浏览器资料操作已取消。");
      let timer;
      try {
        const result = await Promise.race([
          moveTab(scope,found.controller,found.tab,null),
          new Promise((_,reject) => { timer = setTimeout(() => reject(Error("独立浏览窗口未及时完成，请检查已打开的窗口。")),Math.max(1,deadline-Date.now())); })
        ]);
        if (result !== "moved") throw Error(result === "closed" ? "浏览器资料窗口已关闭。" : "暂时无法打开独立浏览窗口，请稍后重试。");
      } finally { clearTimeout(timer); }
      // A dispatch, attached guest, or API return alone does not mean moved.
      // Only the original source receiver's actual moved result is acknowledged.
      await acknowledge(request,true);
    } catch (error) {
      await acknowledge(request,false,typeof error?.message === "string" ? error.message.slice(0,500) : "无法打开浏览器资料。");
    } finally { if (active === task) active = null; }
  }
  return {
    retireTabs(routes) {
      if (disposed || !Array.isArray(routes)) return;
      let changed = false;
      for (const route of routes) {
        if (!retiredRouteValid(route)) continue;
        const previous = retiredRoutes.get(route.browserTabId);
        // A conflicting backend identity cannot authorize closing a different tab.
        if (previous && (previous.profileId !== route.profileId || previous.conversationId !== route.conversationId)) continue;
        if (!previous) { retiredRoutes.set(route.browserTabId,{profileId:route.profileId,conversationId:route.conversationId,browserTabId:route.browserTabId}); changed = true; }
      }
      if (changed) for (const registration of scopes) watchRetired(registration);
      else for (const registration of scopes) retireForScope(registration.scope);
    },
    register(scope) {
      if (disposed) return () => {};
      const registration = {scope}; scopes.add(registration); notifyScopeWaiters();
      watchRetired(registration);
      if (!unsubscribe && typeof bridge?.onOpenRequest === "function") unsubscribe = bridge.onOpenRequest(request => { void open(request); });
      return () => {
        scopes.delete(registration); notifyScopeWaiters();
        if (typeof registration.offRetired === "function") registration.offRetired();
        if (active?.scope === scope && !Array.from(scopes).some(row => row.scope === scope)) active.controller.abort();
        if (!scopes.size && typeof unsubscribe === "function") { unsubscribe(); unsubscribe = undefined; }
      };
    },
    dispose() {
      disposed = true; active?.controller.abort();
      for (const registration of scopes) if (typeof registration.offRetired === "function") registration.offRetired();
      scopes.clear(); notifyScopeWaiters(); retiredRoutes.clear();
      if (typeof unsubscribe === "function") unsubscribe();
      unsubscribe = undefined;
    }
  };
}
