// REA step 4: the original ChatGPT Chat reply activity for a ChatNPD Chat
// reply. Two parts:
//
// 1. projectOriginalChatActivity: one saved ChatNPD assistant message ->
//    the original turn item list of its reasoning group (app-initial
//    xEr/CEr/DDr shapes), in arrival order, plus the group fields uI reads
//    (activeReasoning, reasoningRecap, completed, turnStatus, ...).
// 2. OriginalChatActivity: the original Chat reply shell
//    (chatgpt-conversation-turn-content `uI`) for one reasoning group. `uI`
//    is not exported and reads ChatGPT conversation atoms, a statsig layer
//    and routes subagent clicks to the ChatGPT side panel, so its rules are
//    reproduced here in a thin wrapper while its sub-chain is mounted as
//    shipped: agent-activity-item `mr` (Cg) -> inline-followup-markdown
//    `De`/`F` (Zy/Xy) -> subagent-activity-chip-group `qA` (Hy) -> `hA`
//    (web-search `nA`, mcp-tool-call `va`/uy, ...), turn-content `$D`
//    (reasoning content), app-initial `Qjo` (Ei "Thinking" shimmer), `Iv`
//    (xy disclosure), timeline-activity-body (qy), app-initial `wP` (gp),
//    `UO` (plan) and `VM` (subagent chips, as wO mounts it).
//
// The reproduced uI configuration is a Chat (non-Work) conversation, no
// streaming-parent region, no double-texting presentation,
// useWorkTurnHeader=false (no worked-for header), MCP apps rendered by
// ChatNPD's own MCP app host, egress allowed as the legacy local Chat did.
//
// One switch: USE_ORIGINAL_ACTIVITY = false returns every reply to the legacy
// ChatActivityContent. Each reply also falls back to it on its own if the
// original path throws.
import { St as OriginalDisclosure, wt as initializeDisclosure, w as OriginalActivityUnits, T as initializeActivityUnits,
  F as OriginalPlanPill, I as initializeOriginalPlan, t as OriginalSubagentChips, n as initializeSubagentChips } from "./subagent-activity-chip-group-a0fc2223efe0.js";
import { t as activityItemGrouping, n as initializeActivityItemGrouping } from "./agent-activity-item-b830c0685103.js";
import { y as activityUnits, v as activityUnitKey, b as initializeActivityUnitHelpers } from "./inline-followup-markdown-cefdfb09cd7c.js";
import { t as OriginalActivityBody, n as initializeActivityBody } from "./timeline-activity-body-e91ecf82464f.js";
import { reaOriginalChatReasoningContent as OriginalReasoningContent, reaOriginalChatReasoningContentInit as initializeReasoningContent } from "./chatgpt-conversation-turn-content-2b28a90ef308.js";
import { DP as OriginalThinkingShimmer, OP as initializeThinkingShimmer, wP as OriginalTurnPadding, TP as initializeTurnPadding,
  $O as OriginalEgressPolicy, ek as initializeEgressPolicy, dan as subagentAggregateStatus, fan as initializeSubagentStatus,
  m0n as conversationDetailLevel, f0n as initializeDetailLevel, TXn as plainReasoningTitle, wXn as initializePlainTitle,
  pn as formatDuration, mn as initializeDuration, AQn as initializeOriginalScopes, GQn as originalThreadScope, CQn as originalUrlScope,
  PXn as OriginalComposerScope } from "./app-initial-feb30b196d11.js";
import { dkt as useOriginalIntl, lCt as OriginalScopeProvider, yIt as initializePreload, vIt as preloadWithStyles } from "./app-shared-2cae01273bae.js";
import { ChatActivity as LegacyChatActivity, reasoningRecords, reasoningMilliseconds, joinSummaryParts, leadingHeading } from "./rea-chat-activity.js";
import { publicChatSummaries } from "./rea-chat-public-summary.js";
import { readChatPlan } from "./rea-chat-plan-state.js";
import { readChatSubagents } from "./rea-chat-subagents.js";

export const USE_ORIGINAL_ACTIVITY = true;

const record = value => value !== null && typeof value === "object" && !Array.isArray(value);
const list = value => Array.isArray(value) ? value : [];
const finite = value => Number.isFinite(value) ? value : null;
const text = value => typeof value === "string" ? value : "";

