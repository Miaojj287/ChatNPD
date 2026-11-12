"use strict";
const record = value => value !== null && typeof value === "object" && !Array.isArray(value);
const statuses = new Set(["pending", "in_progress", "completed"]);
function planObservation(input, { assistantId, toolCallId } = {}) {
  if (typeof assistantId !== "string" || !assistantId || assistantId.length > 512
    || typeof toolCallId !== "string" || !toolCallId || toolCallId.length > 512) throw Error("计划更新不属于当前回复");
  if (!record(input) || !Array.isArray(input.plan) || input.plan.length < 1 || input.plan.length > 32
    || input.explanation != null && (typeof input.explanation !== "string" || input.explanation.length > 2000 || input.explanation.includes("\0"))) throw Error("计划须包含1至32项有效步骤");
  const plan = input.plan.map(item => {
    if (!record(item) || typeof item.step !== "string" || !item.step.trim() || item.step.length > 2000 || item.step.includes("\0") || !statuses.has(item.status)) throw Error("计划步骤或状态无效");
    return { step: item.step.trim(), status: item.status };
  });
  if (plan.filter(item => item.status === "in_progress").length > 1) throw Error("计划一次只能有一项正在进行的步骤");
  if (Buffer.byteLength(JSON.stringify(plan)) > 32768) throw Error("计划内容超过保存范围");
  return { status: "complete", type: "todo-list", source: "model-reported-plan", assistantId, toolCallId,
    plan, ...(input.explanation?.trim() ? { explanation: input.explanation.trim() } : {}), observedAt: Date.now() };
}
function latestPlanObservation(research, assistantId) {
  for (const observation of [...(Array.isArray(research) ? research : [])].reverse()) {
    const value = observation?.result;
    if (observation.tool !== "update_plan" || value?.status !== "complete" || value.source !== "model-reported-plan" || value.assistantId !== assistantId) continue;
    try {
      const checked = planObservation(value, value);
      return { ...checked, observedAt: value.observedAt };
    } catch { /* Invalid observations do not become a plan. */ }
  }
  return null;
}
module.exports = { planObservation, latestPlanObservation };
