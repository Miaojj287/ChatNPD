"use strict";
const REPLY_TOTAL_TIMEOUT_MS = 30 * 60 * 1000;
const RESEARCH_BUDGET_MS = 10 * 60 * 1000;
const FINAL_ANSWER_RESERVE_MS = 3 * 60 * 1000;
const MAX_MODEL_ROUNDS = 12;
// These built-ins only inspect local components or derive a view from already
// observed facts; they cannot start network, plugin, or write operations.
const FINAL_SAFE_TOOLS = new Set(["validate_native_content", "native_component_source", "record_research_facts", "native_research_view", "native_report_view"]);
function finalSafeTool(name) { return FINAL_SAFE_TOOLS.has(name); }
function declaredName(tool) { return tool?.function?.name ?? tool?.name; }
function localFunctionDeclaration(tool, wireApi) {
  return wireApi === "openai-chat-completions" ? tool?.type === "function" && tool.function && typeof tool.function === "object"
    : wireApi === "responses" ? tool?.type === "function"
    : tool?.type == null && tool.input_schema && typeof tool.input_schema === "object";
}
function shouldFinalize({ remainingMs, roundIndex, resumedRound = false, maxRounds = MAX_MODEL_ROUNDS }) {
  return !resumedRound && (remainingMs <= FINAL_ANSWER_RESERVE_MS || roundIndex >= maxRounds - 2);
}
function finalizationPolicy({ roundIndex, maxRounds = MAX_MODEL_ROUNDS, finalizationAttempt = 0 } = {}) {
  if (!Number.isSafeInteger(maxRounds) || maxRounds < 2 || maxRounds > MAX_MODEL_ROUNDS
    || roundIndex != null && (!Number.isSafeInteger(roundIndex) || roundIndex < 0 || roundIndex >= maxRounds)
    || !Number.isSafeInteger(finalizationAttempt) || finalizationAttempt < 0) throw Error("回复收尾回合预算无效");
  // At most one local presentation round can precede the guaranteed answer
  // round. A time-triggered finalization also becomes tool-free on its next
  // attempt, even if research used fewer rounds than the maximum.
  const answerOnly = finalizationAttempt > 0 || roundIndex == null || roundIndex >= maxRounds - 1;
  return Object.freeze({ stage: answerOnly ? "answer-only" : "local-presentation", allowTools: !answerOnly,
    maxRounds, finalAnswerRound: maxRounds - 1, localPresentationRounds: answerOnly ? 0 : 1 });
}
const PRESENTATION_NOTE = "The remaining reply budget is reserved for finishing the requested report. This is the only remaining local presentation round. If necessary, use only the declared local validation or presentation tools with data already received. Do not perform more research, network, plugin, file or write operations. The next round must give the final answer. Preserve existing view IDs and successful source observations; mark missing or unverified facts without inventing data.";
const ANSWER_NOTE = "This is the final answer round. No tools can execute in this round. Complete the user's requested answer now using only observations and presentation results already received. Preserve successful native views and their IDs; explain missing or unverified facts clearly. Do not request another tool, promise later work, repeat completed operations, or invent evidence.";
function appendNote(body, wireApi, note) {
  if (wireApi === "responses") {
    if (typeof body.instructions !== "string" && body.instructions != null) throw Error("Responses收尾指令格式无效");
    const prior = body.instructions ?? "";
    body.instructions = prior.replaceAll("\n\n" + PRESENTATION_NOTE, "").replaceAll("\n\n" + ANSWER_NOTE, "") + "\n\n" + note;
  } else if (wireApi === "anthropic-messages") {
    if (!Array.isArray(body.messages)) throw Error("Anthropic收尾上下文格式无效");
    const last = body.messages.at(-1);
    if (last?.role === "user" && last.content?.length === 1 && last.content[0]?.type === "text"
      && [PRESENTATION_NOTE, ANSWER_NOTE].includes(last.content[0].text)) body.messages.pop();
    body.messages.push({ role: "user", content: [{ type: "text", text: note }] });
  } else {
    const system = body.messages?.[0];
    if (system?.role !== "system" || typeof system.content !== "string") throw Error("Chat Completions收尾系统指令格式无效");
    system.content = system.content.replaceAll("\n\n" + PRESENTATION_NOTE, "").replaceAll("\n\n" + ANSWER_NOTE, "") + "\n\n" + note;
  }
}
function finalAnswerRequest(body, wireApi, options) {
  if (!["responses", "openai-chat-completions", "anthropic-messages"].includes(wireApi)) throw Error("回复收尾协议无效");
  const policy = finalizationPolicy(options);
  const next = structuredClone(body);
  // Preserve the exact schemas of the original local tools. Remote provider
  // tools cannot be fenced by the local execution gate, so omit all of those
  // from this request, while retaining every prior assistant/tool-result item.
  if (Array.isArray(next.tools)) next.tools = policy.allowTools ? next.tools.flatMap(tool => {
    if (wireApi === "responses" && tool?.type === "namespace") {
      const tools = (tool.tools ?? []).filter(nested => localFunctionDeclaration(nested, wireApi) && finalSafeTool(`${tool.name}.${declaredName(nested)}`));
      return tools.length ? [{ ...tool, tools }] : [];
    }
    return localFunctionDeclaration(tool, wireApi) && finalSafeTool(declaredName(tool)) ? [tool] : [];
  }) : [];
  if (Array.isArray(next.tools) && next.tools.length === 0) delete next.tools;
  const hasTools = Array.isArray(next.tools) && next.tools.length > 0;
  next.tool_choice = wireApi === "anthropic-messages" ? { type: hasTools ? "auto" : "none" } : hasTools ? "auto" : "none";
  delete next.parallel_tool_calls;
  appendNote(next, wireApi, policy.allowTools ? PRESENTATION_NOTE : ANSWER_NOTE);
  return next;
}
// Per-reply public fetch budget. After the soft count the model-facing tool
// result carries a gentle "you have enough, answer now" note; beyond the hard
// count further calls are returned as not-executed errors. Saved observations
// are unchanged. An explicit list of user-named sources raises the read cap.
const FETCH_LIMITS = Object.freeze({ read_webpage: Object.freeze({ soft: 12, hard: 18 }), web_search: Object.freeze({ soft: 8, hard: 12 }) });
// Read-only public fetch tools that may run concurrently within one round.
const PARALLEL_FETCH_TOOLS = new Set(["read_webpage", "web_search"]);
const PARALLEL_FETCH_LIMIT = 4;
function createFetchBudget({ explicitSources = 0, prior = [] } = {}) {
  const counts = { read_webpage: 0, web_search: 0 };
  if (Array.isArray(prior)) for (const observation of prior)
    if (observation && Object.hasOwn(counts, observation.tool) && observation.result?.notExecuted !== true && observation.isError !== true) counts[observation.tool]++;
  const extra = Number.isSafeInteger(explicitSources) && explicitSources > 0 ? explicitSources : 0;
  return build(counts, extra);
}
function build(counts, extra) {
  const hard = name => name === "read_webpage" ? Math.max(FETCH_LIMITS.read_webpage.hard, extra + 4) : FETCH_LIMITS[name].hard;
  const soft = name => name === "read_webpage" ? Math.max(FETCH_LIMITS.read_webpage.soft, extra + 2) : FETCH_LIMITS[name].soft;
  return {
    tracked: name => Object.hasOwn(counts, name),
    counts: () => ({ ...counts }),
    fork: () => build({ ...counts }, extra),
    // A failed fetch (oversized page, 403, DNS) produced no source; it must not
    // consume the budget that the model needs to open an alternative source.
    release(name) { if (Object.hasOwn(counts, name) && counts[name] > 0) counts[name]--; },
    admit(name) {
      if (!Object.hasOwn(counts, name)) return { allowed: true, note: null };
      if (counts[name] >= hard(name)) return { allowed: false, note: null, result: { ok: false, status: "error", code: "FETCH_BUDGET_REACHED", error: "FETCH_BUDGET_REACHED", notExecuted: true,
        message: `This ${name} call was not executed: this reply already used ${counts[name]} ${name === "read_webpage" ? "webpage reads" : "searches"} (limit ${hard(name)}). Answer now from the sources already returned and mark anything still unsupported as unverified.` } };
      counts[name]++;
      const reads = counts.read_webpage, searches = counts.web_search;
      const note = counts[name] >= soft(name)
        ? `Fetch budget: ${reads} successful webpage reads and ${searches} searches used in this reply (limits ${hard("read_webpage")}/${hard("web_search")}). If every compared item already has a read source, write the answer now from the sources returned. If a requested item still has no source at all, continue with targeted lookups of different sites within the remaining budget. Do not reread pages already returned.`
        : null;
      return { allowed: true, note };
    },
  };
}
module.exports = { shouldFinalize, finalizationPolicy, finalAnswerRequest, REPLY_TOTAL_TIMEOUT_MS, RESEARCH_BUDGET_MS, MAX_MODEL_ROUNDS, finalSafeTool,
  FETCH_LIMITS, PARALLEL_FETCH_TOOLS, PARALLEL_FETCH_LIMIT, createFetchBudget };