// ChatNPD tool names -> the summary the original Chat work activity (DDr)
// carries as invocation.tool; the stored tool.label wins when present.
const TOOL_LABELS = { stock_quotes: "查询股票与ETF报价", value_portfolio: "读取报价并计算持仓", calculator: "计算",
  validate_native_content: "检查交互内容", update_plan: "更新计划", image_generation_call: "生成图片", read_local_context: "读取本地资料" };
// Subagent lifecycle tools are shown as the original subagent activity item.
const SUBAGENT_TOOLS = new Set(["spawn_agent", "wait_agent", "followup_task", "send_input", "send_message", "resume_agent", "close_agent"]);

// Original HEr action shapes; ChatNPD stores the same shape (snake_case accepted).
function webAction(tool) {
  const declared = tool.action, detail = text(tool.detail);
  if (declared?.type === "search") return { type: "search", query: typeof declared.query === "string" ? declared.query : null,
    queries: Array.isArray(declared.queries) ? declared.queries.filter(query => typeof query === "string") : null };
  if (["openPage", "open_page"].includes(declared?.type)) return { type: "openPage", url: typeof declared.url === "string" ? declared.url : detail || null };
  if (["findInPage", "find_in_page", "find"].includes(declared?.type)) return { type: "findInPage",
    url: typeof declared.url === "string" ? declared.url : null, pattern: typeof declared.pattern === "string" ? declared.pattern : null };
  if (tool.name === "read_webpage") return { type: "openPage", url: detail || null };
  if (tool.name === "web_search") return { type: "search", query: detail || null, queries: null };
  return null;
}
// Original UEr (app-initial): the visible detail of a web-search action.
function webQuery(action, fallback) {
  switch (action?.type) {
    case "search": return action.query ?? action.queries?.[0] ?? fallback;
    case "openPage": return action.url ?? fallback;
    case "findInPage": return action.pattern ?? action.url ?? fallback;
    default: return fallback;
  }
}
function toolResult(tool) {
  if (tool.status === "in_progress") return null;
  if (tool.status === "error" || tool.status === "partial" || tool.status === "stopped")
    return { type: "error", error: text(tool.error) || (tool.status === "partial" ? "部分结果未取得" : tool.status === "stopped" ? "已停止" : "未取得结果") };
  // DDr: a completed work activity carries its summary as text content.
  const content = [{ type: "text", text: text(tool.detail) || text(tool.label) || TOOL_LABELS[tool.name] || text(tool.name) }];
  return { type: "success", content, structuredContent: null, raw: { _meta: null, content, structuredContent: null } };
}
// ChatNPD tool activity is client-executed work: like the original Chat work
// activities (TDr/DDr) it carries chatGptWorkActivityId, which is what lets
// the original shell show it (plain web-search / mcp items are skipped).
function toolItem(tool) {
  const id = text(tool.id), workId = `chatnpd:${id}`, completed = tool.status !== "in_progress";
  const action = webAction(tool);
  if (action) return { type: "web-search", id, chatGptWorkActivityId: workId, action, query: webQuery(action, text(tool.detail)), completed,
    chatnpdStatus: tool.status, chatnpdStartedAt: finite(tool.startedAt) };
  const label = text(tool.label) || TOOL_LABELS[tool.name] || text(tool.name);
  // Plugin MCP tools are stored as "server / tool"; built-in tools have no connector.
  const pair = /^mcp_/.test(tool.name ?? "") ? /^(.+?) \/ (.+)$/.exec(label) : null;
  const server = pair ? pair[1] : "", toolName = pair ? pair[2] : label;
  // Built-in tools keep their stored display label through the original
  // toolDisplay.title slot (the label formatter would otherwise reduce a
  // mixed CJK label to its ASCII words); plugin MCP tools use the original
  // server/tool naming.
  return { type: "mcp-tool-call", id, chatGptWorkActivityId: workId, threadId: "chatgpt", callId: workId, functionName: `${server}__${toolName}`,
    invocation: { server, tool: pair ? toolName : text(tool.name) || toolName, arguments: typeof tool.code === "string" && tool.code ? { code: tool.code } : {} }, ...(pair ? {} : { toolDisplay: { title: label } }),
    appContext: null, mcpAppResourceUri: undefined, result: toolResult(tool),
    source: null, durationMs: finite(tool.endedAt) != null && finite(tool.startedAt) != null ? Math.max(0, tool.endedAt - tool.startedAt) : null,
    completed, chatnpdStatus: tool.status, chatnpdStartedAt: finite(tool.startedAt) };
}
// Original iEr activity shape for ChatNPD subagent records.
function subagentItem(rows, active) {
  const status = row => row.status === "completed" ? "done" : ["errored", "shutdown"].includes(row.status) ? "failed"
    : row.status === "interrupted" ? "failed" : "working";
  const kind = row => row.status === "completed" ? "completed" : row.status === "interrupted" ? "interrupted"
    : (row.operations ?? []).length ? "interacted" : "started";
  return { type: "chatgpt-subagent-activity", id: `subagents:${rows.map(row => row.childThreadId).join(",")}`,
    activities: rows.map(row => ({ threadId: row.childThreadId, displayName: text(row.taskName) || null, prompt: text(row.prompt),
      status: status(row), statusMessage: text(row.error) || null, activityKind: kind(row) })),
    completed: !active && rows.every(row => !["running", "queued", "stopping"].includes(row.status)), chatnpdRows: rows };
}

