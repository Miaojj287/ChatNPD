import { YNt as jsxRuntime, XVt as reactRuntime, T6 as Button, D6 as initializeButton, MN as Dialog, IN as initializeDialog, AN as initializeDialogBody, wN as DialogBody, DN as DialogSection, EN as DialogHeader, FN as DialogTitle, TN as DialogFooter, ZN as Switch, QN as initializeSwitch, CT as Checkbox, wT as initializeCheckbox, GN as Menu, UN as Dropdown, XN as initializeMenu } from "./app-shared-2cae01273bae.js";
import { R2t as Input, V2t as initializeInputs } from "./app-initial-feb30b196d11.js";
import { n as RadioGroup, r as initializeRadioGroup } from "./radio-group-8aa19633699e.js";
import { t as SettingsSelectTrigger, i as initializeSettingsShared } from "./settings-shared-6738dbf8b0ed.js";
import ServerIcon from "./server-DPYShbKF-a5103c50cf29.js";
import KimiIcon from "./rea-model-provider-kimi.js";
import PlusIcon from "./plus-BgCJgEEs-b447f4fcfaf4.js";
import { REASONING_LEVELS } from "./rea-model-reasoning.js";
import { n as Badge, r as initializeBadge } from "./badge-454fef2eb8f7.js";
import { MODEL_PROVIDER_PRESETS, modelProviderPreset, localServiceHint, normalizeLocalBaseUrl } from "./rea-model-provider-presets.js";
import { modelDiscoveryMatchesDraft, isArkConnection, modelDiscoveryFailureMessage } from "./rea-chat-provider-discovery-state.js";

export function findChatModel(snapshot, selection) {
  const original = selection ?? snapshot?.defaultSelection;
  const selected = original ? snapshot?.selectionAliases?.[`${original.providerId}/${original.modelId}`] ?? original : null;
  if (!selected) return null;
  const provider = snapshot?.providers?.find(row => row.id === selected.providerId && row.enabled !== false);
  const model = provider?.models?.find(row => row.id === selected.modelId && row.enabled !== false);
  return model ? { ...model, providerId: provider.id, providerName: provider.name, wireApi: model.wireApi ?? provider.wireApi, connectionWireApi: provider.wireApi, selection: selected } : null;
}
// Why a selection is unusable: the connection or model still exists but is
// switched off ("disabled"), or it is gone ("removed").
export function chatModelSelectionIssue(snapshot, selection) {
  if (!selection || !snapshot || findChatModel(snapshot, selection)) return null;
  const selected = snapshot.selectionAliases?.[`${selection.providerId}/${selection.modelId}`] ?? selection;
  const provider = snapshot.providers?.find(row => row.id === selected.providerId);
  return provider?.models?.some(row => row.id === selected.modelId) ? "disabled" : "removed";
}
const protocols = { responses: "Responses API", "openai-chat-completions": "Chat Completions API", "anthropic-messages": "Anthropic Messages API" };
const modelWire = (model,draft) => model.wireApi ?? draft.wireApi;
// Capabilities the service itself declared in its model list
// (docs/MODEL_CAPABILITY_AUTODETECT_PLAN.md step 1). New imports adopt them
// with provenance; saved models are never changed, only compared.
const DECLARED_KEYS = Object.freeze(["supportsImages", "contextWindow", "modelMaxOutputTokens", "reasoningEfforts", "defaultReasoningEffort", "functionCalling"]);
function declaredCapabilities(row) {
  const caps = {};
  for (const key of DECLARED_KEYS.slice(0, 5)) if (row?.[key] !== undefined && row[key] !== null) caps[key] = row[key];
  if (typeof row?.protocolCapabilities?.functionCalling === "boolean") caps.functionCalling = row.protocolCapabilities.functionCalling;
  return caps;
}
function evidenceCapabilities(evidence) {
  const caps = {};
  for (const key of DECLARED_KEYS) { const entry = evidence?.[key]?.find(item => item.source === "models-api"); if (entry) caps[key] = entry.value; }
  return caps;
}
function capabilityEvidence(caps, confidence, observedAt) {
  const keys = Object.keys(caps);
  return keys.length ? Object.fromEntries(keys.map(key => [key, [{ value: caps[key], source: "models-api", observedAt, confidence }]])) : null;
}
function declaredSummary(caps) {
  const parts = [];
  if (caps.supportsImages !== undefined) parts.push(caps.supportsImages ? "图像输入" : "仅文本");
  if (caps.functionCalling !== undefined) parts.push(caps.functionCalling ? "工具调用" : "不支持工具");
  if (caps.reasoningEfforts?.length) parts.push(`推理 ${caps.reasoningEfforts.join("/")}${caps.defaultReasoningEffort ? `，默认 ${caps.defaultReasoningEffort}` : ""}`);
  if (caps.contextWindow) parts.push(`上下文 ${caps.contextWindow}`);
  if (caps.modelMaxOutputTokens) parts.push(`最大输出 ${caps.modelMaxOutputTokens}`);
  return parts.join(" · ");
}
function declaredConflicts(model, caps) {
  const conflicts = [], efforts = model.reasoningEfforts ?? [];
  if (caps.supportsImages !== undefined && (model.supportsImages === true) !== caps.supportsImages) conflicts.push("图像输入");
  if (typeof caps.functionCalling === "boolean" && typeof model.protocolCapabilities?.functionCalling === "boolean" && model.protocolCapabilities.functionCalling !== caps.functionCalling) conflicts.push("工具调用");
  if (caps.reasoningEfforts && (caps.reasoningEfforts.length !== efforts.length || caps.reasoningEfforts.some(level => !efforts.includes(level)))) conflicts.push("推理档位");
  else if (caps.defaultReasoningEffort && efforts.length && model.defaultReasoningEffort !== caps.defaultReasoningEffort) conflicts.push("默认推理强度");
  if (caps.contextWindow && Number(model.contextWindow) !== caps.contextWindow) conflicts.push("上下文长度");
  if (caps.modelMaxOutputTokens && model.maxOutputTokens != null && model.maxOutputTokens !== "" && Number(model.maxOutputTokens) > caps.modelMaxOutputTokens) conflicts.push("单次回复上限");
  return conflicts;
}
const blankModel = () => ({ model: "", wireApi: null, protocolCapabilities: null, contextWindow: 32768, maxOutputTokens: null, outputTokenParameter: null, autoCompactTokenLimit: null, supportsImages: false, supportsImageGeneration: false, supportsBackgroundResponses: false, supportsFileEdits: false, multiAgentV2: false, enabled: true });
const blankConnection = (preset, name, baseUrl) => ({ name: name ?? preset?.name ?? "", baseUrl: baseUrl ?? preset?.baseUrl ?? "", wireApi: preset?.wireApi ?? "openai-chat-completions", providerType: preset?.id ?? "custom", apiKey: "", removeKey: false, enabled: true, models: [] });
const publicDraft = value => ({ ...value, providerId: value.id, expectedRevision: value.revision, savedBaseUrl: value.baseUrl, savedWireApi: value.wireApi, apiKey: "", removeKey: false, models: value.models.map(row => ({ ...row })) });
// The main process keeps a saved key only while the address and API format are
// unchanged; editing either needs the key entered again.
const savedKeyKept = draft => !!draft?.hasApiKey && draft.removeKey !== true && draft.baseUrl === draft.savedBaseUrl && draft.wireApi === draft.savedWireApi;
const messageOf = error => String(error?.message ?? "").replace(/^Error invoking remote method '[^']+': (?:\w*Error: )?/, "");
const testKey = (model, index) => model.id ?? `new-model-${index}`;
const editorSnapshot = editor => JSON.stringify({ draft: { ...editor.draft, apiKey: editor.draft.apiKey ?? "" }, preferredModel: editor.preferredModel ?? null });
// Settings pages remount on every visit; reuse the last directory so saved
// connections never flash as unconfigured presets while it is re-read.
let lastCatalog = null;
function initializeComponents() { initializeBadge(); initializeButton(); initializeDialog(); initializeDialogBody(); initializeSwitch(); initializeCheckbox(); initializeMenu(); initializeInputs(); initializeRadioGroup(); initializeSettingsShared(); }
function ProviderArtwork({ provider, small = false }) {
  const J = jsxRuntime(), preset = modelProviderPreset(provider), size = small ? " rea-model-provider-artwork-sm" : "";
  const mask = preset ? `url("${new URL(preset.icon, import.meta.url).href}")` : null;
  if (preset?.id === "kimi") return J.jsx(KimiIcon, { className: `rea-model-provider-artwork${size} text-default`, "aria-hidden": true });
  if (preset?.colorIcon) return J.jsx("img", { src: new URL(preset.icon, import.meta.url).href, alt: "", "aria-hidden": true, className: `rea-model-provider-artwork${size}` });
  return preset ? J.jsx("span", { role: "img", "aria-hidden": true, className: `rea-model-provider-artwork${size} rea-model-provider-artwork-mask text-default`, style: { maskImage: mask, WebkitMaskImage: mask } }) : J.jsx(ServerIcon, { className: `rea-model-provider-artwork${size} text-default`, "aria-hidden": true });
}
const isLocalService = row => !!modelProviderPreset(row)?.local;
const withLocalHint = (message, draft) => { const hint = localServiceHint(modelProviderPreset(draft)); return hint ? `${/[。！？.!?]$/.test(message) ? message : `${message}。`}${hint}` : message; };
function connectionStatus(provider, local) {
  const total = provider.models.length, enabled = provider.models.filter(model => model.enabled !== false).length;
  if (provider.enabled === false) return { text: total ? `已停用 · 共 ${total} 个模型` : "已停用 · 尚未添加模型" };
  // Local services are probed on page load (QwenPaw: "未启动模型服务").
  if (local?.state === "offline") return { text: "本机服务未启动或无法连接", warn: true };
  if (local?.state === "running") return !total ? { text: `本机运行中 · 服务有 ${local.count} 个模型，尚未添加`, warn: true }
    : { text: `本机运行中 · ${enabled} 个模型可用` };
  if (!total) return { text: "尚未添加模型，暂不可用", warn: true };
  if (!enabled) return { text: `${total} 个模型均已关闭，暂不可用`, warn: true };
  return { text: enabled === total ? `${enabled} 个模型可用` : `${enabled} 个模型可用 · 共 ${total} 个` };
}

