"use strict";
const fs = require("node:fs");
const path = require("node:path");
const os = require("node:os");
const { createHash, randomUUID } = require("node:crypto");
const { execFile } = require("node:child_process");
const { capabilityResourcePathAllowed } = require("./rea-capability-resource-path.cjs");
const { createAppMcpRegistry } = require("./rea-mcp-config.cjs");
const sha = data => createHash("sha256").update(data).digest("hex");
const quote = value => `'${String(value).replace(/'/g, `'\\''`)}'`;

function createCapabilityCatalog({ home, bundleRoot = path.resolve(__dirname, "../../rea-capabilities"), nodeExecutable = "node" }) {
  if (!path.isAbsolute(home)) throw Error("能力安装目录无效");
  const catalog = JSON.parse(fs.readFileSync(path.join(bundleRoot, "catalog.json"), "utf8"));
  if (catalog.version !== 1 || !Array.isArray(catalog.skills)) throw Error("能力目录无效");
  const byId = new Map(catalog.skills.map(skill => [skill.id, skill]));
  const skillRoot = path.join(home, "skills");
  const mcpRegistry = createAppMcpRegistry({ home });
  function skill(id) { const found = byId.get(id); if (!found || !/^[a-z0-9-]{1,63}$/.test(id)) throw Error("技能不存在"); return found; }
  function installed(id) { try { const stat = fs.lstatSync(path.join(skillRoot, id, "SKILL.md")); return stat.isFile() && !stat.isSymbolicLink(); } catch { return false; } }
  function installedResources(entry) {
    if (entry.localResourceStatus !== "complete") return null;
    const missing = entry.files.map(file => file.path).filter(relative => {
      try { const stat = fs.lstatSync(path.join(skillRoot, entry.id, relative)); return !stat.isFile() || stat.isSymbolicLink(); } catch { return true; }
    });
    return { complete: missing.length === 0, missing };
  }
  function larkPath() {
    const candidates = [path.join(home, "capability-tools/lark/node_modules/.bin/lark-cli"), path.join(os.homedir(), ".npm-global/bin/lark-cli"), ...String(process.env.PATH ?? "").split(path.delimiter).map(directory => path.join(directory, "lark-cli"))];
    return candidates.find(file => { try { fs.accessSync(file, fs.constants.X_OK); return fs.statSync(file).isFile(); } catch { return false; } }) ?? null;
  }
  function mcpInventory() {
    return mcpRegistry.inventory();
  }
  function pluginInventory() {
    const output = [], cache = path.join(home, "plugins/cache");
    const dirs = directory => { try { return fs.readdirSync(directory, { withFileTypes: true }).filter(entry => entry.isDirectory() && !entry.isSymbolicLink()).map(entry => entry.name); } catch { return []; } };
    for (const origin of dirs(cache)) for (const name of dirs(path.join(cache, origin))) {
      const versions = dirs(path.join(cache, origin, name));
      let count = 0;
      for (const version of versions) count = Math.max(count, dirs(path.join(cache, origin, name, version, "skills")).filter(id => fs.existsSync(path.join(cache, origin, name, version, "skills", id, "SKILL.md"))).length);
      const hasMcp = versions.some(version => fs.existsSync(path.join(cache,origin,name,version,".mcp.json")));
      const nativeTool = ["browser","chrome","computer-use","unified-computer-use","codex-app-tools","documents","spreadsheets","presentations"].includes(name);
      if (!hasMcp && !nativeTool) continue;
      output.push({ id: `plugin:${origin}:${name}`, kind: "plugin", name, description: hasMcp ? "本机 MCP 工具接口；连接和权限由原插件设置管理。" : "内置工具接口；可用能力由当前 ChatNPD 运行环境决定。", origin, resourcePresent:true, connected:null, transport:hasMcp?"mcp":"native" });
    }
    return output;
  }
  function mcpSpec(provider) {
    if (!["dingtalk", "wecom"].includes(provider)) throw Error("MCP 适配器不存在");
    if (typeof nodeExecutable !== "string" || !path.isAbsolute(nodeExecutable) || /[\0\r\n]/.test(nodeExecutable)) throw Error("请使用本应用完整的 Node 程序路径");
    try { if (!fs.statSync(nodeExecutable).isFile()) throw Error(); fs.accessSync(nodeExecutable, fs.constants.X_OK); }
    catch { throw Error("本应用的 Node 程序不可执行，无法预填 MCP"); }
    const env = provider === "dingtalk" ? { DINGTALK_APP_KEY: "", DINGTALK_APP_SECRET: "", DINGTALK_AGENT_ID: "" } : { WECOM_CORP_ID: "", WECOM_CORP_SECRET: "", WECOM_AGENT_ID: "" };
    // External Node cannot resolve an entry point inside Electron's ASAR.
    const name = "rea-capability-china-mcp.cjs", source = path.join(bundleRoot, "adapters", name), sourceStat = fs.lstatSync(source);
    if (!sourceStat.isFile() || sourceStat.isSymbolicLink() || sourceStat.size > 2 * 1024 * 1024) throw Error("MCP 适配器资源类型无效");
    const bytes = fs.readFileSync(source), sourceInAsar = !!process.versions?.electron && /(?:^|[\\/])[^\\/]+\.asar[\\/]/.test(source);
    // Electron synthesizes inode/mtime values for archive members. Their
    // integrity is bound to the bundled catalog digest and exact bytes.
    if (bytes.length > 2 * 1024 * 1024) throw Error("MCP 适配器资源过大");
    if (!sourceInAsar) {
      const sourceAfter = fs.lstatSync(source);
      if (!sourceAfter.isFile() || sourceAfter.isSymbolicLink() || sourceAfter.dev !== sourceStat.dev || sourceAfter.ino !== sourceStat.ino || sourceAfter.mtimeMs !== sourceStat.mtimeMs || sourceAfter.size !== bytes.length) throw Error("MCP 适配器资源已变化，请重试");
    }
    if (sha(bytes) !== catalog.adapters?.chinaMcp?.sha256) throw Error("MCP 适配器资源校验失败");
    const adapterDirectory = path.join(home, "capability-tools/mcp"), adapterPath = path.join(adapterDirectory, name);
    const uid = typeof process.getuid === "function" ? process.getuid() : null, directories = [];
    const owned = stat => uid == null || stat.uid === uid;
    const privateMode = stat => process.platform === "win32" || (stat.mode & 0o077) === 0;
    for (const directory of [home, path.join(home, "capability-tools"), adapterDirectory]) {
      let stat = fs.lstatSync(directory, { throwIfNoEntry: false });
      if (!stat) { try { fs.mkdirSync(directory, { mode: 0o700 }); } catch (error) { if (error.code !== "EEXIST") throw error; } stat = fs.lstatSync(directory); }
      if (!stat.isDirectory() || stat.isSymbolicLink() || !owned(stat) || !privateMode(stat)) throw Error("MCP 适配器目录类型、所有者或私有权限无效，原目录保留");
      directories.push({ path: directory, dev: stat.dev, ino: stat.ino });
    }
    const checkDirectories = () => {
      for (const directory of directories) {
        const stat = fs.lstatSync(directory.path);
        if (!stat.isDirectory() || stat.isSymbolicLink() || !owned(stat) || !privateMode(stat) || stat.dev !== directory.dev || stat.ino !== directory.ino) throw Error("MCP 适配器目录在保存期间变化，原内容保留");
      }
    };
    const checkFile = () => {
      checkDirectories();
      const stat = fs.lstatSync(adapterPath);
      if (!stat.isFile() || stat.isSymbolicLink() || !owned(stat) || !privateMode(stat) || stat.size !== bytes.length || stat.nlink !== 1) throw Error("已有 MCP 适配器类型、所有者或私有权限无效，原文件保留");
      const fd = fs.openSync(adapterPath, fs.constants.O_RDONLY | (fs.constants.O_NOFOLLOW ?? 0));
      try {
        const opened = fs.fstatSync(fd), copy = fs.readFileSync(fd), after = fs.lstatSync(adapterPath);
        if (opened.dev !== stat.dev || opened.ino !== stat.ino || after.dev !== opened.dev || after.ino !== opened.ino ||
            !after.isFile() || after.isSymbolicLink() || !owned(after) || !privateMode(after) || after.nlink !== 1 || after.size !== copy.length ||
            after.mtimeMs !== stat.mtimeMs || sha(copy) !== sha(bytes)) throw Error("已有同名 MCP 适配器不同或已变化，原文件保留");
      } finally { fs.closeSync(fd); }
      checkDirectories();
    };
    checkDirectories();
    if (fs.lstatSync(adapterPath, { throwIfNoEntry: false })) checkFile();
    else {
      let fd = null, created = null, written = null;
      try {
        fd = fs.openSync(adapterPath, fs.constants.O_WRONLY | fs.constants.O_CREAT | fs.constants.O_EXCL | (fs.constants.O_NOFOLLOW ?? 0), 0o600);
        created = fs.fstatSync(fd); fs.writeFileSync(fd, bytes); fs.fsyncSync(fd); written = fs.fstatSync(fd); fs.closeSync(fd); fd = null;
        checkFile();
      } catch (error) {
        if (fd != null) fs.closeSync(fd);
        if (created && written) try {
          checkDirectories(); const current = fs.lstatSync(adapterPath, { throwIfNoEntry: false });
          if (current?.isFile() && !current.isSymbolicLink() && current.dev === created.dev && current.ino === created.ino && owned(current) &&
              current.mode === written.mode && current.nlink === written.nlink && current.mtimeMs === written.mtimeMs && current.ctimeMs === written.ctimeMs &&
              sha(fs.readFileSync(adapterPath)) === sha(bytes)) fs.unlinkSync(adapterPath);
        } catch {}
        throw error;
      }
    }
    return { id: `chatnpd-${provider}`, name: provider === "dingtalk" ? "钉钉" : "企业微信", command: nodeExecutable, args: [adapterPath, "--provider", provider], env, enabled: false, configured: false, connected: false, credentialsRequired: Object.keys(env) };
  }
  function list() {
    const configured = mcpInventory();
    const connectors = [
      { id: "lark-cli", kind: "cli", name: "飞书 / Lark", description: "官方 CLI：文档、知识库、表格、OKR、通讯录、消息与会议。", installed: larkPath() != null, connected: null, dependency: "业务调用使用用户现有 CLI 授权；版本检测不读取身份或凭据。" },
      ...["dingtalk", "wecom"].map(provider => ({ id: provider, kind: "mcp", name: provider === "dingtalk" ? "钉钉" : "企业微信", description: "随包标准 stdio MCP：读取通讯录、查询部门、发送指定收件人的文本通知。", adapterPresent: true, configured: configured.some(item => item.name === `chatnpd-${provider}`), connected: null, dependency: "需要在原 MCP 设置填写企业自建应用凭据与 Agent ID；调用权限由平台决定。" })),
      { id: "comein", kind: "mcp", name: "进门 MCP", description: "使用已配置的进门 MCP 获取研报、纪要、云文档与财经数据。", configured: configured.some(item => /comein|进门/i.test(item.name)), connected: null, dependency: "需要用户已有 MCP 服务地址、密钥及相应权限。" },
    ];
    return { skills: catalog.skills.map(({ files, ...item }) => ({ ...item, installed: installed(item.id), fileCount: files.length, installedResources: installed(item.id) ? installedResources({ ...item, files }) : null })), plugins: pluginInventory(), connectors, configuredMcps: configured, counts: { bundledSkills: catalog.skills.length, localTemplates: catalog.skills.filter(item => !item.serviceDependent).length } };
  }
  function install(id) {
    const entry = skill(id), destination = path.join(skillRoot, id);
    if (fs.existsSync(destination)) { if (!installed(id)) throw Error("同名目录已存在且技能入口不可用，原内容保留"); return { id, installed: true, existingPreserved: true, needsRefresh: false, installedResources: installedResources(entry) }; }
    const rootStat = fs.lstatSync(skillRoot, { throwIfNoEntry: false }); if (rootStat?.isSymbolicLink()) throw Error("技能根目录为符号链接，已停止安装");
    fs.mkdirSync(skillRoot, { recursive: true, mode: 0o700 });
    const stage = path.join(skillRoot, `.rea-capability-${randomUUID()}`); fs.mkdirSync(stage, { mode: 0o700 });
    try {
      for (const file of entry.files) {
        if (!capabilityResourcePathAllowed(entry.id, file.path)) throw Error("技能资源路径无效");
        const source = path.join(bundleRoot, "skills", id, file.path), data = fs.readFileSync(source);
        if (fs.lstatSync(source).isSymbolicLink() || sha(data) !== file.sha256 || data.length !== file.bytes) throw Error("技能资源校验失败");
        const target = path.join(stage, file.path); fs.mkdirSync(path.dirname(target), { recursive: true, mode: 0o700 }); fs.writeFileSync(target, data, { flag: "wx", mode: 0o600 });
      }
      if (!fs.existsSync(path.join(stage, "SKILL.md"))) throw Error("技能入口缺失");
      if (fs.existsSync(destination)) throw Error("同名技能已出现，原目录保留");
      fs.renameSync(stage, destination);
      return { id, installed: true, existingPreserved: false, needsRefresh: true, installedResources: installedResources(entry) };
    } finally { if (fs.existsSync(stage)) fs.rmSync(stage, { recursive: true, force: true }); }
  }
  function read(id) { skill(id); return fs.readFileSync(path.join(bundleRoot, "skills", id, "SKILL.md"), "utf8"); }
  function plan({ id, action = "use" }) {
    if (id === "lark-cli") {
      const cli = larkPath() ?? path.join(home, "capability-tools/lark/node_modules/.bin/lark-cli");
      if (action === "install") return { prompt: `请通过原 exec_command 工具安装飞书官方 CLI 到 ChatNPD 私有目录，保留现有全局安装与授权。执行：\n${quote(nodeExecutable)} --version\nnpm install --prefix ${quote(path.join(home, "capability-tools/lark"))} --no-save @larksuite/cli@1.0.94\n${quote(cli)} --version\n核对安装结果，不自动登录或发送消息。`, requiresTool: "exec_command" };
      return { prompt: `请使用飞书官方 CLI 处理接下来的飞书任务。先通过原 exec_command 运行 ${quote(cli)} --help 和 ${quote(cli)} skills list，再按任务读取匹配的内嵌 skill。读取可用命令不需要重新登录；实际业务调用沿原工具审批与用户授权。`, requiresTool: "exec_command" };
    }
    if (byId.has(id)) {
      const entry = skill(id), resources = installedResources(entry);
      const resourceNote = resources && !resources.complete ? `现有同名技能缺少 ${resources.missing.length} 个本地资源（${resources.missing.slice(0, 3).join("、")}）。先说明具体缺口，保留用户现有内容；执行依赖这些资源的步骤前停止。` : "";
      return { prompt: `请使用 $${id} 技能。先读取 ${quote(path.join(skillRoot, id, "SKILL.md"))}，然后按我的具体需求处理。${resourceNote}${entry.serviceDependent ? `该技能需要：${entry.dependency}。若所需工具未连接，请说明缺口。` : ""}`, requiresTool: "exec_command" };
    }
    if (["dingtalk", "wecom", "comein"].includes(id)) return { prompt: `请使用已连接的${id === "dingtalk" ? "钉钉" : id === "wecom" ? "企业微信" : "进门"} MCP 处理我的任务。先确认实际可用工具和权限；不要把已配置状态当成连接成功。`, requiresTool: "mcp" };
    throw Error("能力不存在");
  }
  async function detectCli() {
    const executable = larkPath(); if (!executable) return { installed: false, connected: null };
    const env = Object.fromEntries(["PATH", "HOME", "TMPDIR", "LANG"].filter(key => process.env[key] != null).map(key => [key, process.env[key]]));
    return new Promise(resolve => { execFile(executable, ["--version"], { env, timeout: 6000, maxBuffer: 4096, windowsHide: true }, (error, stdout) => resolve({ installed: !error, version: !error ? stdout.trim().slice(0, 120) : null, connected: null, authChecked: false })); });
  }
  return { list, install, read, plan, mcpSpec, detectCli };
}
function installCapabilityCatalog({ ipcMain, home, trusted, bundleRoot, nodeExecutable }) {
  const catalog = createCapabilityCatalog({ home, bundleRoot, nodeExecutable });
  for (const [action, fn] of Object.entries({ list: () => catalog.list(), install: id => catalog.install(id), read: id => catalog.read(id), plan: input => catalog.plan(input), "mcp-spec": id => catalog.mcpSpec(id), "detect-cli": () => catalog.detectCli() })) ipcMain.handle(`rea:capability:${action}`, (event, input) => { trusted(event); return fn(input); });
  return catalog;
}
module.exports = { createCapabilityCatalog, installCapabilityCatalog };