// Reasoning rows in the original xEr shape: one provider reasoning item is one
// reasoning item (summary parts joined as bla joins them).
function reasoningItems(message) {
  const typed = reasoningRecords(message), summary = publicChatSummaries(message);
  const groups = new Map();
  for (const row of summary.rows) {
    if (typed.rows.length && row.key === "legacy-public-summary") continue;
    let key = [row.key], roundIndex = null, startedAt = null;
    try { const parsed = JSON.parse(row.key); if (Array.isArray(parsed)) { key = parsed.slice(0, 3); roundIndex = Number.isSafeInteger(parsed[0]) ? parsed[0] : null;
      startedAt = typed.itemTimes.get(JSON.stringify(parsed.slice(0, 3))) ?? null; } } catch { /* Legacy summary keys have no position. */ }
    const id = `summary:${JSON.stringify(key)}`;
    const group = groups.get(id) ?? { id, parts: [], roundIndex, startedAt, endedAt: null, excerpt: false, streaming: false };
    group.parts.push(row.text); group.excerpt ||= row.excerpt; group.streaming ||= row.streaming; groups.set(id, group);
  }
  const rows = [...[...groups.values()].map(group => ({ ...group, text: joinSummaryParts(group.parts) })),
    ...typed.rows.map(row => ({ id: row.key, text: row.text, roundIndex: row.roundIndex, startedAt: row.startedAt, endedAt: row.endedAt,
      excerpt: row.excerpt, streaming: row.streaming }))];
  return { rows: rows.filter(row => row.text.trim()), spans: typed.spans, observed: typed.spans.length > 0 || rows.length > 0,
    unavailableText: summary.unavailableText };
}

/**
 * Project one saved assistant message into the original Chat reasoning group.
 * @returns {{ items: object[], activeReasoning?: object, reasoningRecap?: object, completed: boolean, turnStatus: string,
 *   hasFinalAssistantStarted: boolean, workStartedAtMs: number|null, workCompletedAtMs: number|null, plan: object|null,
 *   reasoningMs: number, reasoningObserved: boolean, unavailableText: boolean }}
 */
