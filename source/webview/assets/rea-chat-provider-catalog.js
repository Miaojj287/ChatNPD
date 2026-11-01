import { YNt as jsxRuntime, XVt as reactRuntime, T6 as Button, D6 as initializeButton, MN as Dialog, IN as initializeDialog, AN as initializeDialogBody, wN as DialogBody, DN as DialogSection, EN as DialogHeader, FN as DialogTitle, TN as DialogFooter, ZN as Switch, QN as initializeSwitch, CT as Checkbox, wT as initializeCheckbox, GN as Menu, UN as Dropdown, XN as initializeMenu } from "./app-shared-2cae01273bae.js";
import { R2t as Input, V2t as initializeInputs } from "./app-initial-feb30b196d11.js";
import { n as RadioGroup, r as initializeRadioGroup } from "./radio-group-8aa19633699e.js";
import { t as SettingsSelectTrigger, i as initializeSettingsShared } from "./settings-shared-6738dbf8b0ed.js";
import ServerIcon from "./server-DPYShbKF-a5103c50cf29.js";
import PlusIcon from "./plus-BgCJgEEs-b447f4fcfaf4.js";
import { REASONING_LEVELS } from "./rea-model-reasoning.js";
import { MODEL_PROVIDER_PRESETS, modelProviderPreset } from "./rea-model-provider-presets.js";
import { modelDiscoveryMatchesDraft, isArkConnection, modelDiscoveryFailureMessage } from "./rea-chat-provider-discovery-state.js";

export function findChatModel(snapshot, selection) {
  const original = selection ?? snapshot?.defaultSelection;
  const selected = original ? snapshot?.selectionAliases?.[`${original.providerId}/${original.modelId}`] ?? original : null;
  if (!selected) return null;
  const provider = snapshot?.providers?.find(row => row.id === selected.providerId && row.enabled !== false);
  const model = provider?.models?.find(row => row.id === selected.modelId && row.enabled !== false);
  return model ? { ...model, providerId: provider.id, providerName: provider.name, wireApi: provider.wireApi, selection: selected } : null;
}
const protocols = { responses: "Responses API", "openai-chat-completions": "Chat Completions API", "anthropic-messages": "Anthropic Messages API" };
const blankModel = () => ({ model: "", contextWindow: 32768, supportsImages: false, supportsFileEdits: false, multiAgentV2: false, enabled: true });
const blankConnection = preset => ({ name: preset?.name ?? "", baseUrl: preset?.baseUrl ?? "", wireApi: preset?.wireApi ?? "openai-chat-completions", providerType: preset?.id ?? "custom", apiKey: "", removeKey: false, enabled: true, models: [] });
const publicDraft = value => ({ ...value, providerId: value.id, expectedRevision: value.revision, apiKey: "", removeKey: false, models: value.models.map(row => ({ ...row })) });
function initializeComponents() { initializeButton(); initializeDialog(); initializeDialogBody(); initializeSwitch(); initializeCheckbox(); initializeMenu(); initializeInputs(); initializeRadioGroup(); initializeSettingsShared(); }
function ProviderArtwork({ provider }) {
  const J = jsxRuntime(), preset = modelProviderPreset(provider);
  const mask = preset ? `url("${new URL(preset.icon, import.meta.url).href}")` : null;
  return preset ? J.jsx("span", { role: "img", "aria-hidden": true, className: "rea-model-provider-artwork rea-model-provider-artwork-mask text-default", style: { maskImage: mask, WebkitMaskImage: mask } }) : J.jsx(ServerIcon, { className: "rea-model-provider-artwork text-default", "aria-hidden": true });
}

