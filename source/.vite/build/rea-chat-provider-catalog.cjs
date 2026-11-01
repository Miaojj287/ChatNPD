"use strict";

// Saved connections and enabled models are shared by Chat and Work.
// Only the main process resolves a public provider/model ID to its own keyfile.
const fs = require("node:fs");
const path = require("node:path");
const os = require("node:os");
const { randomUUID, createHash } = require("node:crypto");
const { fetchRemoteModels, normalizeDiscoveryRequest, checkedApiKey, ModelDiscoveryError } = require("./rea-model-discovery.cjs");
const { testModelConnection } = require("./rea-model-connection-test.cjs");
const { modelReasoningFields, normalizeModelReasoning } = require("./rea-model-reasoning.cjs");
const DEFAULT_ID = "default";
const MAX_PROVIDERS = 32, MAX_MODELS = 32, MAX_JSON_BYTES = 256 * 1024;
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/;
const protocolNames = ["responses", "openai-chat-completions", "anthropic-messages"];
const providerTypes = ["openai", "anthropic", "glm", "deepseek", "doubao", "minimax", "kimi", "custom"];
const workModelId = (providerId, modelId) => providerId === DEFAULT_ID ? "chatnpd_default" : `chatnpd_${providerId}_${modelId}`;
function inferProviderType(baseUrl) {
  let host; try { host = new URL(baseUrl).hostname; } catch { return "custom"; }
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
    if (used.has(id) || slugs.has(model)) throw Error("同一连接中的模型不能重复");
    if (!Number.isInteger(contextWindow) || contextWindow < 8192 || contextWindow > 2000000) throw Error("上下文窗口须为 8192–2000000 的整数");
    if (row.supportsImages !== undefined && typeof row.supportsImages !== "boolean") throw Error("图像能力设置无效");
    if (row.enabled !== undefined && typeof row.enabled !== "boolean") throw Error("模型启用设置无效");
    if (row.supportsFileEdits !== undefined && typeof row.supportsFileEdits !== "boolean") throw Error("文件修改能力设置无效");
    if (row.multiAgentV2 !== undefined && typeof row.multiAgentV2 !== "boolean") throw Error("多智能体能力设置无效");
    used.add(id); slugs.add(model);
    const old = previous?.models?.find(value => value.id === id);
    return { id, model, contextWindow, supportsImages: row.supportsImages === true,
      enabled: row.enabled ?? old?.enabled ?? true, supportsFileEdits: row.supportsFileEdits ?? old?.supportsFileEdits ?? false,
      multiAgentV2: row.multiAgentV2 ?? old?.multiAgentV2 ?? false, ...normalizeModelReasoning({ ...row, model }, old, input.wireApi) };
  });
  if (input.apiKey !== undefined && (typeof input.apiKey !== "string" || input.apiKey.length > 8192 || /[\r\n\0]/.test(input.apiKey))) throw Error("API Key 格式无效");
  if (input.removeKey !== undefined && typeof input.removeKey !== "boolean") throw Error("密钥移除设置无效");
  return { name, baseUrl: url.href.replace(/\/+$/, ""), wireApi: input.wireApi, models,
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
      models: [{ id: DEFAULT_ID, model: settings.model, contextWindow: settings.contextWindow ?? 32768, supportsImages: settings.supportsImages === true,
        enabled: manifest.defaultProvider?.modelEnabled !== false, supportsFileEdits: settings.supportsFileEdits === true, multiAgentV2: settings.multiAgentV2 === true, ...normalizeModelReasoning(settings, null, settings.wireApi) }] };
  }
  function publicEntry(entry) {
    return { id: entry.id, revision: entry.revision, name: entry.name, wireApi: entry.wireApi, hasApiKey: entry.hasApiKey,
      isDefault: false, editable: true, enabled: entry.enabled, providerType: entry.providerType, models: entry.models };
  }
  function publicSnapshot() {
    const manifest = loadManifest(), fallback = defaultProvider(manifest);
    const providers = [...(fallback ? [fallback] : []), ...manifest.providers.map(reference => publicEntry(readEntry(reference)))];
    const enabledModels = providers.filter(row => row.enabled !== false).flatMap(provider => provider.models.filter(model => model.enabled !== false).map(model => ({ ...model,
      providerId: provider.id, providerName: provider.name, wireApi: provider.wireApi, providerType: provider.providerType,
      workModelId: workModelId(provider.id, model.id), selection: { providerId: provider.id, modelId: model.id } })));
    const preferred = manifest.preferredSelection;
    const defaultSelection = enabledModels.find(row => row.providerId === preferred?.providerId && row.id === preferred?.modelId)?.selection ?? enabledModels[0]?.selection ?? null;
    const alias = manifest.defaultMigration;
    const migrated = alias ? enabledModels.find(row => row.providerId === alias.providerId && row.id === alias.modelId)?.selection : null;
    return { version: 1, revision: manifest.revision, providers, enabledModels, defaultSelection,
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
    if (chosen.providerId === DEFAULT_ID) return { settings: loadDefaultSettings(), key: readDefaultKey(), selection: chosen };
    const reference = loadManifest().providers.find(row => row.id === chosen.providerId), entry = readEntry(reference), model = entry.models.find(row => row.id === chosen.modelId);
    const key = entry.hasApiKey ? readDiscoveryKey(entry.directory) : "";
    return { settings: { name: entry.name, baseUrl: entry.baseUrl, wireApi: entry.wireApi, model: model.model, contextWindow: model.contextWindow,
      supportsImages: model.supportsImages, supportsFileEdits: model.supportsFileEdits, multiAgentV2: model.multiAgentV2, reasoningEfforts: model.reasoningEfforts, defaultReasoningEffort: model.defaultReasoningEffort }, key, selection: chosen };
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
  function defaultRevision() { return createHash("sha256").update(JSON.stringify(loadDefaultSettings())).update(createHash("sha256").update(readDefaultKey()).digest()).digest("hex"); }
  function prepareModelRequest(input) {
    const request = normalizeDiscoveryRequest(input), providerId = input.providerId;
    if (providerId !== undefined && providerId !== DEFAULT_ID && (typeof providerId !== "string" || !UUID.test(providerId))) throw new ModelDiscoveryError("INVALID_PROVIDER", "模型连接标识无效");
    const revisionPattern = providerId === DEFAULT_ID ? /^[a-f0-9]{64}$/ : UUID;
    if (input.expectedRevision !== undefined && (typeof input.expectedRevision !== "string" || !revisionPattern.test(input.expectedRevision))) throw new ModelDiscoveryError("INVALID_REVISION", "模型连接版本无效，请重新打开连接");
    if (providerId === undefined && input.expectedRevision !== undefined) throw new ModelDiscoveryError("INVALID_REVISION", "模型连接版本无效，请重新打开连接");
    let key = request.removeKey ? "" : request.apiKey, assertCurrent = () => {};
    const changed = () => { throw new ModelDiscoveryError("STALE_PROVIDER", "模型连接已变化，请重新打开连接后拉取"); };
    // Every existing Chat draft is revision-checked, including one with a new key.
    // Discovery does not require a connection name or any saved model selection.
    try {
      if (providerId !== undefined && providerId !== DEFAULT_ID) {
        const reference = loadManifest().providers.find(row => row.id === providerId);
        if (!reference || input.expectedRevision !== reference.revision) changed();
        const entry = readEntry(reference);
        assertCurrent = () => {
          try {
            const current = loadManifest().providers.find(row => row.id === providerId);
            if (!current || current.revision !== entry.revision) changed();
            const data = readEntry(current);
            if (data.baseUrl !== entry.baseUrl || data.wireApi !== entry.wireApi) changed();
          } catch (error) {
            if (error instanceof ModelDiscoveryError) throw error;
            throw new ModelDiscoveryError("STORAGE", "已保存模型连接无法安全读取，请重新打开连接");
          }
        };
        if (!key && !request.removeKey && entry.baseUrl === request.baseUrl && entry.wireApi === request.wireApi && entry.hasApiKey) key = readDiscoveryKey(entry.directory);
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
          if (saved.baseUrl === request.baseUrl && saved.wireApi === request.wireApi) {
            key = checkedApiKey(readDefaultKey());
          }
        }
      }
    } catch (error) {
      if (error instanceof ModelDiscoveryError) throw error;
      throw new ModelDiscoveryError("STORAGE", "已保存模型连接无法安全读取，请重新打开连接");
    }
    assertCurrent();
    // Binding describes the requested service, never a model brand returned by it.
    return { request, key, assertCurrent, sourceBinding: { providerId: providerId ?? null, baseUrl: request.baseUrl, wireApi: request.wireApi,
      modelsEndpoint: new URL(`${request.baseUrl}/models`).href } };
  }
  async function fetchModels(input) {
    const { request, key, assertCurrent, sourceBinding } = prepareModelRequest(input);
    const result = await fetchRemoteModels(request, { apiKey: key, assertCurrent, ...(fetchImpl ? { fetchImpl } : {}) });
    assertCurrent();
    return { ...result, sourceBinding };
  }
  async function testModel(input) {
    const value = input?.model;
    if (typeof value !== "string" || !value.trim() || value.length > 120 || /[\x00-\x1f\x7f]/.test(value) ||
        typeof value.isWellFormed === "function" && !value.isWellFormed()) throw new ModelDiscoveryError("INVALID_MODEL", "请选择或填写有效的模型 ID（最多120个字符）");
    const model = value.trim(), { request, key, assertCurrent, sourceBinding } = prepareModelRequest(input);
    assertCurrent();
    const result = await testModelConnection({ ...request, model }, { apiKey: key, assertCurrent, ...(fetchImpl ? { fetchImpl } : {}) });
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
    return { provider: publicEntry({ ...data, id: providerId, revision, hasApiKey: Boolean(key) }), snapshot };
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
  function workCatalogJSON() {
    const template = JSON.parse(fs.readFileSync(path.join(__dirname, "rea-model-template.json"), "utf8")).models[0];
    const snapshot = publicSnapshot();
    return JSON.stringify({ models: snapshot.enabledModels.map((row, index) => ({ ...template, ...modelReasoningFields(row.model, row, row.wireApi), slug: row.workModelId,
      display_name: row.model, description: row.providerName, context_window: row.contextWindow, max_context_window: row.contextWindow,
      input_modalities: row.supportsImages ? ["text", "image"] : ["text"], apply_patch_tool_type: row.supportsFileEdits ? "freeform" : null,
      multi_agent_version: row.multiAgentV2 ? "v2" : null, priority: index })) }, null, 2) + "\n";
  }
  const workCatalogPath = path.join(root, "work-catalog.json");
  function syncWorkCatalog() { ensureStorage(); const text = workCatalogJSON(); const temporary = `${workCatalogPath}.${randomUUID()}.tmp`; try { writePrivate(temporary, text); fs.renameSync(temporary, workCatalogPath); } finally { fs.rmSync(temporary, { force: true }); } return workCatalogPath; }
  function publishChange() { const snapshot = publicSnapshot(); syncWorkCatalog(); try { onChanged?.(snapshot); } catch {} return snapshot; }
  return { publicSnapshot, checkedSelection, resolve, read, save, remove, fetchModels, testModel, setDefault, setEnabled, resolveWorkModel, resolveLegacyDefaultModel,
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
module.exports = { createChatProviderCatalog, installChatProviderCatalog, normalizeConnection, DEFAULT_ID, workModelId };
