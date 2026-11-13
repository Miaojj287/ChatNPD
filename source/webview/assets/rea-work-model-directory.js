import { XVt as reactRuntime } from "./app-shared-2cae01273bae.js";

// Reuse the original model menu and its selection callbacks. Only its local
// provider catalogue changes; thread, power and navigation behaviour stay owned
// by the original caller.
// Catalogue load failures are shared with the model menu footer so it can show
// the original "Could not load models" state and a retry action.
const directoryStatus = { error: false, listeners: new Set() };
function setDirectoryError(value) {
  if (directoryStatus.error === value) return;
  directoryStatus.error = value;
  for (const listener of directoryStatus.listeners) listener();
}
function subscribeDirectoryStatus(listener) { directoryStatus.listeners.add(listener); return () => directoryStatus.listeners.delete(listener); }
export function useWorkModelDirectoryLoadFailed() {
  return reactRuntime().useSyncExternalStore(subscribeDirectoryStatus, () => directoryStatus.error);
}
export function retryWorkModelDirectory() { globalThis.dispatchEvent(new Event("chatnpd:model-catalog-changed")); }
export function useWorkModelDirectory(models, options) {
  const React = reactRuntime(), api = globalThis.electronBridge?.reaChatProviders;
  const [catalog, setCatalog] = React.useState(null);
  React.useEffect(() => {
    let active = true;
    const refresh = () => void api?.list?.().then(value => { if (active) { setCatalog(value); setDirectoryError(false); } }).catch(() => { if (active) setDirectoryError(true); });
    refresh();
    const dispose = globalThis.electronBridge?.reaChat?.onEvent?.(event => { if (event.type === "model-catalog" && active) { setCatalog(event.catalog); setDirectoryError(false); } });
    globalThis.addEventListener("chatnpd:model-catalog-changed", refresh);
    return () => { active = false; dispose?.(); globalThis.removeEventListener("chatnpd:model-catalog-changed", refresh); };
  }, [api]);
  return React.useMemo(() => {
    if (!catalog || !Array.isArray(catalog.enabledModels)) return { models, options };
    const source = models ?? [], template = source[0] ?? {};
    const mapped = catalog.enabledModels.map(row => {
      const original = source.find(item => item.model === row.workModelId) ?? source.find(item => item.model === row.model) ?? template;
      const ambiguous = catalog.enabledModels.some(other => other.providerId !== row.providerId && other.model === row.model);
      return { ...original, model: row.workModelId, displayName: ambiguous ? `${row.displayName || row.model} · ${row.providerName}` : row.displayName || row.model,
        description: row.providerName, hidden: false, upgrade: null, isDefault: row.providerId === catalog.defaultSelection?.providerId && row.id === catalog.defaultSelection?.modelId,
        defaultReasoningEffort: row.defaultReasoningEffort,
        supportedReasoningEfforts: (row.reasoningEfforts ?? []).map(reasoningEffort => ({ reasoningEffort, description: `${reasoningEffort} reasoning effort` })),
        reaDeclaredDefaultReasoningEffort: row.defaultReasoningEffort, reaDeclaredReasoningEfforts: (row.reasoningEfforts ?? []).map(reasoningEffort => ({ reasoningEffort, description: `${reasoningEffort} reasoning effort` })),
        inputModalities: row.supportsImages ? ["text", "image"] : ["text"], contextWindow: row.contextWindow };
    });
    const aliases = Object.create(null);
    for (const row of catalog.enabledModels) {
      const same = catalog.enabledModels.filter(other => other.model === row.model);
      const fallback = same.find(other => other.providerId === "default") ?? same.find(other => other.selection.providerId === catalog.selectionAliases?.["default/default"]?.providerId && other.id === catalog.selectionAliases?.["default/default"]?.modelId);
      if (same.length === 1 || fallback?.id === row.id) aliases[row.model] = row.workModelId;
    }
    return { models: mapped, options: mapped.map(model => ({ model, disabledReason: null })), configured: true, aliases };
  }, [catalog, models, options]);
}
