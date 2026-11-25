"use strict";

// Saved connections and enabled models are shared by Chat and Work.
// Only the main process resolves a public provider/model ID to its own keyfile.
const fs = require("node:fs");
const path = require("node:path");
const os = require("node:os");
const { randomUUID, createHash } = require("node:crypto");
const { fetchRemoteModels, normalizeDiscoveryRequest, checkedApiKey, ModelDiscoveryError } = require("./rea-model-discovery.cjs");
const { testModelConnection } = require("./rea-model-connection-test.cjs");
const {compactionCapability,ANTHROPIC_COMPACTION_BETA}=require("./rea-chat-anthropic-compaction.cjs");
const {configurationIdentity:anthropicConfigurationIdentity}=require("./rea-chat-anthropic-canonical.cjs");
const { modelReasoningFields, normalizeModelReasoning } = require("./rea-model-reasoning.cjs");
const {normalizeModelWireApi,effectiveModelWireApi,normalizeModelProtocolCapabilities,officialEndpointFamily,resolveModelProtocolCapabilities}=require("./rea-chat-model-protocol-capabilities.cjs");
const {normalizeModelOutputBudget}=require("./rea-chat-request-output-budget.cjs");
const PUBLIC_MODEL_FIELDS=Object.freeze(["id","model","wireApi","contextWindow","maxOutputTokens","outputTokenParameter","autoCompactTokenLimit","supportsImages","supportsImageGeneration","supportsBackgroundResponses","enabled","supportsFileEdits","multiAgentV2","reasoningEfforts","defaultReasoningEffort","anthropicCompactionSupported","anthropicCompactionObservedAt","displayName","modelMaxOutputTokens","capabilityEvidence"]);
function publicModelDTO(model,connectionWireApi){
  const result={};
  for(const field of PUBLIC_MODEL_FIELDS)if(Object.hasOwn(model,field))result[field]=model[field]===undefined?null:JSON.parse(JSON.stringify(model[field]));
  if(Object.hasOwn(model,"protocolCapabilities"))result.protocolCapabilities=normalizeModelProtocolCapabilities({protocolCapabilities:model.protocolCapabilities},null,effectiveModelWireApi(model,connectionWireApi));
  if(["models-api-advertised","configured","actual-tool-round"].includes(model.protocolCapabilitiesSource))result.protocolCapabilitiesSource=model.protocolCapabilitiesSource;
  return result;
}
const DEFAULT_ID = "default";
// Work model_messages: a provenance-recorded snapshot of the original
// account's catalog entry (identity-neutralized; see the resource's
// provenance/replacements/included_sections/excluded_sections). The template's
// base_instructions remains the fallback when the resource is unavailable.
const MODEL_MESSAGES_FILE = path.join(__dirname, "rea-model-messages-original.json");
let originalModelMessagesCache;
function originalModelMessages() {
  if (originalModelMessagesCache === undefined) {
    try {
      const value = JSON.parse(fs.readFileSync(MODEL_MESSAGES_FILE, "utf8"));
      const messages = value?.version === 1 ? value.model_messages : null;
      if (!messages || typeof messages !== "object" || Array.isArray(messages) || typeof messages.instructions_template !== "string" || !messages.instructions_template.trim()) throw Error("invalid model_messages snapshot");
      originalModelMessagesCache = Object.freeze(JSON.stringify(messages));
    } catch (error) { console.warn("[rea-chat-provider-catalog] Work model_messages snapshot unavailable; using base_instructions", error.message); originalModelMessagesCache = null; }
  }
  return originalModelMessagesCache == null ? null : JSON.parse(originalModelMessagesCache);
}
// Without code mode there is no functions.exec tool; drop only the original
// lines that direct the model to batch calls through it.
function modelMessagesForToolMode(messages, toolMode) {
  if (!messages || toolMode === "code_mode_only") return messages;
  const instructions_template = messages.instructions_template.split("\n").filter(line => !line.includes("functions.exec")).join("\n");
  return { ...messages, instructions_template };
}
// Known context windows, keyed on the bare model id (any vendor/ prefix is
// ignored). Used only when a model has no configured value or still carries
// the untouched template default; a user-configured value always wins.
const TEMPLATE_CONTEXT_WINDOW = 32768;
const KNOWN_CONTEXT_WINDOWS = Object.freeze({
  "deepseek-v4-pro": 1048576, "deepseek-v4-flash": 1048576, "deepseek-flash": 1048576,
  "kimi-k3": 262144,
  "gemini-3.5-flash": 1048576, "gemini-4-argon": 1048576,
});
function presetContextWindow(model) {
  if (typeof model !== "string") return null;
  const bare = model.trim().toLowerCase().split("/").pop();
  return Object.hasOwn(KNOWN_CONTEXT_WINDOWS, bare) ? KNOWN_CONTEXT_WINDOWS[bare] : null;
}
function effectiveContextWindow(model, configured, configuredSource) {
  const preset = presetContextWindow(model);
  if (preset != null && (configured == null || configured === TEMPLATE_CONTEXT_WINDOW)) return { contextWindow: preset, contextWindowSource: "preset" };
  return { contextWindow: configured ?? TEMPLATE_CONTEXT_WINDOW, ...(typeof configuredSource === "string" ? { contextWindowSource: configuredSource } : {}) };
}
const MAX_PROVIDERS = 32, MAX_MODELS = 32, MAX_JSON_BYTES = 256 * 1024;
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/;
const protocolNames = ["responses", "openai-chat-completions", "anthropic-messages"];
const providerTypes = ["openai", "anthropic", "glm", "deepseek", "doubao", "minimax", "kimi", "qwen", "ollama", "lmstudio", "custom"];
const workModelId = (providerId, modelId) => providerId === DEFAULT_ID ? "chatnpd_default" : `chatnpd_${providerId}_${modelId}`;
function inferProviderType(baseUrl) {
  let host, port; try { const url = new URL(baseUrl); host = url.hostname; port = url.port; } catch { return "custom"; }
  if (["localhost", "127.0.0.1", "[::1]"].includes(host) && port === "11434") return "ollama";
  if (["localhost", "127.0.0.1", "[::1]"].includes(host) && port === "1234") return "lmstudio";
  if (/^(?:dashscope(?:-intl)?|cn-hongkong\.dashscope)\.aliyuncs\.com$/.test(host) || /^[a-z0-9-]+\.(?:cn-beijing|ap-southeast-1|cn-hongkong|us-east-1|ap-northeast-1)\.maas\.aliyuncs\.com$/.test(host)) return "qwen";
  return ({ "api.openai.com": "openai", "api.anthropic.com": "anthropic", "open.bigmodel.cn": "glm", "api.deepseek.com": "deepseek", "ark.cn-beijing.volces.com": "doubao",
    "api.minimax.cn": "minimax", "api.minimax.io": "minimax", "api.minimaxi.com": "minimax", "api.moonshot.cn": "kimi", "api.moonshot.ai": "kimi" })[host] ?? "custom";
}

