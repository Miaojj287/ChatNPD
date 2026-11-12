"use strict";

// Pure on import. Official Chrome owns all browser sign-in and synchronization.
// ChatNPD creates a separate user-data directory and reads only its account labels.
const fs = require("node:fs"), path = require("node:path"), os = require("node:os");
const { createHash } = require("node:crypto"), { execFile, spawn } = require("node:child_process");
const { TextDecoder } = require("node:util");

const BUNDLE_ID = "com.google.Chrome", TEAM_ID = "EQHXZ8M8AV";
const REQUIREMENT = 'anchor apple generic and identifier "com.google.Chrome" and certificate 1[field.1.2.840.113635.100.6.2.6] exists and certificate leaf[field.1.2.840.113635.100.6.1.13] exists and certificate leaf[subject.OU] = "EQHXZ8M8AV"';
const HELPER_NAME = "ChatNPD Chrome Profile", HELPER_IDENTIFIER = "com.miaoyijun.chatnpd.chrome-profile";
const PURPOSE_URLS = Object.freeze({ "sign-in": "chrome://settings/people", sync: "chrome://settings/syncSetup" });
const ID_PATTERN = /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/;
const DESKTOP_PROFILE_PATTERN = /^(?:Default|Profile (?:0|[1-9][0-9]{0,6}))$/;
const HEX_SHA256 = /^[0-9a-f]{64}$/;
const own = (object, key) => Object.prototype.hasOwnProperty.call(object, key);
const record = value => value != null && typeof value === "object" && !Array.isArray(value);
const failure = (code, message) => Object.assign(Error(message), { code });
const fingerprint = stat => [stat.dev, stat.ino, stat.size, stat.mode, stat.uid, stat.mtimeMs, stat.ctimeMs].join(":");
const hash = bytes => createHash("sha256").update(bytes).digest("hex");
const publicError = error => typeof error?.code === "string" && error.code.startsWith("chrome_")
  ? error.message : "浏览器资料组件暂时不可用，请稍后重试";

function profileId(value) {
  if (value !== "default" && (typeof value !== "string" || !ID_PATTERN.test(value))) throw failure("chrome_profile_invalid", "浏览器资料标识无效");
  return value;
}
function browseUrl(value) {
  if (value == null || value === "") return "about:blank";
  if (value === "about:blank") return value;
  if (typeof value !== "string" || value.length > 16384 || /[\u0000-\u001f\u007f]/.test(value)) throw failure("chrome_url_invalid", "请输入有效的网页地址");
  let parsed; try { parsed = new URL(value); } catch { throw failure("chrome_url_invalid", "请输入完整的网页地址"); }
  if (!["http:", "https:"].includes(parsed.protocol) || parsed.username || parsed.password) throw failure("chrome_url_invalid", "Chrome 网页入口只支持不含用户名和密码的 HTTP 或 HTTPS 地址");
  return parsed.href;
}
function label(value, limit = 256) {
  return typeof value === "string" && value.length <= limit && !/[\u0000-\u001f\u007f]/.test(value) ? value.trim() : "";
}

