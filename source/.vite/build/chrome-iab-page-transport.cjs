"use strict";

// Main-only research candidate. It transports an already-authorized IAB call.
// It does not expose IPC, open a native pipe, grant permission or imitate
// Electron WebContents. Root supplies the original P4e/registry/policy gates.
const object = value => value && typeof value === "object" && !Array.isArray(value);
const fault = (code,message) => Object.assign(Error(message),{code});
const sameRoute = (a,b) => a?.conversationId===b?.conversationId && a?.browserTabId===b?.browserTabId;
const identityKeys = ["profileId","engineGeneration","targetGeneration","nativeProfileOwnerKey","targetId","rootSessionId"];
const navigationMethods = new Set(["Page.navigate","Page.navigateToHistoryEntry","Page.reload"]);
const inputMethods = new Set(["Input.dispatchMouseEvent","Input.dispatchKeyEvent","Input.insertText"]);
const label = value => typeof value==="string" && value.length>0 && value.length<=1024 && !/[\u0000-\u001f\u007f]/.test(value);
const consume = (callback,value) => {
  try {const result=callback(value);if(result?.then)Promise.resolve(result).catch(()=>{});}catch{/* A consumer cannot interrupt native cleanup. */}
};

function checkedBinding(value) {
  if (!object(value) || value.backendKind!=="official-chrome" || value.role!=="page" || typeof value.committedUrl!=="string" || !object(value.route) ||
      !label(value.route.conversationId) || !label(value.route.browserTabId) ||
      identityKeys.some(key=>value[key]===undefined || value[key]===null) ||
      !label(value.profileId) || !label(value.targetId) || !label(value.rootSessionId) ||
      !/^[a-f0-9]{64}$/.test(value.nativeProfileOwnerKey) ||
      !Number.isSafeInteger(value.engineGeneration) || value.engineGeneration<1 ||
      !label(value.targetGeneration) ||
      !Number.isSafeInteger(value.documentGeneration) || value.documentGeneration<1)
    throw fault("chrome_iab_binding_unavailable","Actual Chrome target binding is not ready");
  return Object.freeze({...value,route:Object.freeze({...value.route})});
}

