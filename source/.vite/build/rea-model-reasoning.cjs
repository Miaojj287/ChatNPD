"use strict";
const REASONING_EFFORTS = ["none", "minimal", "low", "medium", "high", "xhigh", "max", "ultra"];
const ANTHROPIC_EFFORTS = ["low", "medium", "high", "max"];
const GEMINI_MODEL = /^(?:models\/|google\/)?gemini-/i;
function normalizeModelReasoning(row, previous, wireApi) {
  // Gemini (OpenAI-compatible reasoning_effort): every Gemini 2.5/3/4 model
  // accepts low/medium/high; xhigh is gemini-4-hydrogen only and is refused
  // elsewhere, minimal maps to low on Gemini 4. Unset sends the model default.
  const preset = /^gpt-6\.1-sol(?:-\d{4}-\d{2}-\d{2})?$/.test(row.model ?? "") ? ["low", "medium", "high", "xhigh", "max"]
    : GEMINI_MODEL.test(row.model ?? "") ? ["low", "medium", "high"] : [];
  const efforts = row.reasoningEfforts ?? previous?.reasoningEfforts ?? preset;
  const allowed = wireApi === "anthropic-messages" ? ANTHROPIC_EFFORTS : REASONING_EFFORTS;
  if (!Array.isArray(efforts) || efforts.length > allowed.length || efforts.some(value => !allowed.includes(value)) || new Set(efforts).size !== efforts.length) throw Error("推理档位无效，请选择当前协议支持的档位");
  const ordered = allowed.filter(value => efforts.includes(value));
  const requested = ordered.length === 0 ? null : Object.hasOwn(row, "defaultReasoningEffort") && row.defaultReasoningEffort != null ? row.defaultReasoningEffort : previous?.defaultReasoningEffort && ordered.includes(previous.defaultReasoningEffort) ? previous.defaultReasoningEffort : ordered.includes("medium") ? "medium" : ordered[0];
  if (requested != null && !ordered.includes(requested)) throw Error("默认推理强度须为已启用档位；取消全部档位时请使用供应商默认");
  return { reasoningEfforts: ordered, defaultReasoningEffort: requested };
}
function modelReasoningFields(model, configured = {}, wireApi) {
  const data = normalizeModelReasoning({ ...configured, model }, null, wireApi);
  return { default_reasoning_level: data.reasoningEfforts.length > 0 ? (data.defaultReasoningEffort ?? "medium") : null,
    supported_reasoning_levels: data.reasoningEfforts.map(effort => ({ effort, description: `${effort} reasoning effort` })),
    supports_reasoning_effort_updates: data.reasoningEfforts.length > 0 };
}
function reasoningForModel(settings, requested) {
  const { reasoningEfforts, defaultReasoningEffort } = normalizeModelReasoning(settings, null, settings.wireApi);
  if (!reasoningEfforts.length) { if (requested != null) throw Error("当前模型未配置推理档位，请在模型设置中启用"); return { ...settings, reasoningEffort: null }; }
  const value = requested ?? defaultReasoningEffort;
  if (!reasoningEfforts.includes(value)) throw Error("当前推理强度已停用，请重新选择");
  return { ...settings, reasoningEffort: value };
}
function scheduledReasoningSelection({ automation, selection, models }) {
  if (!selection || !automation) return selection;
  const supported = models?.find(row => row.model === selection.model)?.supportedReasoningEfforts;
  if (Array.isArray(supported) && supported.length > 0) return selection;
  return automation.model === selection.model && automation.reasoningEffort != null ? { ...selection, reasoningEffort: automation.reasoningEffort } : selection;
}
module.exports = { modelReasoningFields, normalizeModelReasoning, reasoningForModel, REASONING_EFFORTS, scheduledReasoningSelection };