// Fixed original pets-settings ar/cr grid and card class names. The artwork
// becomes the provider's local SVG; its actions slot holds an independent switch
// for saved connections, or an add marker for presets that open a new connection.
function ProviderCard({ provider, status, preferredLine, checked, onOpen, onEnabled }) {
  const J = jsxRuntime(), h = J.jsx, hs = J.jsxs;
  return hs("div", { className: "relative flex min-h-40 flex-col items-center justify-center rounded-2xl border bg-surface text-center border-default rea-model-provider-card", children: [
    hs("button", { type: "button", className: "flex size-full min-h-40 cursor-interaction flex-col items-center justify-center gap-3 rounded-2xl p-4 focus-visible:outline focus-visible:outline-2 focus-visible:outline-offset-[-2px] focus-visible:outline-ring", onClick: onOpen, "aria-label": `配置 ${provider.name}`, children: [
      h(ProviderArtwork, { provider }), hs("div", { className: "flex flex-col gap-1", children: [h("div", { className: "text-sm font-medium text-default", children: provider.name }),
        h("div", { className: `text-sm ${status.warn ? "text-warning" : "text-secondary"}`, children: status.text }),
        preferredLine ? h("div", { className: "text-sm text-secondary rea-model-card-preferred", children: preferredLine }) : null] }),
    ] }),
    h("div", { className: "absolute top-3 right-3", children: h(Switch, { checked, onChange: onEnabled, ariaLabel: `启用 ${provider.name}`, size: "sm", tone: "neutral" }) }),
  ] });
}
// New connections: a compact row per provider so saved connections stay the focus.
function AddProviderCard({ provider, status, onOpen }) {
  const J = jsxRuntime(), h = J.jsx, hs = J.jsxs;
  return hs("button", { type: "button", className: "flex w-full cursor-interaction items-center gap-3 rounded-xl border border-default bg-surface px-3 py-2.5 text-start focus-visible:outline focus-visible:outline-2 focus-visible:outline-offset-[-2px] focus-visible:outline-ring rea-model-add-card", onClick: onOpen, "aria-label": `添加 ${provider.name} 连接`, children: [
    h(ProviderArtwork, { provider, small: true }),
    hs("span", { className: "flex min-w-0 flex-1 flex-col", children: [h("span", { className: "truncate text-sm font-medium text-default", children: provider.name }), h("span", { className: "truncate text-xs text-secondary", children: status.text })] }),
    h(PlusIcon, { className: "icon-sm shrink-0 text-secondary", "aria-hidden": true }),
  ] });
}
const modelName = row => row?.displayName || row?.model || "";
const modelLabel = row => row ? `${modelName(row)}（${row.providerName}）` : "";

