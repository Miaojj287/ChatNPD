"use strict";
// Resolve the current custom model default; never inherit a parent thread setting.
const reasoningValues = new Set(["none", "minimal", "low", "medium", "high", "xhigh", "max", "ultra", "persistent"]);

async function resolveCustomReasoningDefault(options) {
  const { local, providerId, model, effort, collaborationMode, readConfig, readModels } = options;
  const unchanged = { effort, collaborationMode, resolved: false, source: null };
  if (!local || providerId !== "rea_custom" || effort != null ||
      collaborationMode?.settings?.reasoning_effort != null || typeof model !== "string" || !model.trim()) return unchanged;

  let config;
  try { config = (await readConfig())?.config; }
  catch { throw Object.assign(new Error("Could not read the local custom model reasoning default"), { code: "CUSTOM_MODEL_DEFAULT_UNAVAILABLE" }); }
  if (config?.model_provider !== providerId) return unchanged;

  let selected = config.model === model && reasoningValues.has(config.model_reasoning_effort)
    ? config.model_reasoning_effort : null;
  let source = selected == null ? null : "config/read";
  if (selected == null) {
    let models;
    try { models = (await readModels())?.data; }
    catch { throw Object.assign(new Error("Could not read the local custom model reasoning default"), { code: "CUSTOM_MODEL_DEFAULT_UNAVAILABLE" }); }
    const entry = Array.isArray(models) ? models.find(entry => entry.model === model) : null;
    if (!reasoningValues.has(entry?.defaultReasoningEffort)) return unchanged;
    selected = entry.defaultReasoningEffort;
    source = "model/list";
  }

  if (collaborationMode != null) {
    return { effort, collaborationMode: { ...collaborationMode,
      settings: { ...collaborationMode.settings, reasoning_effort: selected } }, resolved: true, source };
  }
  return { effort: selected, collaborationMode, resolved: true, source };
}

module.exports = { resolveCustomReasoningDefault };
