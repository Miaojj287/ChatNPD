"use strict";

const { createHash } = require("node:crypto");
const { reasoningForModel } = require("./rea-model-reasoning.cjs");
const {normalizeModelProtocolCapabilities}=require("./rea-chat-model-protocol-capabilities.cjs");
const record = value => value !== null && typeof value === "object" && !Array.isArray(value);
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const protocols = new Set(["responses", "openai-chat-completions", "anthropic-messages"]);
const clone = value => JSON.parse(JSON.stringify(value));
const hash = value => createHash("sha256").update(JSON.stringify(value)).digest("hex");
const fail = (code, message) => Object.assign(Error(message), { code });
function checkedAgentModelSelection(value) {
  if (!record(value) || Object.keys(value).some(key => !["providerId", "modelId"].includes(key))
    || !(value.providerId === "default" && value.modelId === "default")
      && (!UUID.test(value.providerId ?? "") || !UUID.test(value.modelId ?? ""))) {
    throw fail("CHILD_MODEL_SELECTION", "子任务模型须来自已启用模型目录");
  }
  return { providerId: value.providerId, modelId: value.modelId };
}
const sameSelection = (first, second) => first?.providerId === second?.providerId && first?.modelId === second?.modelId;
const safeName = (value, maximum) => typeof value === "string" && value.length > 0 && value.length <= maximum && !/[\0\r\n]/.test(value);
function checkedResolvedModel(value, selection, choice) {
  const settings = value?.settings;
  if (!record(settings) || !sameSelection(value.selection, selection) || !protocols.has(settings.wireApi)
    || !safeName(settings.model, 120) || settings.model !== choice.model || settings.wireApi !== choice.wireApi
    || typeof value.key !== "string" || value.key.length > 8192 || /[\0\r\n]/.test(value.key)
    || !Number.isInteger(settings.contextWindow) || settings.contextWindow < 8192 || settings.contextWindow > 2000000) {
    throw fail("CHILD_MODEL_RESOLUTION", "子任务模型的已启用连接身份无法核对");
  }
  let url; try { url = new URL(settings.baseUrl); } catch { throw fail("CHILD_MODEL_RESOLUTION", "子任务模型连接地址无效"); }
  if (!["https:", "http:"].includes(url.protocol) || url.username || url.password || url.search || url.hash
    || url.protocol === "http:" && !["127.0.0.1", "localhost", "[::1]"].includes(url.hostname)) {
    throw fail("CHILD_MODEL_RESOLUTION", "子任务模型连接地址不受支持");
  }
  return value;
}
function agentModelFingerprint({ settings, key, selection }) {
  return hash({ selection, model: settings.model, baseUrl: settings.baseUrl, wireApi: settings.wireApi,
    contextWindow: settings.contextWindow, reasoningEfforts: settings.reasoningEfforts ?? [],
    defaultReasoningEffort: settings.defaultReasoningEffort ?? null, protocolCapabilities:settings.protocolCapabilities??null, providerType:settings.providerType??null, keyHash: hash(key) });
}
function privateChildSettings(resolved, requestedEffort) {
  const source = reasoningForModel(resolved.settings, requestedEffort);
  // An enabled model's own writable/background/image capabilities are never
  // inherited by this read-only child. No provider extras or permission roots
  // are copied into the request settings.
  return Object.freeze({ name: source.name ?? "", model: source.model, baseUrl: source.baseUrl, wireApi: source.wireApi,
    contextWindow: source.contextWindow, providerType:source.providerType??null, protocolOrigin:source.protocolOrigin??null, protocolCapabilities:normalizeModelProtocolCapabilities(source,null,source.wireApi), reasoningEffort: source.reasoningEffort,
    reasoningEfforts: Object.freeze([...(source.reasoningEfforts ?? [])]), defaultReasoningEffort: source.defaultReasoningEffort ?? null,
    autoCompactTokenLimit: null, supportsImages: false, supportsImageGeneration: false,
    supportsBackgroundResponses: false, supportsFileEdits: false, multiAgentV2: false });
}

/** Main-process only. The callbacks resolve this app's already enabled public
 * model identities; they must not discover services or fall back to another
 * model. Keys remain inside a lease closure and never appear in its public DTO. */