function createController({ electron, home } = {}) {
  if (typeof home !== "string" || !path.isAbsolute(home) || path.normalize(home) !== home || home.length > 4096 || /[\u0000-\u001f\u007f]/.test(home)) throw failure("chrome_home_invalid", "浏览器资料保存目录无效");
  const user = os.userInfo(), uid = typeof process.getuid === "function" ? process.getuid() : user.uid;
  const systemHome = user.homedir;
  const desktopRoot = path.join(systemHome, "Library", "Application Support", "Google", "Chrome");
  const candidates = ["/Applications/Google Chrome.app", path.join(systemHome, "Applications", "Google Chrome.app")];
  const helperDirectory = typeof process.resourcesPath === "string"
    ? path.join(process.resourcesPath, "native", "rea-browser-google-chrome")
    : path.resolve(__dirname, "../../native/rea-browser-google-chrome");
  const environment = Object.freeze({ PATH: "/usr/bin:/bin:/usr/sbin:/sbin", HOME: systemHome,
    USER: user.username, LOGNAME: user.username, LANG: "en_US.UTF-8" });
  let closed = false, chromeCache = null, chromePromise = null, helperCache = null, helperPromise = null, lastChromeExecutable = null;
  const activeChildren = new Set(), opening = new Map(), recentLaunches = new Map(), recentSettings = new Map();
  const desktopDispatches = new Map();
  const helperQueue = []; let helperRequests = 0;

  function live() { if (closed) throw failure("chrome_controller_closed", "浏览器资料服务已关闭"); }
  function lstat(file) {
    try { return fs.lstatSync(file, { throwIfNoEntry: false }); }
    catch { throw failure("chrome_path_unavailable", "无法核验浏览器组件或资料目录"); }
  }
  function noSymlinkAncestors(file) {
    let at = path.parse(file).root;
    for (const component of file.slice(at.length).split(path.sep).filter(Boolean)) {
      at = path.join(at, component); const stat = lstat(at);
      if (!stat) return false;
      if (stat.isSymbolicLink()) throw failure("chrome_symlink_rejected", "浏览器组件或资料路径包含链接，无法安全使用");
    }
    return true;
  }
  function regular(file, { owned = false, maximum = 16777216, allowGroupWrite = false, allowHardLinks = false } = {}) {
    if (!noSymlinkAncestors(file)) return null;
    const stat = lstat(file);
    if (!stat?.isFile() || stat.isSymbolicLink() || (!allowHardLinks && stat.nlink !== 1) || stat.size > maximum ||
        owned && stat.uid !== uid || !owned && stat.uid !== uid && stat.uid !== 0 || stat.mode & (allowGroupWrite ? 0o002 : 0o022)) throw failure("chrome_file_invalid", "浏览器组件或资料文件身份无效");
    return stat;
  }
  function readJson(file, options) {
    const before = regular(file, options); if (!before) return null;
    let fd, bytes;
    try {
      fd = fs.openSync(file, fs.constants.O_RDONLY | fs.constants.O_NOFOLLOW);
      const stat = fs.fstatSync(fd); if (!stat.isFile() || fingerprint(stat) !== fingerprint(before)) throw Error("changed");
      bytes = fs.readFileSync(fd);
      if (fingerprint(fs.fstatSync(fd)) !== fingerprint(before) || fingerprint(lstat(file) ?? {}) !== fingerprint(before)) throw Error("changed");
      const value = JSON.parse(new TextDecoder("utf-8", { fatal: true }).decode(bytes));
      if (!record(value)) throw Error("shape"); return value;
    } catch { throw failure("chrome_metadata_unavailable", "Chrome 资料正在更新或暂时无法读取，请稍后刷新"); }
    finally { bytes?.fill(0); if (fd != null) fs.closeSync(fd); }
  }
  function directories(id, { create = false } = {}) {
    id = profileId(id); live();
    if (!noSymlinkAncestors(home)) throw failure("chrome_home_unavailable", "浏览器资料保存目录尚未就绪");
    const base = lstat(home);
    if (!base?.isDirectory() || base.uid !== uid || base.mode & 0o022 || fs.realpathSync(home) !== home) throw failure("chrome_home_invalid", "浏览器资料保存目录身份无效");
    let at = home, exists = true;
    for (const component of ["browser-profiles", id, "google-chrome"]) {
      at = path.join(at, component); let stat = lstat(at);
      if (!stat && create) { fs.mkdirSync(at, { mode: 0o700 }); stat = lstat(at); }
      if (!stat) { exists = false; break; }
      if (!stat.isDirectory() || stat.isSymbolicLink() || stat.uid !== uid || stat.mode & 0o022 || fs.realpathSync(at) !== at) throw failure("chrome_root_invalid", "所选 Chrome 资料目录身份无效");
    }
    const root = path.join(home, "browser-profiles", id, "google-chrome");
    if (exists) {
      const defaultDirectory = path.join(root, "Default"); let stat = lstat(defaultDirectory);
      if (!stat && create) { fs.mkdirSync(defaultDirectory, { mode: 0o700 }); stat = lstat(defaultDirectory); }
      if (stat && (!stat.isDirectory() || stat.isSymbolicLink() || stat.uid !== uid || stat.mode & 0o022 || fs.realpathSync(defaultDirectory) !== defaultDirectory)) throw failure("chrome_root_invalid", "Chrome 默认资料目录身份无效");
    }
    return { id, root, exists, defaultDirectory: path.join(root, "Default") };
  }
  function sourceOptions(input = {}) {
    if (input.chromeSource == null || input.chromeSource === "managed" || input.chromeSource === "isolated") return { source: "managed" };
    if (input.chromeSource !== "desktop" || typeof input.chromeProfileDirectory !== "string" || !DESKTOP_PROFILE_PATTERN.test(input.chromeProfileDirectory))
      throw failure("chrome_desktop_profile_invalid", "已有 Chrome 资料标识无效，请重新选择桌面资料");
    return { source: "desktop", profileDirectory: input.chromeProfileDirectory };
  }
  function desktopDirectory(profileDirectory) {
    live();
    if (process.platform !== "darwin") throw failure("chrome_platform_unavailable", "此版本的桌面 Chrome 资料引用仅支持 macOS");
    if (!noSymlinkAncestors(desktopRoot)) throw failure("chrome_desktop_missing", "未找到已有桌面 Chrome 资料，请先在 Chrome 中创建资料");
    const rootStat = lstat(desktopRoot);
    if (!rootStat?.isDirectory() || rootStat.uid !== uid || rootStat.mode & 0o002 || fs.realpathSync(desktopRoot) !== desktopRoot)
      throw failure("chrome_desktop_root_invalid", "已有桌面 Chrome 资料目录身份无法确认");
    if (profileDirectory != null) {
      if (!DESKTOP_PROFILE_PATTERN.test(profileDirectory)) throw failure("chrome_desktop_profile_invalid", "已有 Chrome 资料标识无效");
      const directory = path.join(desktopRoot, profileDirectory);
      if (!noSymlinkAncestors(directory)) throw failure("chrome_desktop_profile_missing", "所选桌面 Chrome 资料已不存在，请重新选择");
      const stat = lstat(directory);
      if (!stat?.isDirectory() || stat.uid !== uid || stat.mode & 0o002 || fs.realpathSync(directory) !== directory)
        throw failure("chrome_desktop_profile_invalid", "所选桌面 Chrome 资料目录身份无法确认");
    }
    return { source: "desktop", root: desktopRoot, exists: true, profileDirectory,
      ...(profileDirectory == null ? {} : { defaultDirectory: path.join(desktopRoot, profileDirectory) }) };
  }
  function desktopCatalog() {
    const rootInfo = desktopDirectory();
    const localState = readJson(path.join(rootInfo.root, "Local State"), { owned: true, maximum: 16777216, allowGroupWrite: true });
    const cache = localState?.profile?.info_cache;
    if (!record(cache)) throw failure("chrome_desktop_metadata_unknown", "已有 Chrome 资料列表暂时无法读取，请稍后刷新");
    const profiles = [];
    for (const [key, row] of Object.entries(cache)) {
      if (!DESKTOP_PROFILE_PATTERN.test(key) || !record(row) || row.is_omitted === true) continue;
      try { desktopDirectory(key); } catch { continue; }
      const googleAccount = accountFromRow(row, Date.now(), "desktop-chrome-profile-info-cache");
      const name = label(row.name) || googleAccount.displayName || (key === "Default" ? "默认 Chrome 资料" : "Chrome · " + key);
      profiles.push({ key, desktopProfileKey: key, profileDirectory: key, name, googleAccount, ...(googleAccount.email ? { email: googleAccount.email } : {}) });
    }
    profiles.sort((a, b) => a.key === b.key ? 0 : a.key === "Default" ? -1 : b.key === "Default" ? 1 : Number(a.key.slice(8)) - Number(b.key.slice(8)));
    return profiles;
  }
  async function listDesktopProfiles() {
    try { return { available: true, profiles: desktopCatalog(), source: "desktop" }; }
    catch (error) { return { available: false, profiles: [], source: "desktop", reason: publicError(error) }; }
  }
  async function resolveDesktopProfile(key) {
    if (typeof key !== "string" || !DESKTOP_PROFILE_PATTERN.test(key)) throw failure("chrome_desktop_profile_invalid", "请选择有效的桌面 Chrome 资料");
    const profile = desktopCatalog().find(row => row.key === key);
    if (!profile) throw failure("chrome_desktop_profile_missing", "所选桌面 Chrome 资料已不存在或无法读取，请刷新后重选");
    return { source: "desktop", chromeSource: "desktop", profileDirectory: key, chromeProfileDirectory: key,
      summary: { name: profile.name, googleAccount: profile.googleAccount } };
  }
  function lockPresent(root) {
    // Chrome intentionally uses a symlink here. Its presence blocks deletion;
    // the symlink's target is never followed or used as process authority.
    return !!lstat(path.join(root, "SingletonLock"));
  }
  function fixedCommand(executable, args, { codes = [0], timeout = 12000, maximum = 131072 } = {}) {
    live();
    return new Promise((resolve, reject) => {
      let child;
      try {
        child = execFile(executable, args, { env: environment, encoding: "utf8", maxBuffer: maximum,
          timeout, killSignal: "SIGTERM", windowsHide: true }, (error, stdout) => {
          activeChildren.delete(child);
          if (closed) return reject(failure("chrome_controller_closed", "浏览器资料服务已关闭"));
          const code = error ? error.code : 0;
          if (error && (!Number.isInteger(code) || !codes.includes(code))) return reject(failure("chrome_component_unavailable", "无法核验官方 Chrome 或本机资料组件，请稍后重试"));
          resolve({ stdout, code });
        });
        activeChildren.add(child);
      } catch { reject(failure("chrome_component_unavailable", "本机浏览器资料组件无法启动")); }
    });
  }
  function chromeFiles(bundle) {
    if (!noSymlinkAncestors(bundle)) return null;
    const stat = lstat(bundle);
    if (!stat?.isDirectory() || stat.isSymbolicLink() || stat.uid !== uid && stat.uid !== 0 || stat.mode & 0o002) throw failure("chrome_identity_invalid", "Google Chrome 应用身份无效");
    const executable = path.join(bundle, "Contents", "MacOS", "Google Chrome"), plist = path.join(bundle, "Contents", "Info.plist");
    // Official Chrome can add an executable hard link during its first start.
    // Its Google signature and complete bundle resources remain authoritative.
    const executableStat = regular(executable, { maximum: 268435456, allowGroupWrite: true, allowHardLinks: true }), plistStat = regular(plist, { maximum: 1048576, allowGroupWrite: true });
    if (!executableStat || !plistStat || !(executableStat.mode & 0o111)) throw failure("chrome_identity_invalid", "Google Chrome 安装内容不完整");
    return { bundle, executable, plist, key: [fingerprint(stat), fingerprint(executableStat), fingerprint(plistStat)].join("|") };
  }
  async function chromeIdentity() {
    live();
    if (process.platform !== "darwin") throw failure("chrome_platform_unavailable", "此版本的官方 Chrome 资料切换仅支持 macOS");
    if (chromeCache && Date.now() - chromeCache.checkedAt < 30000) {
      try { if (chromeFiles(chromeCache.bundle)?.key === chromeCache.key) return chromeCache; } catch { /* Revalidate after an app update. */ }
      chromeCache = null;
    }
    if (chromePromise) return chromePromise;
    chromePromise = (async () => {
      let found = false;
      for (const bundle of candidates) {
        let files; try { files = chromeFiles(bundle); } catch { found = true; continue; }
        if (!files) continue; found = true;
        try {
          await fixedCommand("/usr/bin/codesign", ["--verify", "--deep", "-R", "=" + REQUIREMENT, bundle]);
          const info = await fixedCommand("/usr/bin/plutil", ["-convert", "json", "-o", "-", files.plist], { maximum: 1048576 });
          const plist = JSON.parse(info.stdout);
          if (plist.CFBundleIdentifier !== BUNDLE_ID || plist.CFBundleExecutable !== "Google Chrome" ||
              typeof plist.CFBundleShortVersionString !== "string" || !/^\d+(?:\.\d+){1,4}$/.test(plist.CFBundleShortVersionString) || chromeFiles(bundle)?.key !== files.key) throw Error("identity");
          lastChromeExecutable = files.executable;
          return chromeCache = { ...files, version: plist.CFBundleShortVersionString, checkedAt: Date.now() };
        } catch { /* Another official stable installation may be available. */ }
      }
      throw failure(found ? "chrome_identity_unverified" : "chrome_not_installed", found
        ? "未能核验 Google 官方稳定版 Chrome，请检查安装或重新安装官方版本"
        : "请先在应用程序目录安装 Google 官方稳定版 Chrome");
    })().finally(() => { chromePromise = null; });
    return chromePromise;
  }
  async function helperIdentity() {
    live();
    const binary = path.join(helperDirectory, HELPER_NAME), manifestFile = path.join(helperDirectory, "native-build.json");
    const stat = regular(binary, { maximum: 8388608 }), manifestStat = regular(manifestFile, { maximum: 65536 });
    if (!stat || !manifestStat || !(stat.mode & 0o111)) throw failure("chrome_helper_missing", "Chrome 资料切换组件尚未安装，请更新 ChatNPD");
    const key = fingerprint(stat) + "|" + fingerprint(manifestStat);
    if (helperCache?.key === key) return helperCache.binary;
    if (helperPromise) return helperPromise;
    helperPromise = (async () => {
      const manifest = readJson(manifestFile, { maximum: 65536 });
      if (manifest?.version !== 1 || manifest.component !== "chatnpd-google-chrome-profile" ||
          manifest.executable !== HELPER_NAME || manifest.signingIdentifier !== HELPER_IDENTIFIER ||
          manifest.googleBundleId !== BUNDLE_ID || manifest.googleTeamId !== TEAM_ID ||
          manifest.exactArgumentInspection !== true || manifest.currentUserProcessInspection !== true ||
          manifest.doesNotDecodeEnvironment !== true || manifest.doesNotLaunchChrome !== true ||
          manifest.normalQuitRequiresExactOwnedRoot !== true || manifest.doesNotReadCredentials !== true ||
          manifest.desktopProfileInspectionOnly !== true || manifest.desktopRootScope !== "system-user-google-chrome" ||
          !Array.isArray(manifest.supportedOperations) || !["inspect", "focus", "quit", "assert-removable"].every(value => manifest.supportedOperations.includes(value)) ||
          !HEX_SHA256.test(manifest.binarySha256 ?? "") || !HEX_SHA256.test(manifest.sourceSha256 ?? "") || !HEX_SHA256.test(manifest.buildScriptSha256 ?? "")) throw failure("chrome_helper_invalid", "Chrome 资料切换组件身份不匹配，请更新 ChatNPD");
      const bytes = fs.readFileSync(binary); const binaryHash = hash(bytes); bytes.fill(0);
      if (binaryHash !== manifest.binarySha256 || fingerprint(regular(binary, { maximum: 8388608 })) + "|" + fingerprint(regular(manifestFile, { maximum: 65536 })) !== key) throw failure("chrome_helper_invalid", "Chrome 资料切换组件已变化，请更新 ChatNPD");
      await fixedCommand("/usr/bin/codesign", ["--verify", "--strict", "-R", '=identifier "' + HELPER_IDENTIFIER + '"', binary]);
      if (fingerprint(regular(binary, { maximum: 8388608 })) + "|" + fingerprint(regular(manifestFile, { maximum: 65536 })) !== key) throw failure("chrome_helper_invalid", "Chrome 资料切换组件正在更新，请稍后重试");
      helperCache = { binary, key }; return binary;
    })().finally(() => { helperPromise = null; });
    return helperPromise;
  }
  function drainHelpers() {
    while (helperRequests < 3 && helperQueue.length) {
      const item = helperQueue.shift(); helperRequests++;
      Promise.resolve().then(() => { live(); return item.run(); }).then(item.resolve, item.reject)
        .finally(() => { helperRequests--; drainHelpers(); });
    }
  }
  function queuedHelper(run) {
    live(); return new Promise((resolve, reject) => { helperQueue.push({ run, resolve, reject }); drainHelpers(); });
  }
  async function inspectRoot(root, operation = "inspect", executable) {
    return queuedHelper(async () => {
      const binary = await helperIdentity();
      const expectedExecutable = executable ?? lastChromeExecutable ?? path.join(candidates[0], "Contents", "MacOS", "Google Chrome");
      const response = await fixedCommand(binary, [operation, root, expectedExecutable], { codes: [0, 10, 11], timeout: 5000, maximum: 16384 });
      let value; try { value = JSON.parse(response.stdout); } catch { throw failure("chrome_inspection_invalid", "Chrome 资料运行状态暂时无法确认"); }
      if (value?.ok !== true || value.version !== 1 || typeof value.verificationComplete !== "boolean" ||
          typeof value.running !== "boolean" || !Array.isArray(value.matches) || value.matches.length > 2 ||
          value.running !== (value.matches.length > 0) || value.matches.some(row => !record(row) || !Number.isSafeInteger(row.pid) || row.pid <= 0 ||
            !Number.isSafeInteger(row.startedAtSeconds) || row.startedAtSeconds <= 0 || !Number.isSafeInteger(row.startedAtMicroseconds) || row.startedAtMicroseconds < 0 || row.startedAtMicroseconds >= 1000000)) throw failure("chrome_inspection_invalid", "Chrome 资料运行状态返回无效");
      return value;
    });
  }
  function accountFromRow(row, checkedAt, source = "chrome-profile-info-cache") {
      const unknown = () => ({ state: "unknown", checkedAt });
      if (!record(row) || !own(row, "user_name") && !own(row, "gaia_id") ||
          own(row, "user_name") && typeof row.user_name !== "string" || own(row, "gaia_id") && typeof row.gaia_id !== "string" ||
          own(row, "is_consented_primary_account") && typeof row.is_consented_primary_account !== "boolean") return unknown();
      // Mirrors ProfileAttributesEntry::GetSigninState's account-presence test.
      // Consent does not prove active sync, and GAIA identifiers never leave here.
      const hasAccount = !!row.user_name || !!row.gaia_id;
      if (!hasAccount) return row.is_consented_primary_account === true ? unknown() : { state: "not-signed-in", checkedAt, source };
      const email = label(row.user_name, 320), displayName = label(row.gaia_name) || label(row.gaia_given_name);
      return { state: "signed-in", checkedAt, source,
        ...(email && /^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email) ? { email } : {}), ...(displayName ? { displayName } : {}) };
  }
  function accountMetadata(rootInfo) {
    const checkedAt = Date.now();
    if (!rootInfo.exists) return { state: "not-created", checkedAt };
    try {
      const localState = readJson(path.join(rootInfo.root, "Local State"), { owned: true, maximum: 16777216, allowGroupWrite: rootInfo.source === "desktop" });
      const row = localState?.profile?.info_cache?.[rootInfo.profileDirectory ?? "Default"];
      return accountFromRow(row, checkedAt, rootInfo.source === "desktop" ? "desktop-chrome-profile-info-cache" : "chrome-profile-info-cache");
    } catch { return { state: "unknown", checkedAt }; }
  }
  function projectedStatus(rootInfo, inspection, reason) {
    return { browserKind: "chrome", running: inspection?.running === true, verified: inspection?.verificationComplete === true,
      googleAccount: accountMetadata(rootInfo), syncState: "unknown", ...(reason ? { reason } : {}) };
  }
  async function capabilities() {
    try {
      const chrome = await chromeIdentity(); await helperIdentity();
      return { available: true, version: chrome.version, channel: "stable", googleBundleId: BUNDLE_ID,
        googleAccountSignIn: true, syncSettings: true, separateUserDataDirectory: true, desktopProfileReference: true };
    } catch (error) { return { available: false, version: null, reason: publicError(error), code: typeof error?.code === "string" && error.code.startsWith("chrome_") ? error.code : "chrome_unavailable" }; }
  }
  async function status(id, options = {}) {
    profileId(id); const selected = sourceOptions(options); let rootInfo;
    const fields = { chromeSource: selected.source, ...(selected.source === "desktop"
      ? { chromeProfileDirectory: selected.profileDirectory, runningScope: "desktop-browser", profileSelectionVerified: false } : {}) };
    try {
      if (selected.source === "desktop") await resolveDesktopProfile(selected.profileDirectory);
      rootInfo = selected.source === "desktop" ? desktopDirectory(selected.profileDirectory) : directories(id);
      const inspection = await inspectRoot(rootInfo.root);
      return { ...projectedStatus(rootInfo, inspection, inspection.verificationComplete ? undefined : "Chrome 资料运行状态暂时无法确认"), ...fields };
    } catch (error) { return rootInfo ? { ...projectedStatus(rootInfo, null, publicError(error)), ...fields } :
      { browserKind: "chrome", running: false, verified: false, googleAccount: { state: "unknown", checkedAt: Date.now() }, syncState: "unknown", reason: publicError(error), ...fields }; }
  }
  function startChrome(chrome, rootInfo, url, purpose) {
    live();
    // Explicit argv only. No debugging, automation, sign-in bypass, or key flags.
    const args = ["--user-data-dir=" + rootInfo.root, "--profile-directory=" + (rootInfo.profileDirectory ?? "Default")];
    if (url != null) args.push(url);
    return new Promise((resolve, reject) => {
      let child, accepted = false;
      const state = { acceptedAt: 0, purpose, exitCode: null, failed: false };
      try { child = spawn(chrome.executable, args, { detached: true, stdio: "ignore", env: environment, windowsHide: true }); }
      catch { return reject(failure("chrome_launch_failed", "Google Chrome 无法启动，请检查安装后重试")); }
      child.once("error", () => {
        state.failed = true;
        if (!accepted) reject(failure("chrome_launch_failed", "Google Chrome 无法启动，请检查安装后重试"));
      });
      child.once("exit", code => { state.exitCode = code; });
      child.once("spawn", () => {
        accepted = true; state.acceptedAt = Date.now();
        if (rootInfo.source !== "desktop") recentLaunches.set(rootInfo.id, state);
        child.unref(); resolve(state);
      });
    });
  }
  async function openDesktop(input, id, selected, purpose) {
    await resolveDesktopProfile(selected.profileDirectory);
    const chrome = await chromeIdentity(); await helperIdentity();
    const url = PURPOSE_URLS[purpose] ?? (input.url == null || input.url === "" ? null : browseUrl(input.url));
    const dispatchKey = selected.profileDirectory, signature = JSON.stringify([purpose, url]);
    let rootInfo = { ...desktopDirectory(selected.profileDirectory), id };
    const fields = { chromeSource: "desktop", chromeProfileDirectory: selected.profileDirectory,
      profileSelectionVerified: false, runningScope: "desktop-browser", purpose, browserPurpose: purpose };
    const previous = desktopDispatches.get(dispatchKey);
    if (previous?.signature === signature && Date.now() - previous.at < 800 && !previous.state.failed) {
      return { ...projectedStatus(rootInfo, null), ...fields, status: "dispatched", launchAccepted: true,
        dispatchAccepted: true, ...(purpose === "browse" ? {} : { settingsRequested: true }) };
    }
    // Referencing a desktop profile never invokes directories(create), writes
    // preferences, copies credentials, or calls focus on the shared browser PID.
    await fixedCommand("/usr/bin/codesign", ["--verify", "--deep", "-R", "=" + REQUIREMENT, chrome.bundle]);
    live(); rootInfo = { ...desktopDirectory(selected.profileDirectory), id };
    if (chromeFiles(chrome.bundle)?.key !== chrome.key) throw failure("chrome_updating", "Google Chrome 正在更新，请稍后重试");
    const state = await startChrome(chrome, rootInfo, url, purpose);
    desktopDispatches.set(dispatchKey, { signature, state, at: Date.now() });
    await new Promise(resolve => setTimeout(resolve, 350)); live();
    let inspection;
    try { inspection = await inspectRoot(rootInfo.root, "inspect", chrome.executable); } catch { /* Dispatch does not imply an active selected profile window. */ }
    if (state.failed || state.exitCode != null && state.exitCode !== 0)
      throw failure("chrome_desktop_dispatch_failed", "Chrome 未能接收资料切换请求，请在 Chrome 中检查该资料");
    return { ...projectedStatus(rootInfo, inspection, inspection?.verificationComplete ? undefined : "Chrome 已接收指定资料请求，具体窗口状态请在 Chrome 查看"),
      ...fields, status: "dispatched", launchAccepted: true, dispatchAccepted: true,
      ...(purpose === "browse" ? {} : { settingsRequested: true }) };
  }
  async function openProfile(input) {
    live();
    const id = profileId(input?.profileId), purpose = input?.purpose ?? "browse";
    if (!["browse", "sign-in", "sync"].includes(purpose)) throw failure("chrome_purpose_invalid", "Chrome 资料打开方式无效");
    const selected = sourceOptions(input);
    if (selected.source === "desktop") return openDesktop(input, id, selected, purpose);
    const url = PURPOSE_URLS[purpose] ?? browseUrl(input.url), chrome = await chromeIdentity();
    await helperIdentity(); live();
    let rootInfo = directories(id), inspection = await inspectRoot(rootInfo.root, "inspect", chrome.executable);
    if (!inspection.verificationComplete) throw failure("chrome_running_unknown", "无法确认这套 Chrome 资料的运行状态，请关闭对应 Chrome 环境后重试");
    if (inspection.running && purpose === "browse" && (input.url == null || input.url === "")) {
      const focused = await inspectRoot(rootInfo.root, "focus", chrome.executable);
      if (!focused.verificationComplete || !focused.running) throw failure("chrome_focus_unknown", "这套 Chrome 资料正在切换，请稍后重试");
      return { ...projectedStatus(rootInfo, focused), status: focused.focused === true ? "focused" : "focus-requested",
        launchAccepted: false, activationRequested: focused.activationRequested === true, purpose };
    }
    const recent = recentLaunches.get(id);
    if (!inspection.running && recent && Date.now() - recent.acceptedAt < 4000 && recent.exitCode == null && !recent.failed) {
      if (recent.purpose !== purpose) throw failure("chrome_launch_pending", "这套 Chrome 资料正在启动，请稍候再打开账号设置");
      return { ...projectedStatus(rootInfo, inspection), status: "launch-requested", launchAccepted: true, purpose };
    }
    // A verified stopped Chrome can recover its own stale singleton lock during
    // ordinary startup. We never remove, replace, or bypass that lock ourselves.
    const previousSettings = recentSettings.get(id), processIdentity = inspection.matches[0] && JSON.stringify(inspection.matches[0]);
    if (inspection.running && purpose !== "browse" && previousSettings?.purpose === purpose && previousSettings.identity === processIdentity && Date.now() - previousSettings.at < 1500) {
      const focused = await inspectRoot(rootInfo.root, "focus", chrome.executable);
      return { ...projectedStatus(rootInfo, focused), status: focused.focused === true ? "focused" : "focus-requested",
        launchAccepted: false, settingsRequested: true, purpose };
    }
    rootInfo = directories(id, { create: true });
    await fixedCommand("/usr/bin/codesign", ["--verify", "--deep", "-R", "=" + REQUIREMENT, chrome.bundle]);
    live(); rootInfo = directories(id);
    if (chromeFiles(chrome.bundle)?.key !== chrome.key) throw failure("chrome_updating", "Google Chrome 正在更新，请稍后重试");
    const launched = await startChrome(chrome, rootInfo, url, purpose);
    if (purpose !== "browse") recentSettings.set(id, { purpose, identity: processIdentity, at: Date.now() });
    // One bounded observation after the OS accepts launch; the UI can refresh.
    await new Promise(resolve => setTimeout(resolve, 350)); live();
    try {
      inspection = await inspectRoot(rootInfo.root, "inspect", chrome.executable);
      if (!inspection.running && (launched.failed || launched.exitCode != null && launched.exitCode !== 0)) throw failure("chrome_launch_failed", "Google Chrome 未能打开这套资料，请关闭对应环境并检查安装");
      let focused;
      if (inspection.running && inspection.verificationComplete) {
        focused = await inspectRoot(rootInfo.root, "focus", chrome.executable);
        if (purpose !== "browse") recentSettings.set(id, { purpose, identity: JSON.stringify(inspection.matches[0]), at: Date.now() });
      }
      return { ...projectedStatus(rootInfo, focused ?? inspection), status: focused?.focused === true ? "opened" : "launch-requested",
        launchAccepted: true, activationRequested: focused?.activationRequested === true, ...(purpose !== "browse" ? { settingsRequested: true } : {}), purpose };
    } catch (error) {
      if (error.code === "chrome_launch_failed" || error.code === "chrome_controller_closed") throw error;
      return { ...projectedStatus(rootInfo, null, "Chrome 已接收打开请求，运行状态尚待确认"), status: "launch-requested",
        launchAccepted: true, ...(purpose !== "browse" ? { settingsRequested: true } : {}), purpose };
    }
  }
  async function open(input) {
    live(); const id = profileId(input?.profileId);
    if (opening.has(id)) throw failure("chrome_open_pending", "这套 Chrome 资料正在打开，请稍候");
    const promise = openProfile(input); opening.set(id, promise);
    try { return await promise; } finally { if (opening.get(id) === promise) opening.delete(id); }
  }
  async function assertRemovable(id, options = {}) {
    live(); profileId(id); const selected = sourceOptions(options);
    if (selected.source === "desktop") return { removable: true, unbindOnly: true, source: "desktop" };
    const rootInfo = directories(id);
    if (id === "default") throw failure("chrome_default_retained", "默认浏览器资料不能删除");
    if (opening.has(id)) throw failure("chrome_open_pending", "这套 Chrome 资料正在打开，请稍后再删除");
    const inspection = await inspectRoot(rootInfo.root, "assert-removable");
    if (!inspection.verificationComplete) throw failure("chrome_running_unknown", "无法确认这套 Chrome 资料是否已关闭，暂时不能删除");
    if (inspection.running) throw failure("chrome_profile_running", "这套 Chrome 资料仍在运行，请先在对应 Chrome 窗口正常退出，再删除资料");
    if (rootInfo.exists && lockPresent(rootInfo.root)) throw failure("chrome_lock_present", "这套 Chrome 资料仍有运行锁，暂时不能删除；请确认对应 Chrome 已正常退出");
    const recent = recentLaunches.get(id);
    if (recent && Date.now() - recent.acceptedAt < 4000 && recent.exitCode == null && !recent.failed) throw failure("chrome_launch_pending", "这套 Chrome 资料正在启动，请稍后再删除");
    return { removable: true, verified: true, running: false };
  }
  async function quit(id, options = {}) {
    live(); profileId(id);
    if (sourceOptions(options).source === "desktop") throw failure("chrome_desktop_quit_forbidden", "已有桌面 Chrome 资料由 Chrome 管理，请在 Chrome 中自行关闭；ChatNPD 只管理关联");
    const rootInfo = directories(id);
    if (opening.has(id)) throw failure("chrome_open_pending", "这套 Chrome 资料正在打开，请稍候再关闭");
    const result = await inspectRoot(rootInfo.root, "quit");
    if (!result.verificationComplete) throw failure("chrome_running_unknown", "无法确认对应 Chrome 环境，未请求关闭");
    if (result.running && result.terminationRequested !== true) throw failure("chrome_quit_unavailable", "对应 Chrome 环境暂时无法正常退出，请在该窗口手动退出");
    return { running: result.running, verified: true, terminationRequested: result.terminationRequested === true, status: result.running ? "quit-requested" : "not-running" };
  }
  function dispose() {
    closed = true;
    // These are only finite verification helpers, never the Chrome processes.
    for (const child of activeChildren) { try { child.kill("SIGTERM"); } catch { /* Helper already exited. */ } }
    activeChildren.clear(); chromeCache = helperCache = null; recentLaunches.clear(); recentSettings.clear(); desktopDispatches.clear();
    for (const item of helperQueue.splice(0)) item.reject(failure("chrome_controller_closed", "浏览器资料服务已关闭"));
  }
  async function safeOperation(operation) {
    try { return await operation(); }
    catch (error) {
      if (typeof error?.code === "string" && error.code.startsWith("chrome_")) throw error;
      throw failure("chrome_operation_unavailable", publicError(error));
    }
  }
  return Object.freeze({ capabilities, status, listDesktopProfiles,
    resolveDesktopProfile: key => safeOperation(() => resolveDesktopProfile(key)),
    open: input => safeOperation(() => open(input)),
    assertRemovable: (id, options) => safeOperation(() => assertRemovable(id, options)),
    quit: (id, options) => safeOperation(() => quit(id, options)), dispose });
}

module.exports = { createController };