export function projectOriginalChatActivity(message, { threadId = null, now = Date.now() } = {}) {
  const activity = record(message?.activity) ? message.activity : null;
  const active = message?.status === "streaming";
  const reasoning = reasoningItems(message ?? {});
  const tools = list(activity?.tools).filter(tool => record(tool) && typeof tool.id === "string");
  const comments = list(activity?.comments).filter(item => record(item) && typeof item.text === "string" && item.text.trim());
  const entries = list(activity?.entries).length ? activity.entries
    : [...comments.map(item => ({ kind: "commentary", id: item.id })), ...tools.map(item => ({ kind: "tool", id: item.id }))];
  const subagents = threadId ? readChatSubagents(message, threadId) : [];
  const plan = readChatPlan(message);
  const hasReply = Boolean(text(message?.text).trim() || message?.dynamicContent?.contentReferences?.some?.(ref => ref?.model_dil_v2));
  // The answer has started: the reasoning group before it is complete
  // (original: reasoning_status ended / hasFinalAssistantStarted).
  const answerStarted = !active || Number.isFinite(activity?.processingEndedAt) || hasReply;

  // Arrival order: model rounds in order; within a round the reasoning that
  // precedes the round's commentary/tool calls. Rows carry start times when
  // the stream recorded them, otherwise their round; untimed legacy rows lead.
  const position = entry => {
    const tool = entry.kind === "tool" ? tools.find(item => item.id === entry.id) : null;
    const round = /^(?:round:)?(\d+)(?::|$)/.exec(String(entry.id ?? ""))?.[1];
    return { startedAt: finite(tool?.startedAt), roundIndex: round == null ? null : Number(round) };
  };
  const leads = (row, at) => row.startedAt != null && at.startedAt != null ? row.startedAt <= at.startedAt
    : row.roundIndex != null && at.roundIndex != null ? row.roundIndex <= at.roundIndex : true;
  const ordered = [], pending = [...reasoning.rows];
  for (const entry of entries) {
    const at = position(entry);
    while (pending.length && leads(pending[0], at)) ordered.push({ kind: "reasoning", row: pending.shift() });
    ordered.push(entry);
  }
  ordered.push(...pending.map(row => ({ kind: "reasoning", row })));

  const items = [];
  let subagentPlaced = false, planPlaced = false;
  const lastComment = comments.at(-1);
  for (const entry of ordered) {
    if (entry.kind === "reasoning") {
      const row = entry.row;
      items.push({ type: "reasoning", presentation: "thought", id: row.id, content: row.text, completed: !row.streaming,
        chatnpdRoundIndex: row.roundIndex, chatnpdStartedAt: row.startedAt, chatnpdExcerpt: row.excerpt, chatnpdLive: row.streaming });
      continue;
    }
    if (entry.kind === "commentary") {
      const comment = comments.find(item => item.id === entry.id);
      // Commentary between tool rounds is the original preamble reasoning item.
      if (comment) items.push({ type: "reasoning", presentation: "preamble", id: `commentary:${comment.id}`, content: comment.text,
        completed: !(active && comment === lastComment && comment.status === "in_progress") });
      continue;
    }
    const tool = tools.find(item => item.id === entry.id);
    if (!tool) continue;
    // update_plan is the original todo-list item (cmr), one per turn (latest
    // plan at the first position); it is not also a tool row.
    if (plan && tool.name === "update_plan") {
      if (!planPlaced) { items.push({ type: "todo-list", id: `todo-list:${plan.id}`, explanation: plan.explanation, plan: plan.plan, chatnpdPlan: plan,
        chatnpdStartedAt: finite(tool.startedAt) }); planPlaced = true; }
      continue;
    }
    if (subagents.length && SUBAGENT_TOOLS.has(tool.name)) {
      if (!subagentPlaced) { items.push(subagentItem(subagents, active)); subagentPlaced = true; }
      continue;
    }
    items.push(toolItem(tool));
    if (tool.name === "image_generation_call") for (const image of list(message.generatedImages)) items.push({ type: "generated-image", id: image.id,
      chatnpdRenderedBy: "chat-generated-images" });
  }
  if (subagents.length && !subagentPlaced) items.push(subagentItem(subagents, active));
  if (!items.some(item => item.type === "generated-image")) for (const image of list(message?.generatedImages))
    items.push({ type: "generated-image", id: image.id, chatnpdRenderedBy: "chat-generated-images" });
  if (plan && !planPlaced) items.push({ type: "todo-list", id: `todo-list:${plan.id}`, explanation: plan.explanation, plan: plan.plan, chatnpdPlan: plan });

  const reasoningMs = reasoning.spans.length ? reasoningMilliseconds(reasoning.spans, active ? now : finite(activity?.endedAt) ?? finite(message?.completedAt) ?? now)
    : reasoningMilliseconds(reasoning.rows.filter(row => row.startedAt != null && row.endedAt != null), now);
  const live = active && !answerStarted ? [...reasoning.rows].reverse().find(row => row.streaming) ?? null : null;
  const phase = activity?.phase ?? "connecting";
  const phaseMessage = phase === "connecting" ? activity?.localModel ? "本机模型正在读取上下文…" : "正在连接模型…" : phase === "rendering" ? "正在生成交互内容…" : null;
  const stopped = ["stopped", "interrupted"].includes(message?.status);
  const activeTitle = (live ? leadingHeading(live.text) : null) ?? phaseMessage;
  return {
    items,
    // Original jEr: the live reasoning title (reasoning_titles); ChatNPD's
    // leading **heading** of the streaming summary, or its own connect/render
    // phase text the original has no counterpart for.
    // Like jEr, no activeReasoning without a non-empty title ("Thinking" then).
    activeReasoning: active && !answerStarted && activeTitle ? { type: "reasoning", presentation: "thought", completed: false, content: activeTitle } : undefined,
    // LOCALLY SYNTHESIZED: the original Chat recap is server text
    // (reasoning_recap). Third-party providers send none, so ChatNPD derives
    // it from the measured reasoning time once the answer has started; the
    // shell formats it with the original l4s formatter.
    reasoningRecap: reasoning.observed && answerStarted ? { type: "collapse", content: null, durationMs: reasoningMs, chatnpdSynthesized: true } : undefined,
    completed: answerStarted,
    turnStatus: active ? "in_progress" : stopped ? "cancelled" : "complete",
    hasFinalAssistantStarted: answerStarted && (hasReply || !active),
    workStartedAtMs: finite(activity?.startedAt) ?? finite(message?.createdAt),
    workCompletedAtMs: finite(activity?.processingEndedAt) ?? finite(activity?.endedAt) ?? finite(message?.completedAt),
    plan, reasoningMs, reasoningObserved: reasoning.observed, unavailableText: reasoning.unavailableText,
  };
}