function createReadOnlyAgentModels({ listEnabledModels, resolveSelection }) {
  if (typeof listEnabledModels !== "function" || typeof resolveSelection !== "function") throw TypeError("Read-only agent model callbacks are required");
  const leases = new WeakMap();
  function choices() {
    const input = listEnabledModels();
    if (!Array.isArray(input) || input.length > 1024) throw fail("CHILD_MODEL_CATALOG", "已启用模型目录无法读取");
    const rows = [], seen = new Set();
    for (const row of input) {
      if (!record(row) || row.enabled === false || row.providerEnabled === false) continue;
      const selection = checkedAgentModelSelection(row.selection ?? { providerId: row.providerId, modelId: row.id });
      const key = JSON.stringify(selection);
      if (seen.has(key)) throw fail("CHILD_MODEL_CATALOG", "已启用模型目录存在重复身份");
      if (!safeName(row.model, 120) || !safeName(row.providerName, 80) || !protocols.has(row.wireApi)) throw fail("CHILD_MODEL_CATALOG", "已启用模型目录格式无效");
      seen.add(key);
      rows.push({ selection, model: row.model, providerName: row.providerName, wireApi: row.wireApi });
    }
    return rows;
  }
  function select(selection) {
    const checked = checkedAgentModelSelection(selection), choice = choices().find(row => sameSelection(row.selection, checked));
    if (!choice) throw fail("CHILD_MODEL_DISABLED", "子任务模型连接或模型已停用，请创建新的只读任务");
    const resolved = checkedResolvedModel(resolveSelection(checked), checked, choice);
    return { resolved, choice };
  }
  function assertLease(lease) {
    const data = leases.get(lease);
    if (!data || data.closed) throw fail("CHILD_MODEL_LEASE", "子任务模型租约已结束");
    data.assertParent();
    const current = select(data.selection);
    if (agentModelFingerprint(current.resolved) !== data.fingerprint) throw fail("CHILD_MODEL_CHANGED", "子任务模型连接或配置已变化，原任务不会换用另一模型");
    return data;
  }
  return Object.freeze({
    publicModels: () => clone(choices()),
    selectionSchema: () => ({ type: "object", properties: { providerId: { type: "string" }, modelId: { type: "string" } },
      required: ["providerId", "modelId"], additionalProperties: false,
      description: "Optional enabled model selection from list_agent_models. Omit to keep the parent's model. Never accepts a raw model name, URL or key." }),
    createLease({ parentSelection, selection, parentReasoningEffort = null, expectedFingerprint = null, assertParent }) {
      if (typeof assertParent !== "function") throw TypeError("Parent ownership check is required");
      assertParent();
      const chosen = checkedAgentModelSelection(selection ?? parentSelection), { resolved, choice } = select(chosen);
      const requestedEffort = sameSelection(chosen, parentSelection) ? parentReasoningEffort : null;
      const settings = privateChildSettings(resolved, requestedEffort), fingerprint = agentModelFingerprint(resolved);
      if (expectedFingerprint != null && expectedFingerprint !== fingerprint) throw fail("CHILD_MODEL_CHANGED", "旧子任务模型连接身份已变化，请创建新的只读任务");
      const publicValue = Object.freeze({ version: 1, modelSelection: Object.freeze(clone(chosen)), model: choice.model,
        providerName: choice.providerName, wireApi: choice.wireApi, reasoningEffort: settings.reasoningEffort,
        configIdentity: fingerprint, readOnly: true });
      const lease = Object.freeze({ public: publicValue });
      leases.set(lease, { selection: chosen, settings, key: resolved.key, fingerprint, assertParent, closed: false });
      assertLease(lease);
      return lease;
    },
    assertCurrent: lease => { assertLease(lease); },
    // Only the owning runner calls this in main. It is deliberately not a
    // property on the public DTO or an IPC/model tool response.
    requestCredentials: lease => { const data = assertLease(lease); return { settings: data.settings, key: data.key }; },
    close: lease => { const data = leases.get(lease); if (!data || data.closed) return false; data.closed = true; data.key = ""; leases.delete(lease); return true; },
  });
}

module.exports = { createReadOnlyAgentModels, checkedAgentModelSelection, agentModelFingerprint };
