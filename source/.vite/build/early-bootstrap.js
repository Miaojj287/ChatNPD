/* REA local stock-Electron compatibility probe: original file follows unchanged. */
const __reaElectron = require("electron");
__reaElectron.app.setName("ChatNPD");
const __reaBrowserSigninStartup = require("./rea-browser-account-startup.cjs").configureBrowserSigninBeforeProfiles(__reaElectron);
require("./rea-native-lifetime.cjs").install(__reaElectron.app);
const __reaOriginalPreferences = require("./rea-owl-internal-preferences.cjs").installEarly(__reaElectron);
require("./rea-native-lifetime.cjs").ownCleanup(() => __reaOriginalPreferences.dispose());
Object.defineProperty(__reaElectron.app, "isPackaged", { configurable: true, get: () => true });
require("./rea-environment.cjs");
require("./rea-browser-profiles.cjs").install(__reaElectron, process.env.REA_PROVIDER_HOME);
const __reaBrowserSessionContract = require("./rea-browser-session.cjs").install(__reaElectron);
require("./rea-native-lifetime.cjs").ownCleanup(() => __reaBrowserSessionContract.dispose());
const __reaObserverArguments = process.argv.slice();
const __reaObserverRequested = require("./rea-responses-observer.cjs").developmentRequested({ argv: __reaObserverArguments, env: process.env });
const __reaObserverCwdArguments = __reaObserverArguments.filter(value => value.startsWith("--chatnpd-responses-observer-cwd="));
const __reaObserverCwd = __reaObserverCwdArguments.length === 1 ? __reaObserverCwdArguments[0].slice("--chatnpd-responses-observer-cwd=".length) : null;
process.argv = process.argv.filter(value => value !== "--chatnpd-responses-observer" && !value.startsWith("--chatnpd-responses-observer-cwd="));
delete process.env.CHATNPD_DEV_RESPONSES_OBSERVER;
__reaElectron.app.commandLine.removeSwitch("chatnpd-responses-observer");
__reaElectron.app.commandLine.removeSwitch("chatnpd-responses-observer-cwd");
require("./rea-browsing-data.cjs").install(__reaElectron);
require("./rea-browser-permissions.cjs").install(__reaElectron, process.env.REA_PROVIDER_HOME);
require("./rea-autofill-manager.cjs").install(__reaElectron, process.env.REA_PROVIDER_HOME);
require("./rea-browser-extensions.cjs").install(__reaElectron, process.env.REA_PROVIDER_HOME);
require("./rea-browser-webcontents.cjs").install(__reaElectron);
require("./rea-browser-media.cjs").install(__reaElectron);
require("./rea-task-manager.cjs").install(__reaElectron);
const __reaProvider = require("./rea-provider.cjs");
__reaProvider.configureResponsesObserverDevelopment({ requested: __reaObserverRequested, expectedCwd: __reaObserverCwd,
  providerHome: process.env.REA_PROVIDER_HOME,
  recordingDirectory: require("node:path").resolve(process.resourcesPath, "../../..", "research/2026-10-28-desktop-batch6/core-controls/catalog-diagnosis/observer-relay/runtime") });