// Items ChatNPD renders through its own original-component hosts elsewhere in
// the reply (generated image gallery) or as their own turn slot (plan bar).
const RENDERED_OUTSIDE_GROUP = new Set(["generated-image", "todo-list"]);
// uI renders these through $F as standalone items instead of Cg grouping.
const STANDALONE_TYPES = new Set(["chatgpt-subagent-activity", "chatgpt-tool-approval", "chatgpt-network-access-denied",
  "chatgpt-image-gen-rate-limit", "chatgpt-python-execution"]);

// Stylesheets the original conversation page preloads with these chunks
// (app-primary __vite__mapDeps for local-conversation-page), loaded the way
// step 3 loads the Markdown view styles.
const ORIGINAL_ACTIVITY_STYLES = ["./app-shared-bd3e4e649b69.css", "./app-initial-56db6e0bcb8b.css", "./agent-activity-item-row-779f1a71f8f1.css",
  "./subagent-activity-chip-group-c24512139416.css", "./chatgpt-conversation-turn-content-6f261d5a5a27.css", "./ansi-block-cecb2c03ae9a.css",
  "./hover-card-280c7fb71b0a.css", "./widget-e4bfe9e3f201.css", "./user-formatted-text-fdce69a10464.css"];
let initialized = false;
function initializeOriginalActivity() {
  if (initialized) return; initialized = true;
  try { initializePreload(); void preloadWithStyles(() => Promise.resolve({}), ORIGINAL_ACTIVITY_STYLES, import.meta.url).catch(() => {}); } catch {}
  initializeOriginalScopes(); initializeEgressPolicy(); initializeThinkingShimmer(); initializeTurnPadding(); initializeSubagentStatus();
  initializeDetailLevel(); initializePlainTitle(); initializeDuration(); initializeDisclosure(); initializeActivityBody();
  initializeActivityItemGrouping(); initializeActivityUnitHelpers(); initializeActivityUnits(); initializeReasoningContent();
  initializeOriginalPlan(); initializeSubagentChips();
}

/** Recap text: original lO message ids and the l4s formatter (no locale, as dO calls it). */
export function synthesizedRecapText(intl, durationMs) {
  const elapsed = Number.isFinite(durationMs) && durationMs >= 1000 ? formatDuration(durationMs) : null;
  return elapsed
    ? intl.formatMessage({ id: "reasoningItem.thoughtWithElapsed", defaultMessage: "Thought for {elapsed}",
      description: "Message shown when AI has finished thinking, including elapsed time" }, { elapsed })
    : intl.formatMessage({ id: "reasoningItem.thought", defaultMessage: "Thought", description: "Message shown when AI has finished thinking" });
}

