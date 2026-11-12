"use strict";
const { randomUUID } = require("node:crypto");
const profiles = require("./rea-browser-profiles.cjs");
const OPEN_REQUEST = "chatnpd:browser-profiles:open-request", OPEN_ACK = "chatnpd:browser-profiles:open-ack";
let installed;
function install(electron,windowManager,browserHostManager) {
  if (installed) return installed;
  const pending=new Map(); let disposed=false;
  const tabProfileHooks=require("./rea-browser-tab-profile-switch.cjs").createTabProfileHooks({electron,manager:browserHostManager,runtime:require("./rea-browser-profiles-runtime.cjs")});
  function primary(owner) {
    const candidates=windowManager.getPrimaryWindows();
    if (candidates.includes(owner) && !owner.isDestroyed()) return owner;
    const window=candidates.find(window=>!window.isDestroyed()&&window.isVisible()) ?? candidates.find(window=>!window.isDestroyed());
    if (!window) throw Error("请先打开 ChatNPD 主窗口，再打开浏览器资料"); return window;
  }
  function windowsFor(id) { return profiles.profileWindows(id); }
  async function navigateTab({profileId,owner,route,url}) {
    if(disposed||!route)throw Error("当前浏览器标签页尚未就绪");
    const runtime=require("./rea-browser-profiles-runtime.cjs"),window=runtime.ownerWindow(electron,owner),id=profiles.getProfile(profileId).id;
    const href=runtime.rememberedURL(url);if(!window||!href)throw Error("浏览器标签页导航地址或窗口无效");
    if(profiles.selectedProfileIdForTab(route,window)!==id||profiles.profileIdForTab(route)!==id)throw Error("当前标签页不属于选中的本地资料");
    const matches=[];
    for(const state of browserHostManager.windows.values()){
      if(state.window!==window&&state.tabSourceWindow?.window!==window)continue;
      for(const thread of state.threads.values())if(thread.conversationId===route.conversationId&&thread.browserTabId===route.browserTabId)matches.push({state,thread});
    }
    if(matches.length!==1)throw Error("当前标签页正在移交或尚未建立，请稍后重试");
    const {state,thread}=matches[0],page=thread.page,contents=page?.view?.webContents;
    if(state.isClosing||thread.pendingWindowTransfer||thread.pendingTeardown||thread.isBrowserUseActive||thread.isAgentControllingBrowser)throw Error("当前网页正在操作、移交或关闭，请稍后登录");
    if(!page||typeof browserHostManager.navigatePageToUrl!=="function")throw Error("当前标签页导航服务尚未就绪");
    if(contents&&!contents.isDestroyed()&&profiles.profileIdForSession(contents.session)!==id)throw Error("当前网页Session不属于选中的本地资料");
    const accepted=browserHostManager.navigatePageToUrl(page,href);
    if(accepted!==true)throw Error("当前网页未接收导航请求，请稍后重试");
    browserHostManager.syncThreadState?.(state,route.conversationId,thread);
    return {status:"navigation-requested",url:href,profileId:id,browserTabId:route.browserTabId,embedded:true,googleAccountState:"unknown"};
  }
  const open=async({profileId,owner,url,newWindow=false,presentation="window"})=>{
    if(disposed)throw Error("浏览器资料管理器正在退出");
    if(!["window","tab"].includes(presentation))throw Error("浏览器打开方式无效");
    profileId=profiles.getProfile(profileId).id;
    const live=windowsFor(profileId).find(window=>!window.isDestroyed());
    if(live&&!newWindow&&presentation!=="tab"){
      if(url!=null){const route=profiles.profileWindowRoute(live);if(!route)throw Error("所选本地资料的网页尚未就绪");await navigateTab({profileId,owner:live,route,url});}
      if(live.isMinimized())live.restore();live.show();live.focus();return{status:url==null?"focused":"navigation-requested",windowId:live.id};
    }
    const source=primary(owner),requestId=randomUUID(),browserTabId=randomUUID(),conversationId="browser-profile-"+profileId;
    const last=profiles.getRememberedTabs(profileId)[0];
    const initial=url??last?.url??"about:blank#chatnpd-new-tab";
    if(presentation === "tab" && !["about:blank","about:blank#chatnpd-new-tab"].includes(initial))throw Error("账号入口需要新的空白标签页");
    let parsed;try{parsed=new URL(initial);}catch{throw Error("浏览器资料启动地址无效");}
    if(!["http:","https:","about:","chrome:"].includes(parsed.protocol)||parsed.username||parsed.password||initial.length>16384)throw Error("浏览器资料启动地址无效");
    profiles.bindTab({conversationId,browserTabId},profileId);
    return await new Promise((resolve,reject)=>{
      const finish=(error,value)=>{const task=pending.get(requestId);if(!task)return;pending.delete(requestId);clearTimeout(task.timer);
        source.removeListener("closed",task.lost);source.webContents.removeListener("render-process-gone",task.lost);error?reject(error):resolve(value);};
      const lost=()=>finish(Error("原浏览器窗口已关闭，未打开新资料"));
      const timer=setTimeout(()=>finish(Error("浏览器资料窗口未能完成打开，请重试；原资料仍保留")),35000);
      pending.set(requestId,{profileId,source,conversationId,browserTabId,presentation,finish,lost,timer});
      source.once("closed",lost);source.webContents.once("render-process-gone",lost);
      source.webContents.send(OPEN_REQUEST,{requestId,profileId,conversationId,browserTabId,url:initial,presentation});
    });
  };
  function inlineTabContext(task) {
    const {source,conversationId,browserTabId,profileId}=task;
    if(source.isDestroyed()||source.webContents.isDestroyed())throw Error("账号入口的主窗口已关闭");
    const matches=[];
    for(const state of browserHostManager.windows.values()) {
      if(state.window!==source&&state.tabSourceWindow?.window!==source)continue;
      for(const thread of state.threads.values())if(thread.conversationId===conversationId&&thread.browserTabId===browserTabId)matches.push({state,thread});
    }
    if(matches.length===0)throw Object.assign(Error("账号标签页的实际主窗口尚未完成注册"),{inlinePending:true});
    if(matches.length!==1)throw Error("账号标签页的实际主窗口归属尚未确认");
    const actual=matches[0],route={conversationId,browserTabId};
    const active=browserHostManager.getCurrentWindowState(source.webContents);
    const selected=profiles.selectedProfileIdForTab(route,source);
    if(actual.state.isClosing||actual.thread.pendingTeardown||actual.thread.pendingWindowTransfer||
       profiles.profileIdForTab(route)!==profileId||selected!=null&&selected!==profileId)
      throw Error("账号标签页或资料选择已变化");
    if(selected==null||active?.activeConversationId!==conversationId||active.activeBrowserTabId!==browserTabId)
      throw Object.assign(Error("账号标签页的当前路由尚未就绪"),{inlinePending:true});
    return actual;
  }
  async function acceptInlineTab(task) {
    let actual=inlineTabContext(task);
    if(!actual.thread.page) {
      // The logical thread must already exist in the actual main owner. Use
      // its original page constructor; never synthesize a Thread or host.
      if(typeof browserHostManager.ensureThreadPageForCommand!=="function")throw Error("账号标签页的原页面服务尚未就绪");
      await browserHostManager.ensureThreadPageForCommand(task.source.webContents,task.conversationId,task.browserTabId,{url:"about:blank",title:""});
      const current=inlineTabContext(task);
      if(current.thread!==actual.thread||current.state!==actual.state)throw Error("账号标签页归属在建立页面时已变化");
      actual=current;
    }
    if(!actual.thread.page)throw Error("账号标签页的实际页面尚未建立");
    return {status:"opened",presentation:"tab",windowId:task.source.id,browserTabId:task.browserTabId,
      route:{conversationId:task.conversationId,browserTabId:task.browserTabId}};
  }
  electron.ipcMain.handle(OPEN_ACK,async(event,request)=>{
    if(!request||typeof request.requestId!=="string"||typeof request.success!=="boolean")throw Error("浏览器资料打开回执无效");
    const task=pending.get(request.requestId);
    if(!task)return{accepted:false};
    if(event.sender!==task.source.webContents||event.senderFrame!==event.sender.mainFrame||event.senderFrame.parent!=null||
      event.sender.session!==electron.session.defaultSession)throw Error("浏览器资料打开回执不属于原窗口");
    if(!request.success){task.finish(Error(typeof request.error==="string"?request.error.slice(0,300):"浏览器资料窗口打开失败"));return{accepted:true};}
    if(task.presentation === "tab") {
      try {const opened=await acceptInlineTab(task);if(pending.get(request.requestId)!==task)return {accepted:false};task.finish(null,opened);return {accepted:true,tabRegistered:true};}
      catch(error){if(error.inlinePending===true)return {accepted:false,pending:true};task.finish(error);return {accepted:true,tabRegistered:false};}
    }
    const window=windowsFor(task.profileId).find(window=>{const route=profiles.profileWindowRoute(window);
      return !window.isDestroyed()&&route?.conversationId===task.conversationId&&route.browserTabId===task.browserTabId;});
    if(!window){task.finish(Error("浏览器独立窗口尚未完成移交，原网页保留"));return{accepted:true};}
    task.finish(null,{status:"opened",windowId:window.id,browserTabId:task.browserTabId});return{accepted:true};
  });
  async function remove({profileId}) {
    const downloadStore=browserHostManager.downloadStore.storeForProfile?.(profileId);
    if(downloadStore?.liveDownloads?.size)throw Error("此资料有正在下载的文件，请完成或取消下载后再删除");
    const sessions=new Set();
    for(const state of browserHostManager.windows.values())for(const thread of state.threads.values()){
      const contents=thread.page?.view?.webContents;
      const route={conversationId:thread.conversationId,browserTabId:thread.browserTabId};
      const ownsRoute=profiles.profileIdForTab(route)===profileId;
      const ownsContents=contents&&!contents.isDestroyed()&&profiles.profileIdForSession(contents.session)===profileId;
      if(ownsRoute||ownsContents){
        if(thread.isBrowserUseActive||thread.isAgentControllingBrowser||thread.pendingWindowTransfer||thread.pendingTeardown)throw Error("此资料的网页正在操作或移交，请等待结束后再删除");
        if(browserHostManager.downloadStore.hasActiveDownloadForRoute(route))throw Error("此资料有正在下载的文件，请完成或取消下载后再删除");
        if(ownsContents)sessions.add(contents.session);
      }
    }
    const targets=electron.webContents.getAllWebContents().filter(contents=>!contents.isDestroyed()&&profiles.profileIdForSession(contents.session)===profileId);
    for(const contents of targets){
      if(profiles.isBrowserSession(contents.session))sessions.add(contents.session);
      const downloads=typeof contents.session.getDownloadHistory==="function"?await contents.session.getDownloadHistory({}):[];
      if(Array.isArray(downloads)&&downloads.some(row=>["progressing","in_progress"].includes(row.state)))throw Error("此资料有正在下载的文件，请完成或取消下载后再删除");
    }
    // User explicitly confirmed removal of this profile and its browser pages.
    // Native detached windows ordinarily restore pages; discard profile guests
    // first so no removed page is silently reattached to the main window.
    browserHostManager.downloadStore.retireProfile?.(profileId);
    for(const contents of targets)if(!contents.isDestroyed())contents.close({waitForBeforeUnload:false});
    for(const window of windowsFor(profileId))if(!window.isDestroyed())window.destroy();
    for(const session of sessions){
      await session.clearData({dataTypes:["cookies","siteData","cache","downloads","history","formData","siteSettings"]});
      // The original Chromium host owns connection/storage teardown and does
      // not expose stock Electron's optional connection and flush methods.
      if(typeof session.closeAllConnections==="function")await session.closeAllConnections();
      if(typeof session.flushStorageData==="function")session.flushStorageData();
    }
    return await require("./rea-profile-service-lifecycle.cjs").releaseProfileServices(profileId);
  }
  function currentPageURL(window,route) {
    if(!window||window.isDestroyed())return null;
    const state=browserHostManager.getCurrentWindowState(window.webContents);
    const conversationId=route?.conversationId??state?.activeConversationId,browserTabId=route?.browserTabId??state?.activeBrowserTabId;
    if(typeof conversationId!=="string"||typeof browserTabId!=="string")return null;
    for(const thread of state?.threads?.values?.()??[]){
      if(thread.conversationId!==conversationId||thread.browserTabId!==browserTabId)continue;
      const contents=thread.page?.view?.webContents;if(!contents||contents.isDestroyed())return null;
      const raw=contents.getURL();let url;try{url=new URL(raw);}catch{return null;}
      return ["http:","https:"].includes(url.protocol)&&!url.username&&!url.password&&raw.length<=16384?raw:null;
    }
    return null;
  }
  const api={open,remove,currentPageURL,navigateTab,supportsChromeBackendTransitions:tabProfileHooks.supportsChromeBackendTransitions===true,prepareTabProfile:tabProfileHooks.prepareTabProfile,completeTabProfile:tabProfileHooks.completeTabProfile,profileIdForOwner(window){
    if(!window||window.isDestroyed())return null;
    const state=browserHostManager.getCurrentWindowState(window.webContents);
    return state?.activeConversationId&&state?.activeBrowserTabId?profiles.profileIdForTab({conversationId:state.activeConversationId,browserTabId:state.activeBrowserTabId}):null;
  },dispose(){if(disposed)return;disposed=true;tabProfileHooks.dispose();for(const task of [...pending.values()])task.finish(Error("应用正在退出"));electron.ipcMain.removeHandler(OPEN_ACK);installed=null;}};
  const integratedApi=require("./rea-browser-account-integration.cjs").installBrowserAccountIntegration({electron,profiles,windowManager,browserHostManager,hooks:api,onStateChanged:()=>profiles.notifyNativeAccountState()});
  const profileApi=profiles.install(electron),chromeIntegration=require("./rea-browser-chrome-integration.cjs").installChromeBrowserIntegration({electron,profiles,profileApi,home:profileApi.home,windowManager,browserHostManager,runtime:require("./rea-browser-profiles-runtime.cjs"),nativeHooks:integratedApi});
  profiles.setRuntimeHooks(chromeIntegration.hooks);installed=chromeIntegration.hooks;return chromeIntegration.hooks;
}
module.exports={install,OPEN_REQUEST,OPEN_ACK};