export function ModelConnections({ snapshot, onChanged, onBusyChange }) {
  initializeComponents();
  const React = reactRuntime(), J = jsxRuntime(), h = J.jsx, hs = J.jsxs, bridge = globalThis.electronBridge?.reaChatProviders;
  const fieldId = React.useId();
  const [catalog, setCatalog] = React.useState(snapshot ?? lastCatalog), [query, setQuery] = React.useState("");
  const [editor, setEditor] = React.useState(null), [remote, setRemote] = React.useState(null), [remoteQuery, setRemoteQuery] = React.useState("");
  const [modelTests, setModelTests] = React.useState({}), testing = React.useRef(false);
  const editorRef = React.useRef(editor); editorRef.current = editor;
  const pendingModelFocus = React.useRef(null);
  const [expanded, setExpanded] = React.useState(null), [remove, setRemove] = React.useState(false), [discard, setDiscard] = React.useState(false), [removedModel, setRemovedModel] = React.useState(null);
  const [pendingToggle, setPendingToggle] = React.useState(null), [localStatus, setLocalStatus] = React.useState({}), autoPull = React.useRef(false);
  // busy: "loading" (directory read), "working" (writes; must finish), "probe" (pull/test; may be abandoned).
  const [busy, setBusy] = React.useState("loading"), [error, setError] = React.useState(""), [notice, setNotice] = React.useState("");
  const alive = React.useRef(false), generation = React.useRef(0), locked = Boolean(busy);
  React.useLayoutEffect(() => {
    if (remote || pendingModelFocus.current == null) return;
    const input = document.getElementById(`${fieldId}-model-${pendingModelFocus.current}`);
    if (!input) return;
    pendingModelFocus.current = null;
    input.focus({ preventScroll: true }); input.scrollIntoView({ block: "nearest", behavior: "smooth" });
  }, [editor, remote, expanded, fieldId]);
  React.useEffect(() => { onBusyChange?.(locked); }, [locked, onBusyChange]);
  React.useEffect(() => {
    alive.current = true; const token = ++generation.current;
    Promise.resolve().then(() => bridge?.list?.() ?? Promise.reject(Error("模型目录尚未加载")))
      .then(next => { if (alive.current && generation.current === token) { lastCatalog = next; setCatalog(next); onChanged?.(next); } })
      .catch(failure => { if (alive.current && generation.current === token) setError(failure.message || "无法读取模型配置"); })
      .finally(() => { if (alive.current && generation.current === token) setBusy(""); });
    return () => { alive.current = false; generation.current++; };
  }, [bridge]);
  function applyCatalog(value) { lastCatalog = value; setCatalog(value); onChanged?.(value); globalThis.dispatchEvent(new CustomEvent("chatnpd:model-catalog-changed")); }
  async function operation(run, kind = "working") {
    if (locked) return;
    const token = ++generation.current; setBusy(kind); setError(""); setNotice("");
    try { await run(() => alive.current && generation.current === token); }
    catch (failure) { if (alive.current && generation.current === token) setError(messageOf(failure) || "模型配置操作失败"); }
    finally { if (alive.current && generation.current === token) setBusy(""); }
  }
  // Pulls and tests only read; abandoning one ignores its late result.
  function stopWaiting() {
    if (busy !== "probe") return;
    generation.current++; testing.current = false; setBusy("");
    setModelTests(previous => Object.fromEntries(Object.entries(previous).filter(([, value]) => !value.pending)));
    setNotice("已停止等待，服务稍后返回的结果不会使用。");
  }
  const providers = catalog?.providers ?? [];
  // Probe each enabled local service once per saved revision; read-only.
  const localProbeKey = providers.filter(row => row.enabled !== false && row.revision && isLocalService(row)).map(row => `${row.id}:${row.revision}`).join(",");
  React.useEffect(() => {
    if (!localProbeKey || typeof bridge?.read !== "function" || typeof bridge?.fetchModels !== "function") return;
    let live = true;
    for (const item of localProbeKey.split(",")) {
      const providerId = item.split(":")[0];
      setLocalStatus(previous => ({ ...previous, [providerId]: { state: "checking" } }));
      Promise.resolve().then(async () => { const saved = await bridge.read({ providerId });
        const result = await bridge.fetchModels({ providerId, expectedRevision: saved.revision, baseUrl: saved.baseUrl, wireApi: saved.wireApi, apiKey: "", removeKey: false });
        return result.models.length; })
        .then(count => { if (live) setLocalStatus(previous => ({ ...previous, [providerId]: { state: "running", count } })); })
        .catch(() => { if (live) setLocalStatus(previous => ({ ...previous, [providerId]: { state: "offline" } })); });
    }
    return () => { live = false; };
  }, [localProbeKey]);
  // Opening a local connection lists the service's models right away.
  React.useEffect(() => { if (autoPull.current && editor && !locked && !remote) { autoPull.current = false; void pullModels(); } }, [editor, locked]);
  const enabledModels = catalog?.enabledModels ?? [];
  const defaultRow = enabledModels.find(row => row.providerId === catalog?.defaultSelection?.providerId && row.id === catalog?.defaultSelection?.modelId) ?? null;
  const savedPreferred = catalog?.savedPreferredSelection ?? (catalog?.defaultSelectionSource ? null : catalog?.defaultSelection) ?? null;
  const savedPreferredModel = savedPreferred ? providers.find(row => row.id === savedPreferred.providerId)?.models.find(row => row.id === savedPreferred.modelId) ?? null : null;
  const preferredUsable = catalog?.defaultSelectionSource ? catalog.defaultSelectionSource === "preferred" : !!defaultRow;
  const matches = row => !query.trim() || [row.name, ...row.models.map(model => model.model)].some(value => value.toLocaleLowerCase().includes(query.trim().toLocaleLowerCase()));
  const configured = providers.filter(matches);
  const addRows = [...MODEL_PROVIDER_PRESETS.map(preset => ({ ...preset, providerType: preset.id, id: `preset:${preset.id}`, isPreset: true, models: [],
    existing: providers.some(provider => modelProviderPreset(provider)?.id === preset.id && provider.providerType === preset.id) })),
    { id: "preset:custom", name: "自定义", providerType: "custom", isPreset: true, models: [], existing: false }].filter(matches);
  const button = (label, onClick, props = {}) => h(Button, { type: "button", color: "ghost", size: "toolbar", disabled: locked, onClick, ...props, children: label });
  function connectionName(preset) {
    const base = preset?.name ?? "";
    if (!base || !providers.some(row => row.name === base)) return base;
    for (let n = 2; ; n++) if (!providers.some(row => row.name === `${base} ${n}`)) return `${base} ${n}`;
  }
  async function openProvider(provider) {
    await operation(async current => {
      setEditor(null); setRemote(null); setRemove(false); setDiscard(false); setRemovedModel(null); setExpanded(null); setModelTests({});
      const preset = modelProviderPreset(provider);
      const draft = provider.isPreset ? blankConnection(provider.id === "preset:custom" ? null : preset, provider.id === "preset:custom" ? "" : connectionName(preset), preset?.id === "ollama" ? catalog?.localServiceDefaults?.ollama : undefined) : publicDraft(await bridge.read({ providerId: provider.id }));
      if (current()) {
        const chosen = savedPreferred && draft.providerId === savedPreferred.providerId ? draft.models.find(model => model.id === savedPreferred.modelId) : null;
        const next = { draft, showKey: false, preferredModel: chosen?.model ?? null, title: provider.isPreset ? `添加${provider.id === "preset:custom" ? "自定义" : ` ${provider.name} `}连接` : draft.name || "模型连接" };
        setEditor({ ...next, baseline: editorSnapshot(next) }); setRemote(null); setRemove(false); setExpanded(null);
        autoPull.current = provider.id !== "preset:custom" && !!preset?.local && draft.enabled !== false;
      }
    });
  }
  async function toggleProvider(provider, enabled) {
    if (locked) return;
    const before = defaultRow, wasPreferred = savedPreferred?.providerId === provider.id;
    setPendingToggle({ providerId: provider.id, enabled });
    try {
      await operation(async current => {
        const next = await bridge.setEnabled({ providerId: provider.id, enabled, expectedRevision: provider.revision, expectedCatalogRevision: catalog.revision });
        if (!current()) return;
        applyCatalog(next);
        const after = next.enabledModels?.find(row => row.providerId === next.defaultSelection?.providerId && row.id === next.defaultSelection?.modelId) ?? null;
        if (`${before?.providerId}/${before?.id}` === `${after?.providerId}/${after?.id}`) return;
        setNotice(!enabled && wasPreferred ? `已停用 ${provider.name}，首选模型暂不可用。新会话改用 ${after ? modelLabel(after) : "（无可用模型）"}；重新启用后恢复首选。`
          : enabled && wasPreferred && next.defaultSelectionSource === "preferred" ? `已启用 ${provider.name}，恢复首选模型 ${modelLabel(after)}。`
          : `新会话默认模型已改为 ${after ? modelLabel(after) : "（无可用模型）"}。`);
      });
    } finally { setPendingToggle(null); }
  }
  async function chooseDefault(row) {
    await operation(async current => {
      const next = await bridge.setDefault({ selection: row.selection ?? { providerId: row.providerId, modelId: row.id }, expectedCatalogRevision: catalog.revision });
      if (current()) { applyCatalog(next); setNotice(`首选模型已设为 ${modelLabel(row)}。`); }
    });
  }
  const dirty = !!editor && editorSnapshot(editor) !== editor.baseline;
  function closeEditor() { setEditor(null); setRemote(null); setRemoteQuery(""); setRemove(false); setDiscard(false); setRemovedModel(null); setError(""); }
  function requestClose() {
    if (busy === "working") return;
    if (busy === "probe") stopWaiting();
    // Leave the remove confirmation first so the discard prompt is visible.
    if (dirty) { setRemove(false); setDiscard(true); return; }
    closeEditor();
  }
  // Capabilities only Responses supports are switched off on a format change; say so.
  function reportDroppedCapabilities(models, wireApi) {
    if (wireApi === "responses") return;
    const lost = models.filter(model => model.supportsImageGeneration || model.supportsBackgroundResponses || model.autoCompactTokenLimit != null && model.autoCompactTokenLimit !== "");
    if (lost.length) setNotice(`${protocols[wireApi] ?? wireApi} 不支持图片生成、后台运行和自动压缩，已为 ${lost.length === 1 ? modelName(lost[0]) || "该模型" : `${lost.length} 个模型`}关闭这些设置。`);
  }
  function updateDraft(key, value) {
    setError(""); setDiscard(false);
    if (key === "wireApi" && editorRef.current) reportDroppedCapabilities(editorRef.current.draft.models.filter(model => !model.wireApi), value);
    if (["baseUrl", "wireApi", "apiKey", "removeKey"].includes(key)) { setRemote(null); setModelTests({}); }
    setEditor(previous => ({ ...previous, draft: { ...previous.draft, [key]: value,
    ...(key === "wireApi" && value !== "responses" ? { models:previous.draft.models.map(model=>model.wireApi?model:{...model,supportsImageGeneration:false,supportsBackgroundResponses:false,autoCompactTokenLimit:null}) } : {}) } })); }
  function updateModel(index, key, value) {
    setError(""); setDiscard(false);
    if (key === "wireApi" && editorRef.current?.draft.models[index]) reportDroppedCapabilities([editorRef.current.draft.models[index]], value ?? editorRef.current.draft.wireApi);
    setModelTests(previous => { const row = editorRef.current?.draft.models[index]; if (!row) return previous; const { [testKey(row, index)]: _, ...rest } = previous; return rest; });
    setEditor(previous => { const old = previous.draft.models[index]; return { ...previous,
      preferredModel: key === "model" && previous.preferredModel === old.model ? value : previous.preferredModel,
      draft: { ...previous.draft, models: previous.draft.models.map((row, i) => {
        if(i!==index)return row;
        const next={...row,[key]:value};
        if(key==='protocolCapabilities'||key==='wireApi')next.protocolCapabilitiesSource='configured';
        if(key==='wireApi'){
          const effective=value??previous.draft.wireApi;
          if(effective!=='responses'){next.supportsImageGeneration=false;next.supportsBackgroundResponses=false;}
          if(effective!==modelWire(row,previous.draft)){
            next.outputTokenParameter=null;
            next.autoCompactTokenLimit=null;
            if(next.protocolCapabilities){next.protocolCapabilities={...next.protocolCapabilities,reasoningMode:'auto'};delete next.protocolCapabilities.thinkingEnabled;delete next.protocolCapabilities.thinkingBudget;}
          }
        }
        return next;
      }) } }; });
  }
  async function save(event) {
    event.preventDefault(); if (!editor || locked || remove || discard) return;
    if (remote) { importModels(); return; }
    const value = editor;
    await operation(async current => {
      const result = await bridge.save({ ...value.draft, baseUrl: normalizeLocalBaseUrl(modelProviderPreset(value.draft), value.draft.baseUrl), models: value.draft.models.map(row => ({ ...row, contextWindow: Number(row.contextWindow), maxOutputTokens: row.maxOutputTokens == null || row.maxOutputTokens === "" ? null : Number(row.maxOutputTokens), autoCompactTokenLimit: row.autoCompactTokenLimit == null || row.autoCompactTokenLimit === "" ? null : Number(row.autoCompactTokenLimit) })) });
      let next = result.snapshot;
      if (value.preferredModel) {
        const chosen = result.provider.models.find(model => model.model === value.preferredModel && model.enabled !== false);
        if (chosen && result.provider.enabled !== false) next = await bridge.setDefault({ selection: { providerId: result.provider.id, modelId: chosen.id }, expectedCatalogRevision: next.revision });
      }
      if (current()) { applyCatalog(next); closeEditor(); setNotice("模型配置已保存，已启用模型可在聊天和工作会话中选择。"); }
    });
  }
  async function pullModels() {
    if (!editor || locked) return;
    let draft = editor.draft;
    const preset = modelProviderPreset(draft), baseUrl = normalizeLocalBaseUrl(preset, draft.baseUrl);
    if (baseUrl !== draft.baseUrl) { draft = { ...draft, baseUrl }; const next = { ...editor, draft }; editorRef.current = next; setEditor(next); }
    await operation(async current => {
      // A failed refresh cannot leave a previous directory looking current.
      setRemote(null); setRemoteQuery("");
      let result;
      try { result = await bridge.fetchModels({ ...(draft.providerId ? { providerId: draft.providerId, expectedRevision: draft.expectedRevision } : {}),
        baseUrl: draft.baseUrl, wireApi: draft.wireApi, apiKey: draft.apiKey, removeKey: draft.removeKey }); }
      catch (error) { throw Error(withLocalHint(modelDiscoveryFailureMessage(error, draft), draft)); }
      if (current()) {
        if (!modelDiscoveryMatchesDraft(result, draft) || !modelDiscoveryMatchesDraft(result, editorRef.current?.draft)) throw Error("模型列表不属于当前连接，请重新打开连接后拉取。");
        if(draft.wireApi==="anthropic-messages"&&draft.providerId){
          const refreshed=await bridge.read({providerId:draft.providerId});
          if(!current()||refreshed.revision!==draft.expectedRevision)throw Error("模型连接已变化，请重新打开连接。");
          setEditor(previous=>({...previous,draft:{...previous.draft,models:previous.draft.models.map(model=>{const saved=refreshed.models.find(row=>row.id===model.id&&row.model===model.model);return{...model,anthropicCompactionSupported:saved?.anthropicCompactionSupported===true,anthropicCompactionObservedAt:saved?.anthropicCompactionObservedAt??null};})}}));
          applyCatalog(await bridge.list());
        }
        // Local services: every new chat model is preselected (QwenPaw lists
        // the daemon's models automatically); embedding models are left out.
        const room = Math.max(0, 32 - draft.models.length);
        const selected = preset?.local ? result.models.filter(row => !draft.models.some(model => model.model === row.id) && !/embed/i.test(row.id)).map(row => row.id).slice(0, room) : [];
        if (preset?.local) setEditor(previous => ({ ...previous, serviceModels: result.models.map(row => row.id) }));
        const declared = Object.fromEntries(result.models.map(row => [row.id, declaredCapabilities(row)]).filter(([, caps]) => Object.keys(caps).length));
        setEditor(previous => ({ ...previous, declared }));
        setRemote({ ...result, selected });
      }
    }, "probe");
  }
  async function testModel(index, testKind="connection") {
    if (locked || testing.current || !editor) return;
    const draft = editor.draft, row = draft.models[index], model = row?.model?.trim();
    if (!model) return;
    testing.current = true;
    try {
      await operation(async current => {
        const key = testKey(row, index);
        setModelTests(previous => ({ ...previous, [key]: { pending: true, testKind } }));
        if (typeof bridge?.testModel !== "function") throw Error("当前应用尚未加载模型测试入口，请更新后重试。");
        let result;
        try {
          result = await bridge.testModel({ ...(draft.providerId ? { providerId: draft.providerId, expectedRevision: draft.expectedRevision } : {}),
            baseUrl: draft.baseUrl, wireApi: modelWire(row,draft), connectionWireApi: draft.wireApi, protocolCapabilities:row.protocolCapabilities??null, reasoningEffort:row.defaultReasoningEffort??null, testKind, apiKey: draft.apiKey, removeKey: draft.removeKey, model });
        } catch (failure) { throw Error(withLocalHint(modelDiscoveryFailureMessage(failure, draft), draft)); }
        if (!current()) return;
        if (!modelDiscoveryMatchesDraft(result, {...draft,wireApi:modelWire(row,draft)})
          || !modelDiscoveryMatchesDraft(result, {...editorRef.current?.draft,wireApi:modelWire(editorRef.current?.draft.models[index]??{},editorRef.current?.draft??{})})
          || result.model !== model || editorRef.current?.draft.models[index]?.model?.trim() !== model)
          throw Error("模型配置已变化，本次测试结果不能用于当前模型。");
        setModelTests(previous => ({ ...previous, [key]: { ...result, testKind } }));
      }, "probe");
    } finally { testing.current = false; setModelTests(previous => Object.fromEntries(Object.entries(previous).filter(([, value]) => !value.pending))); }
  }
  function addManualModel() {
    if (locked || !editorRef.current) return;
    const current = editorRef.current, models = current.draft.models;
    const empty = models.findIndex(model => !model.model?.trim()), index = empty < 0 ? models.length : empty;
    if (empty < 0 && models.length >= 32) return;
    pendingModelFocus.current = index;
    const next = { ...current, draft: { ...current.draft, models: empty < 0 ? [...models, blankModel()] : [...models] } };
    editorRef.current = next; setEditor(next); setExpanded(index); setError(""); setDiscard(false);
  }
  function removeModel(index) {
    const model = editorRef.current?.draft.models[index]; if (!model) return;
    // Index-keyed results of unsaved rows would shift onto other models.
    setModelTests(previous => Object.fromEntries(Object.entries(previous).filter(([key]) => !key.startsWith("new-model-") && key !== testKey(model, index))));
    setExpanded(null); setDiscard(false);
    const wasPreferred = !!model.model && editorRef.current.preferredModel === model.model;
    setRemovedModel({ model, index, wasPreferred });
    setEditor(previous => ({ ...previous, preferredModel: wasPreferred ? null : previous.preferredModel, draft: { ...previous.draft, models: previous.draft.models.filter((_, i) => i !== index) } }));
  }
  function undoRemoveModel() {
    if (!removedModel) return;
    const { model, index, wasPreferred } = removedModel;
    setEditor(previous => { const models = [...previous.draft.models]; models.splice(Math.min(index, models.length), 0, model);
      return { ...previous, preferredModel: wasPreferred ? model.model : previous.preferredModel, draft: { ...previous.draft, models } }; });
    setRemovedModel(null);
  }
  const remoteVisible = remote?.models.filter(row => !remoteQuery || row.id.toLowerCase().includes(remoteQuery.toLowerCase())) ?? [];
  const selectedAdditions = remote?.models.filter(row => remote.selected.includes(row.id) && !editor?.draft.models.some(model => model.model === row.id)) ?? [];
  const canImportModels = !!remote && selectedAdditions.length > 0 && (editor?.draft.models.length ?? 0) + selectedAdditions.length <= 32;
  function importModels(event) {
    event?.preventDefault();
    if (locked || !canImportModels) return;
    if (!modelDiscoveryMatchesDraft(remote, editor?.draft)) { setRemote(null); setError("当前连接已变化，请重新拉取模型列表后添加。"); return; }
    const additions = selectedAdditions.map(row => ({ ...blankModel(), model: row.id,
      contextWindow: Number.isInteger(row.contextWindow) && row.contextWindow >= 8192 && row.contextWindow <= 2000000 ? row.contextWindow : 32768, supportsImages: row.supportsImages === true, protocolCapabilities:row.protocolCapabilities??null, protocolCapabilitiesSource:row.protocolCapabilitiesSource,
      ...(Number.isSafeInteger(row.modelMaxOutputTokens) ? { modelMaxOutputTokens: row.modelMaxOutputTokens } : {}),
      ...(row.reasoningEfforts?.length ? { reasoningEfforts: row.reasoningEfforts, defaultReasoningEffort: row.reasoningEfforts.includes(row.defaultReasoningEffort) ? row.defaultReasoningEffort : row.reasoningEfforts.includes("medium") ? "medium" : row.reasoningEfforts[0] } : {}),
      capabilityEvidence: capabilityEvidence(declaredCapabilities(row), remote.capabilityConfidence === "high" ? "high" : "medium", remote.fetchedAt ?? new Date().toISOString()) }));
    if (editor.draft.models.length + additions.length > 32) { setError("一个连接最多保留 32 个模型，请减少选择。"); return; }
    setEditor(previous => ({ ...previous, draft: { ...previous.draft, models: [...previous.draft.models, ...additions] } })); setRemote(null); setRemoteQuery(""); setRemovedModel(null); setNotice(`已添加 ${additions.length} 个模型到当前配置，保存后生效。`);
  }
  async function removeProvider() {
    await operation(async current => { const next = await bridge.remove({ providerId: editor.draft.providerId, expectedRevision: editor.draft.expectedRevision }); if (current()) { applyCatalog(next); closeEditor(); setNotice("连接已移除，聊天和工作历史保持。"); } });
  }
  const field = (label, value, change, props = {}) => {
    const id = props.id ?? `${fieldId}-${label.replace(/\s+/g, "")}`;
    return hs("div", { className: "rea-model-field", children: [h("label", { htmlFor: id, children: label }), h(Input, { variant: "outlined", value: value ?? "", onChange: event => change(event.target.value), autoComplete: "off", spellCheck: false, disabled: locked, ...props, id })] });
  };
  const toggle = (label, value, change, props = {}) => hs("div", { className: "rea-model-toggle", children: [h("span", { children: label }), h(Switch, { checked: value === true, onChange: change, ariaLabel: label, disabled: locked, size: "sm", tone: "neutral", ...props })] });
  const selectField = (label,value,options,onSelect,id) => hs("div",{className:"rea-model-field",children:[h("span",{id,children:label}),h(Dropdown,{disabled:locked,matchTriggerWidth:true,contentWidth:"menuBounded",triggerButton:h(SettingsSelectTrigger,{type:"button",size:"formField",disabled:locked,"aria-label":label,children:options[value]??options.auto}),children:h(Menu.RadioGroup,{value,children:Object.entries(options).map(([key,text])=>h(Menu.RadioItem,{value:key,disabled:locked,onSelect:()=>onSelect(key),children:text},key))})})]});
  const declaredLine = (caps, model) => {
    const summary = declaredSummary(caps);
    if (!summary) return null;
    const conflicts = model ? declaredConflicts(model, caps) : [];
    return hs("div", { className: "rea-model-declared", "data-model-declared": model?.model ?? "", children: [h(Badge, { color: "secondary", size: "sm", children: "服务声明" }),
      h("span", { className: "rea-model-hint", children: model && !conflicts.length ? `服务声明为 ${summary}，与当前设置一致` : summary }),
      conflicts.length ? h(Badge, { color: "warning", size: "sm", children: `与当前设置不同：${conflicts.join("、")}` }) : null] });
  };
  const updateCapability = (index,key,value) => {
    updateModel(index,'protocolCapabilities',{...(editorRef.current.draft.models[index].protocolCapabilities??{version:1}),[key]:value});
    if(key==='reasoningMode'&&value==='none'){updateModel(index,'reasoningEfforts',[]);updateModel(index,'defaultReasoningEffort',null);}
  };
  const draft = editor?.draft;
  const preferredIndex = draft?.models.findIndex(model => !!model.model && model.model === editor.preferredModel) ?? -1;
  // Presets are hosted services that always need a key to list models; custom
  // endpoints (local gateways) may not.
  const draftPreset = draft ? modelProviderPreset(draft) : null, draftLocal = !!draftPreset?.local;
  const needsKey = !!draft && draft.providerType !== "custom" && !!draftPreset && !draftLocal;
  const missingKey = needsKey && !draft.apiKey?.trim() && !savedKeyKept(draft);
  const testMenu = (model, index) => h(Dropdown, { disabled: locked || !model.model?.trim(), align: "end", contentWidth: "menuBounded",
    triggerButton: h(Button, { type: "button", color: "ghost", size: "toolbar", disabled: locked || !model.model?.trim(), "aria-label": `测试模型 ${model.model || index + 1}`, children: modelTests[testKey(model, index)]?.pending ? "测试中…" : "测试" }),
    children: [h(Menu.Item, { onSelect: () => void testModel(index), children: "测试连接（短回复）" }), h(Menu.Item, { onSelect: () => void testModel(index, "tools"), children: "测试工具（两轮调用）" })] });
  const dialogContent = draft ? remove ? h("p", { className: "rea-model-hint rea-model-remove-prompt", children: `移除 ${draft.name} 和本应用保存的密钥？历史会保留，使用它的会话需要重新选择模型。` }) : hs("div", { className: "rea-model-config-layout", children: [
    hs("section", { className: "rea-model-form-fields rea-model-api-pane", "aria-label": "服务连接", children: [
      draft.providerId && draft.enabled === false ? h("p", { className: "rea-model-hint", children: "此连接已停用，在卡片右上角启用后才能使用。" }) : null,
      field("连接名称", draft.name, value => updateDraft("name", value), { required: true, maxLength: 80 }),
      field("服务地址", draft.baseUrl, value => updateDraft("baseUrl", value), { required: true, maxLength: 500, placeholder: draftLocal ? draftPreset.baseUrl : "https://…",
        onBlur: () => { const value = normalizeLocalBaseUrl(draftPreset, editorRef.current?.draft.baseUrl); if (value !== editorRef.current?.draft.baseUrl) updateDraft("baseUrl", value); } }),
      hs("div", { className: "rea-model-field", children: [h("span", { id: `${fieldId}-api-format`, children: "API 格式" }), h(Dropdown, { disabled: locked, matchTriggerWidth: true, contentWidth: "menuBounded", triggerButton: h(SettingsSelectTrigger, { type: "button", size: "formField", disabled: locked, "aria-labelledby": `${fieldId}-api-format ${fieldId}-api-format-value`, children: h("span", { id: `${fieldId}-api-format-value`, children: protocols[draft.wireApi] ?? draft.wireApi }) }), children: h(Menu.RadioGroup, { value: draft.wireApi, children: Object.entries(protocols).map(([value, label]) => h(Menu.RadioItem, { value, disabled: locked, onSelect: () => updateDraft("wireApi", value), children: label }, value)) }) })] }),
      hs("div", { className: "rea-model-key-row", children: [field("API Key", draft.apiKey, value => updateDraft("apiKey", value), { type: editor.showKey ? "text" : "password", maxLength: 8192, placeholder: savedKeyKept(draft) ? "已保存；留空保留" : draft.hasApiKey && draft.removeKey !== true ? "地址或格式已改，请重新填写 API Key" : draftLocal ? "本机服务通常不需要，可留空" : "填写当前服务的 API Key" }), button(editor.showKey ? "隐藏" : "显示", () => setEditor(previous => ({ ...previous, showKey: !previous.showKey })), { color: "secondary" })] }),
      draft.hasApiKey ? toggle("移除已保存密钥", draft.removeKey === true, value => updateDraft("removeKey", value)) : null,
      draftLocal ? h("p", { className: "rea-model-hint", children: `模型在这台电脑上运行，对话不经过云端；使用时需保持 ${draftPreset.name} 运行。` })
        : h("p", { className: "rea-model-hint", children: "密钥只保存在这台电脑。测试会产生少量服务用量，不写入聊天记录。" }),
      isArkConnection(draft) ? h("p", { className: "rea-model-hint", children: "方舟请填写实际模型 ID 或已开通的 ep-… 接入点 ID。" }) : null,
    ] }),
    hs("section", { className: "rea-model-model-pane", "aria-label": "模型", children: [
      hs("div", { className: "rea-model-list-header", children: [h("h3", { children: remote ? "服务模型列表" : "模型" }), !remote ? hs("div", { className: "rea-model-detail-actions", children: [
        button("拉取最新模型列表", () => void pullModels(), { disabled: locked || !draft.baseUrl || missingKey, title: missingKey ? "请先填写 API Key" : !draft.baseUrl ? "请先填写服务地址" : undefined }),
        draftPreset?.manualModels === false ? null : button(hs(J.Fragment, { children: [h(PlusIcon, { className: "icon-xs" }), "手动添加"] }), addManualModel, { disabled: locked || draft.models.length >= 32 && !draft.models.some(model => !model.model?.trim()) })] }) : null] }),
      !remote && draftPreset?.manualModels === false ? h("p", { className: "rea-model-hint", children: `${draftPreset.name} 的模型来自本机服务。用 ollama pull 下载新模型后，再拉取列表。` }) : null,
      !remote && missingKey ? h("p", { className: "rea-model-hint", children: "填写 API Key 后可拉取模型列表。" }) : null,
      remote ? hs("div", { className: "rea-model-form-fields", children: [h(Input, { variant: "outlined", type: "search", value: remoteQuery, onChange: event => setRemoteQuery(event.target.value), onKeyDown: event => { if (event.key === "Enter") event.preventDefault(); }, placeholder: "搜索模型 ID", "aria-label": "搜索服务模型", disabled: locked }),
        h("p", { className: "rea-model-hint", role: "status", "data-model-directory-source": remote.sourceBinding.providerId ?? "new", children: `目录来自当前连接：${remote.sourceBinding.modelsEndpoint}` }),
        hs("div", { className: "rea-model-remote-tools", children: [h("span", { className: "rea-model-hint", children: `已选 ${selectedAdditions.length} 个 · 共 ${remote.models.length} 个` }),
          button("全选当前结果", () => setRemote(previous => ({ ...previous, selected: [...new Set([...previous.selected, ...remoteVisible.filter(row => !draft.models.some(model => model.model === row.id)).map(row => row.id)])] })), { disabled: locked || !remoteVisible.some(row => !draft.models.some(model => model.model === row.id) && !remote.selected.includes(row.id)) }),
          remote.selected.length ? button("清除选择", () => setRemote(previous => ({ ...previous, selected: [] }))) : null] }),
        h("div", { className: "rea-model-remote-models", children: remoteVisible.map((row, index) => { const imported = draft.models.some(model => model.model === row.id), checked = remote.selected.includes(row.id), id = `${fieldId}-remote-${index}`; return hs("label", { htmlFor: id, "data-selected": checked && !imported, "data-imported": imported, className: "rea-model-remote-row", children: [h(Checkbox, { id, checked: checked || imported, disabled: locked || imported, onCheckedChange: value => setRemote(previous => ({ ...previous, selected: value ? [...previous.selected, row.id] : previous.selected.filter(id => id !== row.id) })) }), hs("span", { className: "rea-model-remote-label", children: [h("span", { children: row.id }), row.displayName ? h("small", { children: row.displayName }) : null, row.ownedBy ? h("small", { children: `服务标注提供方：${row.ownedBy}` }) : null, declaredLine(declaredCapabilities(row), imported ? draft.models.find(model => model.model === row.id) : null)] }), imported ? h("span", { className: "rea-model-remote-badge", children: "已在配置中" }) : null] }, row.id); }) }),
        !remote.models.length ? h("p", { className: "rea-model-empty-guidance", children: draftLocal ? `${draftPreset.name} 中还没有模型。${draftPreset.id === "ollama" ? "用 ollama pull 下载模型后再拉取。" : "在 LM Studio 中下载并加载模型后再拉取。"}` : "服务没有返回模型。" }) : null,
        remote.truncated ? h("p", { className: "rea-model-hint", children: "列表不完整，缺的模型可手动添加。" }) : null,
        draft.models.length + selectedAdditions.length > 32 ? h("p", { role: "status", className: "rea-model-hint", children: "一个连接最多保留 32 个模型，请减少选择。" }) : null,
      ] }) : hs(J.Fragment, { children: [removedModel ? hs("div", { role: "status", className: "rea-model-undo", children: [h("span", { children: `已移除 ${removedModel.model.model || "未命名模型"}，保存后生效。` }), button("撤销", undoRemoveModel)] }) : null,
      hs(RadioGroup, { className: "rea-model-model-list", direction: "col", name: "preferred-model", value: preferredIndex < 0 ? "none" : String(preferredIndex), disabled: locked || draft.enabled === false, "aria-label": "首选模型", onChange: value => { const model = draft.models[Number(value)]; if (model?.model) { setDiscard(false); setEditor(previous => ({ ...previous, preferredModel: model.model })); } }, children: draft.models.length ? draft.models.map((model, index) => hs("article", { className: "rea-model-model-row", children: [
        hs("div", { className: "rea-model-model-heading", children: [field(isArkConnection(draft) ? "模型 ID / 接入点 ID" : "模型 ID", model.model, value => updateModel(index, "model", value), { id: `${fieldId}-model-${index}`, required: true, maxLength: 120, placeholder: isArkConnection(draft) ? "实际模型 ID，或已开通的 ep-… ID" : "服务提供的精确模型 ID" }),
          hs("div", { className: "rea-model-model-enable", children: [h("span", { "aria-hidden": true, children: "启用" }), h(Switch, { checked: model.enabled !== false, onChange: value => updateModel(index, "enabled", value), ariaLabel: `启用模型 ${model.model || index + 1}`, disabled: locked, size: "sm", tone: "neutral" })] })] }),
        hs("div", { className: "rea-model-model-actions", children: [h(RadioGroup.Item, { value: String(index), disabled: model.enabled === false || !model.model, className: "rea-model-preferred-radio", children: "首选模型" }),
          testMenu(model, index),
          button(expanded === index ? "收起能力" : "配置能力", () => setExpanded(expanded === index ? null : index)), button("移除", () => removeModel(index), { color: "ghost", "aria-label": `移除模型 ${model.model || index + 1}` })] }),
        model.model ? declaredLine(editor.declared?.[model.model] ?? evidenceCapabilities(model.capabilityEvidence), model) : null,
        editor.serviceModels && model.model && !editor.serviceModels.includes(model.model) ? h("p", { className: "m-0 text-xs text-warning", children: `${draftPreset?.name ?? "本机服务"} 中暂无此模型，可能已被删除或未加载。` }) : null,
        modelTests[testKey(model, index)] && !modelTests[testKey(model, index)].pending ? h("p", {
          role: "status", "data-model-test-result": model.model,
          className: `m-0 text-xs ${modelTests[testKey(model, index)].success ? "text-success" : modelTests[testKey(model, index)].requestAccepted ? "text-secondary" : "text-danger"}`,
          children: `${modelTests[testKey(model, index)].testKind === "tools" ? "工具测试" : "连接测试"}：${modelTests[testKey(model, index)].message}`,
        }) : null,
        expanded === index ? hs("div", { className: "rea-model-capability-fields", children: [
          field("显示名称（可选，仅用于菜单）", model.displayName ?? "", value => updateModel(index, "displayName", value), { id: `${fieldId}-display-${index}`, maxLength: 60, placeholder: model.model || "例如：DeepSeek 推理" }),
          selectField('此模型 API 格式',model.wireApi??'inherit',{inherit:`继承连接（${protocols[draft.wireApi]}）`,...protocols},value=>updateModel(index,'wireApi',value==='inherit'?null:value),`${fieldId}-model-wire-${index}`),
          h('p',{className:'rea-model-hint',children:'以下能力请按服务实际支持填写，打开不代表服务一定支持。'}),
          model.protocolCapabilitiesSource==='actual-tool-round'?h('p',{className:'rea-model-hint',children:'工具测试已通过。'}):null,
          field("单次回复上限（Token，留空由服务决定）", model.maxOutputTokens ?? "", value => updateModel(index, "maxOutputTokens", value), { id: `${fieldId}-output-${index}`, type: "number", min: 1, max: Number(model.contextWindow), step: 1, placeholder: "供应商默认" }),
          selectField("输出上限格式", model.outputTokenParameter ?? "auto", modelWire(model,draft) === "responses" ? { auto: "按实际协议", max_output_tokens: "Responses 输出上限" } : modelWire(model,draft) === "anthropic-messages" ? { auto: "按实际协议", max_tokens: "Messages 输出上限" } : { auto: "自动（第三方服务请手动选择）", max_tokens: "兼容输出上限（max_tokens）", max_completion_tokens: "思考与回答总上限（max_completion_tokens）" }, value => updateModel(index, "outputTokenParameter", value === "auto" ? null : value), `${fieldId}-output-format-${index}`),
          h("p", { className: "rea-model-hint", children: "部分服务把思考和回答一起计入上限。" }),
          selectField('函数工具能力',String(model.protocolCapabilities?.functionCalling??'unknown'),{unknown:'按协议尝试，尚未确认',true:'已确认支持',false:'明确不支持'},value=>updateCapability(index,'functionCalling',value==='unknown'?'unknown':value==='true'),`${fieldId}-model-tools-${index}`),
          selectField('推理参数格式',model.protocolCapabilities?.reasoningMode??'auto',Object.fromEntries(Object.entries({auto:'协议默认',none:'不发送推理强度', 'openai-effort':'OpenAI 推理强度', 'dashscope-thinking':'百炼思考开关与强度', 'deepseek-thinking':'DeepSeek 思考开关与强度', 'deepseek-anthropic':'DeepSeek Anthropic 思考', 'anthropic-adaptive':'Anthropic 自动思考', 'anthropic-enabled':'Anthropic 预算思考'}).filter(([key])=>modelWire(model,draft)==='anthropic-messages'?['auto','none','deepseek-anthropic','anthropic-adaptive','anthropic-enabled'].includes(key):modelWire(model,draft)==='responses'?['auto','none','openai-effort'].includes(key):['auto','none','openai-effort','dashscope-thinking','deepseek-thinking'].includes(key))),value=>updateCapability(index,'reasoningMode',value),`${fieldId}-model-reasoning-wire-${index}`),
          model.protocolCapabilities?.reasoningMode==='anthropic-enabled'?field('思考预算（Token）',model.protocolCapabilities.thinkingBudget??'',value=>updateCapability(index,'thinkingBudget',Number(value)),{type:'number',min:1024,max:15999,required:true}):null,
          field("上下文长度（Token）", model.contextWindow, value => updateModel(index, "contextWindow", value), { type: "number", min: 8192, max: 2000000, step: 1, required: true }), (modelWire(model,draft) === "responses" || modelWire(model,draft) === "anthropic-messages" && model.anthropicCompactionSupported === true) ? hs("div", { className: "rea-model-field", children: [field("自动压缩阈值（Token，留空关闭）", model.autoCompactTokenLimit ?? "", value => updateModel(index, "autoCompactTokenLimit", value), { id: `${fieldId}-compact-${index}`, type: "number", min: 1024, max: Number(model.contextWindow)-1, placeholder: "留空关闭" }), h("p", { className: "rea-model-hint", children: modelWire(model,draft) === "anthropic-messages" ? "上下文用量达到此值时自动压缩；压缩失败会保留原内容。" : "上下文用量达到此值时自动压缩；压缩失败会保留原内容。" })] }) : modelWire(model,draft) === "anthropic-messages" ? h("p", {className:"rea-model-hint",children:"保存后拉取一次模型列表，服务支持时才能设置自动压缩。"}) : null, toggle("图像输入", model.supportsImages === true, value => updateModel(index, "supportsImages", value)), modelWire(model,draft) === "responses" ? toggle("图片生成", model.supportsImageGeneration === true, value => updateModel(index, "supportsImageGeneration", value)) : null, modelWire(model,draft) === "responses" ? toggle("后台运行长任务", model.supportsBackgroundResponses === true, value => updateModel(index, "supportsBackgroundResponses", value)) : null, toggle("文件修改与操作审批", model.supportsFileEdits === true, value => updateModel(index, "supportsFileEdits", value)), toggle("命名子 Agent", model.multiAgentV2 === true, value => updateModel(index, "multiAgentV2", value)),
          hs("div", { className: "rea-model-field", children: [h("span", { children: "推理强度档位" }), h("p", { className: "rea-model-hint", children: "勾选此模型支持的档位；都不勾时由服务决定。" }), hs("div", { className: "flex flex-wrap gap-x-4 gap-y-2", children: REASONING_LEVELS.filter(level => modelWire(model,draft) !== "anthropic-messages" || ["low", "medium", "high", "max"].includes(level.value)).map(level => hs("label", { className: "inline-flex items-center gap-2", children: [h(Checkbox, { checked: model.reasoningEfforts?.includes(level.value) === true, disabled: locked, "aria-label": `推理档位 ${level.label}`, onCheckedChange: checked => {
            const selected = REASONING_LEVELS.filter(row => row.value === level.value ? checked : model.reasoningEfforts?.includes(row.value)).map(row=>row.value);
            setEditor(previous => ({ ...previous, draft: { ...previous.draft, models: previous.draft.models.map((row, i) => i === index ? { ...row, reasoningEfforts: selected, defaultReasoningEffort: selected.includes(row.defaultReasoningEffort) ? row.defaultReasoningEffort : selected.includes("medium") ? "medium" : selected[0] ?? null } : row) } }));
          } }), `${level.label}（${level.value}）`] }, level.value)) })] }),
          hs("div", { className: "rea-model-field", children: [h("span", { id: `${fieldId}-reasoning-default-${index}`, children: "默认推理强度" }), h(Dropdown, { disabled: locked || !model.reasoningEfforts?.length, matchTriggerWidth: true, contentWidth: "menuBounded", triggerButton: h(SettingsSelectTrigger, { type: "button", size: "formField", disabled: locked || !model.reasoningEfforts?.length, "aria-label": "默认推理强度", children: REASONING_LEVELS.find(row=>row.value===model.defaultReasoningEffort)?.label ?? "供应商默认" }), children: h(Menu.RadioGroup, { value: model.defaultReasoningEffort ?? "", children: REASONING_LEVELS.filter(row=>model.reasoningEfforts?.includes(row.value)).map(row=>h(Menu.RadioItem, { value: row.value, onSelect: ()=>updateModel(index,"defaultReasoningEffort",row.value), children: `${row.label}（${row.value}）` },row.value)) }) })] })] }) : null,
      ] }, model.id ?? `new-model-${index}`)) : h("p", { className: "rea-model-empty-guidance", children: draftPreset?.manualModels === false ? `点击“拉取最新模型列表”读取 ${draftPreset.name} 中已下载的模型。连接与每个模型的开关分别生效，首选模型不会关闭其他模型。` : missingKey ? "填写 API Key 后拉取服务模型列表，或手动添加模型。连接与每个模型的开关分别生效，首选模型不会关闭其他模型。" : "拉取服务模型列表，或手动添加模型。连接与每个模型的开关分别生效，首选模型不会关闭其他模型。" }) })] }),
    ] }),
  ] }) : null;
  const statusLine = error && !editor ? h("p", { role: "alert", className: "rea-model-error rea-model-page-status", children: error })
    : notice && !editor ? h("p", { role: "status", className: "rea-model-notice rea-model-page-status", children: notice })
    : busy === "loading" && catalog ? h("p", { role: "status", className: "rea-model-hint rea-model-page-status", children: "正在刷新模型配置…" }) : null;
  const defaultHint = !enabledModels.length ? "还没有可用模型。添加连接并启用模型后，新会话才能开始。"
    : preferredUsable ? "新建聊天和工作会话默认使用此模型；会话中仍可切换到其它已启用模型。"
    : savedPreferredModel ? `首选模型 ${modelName(savedPreferredModel)} 所在连接或模型已停用，暂用第一个可用模型；重新启用后恢复。`
    : "尚未设置首选模型，暂用第一个可用模型。";
  const defaultPicker = catalog ? hs("div", { className: "rea-model-default-row", children: [
    hs("div", { className: "rea-model-default-copy", children: [h("div", { id: `${fieldId}-default-label`, className: "text-sm text-default", children: "新会话默认模型" }), h("p", { className: "rea-model-hint", children: defaultHint })] }),
    enabledModels.length ? h(Dropdown, { align: "end", contentWidth: "menuBounded", triggerButton: h(SettingsSelectTrigger, { type: "button", "aria-labelledby": `${fieldId}-default-label`, children: defaultRow ? `${modelLabel(defaultRow)}${preferredUsable ? "" : " · 暂用"}` : "请选择" }),
      children: h(Menu.RadioGroup, { value: preferredUsable && defaultRow ? `${defaultRow.providerId}:${defaultRow.id}` : "", children: enabledModels.map(row => h(Menu.RadioItem, { value: `${row.providerId}:${row.id}`, onSelect: () => void chooseDefault(row), children: modelLabel(row) }, `${row.providerId}:${row.id}`)) }) }) : null,
  ] }) : null;
  const preferredLineFor = provider => {
    if (savedPreferred?.providerId !== provider.id || !savedPreferredModel) return null;
    return preferredUsable ? `首选：${modelName(savedPreferredModel)}` : `首选：${modelName(savedPreferredModel)}（已停用）`;
  };
  const card = (provider, adding) => adding ? h(AddProviderCard, { provider, status: { text: provider.existing ? "再添加一个连接" : provider.local ? "本机运行，无需 API Key" : "添加连接" }, onOpen: () => void openProvider(provider) }, provider.id)
    : h(ProviderCard, { provider, status: connectionStatus(provider, isLocalService(provider) ? localStatus[provider.id] : null), preferredLine: preferredLineFor(provider),
    checked: pendingToggle?.providerId === provider.id ? pendingToggle.enabled : provider.enabled !== false,
    onOpen: () => void openProvider(provider), onEnabled: value => void toggleProvider(provider, value) }, provider.id);
  const footerActions = remove ? [button("保留连接", () => setRemove(false), { color: "secondary", size: "dialog" }), h(Button, { type: "button", color: "danger", size: "dialog", disabled: locked, onClick: () => void removeProvider(), children: "确认移除" })]
    : discard ? [button("继续编辑", () => setDiscard(false), { color: "secondary", size: "dialog" }), h(Button, { type: "button", color: "danger", size: "dialog", onClick: closeEditor, children: "放弃修改" })]
    : remote ? [button("返回", () => { setRemote(null); setRemoteQuery(""); setError(""); }, { color: "secondary", size: "dialog" }), h(Button, { type: "button", color: "primary", size: "dialog", disabled: locked || !canImportModels, onClick: importModels, children: selectedAdditions.length ? `添加 ${selectedAdditions.length} 个` : "添加" })]
    : [button("取消", requestClose, { color: "secondary", size: "dialog", disabled: busy === "working" }), h(Button, { type: "submit", color: "primary", size: "dialog", disabled: locked, children: "保存" })];
  const footerLead = discard ? h("span", { className: "rea-model-footer-note", role: "alert", children: "有未保存的修改，关闭后会丢失。" })
    : busy === "probe" ? hs("span", { className: "rea-model-footer-note", role: "status", children: ["正在等待服务返回…", button("停止等待", stopWaiting, { disabled: false })] })
    : busy === "working" ? h("span", { className: "rea-model-footer-note", role: "status", children: "正在保存…" })
    : hs("span", { className: "rea-model-footer-note", children: [draft?.providerId && draft.providerId !== "default" && !remove && !remote ? h("button", { type: "button", className: "rea-model-remove-connection", disabled: locked, onClick: () => setRemove(true), children: "移除连接" }) : null,
      dirty && !remove ? h("span", { className: "rea-model-dirty", children: "有未保存的修改" }) : null] });
  return hs("div", { className: "rea-model-connections", "data-chatnpd-chat-model-settings": "", children: [
    defaultPicker,
    catalog ? h("div", { className: "rea-model-search rea-model-workbench-search", children: h(Input, { variant: "outlined", type: "search", value: query, onChange: event => setQuery(event.target.value), placeholder: "搜索提供商或模型", "aria-label": "搜索提供商或模型" }) }) : null,
    statusLine,
    !catalog ? (busy === "loading" ? h("p", { role: "status", className: "rea-model-hint rea-model-page-status", children: "正在读取模型配置…" }) : error ? h("p", { role: "alert", className: "rea-model-error rea-model-page-status", children: error }) : null) : hs(J.Fragment, { children: [
      configured.length ? hs("section", { className: "rea-model-grid-section", "aria-labelledby": `${fieldId}-configured`, children: [h("h3", { id: `${fieldId}-configured`, className: "rea-model-grid-heading", children: "已配置的连接" }),
        h("div", { className: "grid grid-cols-1 gap-4 sm:grid-cols-2 lg:grid-cols-3 rea-model-provider-grid", children: configured.map(provider => card(provider, false)) })] }) : null,
      ...[["local", "添加本机模型", addRows.filter(row => row.local)], ["cloud", "添加云端服务", addRows.filter(row => !row.local)]].map(([key, title, rows]) => rows.length ? hs("section", { className: "rea-model-grid-section", "aria-labelledby": `${fieldId}-add-${key}`, children: [h("h3", { id: `${fieldId}-add-${key}`, className: "rea-model-grid-heading", children: title }),
        h("div", { className: "grid grid-cols-1 gap-3 sm:grid-cols-2 lg:grid-cols-3 rea-model-provider-grid", children: rows.map(provider => card(provider, true)) })] }, key) : null),
      !configured.length && !addRows.length ? h("p", { className: "rea-model-empty-guidance", children: "没有匹配的提供商或模型。" }) : null,
    ] }),
    h(Dialog, { open: !!editor, onOpenChange: value => { if (!value) requestClose(); }, shouldIgnoreClickOutside: locked || dirty, showDialogClose: busy !== "working", dialogCloseLabel: "关闭模型配置", contentClassName: "rea-model-editor-dialog", size: "default", variant: "form", children: hs(DialogBody, { as: "form", onSubmit: save, className: "rea-model-editor-body", children: [
      h(DialogSection, { children: h(DialogHeader, { title: h(DialogTitle, { children: editor?.title ?? "模型连接" }), titleSize: "base" }) }),
      error ? h("p", { role: "alert", className: "rea-model-error rea-model-dialog-status", children: error }) : notice ? h("p", { role: "status", className: "rea-model-notice rea-model-dialog-status", children: notice }) : null,
      h(DialogSection, { children: dialogContent }),
      h(DialogSection, { children: hs(DialogFooter, { className: "rea-model-editor-actions", children: [footerLead, ...footerActions] }) }),
    ] }) }),
  ] });
}
export function ChatProviderSettings(props) { return jsxRuntime().jsx(ModelConnections, props); }
