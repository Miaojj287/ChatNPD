/** Actual local plan observations are scoped to the owning assistant reply. */
export function readChatPlan(message) {
  const value = message?.activity?.plan;
  if (value?.type !== "todo-list" || value.source !== "model-reported-plan" || value.assistantId !== message.id
    || value.status !== "complete" || !Array.isArray(value.plan) || !value.plan.length || value.plan.length > 32) return null;
  if (value.plan.some(item => typeof item?.step !== "string" || !item.step.trim() || item.step.length > 2000
    || !["pending", "in_progress", "completed"].includes(item.status))) return null;
  // Original thread summary (chatgpt-thread-summary-panel-model P/T): once a
  // final answer finished successfully after the plan update, every step is
  // shown completed. A completed reply therefore shows the full plan state,
  // not the last reported "step X / Y". The stored observation is unchanged.
  const finished = message.status === "complete";
  const isComplete = finished || value.plan.every(item => item.status === "completed");
  const inactiveLabel = ["stopped", "interrupted"].includes(message.status) ? "回复已停止，保留最后计划"
    : message.status === "error" ? "回复未完成，保留最后计划" : null;
  // A retained unfinished plan is not a running task. Keep the stored plan
  // untouched, but stop its in-progress animation after the reply has ended.
  const displayPlan = finished ? value.plan.map(item => item.status === "completed" ? item : { ...item, status: "completed" })
    : inactiveLabel ? value.plan.map(item => item.status === "in_progress" ? { ...item, status: "pending" } : item) : value.plan;
  return { id: value.toolCallId, type: "todo-list", plan: displayPlan, isComplete, inactiveLabel,
    ...(typeof value.explanation==="string"&&value.explanation.length<=2000?{explanation:value.explanation}:{}), observedAt:value.observedAt };
}