function checkedId(value) {
  if (typeof value !== "string" || !UUID.test(value)) throw Error("模型连接标识无效");
  return value;
}
function checkedText(value, label, max) {
  if (typeof value !== "string" || !value.trim() || value.length > max || /[\r\n\0]/.test(value)) throw Error(`${label}无效`);
  return value.trim();
}
// Ollama honours OLLAMA_HOST (as QwenPaw does); only a loopback address is
// usable because plain HTTP is limited to this machine.
function ollamaDefaultBaseUrl(env = process.env) {
  const raw = typeof env.OLLAMA_HOST === "string" ? env.OLLAMA_HOST.trim() : "";
  if (raw) {
    try {
      const url = new URL(/^[a-z]+:\/\//i.test(raw) ? raw : `http://${raw}`);
      if (["0.0.0.0", "[::]"].includes(url.hostname)) url.hostname = "127.0.0.1";
      if (url.protocol === "http:" && ["localhost", "127.0.0.1", "[::1]"].includes(url.hostname) && !url.username && !url.password && !url.search && !url.hash)
        return `${url.protocol}//${url.hostname}:${url.port || "11434"}/v1`;
    } catch {}
  }
  return "http://127.0.0.1:11434/v1";
}
// Per-field capability provenance (docs/MODEL_CAPABILITY_AUTODETECT_PLAN.md 3.1).
// Models saved before this field existed carry none and keep every saved value:
// they count as user-configured, so upgrading changes nothing.
const EVIDENCE_FIELDS = Object.freeze(["supportsImages", "contextWindow", "modelMaxOutputTokens", "reasoningEfforts", "defaultReasoningEffort", "functionCalling"]);
const EVIDENCE_SOURCES = Object.freeze(["models-api", "probe", "tool-test", "library", "preset"]);
const EVIDENCE_CONFIDENCE = Object.freeze(["high", "medium", "low"]);
function evidenceValue(value) {
  if (typeof value === "boolean" || Number.isSafeInteger(value)) return true;
  if (typeof value === "string") return value.length <= 32;
  return Array.isArray(value) && value.length <= 16 && value.every(item => typeof item === "string" && item.length <= 32);
}
function normalizeCapabilityEvidence(value) {
  if (value === null) return null;
  if (!value || typeof value !== "object" || Array.isArray(value)) throw Error("模型能力来源记录格式无效");
  const result = {};
  for (const [field, entries] of Object.entries(value)) {
    if (!EVIDENCE_FIELDS.includes(field) || !Array.isArray(entries) || entries.length < 1 || entries.length > EVIDENCE_SOURCES.length) throw Error("模型能力来源记录格式无效");
    const sources = new Set();
    result[field] = entries.map(entry => {
      if (!entry || typeof entry !== "object" || Array.isArray(entry) || Object.keys(entry).some(key => !["value", "source", "observedAt", "confidence"].includes(key)) ||
          !evidenceValue(entry.value) || !EVIDENCE_SOURCES.includes(entry.source) || sources.has(entry.source) || !EVIDENCE_CONFIDENCE.includes(entry.confidence) ||
          typeof entry.observedAt !== "string" || entry.observedAt.length > 40 || !Number.isFinite(Date.parse(entry.observedAt))) throw Error("模型能力来源记录格式无效");
      sources.add(entry.source);
      return { value: JSON.parse(JSON.stringify(entry.value)), source: entry.source, observedAt: entry.observedAt, confidence: entry.confidence };
    });
  }
  return Object.keys(result).length ? result : null;
}
function normalizeConnection(input, previous) {
  if (!input || typeof input !== "object" || Array.isArray(input)) throw Error("模型连接格式无效");
  const name = checkedText(input.name, "连接名称", 80);
  let url;
  try { url = new URL(checkedText(input.baseUrl, "服务地址", 500)); } catch { throw Error("模型服务地址无效"); }
  if (!protocolNames.includes(input.wireApi) || !["https:", "http:"].includes(url.protocol) || url.username || url.password || url.search || url.hash ||
      url.protocol === "http:" && !["localhost", "127.0.0.1", "[::1]"].includes(url.hostname)) throw Error("服务须使用 HTTPS；HTTP 仅允许本机，地址不能含账号或查询参数");
  if (!Array.isArray(input.models) || input.models.length > MAX_MODELS) throw Error("每个连接最多包含 32 个模型");
  if (input.enabled !== undefined && typeof input.enabled !== "boolean") throw Error("连接启用设置无效");
  if (input.providerType !== undefined && !providerTypes.includes(input.providerType)) throw Error("模型提供商类型无效");
  const oldIds = new Set(previous?.models?.map(model => model.id) ?? []), used = new Set(), slugs = new Set();
  const models = input.models.map(row => {
    if (!row || typeof row !== "object" || Array.isArray(row)) throw Error("模型格式无效");
    const id = row.id == null || row.id === "" ? randomUUID() : checkedId(row.id);
    if (row.id && !oldIds.has(id)) throw Error("模型标识不属于此连接");
    const model = checkedText(row.model, "模型 ID", 120), contextWindow = Number(row.contextWindow ?? 32768);
    const old = previous?.models?.find(value => value.id === id);
    const wireApiOverride=normalizeModelWireApi(row,old,input.wireApi),effectiveWireApi=wireApiOverride??input.wireApi;
    const normalizedOutputBudget=normalizeModelOutputBudget(row,old,effectiveWireApi,{contextWindow});
    const outputBudget=normalizedOutputBudget.maxOutputTokens!=null||normalizedOutputBudget.outputTokenParameter!=null||Object.hasOwn(old??{},"maxOutputTokens")||Object.hasOwn(old??{},"outputTokenParameter")?normalizedOutputBudget:{};
    if (used.has(id) || slugs.has(model)) throw Error("同一连接中的模型不能重复");
    // Optional menu label; the exact model ID is still what requests use.
    const rawDisplayName = row.displayName === undefined ? old?.displayName ?? null : row.displayName;
    if (rawDisplayName != null && (typeof rawDisplayName !== "string" || rawDisplayName.trim().length > 60 || /[\u0000-\u001f\u007f]/.test(rawDisplayName))) throw Error("模型显示名称须为 60 个字符以内的文字");
    const displayName = rawDisplayName?.trim() || null;
    if (!Number.isInteger(contextWindow) || contextWindow < 8192 || contextWindow > 2000000) throw Error("上下文窗口须为 8192–2000000 的整数");
    if (row.supportsImages !== undefined && typeof row.supportsImages !== "boolean") throw Error("图像能力设置无效");
    if (row.supportsImageGeneration !== undefined && typeof row.supportsImageGeneration !== "boolean") throw Error("图片生成设置无效");
    if (row.supportsImageGeneration === true && effectiveWireApi !== "responses") throw Error("图片生成开关只适用于支持该工具的Responses服务");
    if (row.supportsBackgroundResponses !== undefined && typeof row.supportsBackgroundResponses !== "boolean") throw Error("聊天后台任务设置无效");
    if (row.supportsBackgroundResponses === true && effectiveWireApi !== "responses") throw Error("聊天后台任务只适用于支持状态读取的Responses服务");
    if (row.enabled !== undefined && typeof row.enabled !== "boolean") throw Error("模型启用设置无效");
    if (row.supportsFileEdits !== undefined && typeof row.supportsFileEdits !== "boolean") throw Error("文件修改能力设置无效");
    if (row.multiAgentV2 !== undefined && typeof row.multiAgentV2 !== "boolean") throw Error("多智能体能力设置无效");
    used.add(id); slugs.add(model);
    const autoCompactTokenLimit = row.autoCompactTokenLimit === undefined ? (old?.autoCompactTokenLimit ?? null) : row.autoCompactTokenLimit;
    if (autoCompactTokenLimit !== null && (!Number.isSafeInteger(autoCompactTokenLimit) || autoCompactTokenLimit < 1024
      || autoCompactTokenLimit >= contextWindow || !["responses","anthropic-messages"].includes(effectiveWireApi))) throw Error("Chat自动压缩阈值须为1024至上下文窗口以内的整数，并使用Responses或目录确认的Anthropic协议；留空关闭");
    const modelMaxOutputTokens = row.modelMaxOutputTokens === undefined ? old?.modelMaxOutputTokens ?? null : row.modelMaxOutputTokens;
    if (modelMaxOutputTokens !== null && (!Number.isSafeInteger(modelMaxOutputTokens) || modelMaxOutputTokens < 1 || modelMaxOutputTokens > 4000000)) throw Error("服务声明的最大输出须为正整数");
    const capabilityEvidence = row.capabilityEvidence === undefined ? old?.capabilityEvidence ?? null : normalizeCapabilityEvidence(row.capabilityEvidence);
    const provenance = { ...(modelMaxOutputTokens !== null || Object.hasOwn(old ?? {}, "modelMaxOutputTokens") ? { modelMaxOutputTokens } : {}),
      ...(capabilityEvidence !== null || Object.hasOwn(old ?? {}, "capabilityEvidence") ? { capabilityEvidence } : {}) };
    return { ...old, ...provenance, id, model, displayName, wireApi:wireApiOverride, protocolCapabilities:normalizeModelProtocolCapabilities(row,old,effectiveWireApi), protocolCapabilitiesSource:row.protocolCapabilitiesSource===undefined?old?.protocolCapabilitiesSource??null:(["models-api-advertised","configured","actual-tool-round"].includes(row.protocolCapabilitiesSource)?row.protocolCapabilitiesSource:null), contextWindow, ...outputBudget, autoCompactTokenLimit, supportsImages: row.supportsImages === true, supportsImageGeneration: row.supportsImageGeneration === true, supportsBackgroundResponses: row.supportsBackgroundResponses === true,
      enabled: row.enabled ?? old?.enabled ?? true, supportsFileEdits: row.supportsFileEdits ?? old?.supportsFileEdits ?? false,
      multiAgentV2: row.multiAgentV2 ?? old?.multiAgentV2 ?? false, ...normalizeModelReasoning({ ...row, model }, old, effectiveWireApi) };
  });
  if (input.apiKey !== undefined && (typeof input.apiKey !== "string" || input.apiKey.length > 8192 || /[\r\n\0]/.test(input.apiKey))) throw Error("API Key 格式无效");
  if (input.removeKey !== undefined && typeof input.removeKey !== "boolean") throw Error("密钥移除设置无效");
  const {id:previousId,revision:previousRevision,directory:previousDirectory,hasApiKey:previousHasKey,...savedFields}=previous??{};
  return { ...savedFields, name, baseUrl: url.href.replace(/\/+$/, ""), wireApi: input.wireApi, models,
    enabled: input.enabled ?? previous?.enabled ?? true, providerType: input.providerType ?? previous?.providerType ?? inferProviderType(url.href) };
}
function sameOwner(info) { return typeof process.getuid !== "function" || info.uid === process.getuid(); }
function privateEntry(file, kind, optional = false) {
  const info = fs.lstatSync(file, { throwIfNoEntry: false });
  if (!info && optional) return null;
  if (!info || !sameOwner(info) || info.mode & 0o077 || (kind === "directory" ? !info.isDirectory() : !info.isFile())) throw Error("聊天模型目录的权限或文件类型无效");
  return info;
}
function readJson(file) {
  const info = privateEntry(file, "file");
  if (info.size > MAX_JSON_BYTES) throw Error("聊天模型目录超过大小限制");
  try { return JSON.parse(fs.readFileSync(file, "utf8")); } catch { throw Error("聊天模型目录无法读取，原文件已保留"); }
}
function readDiscoveryKey(directory) {
  const file = path.join(directory, "provider.key"), initial = privateEntry(file, "file", true);
  if (!initial) return "";
  let fd;
  try {
    fd = fs.openSync(file, fs.constants.O_RDONLY | (fs.constants.O_NOFOLLOW ?? 0));
    const info = fs.fstatSync(fd);
    if (!info.isFile() || !sameOwner(info) || info.mode & 0o077 || info.size > 8192 || info.dev !== initial.dev || info.ino !== initial.ino) throw Error("模型密钥文件无效");
    const buffer = Buffer.alloc(8193), size = fs.readSync(fd, buffer, 0, buffer.length, 0), after = fs.fstatSync(fd);
    if (size > 8192 || after.size > 8192 || !sameOwner(after) || after.mode & 0o077) throw Error("模型密钥文件无效");
    return checkedApiKey(new TextDecoder("utf-8", { fatal: true }).decode(buffer.subarray(0, size)));
  } finally { if (fd !== undefined) fs.closeSync(fd); }
}
function writePrivate(file, value) {
  const fd = fs.openSync(file, "wx", 0o600);
  try { fs.writeFileSync(fd, value); fs.fsyncSync(fd); } finally { fs.closeSync(fd); }
}
function atomicJson(file, value) {
  const temporary = `${file}.${randomUUID()}.tmp`;
  try { writePrivate(temporary, JSON.stringify(value) + "\n"); fs.renameSync(temporary, file); }
  finally { fs.rmSync(temporary, { force: true }); }
}

function createChatProviderCatalog({ home, loadDefaultSettings = () => ({}), readDefaultKey = () => "", fetchImpl, onChanged } = {}) {
  if (typeof home !== "string" || !path.isAbsolute(home) || path.resolve(home) === path.join(os.homedir(), ".codex")) throw Error("聊天模型目录须位于应用的独立目录");
  const root = path.join(home, "rea-chat-providers-v1"), entries = path.join(root, "entries"), manifestPath = path.join(root, "catalog.json");
  const capabilityName="anthropic-compaction-capabilities.json",defaultCapabilityPath=path.join(root,"anthropic-default-compaction-capabilities.json");
  function loadManifest() {
    if (!privateEntry(root, "directory", true)) return { version: 1, revision: 0, providers: [] };
    privateEntry(entries, "directory");
    if (!privateEntry(manifestPath, "file", true)) return { version: 1, revision: 0, providers: [] };
    const value = readJson(manifestPath), ids = new Set();
    if (value?.version !== 1 || !Number.isSafeInteger(value.revision) || value.revision < 0 || !Array.isArray(value.providers) || value.providers.length > MAX_PROVIDERS) throw Error("聊天模型目录格式无效");
    for (const row of value.providers) { checkedId(row.id); checkedId(row.revision); if (ids.has(row.id)) throw Error("聊天模型连接重复"); ids.add(row.id); }
    return value;
  }
  function entryPath(reference) {
    const directory = path.join(entries, checkedId(reference.id), checkedId(reference.revision));
    privateEntry(path.dirname(directory), "directory"); privateEntry(directory, "directory");
    return directory;
  }
  function readEntry(reference) {
    const directory = entryPath(reference), saved = readJson(path.join(directory, "provider.json"));
    if (saved?.id !== reference.id || saved?.revision !== reference.revision) throw Error("聊天模型连接版本不匹配");
    const data = normalizeConnection(saved, saved);
    const keyInfo = privateEntry(path.join(directory, "provider.key"), "file", true);
    if (keyInfo && keyInfo.size > 8192) throw Error("模型密钥文件无效");
    return { ...data, id: saved.id, revision: saved.revision, directory, hasApiKey: Boolean(keyInfo?.size) };
  }
  function defaultProvider(manifest = loadManifest()) {
    if (manifest.defaultMigration) return null;
    const settings = loadDefaultSettings();
    if (!settings?.model || !settings?.baseUrl) return null;
    return { id: DEFAULT_ID, name: settings.name || "默认连接", wireApi: settings.wireApi,
      enabled: manifest.defaultProvider?.enabled !== false, providerType: inferProviderType(settings.baseUrl),
      hasApiKey: settings.hasApiKey === true, isDefault: true, editable: false,
      models: [{ id: DEFAULT_ID, model: settings.model, ...publicDefaultAnthropicCapability(settings,manifest), contextWindow: settings.contextWindow ?? 32768, autoCompactTokenLimit: settings.autoCompactTokenLimit ?? null, supportsImages: settings.supportsImages === true,
        supportsImageGeneration: settings.supportsImageGeneration === true,
        supportsBackgroundResponses: settings.supportsBackgroundResponses === true,
        enabled: manifest.defaultProvider?.modelEnabled !== false, supportsFileEdits: settings.supportsFileEdits === true, multiAgentV2: settings.multiAgentV2 === true, ...normalizeModelReasoning(settings, null, settings.wireApi) }] };
  }
  function publicEntry(entry) {
    let key="",capabilityReadable=entry.models.some(model=>effectiveModelWireApi(model,entry.wireApi)==="anthropic-messages")&&entry.enabled;
    if(capabilityReadable&&entry.hasApiKey)try{key=readDiscoveryKey(entry.directory);}catch{capabilityReadable=false;}
    return { id: entry.id, revision: entry.revision, name: entry.name, wireApi: entry.wireApi, hasApiKey: entry.hasApiKey,
      isDefault: false, editable: true, enabled: entry.enabled, providerType: entry.providerType, models: entry.models.map(model=>({...publicModelDTO(model,entry.wireApi),...publicAnthropicCapability(entry.id,model.id,{baseUrl:entry.baseUrl,wireApi:effectiveModelWireApi(model,entry.wireApi),model:model.model,configurationRevision:entry.revision},key,capabilityReadable&&model.enabled,entry.directory)})) };
  }
  function publicSnapshot() {
    const manifest = loadManifest(), fallback = defaultProvider(manifest);
    const providers = [...(fallback ? [fallback] : []), ...manifest.providers.map(reference => publicEntry(readEntry(reference)))];
    const enabledModels = providers.filter(row => row.enabled !== false).flatMap(provider => provider.models.filter(model => model.enabled !== false).map(model => ({ ...model,
      ...effectiveContextWindow(model.model, model.contextWindow, model.contextWindowSource),
      providerId: provider.id, providerName: provider.name, wireApi: effectiveModelWireApi(model,provider.wireApi), connectionWireApi:provider.wireApi, providerType: provider.providerType,
      workModelId: workModelId(provider.id, model.id), selection: { providerId: provider.id, modelId: model.id } })));
    const preferred = manifest.preferredSelection;
    const preferredSelection = enabledModels.find(row => row.providerId === preferred?.providerId && row.id === preferred?.modelId)?.selection ?? null;
    const defaultSelection = preferredSelection ?? enabledModels[0]?.selection ?? null;
    // "preferred": the user's saved choice is usable; "fallback": none chosen or it is
    // disabled, so new sessions use the first enabled model. The saved choice is kept.
    const defaultSelectionSource = preferredSelection ? "preferred" : defaultSelection ? "fallback" : null;
    const alias = manifest.defaultMigration;
    const migrated = alias ? enabledModels.find(row => row.providerId === alias.providerId && row.id === alias.modelId)?.selection : null;
    return { version: 1, revision: manifest.revision, providers, enabledModels, defaultSelection, defaultSelectionSource,
      localServiceDefaults: { ollama: ollamaDefaultBaseUrl() },
      savedPreferredSelection: preferred?.providerId && preferred?.modelId ? { providerId: preferred.providerId, modelId: preferred.modelId } : null,
      selectionAliases: migrated ? { "default/default": migrated } : {} };
  }
  function checkedSelection(selection) {
    if (!selection || typeof selection !== "object" || Array.isArray(selection)) throw Error("请选择聊天模型");
    if (selection.providerId === DEFAULT_ID && selection.modelId === DEFAULT_ID) {
      const alias = publicSnapshot().selectionAliases["default/default"]; if (alias) return checkedSelection(alias);
    }
    const { providerId, modelId } = selection;
    if (providerId === DEFAULT_ID && modelId === DEFAULT_ID) { const provider = defaultProvider(); if (!provider) throw Error("默认模型尚未配置"); if (!provider.enabled || !provider.models[0].enabled) throw Error("所选模型连接或模型已停用，请重新选择"); }
    else {
      checkedId(providerId); checkedId(modelId);
      const reference = loadManifest().providers.find(row => row.id === providerId);
      const entry = reference ? readEntry(reference) : null;
      if (!entry || !entry.models.some(row => row.id === modelId)) throw Error("所选模型已被移除，请重新选择");
      if (!entry.enabled || !entry.models.some(row => row.id === modelId && row.enabled)) throw Error("所选模型连接或模型已停用，请重新选择");
    }
    return { providerId, modelId };
  }
  function resolve(selection) {
    const chosen = checkedSelection(selection ?? publicSnapshot().defaultSelection);
    if (chosen.providerId === DEFAULT_ID) {const settings=loadDefaultSettings(),key=readDefaultKey();return {settings:{...settings,...(settings.contextWindow!=null||presetContextWindow(settings.model)!=null?effectiveContextWindow(settings.model,settings.contextWindow,settings.contextWindowSource):{}),providerType:inferProviderType(settings.baseUrl),protocolOrigin:officialEndpointFamily(settings),baseUrl:settings.baseUrl.replace(/\/+$/, ""),configurationRevision:defaultRevision(settings,key)},key,selection:chosen};}
    const reference = loadManifest().providers.find(row => row.id === chosen.providerId), entry = readEntry(reference), model = entry.models.find(row => row.id === chosen.modelId);
    const key = entry.hasApiKey ? readDiscoveryKey(entry.directory) : "";
    return { settings: { name: entry.name, baseUrl: entry.baseUrl, wireApi: effectiveModelWireApi(model,entry.wireApi), connectionWireApi:entry.wireApi, providerType:entry.providerType, protocolOrigin:officialEndpointFamily(entry), protocolCapabilities:model.protocolCapabilities??null, model: model.model, configurationRevision:entry.revision, ...effectiveContextWindow(model.model, model.contextWindow, model.contextWindowSource), maxOutputTokens:model.maxOutputTokens??null,outputTokenParameter:model.outputTokenParameter??null,autoCompactTokenLimit: model.autoCompactTokenLimit ?? null,
      supportsImages: model.supportsImages, supportsImageGeneration:model.supportsImageGeneration, supportsBackgroundResponses:model.supportsBackgroundResponses, supportsFileEdits: model.supportsFileEdits, multiAgentV2: model.multiAgentV2, reasoningEfforts: model.reasoningEfforts, defaultReasoningEffort: model.defaultReasoningEffort }, key, selection: chosen };
  }
  function read(input) {
    if (input?.providerId === DEFAULT_ID) {
      const provider = defaultProvider(), settings = loadDefaultSettings(); if (!provider) throw Error("默认模型尚未配置");
      return { ...provider, baseUrl: settings.baseUrl, apiKey: "", revision: defaultRevision() };
    }
    const providerId = checkedId(input?.providerId), reference = loadManifest().providers.find(row => row.id === providerId);
    if (!reference) throw Error("聊天模型连接不存在");
    const entry = readEntry(reference);
    // Editing exposes the saved address, never the secret or its filesystem path.
    return { ...publicEntry(entry), baseUrl: entry.baseUrl, apiKey: "" };
  }
  function defaultRevision(settings=loadDefaultSettings(),key=readDefaultKey()) {
    const manifest=loadManifest();
    return createHash("sha256").update(JSON.stringify({settings,catalogRevision:manifest.revision,defaultProvider:manifest.defaultProvider??null,defaultMigration:manifest.defaultMigration??null})).update(createHash("sha256").update(key).digest()).digest("hex");
  }
  function readAnthropicCapability(providerId,modelId,settings,key,directory){
    if(settings.wireApi!=="anthropic-messages"||providerId!==DEFAULT_ID&&(typeof directory!=="string"||!path.isAbsolute(directory)))return null;
    const file=providerId===DEFAULT_ID?defaultCapabilityPath:path.join(directory,capabilityName);
    try{
      if(!privateEntry(file,"file",true))return null;const saved=readJson(file);
      if(saved?.version!==1||saved.providerId!==providerId||saved.configurationRevision!==settings.configurationRevision||!Array.isArray(saved.models)||saved.models.length>MAX_MODELS)return null;
      const rows=saved.models.filter(row=>row?.modelId===modelId&&row.model===settings.model);if(rows.length!==1)return null;
      const proof=rows[0].capability;
      if(!proof||proof.version!==1||proof.kind!=="models-api"||proof.protocol!=="anthropic-on-demand"||proof.beta!==ANTHROPIC_COMPACTION_BETA||proof.model!==settings.model||proof.supported!==true||proof.summarizeSupported!==true
        ||proof.configIdentity!==anthropicConfigurationIdentity(settings,key)||!/^([a-f0-9]{64})$/.test(proof.responseHash)||!Number.isSafeInteger(proof.observedAt)||proof.observedAt<1||proof.observedAt>Date.now())return null;
      // Return only the named capability contract; never arbitrary disk fields.
      return {version:1,kind:"models-api",protocol:"anthropic-on-demand",beta:proof.beta,model:proof.model,configIdentity:proof.configIdentity,responseHash:proof.responseHash,observedAt:proof.observedAt,supported:true,summarizeSupported:true};
    }catch{return null;}
  }
  function publicAnthropicCapability(providerId,modelId,settings,key,enabled,directory){
    const proof=enabled?readAnthropicCapability(providerId,modelId,settings,key,directory):null;
    return{anthropicCompactionSupported:proof!==null,anthropicCompactionObservedAt:proof?.observedAt??null};
  }
  function publicDefaultAnthropicCapability(settings,manifest){
    if(settings.wireApi!=="anthropic-messages"||manifest.defaultProvider?.enabled===false||manifest.defaultProvider?.modelEnabled===false)return{anthropicCompactionSupported:false,anthropicCompactionObservedAt:null};
    try{const key=readDefaultKey();return publicAnthropicCapability(DEFAULT_ID,DEFAULT_ID,{...settings,baseUrl:settings.baseUrl.replace(/\/+$/, ""),configurationRevision:defaultRevision(settings,key)},key,true);}catch{return{anthropicCompactionSupported:false,anthropicCompactionObservedAt:null};}
  }
  function resolveAnthropicCompactionCapability(selection){
    const current=resolve(selection);if(current.settings.wireApi!=="anthropic-messages")return null;
    const chosen=current.selection,reference=chosen.providerId===DEFAULT_ID?null:loadManifest().providers.find(row=>row.id===chosen.providerId),directory=reference?entryPath(reference):null;
    return readAnthropicCapability(chosen.providerId,chosen.modelId,current.settings,current.key,directory);
  }
  function prepareModelRequest(input) {
    const request = normalizeDiscoveryRequest(input), providerId = input.providerId;
    const keyWireApi=input.connectionWireApi??request.wireApi;
    if(!["responses","openai-chat-completions","anthropic-messages"].includes(keyWireApi))throw new ModelDiscoveryError("INVALID_PROTOCOL","连接凭据归属协议无效");
    if (providerId !== undefined && providerId !== DEFAULT_ID && (typeof providerId !== "string" || !UUID.test(providerId))) throw new ModelDiscoveryError("INVALID_PROVIDER", "模型连接标识无效");
    const revisionPattern = providerId === DEFAULT_ID ? /^[a-f0-9]{64}$/ : UUID;
    if (input.expectedRevision !== undefined && (typeof input.expectedRevision !== "string" || !revisionPattern.test(input.expectedRevision))) throw new ModelDiscoveryError("INVALID_REVISION", "模型连接版本无效，请重新打开连接");
    if (providerId === undefined && input.expectedRevision !== undefined) throw new ModelDiscoveryError("INVALID_REVISION", "模型连接版本无效，请重新打开连接");
    let key = request.removeKey ? "" : request.apiKey, assertCurrent = () => {},capabilityBinding=null;
    const changed = () => { throw new ModelDiscoveryError("STALE_PROVIDER", "模型连接已变化，请重新打开连接后拉取"); };
    // Every existing Chat draft is revision-checked, including one with a new key.
    // Discovery does not require a connection name or any saved model selection.
    try {
      if (providerId !== undefined && providerId !== DEFAULT_ID) {
        const reference = loadManifest().providers.find(row => row.id === providerId);
        if (!reference || input.expectedRevision !== reference.revision) changed();
        const entry = readEntry(reference),savedKey=entry.hasApiKey?readDiscoveryKey(entry.directory):"";
        assertCurrent = () => {
          try {
            const current = loadManifest().providers.find(row => row.id === providerId);
            if (!current || current.revision !== entry.revision) changed();
            const data = readEntry(current);
            if (data.baseUrl !== entry.baseUrl || data.wireApi !== entry.wireApi || (data.hasApiKey?readDiscoveryKey(data.directory):"")!==savedKey) changed();
          } catch (error) {
            if (error instanceof ModelDiscoveryError) throw error;
            throw new ModelDiscoveryError("STORAGE", "已保存模型连接无法安全读取，请重新打开连接");
          }
        };
        if (!key && !request.removeKey && entry.baseUrl === request.baseUrl && entry.wireApi === keyWireApi && entry.hasApiKey) key = savedKey;
        if(entry.enabled&&request.wireApi==="anthropic-messages"&&entry.wireApi===request.wireApi&&entry.baseUrl===request.baseUrl&&key===savedKey)capabilityBinding={providerId:entry.id,configurationRevision:entry.revision,directory:entry.directory,models:entry.models.filter(model=>model.enabled)};
      } else if (providerId === DEFAULT_ID) {
        const revision = defaultRevision(), settings = loadDefaultSettings();
        if (input.expectedRevision !== undefined && input.expectedRevision !== revision) changed();
        assertCurrent = () => {
          try { if (defaultRevision() !== revision) changed(); }
          catch (error) {
            if (error instanceof ModelDiscoveryError) throw error;
            throw new ModelDiscoveryError("STORAGE", "默认模型连接无法安全读取，请重新打开连接");
          }
        };
        if (!key && !request.removeKey && settings?.hasApiKey === true) {
          const saved = normalizeDiscoveryRequest({ baseUrl: settings.baseUrl, wireApi: settings.wireApi });
          if (saved.baseUrl === request.baseUrl && saved.wireApi === keyWireApi) {
            key = checkedApiKey(readDefaultKey());
          }
        }
        const provider=defaultProvider();
        if(provider?.enabled&&provider.models[0].enabled&&request.wireApi==="anthropic-messages"&&settings.wireApi===request.wireApi&&settings.baseUrl.replace(/\/+$/,"")===request.baseUrl&&key===checkedApiKey(readDefaultKey()))capabilityBinding={providerId:DEFAULT_ID,configurationRevision:revision,directory:null,models:provider.models};
      }
    } catch (error) {
      if (error instanceof ModelDiscoveryError) throw error;
      throw new ModelDiscoveryError("STORAGE", "已保存模型连接无法安全读取，请重新打开连接");
    }
    assertCurrent();
    // Binding describes the requested service, never a model brand returned by it.
    return { request, key, assertCurrent, capabilityBinding, sourceBinding: { providerId: providerId ?? null, baseUrl: request.baseUrl, wireApi: request.wireApi,
      modelsEndpoint: new URL(`${request.baseUrl}/models`).href } };
  }
  async function fetchModels(input) {
    const { request, key, assertCurrent, sourceBinding, capabilityBinding } = prepareModelRequest(input);
    const observations=new Map(),duplicates=new Set();
    const result = await fetchRemoteModels(request, { apiKey: key, assertCurrent, ...(fetchImpl ? { fetchImpl } : {}),
      onPage:capabilityBinding?receipt=>{for(const entry of receipt.data.data){if(typeof entry?.id!=="string")continue;if(observations.has(entry.id)){duplicates.add(entry.id);continue;}observations.set(entry.id,{entry,responseHash:receipt.responseHash,observedAt:receipt.observedAt,sourceBinding:receipt.sourceBinding});}}:null });
    assertCurrent();
    if(capabilityBinding){
      const models=[];
      for(const model of capabilityBinding.models){const observation=observations.get(model.model);if(!observation||duplicates.has(model.model))continue;
        try{const settings={baseUrl:request.baseUrl,wireApi:request.wireApi,model:model.model,configurationRevision:capabilityBinding.configurationRevision};
          const capability=compactionCapability({...observation,settings,key});models.push({modelId:model.id,model:model.model,capability});
        }catch(error){if(error?.code!=="ANTHROPIC_COMPACTION_CAPABILITY")throw error;}
      }
      assertCurrent();if(capabilityBinding.providerId===DEFAULT_ID)ensureStorage();
      const file=capabilityBinding.providerId===DEFAULT_ID?defaultCapabilityPath:path.join(capabilityBinding.directory,capabilityName);
      atomicJson(file,{version:1,providerId:capabilityBinding.providerId,configurationRevision:capabilityBinding.configurationRevision,models});assertCurrent();
      try{onChanged?.(publicSnapshot());}catch{}
    }
    // Official endpoint declarations are firsthand; a gateway relays them.
    return { ...result, sourceBinding, capabilityConfidence: officialEndpointFamily(request) === "unknown" ? "medium" : "high" };
  }
  async function testModel(input) {
    const value = input?.model;
    if (typeof value !== "string" || !value.trim() || value.length > 120 || /[\x00-\x1f\x7f]/.test(value) ||
        typeof value.isWellFormed === "function" && !value.isWellFormed()) throw new ModelDiscoveryError("INVALID_MODEL", "请选择或填写有效的模型 ID（最多120个字符）");
    const model = value.trim(), { request, key, assertCurrent, sourceBinding } = prepareModelRequest(input);
    assertCurrent();
    if(input.testKind!=null&&!['connection','tools'].includes(input.testKind))throw new ModelDiscoveryError('INVALID_TEST','模型测试类型无效');
    const result = input.testKind==='tools'
      ? await require('./rea-model-tool-test.cjs').testModelTools({baseUrl:request.baseUrl,wireApi:request.wireApi,model,
          protocolCapabilities:normalizeModelProtocolCapabilities(input,null,request.wireApi),reasoningEffort:input.reasoningEffort??null}, { apiKey: key, assertCurrent, ...(fetchImpl ? { fetchImpl } : {}) })
      : await testModelConnection({ ...request, model }, { apiKey: key, assertCurrent, ...(fetchImpl ? { fetchImpl } : {}) });
    assertCurrent();
    return { ...result, sourceBinding, model };
  }
  function ensureStorage() {
    fs.mkdirSync(home, { recursive: true, mode: 0o700 });
    fs.mkdirSync(root, { mode: 0o700, recursive: true }); privateEntry(root, "directory");
    fs.mkdirSync(entries, { mode: 0o700, recursive: true }); privateEntry(entries, "directory");
  }
  function save(input) {
    const migratingDefault = input?.providerId === DEFAULT_ID;
    const manifest = loadManifest(), providerId = input?.providerId == null || migratingDefault ? randomUUID() : checkedId(input.providerId);
    if (migratingDefault && input.expectedRevision !== defaultRevision()) throw Error("默认连接已变化，请重新打开配置");
    const reference = manifest.providers.find(row => row.id === providerId), previous = reference ? readEntry(reference) : null;
    if (input?.providerId && !migratingDefault && !previous) throw Error("模型连接已变化，请重新打开");
    if (previous && input.expectedRevision !== previous.revision) throw Error("聊天模型连接已变化，请重新打开");
    if (!previous && manifest.providers.length >= MAX_PROVIDERS) throw Error("最多保存 32 个聊天模型连接");
    const data = normalizeConnection(migratingDefault ? { ...input, models: input.models.map(model => ({ ...model, id: undefined })) } : input, previous), revision = randomUUID();
    const keepKey = previous && previous.baseUrl === data.baseUrl && previous.wireApi === data.wireApi && input.removeKey !== true;
    const defaultSettings = migratingDefault ? loadDefaultSettings() : null;
    const key = input.removeKey === true ? "" : input.apiKey?.trim() || (keepKey && previous.hasApiKey ? readDiscoveryKey(previous.directory)
      : migratingDefault && defaultSettings.baseUrl === data.baseUrl && defaultSettings.wireApi === data.wireApi ? readDefaultKey() : "");
    if (key.length > 8192 || /[\r\n\0]/.test(key)) throw Error("模型密钥文件无效");
    ensureStorage();
    const providerRoot = path.join(entries, providerId); fs.mkdirSync(providerRoot, { mode: 0o700, recursive: true }); privateEntry(providerRoot, "directory");
    const directory = path.join(providerRoot, revision); fs.mkdirSync(directory, { mode: 0o700 });
    let committed = false;
    try {
      writePrivate(path.join(directory, "provider.json"), JSON.stringify({ ...data, id: providerId, revision }) + "\n");
      if (key) writePrivate(path.join(directory, "provider.key"), key);
      const providers = [...manifest.providers], index = providers.findIndex(row => row.id === providerId), next = { id: providerId, revision };
      if (index < 0) providers.push(next); else providers[index] = next;
      atomicJson(manifestPath, { ...manifest, version: 1, revision: manifest.revision + 1, providers,
        ...(migratingDefault ? { defaultMigration: { providerId, modelId: data.models[0]?.id ?? null, sourceModel: defaultSettings.model },
          preferredSelection: manifest.preferredSelection && manifest.preferredSelection.providerId !== DEFAULT_ID ? manifest.preferredSelection : data.models[0] ? { providerId, modelId: data.models[0].id } : null } : {}) }); committed = true;
    } finally { if (!committed) fs.rmSync(directory, { recursive: true, force: true }); }
    // The manifest is the sole commit point; crash leftovers are never selected.
    if (previous) { try { fs.rmSync(previous.directory, { recursive: true, force: true }); } catch {} }
    const snapshot = publishChange();
    return { provider: publicEntry({ ...data, id: providerId, revision, directory, hasApiKey: Boolean(key) }), snapshot };
  }
  function remove(input) {
    const providerId = checkedId(input?.providerId), manifest = loadManifest(), reference = manifest.providers.find(row => row.id === providerId);
    if (!reference) throw Error("聊天模型连接不存在");
    if (input.expectedRevision !== reference.revision) throw Error("聊天模型连接已变化，请重新打开");
    entryPath(reference);
    atomicJson(manifestPath, { ...manifest, version: 1, revision: manifest.revision + 1, providers: manifest.providers.filter(row => row.id !== providerId) });
    // Delete only the exact app-owned provider directory after removing its index.
    try { fs.rmSync(path.join(entries, providerId), { recursive: true, force: true }); } catch { throw Error("连接已从目录移除，但本地密钥文件清理失败"); }
    return publishChange();
  }
  function setDefault(input) {
    const manifest = loadManifest();
    if (input?.expectedCatalogRevision !== manifest.revision) throw Error("模型目录已变化，请刷新后再设置首选模型");
    const preferredSelection = checkedSelection(input.selection);
    ensureStorage(); atomicJson(manifestPath, { ...manifest, revision: manifest.revision + 1, preferredSelection });
    return publishChange();
  }
  function setEnabled(input) {
    if (typeof input?.enabled !== "boolean") throw Error("启用状态无效");
    if (input.providerId === DEFAULT_ID) {
      const manifest = loadManifest(); if (input.expectedCatalogRevision !== manifest.revision) throw Error("模型目录已变化，请刷新后再修改");
      if (input.modelId != null && input.modelId !== DEFAULT_ID) throw Error("模型标识无效");
      ensureStorage(); atomicJson(manifestPath, { ...manifest, revision: manifest.revision + 1,
        defaultProvider: { ...(manifest.defaultProvider ?? {}), [input.modelId ? "modelEnabled" : "enabled"]: input.enabled } });
      return publishChange();
    }
    const entry = read(input); if (input.expectedRevision !== entry.revision) throw Error("模型连接已变化，请重新打开");
    if (input.modelId != null && !entry.models.some(row => row.id === input.modelId)) throw Error("模型标识无效");
    const result = save({ ...entry, providerId: entry.id, expectedRevision: entry.revision,
      ...(input.modelId ? { models: entry.models.map(row => row.id === input.modelId ? { ...row, enabled: input.enabled } : row) } : { enabled: input.enabled }) });
    return result.snapshot;
  }
  function resolveWorkModel(slug) {
    if (slug === "chatnpd_default") return resolve({ providerId: DEFAULT_ID, modelId: DEFAULT_ID });
    const row = publicSnapshot().enabledModels.find(row => row.workModelId === slug);
    if (!row) throw Error("所选模型已移除或停用，请重新选择");
    return resolve(row.selection);
  }
  function resolveLegacyDefaultModel(slug) {
    const manifest = loadManifest(), alias = manifest.defaultMigration;
    if (!alias || alias.sourceModel !== slug) return null;
    return resolve({ providerId: alias.providerId, modelId: alias.modelId });
  }
  // Endpoint facts the Work catalog needs per enabled row (never the key).
  function workEndpoints(snapshot) {
    const manifest = loadManifest(), endpoints = new Map();
    if (snapshot.providers.some(row => row.id === DEFAULT_ID)) { const settings = loadDefaultSettings(); endpoints.set(DEFAULT_ID, { baseUrl: settings.baseUrl, protocolCapabilities: settings.protocolCapabilities ?? null }); }
    for (const reference of manifest.providers) { const entry = readEntry(reference); endpoints.set(entry.id, { baseUrl: entry.baseUrl, models: new Map(entry.models.map(model => [model.id, model])) }); }
    return endpoints;
  }
  // Mirrors the original catalog's tool profile where this app can carry it.
  // Chat Completions and Anthropic rows go through the compatible gateway,
  // which carries Responses custom/freeform tools (code mode exec, freeform
  // apply_patch) in a strict single-field {input} JSON shell. A Responses row
  // is forwarded unchanged, so custom tools are assumed only for the official
  // OpenAI endpoint. A model explicitly without function tools gets neither.
  function workToolProfile(row, endpoints) {
    const endpoint = endpoints.get(row.providerId) ?? {}, saved = endpoint.models?.get(row.id);
    let cap = null;
    try { cap = resolveModelProtocolCapabilities({ baseUrl: endpoint.baseUrl, wireApi: row.wireApi, model: row.model, protocolCapabilities: saved ? saved.protocolCapabilities ?? null : endpoint.protocolCapabilities ?? null }); } catch {}
    const functionCalling = cap?.functionCalling ?? "unknown";
    // Code mode (all tools through a JavaScript exec) is what the original
    // OpenAI models are trained for; third-party models keep direct function
    // tools, which the compatible gateway already carries in Work.
    const customTools = functionCalling !== false && cap?.family === "openai";
    // multiAgentV2 is the saved per-model switch and "on" always wins. A saved
    // "off" cannot be told apart from the untouched UI default, so a model with
    // confirmed function calling follows the original catalog (v2). The
    // config-level multi_agent_v2 feature is still written only from the switch.
    return { functionCalling, tool_mode: customTools ? "code_mode_only" : null,
      multi_agent_version: row.multiAgentV2 === true || functionCalling === true ? "v2" : null };
  }
  function workCatalogJSON() {
    const template = JSON.parse(fs.readFileSync(path.join(__dirname, "rea-model-template.json"), "utf8")).models[0];
    const messages = originalModelMessages();
    const snapshot = publicSnapshot(), endpoints = workEndpoints(snapshot);
    return JSON.stringify({ models: snapshot.enabledModels.map((row, index) => { const tools = workToolProfile(row, endpoints); return { ...template, ...modelReasoningFields(row.model, row, row.wireApi), slug: row.workModelId,
      display_name: row.model, description: row.providerName, context_window: row.contextWindow, max_context_window: row.contextWindow,
      input_modalities: row.supportsImages ? ["text", "image"] : ["text"], apply_patch_tool_type: row.supportsFileEdits ? "freeform" : null,
      tool_mode: tools.tool_mode, multi_agent_version: tools.multi_agent_version, ...(messages ? { model_messages: modelMessagesForToolMode(messages, tools.tool_mode) } : {}), priority: index }; }) }, null, 2) + "\n";
  }
  const workCatalogPath = path.join(root, "work-catalog.json");
  function syncWorkCatalog() { ensureStorage(); const text = workCatalogJSON(); const temporary = `${workCatalogPath}.${randomUUID()}.tmp`; try { writePrivate(temporary, text); fs.renameSync(temporary, workCatalogPath); } finally { fs.rmSync(temporary, { force: true }); } return workCatalogPath; }
  function publishChange() { const snapshot = publicSnapshot(); syncWorkCatalog(); try { onChanged?.(snapshot); } catch {} return snapshot; }
  return { publicSnapshot, checkedSelection, resolve, resolveAnthropicCompactionCapability, read, save, remove, fetchModels, testModel, setDefault, setEnabled, resolveWorkModel, resolveLegacyDefaultModel,
    workModels: () => publicSnapshot().enabledModels, workCatalogJSON, syncWorkCatalog, workCatalogPath };
}
function installChatProviderCatalog({ ipcMain, trusted, ...options }) {
  const catalog = options.catalog ?? createChatProviderCatalog(options);
  ipcMain.handle("rea:chat-provider:list", event => { trusted(event); return catalog.publicSnapshot(); });
  ipcMain.handle("rea:chat-provider:read", (event, input) => { trusted(event); return catalog.read(input); });
  ipcMain.handle("rea:chat-provider:save", (event, input) => { trusted(event); return catalog.save(input); });
  ipcMain.handle("rea:chat-provider:remove", (event, input) => { trusted(event); return catalog.remove(input); });
  ipcMain.handle("rea:chat-provider:fetch-models", (event, input) => { trusted(event); return catalog.fetchModels(input); });
  ipcMain.handle("rea:chat-provider:test-model", (event, input) => { trusted(event); return catalog.testModel(input); });
  ipcMain.handle("rea:chat-provider:set-default", (event, input) => { trusted(event); return catalog.setDefault(input); });
  ipcMain.handle("rea:chat-provider:set-enabled", (event, input) => { trusted(event); return catalog.setEnabled(input); });
  ipcMain.handle("rea:chat-provider:work-models", event => { trusted(event); return catalog.workModels(); });
  return catalog;
}
module.exports = { createChatProviderCatalog, installChatProviderCatalog, normalizeConnection, DEFAULT_ID, workModelId, presetContextWindow, effectiveContextWindow, KNOWN_CONTEXT_WINDOWS };