// Fixed original pets-settings ar/cr grid and card class names. The artwork
// becomes the provider's local SVG; its actions slot holds an independent switch.
function ProviderCard({ provider, preferred, onOpen, onEnabled, disabled }) {
  const J = jsxRuntime(), h = J.jsx, hs = J.jsxs, configured = !provider.isPreset;
  return hs("div", { className: "relative flex min-h-56 flex-col items-center justify-center rounded-2xl border bg-surface text-center border-default rea-model-provider-card", children: [
    hs("button", { type: "button", className: "flex size-full min-h-56 cursor-interaction flex-col items-center justify-center gap-3 rounded-2xl p-4 focus-visible:outline focus-visible:outline-2 focus-visible:outline-offset-[-2px] focus-visible:outline-ring", onClick: onOpen, disabled, children: [
      h(ProviderArtwork, { provider }), hs("div", { className: "flex flex-col gap-1", children: [h("div", { className: "text-sm font-medium text-default", children: provider.name }),
        h("div", { className: "text-sm text-secondary", children: configured ? provider.enabled === false ? `已停用 · ${provider.models.length} 个模型` : `${provider.models.filter(model => model.enabled !== false).length} 个已启用模型${preferred ? " · 首选" : ""}` : "点击配置" })] }),
    ] }),
    configured ? h("div", { className: "absolute top-3 right-3", children: h(Switch, { checked: provider.enabled !== false, onChange: onEnabled, ariaLabel: `启用 ${provider.name}`, disabled, size: "sm", tone: "neutral" }) }) : null,
  ] });
}

