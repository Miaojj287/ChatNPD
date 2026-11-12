"use strict";

// Lazy, main-process-only official Chrome engine. Importing this file performs
// no process launch or profile read. Persistent browser data stays with Chrome.
const fs = require("node:fs"), path = require("node:path"), os = require("node:os");
const { createHash, randomUUID } = require("node:crypto");
const { execFile, spawn } = require("node:child_process");
const { TextDecoder } = require("node:util");
const { createPipeTransport } = require("./rea-browser-chrome-transport.cjs");
const { createChromeNativeConfirmationWatcher } = require("./rea-browser-native-confirmation-watch.cjs");
const { createAccountTargetLifecycleWatcher } = require("./rea-browser-account-target-watch.cjs");
const CHROME_REQUIREMENT = 'anchor apple generic and identifier "com.google.Chrome" and certificate 1[field.1.2.840.113635.100.6.2.6] exists and certificate leaf[field.1.2.840.113635.100.6.1.13] exists and certificate leaf[subject.OU] = "EQHXZ8M8AV"';
const HELPER_NAME = "ChatNPD Chrome Profile", HELPER_IDENTIFIER = "com.miaoyijun.chatnpd.chrome-profile";
const ID = /^(?:default|[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12})$/;
const TOKEN = /^[A-Za-z0-9_.:-]{1,512}$/;
const HEX = /^[0-9a-f]{64}$/;
const CONTROL_URLS = Object.freeze({ version: "chrome://version/", people: "chrome://settings/people", sync: "chrome://settings/syncSetup" });
const OWNER_SCRIPT = `(async()=>{
  if(location.protocol!=="chrome:"||location.hostname!=="version")throw Error("native-version-page-required");
  const element=document.getElementById("profile_path");if(!element)throw Error("native-profile-path-node-missing");
  const read=()=>element.textContent?.trim()??"";if(read())return read();
  return await new Promise((resolve,reject)=>{
    let observer,timer,done=false;const finish=(value,error)=>{if(done)return;done=true;clearTimeout(timer);observer?.disconnect();error?reject(Error(error)):resolve(value);};
    observer=new MutationObserver(()=>{const value=read();if(value)finish(value);});observer.observe(element,{childList:true,subtree:true,characterData:true});
    timer=setTimeout(()=>finish(null,"native-profile-path-timeout"),4000);const value=read();if(value)finish(value);
  });
})()`;
const own = (value, key) => Object.prototype.hasOwnProperty.call(value, key);
const object = value => value != null && typeof value === "object" && !Array.isArray(value);
const digest = value => createHash("sha256").update(value).digest("hex");
const fingerprint = stat => [stat.dev, stat.ino, stat.size, stat.mode, stat.uid, stat.mtimeMs, stat.ctimeMs].join(":");
const failure = (code, message, effectMayHaveOccurred = false) => Object.assign(Error(message), { code, effectMayHaveOccurred });
const idFor = value => { if (typeof value !== "string" || !ID.test(value)) throw failure("chrome_engine_profile_invalid", "浏览器资料标识无效"); return value; };
function absolute(value) {
  return typeof value === "string" && value.length <= 4096 && !/[\u0000-\u001f\u007f]/.test(value) && path.isAbsolute(value) && path.normalize(value) === value;
}
function browserUrl(value = "about:blank") {
  if (value === "about:blank") return value;
  if (typeof value !== "string" || value.length > 16384 || /[\u0000-\u001f\u007f]/.test(value)) throw failure("chrome_engine_url_invalid", "网页地址无效");
  let url; try { url = new URL(value); } catch { throw failure("chrome_engine_url_invalid", "请输入完整的网页地址"); }
  if (!["http:", "https:"].includes(url.protocol) || url.username || url.password) throw failure("chrome_engine_url_invalid", "网页地址协议或账号信息无效");
  return url.href;
}
function combineSignals(signals) {
  const controller = new AbortController(), bindings = [];
  for (const signal of signals.filter(Boolean)) if (typeof signal.aborted !== "boolean" || typeof signal.addEventListener !== "function" || typeof signal.removeEventListener !== "function")
    throw failure("chrome_engine_signal_invalid", "浏览器取消参数无效");
  for (const signal of signals.filter(Boolean)) {
    if (signal.aborted) { controller.abort(); break; }
    const callback = () => controller.abort(); signal.addEventListener("abort", callback, { once: true }); bindings.push([signal, callback]);
  }
  return { signal: controller.signal, dispose: () => { for (const [signal, callback] of bindings) signal.removeEventListener("abort", callback); } };
}