function createOriginalShell(React) {
  const h = React.createElement;

  function ReasoningNode({ item, threadId }) {
    const node = h(OriginalReasoningContent, { hostId: "local", item, localConversationId: threadId, shouldBlockExternalEgress: false });
    // ChatNPD live preview: the reasoning that is still streaming keeps the
    // fade-masked scroll area (8.75rem, pinned to the end) it had before.
    if (!item.chatnpdLive) return node;
    return h("div", { "data-chat-live-reasoning": true, className: "vertical-scroll-fade-mask overflow-y-auto [--edge-fade-distance:1rem]",
      style: { maxHeight: "8.75rem" }, ref: element => { if (element) element.scrollTop = element.scrollHeight; } }, node);
  }

  // Original wO mapping (subagent chips), with ChatNPD's own subagent panel
  // as the click target instead of the ChatGPT side panel.
  function SubagentNode({ item, onOpenSubagent }) {
    const intl = useOriginalIntl();
    const items = item.activities.map(activity => ({ id: activity.threadId, label: activity.displayName, seed: activity.threadId,
      onClick: onOpenSubagent ? () => { const row = item.chatnpdRows?.find(value => value.childThreadId === activity.threadId); if (row) onOpenSubagent(row); } : undefined }));
    return h(OriginalSubagentChips, { ariaLabel: intl.formatMessage({ id: "chatgptConversations.subagents.inline.section.ariaLabel", defaultMessage: "Subagent activity",
      description: "Accessible label for the inline Work subagent activity summary inside an assistant turn." }),
      className: "text-secondary", items, status: subagentAggregateStatus(item), statusAriaLive: "polite", testId: "chatgpt-subagent-activity" });
  }

  return function OriginalChatActivity({ message, threadId, onOpenSubagent }) {
    initializeOriginalActivity();
    const intl = useOriginalIntl();
    const [choice, setChoice] = React.useState(null);
    React.useEffect(() => { setChoice(null); }, [threadId, message.id]);
    const group = React.useMemo(() => projectOriginalChatActivity(message, { threadId }), [message, threadId]);
    const threadValue = React.useMemo(() => ({ clientThreadId: `local:${threadId}`, routeConversationId: null, orbitId: null }), [threadId]);
    const routeValue = React.useMemo(() => ({ routeKind: "other", pathname: globalThis.location?.pathname ?? "/", search: globalThis.location?.search ?? "" }), [threadId]);
    // hA reads the composer store (MCP permission links); the local Chat
    // composer identity, as the generated-image gallery provides it.
    const composerValue = React.useMemo(() => ({ kind: "local", clientThreadId: `local:${threadId}`, routeConversationId: null }), [threadId]);
    if (!message.activity) return null;

    // ---- uI (turn-content 29257-30058), Chat configuration ----
    const s = group.completed, n = group.activeReasoning ?? null, L = group.turnStatus === "cancelled";
    const D = group.reasoningRecap ? { ...group.reasoningRecap, content: synthesizedRecapText(intl, group.reasoningRecap.durationMs) } : null;
    const q = [];
    let G = [], ne = null, W = false;
    const K = closed => {
      if (G[0] == null || ne == null) return;
      q.push(h(OriginalEgressPolicy.Provider, { key: `agent-activity-${activityUnitKey(G[0], ne)}`, value: "allow" },
        h(OriginalActivityUnits, { allowAddSelectedTextToChat: false, conversationDetailLevel, conversationId: threadId, cwd: null,
          hostId: "local", isActivitySliceClosed: closed, isExploring: false, isReadOnly: true, isTurnCancelled: L, isTurnInProgress: !s,
          preserveSingleItemGroups: false, loadRemoteToolLogos: true, renderMcpApps: false, shouldAutoExpandMcpApps: false, units: activityUnits(G) })));
      G = []; ne = null;
    };
    for (const [index, item] of group.items.entries()) {
      if (RENDERED_OUTSIDE_GROUP.has(item.type)) continue;
      // uI skips plain web search and MCP calls in Chat; ChatNPD's tool rows
      // are work activities (chatGptWorkActivityId) and stay.
      if (item.type === "web-search" && !("chatGptWorkActivityId" in item)
        || item.type === "mcp-tool-call" && item.mcpAppResourceUri == null && !("chatGptWorkActivityId" in item)
        || item.type === "dynamic-tool-call") continue;
      if (item.type === "reasoning") {
        if (item.content.length === 0) {
          K(true);
          if (item.completed || D == null || n != null) continue;
          q.push(h(OriginalThinkingShimmer, { key: `active-reasoning-${index}` }));
          continue;
        }
        K(true);
        W ||= item.presentation === "thought" && item.content.trim().length > 0;
        q.push(h(ReasoningNode, { key: `reasoning-${index}`, item, threadId }));
        continue;
      }
      const grouping = STANDALONE_TYPES.has(item.type) ? null : activityItemGrouping(item);
      if (grouping != null) { ne ??= index; G.push(grouping); continue; }
      K(true);
      if (item.type === "chatgpt-subagent-activity") q.push(h(SubagentNode, { key: `${item.type}-${index}`, item, onOpenSubagent }));
    }
    K(s);
    const recapText = D?.type === "keep_inline" ? null : D?.content.trim() ?? null;
    // Original Ei message: the activeReasoning title. ChatNPD's projection has
    // no title while a provider thinks without one; that is "Thinking".
    const activeSummary = h(OriginalThinkingShimmer, { message: n == null ? undefined : plainReasoningTitle(n.content) });
    const body = h(OriginalActivityBody, null, ...q);
    // Iv applies defaultExpanded once; each header state is its own keyed
    // disclosure (as in uI), and the user's last toggle in this reply is kept
    // across the switch from the live state to the recap.
    const remember = event => {
      // Only the shell's own header (its first disclosure row), not the
      // activity group or row disclosures nested in its body.
      const header = event.currentTarget.querySelector("[aria-expanded]");
      if (header?.parentElement?.contains(event.target)) setChoice(header.getAttribute("aria-expanded") !== "true");
    };
    let shell = null;
    if (recapText) {
      shell = h(OriginalDisclosure, { key: "recap", canExpand: q.length > 0, shouldAnimateInitialCollapse: false, summary: recapText,
        defaultExpanded: q.length > 0 && choice === true }, body);
    } else {
      const ve = !s && D == null && !(n == null && q.length === 1 && W);
      if (ve) shell = h(OriginalDisclosure, { key: q.length > 0 ? "active-with-content" : "active-empty", canExpand: q.length > 0, defaultExpanded: choice ?? true,
        shouldAnimateInitialCollapse: false, summary: activeSummary }, body);
      else if (q.length > 0) shell = h(OriginalTurnPadding, { padding: "offset" }, h("div", { className: "flex flex-col gap-4" }, ...q));
      else if (!s) shell = h(OriginalTurnPadding, { padding: "offset" }, activeSummary);
    }
    const plan = group.plan;
    if (!shell && !plan) return null;
    return h(OriginalScopeProvider, { scope: originalThreadScope, value: threadValue },
      h(OriginalScopeProvider, { scope: originalUrlScope, value: routeValue },
      h(OriginalScopeProvider, { scope: OriginalComposerScope, value: composerValue },
        h("div", { className: "min-w-0 text-size-chat", "data-chat-activity": message.activity.phase ?? "connecting", "data-chatnpd-original-activity": "uI" },
          shell ? h("div", { className: "min-w-0", onClickCapture: shell.type === OriginalDisclosure ? remember : undefined }, shell) : null,
          group.unavailableText && shell ? h("span", { className: "text-xs text-tertiary" }, "部分公开摘要文字超出记录范围") : null,
          // Plan bar (original UO, as $F renders a todo-list item).
          plan ? h("div", { className: "pt-2", "data-chat-plan": plan.id },
            h(OriginalPlanPill, { item: plan, isComplete: plan.isComplete }),
            plan.inactiveLabel ? h("span", { className: "ms-2 text-xs text-tertiary" }, plan.inactiveLabel) : null) : null))));
  };
}

