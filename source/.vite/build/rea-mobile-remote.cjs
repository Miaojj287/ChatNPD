"use strict";

/** Local phone gateway controls for the isolated desktop client. */
const fs = require("node:fs");
const fsp = require("node:fs/promises");
const http = require("node:http");
const net = require("node:net");
const os = require("node:os");
const path = require("node:path");
const { spawn, execFile } = require("node:child_process");
const { promisify } = require("node:util");

const runFile = promisify(execFile);
const port = 8788;
const profile = process.env.REA_LOCAL_MODEL_PROFILE || "user";
const python = path.join(process.resourcesPath, "rea-mobile-remote/python/bin/python3.12");
const bridgeRoot = path.join(process.resourcesPath, "rea-mobile-remote");
const configDir = profile === "test"
  ? path.join("/private/tmp", `rea-codex-local-mobile-trial-test-${process.getuid()}`)
  : path.join(os.homedir(), "Library/Application Support/Codex Local Mobile Bridge Trial");
const config = path.join(configDir, "config.json");
const networkRecord = path.join(configDir, "rea-network.json");
const log = path.join(configDir, "gateway.log");
const firstLoginFile = path.join(configDir, "首次登录.txt");
const appPath = path.resolve(process.resourcesPath, "../..");

function localSender(event) {
  const frame = event.senderFrame;
  if (!frame || frame !== event.sender?.mainFrame) return false;
  try {
    const url = new URL(frame.url);
    return url.protocol === "app:" && url.host === "-" && url.pathname === "/index.html";
  } catch { return false; }
}
function readJson(filename) {
  try { return JSON.parse(fs.readFileSync(filename, "utf8")); }
  catch (error) { if (error.code === "ENOENT" || error instanceof SyntaxError) return null; throw error; }
}
function localAddresses(network, control) {
  if (network !== "lan" && network !== "tunnel" || !control) return [];
  // The gateway's network monitor records listeners after successful bind.
  // Do not advertise every address on the Mac: VPN and virtual interfaces may
  // not be bound, and the monitor may deliberately exclude public addresses.
  const active = readJson(path.join(configDir, "network-status.json"));
  if (active?.pid !== control.pid || active.instanceId !== control.instanceId ||
      !Array.isArray(active.addresses)) return [];
  return [...new Set(active.addresses.filter((address) =>
    typeof address === "string" && net.isIP(address) === 4 &&
    !address.startsWith("127.")))].sort()
    .map((address) => `http://${address}:${port}`);
}
function tunnelAddress(control) {
  if (!control) return null;
  const status = readJson(path.join(configDir, "cloudflare-status.json"));
  if (status?.pid !== control.pid || status.state !== "ready") return null;
  try {
    // QuickTunnel writes a URL on line one, followed by human instructions.
    const firstLine = fs.readFileSync(path.join(configDir, "外网地址.txt"), "utf8")
      .split(/\r?\n/, 1)[0].trim();
    const value = new URL(firstLine);
    return value.protocol === "https:" &&
      /^[a-z0-9-]+\.trycloudflare\.com$/.test(value.hostname) &&
      !value.username && !value.password && value.pathname === "/" &&
      !value.search && !value.hash ? value.origin : null;
  } catch { return null; }
}
function gatewayAuth() {
  return new Promise((resolve) => {
    const request = http.get({ hostname: "127.0.0.1", port, path: "/api/health", timeout: 700 }, (response) => {
      let data = "";
      response.on("data", (part) => { data += part; if (data.length > 8192) request.destroy(); });
      response.on("end", () => {
        if (response.statusCode !== 200) return resolve(null);
        try { resolve(JSON.parse(data)); } catch { resolve(null); }
      });
    });
    request.on("error", () => resolve(null));
    request.on("timeout", () => request.destroy());
  });
}
async function gatewayIdentity() {
  const control = readJson(path.join(configDir, "gateway-control.json"));
  if (typeof control?.instanceId !== "string" || !Number.isInteger(control.pid)) return null;
  const auth = await gatewayAuth();
  return auth?.service === "codex-mobile-bridge" && auth.instanceId === control.instanceId
    ? control : null;
}
async function desktopReady() {
  const script = path.join(bridgeRoot, "bridge_v18_compat.py");
  const { stdout } = await runFile(python,
    ["-B", "-E", "-S", script, "--app", appPath, "--profile", profile],
    { timeout: 7000, maxBuffer: 1024 * 1024 });
  return JSON.parse(stdout).readyForSameSession === true;
}
function firstLoginCredentialPath() {
  const file = fs.lstatSync(firstLoginFile, { throwIfNoEntry: false });
  return file?.isFile() && file.uid === process.getuid() &&
    (file.mode & 0o077) === 0 ? firstLoginFile : null;
}
async function state(detail = "") {
  let ready = false;
  try { ready = await desktopReady(); }
  catch (error) { detail ||= String(error.message).slice(0, 220); }
  const control = await gatewayIdentity();
  const running = control != null;
  const saved = readJson(networkRecord);
  // A detached gateway can outlive the app version that started it. Only a
  // record written after this bundle started the instance can advertise it.
  const currentBundle = running && saved?.appPath === appPath &&
    saved?.instanceId === control.instanceId;
  const network = currentBundle && ["lan", "tunnel"].includes(saved?.network) ? saved.network : null;
  const addresses = localAddresses(network, control);
  const tunnel = running && network === "tunnel" ? tunnelAddress(control) : null;
  if (tunnel) addresses.unshift(tunnel);
  if (!detail) detail = running && !currentBundle
    ? "旧版手机网关仍在运行；点击启动会先安全停止旧网关，再连接当前客户端"
    : running && !ready ? "手机网关运行中；请重新打开独立客户端会话"
    : running && network === "lan" && addresses.length === 0
    ? "手机网关已启动，但尚无已监听的局域网地址；请检查网络连接"
    : running && network === "tunnel" && !tunnel
    ? "HTTPS 隧道尚未就绪；同网地址可先使用，稍后刷新状态"
    : running ? "手机网关已运行" : ready
    ? "桌面会话已就绪，可以开启手机访问" : "请先运行此独立客户端并打开要控制的聊天";
  return { desktopReady: ready, gatewayRunning: currentBundle,
    staleGatewayRunning: running && !currentBundle,
    network, addresses, authRequired: true, detail,
    firstLoginCredentialPath: currentBundle ? firstLoginCredentialPath() : null };
}
function privateConfigDirectory() {
  fs.mkdirSync(configDir, { recursive: true, mode: 0o700 });
  const info = fs.lstatSync(configDir);
  if (!info.isDirectory() || info.uid !== process.getuid() || (info.mode & 0o077))
    throw Error("手机网关配置目录必须仅由当前用户访问");
  const existing = fs.lstatSync(log, { throwIfNoEntry: false });
  if (existing && !existing.isFile()) throw Error("手机网关日志路径无效");
}
async function start(network) {
  if (!["lan", "tunnel"].includes(network)) throw Error("手机访问网络模式无效");
  if (!await desktopReady()) throw Error("当前独立客户端会话尚未就绪");
  const existing = await gatewayIdentity();
  if (existing) {
    const saved = readJson(networkRecord);
    if (saved?.appPath === appPath && saved.instanceId === existing.instanceId &&
        saved.network === network) return state();
    // The user explicitly requested this bundle's gateway. The local health
    // response and private control token authorize a cooperative replacement.
    await stop(existing);
  }
  privateConfigDirectory();
  const fd = fs.openSync(log, "a", 0o600);
  let child;
  let launchError = null;
  const childEnv = {
    HOME: os.homedir(), PATH: "/usr/bin:/bin:/usr/sbin:/sbin",
    TMPDIR: os.tmpdir(), CODEX_HOME: process.env.CODEX_HOME,
    REA_LOCAL_MODEL_PROFILE: profile,
  };
  try {
    child = spawn(python, ["-B", "-E", "-S", path.join(bridgeRoot, "start_mobile_remote.py"),
      "--app", appPath, "--profile", profile, "--network", network,
      "--config", config, "--port", String(port)],
    { cwd: bridgeRoot, env: childEnv,
      stdio: ["ignore", fd, fd], detached: true });
    child.on("error", (error) => { launchError = error; });
    child.unref();
  } finally { fs.closeSync(fd); }
  const deadline = Date.now() + 12000;
  while (Date.now() < deadline) {
    const active = await gatewayIdentity();
    if (active) {
      const record = fs.lstatSync(networkRecord, { throwIfNoEntry: false });
      if (record && !record.isFile()) throw Error("手机网关网络状态路径无效");
      await fsp.writeFile(networkRecord,
        JSON.stringify({ network, appPath, instanceId: active.instanceId }) + "\n",
        { mode: 0o600 });
      return state();
    }
    if (launchError) throw Error(`手机网关启动失败：${launchError.message}`);
    if (child.exitCode != null || child.signalCode != null) break;
    await new Promise((resolve) => setTimeout(resolve, 250));
  }
  throw Error("手机网关未能启动，请查看独立网关日志");
}
async function stop(expected = null) {
  const active = await gatewayIdentity();
  if (!active) return state();
  const controlPath = path.join(configDir, "gateway-control.json");
  const requestPath = path.join(configDir, "gateway.stop");
  const control = readJson(controlPath);
  if (!control?.token || !control?.instanceId ||
      JSON.stringify(control) !== JSON.stringify(active) ||
      expected && JSON.stringify(control) !== JSON.stringify(expected))
    throw Error("手机网关控制记录已改变，未停止其它实例");
  try {
    await fsp.writeFile(requestPath, JSON.stringify(control), { flag: "wx", mode: 0o600 });
  } catch (error) {
    if (error.code !== "EEXIST" || JSON.stringify(readJson(requestPath)) !== JSON.stringify(control))
      throw Error("手机网关停止请求已被其他实例占用");
  }
  const deadline = Date.now() + 15000;
  while (Date.now() < deadline) {
    if (JSON.stringify(readJson(controlPath)) !== JSON.stringify(control)) return state();
    await new Promise((resolve) => setTimeout(resolve, 100));
  }
  if (JSON.stringify(readJson(requestPath)) === JSON.stringify(control))
    await fsp.unlink(requestPath).catch(() => {});
  throw Error("手机网关未确认停止，未强行终止进程");
}
let pendingGatewayOperation = Promise.resolve();
function orderedGatewayOperation(operation) {
  const result = pendingGatewayOperation.then(operation);
  // Keep the queue usable after a failed start or stop; each caller still gets
  // its own rejection, and later actions see the latest gateway state.
  pendingGatewayOperation = result.catch(() => {});
  return result;
}
function install(electron) {
  if (profile !== "user" && profile !== "test") throw Error("Unknown isolated profile");
  const { ipcMain } = electron;
  const onlyLocal = (event) => { if (!localSender(event)) throw Error("手机网关仅能从本地设置页管理"); };
  ipcMain.handle("rea:mobile:status", async (event) => { onlyLocal(event); return state(); });
  ipcMain.handle("rea:mobile:start", async (event, input) => {
    onlyLocal(event);
    const network = input?.network;
    return orderedGatewayOperation(() => start(network));
  });
  ipcMain.handle("rea:mobile:stop", async (event) => {
    onlyLocal(event);
    return orderedGatewayOperation(() => stop());
  });
}

module.exports = { install };
