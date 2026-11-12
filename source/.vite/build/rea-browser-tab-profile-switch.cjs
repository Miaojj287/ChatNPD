"use strict";
const profiles = require("./rea-browser-profiles.cjs");

// Uses the original BrowserHostManager.reset/materialize contracts. reset
// releases the page and its serialized document state without deleting the
// original logical browser tab, thread, owner route, or application window.
function createTabProfileHooks({electron,manager,runtime}) {
  const prepared = new Map(); let disposed = false;
  const alive = value => value && typeof value.isDestroyed === "function" && !value.isDestroyed();
  function locate(owner,route) {
    const window = runtime.ownerWindow(electron,owner);
    if (!window) throw Error("浏览器资料操作的原窗口已关闭");
    const matches = [];
    for (const state of manager.windows.values()) {
      if (state.window !== window && state.tabSourceWindow?.window !== window) continue;
      for (const thread of state.threads.values()) if (thread.conversationId === route.conversationId && thread.browserTabId === route.browserTabId)
        matches.push({window,state,thread});
    }
    if (matches.length > 1) throw Error("浏览器标签页正在跨窗口移交，请稍后重试");
    return matches[0] ?? {window,state:null,thread:null};
  }
  function checkIdle(context,route) {
    const {state,thread} = context;
    if (disposed || !alive(context.window) || state?.isClosing || manager.windowManager.appQuitting) throw Error("浏览器窗口正在关闭");
    if (state?.pendingWindowTransfer || thread?.pendingWindowTransfer || thread?.pendingTeardown)
      throw Error("此标签页正在移交或关闭，请等待结束后切换资料");
    if (thread?.isBrowserUseActive || thread?.isAgentControllingBrowser || thread?.page?.isAgentInitiatedLoad)
      throw Error("Agent 正在操作此网页，请结束操作后切换资料");
    if (thread?.isTabCaptureActive || thread?.pendingCommentModeActivation || thread?.snapshot?.isTweaksEditorOpen ||
        thread && manager.comments?.hasActiveEditor?.(state.owner,route.conversationId,route.browserTabId,thread))
      throw Error("此网页有正在进行的捕获或编辑，请完成后切换资料");
    if (manager.downloadStore.hasActiveDownloadForRoute(route))
      throw Error("此标签页有正在下载的文件，请完成或取消下载后切换资料");
  }
  function guestGone(contents,close) {
    if (!alive(contents)) { close(); return Promise.resolve(); }
    return new Promise((resolve,reject) => {
      let finished = false;
      const finish = error => { if (finished) return; finished = true; clearTimeout(timer); contents.removeListener("destroyed",done); error ? reject(error) : resolve(); };
      const done = () => finish();
      const timer = setTimeout(() => finish(Error("旧浏览器网页尚未释放，资料选择保持原值，请稍后重试")),8000);
      contents.once("destroyed",done);
      try { close(); if (!alive(contents)) finish(); } catch (error) { finish(error); }
    });
  }
  async function confirmReplacement(context,route,contents,url) {
    if (!alive(contents) || url.startsWith("about:blank")) return false;
    if (typeof electron.dialog?.showMessageBox !== "function") throw Error("网页刷新确认暂不可用，资料选择保持原值");
    const result = await electron.dialog.showMessageBox(context.window,{type:"question",title:"切换浏览器账号",
      message:"切换账号将重新打开当前网页",
      detail:"未提交的页面输入可能丢失。请先保存需要的内容，再继续切换；原聊天草稿和其它标签页不会关闭。",
      buttons:["取消","继续切换"],defaultId:0,cancelId:0,noLink:true});
    if (result.response !== 1) throw Error("已取消切换，当前网页和账号保持原样");
    checkIdle(context,route);
    return true;
  }
  async function closeOldGuest(context,route,contents,allowConfirmedUnload=false) {
    if (!alive(contents)) return;
    const page = context.thread.page, lifecycle = manager.browserPageHostLifecycle;
    const attachment = lifecycle?.attachedWebviewHosts?.get(contents);
    if (typeof page?.dispose !== "function" || typeof contents.close !== "function" || !attachment || typeof lifecycle.attachWebview !== "function")
      throw Error("原生网页关闭合同尚未就绪，资料选择保持原值");
    // Dispose only the original page's host listeners so its native close does
    // not dispatch a logical close-tab. Website beforeunload still runs in the
    // native guest. Only the explicit refresh warning acceptance permits an
    // unload override; an about:blank URL supplies no such receipt.
    const confirmedUnloadListener = allowConfirmedUnload === true ? event => event.preventDefault() : null;
    if (confirmedUnloadListener) contents.once("will-prevent-unload",confirmedUnloadListener);
    page.dispose(); page.dispose = () => {};
    try { await guestGone(contents,() => contents.close({waitForBeforeUnload:true})); }
    catch (error) {
      if (alive(contents) && context.thread.page === page && !context.state.isClosing)
        lifecycle.attachWebview(context.state,contents,attachment);
      throw error;
    } finally { if (confirmedUnloadListener) contents.removeListener("will-prevent-unload",confirmedUnloadListener); }
  }
  function restoreFresh(context,route,url,title) {
    const {state,thread} = context;
    if (!state || !thread || state.isClosing || !alive(state.window) || !alive(state.owner)) return;
    if (thread.pendingTeardown || thread.pendingWindowTransfer) throw Error("浏览器标签页已进入移交状态");
    // The old pageState/form/navigation snapshot was deleted by reset. A new
    // profile receives only the logical URL/title and the existing tab identity.
    manager.materializeThreadPageState(state,thread,{kind:"fresh",page:{url:url ?? "about:blank#chatnpd-new-tab",title:title ?? "",backendKind:"embedded"}});
  }
  async function rollback(task) {
    const {context,route,previousProfileId} = task;
    const current = profiles.profileIdForTab(route);
    if (current && current !== previousProfileId) profiles.unbindTab(route,current);
    if (previousProfileId) profiles.bindTab(route,previousProfileId);
    restoreFresh(context,route,task.url,task.title);
  }
  async function prepareTabProfile({owner,route,profileId,forceBackendChange=false,destinationBackendKind="embedded",deferPageMaterialization=false}) {
    if (!route) return {status:"no-tab",physicalChanged:false,requiresEmbeddedRebuild:false};
    const key = runtime.routeKey(route), target = profiles.getProfile(profileId), context = locate(owner,route);
    profileId=target.id;
    checkIdle(context,route);
    let previousProfileId = profiles.profileIdForTab(route);
    const contents = context.thread?.page?.view?.webContents;
    if (alive(contents)) {
      const id = profiles.profileIdForSession(contents.session);
      if (!id || previousProfileId && id !== previousProfileId) throw Error("浏览器网页的资料归属发生变化，请刷新后重试");
      previousProfileId ??= id;
    }
    const url = runtime.rememberedURL(alive(contents) ? contents.getURL() : context.thread?.page?.pendingUrl || context.thread?.snapshot?.url) ??
      runtime.rememberedURL(context.thread?.page?.url) ?? "about:blank#chatnpd-new-tab";
    const title = alive(contents) ? contents.getTitle?.() ?? "" : context.thread?.snapshot?.title ?? "";
    if (previousProfileId === profileId && forceBackendChange!==true)
      return {status:"unchanged",url,physicalChanged:false,requiresEmbeddedRebuild:false};
    if(!["embedded","official-chrome"].includes(destinationBackendKind)||deferPageMaterialization!==false&&deferPageMaterialization!==true||deferPageMaterialization!== (destinationBackendKind==="official-chrome"))throw Error("目标浏览器环境移交合同无效");
    if(destinationBackendKind==="embedded")profiles.resolveProfileSession(profileId);
    if (typeof profiles.unbindTab !== "function") throw Error("浏览器资料解绑合同尚未就绪，请稍后重试");
    if (previousProfileId && !context.thread) throw Error("此标签页的原生网页归属尚未就绪，请稍后重试");
    if (prepared.has(key)) throw Error("此标签页正在切换浏览器资料，请稍后重试");
    const token = runtime.beginTabTransition(route,profileId);
    const task = {key,token,owner,route:{conversationId:route.conversationId,browserTabId:route.browserTabId},profileId,previousProfileId,context,url,title:String(title).slice(0,1024),reset:false,destinationBackendKind,deferPageMaterialization};
    prepared.set(key,task);
    try {
      if (context.thread) {
        if (typeof manager.reset !== "function" || typeof manager.materializeThreadPageState !== "function") throw Error("原生浏览器资料切换合同不可用");
        const allowConfirmedUnload = await confirmReplacement(context,route,contents,url);
        checkIdle(context,route);
        await closeOldGuest(context,route,contents,allowConfirmedUnload);
        task.reset = true; manager.reset(context.state.owner,route.conversationId,route.browserTabId);
        const remaining = context.thread.page?.view?.webContents;
        if (alive(contents) || alive(remaining)) throw Error("旧网页尚未关闭，无法更换它的登录环境");
        checkIdle(context,route);
      }
      if (previousProfileId) profiles.unbindTab(route,previousProfileId);
      profiles.bindTab(route,profileId);
      if(!task.deferPageMaterialization)restoreFresh(context,route,url,task.title);
      return {status:"prepared",url,previousProfileId,profileId,physicalChanged:true,requiresEmbeddedRebuild:!task.deferPageMaterialization,requiresBrowserSurfaceRebuild:true,destinationBackendKind:task.destinationBackendKind,browserKind:target.browserKind};
    } catch (error) {
      try { if (task.reset && !alive(contents)) await rollback(task); }
      finally { prepared.delete(key); runtime.finishTabTransition(token); }
      throw error;
    }
  }
  async function completeTabProfile({owner,route,profileId,committed}) {
    if (!route) return {completed:false};
    profileId=profiles.getProfile(profileId).id;
    const key = runtime.routeKey(route), task = prepared.get(key);
    if (!task) return {completed:false};
    if (task.profileId !== profileId || task.owner !== owner) throw Error("浏览器资料切换回执归属不一致");
    try {
      if (!committed) await rollback(task);
      else {
        const windowRoute = profiles.profileWindowRoute(task.context.window);
        if (windowRoute?.conversationId === route.conversationId && windowRoute.browserTabId === route.browserTabId)
          profiles.bindWindow(task.context.window,profiles.getProfile(profileId).id,{route});
      }
      return {completed:true};
    } finally { prepared.delete(key); runtime.finishTabTransition(task.token); }
  }
  function dispose() { disposed = true; for (const task of prepared.values()) runtime.finishTabTransition(task.token); prepared.clear(); }
  return {prepareTabProfile,completeTabProfile,dispose,supportsChromeBackendTransitions:true};
}
module.exports = {createTabProfileHooks};
