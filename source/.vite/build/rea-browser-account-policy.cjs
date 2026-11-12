"use strict";

// Lease the original host's Chrome page gate for native account pages. Observe
// the application's real baseline before opening anything, then restore it
// after the last account page closes. This does not grant Google service access
// or change a Profile's cached browser sign-in policy.
const controllers = new WeakMap();
const ownData = (value,key) => {
  if (!value || !["object","function"].includes(typeof value)) return undefined;
  const descriptor=Object.getOwnPropertyDescriptor(value,key);
  return descriptor && Object.hasOwn(descriptor,"value") ? descriptor.value : undefined;
};
function nativeGate() {
  try {
    const binding=process._linkedBinding("electron_browser_app");
    const nativeApp=ownData(binding,"app");
    if (!nativeApp) return null;
    // This host puts App APIs directly on the singleton. Its prototype is
    // EventEmitter, so a prototype-only inventory misses the original method.
    const isNativeMethod=value => typeof value === "function" && /\[native code\]/.test(Function.prototype.toString.call(value));
    const ownMethod=ownData(nativeApp,"setDebugChromePagesEnabled");
    if (isNativeMethod(ownMethod)) return {nativeApp,method:ownMethod};
    for (let prototype=Object.getPrototypeOf(nativeApp),depth=0;prototype && depth<8;prototype=Object.getPrototypeOf(prototype),depth++) {
      const method=ownData(prototype,"setDebugChromePagesEnabled");
      if (isNativeMethod(method)) return {nativeApp,method};
    }
  } catch { /* Stock-host fallbacks do not implement the native page gate. */ }
  return null;
}
function unavailable(reason) {
  return {available:false,state:()=>({available:false,reason}),acquire(){throw Error(reason);},dispose(){}};
}
function installNativeBrowserAccountPolicy(electron) {
  const gate=nativeGate();
  if (!gate || gate.nativeApp !== electron.app) return unavailable("native-account-page-gate-unavailable");
  const {nativeApp,method}=gate;
  if (controllers.has(nativeApp)) return controllers.get(nativeApp);
  const previous=Object.getOwnPropertyDescriptor(nativeApp,"setDebugChromePagesEnabled");
  if (previous && previous.configurable !== true) return unavailable("native-account-page-gate-not-configurable");
  if (previous && (!Object.hasOwn(previous,"value") || previous.value !== method)) return unavailable("native-account-page-gate-owner-changed");
  let disposed=false,baseline=null;
  const leases=new Set();
  const apply=value => Reflect.apply(method,nativeApp,[value]);
  const wrapper=function(value) {
    if (typeof value !== "boolean") throw Error("native-account-page-gate-boolean-required");
    if (disposed) return apply(value);
    const result=apply(leases.size ? true : value);
    baseline=value;
    return result;
  };
  Object.defineProperty(nativeApp,"setDebugChromePagesEnabled",{value:wrapper,configurable:true,writable:true,enumerable:previous?.enumerable??false});
  const controller={available:true,
    state:()=>({available:true,baselineObserved:typeof baseline === "boolean",requestedEnabled:baseline,activeLeases:leases.size,disposed}),
    initialization() {
      if (disposed) throw Error("native-account-page-gate-closed");
      const commandLine=electron.app.commandLine;
      const specified=commandLine.hasSwitch("allow-browser-signin");
      const value=specified ? commandLine.getSwitchValue("allow-browser-signin") : null;
      return {scope:"fixed-browser-identity-startup-options",appReady:electron.app.isReady(),
        allowBrowserSignin:{specified,value:typeof value === "string" ? value.toLowerCase() === "true" : null},
        experimentalAiStableChannel:commandLine.hasSwitch("experimental-ai-stable-channel"),
        nativeAppAccountSurface:require("./rea-browser-account-api-surface.cjs").inspectBrowserAccountAppSurface(electron),
        pageGate:controller.state()};
    },
    acquire() {
      if (disposed) throw Error("native-account-page-gate-closed");
      if (typeof baseline !== "boolean") throw Error("native-account-page-gate-baseline-unobserved");
      const lease={};
      if (!leases.size) apply(true);
      leases.add(lease);
      let released=false;
      return {release() {
        if (released) return;
        released=true;
        if (!leases.delete(lease) || disposed || leases.size) return;
        apply(baseline);
      }};
    },
    dispose() {
      if (disposed) return;
      disposed=true;leases.clear();
      electron.app.removeListener("will-quit",controller.dispose);
      if (ownData(nativeApp,"setDebugChromePagesEnabled") === wrapper) {
        if (typeof baseline === "boolean") { try { apply(baseline); } catch { /* Native teardown may already be in progress. */ } }
        previous ? Object.defineProperty(nativeApp,"setDebugChromePagesEnabled",previous) : delete nativeApp.setDebugChromePagesEnabled;
      }
      controllers.delete(nativeApp);
    }};
  controllers.set(nativeApp,controller);
  electron.app.once("will-quit",controller.dispose);
  return controller;
}
function getNativeBrowserAccountPolicy(electron) {
  return controllers.get(electron.app) ?? unavailable("native-account-page-policy-not-installed");
}
module.exports={installNativeBrowserAccountPolicy,getNativeBrowserAccountPolicy};
