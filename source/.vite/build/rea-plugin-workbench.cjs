"use strict";
const fs = require("node:fs"), path = require("node:path"), os = require("node:os"), { createHash, randomUUID } = require("node:crypto"), { execFile } = require("node:child_process");
const { parse } = require("./rea-vendor-smol-toml.cjs");
const { createAppMcpRegistry } = require("./rea-mcp-config.cjs");
const { applyPluginConfiguration } = require("./rea-plugin-apply.cjs");
const { createPluginRuntimeCatalog } = require("./rea-plugin-runtime-catalog.cjs");
const { scanTomlDocument, rewriteServerFields } = require("./rea-plugin-toml-ranges.cjs");
const object = x => x != null && typeof x === "object" && !Array.isArray(x);
const sha = bytes => createHash("sha256").update(bytes).digest("hex");
const fail = (code, message) => Object.assign(Error(message), { code });
const q = value => JSON.stringify(String(value));
const validName = x => typeof x === "string" && x.length > 0 && x.length <= 200 && !/[\0\r\n]/.test(x);
function createPluginWorkbench({ home, nodeExecutable = process.execPath, bundleRoot = path.resolve(__dirname, "../../rea-capabilities") } = {}) {
  if (typeof home !== "string" || !path.isAbsolute(home)) throw Error("插件配置目录无效");
  const file = path.join(home, "config.toml"), manifestFile = path.join(home, "rea-cli-plugins-v1.json"), registry = createAppMcpRegistry({ home }), runtimeCatalog = createPluginRuntimeCatalog();
  function privateRead(filename, maximum = 2 * 1024 * 1024) {
    const stat = fs.lstatSync(filename, { throwIfNoEntry: false });
    if (!stat) return null;
    if (!stat.isFile() || stat.isSymbolicLink() || stat.size > maximum || typeof process.getuid === "function" && stat.uid !== process.getuid()) throw fail("PLUGIN_STORAGE", "插件配置文件类型或所有者无效");
    return fs.readFileSync(filename);
  }
  function config() { const bytes = privateRead(file), text = bytes?.toString() ?? ""; const value = text ? parse(text) : {}; return { text, value, revision: sha(text) }; }
  function stable(value) { return JSON.stringify(value, function (key, entry) { return object(entry) ? Object.fromEntries(Object.keys(entry).sort().map(name => [name, entry[name]])) : entry; }); }
  function mcpRevision(conf) { return sha(stable(conf.value.mcp_servers ?? {})); }
  let appliedMcpRevision = mcpRevision(config()), applying = false, applyStatus = { state: "idle" };
  function manifest() { const bytes = privateRead(manifestFile); if (!bytes) return { version: 1, items: [] }; const data = JSON.parse(bytes); if (data.version !== 1 || !Array.isArray(data.items) || data.items.length > 100) throw fail("PLUGIN_STORAGE", "CLI 配置目录无法读取"); return data; }
  function write(filename, text) {
    fs.mkdirSync(home, { recursive: true, mode: 0o700 });
    const root = fs.lstatSync(home); if (!root.isDirectory() || root.isSymbolicLink()) throw fail("PLUGIN_STORAGE", "插件目录类型无效");
    privateRead(filename); const temporary = filename + "." + randomUUID() + ".tmp";
    try { fs.writeFileSync(temporary, text, { mode: 0o600, flag: "wx" }); const fd = fs.openSync(temporary, "r"); try { fs.fsyncSync(fd); } finally { fs.closeSync(fd); } fs.renameSync(temporary, filename); }
    finally { try { fs.unlinkSync(temporary); } catch {} }
  }
  function executable(name) {
    const list = [path.join(home, "capability-tools/lark/node_modules/.bin", name), path.join(os.homedir(), ".npm-global/bin", name), ...String(process.env.PATH ?? "").split(path.delimiter).filter(Boolean).map(dir => path.join(dir, name))];
    return list.find(candidate => { try { fs.accessSync(candidate, fs.constants.X_OK); return fs.statSync(candidate).isFile(); } catch { return false; } }) ?? null;
  }
  function meta(name) {
    if (/lark|feishu|飞书/i.test(name)) return { displayName: "飞书 / Lark", icon: "lark", group: "办公协作" };
    if (/comein|同花顺|ifind|进门/i.test(name)) return { displayName: name, icon: "finance", group: "财经数据" };
    if (/wecom|企业微信/i.test(name)) return { displayName: "企业微信", icon: "wecom", group: "办公协作" };
    if (/dingtalk|钉钉/i.test(name)) return { displayName: "钉钉", icon: "dingtalk", group: "办公协作" };
    return { displayName: name, icon: "mcp", group: "其他工具" };
  }
  function cliItems(data, conf) {
    const registered = data.items.map(item => ({ ...item, installed: executableAt(item.command), configured: !!conf.value.mcp_servers?.[item.serverName], enabled: conf.value.mcp_servers?.[item.serverName]?.enabled !== false && !!conf.value.mcp_servers?.[item.serverName], kind: "cli", connected: null }));
    if (!registered.some(item => item.builtin === "lark")) {
      const command = executable("lark-cli"), existing = Object.entries(conf.value.mcp_servers ?? {}).find(([name, entry]) => /lark.*cli|feishu.*cli/i.test(name) || object(entry) && Array.isArray(entry.args) && entry.args.some(arg => typeof arg === "string" && /lark-cli/.test(arg)));
      registered.unshift({ id: "cli:lark", name: "飞书 / Lark", builtin: "lark", command, args: [], serverName: existing?.[0] ?? "chatnpd-lark-cli", installed: command != null, configured: !!existing, enabled: existing?.[1]?.enabled !== false && !!existing, kind: "cli", icon: "lark", group: "办公协作", connected: null });
    }
    return registered;
  }
  function executableAt(command) { try { if (!path.isAbsolute(command)) return false; fs.accessSync(command, fs.constants.X_OK); return fs.statSync(command).isFile(); } catch { return false; } }
  function cliEnvironment() {
    // Finder/Dock may omit Node from PATH. Add the bundled runtime as a
    // fallback, retaining the user's existing lookup order and other values.
    const env = { ...process.env }, directory = path.dirname(nodeExecutable);
    if (!String(env.PATH ?? "").split(path.delimiter).includes(directory))
      env.PATH = env.PATH ? env.PATH + path.delimiter + directory : directory;
    return env;
  }
  function rows() {
    const conf = config(), data = manifest(), clis = cliItems(data, conf), cliNames = new Set(clis.map(item => item.serverName));
    const mcps = registry.inventory().filter(item => !cliNames.has(item.name)).map(item => ({ ...item, ...meta(item.name), kind: "mcp", revision: conf.revision, description: item.transport === "stdio" ? "通过本机服务使用外部程序提供的工具。" : "通过远端服务使用外部程序提供的工具。" }));
    const live = runtimeCatalog.merge([...clis.map(({ command, args, ...item }) => ({ ...item, revision: conf.revision, displayName: item.name, description: item.builtin === "lark" ? "使用官方飞书CLI处理文档、表格、消息与日历。" : "使用已配置的本机CLI程序；每次调用核对参数。" })), ...mcps], conf.revision);
    return { revision: conf.revision, needsApply: mcpRevision(conf) !== appliedMcpRevision,
      appliedMcpRevision, applyStatus: { ...applyStatus }, ...live,
      groups: [{ id: "cli", label: "CLI 工具", count: live.items.filter(item => item.kind === "cli").length }, { id: "mcp", label: "MCP 服务", count: live.items.filter(item => item.kind === "mcp").length }] };
  }
  async function list(input) {
    const conf = config();
    await runtimeCatalog.refresh({ expectedRevision: conf.revision, readRevision: () => config().revision, force: input?.force === true });
    return rows();
  }
  function assertWritable(input) {
    if (typeof input?.id === "string" && input.id.startsWith("runtime-mcp:"))
      throw fail("PLUGIN_RUNTIME_READONLY", "此连接由本应用实际加载，请在原连接权限设置管理；不会写入同名配置");
  }
  async function apply(input) {
    if (applying) throw fail("PLUGIN_APPLY_BUSY", "插件更改正在应用，请稍候");
    const conf = config();
    if (input?.expectedRevision !== conf.revision) throw fail("PLUGIN_CHANGED", "插件配置已变化，请刷新后重新应用");
    const semanticRevision = mcpRevision(conf);
    if (semanticRevision === appliedMcpRevision) return { ...rows(), application: null };
    applying = true;
    applyStatus = { state: "applying" };
    try {
      const application = await applyPluginConfiguration({ expectedRevision: conf.revision, readRevision: () => config().revision });
      if (config().revision !== conf.revision) throw fail("PLUGIN_CHANGED", "插件配置已变化，请刷新后重新应用");
      appliedMcpRevision = semanticRevision;
      applyStatus = { state: "applied", ...application };
      return { ...rows(), application };
    } catch (error) {
      applyStatus = { state: "failed", ...(error.applyStatus ?? {}), errorCode: error.code ?? "PLUGIN_APPLY_FAILED" };
      throw error;
    } finally { applying = false; }
  }
  function get(id) {
    if (typeof id !== "string" || !id || id.length > 256) throw fail("PLUGIN_INPUT", "插件标识无效");
    const conf = config(), item = rows().items.find(item => item.id === id); if (!item) throw fail("PLUGIN_MISSING", "插件已不存在，请刷新列表");
    return { conf, item, cli: item.kind === "cli" ? cliItems(manifest(), conf).find(value => value.id === id) : null, serverName: item.kind === "cli" ? cliItems(manifest(), conf).find(value => value.id === id).serverName : item.name };
  }
  async function read(input) {
    await list();
    const { item, conf, cli, serverName } = get(input?.id), entry = conf.value.mcp_servers?.[serverName] ?? {};
    return { ...item, ...(cli ? { command: cli.command ?? "", args: cli.args ?? [], cwd: cli.cwd ?? os.homedir(), editable: cli.owned === true || !cli.configured } : {}), enabledTools: Array.isArray(entry.enabled_tools) ? entry.enabled_tools : null, disabledTools: Array.isArray(entry.disabled_tools) ? entry.disabled_tools : [], environmentNames: Object.keys(entry.env ?? {}), headerNames: Object.keys(entry.http_headers ?? {}), authorizationChecked: false };
  }
  function removeServerText(text, name) {
    // Only actual table headers own ranges. Bracket-looking lines inside
    // multiline strings or arrays are values, never configuration sections.
    const sections = scanTomlDocument(text).headers.map(header => ({ start: header.start,
      owner: header.path[0] === "mcp_servers" ? header.path[1] ?? null : null,
      direct: !header.array && header.path.length === 2 && header.path[0] === "mcp_servers" && header.path[1] === name }));
    if (!sections.some(section => section.owner === name && section.direct)) throw fail("PLUGIN_CONFIG", "此CLI连接没有独立配置表，请在MCP设置中删除；原配置保留");
    let next = text;
    for (let i = sections.length - 1; i >= 0; i--) if (sections[i].owner === name) {
      const start = sections[i].start, end = sections[i + 1]?.start ?? text.length;
      // Retain comments/blank lines before the next section, since they can
      // describe a user's unrelated connection rather than the removed CLI.
      const lines = (text.slice(start, end).match(/[^\n]*(?:\n|$)/g) ?? []).filter(Boolean);
      let trailing = 0;
      for (let j = lines.length - 1; j >= 0 && /^[ \t]*(?:#[^\r\n]*)?\r?\n?$/.test(lines[j]); j--) trailing += lines[j].length;
      next = next.slice(0, start) + next.slice(end - trailing);
    }
    if (Object.hasOwn(parse(next).mcp_servers ?? {}, name)) throw fail("PLUGIN_CONFIG", "CLI连接仍有其它定义，原配置保留");
    return next;
  }
  function writeConfigurationPair(edits, operation = "remove") {
    const root = fs.lstatSync(home);
    if (!root.isDirectory() || root.isSymbolicLink()) throw fail("PLUGIN_STORAGE", "插件目录类型无效");
    const journal = []; let preserveBackup = false;
    const matches = (filename, expected) => { const current = privateRead(filename); return current != null && expected != null ? current.equals(expected) : current === expected; };
    const verb = operation === "remove" ? "删除" : "保存";
    const checked = () => { for (const entry of journal) if (!matches(entry.filename, entry.committed ? entry.after : entry.before)) throw fail("PLUGIN_CHANGED", `插件配置在${verb}期间变化，未覆盖后续改动，请刷新检查`); };
    const stage = (filename, bytes) => {
      const temporary = filename + ".plugin-remove-" + randomUUID() + ".tmp";
      try {
        fs.writeFileSync(temporary, bytes, { mode: 0o600, flag: "wx" });
        const fd = fs.openSync(temporary, "r"); try { fs.fsyncSync(fd); } finally { fs.closeSync(fd); }
        return temporary;
      } catch (error) { try { fs.unlinkSync(temporary); } catch {} throw error; }
    };
    try {
      for (const edit of edits) {
        const entry = { ...edit, committed: false, temporary: null, backup: null };
        journal.push(entry);
        if (!matches(entry.filename, entry.before)) throw fail("PLUGIN_CHANGED", `插件配置在${verb}期间变化，请刷新后重试`);
        if (entry.readOnly) continue;
        entry.temporary = stage(entry.filename, entry.after);
        if (entry.before != null) entry.backup = stage(entry.filename, entry.before);
      }
      checked();
      for (const entry of journal) { checked(); if (entry.readOnly) continue; fs.renameSync(entry.temporary, entry.filename); entry.temporary = null; entry.committed = true; }
      checked();
    } catch (cause) {
      let rollbackFailed = false;
      for (const entry of [...journal].reverse()) if (entry.committed) {
        try {
          if (!matches(entry.filename, entry.after)) { preserveBackup = true; rollbackFailed = true; continue; }
          if (entry.before == null) fs.unlinkSync(entry.filename);
          else { fs.renameSync(entry.backup, entry.filename); entry.backup = null; }
          if (!matches(entry.filename, entry.before)) { preserveBackup = true; rollbackFailed = true; }
        } catch { preserveBackup = true; rollbackFailed = true; }
      }
      if (rollbackFailed) throw fail(operation === "remove" ? "PLUGIN_REMOVE_INCOMPLETE" : "PLUGIN_SAVE_INCOMPLETE", `${verb}未能完整确认，未覆盖后续配置，请刷新检查`);
      if (cause.code === "PLUGIN_CHANGED") throw cause;
      throw fail(operation === "remove" ? "PLUGIN_REMOVE_FAILED" : "PLUGIN_SAVE_FAILED", `CLI${verb}未能保存，原配置保持或已恢复，请重试`);
    } finally {
      for (const entry of journal) {
        if (entry.temporary) try { fs.unlinkSync(entry.temporary); } catch {}
        if (entry.backup && !preserveBackup) try { fs.unlinkSync(entry.backup); } catch {}
      }
    }
  }
  function writeCliConfiguration(conf, next, data, manifestBytes) {
    const configBytes = privateRead(file), before = Buffer.from(conf.text);
    if (configBytes != null && !configBytes.equals(before) || configBytes == null && before.length)
      throw fail("PLUGIN_CHANGED", "插件配置在读取期间变化，请刷新重试");
    // The tool connection and its CLI entry are one user-visible setting.
    // Stage both before committing; on failure only restore our own exact bytes.
    writeConfigurationPair([
      { filename: file, before: configBytes, after: Buffer.from(next) },
      { filename: manifestFile, before: manifestBytes, after: Buffer.from(JSON.stringify(data)) },
    ], "save");
  }
  function setEnabledText(text, name, enabled) {
    return rewriteServerFields(text, name, { enabled: String(enabled) });
  }
  function materialize() {
    const source = path.join(bundleRoot, "adapters/rea-capability-cli-mcp.cjs"), bytes = fs.readFileSync(source), directory = path.join(home, "capability-tools/cli"), target = path.join(directory, "rea-capability-cli-mcp.cjs");
    fs.mkdirSync(directory, { recursive: true, mode: 0o700 });
    const stat = fs.lstatSync(directory); if (!stat.isDirectory() || stat.isSymbolicLink()) throw fail("PLUGIN_STORAGE", "CLI 连接目录类型无效");
    const old = privateRead(target); if (!old || sha(old) !== sha(bytes)) write(target, bytes);
    return target;
  }
  function cliConfigText(conf, item, enabled) {
    const existing = conf.value.mcp_servers?.[item.serverName];
    if (existing && !item.owned) return setEnabledText(conf.text, item.serverName, enabled);
    const adapter = materialize(), block = `[mcp_servers.${q(item.serverName)}]\ncommand = ${q(nodeExecutable)}\nargs = [${[adapter, "--command", item.command, "--args-json", JSON.stringify(item.args ?? []), "--cwd", item.cwd ?? os.homedir()].map(q).join(", ")}]\nenabled = ${enabled}\n`;
    if (!existing) return conf.text + (conf.text.endsWith("\n") ? "\n" : "\n\n") + block;
    const replacements = { command: q(nodeExecutable), args: `[${[adapter, "--command", item.command, "--args-json", JSON.stringify(item.args ?? []), "--cwd", item.cwd ?? os.homedir()].map(q).join(", ")}]`, enabled: String(enabled) };
    return rewriteServerFields(conf.text, item.serverName, replacements);
  }
  function toggle(input) {
    assertWritable(input);
    if (typeof input?.enabled !== "boolean") throw fail("PLUGIN_INPUT", "插件开关值无效");
    const { conf, item, cli, serverName } = get(input.id);
    const manifestBytes = item.kind === "cli" ? privateRead(manifestFile) : null;
    const data = item.kind === "cli" ? manifest() : null;
    if (input.expectedRevision !== conf.revision) throw fail("PLUGIN_CHANGED", "插件配置已变化，请刷新后重试");
    if (item.kind === "cli" && input.enabled && (!cli.command || !executableAt(cli.command))) throw fail("CLI_MISSING", "CLI未安装或路径不可执行，请先配置程序");
    const next = item.kind === "cli" ? cliConfigText(conf, { ...cli, owned: cli.owned || !cli.configured }, input.enabled) : setEnabledText(conf.text, serverName, input.enabled);
    parse(next);
    if (config().revision !== conf.revision) throw fail("PLUGIN_CHANGED", "插件配置在保存期间变化，原文件保留");
    if (item.kind === "cli") {
      if (!data.items.some(entry => entry.id === cli.id)) data.items.push({ ...cli, owned: !cli.configured });
      writeCliConfiguration(conf, next, data, manifestBytes);
    } else {
      const before = privateRead(file);
      if (!before || !before.equals(Buffer.from(conf.text))) throw fail("PLUGIN_CHANGED", "插件配置在读取期间变化，请刷新重试");
      writeConfigurationPair([{ filename: file, before, after: Buffer.from(next) }], "save");
    }
    return rows();
  }
  function save(input) {
    assertWritable(input);
    if (!validName(input?.name) || typeof input.command !== "string" || !path.isAbsolute(input.command) || /[\0\r\n]/.test(input.command) || !Array.isArray(input.args ?? []) || (input.args ?? []).length > 64 || (input.args ?? []).some(arg => typeof arg !== "string" || /\0/.test(arg) || arg.length > 8192)) throw fail("CLI_INPUT", "请填写名称、完整程序路径和参数数组");
    if (input.enabled === true && !executableAt(input.command)) throw fail("CLI_MISSING", "CLI未安装或路径不可执行，请先配置程序");
    const conf = config(); if (input.expectedRevision !== conf.revision) throw fail("PLUGIN_CHANGED", "插件配置已变化，请刷新后重试");
    const manifestBytes = privateRead(manifestFile), data = manifest(), previous = input.id ? data.items.find(item => item.id === input.id) ?? (input.id === "cli:lark" ? cliItems(data, conf).find(item => item.id === input.id) : null) : null;
    if (input.id && !previous) throw fail("PLUGIN_CHANGED", "CLI连接已变化");
    if (previous?.configured && previous.owned !== true) throw fail("PLUGIN_CONFIG", "已有CLI连接由MCP设置管理，请在原连接设置编辑，原配置保持不变");
    if (input.cwd !== undefined && typeof input.cwd !== "string") throw fail("CLI_WORKSPACE", "工作目录须为目录路径文本");
    const cwd = input.cwd === undefined ? previous?.cwd ?? os.homedir() : input.cwd.trim() || os.homedir();
    if (!path.isAbsolute(cwd) || cwd.length > 8192 || /[\0\r\n]/.test(cwd)) throw fail("CLI_WORKSPACE", "工作目录须为完整目录路径，留空使用用户主目录");
    try { if (!fs.statSync(cwd).isDirectory()) throw Error(); } catch { throw fail("CLI_WORKSPACE", "CLI工作目录不存在或不可读取，请选择本机目录"); }
    const item = { id: previous?.id ?? `cli:${randomUUID()}`, name: input.name.trim(), command: input.command, args: input.args ?? [], cwd, serverName: previous?.serverName ?? `chatnpd-cli-${randomUUID()}`, ...(previous?.builtin ? { builtin: previous.builtin } : {}), owned: true, icon: previous?.icon ?? "cli", group: previous?.group ?? "其他工具" };
    const enabled = input.enabled === true, next = cliConfigText(conf, item, enabled); parse(next);
    if (config().revision !== conf.revision) throw fail("PLUGIN_CHANGED", "插件配置在保存期间变化");
    const index = data.items.findIndex(entry => entry.id === item.id); if (index < 0) data.items.push(item); else data.items[index] = item;
    writeCliConfiguration(conf, next, data, manifestBytes);
    return rows();
  }
  function remove(input) {
    assertWritable(input);
    if (typeof input?.id !== "string" || !input.id || input.id.length > 256) throw fail("PLUGIN_INPUT", "插件标识无效");
    const conf = config();
    if (input.expectedRevision !== conf.revision) throw fail("PLUGIN_CHANGED", "插件配置已变化，请刷新后重试");
    const manifestBytes = privateRead(manifestFile), data = manifest();
    if (!manifestBytes || !privateRead(manifestFile)?.equals(manifestBytes)) throw fail("PLUGIN_CHANGED", "CLI目录已变化，请刷新后重试");
    const entries = data.items.filter(item => item.id === input.id);
    if (entries.length !== 1 || entries[0].owned !== true) throw fail("PLUGIN_NOT_OWNED", "只能删除本应用创建的CLI配置；内置默认入口和外部连接保留");
    const item = entries[0];
    if (!validName(item.serverName)) throw fail("PLUGIN_CONFIG", "CLI连接名称无效，原配置保留");
    const configBytes = privateRead(file), before = Buffer.from(conf.text);
    if (configBytes != null && !configBytes.equals(before) || configBytes == null && before.length) throw fail("PLUGIN_CHANGED", "插件配置在读取期间变化，请刷新重试");
    const configured = Object.hasOwn(conf.value.mcp_servers ?? {}, item.serverName);
    const next = configured ? removeServerText(conf.text, item.serverName) : conf.text;
    const nextManifest = Buffer.from(JSON.stringify({ ...data, items: data.items.filter(entry => entry.id !== item.id) }));
    const edits = [];
    if (next !== conf.text) edits.push({ filename: file, before: configBytes, after: Buffer.from(next) });
    else edits.push({ filename: file, before: configBytes, readOnly: true });
    edits.push({ filename: manifestFile, before: manifestBytes, after: nextManifest });
    // Even an orphan-manifest removal checks the current configuration before
    // entering the staged write, so a changed server mapping is not ignored.
    if (config().revision !== conf.revision) throw fail("PLUGIN_CHANGED", "插件配置在删除期间变化，请刷新重试");
    writeConfigurationPair(edits);
    return { ...rows(), removedId: item.id, configurationRemoved: configured, entryRemoved: true };
  }
  function detect(input) {
    const { cli } = get(input?.id); if (!cli || !executableAt(cli.command)) return Promise.resolve({ installed: false, authChecked: false });
    return new Promise(resolve => execFile(cli.command, [...cli.args, "--version"], { cwd: cli.cwd ?? os.homedir(), env: cliEnvironment(), timeout: 6000, maxBuffer: 4096, windowsHide: true }, (error, stdout) => resolve({ installed: !error, version: !error ? stdout.trim().slice(0, 120) : null, authChecked: false })));
  }
  return { list, read, toggle, save, detect, remove, apply };
}
function installPluginWorkbench({ ipcMain, trusted, ...options }) {
  const service = createPluginWorkbench(options);
  for (const action of ["list", "read", "toggle", "save", "detect", "remove", "apply"]) ipcMain.handle(`rea:plugins:${action}`, (event, input) => { trusted(event); return service[action](input); });
  return service;
}
module.exports = { createPluginWorkbench, installPluginWorkbench };
