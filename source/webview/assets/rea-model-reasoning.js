export const REASONING_LEVELS = Object.freeze([
  { value: "none", label: "无", description: "不使用额外推理" }, { value: "minimal", label: "极低", description: "尽快回答" },
  { value: "low", label: "低", description: "较快回答" }, { value: "medium", label: "中", description: "平衡速度与推理" },
  { value: "high", label: "高", description: "更充分推理" }, { value: "xhigh", label: "极高", description: "深入推理" },
  { value: "max", label: "最高", description: "最大推理强度" }, { value: "ultra", label: "超高", description: "供应商扩展档位" },
]);
export function reasoningLevels(model) { return REASONING_LEVELS.filter(row => model?.reasoningEfforts?.includes(row.value)); }
export function currentReasoning(model, selected) { const levels = reasoningLevels(model); return levels.find(row=>row.value===selected)?.value ?? levels.find(row=>row.value===model?.defaultReasoningEffort)?.value ?? levels[0]?.value ?? null; }
