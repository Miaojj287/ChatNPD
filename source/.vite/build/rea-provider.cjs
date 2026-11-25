"use strict";

/** Isolated provider settings for the extracted-client experiment. */
const { app, ipcMain, Menu, MenuItem, BrowserWindow } = require("electron");
const fs = require("node:fs");
const fsp = require("node:fs/promises");
const os = require("node:os");
const path = require("node:path");
const { randomUUID } = require("node:crypto");
const { parse: parseToml } = require("./rea-vendor-smol-toml.cjs");
const { gatewayBaseUrl, startGateway } = require("./rea-chat-gateway.cjs");
const { adapter: anthropicAdapter } = require("./rea-anthropic-gateway.cjs");
const { createWorkResearchBridge } = require("./rea-work-research.cjs");
const { modelReasoningFields } = require("./rea-model-reasoning.cjs");

const home = process.env.REA_PROVIDER_HOME;
if (!home || !path.isAbsolute(home) || home !== process.env.CODEX_HOME ||
    path.resolve(home) === path.join(os.homedir(), ".codex")) {
  throw new Error("Launch the isolated client with REA_PROVIDER_HOME=CODEX_HOME set to its private directory");
}
const paths = {
  config: path.join(home, "config.toml"),
  settings: path.join(home, "rea-provider.json"),
  secret: path.join(home, "rea-provider.key"),
  catalog: path.join(home, "rea-model-catalog.json"),
};
const saveJournal = path.join(home, ".rea-provider-save-journal");
const cleanedJournal = `${saveJournal}.cleaned`;
const journalTargets = {
  "config.toml.bak": `${paths.config}.bak`,
  "rea-provider.key": paths.secret,
  "rea-provider.json": paths.settings,
  "rea-model-catalog.json": paths.catalog,
  "config.toml": paths.config,
};
const modelTemplate = JSON.parse(fs.readFileSync(path.join(__dirname, "rea-model-template.json"), "utf8")).models[0];
const rootBegin = "# REA_LOCAL_MODEL_ROOT_BEGIN";
const rootEnd = "# REA_LOCAL_MODEL_ROOT_END";
const providerBegin = "# REA_LOCAL_MODEL_PROVIDER_BEGIN";
const providerEnd = "# REA_LOCAL_MODEL_PROVIDER_END";
const filterBegin = "# REA_LOCAL_MODEL_KEY_FILTER_BEGIN";
const filterEnd = "# REA_LOCAL_MODEL_KEY_FILTER_END";
const v2Begin = "# REA_LOCAL_MODEL_AGENT_V2_BEGIN";
const v2End = "# REA_LOCAL_MODEL_AGENT_V2_END";
const fileApprovalBegin = "# REA_LOCAL_MODEL_FILE_APPROVAL_BEGIN";
const fileApprovalEnd = "# REA_LOCAL_MODEL_FILE_APPROVAL_END";
let pendingRestart = false;
let saveInProgress = false;
let sharedProviderCatalog = null;
let workModelRouting = null;