export function ModelConnections({ snapshot, onChanged, onBusyChange }) {
  initializeComponents();
  const React = reactRuntime(), J = jsxRuntime(), h = J.jsx, hs = J.jsxs, bridge = globalThis.electronBridge?.reaChatProviders;
  const fieldId = React.useId();
  const [catalog, setCatalog] = React.useState(snapshot ?? null), [query, setQuery] = React.useState("");
  const [editor, setEditor] = React.useState(null), [remote, setRemote] = React.useState(null), [remoteQuery, setRemoteQuery] = React.useState("");
  const [modelTests, setModelTests] = React.useState({}), testing = React.useRef(false);
  const editorRef = React.useRef(editor); editorRef.current = editor;
  const [expanded, setExpanded] = React.useState(null), [remove, setRemove] = React.useState(false);
  const [busy, setBusy] = React.useState("loading"), [error, setError] = React.useState(""), [notice, setNotice] = React.useState("");
  const alive = React.useRef(false), generation = React.useRef(0), locked = Boolean(busy);
  React.useEffect(() => { onBusyChange?.(locked); }, [locked, onBusyChange]);
  React.useEffect(() => {
    alive.current = true; const token = ++generation.current;
    Promise.resolve().then(() => bridge?.list?.() ?? Promise.reject(Error("模型目录尚未加载")))
      .then(next => { if (alive.current && generation.current === token) { setCatalog(next); onChanged?.(next); } })
      .catch(failure => { if (alive.current && generation.current === token) setError(failure.message || "无法读取模型配置"); })
      .finally(() => { if (alive.current && generation.current === token) setBusy(""); });
    return () => { alive.current = false; generation.current++; };
  }, [bridge]);
  function applyCatalog(value) { setCatalog(value); onChanged?.(value); globalThis.dispatchEvent(new CustomEvent("chatnpd:model-catalog-changed")); }
  async function operation(run) {
    if (locked) return;
    const token = ++generation.current; setBusy("working"); setError(""); setNotice("");
    try { await run(() => alive.current && generation.current === token); }
    catch (failure) { if (alive.current && generation.current === token) setError(failure.message || "模型配置操作失败"); }
    finally { if (alive.current && generation.current === token) setBusy(""); }
  }
  const providers = catalog?.providers ?? [];
  const rows = [...providers, ...MODEL_PROVIDER_PRESETS.filter(preset => !providers.some(provider => modelProviderPreset(provider)?.id === preset.id)).map(preset => ({ ...preset, providerType: preset.id, id: `preset:${preset.id}`, isPreset: true, models: [] })),
    { id: "preset:custom", name: "自定义", providerType: "custom", isPreset: true, models: [] }];
  const filtered = rows.filter(row => !query.trim() || [row.name, ...row.models.map(model => model.model)].some(value => value.toLocaleLowerCase().includes(query.trim().toLocaleLowerCase())));
  const button = (label, onClick, props = {}) => h(Button, { type: "button", color: "ghost", size: "toolbar", disabled: locked, onClick, ...props, children: label });
  async function openProvider(provider) {
    await operation(async current => {
      setEditor(null); setRemote(null); setRemove(false); setExpanded(null); setModelTests({});
      const draft = provider.isPreset ? blankConnection(modelProviderPreset(provider)) : publicDraft(await bridge.read({ providerId: provider.id }));
      if (current()) {
        const selected = draft.models.find(model => model.id === catalog?.defaultSelection?.modelId && draft.providerId === catalog?.defaultSelection?.providerId);
        setEditor({ draft, showKey: false, preferredModel: selected?.model ?? null }); setRemote(null); setRemove(false); setExpanded(null);
      }
    });
  }
  async function toggleProvider(provider, enabled) {
    await operation(async current => { const next = await bridge.setEnabled({ providerId: provider.id, enabled, expectedRevision: provider.revision, expectedCatalogRevision: catalog.revision }); if (current()) applyCatalog(next); });
  }
  function updateDraft(key, value) { setError(""); setModelTests({}); if (["baseUrl", "wireApi", "apiKey", "removeKey"].includes(key)) setRemote(null); setEditor(previous => ({ ...previous, draft: { ...previous.draft, [key]: value } })); }
  function updateModel(index, key, value) {
    setError(""); setModelTests({}); setEditor(previous => { const old = previous.draft.models[index]; return { ...previous,
      preferredModel: key === "model" && previous.preferredModel === old.model ? value : previous.preferredModel,
      draft: { ...previous.draft, models: previous.draft.models.map((row, i) => i === index ? { ...row, [key]: value } : row) } }; });
  }
  async function save(event) {
    event.preventDefault(); if (!editor) return;
    const value = editor;
    await operation(async current => {
      const result = await bridge.save({ ...value.draft, models: value.draft.models.map(row => ({ ...row, contextWindow: Number(row.contextWindow) })) });
      let next = result.snapshot;
      if (value.preferredModel) {
        const chosen = result.provider.models.find(model => model.model === value.preferredModel && model.enabled !== false);
        if (chosen && result.provider.enabled !== false) next = await bridge.setDefault({ selection: { providerId: result.provider.id, modelId: chosen.id }, expectedCatalogRevision: next.revision });
      }
      if (current()) { applyCatalog(next); setEditor(null); setRemote(null); setNotice("模型配置已保存，已启用模型可在聊天和工作会话中选择。"); }
    });
  }
  async function pullModels() {
    if (!editor) return;
    const draft = editor.draft;
    await operation(async current => {
      // A failed refresh cannot leave a previous directory looking current.
      setRemote(null); setRemoteQuery(""); setModelTests({});
      let result;
      try { result = await bridge.fetchModels({ ...(draft.providerId ? { providerId: draft.providerId, expectedRevision: draft.expectedRevision } : {}),
        baseUrl: draft.baseUrl, wireApi: draft.wireApi, apiKey: draft.apiKey, removeKey: draft.removeKey }); }
      catch (error) { throw Error(modelDiscoveryFailureMessage(error, draft)); }
      if (current()) {
        if (!modelDiscoveryMatchesDraft(result, draft) || !modelDiscoveryMatchesDraft(result, editorRef.current?.draft)) throw Error("模型列表不属于当前连接，请重新打开连接后拉取。");
        setRemote({ ...result, selected: [] });
      }
    });
  }
  async function testModel(index) {
    if (locked || testing.current || !editor) return;
    const draft = editor.draft, row = draft.models[index], model = row?.model?.trim();
    if (!model) return;
    testing.current = true;
    try {
      await operation(async current => {
        const key = row.id ?? `new-model-${index}`;
        setModelTests(previous => ({ ...previous, [key]: { pending: true } }));
        if (typeof bridge?.testModel !== "function") throw Error("当前应用尚未加载模型测试入口，请更新后重试。");
        let result;
        try {
          result = await bridge.testModel({ ...(draft.providerId ? { providerId: draft.providerId, expectedRevision: draft.expectedRevision } : {}),
            baseUrl: draft.baseUrl, wireApi: draft.wireApi, apiKey: draft.apiKey, removeKey: draft.removeKey, model });
        } catch (failure) { throw Error(modelDiscoveryFailureMessage(failure, draft)); }
        if (!current()) return;
        if (!modelDiscoveryMatchesDraft(result, draft) || !modelDiscoveryMatchesDraft(result, editorRef.current?.draft)
          || result.model !== model || editorRef.current?.draft.models[index]?.model?.trim() !== model)
          throw Error("模型配置已变化，本次测试结果不能用于当前模型。");
        setModelTests(previous => ({ ...previous, [key]: result }));
      });
    } finally { testing.current = false; setModelTests(previous => Object.fromEntries(Object.entries(previous).filter(([, value]) => !value.pending))); }
  }
  function importModels() {
    if (!modelDiscoveryMatchesDraft(remote, editor?.draft)) { setRemote(null); setError("当前连接已变化，请重新拉取模型列表后添加。"); return; }
    const additions = remote.models.filter(row => remote.selected.includes(row.id) && !editor.draft.models.some(model => model.model === row.id)).map(row => ({ ...blankModel(), model: row.id,
      contextWindow: Number.isInteger(row.contextWindow) && row.contextWindow >= 8192 && row.contextWindow <= 2000000 ? row.contextWindow : 32768, supportsImages: row.supportsImages === true }));
    if (editor.draft.models.length + additions.length > 32) { setError("一个连接最多保留 32 个模型，请减少选择。"); return; }
    setEditor(previous => ({ ...previous, draft: { ...previous.draft, models: [...previous.draft.models, ...additions] } })); setRemote(null); setModelTests({}); setNotice("已添加到当前配置，保存后生效。");
  }
  async function removeProvider() {
    await operation(async current => { const next = await bridge.remove({ providerId: editor.draft.providerId, expectedRevision: editor.draft.expectedRevision }); if (current()) { applyCatalog(next); setEditor(null); setRemove(false); setNotice("连接已移除，聊天和工作历史保持。"); } });
  }
  const field = (label, value, change, props = {}) => {
    const id = props.id ?? `${fieldId}-${label.replace(/\s+/g, "")}`;
    return hs("div", { className: "rea-model-field", children: [h("label", { htmlFor: id, children: label }), h(Input, { variant: "outlined", value: value ?? "", onChange: event => change(event.target.value), autoComplete: "off", spellCheck: false, disabled: locked, ...props, id })] });
  };
  const toggle = (label, value, change, props = {}) => hs("div", { className: "rea-model-toggle", children: [h("span", { children: label }), h(Switch, { checked: value === true, onChange: change, ariaLabel: label, disabled: locked, size: "sm", tone: "neutral", ...props })] });
  const draft = editor?.draft;
  const preferredIndex = draft?.models.findIndex(model => !!model.model && model.model === editor.preferredModel) ?? -1;
  const dialogContent = draft ? remove ? hs("div", { className: "rea-model-form-fields", children: [h("p", { className: "rea-model-hint", children: `移除 ${draft.name} 和本应用保存的密钥？历史会保留，使用它的会话需要重新选择模型。` }), button("保留连接", () => setRemove(false), { color: "secondary" }), button("确认移除", () => void removeProvider(), { color: "danger" })] }) : hs("div", { className: "rea-model-config-layout", children: [
    hs("section", { className: "rea-model-form-fields rea-model-api-pane", "aria-label": "服务连接", children: [
      toggle("启用此连接", draft.enabled !== false, value => updateDraft("enabled", value)),
      field("连接名称", draft.name, value => updateDraft("name", value), { required: true, maxLength: 80 }),
      field("服务地址", draft.baseUrl, value => updateDraft("baseUrl", value), { required: true, maxLength: 500, placeholder: "https://…" }),
      hs("div", { className: "rea-model-field", children: [h("span", { id: `${fieldId}-api-format`, children: "API 格式" }), h(Dropdown, { disabled: locked, matchTriggerWidth: true, contentWidth: "menuBounded", triggerButton: h(SettingsSelectTrigger, { type: "button", size: "formField", disabled: locked, "aria-labelledby": `${fieldId}-api-format ${fieldId}-api-format-value`, children: h("span", { id: `${fieldId}-api-format-value`, children: protocols[draft.wireApi] ?? draft.wireApi }) }), children: h(Menu.RadioGroup, { value: draft.wireApi, children: Object.entries(protocols).map(([value, label]) => h(Menu.RadioItem, { value, disabled: locked, onSelect: () => updateDraft("wireApi", value), children: label }, value)) }) })] }),
      hs("div", { className: "rea-model-key-row", children: [field("API Key", draft.apiKey, value => updateDraft("apiKey", value), { type: editor.showKey ? "text" : "password", maxLength: 8192, placeholder: draft.hasApiKey ? "已保存；留空保留" : "填写当前服务的 API Key" }), button(editor.showKey ? "隐藏" : "显示", () => setEditor(previous => ({ ...previous, showKey: !previous.showKey })), { color: "secondary" })] }),
      draft.hasApiKey ? toggle("移除已保存密钥", draft.removeKey === true, value => updateDraft("removeKey", value)) : null,
      h("p", { className: "rea-model-hint", children: "密钥保存在 ChatNPD 独立目录。测试连接会向所选模型发一条短请求，不写入聊天历史；可能产生少量服务用量。目录能读取不代表每个模型都能调用。" }),
      isArkConnection(draft) ? h("p", { className: "rea-model-hint", children: "方舟可列出不同提供方的模型。调用请用实际模型 ID 或已开通的 ep-… ID，并确认 Key 已授权。" }) : null,
    ] }),
    hs("section", { className: "rea-model-model-pane", "aria-label": "模型", children: [
      hs("div", { className: "rea-model-list-header", children: [h("h3", { children: remote ? "服务模型列表" : "模型" }), hs("div", { className: "rea-model-detail-actions", children: [button("拉取最新模型列表", () => void pullModels(), { disabled: locked || !draft.baseUrl }), !remote ? button(hs(J.Fragment, { children: [h(PlusIcon, { className: "icon-xs" }), "手动添加"] }), () => { setEditor(previous => ({ ...previous, draft: { ...previous.draft, models: [...previous.draft.models, blankModel()] } })); setExpanded(draft.models.length); }, { disabled: locked || draft.models.length >= 32 }) : button("返回配置", () => setRemote(null))] })] }),
      remote ? hs("div", { className: "rea-model-form-fields", children: [h(Input, { variant: "outlined", type: "search", value: remoteQuery, onChange: event => setRemoteQuery(event.target.value), placeholder: "搜索模型 ID", "aria-label": "搜索服务模型", disabled: locked }),
        h("p", { className: "rea-model-hint", role: "status", "data-model-directory-source": remote.sourceBinding.providerId ?? "new", children: `目录来自当前连接：${remote.sourceBinding.modelsEndpoint}` }),
        h("div", { className: "rea-model-remote-models", children: remote.models.filter(row => !remoteQuery || row.id.toLowerCase().includes(remoteQuery.toLowerCase())).map((row, index) => { const imported = draft.models.some(model => model.model === row.id), checked = remote.selected.includes(row.id), id = `${fieldId}-remote-${index}`; return hs("label", { htmlFor: id, "data-selected": checked || imported, className: "rea-model-remote-row", children: [h(Checkbox, { id, checked: checked || imported, disabled: locked || imported, onCheckedChange: value => setRemote(previous => ({ ...previous, selected: value ? [...previous.selected, row.id] : previous.selected.filter(id => id !== row.id) })) }), hs("span", { className: "rea-model-remote-label", children: [h("span", { children: row.id }), row.displayName ? h("small", { children: row.displayName }) : null, row.ownedBy ? h("small", { children: `服务标注提供方：${row.ownedBy}` }) : null, imported ? h("small", { children: "已添加" }) : null] })] }, row.id); }) }),
        remote.truncated ? h("p", { className: "rea-model-hint", children: "本次列表只含部分模型，可按精确 ID 手动添加。" }) : null,
        button(`添加选中模型${remote.selected.length ? `（${remote.selected.length}）` : ""}`, importModels, { color: "secondary", disabled: locked || !remote.selected.length }),
      ] }) : hs(RadioGroup, { className: "rea-model-model-list", direction: "col", name: "preferred-model", value: preferredIndex < 0 ? "none" : String(preferredIndex), disabled: locked || draft.enabled === false, "aria-label": "首选模型", onChange: value => { const model = draft.models[Number(value)]; if (model?.model) setEditor(previous => ({ ...previous, preferredModel: model.model })); }, children: draft.models.length ? draft.models.map((model, index) => hs("article", { className: "rea-model-model-row", children: [
        hs("div", { className: "rea-model-model-heading", children: [field(isArkConnection(draft) ? "模型 ID / 接入点 ID" : "模型 ID", model.model, value => updateModel(index, "model", value), { id: `${fieldId}-model-${index}`, required: true, maxLength: 120, placeholder: isArkConnection(draft) ? "实际模型 ID，或已开通的 ep-… ID" : "服务提供的精确模型 ID" }), h(Switch, { checked: model.enabled !== false, onChange: value => updateModel(index, "enabled", value), ariaLabel: `启用模型 ${model.model || index + 1}`, disabled: locked, size: "sm", tone: "neutral" })] }),
        hs("div", { className: "rea-model-model-actions", children: [h(RadioGroup.Item, { value: String(index), disabled: model.enabled === false || !model.model, className: "rea-model-preferred-radio", children: "首选模型" }),
          button(modelTests[model.id ?? `new-model-${index}`]?.pending ? "测试中…" : "测试连接", () => void testModel(index), { disabled: locked || !model.model?.trim(), "aria-label": `测试模型 ${model.model || index + 1}` }),
          button(expanded === index ? "收起能力" : "配置能力", () => setExpanded(expanded === index ? null : index)), button("移除", () => { setModelTests({}); setEditor(previous => ({ ...previous, preferredModel: previous.preferredModel === model.model ? null : previous.preferredModel, draft: { ...previous.draft, models: previous.draft.models.filter((_, i) => i !== index) } })); }, { color: "ghost" })] }),
        modelTests[model.id ?? `new-model-${index}`] && !modelTests[model.id ?? `new-model-${index}`].pending ? h("p", {
          role: "status", "data-model-test-result": model.model,
          className: `m-0 text-xs ${modelTests[model.id ?? `new-model-${index}`].success ? "text-success" : modelTests[model.id ?? `new-model-${index}`].requestAccepted ? "text-secondary" : "text-danger"}`,
          children: modelTests[model.id ?? `new-model-${index}`].message,
        }) : null,
        expanded === index ? hs("div", { className: "rea-model-capability-fields", children: [field("上下文用量上限（Token）", model.contextWindow, value => updateModel(index, "contextWindow", value), { type: "number", min: 8192, max: 2000000, step: 1, required: true }), toggle("图像输入", model.supportsImages === true, value => updateModel(index, "supportsImages", value)), toggle("文件修改与操作审批", model.supportsFileEdits === true, value => updateModel(index, "supportsFileEdits", value)), toggle("命名子 Agent", model.multiAgentV2 === true, value => updateModel(index, "multiAgentV2", value)),
          hs("div", { className: "rea-model-field", children: [h("span", { children: "推理强度档位" }), h("p", { className: "rea-model-hint", children: "选择此模型实际支持的档位，聊天与工作共用。取消全部档位时由供应商决定；模型是否接受这些参数取决于服务。" }), hs("div", { className: "flex flex-wrap gap-x-4 gap-y-2", children: REASONING_LEVELS.filter(level => draft.wireApi !== "anthropic-messages" || ["low", "medium", "high", "max"].includes(level.value)).map(level => hs("label", { className: "inline-flex items-center gap-2", children: [h(Checkbox, { checked: model.reasoningEfforts?.includes(level.value) === true, disabled: locked, "aria-label": `推理档位 ${level.label}`, onCheckedChange: checked => {
            const selected = REASONING_LEVELS.filter(row => row.value === level.value ? checked : model.reasoningEfforts?.includes(row.value)).map(row=>row.value);
            setEditor(previous => ({ ...previous, draft: { ...previous.draft, models: previous.draft.models.map((row, i) => i === index ? { ...row, reasoningEfforts: selected, defaultReasoningEffort: selected.includes(row.defaultReasoningEffort) ? row.defaultReasoningEffort : selected.includes("medium") ? "medium" : selected[0] ?? null } : row) } }));
          } }), `${level.label}（${level.value}）`] }, level.value)) })] }),
          hs("div", { className: "rea-model-field", children: [h("span", { id: `${fieldId}-reasoning-default-${index}`, children: "默认推理强度" }), h(Dropdown, { disabled: locked || !model.reasoningEfforts?.length, matchTriggerWidth: true, contentWidth: "menuBounded", triggerButton: h(SettingsSelectTrigger, { type: "button", size: "formField", disabled: locked || !model.reasoningEfforts?.length, "aria-label": "默认推理强度", children: REASONING_LEVELS.find(row=>row.value===model.defaultReasoningEffort)?.label ?? "供应商默认" }), children: h(Menu.RadioGroup, { value: model.defaultReasoningEffort ?? "", children: REASONING_LEVELS.filter(row=>model.reasoningEfforts?.includes(row.value)).map(row=>h(Menu.RadioItem, { value: row.value, onSelect: ()=>updateModel(index,"defaultReasoningEffort",row.value), children: `${row.label}（${row.value}）` },row.value)) }) })] })] }) : null,
      ] }, model.id ?? `new-model-${index}`)) : h("p", { className: "rea-model-empty-guidance", children: "拉取服务模型列表，或手动添加模型。连接与每个模型的开关分别生效，首选模型不会关闭其他模型。" }) }),
    ] }),
  ] }) : null;
  return hs("div", { className: "rea-model-connections", "data-chatnpd-chat-model-settings": "", children: [
    h("div", { className: "rea-model-search rea-model-workbench-search", children: h(Input, { variant: "outlined", type: "search", value: query, onChange: event => setQuery(event.target.value), placeholder: "搜索提供商或模型", "aria-label": "搜索提供商或模型", disabled: locked }) }),
    h("div", { className: "grid grid-cols-1 gap-4 sm:grid-cols-2 lg:grid-cols-3 rea-model-provider-grid", children: filtered.map(provider => h(ProviderCard, { provider, preferred: catalog?.defaultSelection?.providerId === provider.id, onOpen: () => void openProvider(provider), onEnabled: value => void toggleProvider(provider, value), disabled: locked }, provider.id)) }),
    !filtered.length ? h("p", { className: "rea-model-empty-guidance", children: "没有匹配的提供商或模型。" }) : null,
    !editor && error ? h("p", { role: "alert", className: "rea-model-error", children: error }) : null,
    !editor && notice ? h("p", { role: "status", className: "rea-model-notice", children: notice }) : null,
    busy === "loading" ? h("p", { role: "status", className: "rea-model-hint", children: "正在读取模型配置…" }) : null,
    h(Dialog, { open: !!editor, onOpenChange: value => { if (!value && !locked) { setEditor(null); setRemote(null); setRemove(false); setError(""); } }, shouldIgnoreClickOutside: locked, showDialogClose: !locked, dialogCloseLabel: "关闭模型配置", contentClassName: "rea-model-editor-dialog", size: "default", variant: "form", children: hs(DialogBody, { as: "form", onSubmit: save, className: "rea-model-editor-body", children: [
      h(DialogSection, { children: h(DialogHeader, { title: h(DialogTitle, { children: draft?.name || "自定义模型" }), titleSize: "base" }) }),
      h(DialogSection, { children: dialogContent }), error ? h("p", { role: "alert", className: "rea-model-error", children: error }) : null,
      notice ? h("p", { role: "status", className: "rea-model-notice", children: notice }) : null,
      locked ? h("p", { role: "status", className: "rea-model-hint", children: "正在处理…" }) : null,
      h(DialogSection, { children: hs(DialogFooter, { className: "rea-model-editor-actions", children: [draft?.providerId && draft.providerId !== "default" && !remove ? button("移除连接", () => setRemove(true), { color: "danger" }) : null,
        button("取消", () => { setEditor(null); setRemote(null); setError(""); }, { color: "secondary" }), !remove && !remote ? h(Button, { type: "submit", color: "primary", size: "dialog", disabled: locked, children: "保存" }) : null] }) }),
    ] }) }),
  ] });
}
export function ChatProviderSettings(props) { return jsxRuntime().jsx(ModelConnections, props); }
