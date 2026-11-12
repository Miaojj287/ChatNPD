"use strict";

const fs = require("node:fs");
const path = require("node:path");
const { randomUUID } = require("node:crypto");
const { ownCleanup, isClosing } = require("./rea-native-lifetime.cjs");
const { createNetworkMeter } = require("./rea-task-network.cjs");
const URL = "chatnpd-task-manager://manager/";
const CHANNEL = "chatnpd:task-manager";
const BROWSER = "persist:codex-browser-app";
const safeNumber = value => Number.isFinite(value) && value >= 0 ? value : null;

function install(electron) {
  const { app, BrowserWindow, ipcMain, session, webContents, dialog, nativeTheme } = electron;
  // The original menu directly invokes this native implementation. Keep its
  // task rows and activation callback; the stock replacement has no native
  // worker inventory and must not overwrite the original runtime.
  if (typeof app.showTaskManager === "function") return;
  let window = null, closing = false, nativeSession = null;
  let activateBrowserContents = null;
  const identities = new Map(), terminating = new Set();
  const network = createNetworkMeter();
  app.commandLine.appendSwitch("enable-precise-memory-info");
  electron.protocol.registerSchemesAsPrivileged([{ scheme: "chatnpd-task-manager",
    privileges: { standard: true, secure: true, supportFetchAPI: true } }]);

  function contentsLabel(contents) {
    const url = contents.getURL(), title = contents.getTitle().trim();
    if (url.startsWith("app://")) {
      const route = new globalThis.URL(url).searchParams.get("initialRoute");
      if (route === "/avatar-overlay") return "ChatNPD Mini";
      if (route === "/spotlight") return "命令菜单";
      if (route?.startsWith("/hotkey-window")) return "弹出聊天：" + (title || "ChatNPD");
      return title && title !== "ChatGPT" ? title : "ChatNPD";
    }
    if (url.startsWith("chrome-extension://")) {
      const id = new globalThis.URL(url).hostname;
      return "扩展程序：" + (contents.session.extensions.getExtension(id)?.name || title || id);
    }
    if (/^https?:/.test(url)) return "标签页：" + (title || new globalThis.URL(url).hostname);
    if (url.startsWith("codex-sandbox:")) return "内嵌应用：" + (title || "ChatNPD");
    if (url.startsWith("chatnpd-extensions:")) return "扩展程序管理";
    if (url.startsWith("chatnpd-site-settings:")) return "网站设置";
    return title || "渲染器";
  }
  function captureIdentity(id, metric, target) {
    const signature = JSON.stringify([metric.pid, metric.creationTime, target?.contents?.getProcessId(), target?.worker?.versionId, target?.worker?.renderProcessId]);
    const old = identities.get(id);
    const binding = old?.signature === signature ? old : { token: randomUUID(), signature };
    Object.assign(binding, { pid: metric.pid, creationTime: metric.creationTime, target });
    identities.set(id, binding);
    return binding.token;
  }
  function list() {
    if (closing || isClosing()) return { tasks: [], sampledAt: Date.now() };
    const metrics = app.getAppMetrics(), byPid = new Map(metrics.map(m => [m.pid, m]));
    const allContents = webContents.getAllWebContents();
    network.sync(window?.isVisible() && !window.isMinimized() ? allContents.filter(c => !c.isDestroyed() &&
      c.session === session.fromPartition(BROWSER) && ["webview", "browserView"].includes(c.getType()) && /^https?:/.test(c.getURL())) : []);
    const tasks = [], represented = new Set(), currentIds = new Set();
    const add = (id, label, group, metric, target, canEnd, details = {}) => {
      currentIds.add(id); represented.add(metric.pid);
      const token = captureIdentity(id, metric, target);
      tasks.push({ id, token, label, group, pid: metric.pid, creationTime: metric.creationTime,
        cpu: safeNumber(metric.cpu?.percentCPUUsage), memory: safeNumber(metric.memory?.workingSetSize), network: null,
        canEnd, sharedProcess: 1, ...details });
    };
    for (const contents of allContents) {
      if (contents.isDestroyed() || contents === window?.webContents) continue;
      const pid = contents.getOSProcessId(), metric = byPid.get(pid), url = contents.getURL();
      if (!metric || !pid || contents.isCrashed()) continue;
      const type = contents.getType(), browser = contents.session === session.fromPartition(BROWSER);
      const extension = url.startsWith("chrome-extension://");
      const page = browser && ["webview", "browserView"].includes(type);
      const group = page || extension ? "tabs" : "browser";
      const label = page && !/^https?:|^chrome-extension:/.test(url) ? "标签页：" + (contents.getTitle() || "新标签页") : contentsLabel(contents);
      add("contents:" + contents.id, label, group, metric, { contents },
        ["webview", "browserView", "window", "backgroundPage"].includes(type) && metric.type === "Tab", {
          unresponsive: contents.__chatnpdTaskUnresponsive === true,
          network: page ? network.rate(contents) : null,
          icon: page ? "page" : extension ? "extension" : "app",
        });
    }
    const browserSession = session.fromPartition(BROWSER);
    const runningWorkers = typeof browserSession.serviceWorkers?.getAllRunning === "function"
      ? browserSession.serviceWorkers.getAllRunning() : {};
    for (const [version, worker] of Object.entries(runningWorkers)) {
      // ServiceWorkerInfo carries a Chromium process ID, not an OS PID.
      // A matching WebContents can establish the mapping; otherwise keep the
      // worker visible without inventing resource values or a killable PID.
      const matching = allContents.find(c => !c.isDestroyed() && c.getProcessId() === worker.renderProcessId);
      const metric = matching && byPid.get(matching.getOSProcessId());
      let name = worker.scriptUrl;
      try {
        const u = new globalThis.URL(name);
        name = u.protocol === "chrome-extension:" ? browserSession.extensions.getExtension(u.hostname)?.name ?? u.hostname : u.hostname;
      } catch { name = "后台任务"; }
      add("worker:" + version, "服务工作线程：" + name, "tabs", metric ?? { pid: null, creationTime: null },
        { worker: { versionId: Number(version), renderProcessId: worker.renderProcessId, session: browserSession, scriptUrl: worker.scriptUrl } },
        !!metric, { icon: "extension" });
    }
    const labels = { Browser: "浏览器", GPU: "GPU 进程", Utility: "实用工具", Zygote: "子进程管理", "Sandbox helper": "沙盒辅助进程", Tab: "渲染器" };
    for (const metric of metrics) {
      if (represented.has(metric.pid) || metric.pid === window?.webContents.getOSProcessId()) continue;
      const rawService = metric.name || metric.serviceName;
      const service = rawService === metric.type ? null : rawService;
      add("process:" + metric.pid + ":" + metric.creationTime,
        (labels[metric.type] || metric.type) + (service ? "：" + service : ""), "browser", metric, null,
        ["GPU", "Utility"].includes(metric.type) && metric.pid !== process.pid && safeNumber(metric.creationTime) != null,
        { icon: metric.type === "Browser" ? "app" : "process" });
    }
    const processCounts = new Map();
    for (const task of tasks) processCounts.set(task.pid, (processCounts.get(task.pid) ?? 0) + 1);
    for (const task of tasks) task.sharedProcess = task.pid == null ? 1 : processCounts.get(task.pid);
    for (const id of identities.keys()) if (!currentIds.has(id)) identities.delete(id);
    return { tasks, sampledAt: Date.now(), dark: nativeTheme.shouldUseDarkColors };
  }

  function validate(binding) {
    if (!binding) return false;
    const metric = app.getAppMetrics().find(m => m.pid === binding.pid && m.creationTime === binding.creationTime);
    if (!metric || binding.pid === process.pid || binding.pid === window?.webContents.getOSProcessId()) return false;
    const contents = binding.target?.contents;
    if (contents && (contents.isDestroyed() || contents.isCrashed() || contents.getOSProcessId() !== binding.pid)) return false;
    const worker = binding.target?.worker;
    if (worker) {
      const current = worker.session.serviceWorkers?.getAllRunning?.()[worker.versionId];
      if (!current || current.renderProcessId !== worker.renderProcessId || current.scriptUrl !== worker.scriptUrl) return false;
      const matching = webContents.getAllWebContents().find(c => !c.isDestroyed() && c.getProcessId() === current.renderProcessId);
      if (!matching || matching.getOSProcessId() !== binding.pid) return false;
    }
    return true;
  }
  async function end(selected) {
    if (!Array.isArray(selected) || !selected.length || selected.length > 100) throw Error("请选择要结束的任务");
    const snapshot = list(), tasks = [], pids = new Set();
    for (const choice of selected) {
      const task = snapshot.tasks.find(t => t.id === choice?.id && t.token === choice?.token);
      if (!task?.canEnd || !validate(identities.get(task.id))) throw Error("任务已变化，请重新选择");
      tasks.push(task); pids.add(task.pid);
    }
    if ([...pids].some(pid => terminating.has(pid))) throw Error("任务正在结束");
    const related = snapshot.tasks.filter(t => pids.has(t.pid));
    if (related.some(t => !tasks.some(s => s.id === t.id))) {
      const answer = await dialog.showMessageBox(window, { type: "question", title: "结束任务", message: "这些任务共用一个进程",
        detail: "结束所选任务也会影响：\n" + related.map(t => t.label).join("\n"), buttons: ["取消", "结束任务"], defaultId: 0, cancelId: 0, noLink: true });
      if (answer.response !== 1) return { canceled: true };
    }
    if (closing || isClosing() || !window || window.isDestroyed()) return { canceled: true };
    for (const task of tasks) if (identities.get(task.id)?.token !== task.token || !validate(identities.get(task.id))) throw Error("任务已变化，请重新选择");
    const ended = [];
    for (const task of tasks) {
      if (ended.includes(task.pid)) continue;
      const binding = identities.get(task.id);
      terminating.add(task.pid);
      try {
        const contents = binding.target?.contents;
        if (contents) contents.forcefullyCrashRenderer();
        else {
          // App metrics bind the PID and its start time to this application.
          // A stale row or a reused PID never authorizes a process signal.
          if (!validate(binding)) throw Error("进程已变化，请重新选择");
          process.kill(binding.pid, "SIGKILL");
        }
        ended.push(task.pid);
      } finally { terminating.delete(task.pid); }
    }
    return { ended };
  }
  async function activate(choice) {
    const task = list().tasks.find(t => t.id === choice?.id && t.token === choice?.token);
    const binding = task && identities.get(task.id), contents = binding?.target?.contents;
    if (!contents || !validate(binding)) return false;
    if (contents.session === session.fromPartition(BROWSER) && activateBrowserContents) {
      return activateBrowserContents(contents);
    }
    const host = contents.hostWebContents ?? contents, parent = BrowserWindow.fromWebContents(host);
    if (!parent || parent.isDestroyed()) return false;
    if (contents !== host) return false;
    if (parent.isMinimized()) parent.restore();
    parent.show(); parent.focus(); contents.focus(); return true;
  }
  function show() {
    if (closing || isClosing()) return false;
    if (window && !window.isDestroyed()) { window.showInactive(); return true; }
    window = new BrowserWindow({ title: "任务管理器", width: 640, height: 390, minWidth: 640, minHeight: 390,
      show: false, minimizable: true, maximizable: true, backgroundColor: nativeTheme.shouldUseDarkColors ? "#202124" : "#ffffff",
      webPreferences: { session: nativeSession, sandbox: true, contextIsolation: true, nodeIntegration: false,
        preload: path.join(__dirname, "rea-task-manager-preload.cjs") } });
    const own = window;
    own.setMenuBarVisibility(false);
    own.webContents.setWindowOpenHandler(() => ({ action: "deny" }));
    own.webContents.on("will-navigate", (event, to) => { if (to !== URL) event.preventDefault(); });
    own.once("ready-to-show", () => { if (!own.isDestroyed()) own.showInactive(); });
    own.once("closed", () => { if (window === own) window = null; identities.clear(); network.stop(); });
    own.on("minimize", () => network.stop());
    own.loadURL(URL).catch(() => { if (!own.isDestroyed()) own.destroy(); });
    return true;
  }
  app.showTaskManager = show;
  function installActivation(s) {
    if (s !== session.fromPartition(BROWSER)) return;
    s.setWebContentsActivationHandler = handler => { activateBrowserContents = handler; };
  }
  app.on("session-created", installActivation);
  app.on("web-contents-created", (_event, contents) => {
    contents.on("unresponsive", () => { contents.__chatnpdTaskUnresponsive = true; });
    contents.on("responsive", () => { contents.__chatnpdTaskUnresponsive = false; });
  });
  app.whenReady().then(() => {
    installActivation(session.fromPartition(BROWSER));
    nativeSession = session.fromPartition("persist:chatnpd-task-manager");
    nativeSession.setPermissionRequestHandler((_contents, _permission, callback) => callback(false));
    nativeSession.setPermissionCheckHandler(() => false);
    nativeSession.protocol.handle("chatnpd-task-manager", request => {
      const parsed = new globalThis.URL(request.url);
      const filename = new Map([["/", "index.html"], ["/manager.js", "manager.js"], ["/manager.css", "manager.css"]]).get(parsed.pathname);
      if (request.method !== "GET" || parsed.host !== "manager" || !filename) return new Response("Not found", { status: 404 });
      const type = filename.endsWith(".html") ? "text/html" : filename.endsWith(".css") ? "text/css" : "text/javascript";
      return new Response(fs.readFileSync(path.join(__dirname, "task-manager", filename)), { headers: {
        "content-type": type + ";charset=utf-8", "cache-control": "no-store",
        "content-security-policy": "default-src 'none';script-src 'self';style-src 'self';img-src data:;base-uri 'none';form-action 'none';frame-src 'none'" } });
    });
  });
  ipcMain.handle(CHANNEL, (event, request) => {
    if (!window || window.isDestroyed() || event.sender !== window.webContents || event.senderFrame !== event.sender.mainFrame ||
        event.senderFrame.url !== URL || closing || isClosing()) throw Error("Invalid task manager owner");
    if (request?.type === "list") return list();
    if (request?.type === "end") return end(request.tasks);
    if (request?.type === "activate") return activate(request.task);
    if (request?.type === "close") { window.close(); return true; }
    throw Error("Unknown task manager operation");
  });
  ownCleanup(() => {
    closing = true;
    if (window && !window.isDestroyed()) window.destroy(); window = null;
    identities.clear(); ipcMain.removeHandler(CHANNEL); nativeSession?.protocol.unhandle("chatnpd-task-manager");
    network.stop();
    app.off("session-created", installActivation); activateBrowserContents = null;
  });
}
module.exports = { install };