function text(value, label, max = 120) {
  if (typeof value !== "string" || value.trim().length < 1 || value.length > max || /[\r\n\0]/.test(value)) {
    throw new Error(`${label} 不能为空，且不能包含换行`);
  }
  return value.trim();
}
function normalize(input) {
  if (!input || typeof input !== "object" || Array.isArray(input)) throw new Error("配置格式无效");
  const name = text(input.name, "供应商名称", 80);
  const model = text(input.model, "模型 ID", 120);
  const url = new URL(text(input.baseUrl, "Base URL", 500));
  if (!(["https:", "http:"].includes(url.protocol)) || url.username || url.password || url.search || url.hash) {
    throw new Error("Base URL 必须是无账号、查询参数和片段的 HTTP(S) 地址");
  }
  if (url.protocol === "http:" && !["localhost", "127.0.0.1", "[::1]"].includes(url.hostname)) {
    throw new Error("远端地址请使用 HTTPS；HTTP 仅允许本机");
  }
  if (!["responses", "openai-chat-completions", "anthropic-messages"].includes(input.wireApi)) {
    throw new Error("目前支持 Responses、Chat Completions 和 Anthropic Messages API");
  }
  if (input.wireApi !== "responses" &&
    url.href.replace(/\/+$/, "") === gatewayBaseUrl(home)) {
    throw new Error("上游地址不能指向本机模型转换服务自身");
  }
  if (input.apiKey !== undefined && (typeof input.apiKey !== "string" || input.apiKey.length > 8192 || /[\r\n\0]/.test(input.apiKey))) {
    throw new Error("API Key 格式无效");
  }
  const contextWindow = Number(input.contextWindow ?? 32768);
  if (!Number.isInteger(contextWindow) || contextWindow < 8192 || contextWindow > 2000000) {
    throw new Error("上下文窗口须为 8192–2000000 之间的整数");
  }
  const autoCompactTokenLimit = input.autoCompactTokenLimit ?? null;
  if (autoCompactTokenLimit !== null && (!Number.isSafeInteger(autoCompactTokenLimit) || autoCompactTokenLimit < 1024
    || autoCompactTokenLimit >= contextWindow || input.wireApi !== "responses")) throw new Error("Chat自动压缩阈值须使用Responses协议且小于上下文窗口；留空关闭");
  if (input.supportsImages !== undefined && typeof input.supportsImages !== "boolean") throw new Error("图像输入设置无效");
  if (input.supportsImageGeneration !== undefined && typeof input.supportsImageGeneration !== "boolean") throw new Error("图片生成设置无效");
  if (input.supportsImageGeneration === true && input.wireApi !== "responses") throw new Error("图片生成开关只适用于支持该工具的Responses服务");
  if (input.supportsBackgroundResponses !== undefined && typeof input.supportsBackgroundResponses !== "boolean") throw new Error("聊天后台任务设置无效");
  if (input.supportsBackgroundResponses === true && input.wireApi !== "responses") throw new Error("聊天后台任务只适用于支持状态读取的Responses服务");
  if (input.supportsFileEdits !== undefined && typeof input.supportsFileEdits !== "boolean") throw new Error("文件编辑设置无效");
  if (input.multiAgentV2 !== undefined && typeof input.multiAgentV2 !== "boolean") throw new Error("V2 子智能体设置无效");
  return { name, model, baseUrl: url.href.replace(/\/+$/, ""), wireApi: input.wireApi, contextWindow, autoCompactTokenLimit,
    supportsImages: input.supportsImages === true, supportsImageGeneration:input.supportsImageGeneration===true, supportsBackgroundResponses:input.supportsBackgroundResponses===true, supportsFileEdits: input.supportsFileEdits === true,
    multiAgentV2: input.multiAgentV2 === true };
}
function existingSecret() {
  try { return fs.readFileSync(paths.secret, "utf8").trim(); }
  catch (error) { if (error.code === "ENOENT") return ""; throw error; }
}
function secretForInput(data, input) {
  if (input.removeKey === true) return "";
  if (input.apiKey?.trim()) return input.apiKey.trim();
  try {
    const saved = normalize(JSON.parse(fs.readFileSync(paths.settings, "utf8")));
    return saved.baseUrl === data.baseUrl && saved.wireApi === data.wireApi
      ? existingSecret() : "";
  } catch (error) {
    if (error.code === "ENOENT") return "";
    throw error;
  }
}
function loadSettings() {
  try {
    const parsed = JSON.parse(fs.readFileSync(paths.settings, "utf8"));
    return { ...normalize(parsed), hasApiKey: Boolean(existingSecret()) };
  } catch (error) {
    if (error.code === "ENOENT") return { name: "", model: "", baseUrl: "", wireApi: "responses", contextWindow: 32768, autoCompactTokenLimit: null,
      supportsImages: false, supportsFileEdits: false, multiAgentV2: false, hasApiKey: false };
    throw error;
  }
}
function loadCatalogDefaultSettings() {
  // Listing the Chat catalogue needs only presence metadata. Resolve a real
  // key through existingSecret only when that default connection is selected.
  try {
    const parsed = normalize(JSON.parse(fs.readFileSync(paths.settings, "utf8")));
    const key = fs.lstatSync(paths.secret, { throwIfNoEntry: false });
    if (key && (!key.isFile() || key.isSymbolicLink() || key.uid !== process.getuid() || key.mode & 0o077)) throw Error("默认模型密钥文件身份无效");
    return { ...parsed, hasApiKey: !!key?.size };
  } catch (error) {
    if (error.code === "ENOENT") return { name: "", model: "", baseUrl: "", wireApi: "responses", hasApiKey: false };
    throw error;
  }
}
function stripManaged(config, begin, end) {
  const startLines = [...config.matchAll(new RegExp(`^${begin}\\r?$`, "gm"))];
  const endLines = [...config.matchAll(new RegExp(`^${end}\\r?$`, "gm"))];
  if (!config.includes(begin) && !config.includes(end)) return config;
  if (startLines.length !== 1 || endLines.length !== 1 ||
      config.indexOf(begin) !== startLines[0].index || config.indexOf(end) !== endLines[0].index ||
      endLines[0].index < startLines[0].index) {
    throw new Error("现有模型配置标记不完整或位置无效，已停止写入");
  }
  let after = endLines[0].index + endLines[0][0].length;
  if (config.slice(after, after + 2) === "\r\n") after += 2;
  else if (config[after] === "\n") after += 1;
  return config.slice(0, startLines[0].index) + config.slice(after);
}
function addShellKeyFilter(config) {
  let parsed;
  try { parsed = parseToml(config); }
  catch (error) { throw new Error(`现有 Codex 配置无法解析：${error.message}`); }
  const policy = parsed.shell_environment_policy;
  if (policy != null && (typeof policy !== "object" || Array.isArray(policy))) {
    throw new Error("现有命令环境策略格式无效");
  }
  if (Object.keys(policy?.set ?? {}).some((key) => key.toLowerCase() === "rea_model_api_key")) {
    throw new Error("现有命令环境策略会把模型密钥重新注入本地命令，已停止写入");
  }
  if (policy?.exclude != null || policy?.include_only != null) {
    throw new Error("现有命令环境策略使用旧式过滤数组，请先改用 filters 表再保存模型连接");
  }
  const filters = policy?.filters;
  if (filters != null) {
    const existing = Object.entries(filters).find(([key]) => key.toLowerCase() === "rea_model_api_key");
    if (existing) {
      if (existing[1] !== "exclude") throw new Error("现有命令环境策略未排除模型密钥，已停止写入");
      return { config, extra: "" };
    }
    const headers = [...config.matchAll(/^[ \t]*\[shell_environment_policy\.filters\][ \t]*(?:#.*)?$/gm)];
    if (headers.length !== 1) throw new Error("无法安全定位现有命令环境过滤表，已停止写入");
    const insertAt = headers[0].index + headers[0][0].length;
    const addition = `\n${filterBegin}\n"REA_MODEL_API_KEY" = "exclude"\n${filterEnd}`;
    return { config: config.slice(0, insertAt) + addition + config.slice(insertAt), extra: "" };
  }
  return {
    config,
    extra: [filterBegin, "[shell_environment_policy.filters]", '"REA_MODEL_API_KEY" = "exclude"', filterEnd].join("\n"),
  };
}
function addV2AgentFlags(config, enabled) {
  let parsed;
  try { parsed = parseToml(config); }
  catch (error) { throw new Error(`现有 Codex 配置无法解析：${error.message}`); }
  const features = parsed.features;
  if (features != null && (typeof features !== "object" || Array.isArray(features))) {
    throw new Error("现有功能开关配置格式无效");
  }
  if (!enabled) {
    if (features?.multi_agent_v2 === true) {
      throw new Error("现有配置在模型连接之外启用了 V2 子智能体，无法在此关闭");
    }
    return { config, extra: "" };
  }
  if (features?.multi_agent === false || features?.multi_agent_v2 === false) {
    throw new Error("现有配置明确禁用了多智能体或 V2 子智能体，已停止写入");
  }
  const missing = [
    ...(features?.multi_agent === true ? [] : ["multi_agent = true"]),
    ...(features?.multi_agent_v2 === true ? [] : ["multi_agent_v2 = true"]),
  ];
  if (missing.length === 0) return { config, extra: "" };
  const headers = [...config.matchAll(/^[ \t]*\[features\][ \t]*(?:#.*)?$/gm)];
  if (features != null) {
    if (headers.length !== 1) throw new Error("无法安全定位现有功能开关表，已停止写入");
    const insertAt = headers[0].index + headers[0][0].length;
    const addition = `\n${v2Begin}\n${missing.join("\n")}\n${v2End}`;
    return { config: config.slice(0, insertAt) + addition + config.slice(insertAt), extra: "" };
  }
  return { config, extra: [v2Begin, "[features]", ...missing, v2End].join("\n") };
}
function fileApprovalPolicy(config, enabled) {
  if (!enabled) return "";
  let parsed;
  try { parsed = parseToml(config); }
  catch (error) { throw new Error(`现有 Codex 配置无法解析：${error.message}`); }
  const approval = parsed.approval_policy;
  const sandbox = parsed.sandbox_mode;
  if (approval != null && approval !== "on-request") {
    throw new Error("现有审批策略不允许直接申请文件变更批准；请先调整配置");
  }
  if (sandbox != null && sandbox !== "read-only" && sandbox !== "workspace-write") {
    throw new Error("现有沙盒策略无法安全申请文件变更批准；请先调整配置");
  }
  // A single explicit setting already selects the original client's custom
  // agent mode. Its missing half defaults to read-only or on-request.
  return approval != null || sandbox != null ? "" : [
    fileApprovalBegin,
    'approval_policy = "on-request"',
    'sandbox_mode = "workspace-write"',
    fileApprovalEnd,
  ].join("\n");
}
function configToml(data, hasApiKey, previous = "") {
  const q = (value) => JSON.stringify(value);
  const unmanaged = stripManaged(stripManaged(stripManaged(stripManaged(stripManaged(previous,
    rootBegin, rootEnd), providerBegin, providerEnd), filterBegin, filterEnd), v2Begin, v2End),
    fileApprovalBegin, fileApprovalEnd).trim();
  const filtered = addShellKeyFilter(unmanaged);
  const agents = addV2AgentFlags(filtered.config, data.multiAgentV2 === true);
  const approvalSection = fileApprovalPolicy(agents.config, data.supportsFileEdits === true);
  let other = agents.config;
  const firstTable = other.search(/^\s*\[[^\]]+\]/m);
  const rootSection = firstTable < 0 ? other : other.slice(0, firstTable);
  if (/^\s*(?:model|model_provider|model_catalog_json)\s*=/m.test(rootSection) || /^\s*\[model_providers\.rea_custom\]/m.test(other)) {
    throw new Error("现有配置已定义模型或 rea_custom，已停止写入以避免覆盖");
  }
  const root = [
    rootBegin,
    `model = ${q(sharedProviderCatalog?.workModels().find(row => JSON.stringify(row.selection) === JSON.stringify(sharedProviderCatalog.publicSnapshot().defaultSelection))?.workModelId ?? data.model)}`,
    'model_provider = "rea_custom"',
    `model_catalog_json = ${q(paths.catalog)}`,
    rootEnd,
  ].join("\n");
  const provider = [
    providerBegin,
    "[model_providers.rea_custom]",
    `name = ${q(data.name)}`,
    `base_url = ${q(gatewayBaseUrl(home))}`,
    'wire_api = "responses"',
    "requires_openai_auth = false",
    "supports_websockets = false",
    // The local gateway already classifies provider timeouts; fewer identical
    // reconnects keep a stalled model from waiting several minutes per attempt.
    "request_max_retries = 1",
    "stream_max_retries = 2",
    'env_key = "REA_MODEL_API_KEY"',
    providerEnd,
  ].join("\n");
  const result = `${root}\n${approvalSection ? `\n${approvalSection}\n` : ""}\n${other ? `${other}\n\n` : ""}${provider}\n${filtered.extra ? `\n${filtered.extra}\n` : ""}${agents.extra ? `\n${agents.extra}\n` : ""}`;
  let resolved;
  try { resolved = parseToml(result); }
  catch (error) { throw new Error(`生成的 Codex 配置无法解析：${error.message}`); }
  if (!Object.entries(resolved.shell_environment_policy?.filters ?? {}).some(([key, value]) =>
    key.toLowerCase() === "rea_model_api_key" && value === "exclude")) {
    throw new Error("生成的配置未阻止模型密钥进入本地命令");
  }
  if (data.multiAgentV2 === true && (resolved.features?.multi_agent !== true ||
    resolved.features?.multi_agent_v2 !== true)) {
    throw new Error("生成的配置未启用 V2 子智能体");
  }
  if (data.supportsFileEdits === true &&
    (resolved.approval_policy !== "on-request" ||
      !["read-only", "workspace-write"].includes(resolved.sandbox_mode ?? "read-only"))) {
    throw new Error("生成的配置未启用文件变更审批");
  }
  return result;
}
// Current bundled Native CLI supports explicit ModelInfo auto-compaction
// limits. Its effective-context default is 95 (model_info_from_slug at
// 0x107fc8600). Preserve declared capacity and keep Native compaction enabled;
// compatible transports use that effective capacity as the explicit trigger.
function projectNativeCompactionCatalog(raw, rows) {
  const value = JSON.parse(raw);
  if (!Array.isArray(value.models) || !Array.isArray(rows)) throw Error("原生工作模型目录无法核对");
  const bySlug = new Map(rows.map(row => [row.workModelId, row])); let changed = false;
  for (const model of value.models) {
    const row = bySlug.get(model.slug);
    if (!row || !["openai-chat-completions", "anthropic-messages"].includes(row.wireApi)) continue;
    const window = model.context_window, percent = model.effective_context_window_percent ?? 95;
    if (!Number.isSafeInteger(window) || window < 8192 || window > 2000000 ||
        row.contextWindow != null && row.contextWindow !== window ||
        !Number.isSafeInteger(percent) || percent < 1 || percent > 100)
      throw Error("原生工作模型的有效上下文窗口无法核对");
    const effectiveLimit = Math.floor(window * percent / 100), configured = row.autoCompactTokenLimit ?? null;
    if (!Number.isSafeInteger(effectiveLimit) || effectiveLimit < 1024 || effectiveLimit > window)
      throw Error("原生工作模型的压缩阈值无法核对");
    // Public model settings allow configured auto-compaction only for Responses
    // or Anthropic. Responses stays on its original path above; do not carry
    // an invalid CC setting into the Native catalog or silently clamp a limit.
    if (configured != null && (row.wireApi !== "anthropic-messages" || !Number.isSafeInteger(configured) ||
        configured < 1024 || configured >= window || configured > effectiveLimit))
      throw Error("原生工作模型的显式压缩阈值与协议或有效窗口冲突");
    const original = model.auto_compact_token_limit;
    if (original != null) {
      if (!Number.isSafeInteger(original) || original < 1024 || original > effectiveLimit)
        throw Error("原生工作模型的已有压缩阈值与有效窗口冲突");
      continue;
    }
    model.auto_compact_token_limit = configured ?? effectiveLimit; changed = true;
  }
  return changed ? JSON.stringify(value, null, 2) + "\n" : raw;
}
function nativeWorkCatalogJSON() {
  return projectNativeCompactionCatalog(sharedProviderCatalog.workCatalogJSON(), sharedProviderCatalog.workModels());
}
function modelCatalog(data) {
  if (sharedProviderCatalog) return nativeWorkCatalogJSON();
  const model = { ...modelTemplate, ...modelReasoningFields(data.model),
    slug: data.model,
    display_name: data.model,
    context_window: data.contextWindow,
    max_context_window: data.contextWindow,
    input_modalities: data.supportsImages ? ["text", "image"] : ["text"],
    apply_patch_tool_type: data.supportsFileEdits ? "freeform" : null,
    multi_agent_version: data.multiAgentV2 ? "v2" : null,
  };
  return projectNativeCompactionCatalog(JSON.stringify({ models: [model] }, null, 2) + "\n",
    [{ workModelId: data.model, wireApi: data.wireApi, contextWindow: data.contextWindow, autoCompactTokenLimit: data.autoCompactTokenLimit ?? null }]);
}
async function atomicWrite(destination, contents) {
  const temporary = `${destination}.tmp-${randomUUID()}`;
  try {
    await fsp.writeFile(temporary, contents, { encoding: "utf8", mode: 0o600, flag: "wx" });
    await fsp.rename(temporary, destination);
    await fsp.chmod(destination, 0o600);
  } finally {
    await fsp.rm(temporary, { force: true });
  }
}
async function savedFileSnapshot(destination) {
  try { return await fsp.readFile(destination); }
  catch (error) { if (error.code === "ENOENT") return null; throw error; }
}
function privateJournalFile(name) {
  const file = path.join(saveJournal, name);
  const info = fs.lstatSync(file, { throwIfNoEntry: false });
  if (info && (!info.isFile() || info.uid !== process.getuid() || (info.mode & 0o077)))
    throw new Error("模型配置恢复记录的权限或类型无效");
  return info ? file : null;
}
function atomicWriteSync(destination, contents) {
  const temporary = `${destination}.tmp-${randomUUID()}`;
  try {
    fs.writeFileSync(temporary, contents, { mode: 0o600, flag: "wx" });
    fs.renameSync(temporary, destination);
    fs.chmodSync(destination, 0o600);
  } finally { fs.rmSync(temporary, { force: true }); }
}
function recoverSaveJournal() {
  const cleaned = fs.lstatSync(cleanedJournal, { throwIfNoEntry: false });
  if (cleaned) {
    if (!cleaned.isDirectory() || cleaned.uid !== process.getuid() || (cleaned.mode & 0o077))
      throw new Error("已提交的模型配置恢复目录权限或类型无效");
    fs.rmSync(cleanedJournal, { recursive: true, force: true });
  }
  const info = fs.lstatSync(saveJournal, { throwIfNoEntry: false });
  if (!info) return;
  if (!info.isDirectory() || info.uid !== process.getuid() || (info.mode & 0o077))
    throw new Error("模型配置恢复目录的权限或类型无效");
  const ready = privateJournalFile("ready.json");
  if (!ready) { fs.rmSync(saveJournal, { recursive: true, force: true }); return; }
  const manifest = JSON.parse(fs.readFileSync(ready, "utf8"));
  if (manifest.version !== 1 || !manifest.present ||
      Object.keys(manifest.present).sort().join("\0") !== Object.keys(journalTargets).sort().join("\0") ||
      Object.values(manifest.present).some(value => typeof value !== "boolean"))
    throw new Error("模型配置恢复记录格式无效");
  if (privateJournalFile("committed")) {
    fs.renameSync(saveJournal, cleanedJournal);
    fs.rmSync(cleanedJournal, { recursive: true, force: true });
    return;
  }
  for (const [name, destination] of Object.entries(journalTargets).reverse()) {
    if (manifest.present[name]) {
      const backup = privateJournalFile(name);
      if (!backup) throw new Error(`模型配置恢复记录缺失：${name}`);
      atomicWriteSync(destination, fs.readFileSync(backup));
    } else fs.rmSync(destination, { force: true });
  }
  fs.rmSync(saveJournal, { recursive: true, force: true });
}
async function saveOne(input) {
  const data = normalize(input);
  await fsp.mkdir(home, { recursive: true, mode: 0o700 });
  let previousConfig = null;
  try { previousConfig = await fsp.readFile(paths.config, "utf8"); }
  catch (error) { if (error.code !== "ENOENT") throw error; }
  const key = secretForInput(data, input);
  const mergedConfig = configToml(data, Boolean(key), previousConfig ?? "");
  const writes = [
    ...(previousConfig == null ? [] : [{ destination: `${paths.config}.bak`, contents: previousConfig }]),
    { destination: paths.secret, contents: key || null },
    { destination: paths.settings, contents: JSON.stringify(data, null, 2) + "\n" },
    { destination: paths.catalog, contents: modelCatalog(data) },
    { destination: paths.config, contents: mergedConfig },
  ];
  const before = new Map();
  for (const destination of Object.values(journalTargets))
    before.set(destination, await savedFileSnapshot(destination));
  await fsp.mkdir(saveJournal, { mode: 0o700 });
  try {
    const present = {};
    for (const [name, destination] of Object.entries(journalTargets)) {
      const contents = before.get(destination);
      present[name] = contents != null;
      if (contents != null) await fsp.writeFile(path.join(saveJournal, name), contents,
        { mode: 0o600, flag: "wx" });
    }
    await atomicWrite(path.join(saveJournal, "ready.json"),
      JSON.stringify({ version: 1, present }) + "\n");
  } catch (error) {
    await fsp.rm(saveJournal, { recursive: true, force: true });
    throw error;
  }
  const attempted = [];
  try {
    for (const { destination, contents } of writes) {
      attempted.push(destination);
      if (contents == null) await fsp.rm(destination, { force: true });
      else await atomicWrite(destination, contents);
    }
    await atomicWrite(path.join(saveJournal, "committed"), "1\n");
  } catch (error) {
    const recoveryErrors = [];
    for (const destination of attempted.reverse()) {
      try {
        const original = before.get(destination);
        if (original == null) await fsp.rm(destination, { force: true });
        else await atomicWrite(destination, original);
      } catch (recoveryError) { recoveryErrors.push(recoveryError); }
    }
    if (recoveryErrors.length) throw new AggregateError([error, ...recoveryErrors],
      "模型配置保存失败，且旧配置未能完全恢复");
    await fsp.rm(path.join(saveJournal, "ready.json"), { force: true });
    await fsp.rm(saveJournal, { recursive: true, force: true });
    throw error;
  }
  if (data.wireApi === "responses" && key) process.env.REA_MODEL_API_KEY = key;
  else delete process.env.REA_MODEL_API_KEY;
  return { ...data, hasApiKey: Boolean(key) };
}
async function save(input) {
  if (saveInProgress) throw new Error("模型配置正在保存");
  saveInProgress = true;
  try {
    recoverSaveJournal();
    const saved = await saveOne(input);
    require("./rea-work-engine-reload.cjs").catalogWritten(paths.catalog);
    return saved;
  } finally { saveInProgress = false; }
}
async function test(input) {
  const data = normalize(input);
  const key = secretForInput(data, input);
  const endpoint = `${data.baseUrl}/${data.wireApi === "responses" ? "responses"
    : data.wireApi === "openai-chat-completions" ? "chat/completions" : "messages"}`;
  const controller = new AbortController();
  const timeout = setTimeout(() => controller.abort(), 12000);
  try {
    const response = await fetch(endpoint, {
      method: "POST",
      headers: { "content-type": "application/json",
        ...(data.wireApi === "anthropic-messages"
          ? { "anthropic-version": "2023-06-01", ...(key ? { "x-api-key": key } : {}) }
          : key ? { authorization: `Bearer ${key}` } : {}) },
      body: JSON.stringify(data.wireApi === "responses"
        ? { model: data.model, input: "Reply with OK.", max_output_tokens: 16, stream: true }
        : data.wireApi === "openai-chat-completions"
          ? { model: data.model, messages: [{ role: "user", content: "Reply with OK." }],
            max_completion_tokens: 16, stream: true }
          : { model: data.model, messages: [{ role: "user", content: "Reply with OK." }],
            max_tokens: 16, stream: true }),
      signal: controller.signal,
      redirect: "error",
    });
    if (!response.ok) return { success: false, message: `HTTP ${response.status} ${response.statusText}`.trim() };
    if (!response.headers.get("content-type")?.includes("text/event-stream") || !response.body) {
      return { success: false, message: "端点未返回 SSE 流" };
    }
    let streamed = "";
    for await (const chunk of response.body) {
      streamed += Buffer.from(chunk).toString("utf8");
      if (streamed.length > 1024 * 1024) return { success: false, message: "测试响应过大" };
    }
    const events = streamed.split(/\r?\n\r?\n/);
    const completed = data.wireApi === "responses"
      ? events.some((event) => {
        if (event.match(/^event:\s*(\S+)/m)?.[1] !== "response.completed") return false;
        try { return JSON.parse(event.match(/^data:\s*(.+)$/m)?.[1] ?? "null")?.response?.status === "completed"; }
        catch { return false; }
      })
      : data.wireApi === "openai-chat-completions" ? events.some((event) => {
        try { return JSON.parse(event.match(/^data:\s*(.+)$/m)?.[1] ?? "null")
          ?.choices?.some((choice) => choice.finish_reason != null); }
        catch { return false; }
      }) && events.some((event) => /^data:\s*\[DONE\]/m.test(event))
        : events.some((event) => {
          if (event.match(/^event:\s*(\S+)/m)?.[1] !== "message_delta") return false;
          try { return ["end_turn", "stop_sequence"].includes(
            JSON.parse(event.match(/^data:\s*(.+)$/m)?.[1] ?? "null")?.delta?.stop_reason); }
          catch { return false; }
        }) && events.some((event) => /^event:\s*message_stop/m.test(event));
    return completed ? { success: true, message: data.wireApi === "responses"
      ? "Responses 流式连接成功" : data.wireApi === "openai-chat-completions"
        ? "Chat Completions 流式连接成功" : "Anthropic Messages 流式连接成功" }
      : { success: false, message: "流已结束，但没有收到完成事件" };
  } catch (error) {
    return { success: false, message: error.name === "AbortError" ? "连接超时" : "无法连接到模型端点" };
  } finally { clearTimeout(timeout); }
}
function packagedIndexRoute(url) {
  if (url?.pathname !== "/index.html") return false;
  if (!url.search) return true;
  if (url.searchParams.size !== 1 || !url.searchParams.has("initialRoute")) return false;
  const route = url.searchParams.get("initialRoute");
  return route.length > 0 && route.length <= 2048 && route.startsWith("/") &&
    !route.startsWith("//") && !/[\r\n\0\\]/.test(route);
}
function trusted(event) {
  const frame = event.senderFrame;
  let url;
  try { url = new URL(frame?.url); } catch { /* Not a valid app URL. */ }
  const isApplicationPage = url?.protocol === "app:" && url.host === "-" && !url.port &&
    !url.username && !url.password && !url.hash &&
    (packagedIndexRoute(url) ||
      (url.pathname === "/login" && url.search === "?reaSettings=1"));
  if (!frame || frame !== event.sender.mainFrame || !isApplicationPage) {
    throw new Error("拒绝非应用主窗口的模型配置请求");
  }
}
function openSettings() {
  return require("./rea-provider-window-owner.cjs").openExistingModelSettings();
}
function installMenuEntry(menu) {
  const first = menu?.items?.[0];
  if (!first?.submenu || first.submenu.items.some((item) => item.id === "rea-model-settings")) return;
  for (const item of first.submenu.items) {
    if (/^(?:log\s*out|sign\s*out|logout|退出登录)$/i.test(item.label.trim())) item.visible = false;
  }
  first.submenu.append(require("./rea-provider-window-owner.cjs").trackMenuItem(new MenuItem({ id: "rea-model-settings", label: "模型连接设置…", click: openSettings })));
}

let activeGatewayToken = null;
let current;
recoverSaveJournal();
try { current = loadSettings(); }
catch (error) {
  console.warn("[rea-provider] saved model settings are unreadable", error.message);
  current = { wireApi: "responses", baseUrl: "" };
}
function syncWorkModelConfiguration() {
  if (!sharedProviderCatalog) return;
  const projection = require("./rea-work-model-capabilities.cjs").createWorkModelCapabilities({
    catalog: sharedProviderCatalog, loadDefaultSettings: loadSettings }).project();
  if (!projection) return;
  const data = projection.configuration;
  const previous = fs.existsSync(paths.config) ? fs.readFileSync(paths.config, "utf8") : "";
  const next = configToml(data, true, previous);
  const write = (filename, contents) => {
    if (fs.existsSync(filename) && fs.readFileSync(filename, "utf8") === contents) return;
    const temporary = `${filename}.${randomUUID()}.tmp`;
    try { fs.writeFileSync(temporary, contents, { mode: 0o600, flag: "wx" }); fs.renameSync(temporary, filename); }
    finally { try { fs.unlinkSync(temporary); } catch (error) { if (error.code !== "ENOENT") throw error; } }
  };
  projection.assertCurrent();
  sharedProviderCatalog.syncWorkCatalog();
  write(paths.catalog, nativeWorkCatalogJSON());
  projection.assertCurrent();
  write(paths.config, next);
  require("./rea-work-engine-reload.cjs").catalogWritten(paths.catalog);
}
let sharedCatalogNetwork = null;
sharedProviderCatalog = require("./rea-chat-provider-catalog.cjs").createChatProviderCatalog({ home,
  fetchImpl: async (url,options) => {
    if(/\/responses(?:\/|$)/.test(new URL(url).pathname))return fetch(url,options);
    await app.whenReady();
    sharedCatalogNetwork ??= require("./rea-chat-network.cjs").createChatNetwork({partition:"chatnpd-readonly-research-model-catalog-v1"});
    return sharedCatalogNetwork.fetchModel(url,options);
  },
  loadDefaultSettings: loadCatalogDefaultSettings, readDefaultKey: existingSecret,
  onChanged: snapshot => {
    syncWorkModelConfiguration();
    for (const window of BrowserWindow.getAllWindows()) if (!window.webContents.isDestroyed()) window.webContents.send("rea:chat:event", { type: "model-catalog", catalog: snapshot });
  } });
workModelRouting = require("./rea-work-model-routing.cjs").createWorkModelRouting({ catalog: sharedProviderCatalog,
  loadDefaultSettings: loadCatalogDefaultSettings, readDefaultKey: existingSecret });
{
  let compatibleWorkNetwork = null;
  let compatibleWorkProtection = null;
  const compatibleProtectionFactory = async () => {
    await app.whenReady();
    if (!compatibleWorkProtection) {
      const isolation = require("./rea-storage-namespace.cjs");
      const namespace = isolation.namespacePaths({ dataRoot: path.dirname(home), codexHome: home });
      compatibleWorkProtection = isolation.createLazySafeStorage(require("electron"), { expectedSessionData: namespace.sessionData });
    }
    return compatibleWorkProtection;
  };
  const gateway = startGateway({ home, compatibleProtectionFactory, resolveRequest: body => workModelRouting.resolveRequest(body), fetchModel: async (url, options) => {
    await app.whenReady();
    compatibleWorkNetwork ??= require("./rea-chat-network.cjs").createChatNetwork({ partition: "chatnpd-readonly-research-work-model-v1" });
    return compatibleWorkNetwork.fetchModel(url, options);
  } });
  activeGatewayToken = gateway.token;
  process.env.REA_MODEL_API_KEY = activeGatewayToken;
  require("./rea-native-lifetime.cjs").ownCleanup(() => { gateway.server.close(); compatibleWorkProtection?.dispose(); });
}
syncWorkModelConfiguration();
const providerReturnRoutes = new Map();
const workResearch = createWorkResearchBridge({ app, home });
require("./rea-native-lifetime.cjs").ownCleanup(() => { void workResearch.close(); });
async function getWorkResearchConfigOverrides(context) {
  try { return await workResearch.configOverrides(context); }
  catch { console.warn("[rea-work-research] read-only lookup tools unavailable for this local Work connection"); return []; }
}
ipcMain.handle("rea:provider:open", (event, input) => {
  trusted(event);
  const returnTo = typeof input?.returnTo === "string" && /^\/(?:settings\/models)?$/.test(input.returnTo) ? input.returnTo : "/settings/models";
  providerReturnRoutes.set(event.sender.id, returnTo);
  event.sender.send("codex_desktop:message-for-view", { type:"navigate-to-route", path:"/login?reaSettings=1" });
  return true;
});
ipcMain.handle("rea:provider:get", (event) => { trusted(event); return loadSettings(); });
ipcMain.handle("rea:provider:test", (event, input) => { trusted(event); return test(input); });
ipcMain.handle("rea:provider:close", (event) => {
  trusted(event);
  const returnTo = providerReturnRoutes.get(event.sender.id) ?? "/";
  providerReturnRoutes.delete(event.sender.id);
  event.sender.send("codex_desktop:message-for-view", { type: "navigate-to-route", path: returnTo });
});
ipcMain.handle("rea:provider:save", async (event, input) => {
  trusted(event);
  if (pendingRestart) throw new Error("模型配置正在保存或应用正在重启");
  pendingRestart = true;
  let result;
  try { result = await save(input); }
  catch (error) { pendingRestart = false; throw error; }
  setTimeout(async () => {
    // app.exit() otherwise reaches the HID addon's finalizer while its watcher
    // still owns a Node thread-safe function, and the stock Electron lab hangs.
    try { await globalThis.__reaCodexMicroServiceManager?.stop(); }
    catch (error) { console.warn("[rea-provider] device watcher stop failed", error); }
    try { await require("./rea-responses-runtime.cjs").closeResponsesObserver(); } catch {}
    app.relaunch({ args: process.argv.slice(1) });
    app.exit(0);
  }, 700);
  return { ...result, restarting: true };
});
const setApplicationMenu = Menu.setApplicationMenu;
Menu.setApplicationMenu = function (menu) {
  installMenuEntry(menu);
  return setApplicationMenu.call(this, menu);
};

try {
  const providerCatalog = require("./rea-chat-provider-catalog.cjs").installChatProviderCatalog({ ipcMain, trusted, home,
    catalog: sharedProviderCatalog, loadDefaultSettings: loadCatalogDefaultSettings, readDefaultKey: existingSecret });
  require("./rea-chat-modes.cjs").installChatModes({ app, ipcMain, home, loadSettings, readKey: existingSecret, trusted, providerCatalog });
}
catch { console.warn("[rea-chat] local chat service unavailable; existing history retained"); }

try { require("./rea-capability-catalog.cjs").installCapabilityCatalog({ ipcMain, home, trusted, nodeExecutable: path.join(process.resourcesPath, "rea-artifact-runtime/bin/node") }); }
catch { console.warn("[rea-capability] capability catalogue unavailable"); }

try { require("./rea-skill-workbench.cjs").installSkillsWorkbench({ ipcMain, home, trusted }); }
catch { console.warn("[rea-skills] skill workbench unavailable"); }
try { require("./rea-plugin-workbench.cjs").installPluginWorkbench({ ipcMain, home, trusted, nodeExecutable: path.join(process.resourcesPath, "rea-artifact-runtime/bin/node") }); }
catch { console.warn("[rea-plugins] plugin workbench unavailable"); }

module.exports = { normalize, configToml, modelCatalog, loadSettings, save, test,
  getWorkResearchConfigOverrides,
  workEngineStarting: () => require("./rea-work-engine-reload.cjs").engineStarting(paths.catalog),
  ...require("./rea-responses-runtime.cjs") };