const shells = new WeakMap();
export function ChatActivity(props) {
  const { React } = props;
  if (!USE_ORIGINAL_ACTIVITY) return React.createElement(LegacyChatActivity, props);
  let entry = shells.get(React);
  if (!entry) {
    const h = React.createElement;
    const Shell = createOriginalShell(React);
    // Per-reply boundary: a failure in the original path shows this reply's
    // legacy activity; it retries when the reply changes.
    class Boundary extends React.Component {
      constructor(value) { super(value); this.state = { failed: false }; }
      static getDerivedStateFromError() { return { failed: true }; }
      componentDidCatch(error) { console.warn("[ChatNPD] original Chat activity failed; legacy activity shown", error); }
      componentDidUpdate(previous) { if (this.state.failed && previous.resetKey !== this.props.resetKey) this.setState({ failed: false }); }
      render() {
        return this.state.failed ? h("div", { "data-chatnpd-original-activity": "fallback" }, h(LegacyChatActivity, this.props.fallbackProps)) : this.props.children;
      }
    }
    entry = { Shell, Boundary }; shells.set(React, entry);
  }
  const { Shell, Boundary } = entry;
  return React.createElement(Boundary, { resetKey: `${props.message?.id}:${props.message?.status}:${props.message?.activity?.phase}`, fallbackProps: props },
    React.createElement(Shell, props));
}
