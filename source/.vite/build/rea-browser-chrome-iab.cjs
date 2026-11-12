"use strict";

// Called only from the original P4e constructor. Registry routes, peer
// authorization and the original session/turn/Dot claim maps remain owners.
const {randomUUID}=require("node:crypto");
const {createChromeIabPageTransport}=require("./chrome-iab-page-transport.cjs");
const KIND="official-chrome";
const object=value=>value&&typeof value==="object"&&!Array.isArray(value);
const fault=(code,message)=>Object.assign(Error(message),{code});
const invoke=(callback,value)=>{try{const result=callback(value);if(result?.then)Promise.resolve(result).catch(()=>{});}catch{}};
const identityKeys=["profileId","engineGeneration","targetGeneration","nativeProfileOwnerKey","targetId","rootSessionId"];

function createChromeIabAdapter(api,hooks) {
  const controls=new Map(),transports=new WeakMap(),captureLeases=new Set();
  const isChrome=value=>value?.backendKind===KIND||value?.chromePage?.backendKind===KIND||api.tabRuntimesById.get(value?.cdpTabId)?.backendKind===KIND;
  const runtime=tab=>api.tabRuntimesById.get(tab.cdpTabId);
  const pageOf=tab=>tab.chromePage??runtime(tab)?.chromePage;
  const samePage=(left,right)=>left?.backend===right?.backend&&left?.pageKey===right?.pageKey&&identityKeys.every(key=>left?.binding?.[key]===right?.binding?.[key]);
  function requirePhysicalPage(page) {
    if(!object(page)||page.backendKind!==KIND||page.binding?.role!=="page"||page.binding.backendKind!==KIND||
        typeof page.browserTabId!=="string"||typeof page.pageKey!=="string"||typeof page.routeKey!=="string"||
        typeof page.backend?.getPhysicalCdpBinding!=="function")throw fault("chrome_iab_page_unavailable","Actual ordinary Chrome page is unavailable");
    const binding=page.backend.getPhysicalCdpBinding({route:page.binding.route});
    if(identityKeys.some(key=>binding[key]!==page.binding[key]))throw fault("chrome_iab_page_changed","Actual Chrome page owner changed");
    return {page,binding};
  }
  function requirePage(page) {
    requirePhysicalPage(page);
    return {page,binding:page.backend.getCdpBinding({route:page.binding.route})};
  }
  const isLive=page=>page?.backendKind===KIND&&page.backend?.isNativeLive?.({route:page.binding?.route,binding:page.binding})===true;
  function sessionIsChrome(session) {
    const host=api.getBrowserHost(session);
    return host?.getBrowserUseBackendKind?.()===KIND||host?.getTabsForBrowserUse?.().some(info=>info.backendKind===KIND)===true;
  }
  const newTabIsChrome=session=>api.getBrowserHost(session)?.getBrowserUseBackendKind?.()===KIND;
  const tabIsChrome=(session,tab)=>{
    const committed=api.getBrowserHost(session)?.getBrowserUseBackendKind?.(tab.browserTabId);
    return committed==null?isChrome(tab):committed===KIND;
  };
  function requestIsChrome(session,request) {
    api.ensureBrowserUseSessionRoute(session);
    const id=request?.target?.tabId??request?.tabId;
    if(id==null)return newTabIsChrome(session);
    api.updateTabsForSession(session);const tab=api.tabsById.get(id),host=api.getBrowserHost(session);
    return tab?.routeKey===host?.routeKey&&tabIsChrome(session,tab);
  }
  function current(session,tab,{policy=true,document=false}={}) {
    const signal=api.requestControlSignals.get(session);signal?.throwIfAborted();
    api.ensureBrowserUseSessionRoute(session);api.requireBrowserUseTab(session,tab.cdpTabId);
    const host=api.getRequiredBrowserHost(session),page=host.getPageForBrowserUse(tab.browserTabId);
    const expected=pageOf(tab),value=requirePage(page);
    if(page.pageKey!==tab.pageKey||page.routeKey!==tab.routeKey||page.browserTabId!==tab.browserTabId||page.backend!==expected?.backend||
        identityKeys.some(key=>value.binding[key]!==expected?.binding?.[key])||document&&value.binding.documentGeneration!==expected.binding.documentGeneration)
      throw fault("chrome_iab_page_changed","Browser route is no longer attached to this actual Chrome page");
    if(policy) {
      host.activateBrowserUseNavigationRestriction(tab.pageKey);
      host.assertBrowserUseNavigationAllowed(tab.pageKey,value.binding.committedUrl);
    }
    return {...value,host,signal};
  }
  function controlAllowed(control,context,{detached=false}={}) {
    if(api.disposed||context.session!==control.session||context.request.session_id!==control.session.conversationId||
        context.request.turn_id!==control.session.turnId||api.tabCommandOwners.get(control.tab.cdpTabId)!==control.owner||
        api.requestControlSignals.get(control.session)!==control.signal||control.signal.aborted)return false;
    try {
      api.ensureBrowserUseSessionRoute(control.session);api.requireBrowserUseTab(control.session,control.tab.cdpTabId);
      if(detached)return identityKeys.every(key=>context.binding[key]===control.binding[key]);
      const value=current(control.session,control.tab);
      if(context.target) {
        if(typeof context.target.committedUrl!=="string")return false;
        value.host.assertBrowserUseNavigationAllowed(control.tab.pageKey,context.target.committedUrl);
      }
      return identityKeys.every(key=>value.binding[key]===context.binding[key]);
    }catch{return false;}
  }
  function transport(backend) {
    let value=transports.get(backend);if(value)return value;
    value=createChromeIabPageTransport({backend,readCurrentBinding:route=>backend.getCdpBinding({route}),
      refreshCurrentBinding:(route,options)=>backend.readCdpBinding({route,...options}),
      assertOriginalMethodAllowed:method=>{
        hooks.methodAllowed(method);
        if(method.startsWith("Fetch."))throw fault("chrome_iab_private_policy_method","Navigation interception is owned by the original page policy");
      },
      resolveOwnedTarget:(binding,selection,options)=>backend.readRelatedSession({route:binding.route},selection,options),
      resolveOwnedEventSource:(binding,event)=>backend.resolveEventSource({route:binding.route},event),
      subscribeOwnedPageClosed:(binding,callback)=>backend.subscribeOwnedPageClosed(binding,callback),
      executeNavigation:({request,assertCurrent})=>backend.executeNavigationCdp({...request,assertCurrent}),
      executeInput:({request,assertCurrent})=>backend.executeInputCdp({...request,assertCurrent})});
    transports.set(backend,value);return value;
  }
  function callScope(session,tab) {
    const value=current(session,tab),control=controls.get(tab.cdpTabId);
    if(!control||control.session!==session)throw fault("chrome_iab_control_released","Original browser command control is unavailable");
    const selected=transport(value.page.backend),scope=selected.bindAuthorizedCall({session,
      request:{session_id:session.conversationId,turn_id:session.turnId},tab,binding:value.binding,signal:value.signal,
      assertOriginalControl:context=>controlAllowed(control,context),
      assertOriginalDetachedControl:context=>controlAllowed(control,context,{detached:true})});
    return {selected,scope,control,value};
  }
  function mark(session,tab) {
    const value=current(session,tab),owner=Symbol("chrome-iab-command-owner"),hadEvents=api.debuggerListeners.get(tab.cdpTabId)?.backendKind===KIND;
    if(hadEvents)unregisterEvents(tab);
    api.rememberBrowserHost(value.host);value.host.setBrowserUseActive(true,tab.browserTabId);tab.sessionControlled=true;
    api.tabCommandOwners.set(tab.cdpTabId,owner);api.applyPendingCapabilityIntents(value.host,tab.browserTabId);captureLeases.add(tab.cdpTabId);
    controls.set(tab.cdpTabId,{session,signal:value.signal,tab,owner,binding:value.binding,policyOwner:owner});
    if(hadEvents)registerEvents(tab);
  }
  async function installPolicy(session,tab) {
    const value=current(session,tab),control=controls.get(tab.cdpTabId);
    if(!control||control.session!==session)throw fault("chrome_iab_control_released","Original browser control changed");
    await value.page.backend.installIabNavigationPolicy({route:value.binding.route,owner:control.policyOwner,validateUrl:url=>{
      if(!controlAllowed(control,{session,request:{session_id:session.conversationId,turn_id:session.turnId},binding:control.binding,tab}))return false;
      try{value.host.assertBrowserUseNavigationAllowed(tab.pageKey,url);return true;}catch{return false;}
    }});
    current(session,tab);
  }
  function update(page,routeKey,lifetime) {
    const actual=requirePhysicalPage(page),id=api.tabIdsByRouteTabKey.get(hooks.routeTabKey(routeKey,page.browserTabId));
    const prior=id==null?null:api.tabsById.get(id),old=id==null?null:api.tabRuntimesById.get(id);
    if(old&&(old.backendKind!==KIND||old.chromePage?.backend!==page.backend||identityKeys.some(key=>old.chromePage.binding[key]!==actual.binding[key]))) {
      const previous=prior??{cdpTabId:id};api.cleanupDebuggerForTabBestEffort(previous,"page-replaced").catch(()=>{});api.unregisterPageStateListener(previous);
      if(old.pageKey!==page.pageKey&&api.tabIdsByPageKey.get(old.pageKey)===id)api.tabIdsByPageKey.delete(old.pageKey);
    }
    const info=api.updateTabForInfo({active:page.active,browserTabId:page.browserTabId,lifetime,
      sessionControlled:prior?.sessionControlled??false,title:page.title,url:page.url,backendKind:KIND},routeKey);
    const handle={...page,binding:actual.binding},tab={...info,backendKind:KIND,pageKey:page.pageKey,chromePage:handle};
    api.tabsById.set(tab.cdpTabId,tab);api.tabRuntimesById.set(tab.cdpTabId,{backendKind:KIND,pageKey:page.pageKey,chromePage:handle});
    api.tabIdsByPageKey.set(page.pageKey,tab.cdpTabId);registerState(tab);return tab;
  }
  function serialize(tab) {
    const page=pageOf(tab);let value,binding;
    try{binding=requirePage(page).binding;value=page.backend.state({route:binding.route});}catch{}
    return {id:tab.cdpTabId,providerTabId:tab.browserTabId,sessionControlled:tab.sessionControlled,
      title:hooks.title(value?.title??"",value?.url??"",tab.title,tab.url),active:tab.cdpTabId===api.selectedTabIdsByRouteKey.get(tab.routeKey),
      url:binding?hooks.url(binding.committedUrl,undefined,tab.lifetime):undefined};
  }
  function unregisterState(tab) {
    const value=api.pageStateListeners.get(tab.cdpTabId);if(value?.backendKind!==KIND)return;
    api.pageStateListeners.delete(tab.cdpTabId);try{value.off();}catch{}
  }
  function registerState(tab) {
    const page=pageOf(tab),prior=api.pageStateListeners.get(tab.cdpTabId);
    if(prior?.backendKind===KIND&&prior.pageKey===page.pageKey)return;
    if(prior)api.unregisterPageStateListener(tab);
    const off=page.backend.subscribeState({route:page.binding.route},state=>{
      const saved=api.tabRuntimesById.get(tab.cdpTabId),info=api.tabsById.get(tab.cdpTabId);
      if(saved?.backendKind!==KIND||saved.pageKey!==page.pageKey||!info)return;
      if(state.closed){unregisterState(tab);return;}
      info.url=hooks.navigationUrl(info.url,state.url,info.url,info.lifetime);info.title=state.title||info.title;
    });
    api.pageStateListeners.set(tab.cdpTabId,{backendKind:KIND,pageKey:page.pageKey,off});
  }
  function unregisterEvents(tab) {
    const value=api.debuggerListeners.get(tab.cdpTabId);if(value?.backendKind!==KIND)return;
    api.debuggerListeners.delete(tab.cdpTabId);try{value.off();}catch{}value.selected.release(value.scope);api.forgetDebuggerTargetSessionsForTab(tab);
  }
  function registerEvents(tab) {
    if(api.debuggerListeners.has(tab.cdpTabId))return;
    const control=controls.get(tab.cdpTabId);if(!control)throw fault("chrome_iab_control_released","Original browser event control is unavailable");
    const scope=callScope(control.session,tab),off=scope.selected.subscribeCdp(scope.scope,{event:event=>{
      if(api.debuggerListeners.get(tab.cdpTabId)?.scope!==scope.scope)return;
      if(object(event.params))api.recordDebuggerTargetEvent(tab,event.method,event.params);api.emitCdpEvent(event);
    },detached:notice=>{unregisterEvents(tab);unregisterState(tab);for(const listener of api.cdpDetachListeners)invoke(listener,notice);}});
    api.debuggerListeners.set(tab.cdpTabId,{backendKind:KIND,pageKey:tab.pageKey,off,...scope});
  }
  async function detach(tab,{notify=true}={}) {
    const page=pageOf(tab),control=controls.get(tab.cdpTabId);unregisterEvents(tab);captureLeases.delete(tab.cdpTabId);
    if(page?.backend) {
      await page.backend.releaseInputForIab({route:page.binding.route}).catch(()=>{});
      if(control)await page.backend.releaseIabNavigationPolicy({route:page.binding.route,owner:control.policyOwner}).catch(()=>{});
    }
    const retained=runtime(tab)?.chromePage,stillOwns=(!retained||samePage(retained,page))&&controls.get(tab.cdpTabId)===control;
    if(stillOwns){controls.delete(tab.cdpTabId);api.forgetDebuggerTargetSessionsForTab(tab);if(notify)for(const listener of api.cdpDetachListeners)invoke(listener,{tabId:tab.cdpTabId});}
  }
  async function restoreClipboards(tab) {
    const page=pageOf(tab);if(!isLive(page))return;
    let binding;
    try{binding=await page.backend.readCdpBinding({route:page.binding.route,timeoutMs:3000});}catch{return;}
    if(identityKeys.some(key=>binding[key]!==page.binding[key]))return;
    const rows=[{},...page.backend.relatedTargets({route:binding.route}).map(info=>({targetId:info.targetId,sessionId:info.sessionId}))];
    await Promise.allSettled(rows.map(async selection=>{
      const actual=await page.backend.readRelatedSession({route:binding.route},selection,{timeoutMs:3000});
      await page.backend.executeCdp({route:binding.route,method:"Runtime.evaluate",params:{expression:"globalThis.__browserUseClipboardBridge?.cleanup()"},sessionId:actual.sessionId,timeoutMs:3000});
    }));
  }
  function remove(tab,releaseClaim=true) {
    if(releaseClaim)api.releaseDotTab(tab);captureLeases.delete(tab.cdpTabId);unregisterState(tab);unregisterEvents(tab);
    const page=runtime(tab);if(page&&api.tabIdsByPageKey.get(page.pageKey)===tab.cdpTabId)api.tabIdsByPageKey.delete(page.pageKey);
    api.tabsById.delete(tab.cdpTabId);api.tabRuntimesById.delete(tab.cdpTabId);api.tabCommandOwners.delete(tab.cdpTabId);controls.delete(tab.cdpTabId);
    if(api.selectedTabIdsByRouteKey.get(tab.routeKey)===tab.cdpTabId)api.selectedTabIdsByRouteKey.delete(tab.routeKey);
  }
  function clearRuntime(tab) {
    captureLeases.delete(tab.cdpTabId);unregisterState(tab);unregisterEvents(tab);
    const value=runtime(tab);if(value&&api.tabIdsByPageKey.get(value.pageKey)===tab.cdpTabId)api.tabIdsByPageKey.delete(value.pageKey);
    api.tabRuntimesById.delete(tab.cdpTabId);controls.delete(tab.cdpTabId);delete tab.chromePage;delete tab.pageKey;
  }
  async function close(tab) {
    const page=pageOf(tab);requirePhysicalPage(page);await detach(tab);
    const host=api.hostsByRouteKey.get(tab.routeKey);
    const receipt=typeof page.closePage==="function"?await page.closePage():await host?.closePageForBrowserUse(tab.browserTabId);
    const result=receipt?.closed===true?receipt:await page.backend.close({route:page.binding.route,binding:page.binding,reason:"iab-tab-close"});
    if(result.closed!==true)throw fault("chrome_iab_close_pending","Actual Chrome tab close is unconfirmed");
    const retained=runtime(tab)?.chromePage;
    if(retained&&!samePage(retained,page))throw fault("chrome_iab_page_changed","Closed page has been replaced by another actual Chrome page");
    api.forgetRouteTabId(tab);remove(tab);return result;
  }
  async function release(tab) {
    const page=pageOf(tab);await detach(tab);await api.hostsByRouteKey.get(tab.routeKey)?.releasePageForBrowserUse(tab.browserTabId);
    const retained=runtime(tab)?.chromePage;if(!retained||samePage(retained,page))remove(tab);
  }
  async function create(session) {
    const host=api.getRequiredBrowserHost(session),browserTabId=`browser-use:${randomUUID()}`,signal=api.requestControlSignals.get(session);let claim,page;
    signal?.throwIfAborted();
    if(session.browserSurface==="dot") {
      if(typeof session.turnId!=="string"||!session.turnId.length)throw Error("createTab requires a turn_id");
      claim=api.dotTabClaims.claim(host.routeKey,browserTabId,{owner:api.dotClaimOwner,sessionId:session.conversationId,turnId:session.turnId});
    }
    try {
      host.setBrowserUseActive(true,browserTabId);api.applyPendingCapabilityIntents(host,browserTabId);
      page=await host.openPageForBrowserUse({browserTabId,createPanelTab:true,startingUrl:api.initialPageUrl});signal?.throwIfAborted();
      if(api.disposed||claim&&(claim.releasing||api.dotTabClaims.get(host.routeKey,browserTabId)!==claim))throw Error("Dot tab claim ended while creating the tab");
      const tab=update(page,host.routeKey,"temporary");mark(session,tab);await installPolicy(session,tab);
      api.selectedTabIdsByRouteKey.set(tab.routeKey,tab.cdpTabId);return serialize(tab);
    }catch(error) {
      if(page&&isLive(page))await page.backend.close({route:page.binding.route,binding:page.binding,reason:"iab-create-canceled"}).catch(()=>{});
      if(!claim||api.dotTabClaims.get(host.routeKey,browserTabId)===claim) {
        if(claim)api.dotTabClaims.release(host.routeKey,browserTabId,claim);host.setBrowserUseActive(false,browserTabId);await host.closePageForBrowserUse(browserTabId);
      }
      throw error;
    }
  }
  async function ready(tab) {
    const {page}=requirePhysicalPage(pageOf(tab));await page.backend.readCdpBinding({route:page.binding.route,signal:controls.get(tab.cdpTabId)?.signal,timeoutMs:api.pageReadyTimeoutMs});
    requirePage(page);return;
  }
  async function requireLive(session,tab) {
    const host=api.getRequiredBrowserHost(session);let page=host.getPageForBrowserUse(tab.browserTabId);
    if(!page||!isLive(page))page=await host.openPageForBrowserUse({browserTabId:tab.browserTabId});
    api.requestControlSignals.get(session)?.throwIfAborted();return update(page,tab.routeKey,tab.lifetime);
  }
  function bounded(promise,timeoutMs,signal) {
    let timer,abort;
    const deadline=new Promise((_resolve,reject)=>{
      timer=setTimeout(()=>reject(fault("chrome_command_timeout","Browser operation timed out")),Math.max(1,timeoutMs));
      abort=()=>reject(fault("chrome_command_canceled","Original browser control has been released"));
      signal?.addEventListener("abort",abort,{once:true});if(signal?.aborted)abort();
    });
    return Promise.race([promise,deadline]).finally(()=>{clearTimeout(timer);signal?.removeEventListener("abort",abort);});
  }
  async function execute(session,request) {
    const tab=await api.getTabForCommand(session,request);await ready(tab);const value=current(session,tab);let pending=false;
    let url=hooks.navigation(request);const history=hooks.historyId(request);
    if(url==null&&history!=null)url=await historyUrl(session,tab,history);
    try {
      if(request.method==="Page.close"){
        hooks.methodAllowed(request.method);
        if(hooks.targetSelectionIsRelated(tab,request.target??{}))throw Error("Page.close can only close the current App browser tab");
        await close(tab);return {};
      }
      if(request.method==="Page.bringToFront"||request.method==="Target.activateTarget")return focus(session,tab,request);
      if(url!=null){value.host.assertBrowserUseNavigationAllowed(tab.pageKey,url);value.host.trackPendingBrowserUseNavigation(tab.pageKey,url);pending=true;}
      if(hooks.isEmulated(request.method))return emulated(session,tab,request);
      hooks.methodAllowed(request.method);await api.attachForBrowserUse(session,{tabId:tab.cdpTabId});await ready(tab);current(session,tab);
      const control=controls.get(tab.cdpTabId);if(control?.session!==session)throw fault("chrome_iab_control_released","Original browser control changed");
      await installPolicy(session,tab);
      const timeoutMs=hooks.timeout(request.timeoutMs,api.cdpCommandTimeoutMs),deadline=Date.now()+timeoutMs;
      if(value.host.waitForPendingDebuggerSync)await bounded(value.host.waitForPendingDebuggerSync(tab.browserTabId),Math.max(1,deadline-Date.now()),value.signal);
      current(session,tab);
      const call=callScope(session,tab);
      try {
        if(request.method.startsWith("Input."))await call.selected.executeCdp(call.scope,{method:"Emulation.setFocusEmulationEnabled",commandParams:{enabled:true},timeoutMs:Math.max(1,deadline-Date.now())});
        return await call.selected.executeCdp(call.scope,{method:request.method,commandParams:request.commandParams??{},target:request.target??{},timeoutMs:Math.max(1,deadline-Date.now())});
      }finally{call.selected.release(call.scope);}
    }catch(error) {
      if(pending&&!value.signal.aborted)value.host.clearPendingBrowserUseNavigation(tab.pageKey);
      if(error.code==="chrome_command_timeout"&&request.preserveDebuggerOnTimeout!==true)await detach(tab);
      throw error;
    }
  }
  async function send(tab,method,params={},target={},timeoutMs=api.cdpCommandTimeoutMs) {
    const control=controls.get(tab.cdpTabId);if(!control)throw fault("chrome_iab_control_released","Original browser control is unavailable");
    if(method==="Page.close") {
      current(control.session,tab);hooks.methodAllowed(method);
      if(hooks.targetSelectionIsRelated(tab,target))throw Error("Page.close can only close the current App browser tab");
      await close(tab);return {};
    }
    if(method==="Page.bringToFront"||method==="Target.activateTarget")return focus(control.session,tab,{method,commandParams:params,target});
    const call=callScope(control.session,tab);
    try{return await call.selected.executeCdp(call.scope,{method,commandParams:params,target,timeoutMs});}finally{call.selected.release(call.scope);}
  }
  async function historyUrl(session,tab,entryId) {
    current(session,tab);const page=pageOf(tab),data=await page.backend.executeCdp({route:page.binding.route,method:"Page.getNavigationHistory",params:{},signal:api.requestControlSignals.get(session),timeoutMs:api.cdpCommandTimeoutMs});
    current(session,tab);const url=data.entries?.find(entry=>entry.id===entryId)?.url;if(typeof url!=="string")throw Error("Navigation history entry is unavailable");return url;
  }
  async function frameTargets(session,tab) {
    current(session,tab);const page=pageOf(tab),rows=page.backend.relatedTargets({route:page.binding.route}).filter(hooks.isFrameTarget);
    const values=await Promise.allSettled(rows.map(async info=>{
      const actual=await page.backend.readRelatedSession({route:page.binding.route},{sessionId:info.sessionId,targetId:info.targetId},{signal:api.requestControlSignals.get(session),timeoutMs:5000});
      const host=current(session,tab).host;host.assertBrowserUseNavigationAllowed(tab.pageKey,actual.committedUrl);
      return {...actual.targetInfo,tabId:tab.cdpTabId};
    }));return values.filter(value=>value.status==="fulfilled").map(value=>value.value);
  }
  async function emulated(session,tab,request) {
    current(session,tab);
    if(request.method==="Target.getTargetInfo") {
      if(hooks.targetSelectionIsRelated(tab,request.target??{})||request.commandParams?.targetId!==undefined&&request.commandParams.targetId!==hooks.logicalTargetId(tab))throw Error("Target.getTargetInfo can only read the current in-app browser tab");
      return {targetInfo:{...hooks.logicalTargetInfo(tab),attached:true,url:requirePage(pageOf(tab)).binding.committedUrl}};
    }
    if(request.method==="Target.getTargets")return {targetInfos:[...[...api.tabsById.values()].filter(value=>value.routeKey===tab.routeKey).map(hooks.logicalTargetInfo),...await frameTargets(session,tab)]};
    if(request.method==="Target.closeTarget") {
      if(hooks.closeTargetId(request)!==hooks.logicalTargetId(tab))throw Error("Target.closeTarget can only close the current in-app browser tab");
      if(session.browserSurface==="dot")api.requireBrowserUseTab(session,tab.cdpTabId);await close(tab);return {success:true};
    }
    throw Error("Unsupported logical target command");
  }
  async function committed(request) {
    return api.runLoggedRequest(request,"getCommittedTabUrl",async session=>{
      const tab=await api.getTab(session,request.tabId);await ready(tab);const value=current(session,tab);
      return value.binding.committedUrl||undefined;
    });
  }
  async function mouse(request) {
    hooks.cursorValidate("moveMouse",request);const session=api.requireBrowserUseSession(request);api.recordBrowserUseTurn(session,request);
    const tab=await api.getTab(session,request.tabId);mark(session,tab);
    await send(tab,"Input.dispatchMouseEvent",{type:"mouseMoved",x:request.x,y:request.y});
  }
  async function focus(session,tab,request) {
    await ready(tab);current(session,tab);
    if(request.method==="Target.activateTarget"&&request.commandParams?.targetId!==hooks.logicalTargetId(tab))throw Error("Target.activateTarget can only focus the current App browser tab");
    if(hooks.targetSelectionIsRelated(tab,request.target??{}))throw Error("App browser focus cannot select a native related target");
    await api.focusTab({session_id:session.conversationId,turn_id:session.turnId,browser_surface:session.browserSurface,orbit_id:session.orbitId,tabId:tab.cdpTabId});
    current(session,tab);return {};
  }
  async function list(session) {
    const rows=api.updateTabsForSession(session).filter(tab=>session.browserSurface!=="dot"||api.ownsDotTab(session,tab));
    const host=api.getRequiredBrowserHost(session),selected=api.selectedTabIdsByRouteKey.get(host.routeKey),active=rows.find(tab=>tab.active),
      chosen=active?.sessionControlled===false?active:rows.find(tab=>tab.cdpTabId===selected)??active??rows[0];
    return rows.map(tab=>({...api.serializeTab(tab),active:tab===chosen}));
  }
  return Object.freeze({isChrome,isLive,sessionIsChrome,newTabIsChrome,tabIsChrome,requestIsChrome,current,mark,update,serialize,registerState,unregisterState,registerEvents,unregisterEvents,
    detach,restoreClipboards,remove,clearRuntime,close,release,create,ready,requireLive,execute,send,historyUrl,frameTargets,emulated,committed,mouse,list,
    updateNavigation:tab=>{const page=pageOf(tab),state=page.backend.state({route:page.binding.route});tab.url=hooks.navigationUrl(tab.url,state.url,tab.url,tab.lifetime);},
    unsupported:name=>{throw fault("chrome_iab_capability_unavailable",`${name} has not been connected to the actual Chrome owner`);},
    acquirePaint:tab=>captureLeases.add(tab.cdpTabId),releasePaint:tab=>captureLeases.delete(tab.cdpTabId),
    attachRelated:async(session,tab,targetId)=>{const value=current(session,tab),target=targetId===hooks.logicalTargetId(tab)?{}:{targetId};const actual=value.page.backend.resolveRelatedSession({route:value.binding.route},target);api.rememberDebuggerTargetSession(tab,actual.targetId,actual.sessionId);},
    detachRelated:async(tab,targetId)=>{const page=pageOf(tab);if(targetId===hooks.logicalTargetId(tab))return;await page.backend.detachRelatedSession({route:page.binding.route},{targetId},{timeoutMs:api.cdpCommandTimeoutMs});const id=api.debuggerSessionIdForTarget(tab,targetId);if(id)api.forgetDebuggerTargetSession(id);},
    adjustInfo:(session,value)=>sessionIsChrome(session)?{...value,blobDownloadsSupported:false,apiSupportOverrides:{...value.apiSupportOverrides,"Browser.history":false}}:value});
}

module.exports={createChromeIabAdapter};
