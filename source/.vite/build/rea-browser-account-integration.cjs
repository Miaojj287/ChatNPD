"use strict";

const {createNativeBrowserAccountReader,CONTRACT,ADDRESSES_URL:PEOPLE_URL} = require("./rea-browser-google-account.cjs");
const {getNativeBrowserAccountPolicy} = require("./rea-browser-account-policy.cjs");
const {normalizeNativeBrowserAccount} = require("./rea-browser-account-state.cjs");
const integrations = new WeakMap();
const alive = value => value && typeof value.isDestroyed === "function" && !value.isDestroyed();

function installBrowserAccountIntegration({electron,profiles,windowManager,browserHostManager,hooks,onStateChanged = () => {}}) {
  if (!hooks || typeof hooks !== "object") throw Error("浏览器账号接线需要原资料服务");
  if (integrations.has(hooks)) return integrations.get(hooks);
  const pagePolicy = {
    get available() { return getNativeBrowserAccountPolicy(electron).available; },
    acquire() { return getNativeBrowserAccountPolicy(electron).acquire(); },
    state() { return getNativeBrowserAccountPolicy(electron).state(); }
  };
  const states = new Map(), actions = new Map(), removing = new Set(), settingsPages=new Map();
  let disposed = false, reader;

  function profileId(value) {
    if (disposed) throw Error("浏览器账号服务已关闭");
    const profile = profiles.getProfile(value);
    if (!profile || profile.browserKind !== "embedded" || typeof profile.id !== "string") throw Error("请选择内置浏览器资料");
    return profile.id;
  }
  function unknown(id,code) {
    return normalizeNativeBrowserAccount({profileId:id,source:{kind:"people-sync-status",authority:"native-runtime",
      contract:CONTRACT,profileId:id,profileBound:true,response:"unavailable"},error:{code}});
  }
  function remember(id,state) {
    if (!state || state.schemaVersion !== 1 || state.profileId !== id || state.contractId !== CONTRACT) {
      state = unknown(id,"native-account-state-profile-mismatch");
    }
    // A failed native read suppresses previous values. Action failures keep
    // only the read state already preserved separately by the native reader.
    states.set(id,state);
    return state;
  }
  function ownerWindow(owner) {
    if (owner?.webContents && alive(owner) && alive(owner.webContents)) return owner;
    if (!alive(owner)) return null;
    const window = electron.BrowserWindow.fromWebContents(owner.hostWebContents ?? owner);
    return alive(window) && alive(window.webContents) ? window : null;
  }
  function checkedRoute(route) {
    if (!route || [route.conversationId,route.browserTabId].some(value => typeof value !== "string" || !value.trim() ||
      value.length > 512 || /[\u0000-\u001f\u007f]/.test(value))) throw Error("请先打开此资料的浏览器标签页");
    return {conversationId:route.conversationId,browserTabId:route.browserTabId};
  }
  function checkTarget(input) {
    const id = profileId(input?.profileId), window = ownerWindow(input?.owner);
    if (!window) throw Error("浏览器账号操作的窗口已关闭");
    if (input?.route == null) {
      if (!windowManager.getPrimaryWindows().includes(window) || profiles.selectedProfileIdForWindow(window) !== id) {
        throw Error("当前设置窗口不属于选中的浏览器资料");
      }
      return {id,route:null,window,contents:window.webContents};
    }
    const route = checkedRoute(input.route);
    if (profiles.isRetiredTab(route) || profiles.selectedProfileIdForTab(route,window) !== id ||
      profiles.profileIdForTab(route) !== id) throw Error("当前标签页不属于选中的浏览器资料");
    const current = browserHostManager.getCurrentWindowState(window.webContents);
    if (!current || current.activeConversationId !== route.conversationId || current.activeBrowserTabId !== route.browserTabId) {
      throw Error("请在当前浏览器标签页发起账号操作");
    }
    const matches = [];
    for (const state of browserHostManager.windows.values()) {
      if (state.window !== window && state.tabSourceWindow?.window !== window) continue;
      for (const thread of state.threads.values()) if (thread.conversationId === route.conversationId &&
        thread.browserTabId === route.browserTabId) matches.push({state,thread});
    }
    if (matches.length !== 1) throw Error("当前标签页正在移交或尚未建立，请稍后重试");
    const {state,thread} = matches[0], contents = thread.page?.view?.webContents;
    if (state.isClosing || !alive(contents) || !profiles.isBrowserSession(contents.session) ||
      profiles.profileIdForSession(contents.session) !== id) throw Error("当前网页的浏览器资料归属尚未就绪");
    return {id,route,window,contents};
  }
  function checkProfileIdle(id) {
    if (removing.has(id)) throw Error("正在移除此资料，请稍后操作账号");
    for (const state of browserHostManager.windows.values()) for (const thread of state.threads.values()) {
      const contents = thread.page?.view?.webContents;
      const route = {conversationId:thread.conversationId,browserTabId:thread.browserTabId};
      const hasRoute = typeof route.conversationId === "string" && typeof route.browserTabId === "string";
      const ownsRoute = hasRoute && profiles.profileIdForTab(route) === id;
      const ownsContents = alive(contents) && profiles.profileIdForSession(contents.session) === id;
      if ((ownsRoute || ownsContents) && (state.isClosing || thread.isBrowserUseActive || thread.isAgentControllingBrowser ||
        thread.pendingWindowTransfer || thread.pendingTeardown)) throw Error("此资料的网页正在操作、移交或关闭，请稍后登录");
    }
  }
  function publish(id,state) {
    if (disposed) return;
    try { if (profileId(id) !== id) return; } catch { states.delete(id); return; }
    const latest = remember(id,state);
    try { onStateChanged(id,latest); } catch { /* UI notifications do not own native state. */ }
  }
  reader = createNativeBrowserAccountReader({electron,profiles,pagePolicy,settingsEntryURL:PEOPLE_URL,
    controlFactory:options=>require("./rea-browser-account-guest.cjs").createNativeAccountGuest(options),
    onStateChanged:publish,beforeSignIn(id) {
    const original=actions.get(id);
    if (!original || disposed) return false;
    try {
      const current=checkTarget({profileId:id,owner:original.window,route:original.route});
      checkProfileIdle(id);
      if(current.contents !== original.contents)return false;
      original.loginSurface=observeSigninSurface(id);
      return true;
    } catch { return false; }
  }});

  function getAccountState(id) {
    id = profileId(id);
    return remember(id,reader.snapshot(id));
  }
  async function readAccount({profileId:value,force = false} = {}) {
    const id = profileId(value);
    if (removing.has(id)) throw Error("正在移除此资料，请稍后读取账号");
    const state = await reader.read(id,{force:force === true});
    if (!disposed && !removing.has(id)) remember(id,state);
    // Return the current attempt. A read error remains an unknown/error state
    // for badges and does not turn an earlier observation into a fresh one.
    return state;
  }
  function accountInitialization({profileId:value,owner} = {}) {
    profileId(value);
    const window=ownerWindow(owner);
    if(!window) throw Error("原生浏览器账号读取窗口已关闭");
    return {scope:"fixed-native-browser-contents-account-surface",
      nativeBrowserContentsSurface:require("./rea-browser-account-contents-surface.cjs").inspectNativeBrowserContentsSurface(window.webContents),
      pageGate:getNativeBrowserAccountPolicy(electron).state()};
  }
  async function accountRegistry({profileId:value} = {}) {
    const id=profileId(value);
    if(actions.has(id) || removing.has(id)) throw Error("此资料的账号操作正在进行，请稍后读取");
    return require("./rea-browser-account-registry.cjs").readNativeAccountRegistry({electron,profiles,pagePolicy,profileId:id});
  }
  async function accountGuestProbe({profileId:value} = {}) {
    const id=profileId(value);checkProfileIdle(id);
    if(actions.has(id) || removing.has(id)) throw Error("此资料的账号操作正在进行，请稍后读取");
    const expectedOwnerKey=reader.snapshot(id)?.native?.profileOwner?.key ?? null;
    return require("./rea-browser-account-native-entry.cjs").readNativeSettingsAccountEntry({electron,profiles,pagePolicy,profileId:id,expectedOwnerKey});
  }
  function observeSigninSurface(id) {
    const session=profiles.resolveProfileSession(id),previous=new Set(electron.webContents.getAllWebContents().map(value=>value.id));
    const listeners=new Map();let finished=false,timer,resolve;
    const promise=new Promise(value=>{resolve=value;});
    function finish(value={state:"not-observed",sameProfile:null,visible:null}) {
      if (finished) return;finished=true;clearTimeout(timer);
      electron.app.removeListener("web-contents-created",created);
      for (const [contents,listener] of listeners) {
        contents.removeListener("did-navigate",listener);contents.removeListener("did-finish-load",listener);
      }
      resolve(value);
    }
    function inspect(contents) {
      if (disposed || !alive(contents) || previous.has(contents.id) || contents.session!==session ||
          profiles.profileIdForSession(session)!==id) return;
      let url;try{url=new URL(contents.getURL());}catch{return;}
      if (url.protocol!=="https:" || url.hostname!=="accounts.google.com") return;
      const window=contents.getOwnerBrowserWindow?.()??electron.BrowserWindow.fromWebContents(contents);
      const visible=alive(window)&&typeof window.isVisible==="function"?window.isVisible():null;
      contents.once("destroyed",()=>{if(!disposed&&!removing.has(id))void reader.read(id,{force:true}).catch(()=>{});});
      finish({state:"observed",sameProfile:true,visible,webContentsId:contents.id,ownerWindowId:alive(window)?window.id:null});
    }
    function created(_event,contents) {
      if (!alive(contents) || contents.session!==session) return;
      const listener=()=>inspect(contents);listeners.set(contents,listener);
      contents.on("did-navigate",listener);contents.on("did-finish-load",listener);inspect(contents);
    }
    electron.app.on("web-contents-created",created);
    timer=setTimeout(()=>finish(),5000);
    return {promise,finish};
  }
  const MANAGE_ACCOUNT_SCRIPT = `(async()=>{
    if(location.protocol!=="chrome:"||location.hostname!=="settings"||location.port||location.search)throw Error("native-settings-page-required");
    const {Router,routes}=await import("chrome://settings/settings.js");
    if(typeof Router?.getInstance!=="function"||routes?.PEOPLE?.path!=="/people")throw Error("native-account-route-unavailable");
    const router=Router.getInstance();
    if(typeof router.navigateTo!=="function"||typeof router.getCurrentRoute!=="function")throw Error("native-account-router-unavailable");
    router.navigateTo(routes.PEOPLE,new URLSearchParams(),true);
    return {routeSelected:router.getCurrentRoute()===routes.PEOPLE&&location.pathname===routes.PEOPLE.path};
  })()`;
  async function openAccountSettings(target) {
    const lease=pagePolicy.acquire();let contents;
    try {
      if (target.route) {
        contents=target.contents;
        await hooks.navigateTab({profileId:target.id,owner:target.window,route:target.route,url:PEOPLE_URL});
      } else {
        const opened=await hooks.open({profileId:target.id,owner:target.window,url:PEOPLE_URL,newWindow:true});
        const window=electron.BrowserWindow.getAllWindows().find(value=>alive(value)&&value.id===opened.windowId);
        const route=window&&profiles.profileWindowRoute(window);
        contents=checkTarget({profileId:target.id,owner:window,route}).contents;
      }
      if (!alive(contents)||profiles.profileIdForSession(contents.session)!==target.id) throw Error("账号设置的浏览器资料不符");
      const routeReply=await contents.executeJavaScript(MANAGE_ACCOUNT_SCRIPT,true);
      if(routeReply?.routeSelected!==true||!require("./rea-browser-account-settings-page.cjs").isTrustedNativeSettingsPage(contents.getURL()))throw Error("原生Google账号设置页面未能打开");
      settingsPages.get(contents)?.();
      const release=()=>{
        if(settingsPages.get(contents)!==release)return;
        settingsPages.delete(contents);contents.removeListener("did-navigate",changed);contents.removeListener("did-navigate-in-page",changed);contents.removeListener("destroyed",release);
        lease.release();
      };
      const changed=()=>{
        let url;try{url=new URL(contents.getURL());}catch{release();return;}
        if (url.protocol!=="chrome:"||url.hostname!=="settings")release();
        else if(require("./rea-browser-account-settings-page.cjs").isTrustedNativeSettingsPage(url.href))void reader.readFromContents(target.id,contents).then(state=>publish(target.id,state)).catch(()=>{});
      };
      settingsPages.set(contents,release);contents.on("did-navigate",changed);contents.on("did-navigate-in-page",changed);contents.once("destroyed",release);
      return {status:"native-account-settings-ready",profileId:target.id,settingsOpened:true};
    } catch(error) {lease.release();throw error;}
  }
  async function signIn(input = {}) {
    const target = checkTarget(input);
    checkProfileIdle(target.id);
    if (actions.has(target.id)) throw Error("此资料的账号操作正在进行，请稍候");
    getAccountState(target.id);
    actions.set(target.id,target);
    let surface;
    try {
      // This hook is the explicit user action. Reads, snapshots and account
      // notifications never initiate sign-in or retry an uncertain dispatch.
      const result = await reader.requestSignIn(target.id);
      surface=target.loginSurface;
      if (!disposed && result?.state) remember(target.id,result.state);
      if(result?.status==="native-account-settings-ready"){
        surface?.finish();
        return {...result,...await openAccountSettings(checkTarget(input))};
      }
      if(result?.status!=="native-signin-requested")surface?.finish();
      return surface?{...result,loginSurface:await surface.promise}:result;
    } finally { surface?.finish();actions.delete(target.id); }
  }
  async function remove(input = {}) {
    const id = profileId(input.profileId);
    if (actions.has(id) || removing.has(id)) throw Error("此资料的账号操作正在进行，请稍候移除");
    removing.add(id);
    try {
      const result = await hooks.remove.call(hooks,{...input,profileId:id});
      reader.invalidate(id);
      states.delete(id);
      return result;
    } finally { removing.delete(id); }
  }
  function dispose(...args) {
    if (disposed) return;
    disposed = true; integrations.delete(hooks);
    for(const release of [...settingsPages.values()])release();
    try { reader.dispose(); }
    finally {
      states.clear();actions.clear();removing.clear();
      if (typeof hooks.dispose === "function") return hooks.dispose.apply(hooks,args);
    }
  }
  const integrated = {...hooks,getAccountState,readAccount,accountInitialization,accountRegistry,accountGuestProbe,signIn,dispose};
  if (typeof hooks.remove === "function") integrated.remove = remove;
  integrations.set(hooks,integrated);
  return integrated;
}

module.exports = {installBrowserAccountIntegration};