function createChromeIabPageTransport({backend,readCurrentBinding,refreshCurrentBinding,assertOriginalMethodAllowed,
  resolveOwnedTarget,resolveOwnedEventSource,subscribeOwnedPageClosed,executeNavigation,executeInput}={}) {
  for (const [name,value] of Object.entries({readCurrentBinding,refreshCurrentBinding,assertOriginalMethodAllowed,
    resolveOwnedTarget,resolveOwnedEventSource,subscribeOwnedPageClosed,executeNavigation,executeInput})) {
    if (typeof value!=="function")throw fault("chrome_iab_wiring_incomplete",`Required Chrome IAB hook: ${name}`);
  }
  if (typeof backend?.executeCdp!=="function" || typeof backend?.subscribeCdp!=="function")
    throw fault("chrome_iab_wiring_incomplete","Actual Chrome page backend is required");
  const scopes=new WeakMap();

  function assertScope(scope,{document=true,target=null}={}) {
    const state=scopes.get(scope);
    if (!state || state.released || state.signal?.aborted)
      throw fault("chrome_iab_control_released","Original IAB control has been released");
    const current=checkedBinding(readCurrentBinding(state.binding.route));
    if (!sameRoute(current.route,state.binding.route) || identityKeys.some(key=>current[key]!==state.binding[key]))
      throw fault("chrome_iab_page_changed","Actual Chrome route/Profile/target generation changed");
    // This callback must invoke current original session route, turn/claim and
    // page policy checks; no renderer-supplied boolean is accepted.
    if (state.assertOriginalControl({binding:current,session:state.session,request:state.request,tab:state.tab,target})!==true)
      throw fault("chrome_iab_control_denied","Original IAB gates did not authorize this page");
    if (document && current.documentGeneration!==state.binding.documentGeneration)
      throw fault("chrome_iab_document_changed","Actual Chrome document changed during this call");
    return {state,current};
  }

  function bindAuthorizedCall({session,request,tab,binding,signal,assertOriginalControl,assertOriginalDetachedControl}) {
    if (!object(session) || !object(request) || !object(tab) ||
        typeof session.conversationId!=="string" || request.session_id!==session.conversationId ||
        request.turn_id!=null && !label(request.turn_id) || session.turnId!==request.turn_id ||
        !Number.isSafeInteger(tab.cdpTabId) || tab.cdpTabId<1 || typeof tab.pageKey!=="string" ||
        !(signal instanceof AbortSignal) || typeof assertOriginalControl!=="function" ||
        typeof assertOriginalDetachedControl!=="function")
      throw fault("chrome_iab_scope_invalid","A server-authorized IAB session/turn/tab is required");
    const native=checkedBinding(binding),scope=Object.freeze({});
    // Browser conversation route can differ from Codex session_id. The original
    // registry, rather than string equality, remains that route's authority.
    if (native.route.browserTabId!==tab.browserTabId)
      throw fault("chrome_iab_scope_invalid","Logical tab does not match the Chrome binding");
    const state={session,request,tab,binding:native,signal,assertOriginalControl,assertOriginalDetachedControl,
      released:false,detached:false,subscriptions:new Set(),abort:()=>release(scope)};
    scopes.set(scope,state);
    try {
      assertScope(scope);signal.addEventListener("abort",state.abort,{once:true});
      if(signal.aborted)throw fault("chrome_iab_control_released","Original IAB control has been released");
      return scope;
    }
    catch(error){release(scope);throw error;}
  }

  async function resolveTarget(scope,target={},options={}) {
    const {state,current}=assertScope(scope);
    if (!object(target) || target.tabId!=null && target.tabId!==state.tab.cdpTabId)
      throw fault("chrome_iab_target_unowned","CDP logical tab is not owned by this IAB scope");
    const logicalRootId=`browser-use-iab-tab:${state.tab.cdpTabId}`;
    const normalized={...target};
    if (normalized.targetId===logicalRootId)normalized.targetId=current.targetId;
    const actual=await resolveOwnedTarget(current,normalized,{...options,signal:state.signal});
    if (!object(actual) || !sameRoute(actual.route,current.route) ||
        actual.profileId!==current.profileId || actual.engineGeneration!==current.engineGeneration ||
        actual.targetGeneration!==current.targetGeneration || actual.nativeProfileOwnerKey!==current.nativeProfileOwnerKey ||
        actual.rootTargetId!==current.targetId || actual.rootSessionId!==current.rootSessionId ||
        !label(actual.sessionId) || !label(actual.targetId) || actual.owned!==true)
      throw fault("chrome_iab_target_unowned","Actual Chrome target/session ownership was not established");
    if (normalized.targetId!=null && normalized.targetId!==actual.targetId ||
        normalized.sessionId!=null && normalized.sessionId!==actual.sessionId)
      throw fault("chrome_iab_target_unowned","Target and session select different actual Chrome targets");
    assertScope(scope,{target:actual});return actual;
  }

  async function executeCdp(scope,{method,commandParams={},target={},timeoutMs=20000}={}) {
    if(typeof method!=="string"||!object(commandParams)||!Number.isSafeInteger(timeoutMs)||timeoutMs<1)
      throw fault("chrome_iab_command_invalid","CDP method and parameter object are required");
    assertOriginalMethodAllowed(method);
    if(method==="Page.bringToFront"||method==="Page.close"||method.startsWith("Browser.")||method.startsWith("Target.")&&method!=="Target.setAutoAttach")
      throw fault("chrome_iab_special_route_required","This method requires the original App/logical route");
    const {state}=assertScope(scope),deadline=Date.now()+timeoutMs,remaining=()=>Math.max(1,deadline-Date.now());
    await refreshCurrentBinding(state.binding.route,{signal:state.signal,timeoutMs:Math.min(5000,remaining())});
    assertScope(scope);
    const actual=await resolveTarget(scope,target,{timeoutMs:Math.min(5000,remaining())}),{current}=assertScope(scope,{target:actual});
    const request={route:current.route,method,params:commandParams,sessionId:actual.sessionId,signal:state.signal,timeoutMs:remaining()};
    let result;
    if(navigationMethods.has(method))result=await executeNavigation({request,binding:current,scope,assertCurrent:()=>assertScope(scope,{document:false})});
    else if(method.startsWith("Input.")) {
      if(!inputMethods.has(method))throw fault("chrome_iab_command_invalid","Input method is outside original IAB support");
      result=await executeInput({request,binding:current,scope,assertCurrent:()=>assertScope(scope)});
    } else result=await backend.executeCdp(request);
    await refreshCurrentBinding(state.binding.route,{signal:state.signal,timeoutMs:Math.min(5000,remaining())});
    assertScope(scope,{document:!navigationMethods.has(method)});
    const after=await resolveOwnedTarget(checkedBinding(readCurrentBinding(state.binding.route)),target.targetId===`browser-use-iab-tab:${state.tab.cdpTabId}`?{...target,targetId:state.binding.targetId}:target,
      {signal:state.signal,timeoutMs:Math.min(5000,remaining())});
    assertScope(scope,{document:!navigationMethods.has(method),target:after});return result;
  }

  function subscribeCdp(scope,{event,detached}) {
    if (typeof event!=="function" || typeof detached!=="function")
      throw fault("chrome_iab_subscription_invalid","Existing IAB event and detach consumers are required");
    const {state,current}=assertScope(scope);
    const subscriptions=[];
    const off=()=>{
      if(!state.subscriptions.delete(off))return;
      for(const unsubscribe of subscriptions.splice(0))try{unsubscribe();}catch{/* Release the other owned observers too. */}
    };
    state.subscriptions.add(off);
    try {
    const unsubscribe=backend.subscribeCdp({route:current.route},nativeEvent=>{
      if (state.released || state.signal?.aborted)return;
      let binding;
      try {binding=assertScope(scope,{document:false}).current;}catch{return;}
      let source;try{source=resolveOwnedEventSource(binding,nativeEvent);}catch{return;}
      if (!object(source) || source.owned!==true || !sameRoute(source.route,binding.route) ||
          source.profileId!==binding.profileId || source.engineGeneration!==binding.engineGeneration ||
          source.targetGeneration!==binding.targetGeneration || source.nativeProfileOwnerKey!==binding.nativeProfileOwnerKey ||
          source.rootTargetId!==binding.targetId || source.rootSessionId!==binding.rootSessionId ||
          !label(source.sessionId) || !label(source.targetId))return;
      const eventUrl=nativeEvent.method==="Page.frameNavigated"?nativeEvent.params?.frame?.url:nativeEvent.method==="Page.navigatedWithinDocument"?nativeEvent.params?.url:null;
      if(typeof eventUrl==="string")try{assertScope(scope,{document:false,target:{...source,committedUrl:eventUrl}});}catch{return;}
      const root=source.sessionId===binding.rootSessionId;
      // The backend's native-close observer below owns root detach. A raw CDP
      // callback can arrive after the live target lookup has already retired.
      if (nativeEvent.method==="Target.detachedFromTarget" && nativeEvent.params?.sessionId===binding.rootSessionId ||
          nativeEvent.method==="Target.targetDestroyed" && nativeEvent.params?.targetId===binding.targetId)return;
      consume(event,{source:{tabId:state.tab.cdpTabId,...root?{}:{sessionId:source.sessionId,targetId:source.targetId}},
        method:nativeEvent.method,params:nativeEvent.params});
    });
    if (typeof unsubscribe!=="function")throw fault("chrome_iab_subscription_invalid","Chrome subscription did not return a release function");
    subscriptions.push(unsubscribe);
    const offClosed=subscribeOwnedPageClosed(current,notice=>{
      if(state.released || state.detached || state.signal.aborted || !object(notice) || notice.rootClosed!==true)return;
      let closed;try{closed=checkedBinding(notice.binding);}catch{return;}
      if(!sameRoute(closed.route,state.binding.route) || identityKeys.some(key=>closed[key]!==state.binding[key]))return;
      // This separate main-only check validates the original session/turn/route
      // and Dot claim for cleanup. It grants no command and performs no live
      // target lookup, which is intentionally unavailable after native close.
      try {
        if(state.assertOriginalDetachedControl({binding:closed,session:state.session,request:state.request,tab:state.tab})!==true)return;
      }catch{return;}
      state.detached=true;consume(detached,{tabId:state.tab.cdpTabId});release(scope);
    });
    if(typeof offClosed!=="function")throw fault("chrome_iab_subscription_invalid","Native close observer did not return a release function");
    if(state.released){try{offClosed();}catch{}}else subscriptions.push(offClosed);
    assertScope(scope,{document:false});return off;
    }catch(error){off();throw error;}
  }

  function release(scope) {
    const state=scopes.get(scope);if (!state || state.released)return;
    state.released=true;state.signal.removeEventListener("abort",state.abort);
    for(const off of [...state.subscriptions])try{off();}catch{/* Release all owned observers on cancel. */}
    scopes.delete(scope);
    // Releasing Agent control must not close a persistent user Browser Tab.
    // Original P4e turnEnded/releaseTab/closeTab selects its actual lifecycle.
  }
  return Object.freeze({bindAuthorizedCall,executeCdp,subscribeCdp,release});
}

module.exports={createChromeIabPageTransport};