require("./rea-mobile-remote.cjs").install(__reaElectron);
require("./rea-message-channels.cjs").install(__reaElectron, process.env.REA_PROVIDER_HOME);
require("./rea-download-history.cjs").install(__reaElectron, process.env.REA_PROVIDER_HOME);
require("./rea-browser-history.cjs").install(__reaElectron, process.env.REA_PROVIDER_HOME);
require("./rea-browser-profile-import.cjs").install(__reaElectron);
/* REA_OWL_FALLBACKS_BEGIN */
const __reaOwlAppFallbacks = {
  beginNativeMenuTracking: () => {},
  endNativeMenuTracking: () => {},
  configureMeasurementCollection: () => {},
  collectMeasurements: () => ({ collectedAt: Date.now(), measurements: [] }),
  isRuntimeFeatureEnabled: () => false,
  setDebugChromePagesEnabled: () => {},
  setLegacyChromePolicyFallbackEnabled: () => {},
  setRuntimeFeatures: () => {},
};
for (const [name, fallback] of Object.entries(__reaOwlAppFallbacks)) {
  if (typeof __reaElectron.app[name] !== "function") __reaElectron.app[name] = fallback;
}
const __reaBrowserAccountPagePolicy = require("./rea-browser-account-policy.cjs").installNativeBrowserAccountPolicy(__reaElectron);
require("./rea-native-lifetime.cjs").ownCleanup(() => __reaBrowserAccountPagePolicy.dispose());
const __reaPatchOwlModules = () => {
  const moduleFallbacks = [
    ["BrowserWindow", "isAlwaysOnTopSupported", () => require("./rea-stock-desktop-capabilities.cjs").supportsAlwaysOnTop(__reaElectron)],
    ["BrowserWindow", "isInputShapeSupported", () => false],
    ["BrowserWindow", "isSystemBackdropSupported", () => require("./rea-stock-desktop-capabilities.cjs").supportsSystemBackdrop(__reaElectron)],
    ["Notification", "getPermissionStatus", async () => require("./rea-notification-permissions.cjs").getPermissionStatus()],
    ["screen", "isCursorScreenPointSupported", () => require("./rea-stock-desktop-capabilities.cjs").supportsCursorScreenPoint(__reaElectron)],
    ["shell", "readShortcutLink", () => { throw new Error("Windows shortcut links unavailable in this macOS lab"); }],
    ["systemPreferences", "getFontFamilies", () => require("./rea-stock-desktop-capabilities.cjs").getFontFamilies()],
  ];
  for (const [moduleName, name, fallback] of moduleFallbacks) {
    try {
      const target = __reaElectron[moduleName];
      if (target && typeof target[name] !== "function") target[name] = fallback;
    } catch { /* Some Electron modules become available only after app ready. */ }
  }
};
__reaPatchOwlModules();
__reaElectron.app.whenReady().then(__reaPatchOwlModules);
const __reaPatchOwlSession = (session) => {
  if (session && typeof session.setPermissionPromptHandler !== "function") {
    session.setPermissionPromptHandler = () => {
      session.setPermissionRequestHandler?.((_webContents, _permission, callback) => callback(false));
    };
  }
  if (session && typeof session.setOpenURLHandler !== "function") session.setOpenURLHandler = () => {};
  if (session && typeof session.setWebContentsActivationHandler !== "function") session.setWebContentsActivationHandler = () => {};
  if (session && typeof session.setPreferredLanguages !== "function") session.setPreferredLanguages = (languages) => require("./rea-browser-languages.cjs").setPreferredLanguages(session, languages);
};
__reaElectron.app.on("session-created", __reaPatchOwlSession);
__reaElectron.app.whenReady().then(() => __reaPatchOwlSession(__reaElectron.session.defaultSession));
/* REA_OWL_FALLBACKS_END */
const __reaPatchSession = (session) => {
  if (session && typeof session.setWebsiteReportingEnabled !== "function") session.setWebsiteReportingEnabled = () => {};
};
__reaElectron.app.on("session-created", __reaPatchSession);
__reaElectron.app.whenReady().then(() => __reaPatchSession(__reaElectron.session.defaultSession));
__reaElectron.app.on("web-contents-created", (_event, contents) => {
  if (typeof contents.setDevToolsStyle !== "function") contents.setDevToolsStyle = () => {};
});
__reaElectron.app.on("browser-window-created", (_event, window) => {
  console.error("[rea-offline-lab] browser-window-created");
  window.webContents.on("did-finish-load", () => console.error("[rea-offline-lab] renderer-did-finish-load"));
  window.webContents.on("did-fail-load", (_event, code) => console.error("[rea-offline-lab] renderer-did-fail-load code=" + code));
});
console.error("[rea-offline-lab] stock runtime compatibility shim loaded");
require("./rolldown-runtime-CPUxUITh.js");const e=require("./browser-background-switches-IQUsnzYP.js"),t=require("./file-based-logger-DZHKnvwL.js"),n=require("./desktop-open-path-queue-tez0sDbS.js");let r=require("electron");function i(){let e=new Set(r.app.commandLine.getSwitchValue(`enable-features`).split(`,`).filter(Boolean));e.add(`DevToolsWebMCPSupport`),r.app.commandLine.removeSwitch(`enable-features`),r.app.commandLine.appendSwitch(`enable-features`,[...e].join(`,`));let t=new Set(r.app.commandLine.getSwitchValue(`enable-blink-features`).split(`,`).filter(Boolean));t.add(`WebMCP`),r.app.commandLine.removeSwitch(`enable-blink-features`),r.app.commandLine.appendSwitch(`enable-blink-features`,[...t].join(`,`))}function a({buildFlavor:e,env:n}){let r=n.CODEX_ELECTRON_CHROMIUM_SWITCHES?.trim();if(e!==t.i.Dev||!r)return[];let i;try{i=JSON.parse(r)}catch{throw Error(`CODEX_ELECTRON_CHROMIUM_SWITCHES must be valid JSON`)}if(typeof i!=`object`||!i||Array.isArray(i))throw Error(`CODEX_ELECTRON_CHROMIUM_SWITCHES must be a JSON object`);return Object.entries(i).map(([e,t])=>{if(e.length===0)throw Error(`CODEX_ELECTRON_CHROMIUM_SWITCHES contains an empty switch name`);if(t!=null&&typeof t!=`string`)throw Error(`CODEX_ELECTRON_CHROMIUM_SWITCHES value for ${e} must be a string or null`);return t==null?{name:e}:{name:e,value:t}})}var o=`owl-scoped-user-agent-additional-hosts`,s=`owl-scoped-user-agent-prefix`;function c({isPackaged:e}){return e?[{name:o,value:`openai.com,chatgpt.com,chatgpt.site,chatgpt-team.site`},{name:s,value:`CodexBrowser`}]:[]}for(let e of a({buildFlavor:t.i.resolve(),env:process.env}))r.app.commandLine.appendSwitch(e.name,e.value);i();var l=new Set(r.app.commandLine.getSwitchValue(`disable-blink-features`).split(`,`).filter(Boolean));l.add(`ReplacedNormalFlowStackingInlinePaint`),r.app.commandLine.removeSwitch(`disable-blink-features`),r.app.commandLine.appendSwitch(`disable-blink-features`,[...l].join(`,`)),r.app.commandLine.appendSwitch(`enable-features`,[r.app.commandLine.getSwitchValue(`enable-features`),`DocumentPolicyIncludeJSCallStacksInCrashReports`].filter(e=>e!==``).join(`,`));for(let e of c({isPackaged:r.app.isPackaged}))r.app.commandLine.hasSwitch(e.name)||r.app.commandLine.appendSwitch(e.name,e.value);var u=[r.app.commandLine.getSwitchValue(`disable-features`),`OwlNativeCaret`];if(r.app.commandLine.hasSwitch(`codex-browser-background-networking-disabled`)){for(let t of e.r)r.app.commandLine.appendSwitch(t);u.push(...e.t)}r.app.commandLine.appendSwitch(`disable-features`,u.filter(e=>e!==``).join(`,`)),e.f(),n.a(process.platform===`darwin`),d().catch(async e=>{let{getLogger:t}=await Promise.resolve().then(()=>require("./application-network-startup-B4Wezh-6.js")).then(e=>e.r);t().error(`Desktop network requirements prevented startup`,{safe:{},sensitive:{error:e}}),r.app.exit(1)});async function d(){process.platform===`linux`&&await r.app.whenReady(),await n.o();let{initializeNodeNetworkPermissions:e}=await Promise.resolve().then(()=>require("./startup-requirements-CuyNnLmn.js")).then(e=>e.n);await e()&&await Promise.resolve().then(()=>require("./bootstrap-CoL4UX0u.js"))}
//# sourceMappingURL=early-bootstrap.js.map