function createChromeEngineService({ home, registry, resourcesPath, maxActiveProfiles = 4, idleTimeoutMs = 60000, transportLimits } = {}) {
  if (!absolute(home) || !registry || ["get", "getLegacyProfile", "resolveLocalProfileId"].some(key => typeof registry[key] !== "function") ||
      !Number.isInteger(maxActiveProfiles) || maxActiveProfiles < 1 || maxActiveProfiles > 8 || !Number.isInteger(idleTimeoutMs) || idleTimeoutMs < 0 || idleTimeoutMs > 300000)
    throw failure("chrome_engine_configuration_invalid", "浏览器引擎配置无效");
  const user = os.userInfo(), uid = typeof process.getuid === "function" ? process.getuid() : user.uid;
  const actualResources = resourcesPath ?? process.resourcesPath;
  if (actualResources != null && !absolute(actualResources)) throw failure("chrome_engine_configuration_invalid", "浏览器组件路径无效");
  const helperDirectory = actualResources ? path.join(actualResources, "native", "rea-browser-google-chrome") : path.resolve(__dirname, "../../native/rea-browser-google-chrome");
  const chromeCandidates = ["/Applications/Google Chrome.app", path.join(user.homedir, "Applications/Google Chrome.app")];
  const environment = Object.freeze({ PATH: "/usr/bin:/bin:/usr/sbin:/sbin", HOME: user.homedir, USER: user.username, LOGNAME: user.username, LANG: "en_US.UTF-8" });
  const engines = new Map(), pendingStarts = new Map(), finiteCommands = new Set(), listeners = new Set();
  const lifetime = new AbortController(); let disposed = false, disposing = false, disposePromise = null, generation = 0, chromeCache = null, helperCache = null, chromePromise = null, helperPromise = null;

  function live() { if (disposed) throw failure("chrome_engine_service_closed", "浏览器引擎服务已关闭"); }
  function emit(value) { for (const listener of [...listeners]) { try { const result = listener(Object.freeze(value)); if (result?.then) Promise.resolve(result).catch(() => {}); } catch {} } }
  function lstat(file) { try { return fs.lstatSync(file, { throwIfNoEntry: false }); } catch { throw failure("chrome_engine_path_unavailable", "浏览器组件或资料路径暂时无法核验"); } }
  function noLinks(file) {
    let at = path.parse(file).root;
    for (const component of file.slice(at.length).split(path.sep).filter(Boolean)) {
      at = path.join(at, component); const stat = lstat(at);
      if (!stat) return false;
      if (stat.isSymbolicLink()) throw failure("chrome_engine_symlink_rejected", "浏览器组件或资料路径包含链接");
    }
    return true;
  }
  function regular(file, { maximum, groupWrite = false, hardLinks = false } = {}) {
    if (!noLinks(file)) return null;
    const stat = lstat(file);
    if (!stat?.isFile() || stat.isSymbolicLink() || stat.uid !== uid && stat.uid !== 0 || stat.mode & (groupWrite ? 0o002 : 0o022) ||
        !hardLinks && stat.nlink !== 1 || stat.size > maximum) throw failure("chrome_engine_component_invalid", "浏览器组件文件身份无效");
    return stat;
  }
  function readComponent(file, maximum) {
    const before = regular(file, { maximum }); if (!before) throw failure("chrome_engine_component_missing", "浏览器组件尚未安装");
    let fd, bytes;
    try {
      fd = fs.openSync(file, fs.constants.O_RDONLY | fs.constants.O_NOFOLLOW);
      if (fingerprint(fs.fstatSync(fd)) !== fingerprint(before)) throw failure("chrome_engine_component_changed", "浏览器组件正在更新");
      bytes = fs.readFileSync(fd);
      if (bytes.length > maximum || fingerprint(fs.fstatSync(fd)) !== fingerprint(before) || fingerprint(lstat(file) ?? {}) !== fingerprint(before))
        throw failure("chrome_engine_component_changed", "浏览器组件正在更新");
      return bytes;
    } catch (error) { bytes?.fill(0); throw typeof error?.code === "string" && error.code.startsWith("chrome_") ? error : failure("chrome_engine_component_unavailable", "浏览器组件暂时不可读取"); }
    finally { if (fd != null) fs.closeSync(fd); }
  }
  function command(executable, args, { signal, timeout = 12000, maximum = 131072 } = {}) {
    live(); const combined = combineSignals([lifetime.signal, signal]);
    return new Promise((resolve, reject) => {
      let child;
      try {
        child = execFile(executable, args, { env: environment, encoding: "utf8", maxBuffer: maximum, timeout, killSignal: "SIGTERM", signal: combined.signal, windowsHide: true }, (error, stdout) => {
          finiteCommands.delete(child); combined.dispose();
          if (error) reject(failure(combined.signal.aborted ? "chrome_engine_canceled" : "chrome_engine_verification_failed", combined.signal.aborted ? "浏览器操作已取消" : "未能核验官方 Chrome 或资料组件"));
          else resolve(stdout);
        }); finiteCommands.add(child);
      } catch { combined.dispose(); reject(failure("chrome_engine_component_unavailable", "浏览器组件暂时不可运行")); }
    });
  }
  function chromeFiles(bundle) {
    if (!noLinks(bundle)) return null;
    const base = lstat(bundle);
    if (!base?.isDirectory() || base.uid !== uid && base.uid !== 0 || base.mode & 0o002) throw failure("chrome_engine_identity_invalid", "Google Chrome 应用身份无效");
    const executable = path.join(bundle, "Contents/MacOS/Google Chrome"), plist = path.join(bundle, "Contents/Info.plist");
    const exe = regular(executable, { maximum: 268435456, groupWrite: true, hardLinks: true }), info = regular(plist, { maximum: 1048576, groupWrite: true });
    if (!exe || !info || !(exe.mode & 0o111)) throw failure("chrome_engine_identity_invalid", "Google Chrome 安装内容不完整");
    return { bundle, executable, plist, key: [fingerprint(base), fingerprint(exe), fingerprint(info)].join("|") };
  }
  async function officialChrome() {
    live(); if (process.platform !== "darwin") throw failure("chrome_engine_platform_unavailable", "此浏览器引擎目前仅支持 macOS");
    // The verified bundle stays trusted while its bundle, executable and Info.plist
    // fingerprints are unchanged; an update or replacement re-runs codesign.
    if (chromeCache) { try { if (chromeFiles(chromeCache.bundle)?.key === chromeCache.key) return chromeCache; } catch {} chromeCache = null; }
    if (chromePromise) return chromePromise;
    chromePromise = (async () => {
      for (const bundle of chromeCandidates) {
        let files; try { files = chromeFiles(bundle); } catch { continue; } if (!files) continue;
        try {
          await command("/usr/bin/codesign", ["--verify", "--deep", "-R", "=" + CHROME_REQUIREMENT, bundle]);
          const info = JSON.parse(await command("/usr/bin/plutil", ["-convert", "json", "-o", "-", files.plist], { maximum: 1048576 }));
          if (info.CFBundleIdentifier !== "com.google.Chrome" || info.CFBundleExecutable !== "Google Chrome" || typeof info.CFBundleShortVersionString !== "string" ||
              !/^\d+(?:\.\d+){1,4}$/.test(info.CFBundleShortVersionString) || chromeFiles(bundle)?.key !== files.key) throw Error("identity");
          return chromeCache = Object.freeze({ ...files, version: info.CFBundleShortVersionString, checkedAt: Date.now() });
        } catch (error) { if (disposed) throw error; }
      }
      throw failure("chrome_engine_official_missing", "请安装可核验的 Google 官方稳定版 Chrome");
    })().finally(() => { chromePromise = null; }); return chromePromise;
  }
  async function profileHelper() {
    live(); const binary = path.join(helperDirectory, HELPER_NAME), manifestFile = path.join(helperDirectory, "native-build.json");
    const binaryStat = regular(binary, { maximum: 8388608 }), manifestStat = regular(manifestFile, { maximum: 65536 });
    if (!binaryStat || !manifestStat || !(binaryStat.mode & 0o111)) throw failure("chrome_engine_helper_missing", "Chrome 资料组件尚未安装");
    const key = fingerprint(binaryStat) + "|" + fingerprint(manifestStat);
    if (helperCache?.key === key) return helperCache;
    if (helperPromise) return helperPromise;
    helperPromise = (async () => {
      let manifestBytes, binaryBytes;
      try {
        manifestBytes = readComponent(manifestFile, 65536); const manifest = JSON.parse(new TextDecoder("utf-8", { fatal: true }).decode(manifestBytes));
        if (!object(manifest) || manifest.version !== 1 || manifest.component !== "chatnpd-google-chrome-profile" || manifest.executable !== HELPER_NAME ||
            manifest.signingIdentifier !== HELPER_IDENTIFIER || manifest.googleBundleId !== "com.google.Chrome" || manifest.googleTeamId !== "EQHXZ8M8AV" ||
            ["exactArgumentInspection", "currentUserProcessInspection", "doesNotDecodeEnvironment", "doesNotLaunchChrome", "normalQuitRequiresExactOwnedRoot", "doesNotReadCredentials", "desktopProfileInspectionOnly"].some(k => manifest[k] !== true) ||
            manifest.desktopRootScope !== "system-user-google-chrome" || !Array.isArray(manifest.supportedOperations) || !manifest.supportedOperations.includes("inspect") || !manifest.supportedOperations.includes("hide") || manifest.expectedIdentityRequiredForPresentation!==true || manifest.doesNotHideDesktopChrome!==true ||
            !HEX.test(manifest.binarySha256 ?? "") || !HEX.test(manifest.sourceSha256 ?? "") || !HEX.test(manifest.buildScriptSha256 ?? ""))
          throw failure("chrome_engine_helper_invalid", "Chrome 资料组件身份不匹配");
        binaryBytes = readComponent(binary, 8388608); if (digest(binaryBytes) !== manifest.binarySha256) throw failure("chrome_engine_helper_invalid", "Chrome 资料组件已变化");
        await command("/usr/bin/codesign", ["--verify", "--strict", "-R", '=identifier "' + HELPER_IDENTIFIER + '"', binary]);
        if (fingerprint(regular(binary, { maximum: 8388608 })) + "|" + fingerprint(regular(manifestFile, { maximum: 65536 })) !== key)
          throw failure("chrome_engine_helper_changed", "Chrome 资料组件正在更新");
        return helperCache = Object.freeze({ binary, key, binarySha256: manifest.binarySha256, confirmationStateSupported: manifest.supportedOperations.includes("confirmation-state") });
      } finally { manifestBytes?.fill(0); binaryBytes?.fill(0); }
    })().finally(() => { helperPromise = null; }); return helperPromise;
  }
  function resolveManagedProfile(inputId) {
    live(); const supplied = idFor(inputId), logicalProfileId = idFor(registry.resolveLocalProfileId(supplied)), row = registry.get(logicalProfileId);
    if (!row || row.id !== logicalProfileId) throw failure("chrome_engine_profile_changed", "浏览器资料归属已变化");
    let source = row, physicalProfileId = logicalProfileId, preserved = false;
    if (row.legacyChromeProfileId != null) {
      physicalProfileId = idFor(row.legacyChromeProfileId); source = registry.getLegacyProfile(physicalProfileId); preserved = true;
      if (!source || source.id !== physicalProfileId || source.browserKind !== "chrome" || registry.resolveLocalProfileId(physicalProfileId) !== logicalProfileId)
        throw failure("chrome_engine_legacy_mapping_invalid", "原 Chrome 资料关联已变化");
    }
    if (source.chromeSource === "desktop") throw failure("chrome_engine_desktop_authorization_required", "已有桌面 Chrome 资料需要其原生连接授权");
    if (source.chromeSource != null && source.chromeSource !== "managed" || source.chromeProfileDirectory != null && source.chromeProfileDirectory !== "Default")
      throw failure("chrome_engine_profile_source_invalid", "此 Chrome 资料来源不支持专用连接");
    return Object.freeze({ logicalProfileId, physicalProfileId, preserved, source: "managed", profileDirectory: "Default",
      root: path.join(home, "browser-profiles", physicalProfileId, "google-chrome"), expectedProfilePath: path.join(home, "browser-profiles", physicalProfileId, "google-chrome", "Default") });
  }
  function profileDirectories(profile, create = false) {
    if (!noLinks(home)) throw failure("chrome_engine_home_unavailable", "浏览器资料目录尚未就绪");
    const base = lstat(home);
    if (!base?.isDirectory() || base.uid !== uid || base.mode & 0o022 || fs.realpathSync.native(home) !== home)
      throw failure("chrome_engine_home_invalid", "浏览器资料目录归属无效");
    let at = home;
    for (const part of ["browser-profiles", profile.physicalProfileId, "google-chrome", "Default"]) {
      at = path.join(at, part); let stat = lstat(at);
      if (!stat && create) { fs.mkdirSync(at, { mode: 0o700 }); stat = lstat(at); }
      if (!stat) return { exists: false, root: profile.root, expectedProfilePath: profile.expectedProfilePath };
      if (!stat.isDirectory() || stat.isSymbolicLink() || stat.uid !== uid || stat.mode & 0o022 || fs.realpathSync.native(at) !== at)
        throw failure("chrome_engine_root_invalid", "Chrome 资料目录归属无效");
    }
    return { exists: true, root: profile.root, expectedProfilePath: profile.expectedProfilePath, rootFingerprint: fingerprint(lstat(profile.root)) };
  }
  async function inspectRoot(profile, chrome, signal) {
    profileDirectories(profile); const helper = await profileHelper();
    const value = JSON.parse(await command(helper.binary, ["inspect", profile.root, chrome.executable], { signal, timeout: 5000, maximum: 16384 }));
    if (value?.ok !== true || value.version !== 1 || typeof value.verificationComplete !== "boolean" || typeof value.running !== "boolean" || !Array.isArray(value.matches) ||
        value.matches.length > 2 || value.running !== (value.matches.length > 0) || value.matches.some(row => !object(row) || !Number.isSafeInteger(row.pid) || row.pid <= 0 ||
          !Number.isSafeInteger(row.startedAtSeconds) || row.startedAtSeconds <= 0 || !Number.isSafeInteger(row.startedAtMicroseconds) || row.startedAtMicroseconds < 0 || row.startedAtMicroseconds >= 1000000))
      throw failure("chrome_engine_inspection_invalid", "Chrome 资料运行状态无法确认");
    return Object.freeze({ verified: value.verificationComplete, running: value.running,
      matches: Object.freeze(value.matches.map(row => Object.freeze({ pid: row.pid, startedAtSeconds: row.startedAtSeconds, startedAtMicroseconds: row.startedAtMicroseconds }))) });
  }
  function sameProcess(left, right) { return left && right && left.pid === right.pid && left.startedAtSeconds === right.startedAtSeconds && left.startedAtMicroseconds === right.startedAtMicroseconds; }
  async function hideOwnedEngine(entry,signal) {
    if(entry.nativePresentationHolds.size)throw failure("chrome_engine_native_confirmation_pending","请先完成当前Google或系统账号确认");
    if(entry.nativeHidePending)return entry.nativeHidePending;
    const task=(async()=>{
    if(entry.nativePresentationHolds.size)throw failure("chrome_engine_native_confirmation_pending","请先完成当前Google或系统账号确认，再打开新网页标签");
    if(!entry.processIdentity)throw failure("chrome_engine_presentation_unowned","浏览器窗口归属尚未确认");
    // Just after launch the process table can be read mid-change (incomplete
    // or a transient second candidate). Re-inspect briefly; a different
    // identity for the single owner still fails.
    let inspection=await inspectRoot(entry.profile,entry.chrome,signal);
    for(let attempt=0;attempt<8&&(!inspection.verified||inspection.matches.length!==1);attempt++){
      await new Promise(resolve=>setTimeout(resolve,250));inspection=await inspectRoot(entry.profile,entry.chrome,signal);
    }
    if(!inspection.verified||inspection.matches.length!==1||!sameProcess(entry.processIdentity,inspection.matches[0]))throw failure("chrome_engine_process_changed","Chrome资料进程归属已变化");
    const helper=await profileHelper(),identity=entry.processIdentity;
    const expected=[identity.pid,identity.startedAtSeconds,identity.startedAtMicroseconds].join(":");
    if(entry.nativePresentationHolds.size)throw failure("chrome_engine_native_confirmation_pending","请先完成当前Google或系统账号确认");
    const hideOnce=async()=>JSON.parse(await command(helper.binary,["hide",entry.profile.root,entry.chrome.executable,expected],{signal,timeout:5000,maximum:16384}));
    const settled=value=>value?.ok===true&&value.verificationComplete===true&&value.presentationObserved===true&&value.hidden===true&&value.onScreenWindows===0;
    // A window Chrome just created can still be appearing; repeat the same
    // owned hide briefly before reporting that it did not hide.
    let value=await hideOnce();
    for(let attempt=0;attempt<6&&!settled(value)&&(value?.matches?.length??1)<=1;attempt++){
      await new Promise(resolve=>setTimeout(resolve,300));
      if(entry.nativePresentationHolds.size)throw failure("chrome_engine_native_confirmation_pending","请先完成当前Google或系统账号确认");
      value=await hideOnce();
    }
    if(value?.ok!==true||value.verificationComplete!==true||value.presentationObserved!==true||value.hidden!==true||value.onScreenWindows!==0||value.matches?.length!==1||!sameProcess(identity,value.matches[0]))throw failure("chrome_engine_presentation_unavailable","Chrome专用窗口未能隐藏，网页尚未打开");
    entry.presentation={hidden:true,onScreenWindows:0,verifiedAt:Date.now()};return {hidden:true,ownedProcess:true,onScreenWindows:0};
      })();
    entry.nativeHidePending=task;
    try{return await task;}finally{if(entry.nativeHidePending===task)entry.nativeHidePending=null;}
  }
  function signinURL(value) {
    try {const url=new URL(value);return !url.username&&!url.password&&(url.protocol==="https:"&&url.hostname==="accounts.google.com"||["chrome:","chrome-untrusted:"].includes(url.protocol)&&["chrome-signin","signin","sync-confirmation","signin-error","profile-customization","signin-dice-web-intercept.top-chrome","signin-email-confirmation","history-sync-optin","managed-user-profile-notice","profile-picker"].includes(url.hostname));}catch {return false;}
  }

  function assertMapping(entry) {
    const current = resolveManagedProfile(entry.profile.logicalProfileId);
    if (current.physicalProfileId !== entry.profile.physicalProfileId || current.root !== entry.profile.root) throw failure("chrome_engine_profile_changed", "浏览器资料归属已变化");
    profileDirectories(current); return current;
  }
  function waitSpawn(child, signal) {
    return new Promise((resolve, reject) => {
      const done = error => { child.removeListener("spawn", onSpawn); child.removeListener("error", onError); signal.removeEventListener("abort", onAbort); error ? reject(error) : resolve(); };
      const onSpawn = () => done(), onError = () => done(failure("chrome_engine_launch_failed", "官方 Chrome 无法启动")), onAbort = () => done(failure("chrome_engine_canceled", "浏览器操作已取消", true));
      child.once("spawn", onSpawn); child.once("error", onError); signal.addEventListener("abort", onAbort, { once: true }); if (signal.aborted) onAbort();
    });
  }
  function recordTargetOwner(entry,{targetId,leaseId=null,role,ownedTarget,sessionId=null,requestToken=null,generation:targetGeneration=randomUUID()}) {
    const prior=entry.targets.get(targetId);
    if(prior) {
      if(prior.leaseId!==leaseId||prior.ownedTarget!==ownedTarget)throw failure("chrome_engine_target_unowned","Chrome目标的清理归属发生变化");
      if(prior.requestToken!==requestToken || sessionId&&prior.sessionId&&prior.sessionId!==sessionId)
        throw failure("chrome_engine_target_unowned","Chrome连接请求或原生Session归属发生变化");
      if(sessionId)prior.sessionId=sessionId;
      return prior;
    }
    const target={targetId,leaseId,role,ownedTarget,sessionId,requestToken,generation:targetGeneration,detached:false,pendingAttachment:sessionId===null,nativeBrowserMembershipObserved:false};
    entry.targets.set(targetId,target);entry.leases.get(leaseId)?.targetIds.add(targetId);return target;
  }
  function forgetTargetOwner(entry,targetId,expected=null) {
    const target=entry.targets.get(targetId);if(!target||expected&&target!==expected)return;
    entry.targets.delete(targetId);entry.leases.get(target.leaseId)?.targetIds.delete(targetId);
  }
  async function closePendingOwnedTarget(entry,targetId) {
    const target=entry.targets.get(targetId);
    if(!target)return true;
    if(target.ownedTarget!==true)throw failure("chrome_engine_target_unowned","此原生账号标签由解除连接流程管理");
    if(entry.exited){target.closeTask?.confirm("process-exit");forgetTargetOwner(entry,targetId,target);return true;}
    if(entry.transport.snapshot().closed)return false;
    const prior=target.closeTask;
    if(prior)return prior.confirmed?true:prior.settled?prior.observeAbsent():prior.promise;
    const task={targetId,generation:target.generation,sessionId:target.sessionId,requestToken:randomUUID(),
      dispatched:false,accepted:false,rejected:false,confirmed:false,settled:false,promise:null,off:null};
    const sameOwner=()=>entry.targets.get(targetId)===target&&target.generation===task.generation&&target.sessionId===task.sessionId;
    const releaseObserver=()=>{try{task.off?.();}catch{}task.off=null;};
    task.confirm=reason=>{
      if(task.confirmed)return true;
      if(!sameOwner()&&!target.nativeDestroyed)return false;
      task.confirmed=true;task.confirmedBy=reason;target.nativeDestroyed=true;releaseObserver();
      forgetTargetOwner(entry,targetId,target);return true;
    };
    task.observeAbsent=async()=>{
      if(task.confirmed)return true;
      if(entry.exited)return task.confirm("process-exit");
      if(!sameOwner()||entry.transport.snapshot().closed)return false;
      try {
        const result=await entry.transport.send("Target.getTargets",{},{timeoutMs:5000});
        if(task.confirmed)return true;
        if(!sameOwner()||!Array.isArray(result.targetInfos)||result.targetInfos.length>1000||
            result.targetInfos.some(info=>!object(info)||!TOKEN.test(info.targetId??""))||
            new Set(result.targetInfos.map(info=>info.targetId)).size!==result.targetInfos.length)return false;
        if(!result.targetInfos.some(info=>info.targetId===targetId))return task.confirm("target-absent");
      }catch{/* An unavailable inventory does not prove native closure. */}
      return false;
    };
    target.closeTask=task;
    task.off=entry.transport.onEvent(event=>{
      if(event.method==="Target.targetDestroyed"&&event.params.targetId===targetId&&(sameOwner()||target.nativeDestroyed))task.confirm("target-destroyed");
    });
    task.promise=Promise.resolve().then(async()=>{
      try {
        const result=await entry.transport.send("Target.closeTarget",{targetId},{timeoutMs:5000,
          onDispatched:()=>{if(!sameOwner())throw failure("chrome_engine_target_unowned","关闭请求的原生目标已变化");task.dispatched=true;},
          onLateResult:result=>{if(task.confirmed)return;if(result.success===true){task.accepted=true;task.observeAbsent().catch(()=>{});}else{task.rejected=true;releaseObserver();if(sameOwner()&&target.closeTask===task)target.closeTask=null;}},
          onLateError:()=>{if(task.confirmed)return;task.rejected=true;releaseObserver();if(sameOwner()&&target.closeTask===task)target.closeTask=null;}});
        if(task.confirmed)return true;
        if(result.success!==true){task.rejected=true;return false;}
        task.accepted=true;
        // Native macOS Tab closure completes asynchronously after acceptance.
        // Keep the one close request, then wait briefly for exact absence.
        const closeDeadline=Date.now()+1000;
        do {
          if(await task.observeAbsent())return true;
          if(!sameOwner()||entry.exited||entry.transport.snapshot().closed)break;
          await new Promise(resolve=>setTimeout(resolve,50));
        }while(Date.now()<closeDeadline);
        return task.confirmed;
      }catch(error) {
        if(task.confirmed)return true;
        if(!task.dispatched||error.method==="Target.closeTarget"&&Number.isInteger(error.protocolCode))task.rejected=true;
        return false;
      }finally {
        task.settled=true;
        if(task.rejected){releaseObserver();if(sameOwner()&&target.closeTask===task)target.closeTask=null;}
        // Dispatched/accepted but unconfirmed closes retain their exact owner
        // and one-flight task until destroy, same-target absence or engine exit.
      }
    });
    return task.promise;
  }
  function lateOwnedTarget(entry,result,leaseId,role) {
    if(!TOKEN.test(result?.targetId??""))return;
    recordTargetOwner(entry,{targetId:result.targetId,leaseId,role,ownedTarget:true});
    closePendingOwnedTarget(entry,result.targetId).catch(()=>{});
  }
  async function verifyNativeOwner(entry, signal) {
    const transport = entry.transport; let targetId, attached, verifier, verificationFailure;
    try {
      // The empty signed process can be hidden without a target. A real native
      // Tab avoids hidden-target inventory prerequisites and supplies TabHelpers.
      await hideOwnedEngine(entry,signal);assertMapping(entry);
      const created = await transport.send("Target.createTarget", { url: "about:blank", newWindow:true, windowState:"minimized", background: true, hidden: false }, { signal, timeoutMs: 10000,
        onLateResult:result=>lateOwnedTarget(entry,result,null,"profile-verifier") });
      targetId = created?.targetId;
      if (!TOKEN.test(targetId ?? "")) throw failure("chrome_engine_owner_unavailable", "Chrome 资料归属无法确认");
      verifier=recordTargetOwner(entry,{targetId,role:"profile-verifier",ownedTarget:true});
      attached = await transport.attachToTarget(targetId, { signal, timeoutMs: 10000 });
      const actualSession=transport.sessionInfo(attached?.sessionId);
      if(actualSession?.targetId!==targetId||actualSession.parentSessionId!==""||entry.targets.get(targetId)!==verifier)
        throw failure("chrome_engine_owner_unavailable","Chrome资料控制连接归属尚未确认");
      verifier.sessionId=actualSession.sessionId;verifier.pendingAttachment=true;
      const checkVerifier=()=>{
        assertMapping(entry);
        if(entry.targets.get(targetId)!==verifier||verifier.role!=="profile-verifier"||verifier.ownedTarget!==true||verifier.detached||
            verifier.sessionId!==attached.sessionId||transport.sessionInfo(attached.sessionId)?.targetId!==targetId)
          throw failure("chrome_engine_owner_unavailable","Chrome资料控制目标归属已变化");
      };
      checkVerifier();
      const nativeWindow=await transport.send("Browser.getWindowForTarget",{targetId},{signal,timeoutMs:5000});
      if(!Number.isInteger(nativeWindow?.windowId))throw failure("chrome_engine_native_tab_unavailable","Chrome资料控制页没有实际原生浏览器归属");
      checkVerifier();verifier.nativeBrowserMembershipObserved=true;verifier.nativeWindowId=nativeWindow.windowId;
      await hideOwnedEngine(entry,signal);checkVerifier();
      await transport.send("Page.enable", {}, { sessionId: attached.sessionId, signal, timeoutMs: 5000 });
      // Navigate through the dedicated control target only, never a user's tab.
      let loadedResolve, loadedReject, timer, versionNavigated = false;
      const loaded = new Promise((resolve, reject) => { loadedResolve = resolve; loadedReject = reject; });
      // Register before navigate: native documents may finish within its reply.
      const off = transport.onEvent(event => {
        if (event.method === "Page.frameNavigated" && !event.params.frame?.parentId && event.params.frame?.url === "chrome://version/") versionNavigated = true;
        if (event.method === "Page.loadEventFired" && versionNavigated) loadedResolve();
      }, { sessionId: attached.sessionId });
      const abort = () => loadedReject(failure("chrome_engine_canceled", "浏览器操作已取消", true));
      const offClose = transport.onClose(() => loadedReject(failure("chrome_engine_owner_unavailable", "Chrome 资料控制页连接已结束")));
      loaded.catch(() => {});
      try {
        timer = setTimeout(() => loadedReject(failure("chrome_engine_owner_unavailable", "Chrome 资料控制页等待超时")), 10000);
        signal?.addEventListener("abort", abort, { once: true }); if (signal?.aborted) abort();
        const navigation = await transport.send("Page.navigate", { url: "chrome://version/" }, { sessionId: attached.sessionId, signal, timeoutMs: 10000 });
        if (navigation.errorText) throw failure("chrome_engine_owner_unavailable", "Chrome 资料控制页无法打开");
        await loaded;
      } finally { clearTimeout(timer); off(); offClose(); signal?.removeEventListener("abort", abort); }
      const info = await transport.send("Target.getTargetInfo", { targetId }, { signal, timeoutMs: 5000 });
      checkVerifier();
      if (info?.targetInfo?.targetId!==targetId || info.targetInfo.url !== "chrome://version/" || info.targetInfo.type !== "page") throw failure("chrome_engine_owner_unavailable", "Chrome 资料控制页尚未就绪");
      const result = await transport.send("Runtime.evaluate", { expression: OWNER_SCRIPT, returnByValue: true, awaitPromise: true }, { sessionId: attached.sessionId, signal, timeoutMs: 10000 });
      const observedPath = result?.result?.value;
      if (result.exceptionDetails || !absolute(observedPath) || observedPath !== entry.profile.expectedProfilePath || !noLinks(observedPath) ||
          fs.realpathSync.native(observedPath) !== entry.profile.expectedProfilePath) throw failure("chrome_engine_owner_mismatch", "Chrome 当前资料与所选资料不一致");
      const stat = lstat(observedPath); if (!stat?.isDirectory() || stat.uid !== uid || stat.mode & 0o022) throw failure("chrome_engine_owner_mismatch", "Chrome 当前资料归属无效");
      const inspection = await inspectRoot(entry.profile, entry.chrome, entry.controller.signal);
      if (!inspection.verified || inspection.matches.length !== 1 || !sameProcess(entry.processIdentity, inspection.matches[0]))
        throw failure("chrome_engine_process_changed", "Chrome 资料进程归属已变化");
      const ownerContext=info.targetInfo.browserContextId??null;
      if(ownerContext!==null&&!TOKEN.test(ownerContext))throw failure("chrome_engine_owner_mismatch","Chrome资料上下文无效");
      checkVerifier();entry.ownerBrowserContext=ownerContext;verifier.pendingAttachment=false;
      // This is the actual Profile.GetPath control target created with the
      // persistent default context, not an assumed generic context ID.
      return digest("official-chrome\0" + observedPath);
    } catch(error) {verificationFailure=error;throw error;}
    finally {
      if(targetId) {
        let closed=false,cleanupFailure;
        try{closed=await closePendingOwnedTarget(entry,targetId);}catch(error){cleanupFailure=error;}
        if(closed!==true) {
          // Keep the original failure and its native method/protocol fields.
          // A successful verification cannot publish ready before native close.
          if(verificationFailure)verificationFailure.ownerVerifierCleanupPending=true;
          else throw cleanupFailure??failure("chrome_engine_owner_cleanup_pending","Chrome资料控制页关闭尚未确认",true);
        }
      }
    }
  }
  function entryState(entry) { return { backendKind: "official-chrome", profileId: entry.profile.logicalProfileId, physicalProfileId: entry.profile.physicalProfileId,
    engineGeneration: entry.generation, state: entry.state, ownedProcess: !!entry.processIdentity, nativeProfileOwnerObserved: !!entry.ownerKey,
    nativeProfileOwnerKey: entry.ownerKey, leases: entry.leases.size, targets: entry.targets.size, syncState: "unknown", presentationAttached: false,
    browserVersion: entry.version?.product ?? null, code: entry.failureCode ?? null }; }
  function closeNotice(entry, detail) {
    if(entry.exited)for(const target of [...entry.targets.values()]) {
      target.nativeDestroyed=true;target.closeTask?.confirm("process-exit");
    }
    if (entry.state === "closed") {
      if (entry.exited) {
        entry.leases.clear(); entry.targets.clear(); entry.pendingNativeRetains.clear();entry.nativePresentationHolds.clear();
        if(!entry.actualExitNoticeEmitted) {
          entry.actualExitNoticeEmitted=true;
          emit({type:"engine-closed",...entryState(entry),code:detail.code,connectionClosed:true,actualProcessExit:true});
        }
        if(engines.get(entry.profile.physicalProfileId)===entry)engines.delete(entry.profile.physicalProfileId);
        if(disposed&&engines.size===0)listeners.clear();
      }
      return;
    }
    entry.state = "closed"; entry.failureCode = detail.code;
    if (entry.idleTimer) clearTimeout(entry.idleTimer); entry.idleTimer = null;
    entry.controller.abort(); for (const lease of entry.leases.values()) lease.controller.abort();
    // A disconnected pipe/session does not prove a target was destroyed.
    // Keep its exact owned IDs until root close or actual process exit.
    if (entry.exited) { entry.leases.clear(); entry.targets.clear(); entry.pendingNativeRetains.clear();entry.nativePresentationHolds.clear(); }
    else for (const target of entry.targets.values()) target.detached = true;
    entry.offEvent?.();
    if(entry.exited)entry.actualExitNoticeEmitted=true;
    emit({ type: "engine-closed", ...entryState(entry), code: detail.code,connectionClosed:true,actualProcessExit:entry.exited===true });
    if (entry.exited && engines.get(entry.profile.physicalProfileId) === entry) engines.delete(entry.profile.physicalProfileId);
    if(disposed&&engines.size===0)listeners.clear();
  }
  async function startEngine(profile) {
    live(); const controller = new AbortController(), combined = combineSignals([lifetime.signal, controller.signal]);
    const entry = { profile, generation: ++generation, controller, state: "starting", leases: new Map(), targets: new Map(), ownerKey: null,
      chrome: null, processIdentity: null, child: null, transport: null, version: null, idleTimer: null, exited: false, failureCode: null,pendingNativeRetains:new Map(),nativePresentationHolds:new Map() };
    engines.set(profile.physicalProfileId, entry);
    try {
      entry.chrome = await officialChrome(); await profileHelper(); live();
      profileDirectories(profile, true); const before = await inspectRoot(profile, entry.chrome, combined.signal);
      if (!before.verified) throw failure("chrome_engine_running_unknown", "当前 Chrome 资料占用状态无法确认");
      if (before.running) throw failure("chrome_engine_existing_process", "这套 Chrome 资料已在运行，请先在对应 Chrome 中正常退出");
      if (lstat(path.join(profile.root, "SingletonLock"))) throw failure("chrome_engine_lock_present", "这套 Chrome 资料仍有运行锁，请确认其已正常退出");
      assertMapping(entry);
      if (chromeFiles(entry.chrome.bundle)?.key !== entry.chrome.key) throw failure("chrome_engine_identity_changed", "Google Chrome 正在更新，请稍后重试");
      if (combined.signal.aborted) throw failure("chrome_engine_canceled", "浏览器操作已取消");
      const args = ["--user-data-dir=" + profile.root, "--profile-directory=Default", "--remote-debugging-pipe", "--no-startup-window"];
      // Normal Chrome storage, Sync, password store and native authenticator
      // configuration remain intact. No external controller.open/focus call.
      const child = spawn(entry.chrome.executable, args, { detached: false, stdio: ["ignore", "ignore", "ignore", "pipe", "pipe"], env: environment, windowsHide: true });
      entry.child = child;
      child.once("exit", () => { entry.exited = true; closeNotice(entry, { code: "chrome_process_exited" }); if (engines.get(profile.physicalProfileId) === entry) engines.delete(profile.physicalProfileId); });
      child.on("error", () => { entry.failureCode = "chrome_engine_launch_failed"; });
      await waitSpawn(child, combined.signal);
      entry.transport = createPipeTransport({ readPipe: child.stdio[4], writePipe: child.stdio[3], child, limits: transportLimits });
      entry.transport.onClose(detail => closeNotice(entry, detail));
      entry.version = Object.freeze(await entry.transport.send("Browser.getVersion", {}, { signal: combined.signal, timeoutMs: 15000 }));
      if (typeof entry.version.product !== "string" || !/^Chrome\/\d+(?:\.\d+){1,4}$/.test(entry.version.product)) throw failure("chrome_engine_version_invalid", "Chrome 实际运行版本无法确认");
      await entry.transport.send("Target.setDiscoverTargets", { discover: true }, { signal: combined.signal, timeoutMs: 5000 });
      let inspection = await inspectRoot(profile, entry.chrome, combined.signal);
      for (let attempt = 0; attempt < 8 && (!inspection.verified || inspection.matches.length !== 1); attempt++) {
        await new Promise(resolve => setTimeout(resolve, 250)); inspection = await inspectRoot(profile, entry.chrome, combined.signal);
      }
      if (!inspection.verified || inspection.matches.length !== 1 || inspection.matches[0].pid !== child.pid)
        throw failure("chrome_engine_process_unowned", "专用连接未对应所选 Chrome 资料进程");
      entry.processIdentity = inspection.matches[0];
      entry.ownerKey = await verifyNativeOwner(entry, combined.signal);
      await hideOwnedEngine(entry,combined.signal);
      if (combined.signal.aborted) throw failure("chrome_engine_canceled", "浏览器操作已取消", true);
      entry.state = "ready";
      entry.offEvent = entry.transport.onEvent(event => {
        if (event.method === "Target.targetDestroyed") {
          const target = entry.targets.get(event.params.targetId);
          if (target) {
            target.nativeDestroyed=true;target.closeTask?.confirm("target-destroyed");
            const task=entry.pendingNativeRetains.get(target.targetId);
            if(task&&task.requestToken===target.requestToken)finishNativeRetain(entry,task);
            entry.targets.delete(target.targetId);entry.leases.get(target.leaseId)?.targetIds.delete(target.targetId);
          }
        }
        if (event.method === "Target.detachedFromTarget") {
          const target = [...entry.targets.values()].find(row => row.sessionId === event.params.sessionId);
          if (target) {
            target.detached=true;
            const task=entry.pendingNativeRetains.get(target.targetId);
            if(task&&task.requestToken===target.requestToken&&task.sessionId===event.params.sessionId) {
              finishNativeRetain(entry,task);forgetTargetOwner(entry,target.targetId);
            }
          }
        }
        if (event.method === "Target.attachedToTarget" && event.sessionId && [...entry.targets.values()].some(target => entry.transport.isDescendantOf(event.sessionId, target.sessionId))) {
          // Related frame/worker sessions inherit the same target owner.
          entry.transport.send("Target.setAutoAttach", { autoAttach: true, waitForDebuggerOnStart: false, flatten: true }, { sessionId: event.params.sessionId, timeoutMs: 5000 }).catch(() => {
            emit({ type: "target-capability-unavailable", ...entryState(entry), capability: "related-target-auto-attach" });
          });
        }
      });
      emit({ type: "engine-ready", ...entryState(entry) }); return entry;
    } catch (error) {
      entry.failureCode = typeof error?.code === "string" && error.code.startsWith("chrome_") ? error.code : "chrome_engine_start_failed";
      if (entry.transport) entry.transport.close(failure(entry.failureCode, "浏览器引擎未能建立"));
      else if (entry.child) { try { entry.child.stdio[3]?.destroy(); } catch {} try { entry.child.stdio[4]?.destroy(); } catch {} }
      entry.state = "closed"; emit({ type: "engine-unavailable", ...entryState(entry) });
      if (!entry.child || entry.exited) { if (engines.get(profile.physicalProfileId) === entry) engines.delete(profile.physicalProfileId); }
      throw typeof error?.code === "string" && error.code.startsWith("chrome_") ? error : failure("chrome_engine_start_failed", "浏览器引擎未能建立");
    } finally { combined.dispose(); }
  }
  function usable(entry, leaseId, accountLifecycle = false) {
    live(); if (disposing && !accountLifecycle) throw failure("chrome_engine_service_closed", "浏览器引擎服务正在关闭"); const lease = entry.leases.get(leaseId);
    if (entry.state !== "ready" || entry.transport.snapshot().closed || !lease || lease.controller.signal.aborted)
      throw failure("chrome_engine_lease_expired", "浏览器资料连接已失效");
    assertMapping(entry); return lease;
  }
  function targetFor(entry, leaseId, targetId, lifecycleTarget = null) {
    const target = entry.targets.get(targetId);
    const accountLifecycle = target === lifecycleTarget && target?.role === "account-control" &&
      target.ownedTarget === true && target.nativeBrowserMembershipObserved === true;
    const lease = usable(entry, leaseId, accountLifecycle);
    if (!target || target.leaseId !== leaseId || !lease.targetIds.has(targetId))
      throw failure("chrome_engine_target_unowned", "页面不属于当前浏览器资料连接");
    if (target.closeTask&&!target.closeTask.confirmed&&!accountLifecycle || target.pendingAttachment || target.detached || !target.sessionId || !entry.transport.sessionInfo(target.sessionId)) throw failure("chrome_target_detached", "浏览器页面连接已解除");
    return target;
  }
  function safeTarget(target, entry) { return Object.freeze({ backendKind: "official-chrome", profileId: entry.profile.logicalProfileId,
    physicalProfileId: entry.profile.physicalProfileId, nativeProfileOwnerKey: entry.ownerKey, engineGeneration: entry.generation,
    targetId: target.targetId, sessionId: target.sessionId, targetGeneration: target.generation, role: target.role,
    sessionAttached: !target.pendingAttachment && !target.detached && !!entry.transport.sessionInfo(target.sessionId),ownedTarget:target.ownedTarget!==false,
    nativeBrowserMembershipObserved:target.nativeBrowserMembershipObserved===true,diceIdentityVerified:target.diceIdentityVerified===true }); }
  function accountLifecycleTarget(entry, leaseId, input = {}) {
    const binding = Object.freeze({ targetId: input.targetId, targetGeneration: input.targetGeneration,
      engineGeneration: input.engineGeneration, nativeProfileOwnerKey: input.nativeProfileOwnerKey });
    const target = entry.targets.get(binding.targetId);
    if (!target || target.role !== "account-control" || target.ownedTarget !== true ||
        target.nativeBrowserMembershipObserved !== true || target.generation !== binding.targetGeneration ||
        entry.generation !== binding.engineGeneration || entry.ownerKey !== binding.nativeProfileOwnerKey)
      throw failure("chrome_engine_target_unowned", "账号关闭通道不属于当前资料目标");
    const checked = () => {
      if (entry.generation !== binding.engineGeneration || entry.ownerKey !== binding.nativeProfileOwnerKey ||
          target.generation !== binding.targetGeneration || targetFor(entry, leaseId, binding.targetId, target) !== target)
        throw failure("chrome_engine_target_unowned", "账号关闭通道的目标已变化");
      return target;
    };
    checked();
    return Object.freeze({
      targetInfo: () => safeTarget(checked(), entry),
      async readFrameTree(options = {}) {
        checked(); const lease = entry.leases.get(leaseId);
        const joined = combineSignals([lifetime.signal, entry.controller.signal, lease.controller.signal, options.signal]);
        try { const result = await entry.transport.send("Page.getFrameTree", {},
          { sessionId: target.sessionId, signal: joined.signal, timeoutMs: 5000 }); checked(); return result; }
        finally { joined.dispose(); }
      },
      presentNativeTarget: options => { checked(); return presentNativeTarget(entry, leaseId,
        { userAction: options?.userAction, signal: options?.signal, targetId: target.targetId, lifecycleTarget: target }); },
      presentOwnedProfileWindow: options => { checked(); return presentOwnedProfileWindow(entry, leaseId,
        { userAction: options?.userAction, signal: options?.signal, targetId: target.targetId, lifecycleTarget: target }); }
    });
  }
  function cdpRoot(entry,leaseId,targetId) {
    const target=targetFor(entry,leaseId,targetId);
    if(target.role!=="page"||target.ownedTarget!==true||target.nativeBrowserMembershipObserved!==true)
      throw failure("chrome_engine_iab_control_rejected","账号控制页不属于网页工具");
    return target;
  }
  function cdpBinding(entry,leaseId,targetId) {
    const root=cdpRoot(entry,leaseId,targetId);
    return Object.freeze({...safeTarget(root,entry),rootTargetId:root.targetId,rootSessionId:root.sessionId});
  }
  function relatedSession(entry,leaseId,targetId,selection={}) {
    const root=cdpRoot(entry,leaseId,targetId);
    if(!object(selection)||selection.sessionId!=null&&!TOKEN.test(selection.sessionId)||selection.targetId!=null&&!TOKEN.test(selection.targetId))
      throw failure("chrome_engine_target_unowned","网页工具的目标选择无效");
    const records=entry.transport.relatedSessions(root.sessionId);
    const matches=records.filter(row=>(selection.sessionId==null||row.sessionId===selection.sessionId)&&(selection.targetId==null||row.targetId===selection.targetId));
    const actual=selection.sessionId==null&&selection.targetId==null?records.find(row=>row.sessionId===root.sessionId):matches.length===1?matches[0]:null;
    if(!actual)throw failure("chrome_engine_target_unowned","原生目标与Session不能唯一对应当前网页");
    if(actual.sessionId!==root.sessionId&&!new Set(["iframe","worker","shared_worker","service_worker"]).has(actual.targetInfo?.type))
      throw failure("chrome_engine_iab_control_rejected","未确认的原生页面或账号目标不属于网页工具");
    return Object.freeze({...cdpBinding(entry,leaseId,targetId),targetId:actual.targetId,sessionId:actual.sessionId,owned:true});
  }
  function eventSource(entry,leaseId,targetId,event) {
    const root=cdpRoot(entry,leaseId,targetId),lineage=entry.transport.eventLineage(event);
    if(!lineage)return null;
    const source=lineage.source.length?lineage.source:lineage.affected.find(chain=>chain.some(row=>row.sessionId===root.sessionId))??[];
    if(!source.some(row=>row.sessionId===root.sessionId)||!source[0])return null;
    if(source[0].sessionId!==root.sessionId&&!new Set(["iframe","worker","shared_worker","service_worker"]).has(source[0].targetInfo?.type))return null;
    return Object.freeze({...cdpBinding(entry,leaseId,targetId),targetId:source[0].targetId,sessionId:source[0].sessionId,owned:true});
  }
  async function readRelatedSession(entry,leaseId,targetId,selection,options={}) {
    const actual=relatedSession(entry,leaseId,targetId,selection);
    const result=await targetCommand(entry,leaseId,targetId,"Target.getTargetInfo",{targetId:actual.targetId},{sessionId:actual.sessionId,signal:options.signal,timeoutMs:options.timeoutMs??5000});
    const after=relatedSession(entry,leaseId,targetId,{sessionId:actual.sessionId,targetId:actual.targetId});
    if(after.rootSessionId!==actual.rootSessionId||after.targetGeneration!==actual.targetGeneration||result.targetInfo?.targetId!==actual.targetId||typeof result.targetInfo.url!=="string")
      throw failure("chrome_engine_target_unowned","当前原生子网页归属已变化");
    if((result.targetInfo.browserContextId??null)!==entry.ownerBrowserContext||
        (actual.sessionId===actual.rootSessionId?result.targetInfo.type!=="page":!new Set(["iframe","worker","shared_worker","service_worker"]).has(result.targetInfo.type)))
      throw failure("chrome_engine_iab_control_rejected","实际原生目标的网页类型或资料上下文已变化");
    browserUrl(result.targetInfo.url);
    return Object.freeze({...after,committedUrl:result.targetInfo.url,targetInfo:Object.freeze({...result.targetInfo})});
  }
  function eventBelongsTo(entry,event,root,includeDescendants) {
    const lineage=entry.transport.eventLineage(event);
    if(!lineage)return false;
    const chains=[lineage.source,...lineage.affected];
    return chains.some(chain=>includeDescendants?chain.some(row=>row.sessionId===root.sessionId):chain[0]?.sessionId===root.sessionId);
  }
  async function targetCommand(entry, leaseId, targetId, method, params = {}, options = {}) {
    const target = targetFor(entry, leaseId, targetId), lease = entry.leases.get(leaseId), sessionId = options.sessionId ?? target.sessionId;
    if (!entry.transport.isDescendantOf(sessionId, target.sessionId)) throw failure("chrome_engine_target_unowned", "页面连接不属于当前标签");
    // The raw page CDP route must not create a visible tab, replace a profile,
    // activate Chrome, or close the browser behind the managed lease layer.
    if (typeof method !== "string" || method==="Page.bringToFront" || method.startsWith("Browser.") || method.startsWith("Target.") && !["Target.getTargetInfo", "Target.setAutoAttach"].includes(method))
      throw failure("chrome_engine_page_command_rejected", "浏览器环境操作必须通过其专用后端接口");
    if (method === "Target.getTargetInfo" && params.targetId && params.targetId !== targetId) {
      const matching = entry.transport.sessionInfo(sessionId);
      if (matching?.targetId !== params.targetId) throw failure("chrome_engine_target_unowned", "页面信息不属于当前标签连接");
    }
    if (method === "Page.navigate" && target.role === "page") browserUrl(params.url);
    const combined = combineSignals([lifetime.signal, entry.controller.signal, lease.controller.signal, options.signal]);
    try { return await entry.transport.send(method, params, { sessionId, timeoutMs: options.timeoutMs, signal: combined.signal,onDispatched:options.onDispatched,onLateResult:options.onLateResult,onLateError:options.onLateError }); }
    finally { combined.dispose(); }
  }
  function liveNativeWindowOwner(entry,target) {
    const lease=target.leaseId==null?null:entry.leases.get(target.leaseId);
    return entry.targets.get(target.targetId)===target&&target.ownedTarget===true&&target.nativeBrowserMembershipObserved===true&&
      !target.pendingAttachment&&!target.detached&&!target.closeTask&&target.sessionId&&entry.transport.sessionInfo(target.sessionId)?.targetId===target.targetId&&
      !!lease&&!lease.controller.signal.aborted;
  }
  async function exactNativeWindow(entry,target,signal) {
    assertMapping(entry);
    if(entry.targets.get(target.targetId)!==target||target.detached||target.pendingAttachment||!target.nativeBrowserMembershipObserved||
        entry.transport.sessionInfo(target.sessionId)?.targetId!==target.targetId)throw failure("chrome_engine_target_unowned","原生窗口目标归属已变化");
    const value=await entry.transport.send("Browser.getWindowForTarget",{targetId:target.targetId},{signal,timeoutMs:5000});
    if(entry.targets.get(target.targetId)!==target||target.detached||!Number.isInteger(value?.windowId)||
        target.nativeWindowId!==value.windowId||entry.transport.sessionInfo(target.sessionId)?.targetId!==target.targetId)
      throw failure("chrome_engine_native_window_changed","此账号目标的原生窗口归属已变化");
    return value;
  }
  async function setExactNativeWindowState(entry,target,state,signal) {
    if(!["minimized","normal"].includes(state))throw failure("chrome_engine_window_state_invalid","原生窗口状态无效");
    const before=await exactNativeWindow(entry,target,signal);
    if(state==="minimized"&&entry.nativePresentationHolds.size)throw failure("chrome_engine_native_confirmation_pending","请先完成当前Google或系统账号确认");
    if(before.bounds?.windowState!==state)await entry.transport.send("Browser.setWindowBounds",{windowId:before.windowId,bounds:{windowState:state}},{signal,timeoutMs:5000});
    const deadline=Date.now()+1000;
    for(let reads=0;reads<20;reads++) {
      const value=await exactNativeWindow(entry,target,signal);
      if(value.bounds?.windowState===state)return value;
      if(Date.now()>=deadline||signal?.aborted)break;
      await new Promise(resolve=>setTimeout(resolve,25));
    }
    throw failure("chrome_engine_window_state_pending","原生窗口状态尚未确认",true);
  }
  async function prepareNativeTabCreation(entry,signal) {
    if(entry.nativePresentationHolds.size)throw failure("chrome_engine_native_confirmation_pending","请先完成当前Google或系统账号确认");
    const targets=[...entry.targets.values()].filter(target=>liveNativeWindowOwner(entry,target)),windows=new Set();
    if(!targets.length)return {newWindow:true,params:{url:"about:blank",newWindow:true,windowState:"minimized",background:true,hidden:false}};
    for(const target of targets) {
      if(!liveNativeWindowOwner(entry,target))throw failure("chrome_engine_native_window_changed","打开网页前的原生窗口归属已变化");
      const window=await exactNativeWindow(entry,target,signal);
      if(!windows.has(window.windowId)){await setExactNativeWindowState(entry,target,"minimized",signal);windows.add(window.windowId);}
      if(entry.nativePresentationHolds.size)throw failure("chrome_engine_native_confirmation_pending","请先完成当前Google或系统账号确认");
    }
    return {newWindow:false,windowIds:windows,params:{url:"about:blank",newWindow:false,background:true,hidden:false}};
  }
  async function restoreAccountWindow(entry,leaseId,targetId,signal,lifecycleTarget=null) {
    const target=targetFor(entry,leaseId,targetId,lifecycleTarget);
    if(!["account-control","native-account-control"].includes(target.role)||!target.nativeBrowserMembershipObserved)
      throw failure("chrome_engine_iab_control_rejected","只有已拥有的账号目标可以恢复原生窗口");
    const ownerKey=entry.ownerKey,identity=entry.processIdentity;
    const inspection=await inspectRoot(entry.profile,entry.chrome,signal);
    if(!inspection.verified||inspection.matches.length!==1||!sameProcess(identity,inspection.matches[0]))throw failure("chrome_engine_process_changed","Chrome账号进程归属已变化");
    const info=await entry.transport.send("Target.getTargetInfo",{targetId},{signal,timeoutMs:5000});
    if(info.targetInfo?.targetId!==targetId||info.targetInfo.type!=="page"||(info.targetInfo.browserContextId??null)!==entry.ownerBrowserContext)
      throw failure("chrome_engine_target_unowned","账号目标的原生资料归属已变化");
    if(targetFor(entry,leaseId,targetId,lifecycleTarget)!==target||entry.ownerKey!==ownerKey)throw failure("chrome_engine_target_unowned","账号目标已变化");
    const window=await setExactNativeWindowState(entry,target,"normal",signal);
    if(targetFor(entry,leaseId,targetId,lifecycleTarget)!==target||entry.ownerKey!==ownerKey)throw failure("chrome_engine_target_unowned","账号窗口恢复的归属已变化");
    return {target,windowId:window.windowId,ownerKey,identity};
  }
  async function createPage(entry, leaseId, input = {}, role = "page") {
    if (!object(input)) throw failure("chrome_engine_target_invalid", "Chrome 页面参数无效");
    if(role==="account-control"&&own(input,"nativeBrowserTab")&&typeof input.nativeBrowserTab!=="boolean")throw failure("chrome_engine_control_purpose_invalid","账号控制页原生标签参数无效");
    const nativeBrowserTab=role==="page"||role==="account-control"&&input.nativeBrowserTab===true;
    const lease = usable(entry, leaseId), url = role === "account-control" ? CONTROL_URLS[input.purpose] : browserUrl(input.url ?? "about:blank");
    if (!url) throw failure("chrome_engine_control_purpose_invalid", "Chrome 资料控制页用途无效");
    const combined = combineSignals([lifetime.signal, entry.controller.signal, lease.controller.signal, input.signal]);
    let targetId,nativePreparation;
    try {
      if (entry.targets.size >= 100) throw failure("chrome_engine_target_limit", "这套浏览器资料的标签已达到容量");
      if(nativeBrowserTab) {
        if(entry.nativePresentationHolds.size)throw failure("chrome_engine_native_confirmation_pending","请先完成当前Google或系统账号确认");
        if(entry.nativeWindowPreparationPending)throw failure("chrome_engine_native_presentation_pending","Chrome窗口仍在整理，网页尚未打开");
        nativePreparation={leaseId};entry.nativeWindowPreparationPending=nativePreparation;
      }
      // Ordinary sites require an actual native Tab and TabHelpers. The
      // exactly owned Chrome application is hidden before native tab creation;
      // after creation it is hidden/read back again before any actual site URL.
      if(nativeBrowserTab)await hideOwnedEngine(entry,combined.signal);
      const nativePlan=nativeBrowserTab?await prepareNativeTabCreation(entry,combined.signal):null;
      const result = await entry.transport.send("Target.createTarget", nativeBrowserTab ?
        nativePlan.params : {url:"about:blank",background:true,hidden:true}, { signal: combined.signal, timeoutMs: 10000,
        onLateResult:result=>lateOwnedTarget(entry,result,leaseId,role) });
      targetId = result?.targetId; if (!TOKEN.test(targetId ?? "")) throw failure("chrome_engine_target_invalid", "Chrome 页面标识无效");
      const target=recordTargetOwner(entry,{targetId,leaseId,role,ownedTarget:true});
      const attached = await entry.transport.attachToTarget(targetId, { signal: combined.signal, timeoutMs: 10000 });
      usable(entry, leaseId);
      target.sessionId=attached.sessionId;target.pendingAttachment=true;
      if(nativeBrowserTab) {
        const nativeWindow=await entry.transport.send("Browser.getWindowForTarget",{targetId},{signal:combined.signal,timeoutMs:5000});
        if(!Number.isInteger(nativeWindow?.windowId))throw failure("chrome_engine_native_tab_unavailable","Chrome未建立实际原生标签页");
        if(nativePlan.windowIds&&!nativePlan.windowIds.has(nativeWindow.windowId))throw failure("chrome_engine_native_window_changed","新标签未进入已确认的原生窗口");
        target.nativeBrowserMembershipObserved=true;target.nativeWindowId=nativeWindow.windowId;
        await hideOwnedEngine(entry,combined.signal);
      }
      const checkAttachment=()=>{
        usable(entry,leaseId);
        if(entry.targets.get(targetId)!==target||target.sessionId!==attached.sessionId||target.detached||!entry.transport.sessionInfo(attached.sessionId))
          throw failure("chrome_engine_target_unowned","正在建立的原生网页连接已变化");
      };
      checkAttachment();await entry.transport.send("Page.enable",{},{sessionId:attached.sessionId,signal:combined.signal,timeoutMs:5000});
      checkAttachment();await entry.transport.send("Runtime.enable",{},{sessionId:attached.sessionId,signal:combined.signal,timeoutMs:5000});
      checkAttachment();await entry.transport.send("Target.setAutoAttach",{autoAttach:true,waitForDebuggerOnStart:false,flatten:true},{sessionId:attached.sessionId,signal:combined.signal,timeoutMs:5000});
      checkAttachment();const metadata=await entry.transport.send("Target.getTargetInfo",{targetId},{signal:combined.signal,timeoutMs:5000});
      if(metadata.targetInfo?.targetId!==targetId||metadata.targetInfo.type!=="page"||(metadata.targetInfo.browserContextId??null)!==entry.ownerBrowserContext)
        throw failure("chrome_engine_target_unowned","原生网页资料归属尚未确认");
      checkAttachment();target.pendingAttachment=false;
      if (url !== "about:blank") {
        const navigation = await targetCommand(entry, leaseId, targetId, "Page.navigate", { url }, { signal: combined.signal, timeoutMs: 15000 });
        if (navigation.errorText) throw failure("chrome_engine_navigation_failed", "Chrome 页面未能打开", true);
      }
      return safeTarget(target, entry);
    } catch (error) {
      if(targetId)try {await closePendingOwnedTarget(entry,targetId);}catch {/* Retain exact target and lease cleanup ownership until native exit. */}
      throw error;
    } finally {
      if(nativePreparation&&entry.nativeWindowPreparationPending===nativePreparation)entry.nativeWindowPreparationPending=null;
      combined.dispose();
    }
  }
  async function closePage(entry, leaseId, targetId) {
    const lease = entry.leases.get(leaseId), target = entry.targets.get(targetId);
    if (!target || target.leaseId !== leaseId || !lease?.targetIds.has(targetId)) return { closed: true, alreadyClosed: true };
    if (entry.transport.snapshot().closed) {
      if (entry.exited) { entry.targets.delete(targetId); lease.targetIds.delete(targetId); return { closed: true, processExited: true }; }
      throw failure("chrome_engine_cleanup_unavailable", "浏览器连接已结束，页面关闭尚未确认");
    }
    if(target.ownedTarget===false) {
      if(!target.sessionId)throw failure("chrome_engine_native_target_cleanup_pending","账号连接仍等待原生回复");
      const requestToken=target.requestToken,sessionId=target.sessionId;
      await entry.transport.detachSession(sessionId,{timeoutMs:5000,onDetached:()=>{
        const task=entry.pendingNativeRetains.get(targetId),current=entry.targets.get(targetId);
        if(current===target&&current.requestToken===requestToken&&current.sessionId===sessionId) {
          forgetTargetOwner(entry,targetId);if(task?.requestToken===requestToken&&task.sessionId===sessionId)finishNativeRetain(entry,task);
        }
      }});
      if(entry.targets.get(targetId)===target)forgetTargetOwner(entry,targetId);
      const task=entry.pendingNativeRetains.get(targetId);if(task?.requestToken===requestToken&&task.sessionId===sessionId)finishNativeRetain(entry,task);
      return {closed:true,detached:true,nativeTabPreserved:true};
    }
    const closed=await closePendingOwnedTarget(entry,targetId);
    if(!closed)throw failure("chrome_engine_target_close_pending","Chrome标签页关闭尚未确认",true);
    return {closed:true,nativeClosed:true,closureObserved:true};
  }
  async function nativeSigninCandidates(entry,leaseId,{signal}={}) {
    usable(entry,leaseId);const joined=combineSignals([lifetime.signal,entry.controller.signal,signal]);
    try {
      const value=await entry.transport.send("Target.getTargets",{},{signal:joined.signal,timeoutMs:5000});
      if(!Array.isArray(value.targetInfos)||value.targetInfos.length>1000 ||
          value.targetInfos.some(info => !object(info) || !TOKEN.test(info.targetId ?? "")) ||
          new Set(value.targetInfos.map(info => info.targetId)).size !== value.targetInfos.length)
        throw failure("chrome_engine_native_targets_invalid","Chrome账号目标无法确认");
      return value.targetInfos.filter(info=>info.type==="page"&&(info.browserContextId??null)===entry.ownerBrowserContext&&TOKEN.test(info.targetId??"")&&signinURL(info.url)&&
        !(entry.targets.get(info.targetId)?.ownedTarget===true&&entry.targets.get(info.targetId)?.role==="page")).map(info=>({targetId:info.targetId,googleSigninCandidate:true,diceIdentityVerified:false}));
    }finally {joined.dispose();}
  }
  function finishNativeRetain(entry,task) {
    task.terminal=true;
    if(entry.pendingNativeRetains.get(task.targetId)===task)entry.pendingNativeRetains.delete(task.targetId);
  }
  function matchingRetain(entry,task,sessionId=null) {
    if(entry.pendingNativeRetains.get(task.targetId)!==task)return null;
    const target=entry.targets.get(task.targetId);
    if(!target||target.requestToken!==task.requestToken||target.leaseId!==task.leaseId||target.ownedTarget!==false||
        sessionId!=null&&(target.sessionId!==sessionId||task.sessionId!==sessionId))return null;
    return target;
  }
  async function retainNativeTarget(entry,leaseId,input={}) {
    usable(entry,leaseId);
    if(!object(input)||!TOKEN.test(input.targetId??""))throw failure("chrome_engine_native_target_invalid","Chrome账号目标无效");
    const targetId=input.targetId,pending=entry.pendingNativeRetains.get(targetId);
    if(pending) {
      if(pending.leaseId!==leaseId)throw failure("chrome_engine_native_target_in_use","Chrome账号目标正在另一连接移交");
      if(pending.settled)throw failure("chrome_engine_native_target_cleanup_pending","前一账号连接仍等待原生终态");
      return pending.promise;
    }
    const existing=entry.targets.get(targetId);
    if(existing) {
      if(existing.leaseId!==leaseId||existing.ownedTarget!==false)throw failure("chrome_engine_native_target_in_use","Chrome账号目标已由另一连接拥有");
      if(existing.pendingAttachment||existing.detached||!existing.nativeBrowserMembershipObserved)throw failure("chrome_engine_native_target_cleanup_pending","Chrome账号目标仍在连接或解除");
      return safeTarget(targetFor(entry,leaseId,targetId),entry);
    }
    const task={targetId,leaseId,requestToken:randomUUID(),stage:"pre-attach",sessionId:null,terminal:false,settled:false,promise:null};
    entry.pendingNativeRetains.set(targetId,task);
    task.promise=Promise.resolve().then(()=>retainNativeTargetOnce(entry,task,input)).finally(()=>{
      task.settled=true;if(task.terminal&&entry.pendingNativeRetains.get(targetId)===task)entry.pendingNativeRetains.delete(targetId);
    });
    return task.promise;
  }
  async function retainNativeTargetOnce(entry,task,{purpose="sign-in",signal}={}) {
    const {targetId,leaseId,requestToken}=task;let lease,joined,attached;
    const released=attachment=>{
      if(attachment.requestToken!==requestToken||attachment.targetId!==targetId||!matchingRetain(entry,task,attachment.sessionId))return;
      forgetTargetOwner(entry,targetId);finishNativeRetain(entry,task);
    };
    try {
      lease=usable(entry,leaseId);
      if(purpose!=="sign-in")throw failure("chrome_engine_native_target_invalid","Chrome账号目标用途无效");
      joined=combineSignals([lifetime.signal,entry.controller.signal,lease.controller.signal,signal]);
      const inspection=await inspectRoot(entry.profile,entry.chrome,joined.signal);
      if(!inspection.verified||inspection.matches.length!==1||!sameProcess(entry.processIdentity,inspection.matches[0]))throw failure("chrome_engine_process_changed","Chrome账号进程归属已变化");
      const value=await entry.transport.send("Target.getTargetInfo",{targetId},{signal:joined.signal,timeoutMs:5000}),info=value.targetInfo;
      if(info?.targetId!==targetId||info.type!=="page"||(info.browserContextId??null)!==entry.ownerBrowserContext||!signinURL(info.url))throw failure("chrome_engine_native_target_invalid","此页面不是当前资料的账号目标");
      const window=await entry.transport.send("Browser.getWindowForTarget",{targetId},{signal:joined.signal,timeoutMs:5000});
      if(!Number.isInteger(window?.windowId))throw failure("chrome_engine_native_tab_unavailable","账号目标没有原生浏览器归属");
      if(entry.pendingNativeRetains.get(targetId)!==task)throw failure("chrome_engine_native_target_changed","账号连接事务已变化");
      attached=await entry.transport.attachToTarget(targetId,{signal:joined.signal,timeoutMs:5000,requestToken,
        onAttachmentDispatched:context=>{
          if(context.requestToken!==requestToken||entry.pendingNativeRetains.get(targetId)!==task)throw failure("chrome_engine_native_target_changed","账号连接事务已变化");
          task.stage="attach-sent";
          recordTargetOwner(entry,{targetId,leaseId,role:"native-account-control",ownedTarget:false,requestToken}).pendingAttachment=true;
        },
        onLateAttachment:attachment=>{
          if(attachment.requestToken!==requestToken||attachment.targetId!==targetId||!matchingRetain(entry,task)||task.sessionId&&task.sessionId!==attachment.sessionId)return;
          task.sessionId=attachment.sessionId;task.stage="late-cleanup";
          recordTargetOwner(entry,{targetId,leaseId,role:"native-account-control",ownedTarget:false,requestToken,sessionId:attachment.sessionId}).pendingAttachment=true;
        },onLateAttachmentReleased:released,
        onLateAttachmentFailed:context=>{
          if(context.requestToken!==requestToken||task.sessionId!==null||!matchingRetain(entry,task))return;
          forgetTargetOwner(entry,targetId);finishNativeRetain(entry,task);
        }});
      if(attached.requestToken!==requestToken||attached.targetId!==targetId||!TOKEN.test(attached.sessionId??"")||!matchingRetain(entry,task))throw failure("chrome_engine_native_target_changed","账号连接回复归属已变化");
      task.sessionId=attached.sessionId;task.stage="enabling";
      const target=recordTargetOwner(entry,{targetId,leaseId,role:"native-account-control",ownedTarget:false,requestToken,sessionId:attached.sessionId});
      target.pendingAttachment=true;
      const check=()=>{
        usable(entry,leaseId);
        if(!matchingRetain(entry,task,attached.sessionId)||target.detached||!entry.transport.sessionInfo(attached.sessionId))throw failure("chrome_engine_native_target_changed","账号连接已变化");
      };
      check();await entry.transport.send("Page.enable",{},{sessionId:attached.sessionId,signal:joined.signal,timeoutMs:5000});
      check();await entry.transport.send("Runtime.enable",{},{sessionId:attached.sessionId,signal:joined.signal,timeoutMs:5000});
      check();const after=await entry.transport.send("Target.getTargetInfo",{targetId},{signal:joined.signal,timeoutMs:5000});
      if(after.targetInfo?.targetId!==targetId||after.targetInfo.type!=="page"||(after.targetInfo.browserContextId??null)!==entry.ownerBrowserContext||!signinURL(after.targetInfo.url))throw failure("chrome_engine_native_target_changed","账号页面归属已变化");
      check();target.nativeBrowserMembershipObserved=true;target.nativeWindowId=window.windowId;target.diceIdentityVerified=false;
      target.pendingAttachment=false;task.stage="ready";finishNativeRetain(entry,task);
      return safeTarget(target,entry);
    }catch(error) {
      if(attached&&matchingRetain(entry,task,attached.sessionId)) {
        task.stage="cleanup";const target=matchingRetain(entry,task,attached.sessionId);target.pendingAttachment=true;
        try {
          const result=await entry.transport.detachSession(attached.sessionId,{timeoutMs:5000,
            onDetached:notice=>released({...notice,requestToken})});
          if(result.detached===true)released({...attached,requestToken});
        }catch{/* Retain exact token, Session and flight until native detach/exit. */}
      } else if(task.stage==="pre-attach" || task.sessionId===null&&error.method==="Target.attachToTarget"&&Number.isInteger(error.protocolCode)) {
        const target=matchingRetain(entry,task);if(target)forgetTargetOwner(entry,targetId);finishNativeRetain(entry,task);
      }
      throw error;
    }finally {joined?.dispose();}
  }
  async function createNativeConfirmationWatch(entry, leaseId, input = {}) {
    const lease = usable(entry, leaseId);
    if (input.userAction !== true || lease.releasing || !TOKEN.test(input.targetId ?? ""))
      throw failure("chrome_engine_user_action_required", "请通过当前Google账号页发起确认");
    const target = targetFor(entry, leaseId, input.targetId);
    if (!["account-control", "native-account-control"].includes(target.role) || target.nativeBrowserMembershipObserved !== true)
      throw failure("chrome_engine_iab_control_rejected", "原生确认观察只属于已拥有的账号目标");
    const binding = Object.freeze({ profileId: entry.profile.logicalProfileId, engineGeneration: entry.generation, nativeProfileOwnerKey: entry.ownerKey });
    const identity = Object.freeze({ ...entry.processIdentity });
    const helper = await profileHelper();
    if (!helper.confirmationStateSupported) throw failure("chrome_engine_helper_missing", "原生确认观察组件尚未安装");
    const joined = combineSignals([lifetime.signal, entry.controller.signal, lease.controller.signal, input.signal]);
    const token = randomUUID(), record = { token, leaseId, watcher: null, promise: null, joined, closing: null, stopObserved: false, cleanup: null };
    entry.nativeConfirmationWatches ??= new Map();
    if ([...entry.nativeConfirmationWatches.values()].some(value => value.leaseId === leaseId)) { joined.dispose(); throw failure("chrome_engine_native_presentation_pending", "此账号已有原生确认观察"); }
    entry.nativeConfirmationWatches.set(token, record);
    const assertOwner = async () => {
      usable(entry, leaseId); assertMapping(entry);
      if (entry.generation !== binding.engineGeneration || entry.ownerKey !== binding.nativeProfileOwnerKey || !sameProcess(entry.processIdentity, identity))
        throw failure("chrome_engine_process_changed", "原生确认观察所属资料已变化");
      const actual = await inspectRoot(entry.profile, entry.chrome, joined.signal);
      if (!actual.verified || actual.matches.length !== 1 || !sameProcess(actual.matches[0], identity))
        throw failure("chrome_engine_process_changed", "原生确认进程身份未确认");
      usable(entry, leaseId); assertMapping(entry);
    };
    record.promise = (async () => {
      try {
        await assertOwner();
        const watcher = await createChromeNativeConfirmationWatcher({ helper: helper.binary, helperSha256: helper.binarySha256,
          profileRoot: entry.profile.root, chromeExecutable: entry.chrome.executable, identity, binding,
          assertOwner, signal: joined.signal, onState: value => { if (entry.nativeConfirmationWatches.get(token) === record) {
            const result = input.onState?.(value); if (result?.catch) result.catch(() => {});
          } } });
        record.watcher = watcher;
        if (entry.nativeConfirmationWatches.get(token) !== record || lease.releasing || lease.released) {
          const stopped = await watcher.close(); record.stopObserved = stopped.exited === true;
          if (!record.stopObserved) record.cleanup = () => watcher.close();
          throw failure("chrome_engine_lease_expired", "账号观察连接已解除");
        }
        const close = () => {
          if (record.closing) return record.closing;
          record.closing = watcher.close().then(result => {
            record.stopObserved = result.exited === true;
            if (record.stopObserved && entry.nativeConfirmationWatches.get(token) === record) { entry.nativeConfirmationWatches.delete(token); joined.dispose(); }
            if (!record.stopObserved) record.closing = null;
            return result;
          }); return record.closing;
        };
        return Object.freeze({ ...watcher, ...binding, token, targetId: target.targetId, targetGeneration: target.targetGeneration,
          close, source: "official-chrome-runtime", ownsChromeProcess: false, globalCompletionVerified: false });
      } catch (error) {
        if (typeof error.observerCleanup === "function") record.cleanup = error.observerCleanup;
        if (!record.cleanup && (!record.watcher || record.stopObserved)) { if (entry.nativeConfirmationWatches.get(token) === record) entry.nativeConfirmationWatches.delete(token); joined.dispose(); }
        throw error;
      }
    })();
    return record.promise;
  }
  async function createAccountTargetWatch(entry, leaseId, input = {}) {
    const lease = usable(entry, leaseId), target = targetFor(entry, leaseId, input.targetId);
    if (input.userAction !== true || !TOKEN.test(input.actionId ?? "") || target.role !== "account-control" ||
        target.ownedTarget !== true || target.nativeBrowserMembershipObserved !== true || lease.releasing)
      throw failure("chrome_engine_target_unowned", "账号页面观察不属于当前操作");
    const binding = Object.freeze({ profileId: entry.profile.logicalProfileId, engineGeneration: entry.generation, nativeProfileOwnerKey: entry.ownerKey });
    const identity = Object.freeze({ ...entry.processIdentity }), token = randomUUID();
    const joined = combineSignals([lifetime.signal, entry.controller.signal, lease.controller.signal, input.signal]);
    const assertOwner = async () => {
      usable(entry, leaseId, true); assertMapping(entry);
      if (joined.signal.aborted || entry.generation !== binding.engineGeneration || entry.ownerKey !== binding.nativeProfileOwnerKey ||
          !sameProcess(entry.processIdentity, identity)) throw failure("chrome_engine_process_changed", "账号页面观察的进程已变化");
      const inspected = await inspectRoot(entry.profile, entry.chrome, joined.signal);
      if (!inspected.verified || inspected.matches.length !== 1 || !sameProcess(inspected.matches[0], identity))
        throw failure("chrome_engine_process_changed", "账号页面观察的进程尚未确认");
    };
    entry.accountTargetWatches ??= new Map();
    const record = { leaseId, token, watcher: null, joined };
    entry.accountTargetWatches.set(token, record);
    try {
      const watcher = await createAccountTargetLifecycleWatcher({ binding, targetId: target.targetId, targetGeneration: target.generation,
        actionId: input.actionId, browserContextId: entry.ownerBrowserContext, assertOwner,
        readTargets: async () => (await entry.transport.send("Target.getTargets", {}, { signal: joined.signal, timeoutMs: 5000 })).targetInfos,
        subscribe: callback => entry.transport.onEvent(callback), onClose: callback => entry.transport.onClose(callback),
        isOwnedOrdinary: id => { const row = entry.targets.get(id); return row?.ownedTarget === true && row.role === "page"; },
        onChange: value => { const result = input.onChange?.(value); result?.catch?.(() => {}); } });
      record.watcher = watcher;
      const close = () => { watcher.close(); if (entry.accountTargetWatches.get(token) === record) entry.accountTargetWatches.delete(token); joined.dispose(); return { closed: true }; };
      if (lease.releasing || lease.released || joined.signal.aborted) { close(); throw failure("chrome_engine_lease_expired", "账号观察连接已解除"); }
      return Object.freeze({ ...watcher, close });
    } catch (error) { record.watcher?.close(); entry.accountTargetWatches.delete(token); joined.dispose(); throw error; }
  }
  async function closeNativeConfirmationWatches(entry, leaseId) {
    const owned = [...entry.nativeConfirmationWatches?.values() ?? []].filter(value => value.leaseId === leaseId);
    for (const record of owned) {
      try { const watcher = await record.promise; const result = await watcher.close(); if (result.exited !== true) return false; }
      catch {
        if (record.cleanup) {
          const stopped = await record.cleanup();
          if (stopped.exited !== true) return false;
          record.stopObserved = true;
          if (entry.nativeConfirmationWatches.get(record.token) === record) { entry.nativeConfirmationWatches.delete(record.token); record.joined.dispose(); }
        } else if (entry.nativeConfirmationWatches?.has(record.token)) return false;
      }
    }
    return true;
  }
  async function releaseOwnedLease(entry, leaseId, state) {
    if (state.released) return { released: true };
    if (state.releasePromise) return state.releasePromise;
    state.releasePromise = (async () => {
      state.releasing = true;
      // Sync is the newer control. Keep its original People reader and event
      // subscription when native close is pending, including application quit.
      for (const targetId of [...state.targetIds].reverse()) {
        try { await closePage(entry, leaseId, targetId); }
        catch { return { released: false, code: "chrome_engine_target_close_pending", pendingTargets: state.targetIds.size }; }
      }
      if (state.targetIds.size) return { released: false, code: "chrome_engine_target_close_pending", pendingTargets: state.targetIds.size };
      if (!await closeNativeConfirmationWatches(entry, leaseId))
        return { released: false, code: "chrome_engine_native_observer_stop_pending", pendingTargets: state.targetIds.size };
      for (const [token, held] of entry.accountTargetWatches ?? []) if (held.leaseId === leaseId) {
        held.watcher?.close(); held.joined.dispose(); entry.accountTargetWatches.delete(token);
      }
      state.released = true; state.controller.abort();
      for (const off of state.subscriptions) off(); state.subscriptions.clear();
      for (const [token, held] of entry.nativePresentationHolds) if (held.leaseId === leaseId) entry.nativePresentationHolds.delete(token);
      entry.leases.delete(leaseId); scheduleIdle(entry); return { released: true };
    })();
    try { const result = await state.releasePromise; if (!result.released) state.releasePromise = null; return result; }
    catch (error) { state.releasePromise = null; throw error; }
  }
  function holdNativePresentation(entry,leaseId,{userAction}={}) {
    const lease=usable(entry,leaseId);
    if(userAction!==true)throw failure("chrome_engine_user_action_required","请通过Google账号入口发起确认");
    if(![...lease.targetIds].some(id=>{
      const target=entry.targets.get(id);return target?.leaseId===leaseId&&["account-control","native-account-control"].includes(target.role)&&!target.pendingAttachment&&!target.detached;
    }))throw failure("chrome_engine_iab_control_rejected","普通网页连接不能保留原生账号窗口");
    if(entry.nativeHidePending||entry.nativeWindowPreparationPending)throw failure("chrome_engine_native_presentation_pending","Chrome窗口仍在整理，账号操作尚未发起");
    const token=randomUUID(),held={leaseId,token};entry.nativePresentationHolds.set(token,held);
    return Object.freeze({held:true,profileId:entry.profile.logicalProfileId,engineGeneration:entry.generation,nativeProfileOwnerKey:entry.ownerKey,
      release:async()=>{if(entry.nativePresentationHolds.get(token)===held)entry.nativePresentationHolds.delete(token);return {released:true};}});
  }
  async function presentOwnedProfileWindow(entry,leaseId,{targetId,userAction,signal,lifecycleTarget=null}={}) {
    const lease=usable(entry,leaseId,lifecycleTarget!==null);
    if(userAction!==true)throw failure("chrome_engine_user_action_required","请通过Google账号入口打开原生窗口");
    if(![...lease.targetIds].some(id=>{
      const target=entry.targets.get(id);return target?.leaseId===leaseId&&["account-control","native-account-control"].includes(target.role)&&!target.pendingAttachment&&!target.detached;
    }))throw failure("chrome_engine_iab_control_rejected","普通网页连接不能打开Chrome账号窗口");
    const ownerKey=entry.ownerKey,identity=entry.processIdentity;
    assertMapping(entry);
    const before=await inspectRoot(entry.profile,entry.chrome,signal);
    if(!before.verified||before.matches.length!==1||!sameProcess(identity,before.matches[0]))throw failure("chrome_engine_process_changed","Chrome账号进程归属已变化");
    if(!TOKEN.test(targetId??""))throw failure("chrome_engine_native_target_invalid","请指定当前已拥有的账号目标");
    const restored=await restoreAccountWindow(entry,leaseId,targetId,signal,lifecycleTarget);
    await entry.transport.send("Target.activateTarget",{targetId},{signal,timeoutMs:5000});
    if(targetFor(entry,leaseId,targetId,lifecycleTarget)!==restored.target)throw failure("chrome_engine_target_unowned","账号显示目标已变化");
    const helper=await profileHelper(),expected=[identity.pid,identity.startedAtSeconds,identity.startedAtMicroseconds].join(":");
    const result=JSON.parse(await command(helper.binary,["present-window",entry.profile.root,entry.chrome.executable,expected],{signal,timeout:10000,maximum:16384}));
    if(result?.ok!==true||result.verificationComplete!==true||result.presentationObserved!==true||result.windowPresented!==true||result.hidden!==false||!(result.onScreenWindows>0)||result.focused!==true||result.matches?.length!==1||!sameProcess(identity,result.matches[0]))
      throw failure("chrome_engine_presentation_unavailable","原生账号窗口尚未确认显示");
    usable(entry,leaseId,lifecycleTarget!==null);assertMapping(entry);
    const after=await inspectRoot(entry.profile,entry.chrome,signal);
    if(entry.ownerKey!==ownerKey||!after.verified||after.matches.length!==1||!sameProcess(identity,after.matches[0]))throw failure("chrome_engine_process_changed","Chrome账号窗口归属已变化");
    const finalWindow=await exactNativeWindow(entry,restored.target,signal);
    if(targetFor(entry,leaseId,targetId,lifecycleTarget)!==restored.target||entry.ownerKey!==ownerKey||!sameProcess(entry.processIdentity,identity)||finalWindow.windowId!==restored.windowId||finalWindow.bounds?.windowState!=="normal")
      throw failure("chrome_engine_native_window_changed","账号显示目标或窗口归属已变化");
    entry.presentation={hidden:false,windowPresented:true,focused:true,verifiedAt:Date.now()};
    return {windowPresented:true,presentationVerified:true,profileId:entry.profile.logicalProfileId,engineGeneration:entry.generation,nativeProfileOwnerKey:ownerKey};
  }
  async function presentNativeTarget(entry,leaseId,{targetId,userAction,signal,lifecycleTarget=null}={}) {
    if(userAction!==true)throw failure("chrome_engine_user_action_required","请通过Google登录入口打开账号确认");
    const target=targetFor(entry,leaseId,targetId,lifecycleTarget);
    if(!["account-control","native-account-control"].includes(target.role))throw failure("chrome_engine_iab_control_rejected","普通网页连接不能打开Chrome账号窗口");
    if(!target.nativeBrowserMembershipObserved)throw failure("chrome_engine_native_tab_unavailable","账号目标原生归属尚未确认");
    const inspection=await inspectRoot(entry.profile,entry.chrome,signal);
    if(!inspection.verified||inspection.matches.length!==1||!sameProcess(entry.processIdentity,inspection.matches[0]))throw failure("chrome_engine_process_changed","Chrome账号进程归属已变化");
    const restored=await restoreAccountWindow(entry,leaseId,targetId,signal,lifecycleTarget);
    await entry.transport.send("Target.activateTarget",{targetId},{signal,timeoutMs:5000});
    if(targetFor(entry,leaseId,targetId,lifecycleTarget)!==restored.target)throw failure("chrome_engine_target_unowned","账号显示目标已变化");
    const helper=await profileHelper();const value=JSON.parse(await command(helper.binary,["focus",entry.profile.root,entry.chrome.executable],{signal,timeout:5000,maximum:16384}));
    if(value.verificationComplete!==true||value.matches?.length!==1||!sameProcess(entry.processIdentity,value.matches[0]))throw failure("chrome_engine_process_changed","Chrome账号窗口归属已变化");
    const finalWindow=await exactNativeWindow(entry,restored.target,signal);
    if(targetFor(entry,leaseId,targetId,lifecycleTarget)!==restored.target||entry.ownerKey!==restored.ownerKey||!sameProcess(entry.processIdentity,restored.identity)||finalWindow.windowId!==restored.windowId||finalWindow.bounds?.windowState!=="normal")
      throw failure("chrome_engine_native_window_changed","账号显示目标或窗口归属已变化");
    entry.presentation={hidden:false,activationRequested:value.activationRequested===true,focused:value.focused===true,verifiedAt:Date.now()};
    return {nativeWindowRequested:true,activationRequested:value.activationRequested===true,focused:value.focused===true,diceIdentityVerified:target.diceIdentityVerified===true};
  }
  function waitForExit(entry, timeoutMs = 5000) {
    if (entry.exited) return Promise.resolve(true);
    if (!entry.child) return Promise.resolve(false);
    return new Promise(resolve => {
      let timer, finished = false;
      const finish = value => { if (finished) return; finished = true; clearTimeout(timer); entry.child.removeListener("exit", onExit); resolve(value); };
      const onExit = () => finish(true);
      entry.child.once("exit", onExit); timer = setTimeout(() => finish(entry.exited), timeoutMs);
      if (entry.exited) finish(true);
    });
  }
  async function stopEngine(entry) {
    if (entry.stopping) return entry.stopping;
    entry.stopping = (async () => {
      if (entry.leases.size) throw failure("chrome_engine_in_use", "这套浏览器资料仍被标签使用");
      if (entry.idleTimer) clearTimeout(entry.idleTimer); entry.idleTimer = null;
      if (entry.exited) return { closed: true, processExited: true };
      if (!entry.transport || entry.transport.snapshot().closed || !entry.processIdentity)
        return { closed: false, processExited: false, code: "chrome_engine_shutdown_unverified" };
      // Block a new lease while the asynchronous process inspection runs.
      entry.state = "closing";
      const inspection = await inspectRoot(entry.profile, entry.chrome);
      if (!inspection.verified || inspection.matches.length !== 1 || !sameProcess(entry.processIdentity, inspection.matches[0])) {
        if (entry.state === "closing" && !entry.transport.snapshot().closed) entry.state = "ready";
        return { closed: false, processExited: entry.exited, code: "chrome_engine_shutdown_unverified" };
      }
      // Only the private connection to the exactly owned Chrome process closes.
      // No broad PID kill, default Chrome shutdown, or profile deletion.
      try { await entry.transport.send("Browser.close", {}, { timeoutMs: 5000 }); }
      catch (error) { if (!entry.transport.snapshot().closed) { entry.state = "ready"; throw error; } }
      const exited = await waitForExit(entry);
      return { closed: exited, processExited: exited, closeRequested: true, ...(exited ? {} : { code: "chrome_engine_exit_pending" }) };
    })().catch(error => { if (entry.state === "closing" && !entry.transport?.snapshot().closed) entry.state = "ready"; throw error; })
      .finally(() => { entry.stopping = null; }); return entry.stopping;
  }
  function scheduleIdle(entry) {
    if (entry.leases.size || entry.state !== "ready" || entry.idleTimer) return;
    entry.idleTimer = setTimeout(() => { entry.idleTimer = null; if (!entry.leases.size) stopEngine(entry).then(result => {
      if (!result.closeRequested && !result.closed) emit({ type: "engine-shutdown-unavailable", ...entryState(entry), code: result.code });
    }).catch(() => emit({ type: "engine-shutdown-unavailable", ...entryState(entry), code: "chrome_engine_shutdown_unverified" })); }, idleTimeoutMs);
    entry.idleTimer.unref?.();
  }
  async function ensureCapacity() {
    // Switching profiles can retire an unused engine without deleting data or
    // making the user wait for its normal idle timer. Active tabs keep leases.
    for (let attempts = 0; engines.size >= maxActiveProfiles && attempts < maxActiveProfiles; attempts++) {
      const idle = [...engines.values()].find(entry => entry.state === "ready" && entry.leases.size === 0 && entry.targets.size === 0);
      if (!idle) break;
      const result = await stopEngine(idle); if (!result.closed) break;
    }
    if (engines.size >= maxActiveProfiles) throw failure("chrome_engine_profile_limit", "已有多套浏览器资料正在运行，请先关闭未使用的标签");
  }
  async function acquireProfile({ profileId, signal } = {}) {
    live(); if (disposing) throw failure("chrome_engine_service_closed", "浏览器引擎服务正在关闭");
    const profile = resolveManagedProfile(profileId), combined = combineSignals([lifetime.signal, signal]);
    try {
      if (combined.signal.aborted) throw failure("chrome_engine_canceled", "浏览器操作已取消");
      let entry = engines.get(profile.physicalProfileId);
      if (entry?.state === "closing" || entry?.state === "closed") throw failure("chrome_engine_exit_pending", "这套浏览器资料正在退出，请稍后重试");
      if (!entry || entry.state !== "ready") {
        let start = pendingStarts.get(profile.physicalProfileId);
        if (!start) {
          await ensureCapacity(); live();
          if (disposing) throw failure("chrome_engine_service_closed", "浏览器引擎服务正在关闭");
          if (combined.signal.aborted) throw failure("chrome_engine_canceled", "浏览器操作已取消");
          // Another acquire may have started the same profile while an idle
          // process was being retired. Share its actual connection.
          start = pendingStarts.get(profile.physicalProfileId);
          const ready = engines.get(profile.physicalProfileId);
          if (!start && ready?.state === "ready") start = Promise.resolve(ready);
          if (!start) {
            if (engines.size >= maxActiveProfiles) throw failure("chrome_engine_profile_limit", "浏览器资料运行容量已变化，请稍后重试");
            start = startEngine(profile); pendingStarts.set(profile.physicalProfileId, start);
            const ownedStart = start;
            start.finally(() => { if (pendingStarts.get(profile.physicalProfileId) === ownedStart) pendingStarts.delete(profile.physicalProfileId); }).catch(() => {});
          }
        }
        let abort;
        try {
          entry = await Promise.race([start, new Promise((_resolve, reject) => {
            abort = () => reject(failure("chrome_engine_canceled", "浏览器操作已取消", true));
            combined.signal.addEventListener("abort", abort, { once: true }); if (combined.signal.aborted) abort();
          })]);
        } catch (error) {
          if (combined.signal.aborted) start.then(scheduleIdle).catch(() => {}); throw error;
        } finally { if (abort) combined.signal.removeEventListener("abort", abort); }
      }
      if (disposing) { scheduleIdle(entry); throw failure("chrome_engine_service_closed", "浏览器引擎服务正在关闭"); }
      if (combined.signal.aborted) { scheduleIdle(entry); throw failure("chrome_engine_canceled", "浏览器操作已取消", true); }
      if (entry.profile.logicalProfileId !== profile.logicalProfileId || entry.state !== "ready") throw failure("chrome_engine_profile_changed", "浏览器资料连接归属已变化");
      if (entry.idleTimer) clearTimeout(entry.idleTimer); entry.idleTimer = null;
      const leaseId = randomUUID(), state = { leaseId, controller: new AbortController(), targetIds: new Set(), subscriptions: new Set(), released: false }; entry.leases.set(leaseId, state);
      const lease = Object.freeze({ backendKind: "official-chrome", profileId: profile.logicalProfileId, physicalProfileId: profile.physicalProfileId,
        nativeProfileOwnerKey: entry.ownerKey, engineGeneration: entry.generation, preservedProfile: profile.preserved,
        version: entry.version, createTarget: input => { if (state.releasing) throw failure("chrome_engine_exit_pending", "这套网页连接正在等待关闭确认"); return createPage(entry, leaseId, input); },
        nativeSigninCandidates:input=>nativeSigninCandidates(entry,leaseId,input),retainNativeTarget:input=>retainNativeTarget(entry,leaseId,input),
        holdNativePresentation:input=>holdNativePresentation(entry,leaseId,input),presentOwnedProfileWindow:input=>presentOwnedProfileWindow(entry,leaseId,input),presentNativeTarget:input=>presentNativeTarget(entry,leaseId,input),hidePresentation:input=>{usable(entry,leaseId);return hideOwnedEngine(entry,input?.signal);},
        createNativeConfirmationWatch: input => createNativeConfirmationWatch(entry, leaseId, input),
        createAccountTargetWatch: input => createAccountTargetWatch(entry, leaseId, input),
        isOwnedOrdinaryTarget: targetId => { usable(entry, leaseId, true); const target = entry.targets.get(targetId);
          return target?.ownedTarget === true && target.role === "page"; },
        accountLifecycleTarget: input => accountLifecycleTarget(entry, leaseId, input),
        createControlTarget: input => { if (state.releasing) throw failure("chrome_engine_exit_pending", "这套账号连接正在等待关闭确认"); return createPage(entry, leaseId, input, "account-control"); },
        sendCommand: (targetId, method, params, options) => targetCommand(entry, leaseId, targetId, method, params, options),
        targetInfo: targetId => safeTarget(targetFor(entry, leaseId, targetId), entry),
        getCdpBinding:targetId=>cdpBinding(entry,leaseId,targetId),
        resolveRelatedSession:(targetId,selection)=>relatedSession(entry,leaseId,targetId,selection),
        readRelatedSession:(targetId,selection,options)=>readRelatedSession(entry,leaseId,targetId,selection,options),
        resolveEventSource:(targetId,event)=>eventSource(entry,leaseId,targetId,event),
        relatedTargets:targetId=>{
          const root=cdpRoot(entry,leaseId,targetId);
          return entry.transport.relatedSessions(root.sessionId).filter(row=>row.sessionId!==root.sessionId&&row.targetInfo).map(row=>Object.freeze({...row.targetInfo,sessionId:row.sessionId}));
        },
        detachRelatedSession:async(targetId,selection,options={})=>{
          const actual=relatedSession(entry,leaseId,targetId,selection),root=cdpRoot(entry,leaseId,targetId);
          if(actual.sessionId===root.sessionId)throw failure("chrome_engine_target_unowned","主网页连接由标签生命周期管理");
          return entry.transport.detachSession(actual.sessionId,options);
        },
        targets: () => { usable(entry, leaseId); return [...state.targetIds].map(id => entry.targets.get(id)).filter(target => target?.leaseId === leaseId).map(target => safeTarget(target, entry)); },
        subscribeTarget: (targetId, callback, { includeDescendants = true } = {}) => {
          const target = targetFor(entry, leaseId, targetId); if (typeof callback !== "function") throw failure("chrome_engine_subscription_invalid", "页面订阅无效");
          const off = entry.transport.onEvent(event => {
            if (state.released) return;
            const match=eventBelongsTo(entry,event,target,includeDescendants);
            if(match)try{const result=callback(event);if(result?.then)Promise.resolve(result).catch(()=>{});}catch{}
          });
          const unsubscribe = () => { state.subscriptions.delete(unsubscribe); off(); }; state.subscriptions.add(unsubscribe); return unsubscribe;
        },
        closeTarget: targetId => closePage(entry, leaseId, targetId), snapshot: () => Object.freeze(entryState(entry)),
        subscribeBrowser: callback => {
          usable(entry, leaseId); if (typeof callback !== "function") throw failure("chrome_engine_subscription_invalid", "浏览器事件订阅无效");
          const off = entry.transport.onEvent(event => {
            if (!state.released && event.sessionId === "" && ["Browser.downloadWillBegin", "Browser.downloadProgress", "Target.targetCreated", "Target.targetDestroyed", "Target.targetInfoChanged"].includes(event.method)) callback(event);
          });
          const unsubscribe = () => { state.subscriptions.delete(unsubscribe); off(); }; state.subscriptions.add(unsubscribe); return unsubscribe;
        },
        sendBrowserCommand: async (method, params = {}, options = {}) => {
          usable(entry, leaseId);
          if (!["Browser.getVersion", "Browser.getWindowForTarget", "Browser.setDownloadBehavior", "Browser.cancelDownload"].includes(method))
            throw failure("chrome_engine_browser_command_rejected", "此操作不属于页面后端的浏览器接口");
          if (method === "Browser.getWindowForTarget") targetFor(entry, leaseId, params.targetId);
          if (own(params, "browserContextId")) throw failure("chrome_engine_browser_context_rejected", "页面后端只使用当前持久资料");
          const joined = combineSignals([lifetime.signal, entry.controller.signal, state.controller.signal, options.signal]);
          try { return await entry.transport.send(method, params, { signal: joined.signal, timeoutMs: options.timeoutMs }); }
          finally { joined.dispose(); }
        },
        release: () => releaseOwnedLease(entry, leaseId, state)
      }); return lease;
    } finally { combined.dispose(); }
  }
  function dispose() {
    if(disposed)return Promise.resolve({disposed:true,retainedProcesses:[...engines.values()].filter(entry=>!entry.exited).length});
    if (disposePromise) return disposePromise;
    disposePromise = disposeOnce().finally(() => { if (!disposed) disposePromise = null; }); return disposePromise;
  }
  async function disposeOnce() {
    if (disposed) return { disposed: true, retainedProcesses: engines.size };
    disposing = true;
    for (const entry of engines.values()) if (entry.state === "starting") entry.controller.abort();
    await Promise.allSettled([...pendingStarts.values()]);
    // Release owned targets before aborting the bounded verification helpers.
    const result = [];
    for (const entry of engines.values()) {
      for (const [leaseId, lease] of [...entry.leases]) {
        try { const released = await releaseOwnedLease(entry, leaseId, lease); if (!released.released) result.push({ closed: false, code: released.code }); }
        catch { result.push({ closed: false, code: "chrome_engine_cleanup_unavailable" }); }
      }
      if (entry.leases.size) continue;
      entry.nativePresentationHolds.clear();
      try { result.push(await stopEngine(entry)); } catch { result.push({ closed: false, code: "chrome_engine_shutdown_unverified" }); }
      if (entry.idleTimer) clearTimeout(entry.idleTimer);
    }
    const retainedLeases = [...engines.values()].reduce((count, entry) => count + entry.leases.size, 0);
    disposed = retainedLeases === 0 && [...engines.values()].every(entry => entry.exited);
    disposing = false;
    if (disposed) { lifetime.abort(); listeners.clear(); chromeCache = helperCache = null; }
    // Pending starts use lifetime cancellation and retain truthful process state.
    return { disposed, closeRequests: result.filter(r => r.closeRequested).length, retainedLeases,
      retainedProcesses: [...engines.values()].filter(e => !e.exited).length };
  }
  return Object.freeze({ acquireProfile, resolveManagedProfile, dispose,
    onEvent: listener => { live(); if (typeof listener !== "function" || listeners.size >= 128) throw failure("chrome_engine_subscription_invalid", "浏览器引擎订阅无效"); listeners.add(listener); return () => listeners.delete(listener); },
    snapshot: () => Object.freeze({ serviceClosed: disposed, activeProfiles: engines.size, pendingStarts: pendingStarts.size,
      profiles: [...engines.values()].map(entryState), syncState: "unknown", presentationImplemented: false }) });
}

module.exports = { createChromeEngineService, browserUrl };
