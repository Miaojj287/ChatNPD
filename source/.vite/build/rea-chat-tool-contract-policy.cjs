"use strict";

const { createHash } = require("node:crypto");
const { resolveModelProtocolCapabilities } = require("./rea-chat-model-protocol-capabilities.cjs");
const record = value => value !== null && typeof value === "object" && !Array.isArray(value);
const hash = value => createHash("sha256").update(JSON.stringify(value)).digest("hex");
const name = value => typeof value === "string" && /^[A-Za-z0-9_-]{1,64}$/.test(value);
const fail = (code, message) => { throw Object.assign(Error(message), { code }); };
const identity = contract => ({ version: contract.version, model: contract.model, wireApi: contract.wireApi,
  declaredTools: contract.declaredTools, toolsSha256: contract.toolsSha256, choice: contract.choice,
  requiredTool: contract.requiredTool, capability: contract.capability });

// Capture the exact owner-prepared request contract. This helper does not
// choose a provider, turn auto into required, alter schemas or send a request.
function captureChatToolContract(settings, request, { requiredTool = null } = {}) {
  if (settings?.wireApi !== "openai-chat-completions" || !record(request) || request.model !== settings.model)
    fail("MODEL_TOOL_CONTRACT", "工具合同须来自当前模型的原Chat Completions请求。");
  const tools = request.tools ?? [];
  if (!Array.isArray(tools) || tools.length > 1024) fail("MODEL_TOOL_CONTRACT", "原请求工具声明不是有界列表。");
  const declaredTools = [], seen = new Set();
  for (const tool of tools) {
    if (!record(tool) || tool.type !== "function" || !record(tool.function) || !name(tool.function.name) || seen.has(tool.function.name))
      fail("MODEL_TOOL_CONTRACT", "原请求工具名称、类型或唯一性无法核对。");
    seen.add(tool.function.name); declaredTools.push(tool.function.name);
  }
  if (requiredTool !== null && (!name(requiredTool) || !seen.has(requiredTool)))
    fail("MODEL_TOOL_CONTRACT", "任务必需工具没有在当前原请求声明中，未补造工具。");
  const requestedChoice = request.tool_choice ?? (tools.length ? "auto" : "none");
  let choice;
  if (["auto", "none", "required"].includes(requestedChoice)) choice = { mode: requestedChoice, name: null };
  else if (record(requestedChoice) && Object.keys(requestedChoice).every(key => ["type", "function"].includes(key))
    && requestedChoice.type === "function" && record(requestedChoice.function)
    && Object.keys(requestedChoice.function).length === 1 && name(requestedChoice.function.name)
    && seen.has(requestedChoice.function.name)) choice = { mode: "named", name: requestedChoice.function.name };
  else fail("MODEL_TOOL_CONTRACT", "原tool_choice不是明确枚举或已声明函数，未猜测工具选择。");
  if (["required", "named"].includes(choice.mode) && !tools.length) fail("MODEL_TOOL_CONTRACT", "必需调用合同没有可调用工具声明。");
  const resolved = resolveModelProtocolCapabilities(settings);
  const contract = { version: 1, model: settings.model, wireApi: settings.wireApi, declaredTools,
    toolsSha256: hash(tools), choice, requiredTool,
    capability: { family: resolved.family, authority: resolved.authority, fingerprint: resolved.fingerprint,
      functionCalling: resolved.functionCalling, forcedToolChoice: resolved.forcedToolChoice,
      configuredFields: resolved.configuredFields },
    note: "已发选择与服务能力分开记录；auto允许零工具，能力声明不证明该模型或服务已执行工具。" };
  contract.contractSha256 = hash(identity(contract));
  return Object.freeze(contract);
}

// Inspect only the confirmed structured call identities. Public JSON drafts,
// prose and opaque reasoning never become calls through this policy.
function assessCompletedChatToolContract(contract, round) {
  if (!record(contract) || contract.version !== 1 || contract.wireApi !== "openai-chat-completions"
    || hash(identity(contract)) !== contract.contractSha256) fail("MODEL_TOOL_CONTRACT", "原已发工具选择合同发生变化。");
  if (!record(round) || round.complete !== true || !Array.isArray(round.toolCalls) || round.toolCalls.length > 64
    || !["stop", "tool_calls"].includes(round.finishReason)) fail("MODEL_TOOL_CONTRACT_INCOMPLETE", "模型工具回合未确认完整；未执行或补造工具。");
  const calls = round.toolCalls, ids = new Set();
  for (const call of calls) {
    if (!record(call) || call.kind !== "function" || typeof call.id !== "string" || !call.id || call.id.includes("\0")
      || call.id.length > 512 || ids.has(call.id) || !contract.declaredTools.includes(call.name))
      fail("MODEL_TOOL_CONTRACT", "已完成工具调用不属于原声明或调用身份重复。");
    ids.add(call.id);
  }
  if (round.finishReason === "stop" && calls.length || round.finishReason === "tool_calls" && !calls.length)
    fail("MODEL_TOOL_CONTRACT", "工具调用数量与原协议结束原因不一致。");
  if (contract.choice.mode === "none" && calls.length || contract.choice.mode === "required" && !calls.length
    || contract.choice.mode === "named" && (calls.length !== 1 || calls[0].name !== contract.choice.name))
    fail("MODEL_TOOL_CHOICE_VIOLATION", "模型终态没有遵守本次原tool_choice；已收到公开内容保留，工具结果未确认。");
  const requiredToolReturned = contract.requiredTool === null ? null : calls.some(call => call.name === contract.requiredTool);
  return { version: 1, contractSha256: contract.contractSha256, protocolComplete: true, requestChoiceSatisfied: true,
    choiceMode: contract.choice.mode, structuredCallCount: calls.length, requiredTool: contract.requiredTool, requiredToolReturned,
    status: requiredToolReturned === false ? "task-tool-missing" : calls.length ? "declared-calls-returned" : "optional-no-call",
    invalidArgumentCallCount: calls.filter(call => call.invalidArguments != null).length,
    toolResultConfirmed: false, resultOwnerMustConfirm: true, noToolDerivedFromText: true,
    message: requiredToolReturned === false ? "模型以auto完成回复，但没有返回本次必需工具；公开草稿保留，不能称报告工具已执行。"
      : "仅确认已发工具选择与结构化调用；工具执行、结果保存及显示仍由原所有者确认。" };
}

module.exports = { captureChatToolContract, assessCompletedChatToolContract };
