// REA step 5: the original ChatGPT turn layout for a ChatNPD Chat turn.
//
// 1. projectOriginalTurn: one saved Chat turn (a user message and the
//    assistant reply that follows it) -> the original turn object
//    {id, status, messageIds, logicalAnswerMessageId, items[]} with items in
//    arrival order (app-initial dAr/xEr shapes, plus ChatNPD-owned item types
//    where the original has no counterpart):
//      user-message -> chatgpt-reasoning-group (step 4 projection) ->
//      standalone items by tool start time (subagent extras, user input and
//      MCP form history, proposed plan, generated-image, mcp-tool-call app
//      blocks with their app forms) -> assistant-message (step 1 projection,
//      with output files as original `type:"file"` end resources) ->
//      reply error / stopped.
// 2. createOriginalChatTurn: the original turn container. `_F`
//    (chatgpt-conversation-turn-content, export t) is account-bound: it reads
//    ChatGPT conversation atoms (Ym/go/ld/yf/_o/ti...), the statsig client, the
//    router scope and mounts ads, paragen, page-save and memory panels. `$F`
//    is not exported and its user-message / assistant-message branches read
//    the same atoms (lD versions, Yi temporary chat, initial text animation).
//    Their layout rules are therefore reproduced here as a thin wrapper:
//      transcript turn  div[data-chatgpt-conversation-turn] flex flex-col
//        > div flex flex-col gap-1.5
//          > _F root   div.group.flex.flex-col[data-talvt-turn-state]
//              > Qt    div.flex.flex-col.gap-3 (items in order; pC is
//                      display:contents and is omitted)
//              > En    action row (ED slot)
//          > Mqr slot  reply error / stopped (only the latest turn gets Mqr;
//                      rea-chat-modes ChatReplyStatus applies that rule)
//    and each item is rendered by its item renderer: the step 4 original
//    activity shell (uI sub-chain), the step 3 original body (gl chain), the
//    original user bubble (user-message jt via EditableUserMessage), and
//    ChatNPD renderers for item types without an original renderer, placed in
//    the item slots the original uses. Message items carry the original `ww`
//    wrapper attributes (data-message-id, data-message-author-role, data-turn,
//    data-testid) on the existing <article>, which find-in-chat, copy, quote
//    navigation and the selected-text overlay address.
//
// One switch: USE_ORIGINAL_TURN = false returns every turn to the legacy fixed
// layout. Each turn also falls back to it on its own if this path throws.
import { projectOriginalChatActivity } from "./rea-chat-original-activity.js";
import { projectOriginalAssistantMessage } from "./rea-chat-original-message.js";
import { readChatSubagents } from "./rea-chat-subagents.js";

export const USE_ORIGINAL_TURN = true;

const record = value => value !== null && typeof value === "object" && !Array.isArray(value);
const list = value => Array.isArray(value) ? value : [];
const finite = value => Number.isFinite(value) ? value : null;

/** Group a flat Chat message list into turns: each user message opens a turn; replies join the turn before them. */
export function groupChatTurns(messages) {
  const turns = [];
  for (const message of list(messages)) {
    if (!record(message)) continue;
    const last = turns.at(-1);
    if (message.role === "user" || !last) turns.push({ id: message.id, messages: [message] });
    else last.messages.push(message);
  }
  return turns;
}

// Tool start times by call id: the arrival position of items a tool produced.
function toolTimes(message) {
  const times = new Map();
  for (const tool of list(message?.activity?.tools)) if (record(tool) && typeof tool.id === "string") times.set(tool.id, { at: finite(tool.startedAt), name: tool.name });
  return times;
}
const SUBAGENT_TOOLS = new Set(["spawn_agent", "wait_agent", "followup_task", "send_input", "send_message", "resume_agent", "close_agent"]);
const SUBAGENT_EXTRA_ACTIONS = new Set(["sendMessage", "followupTask", "resumeAgent", "closeAgent"]);

function userItem(message) {
  return { type: "user-message", key: `user:${message.id}`, messageId: message.id, chatnpdMessageId: message.id, message: typeof message.text === "string" ? message.text : "",
    images: list(message.images).map(image => image?.id ?? null), attachments: list(message.files).map(file => ({ label: file?.name ?? "", kind: file?.kind ?? null })),
    chatGptFileAttachments: [], selectedTexts: list(message.selectedTextAttachments).map(row => row?.text ?? ""), targetedReplyLabel: null,
    comments: [], usedDictation: false, arrivedAt: finite(message.createdAt) };
}

// ChatNPD items without an original renderer, and original standalone items
// (generated-image, mcp-tool-call apps) at their tool's arrival position.
function standaloneItems(message, threadId) {
  const id = message.id, times = toolTimes(message), out = [];
  const at = callId => times.get(callId)?.at ?? null;
  const firstTool = test => { let best = null; for (const tool of list(message.activity?.tools)) if (record(tool) && test(tool) && Number.isFinite(tool.startedAt)) best = best == null ? tool.startedAt : Math.min(best, tool.startedAt); return best; };
  const subagents = threadId ? readChatSubagents(message, threadId) : [];
  const extras = subagents.filter(row => row.lifetime === "chat" || row.error || list(row.operations).some(operation => SUBAGENT_EXTRA_ACTIONS.has(operation?.action)));
  if (extras.length) out.push({ type: "chatnpd-subagent-extras", key: `subagent-extras:${id}`, chatnpdMessageId: id, childThreadIds: extras.map(row => row.childThreadId),
    arrivedAt: firstTool(tool => SUBAGENT_TOOLS.has(tool.name)) });
  for (const input of list(message.userInputRequests)) if (record(input) && input.localMessageId === id && input.requestId === message.requestId)
    out.push({ type: "chatnpd-user-input", key: `user-input:${input.id}`, chatnpdMessageId: id, requestId: input.id, toolCallId: input.toolCallId ?? null,
      arrivedAt: at(input.toolCallId) ?? finite(input.createdAt) });
  for (const row of list(message.mcpElicitations)) if (record(row) && row.localMessageId === id && row.requestId === message.requestId)
    out.push({ type: "chatnpd-mcp-elicitation", key: `mcp-elicitation:${row.id}`, chatnpdMessageId: id, elicitationId: row.id, toolCallId: row.toolCallId ?? null,
      arrivedAt: at(row.toolCallId) ?? finite(row.createdAt) });
  const plan = record(message.proposedPlan) ? message.proposedPlan : null;
  if (plan) out.push({ type: "chatnpd-proposed-plan", key: `proposed-plan:${plan.id}`, chatnpdMessageId: id, planId: plan.id,
    arrivedAt: at(plan.source?.toolCallId) ?? finite(plan.createdAt) });
  const imageAt = firstTool(tool => tool.name === "image_generation_call");
  const images = list(message.generatedImages).filter(image => record(image) && image.generated === true && image.localMessageId === id && image.requestId === message.requestId);
  for (const image of images) out.push({ type: "generated-image", key: `generated-image:${image.id}`, id: image.id, chatnpdMessageId: id, chatGptMessageId: id,
    src: null, status: image.error || !image.dataUrl ? "failed" : "completed", arrivedAt: imageAt });
  const pendingImage = message.status === "streaming" && list(message.activity?.tools).some(tool => tool?.name === "image_generation_call" && tool.status === "in_progress");
  if (!images.length && (pendingImage || message.generatedImageError)) out.push({ type: "generated-image", key: `generated-image:${id}:pending`, id: `${id}:pending`,
    chatnpdMessageId: id, chatGptMessageId: id, src: null, status: pendingImage ? "in_progress" : "failed", arrivedAt: imageAt });
  const calls = new Set();
  for (const app of list(message.mcpApps)) {
    if (!record(app) || app.version !== 1 || typeof app.callId !== "string" || app.messageId !== id || (threadId && app.threadId !== threadId)
      || typeof app.resourceUri !== "string" || !app.resourceUri.startsWith("ui://") || calls.has(app.callId)) continue;
    calls.add(app.callId);
    out.push({ type: "mcp-tool-call", key: `mcp-app:${app.callId}`, chatnpdMessageId: id, callId: app.callId, mcpAppResourceUri: app.resourceUri,
      invocation: { server: app.serverName ?? "", tool: app.toolName ?? "", arguments: {} }, completed: true, arrivedAt: at(app.callId) });
  }
  // Timed items by tool start; untimed ones keep their order after them.
  const order = out.map((item, index) => ({ item, index }));
  order.sort((a, b) => (a.item.arrivedAt ?? Infinity) - (b.item.arrivedAt ?? Infinity) || a.index - b.index);
  const sorted = order.map(entry => entry.item);
  // App forms belong to their app (they arrive while the user works in it).
  const forms = list(message.mcpAppElicitations).filter(row => record(row) && row.localMessageId === id);
  if (forms.length) {
    const lastApp = sorted.map(item => item.type).lastIndexOf("mcp-tool-call");
    const item = { type: "chatnpd-mcp-app-forms", key: `mcp-app-forms:${id}`, chatnpdMessageId: id, callIds: forms.map(row => row.callId ?? null), arrivedAt: null };
    sorted.splice(lastApp < 0 ? sorted.length : lastApp + 1, 0, item);
  }
  if (message.mcpAppsError) sorted.push({ type: "chatnpd-mcp-apps-error", key: `mcp-apps-error:${id}`, chatnpdMessageId: id, arrivedAt: null });
  return sorted;
}

function endResources(message, threadId) {
  return list(message.outputFiles).filter(file => record(file) && (!threadId || file.threadId === threadId) && file.localMessageId === message.id && file.requestId === message.requestId)
    .map(file => ({ type: "file", name: file.name, file_name: file.name, file_id: file.id, mime: file.mime ?? null, matched_text: "",
      codex_file_citation_purpose: "output", chatnpdKind: file.kind ?? null }));
}

const groupCache = new WeakMap();
function reasoningGroup(message, threadId) {
  // Saved replies are immutable objects; streaming updates replace them.
  const cached = groupCache.get(message);
  if (cached && cached.threadId === threadId && !(message.status === "streaming")) return cached.group;
  const group = projectOriginalChatActivity(message, { threadId });
  groupCache.set(message, { threadId, group });
  return group;
}

function assistantItems(message, { threadId, sourceContext, assistantContent }) {
  const items = [], id = message.id;
  if (record(message.activity)) {
    const group = reasoningGroup(message, threadId);
    // Generated images are original turn items of their own (OA/hj), lifted
    // out of the group; the plan bar stays with the activity (todo-list slot).
    items.push({ type: "chatgpt-reasoning-group", key: `reasoning:${id}`, chatnpdMessageId: id, items: group.items.filter(item => item.type !== "generated-image"),
      activeReasoning: group.activeReasoning, reasoningRecap: group.reasoningRecap, completed: group.completed, doubleTextingPresentation: undefined,
      hasFinalAssistantStarted: group.hasFinalAssistantStarted, workStartedAtMs: group.workStartedAtMs, workCompletedAtMs: group.workCompletedAtMs,
      arrivedAt: finite(message.activity.startedAt) ?? finite(message.createdAt) });
  }
  items.push(...standaloneItems(message, threadId));
  const resources = endResources(message, threadId);
  const answer = assistantContent ? projectOriginalAssistantMessage(message, { sourceContext: sourceContext?.get?.(id) ?? [] }).item
    : { type: "assistant-message", messageId: id, latestMessageId: id, sourceMessageIds: [id], completed: message.status !== "streaming" };
  items.push({ ...answer, key: `assistant:${id}`, chatnpdMessageId: id, chatnpdEndResources: resources,
    chatnpdHasBody: Boolean(message.text || message.dynamicContent || message.researchViews?.length || message.status !== "streaming"),
    arrivedAt: finite(message.activity?.processingEndedAt) ?? finite(message.completedAt) ?? finite(message.createdAt) });
  if (message.error || message.status === "streaming" && message.backgroundRecovery?.recovering === true)
    items.push({ type: "chatnpd-reply-error", key: `error:${id}`, chatnpdMessageId: id, error: message.error ?? null, reconnecting: !message.error, arrivedAt: null });
  else if (message.status === "stopped") items.push({ type: "chatnpd-reply-stopped", key: `stopped:${id}`, chatnpdMessageId: id, arrivedAt: null });
  return items;
}

/**
 * Project one Chat turn (its messages in order) into the original turn object.
 * `assistantContent` adds the full step 1 assistant-message projection (the
 * renderer leaves that to the body item, which computes it itself).
 */
export function projectOriginalTurn(messages, { threadId = null, sourceContext = null, assistantContent = false } = {}) {
  const rows = list(messages).filter(record);
  const items = [];
  for (const message of rows) {
    if (message.role === "user") items.push(userItem(message));
    else if (message.role === "assistant") items.push(...assistantItems(message, { threadId, sourceContext, assistantContent }));
  }
  const answers = rows.filter(message => message.role === "assistant"), answer = answers.at(-1) ?? null;
  const status = answers.some(message => message.status === "streaming") ? "in_progress"
    : answer && ["stopped", "interrupted"].includes(answer.status) ? "cancelled" : "complete";
  return { id: rows[0]?.id ?? null, status, messageIds: rows.map(message => message.id), logicalAnswerMessageId: answer?.id ?? null,
    firstServerMessageId: null, suppressTurnActions: false, items };
}

// Item types that render in the action/error slots outside Qt.
const TAIL_TYPES = new Set(["chatnpd-reply-error", "chatnpd-reply-stopped"]);
// Standalone slot names in the legacy order; any slot the projection did not
// place is still rendered before the answer (each returns null when empty).
const STANDALONE_SLOTS = ["activity", "subagentExtras", "userInputHistory", "elicitationHistory", "planSummary", "generatedImages", "mcpApps", "mcpAppElicitations", "mcpAppsError"];
const SLOT_BY_TYPE = { "chatgpt-reasoning-group": "activity", "chatnpd-subagent-extras": "subagentExtras", "chatnpd-user-input": "userInputHistory",
  "chatnpd-mcp-elicitation": "elicitationHistory", "chatnpd-proposed-plan": "planSummary", "generated-image": "generatedImages", "mcp-tool-call": "mcpApps",
  "chatnpd-mcp-app-forms": "mcpAppElicitations", "chatnpd-mcp-apps-error": "mcpAppsError" };
// Which renderer each item type uses (recorded by the render probe).
export const TURN_ITEM_RENDERERS = Object.freeze({
  "user-message": "original user bubble (user-message jt) + ChatNPD attachment/selected-text cards",
  "chatgpt-reasoning-group": "original Chat reply shell (uI rules, step 4) over mr/De/qA/hA, $D, Iv, VM, UO",
  "assistant-message": "original ChatGPT Markdown view (gl/Uc/Oc/gc, step 3) + ChatNPD output-file cards in the bn slot",
  "generated-image": "ChatNPD ChatGeneratedImages (original image components)",
  "mcp-tool-call": "ChatNPD MCP app host",
  "chatnpd-mcp-app-forms": "ChatNPD MCP app forms", "chatnpd-mcp-apps-error": "ChatNPD status text",
  "chatnpd-subagent-extras": "ChatNPD ChatSubagents extras", "chatnpd-user-input": "ChatNPD input history (original input summary)",
  "chatnpd-mcp-elicitation": "ChatNPD MCP form history", "chatnpd-proposed-plan": "ChatNPD plan summary (original PlanSummary)",
  "chatnpd-reply-error": "original Mqr (latest turn) / ChatNPD error text", "chatnpd-reply-stopped": "ChatNPD stopped status",
});

export function createOriginalChatTurn({ React }) {
  const h = React.createElement;

  class TurnBoundary extends React.Component {
    constructor(props) { super(props); this.state = { failed: false }; }
    static getDerivedStateFromError() { return { failed: true }; }
    componentDidCatch(error) { console.warn("[ChatNPD] original Chat turn failed; legacy layout shown", error); }
    componentDidUpdate(previous) { if (this.state.failed && previous.resetKey !== this.props.resetKey) this.setState({ failed: false }); }
    render() {
      return this.state.failed ? h("div", { className: "flex flex-col gap-6", "data-chatnpd-original-turn": "fallback" }, this.props.renderLegacy()) : this.props.children;
    }
  }

  // slots(message) -> named nodes built by rea-chat-modes (each may be null);
  // articleProps(message) -> the <article> attributes find/scroll rely on.
  function OriginalTurn({ messages, threadId, slots, articleProps }) {
    const turn = projectOriginalTurn(messages, { threadId });
    const byId = new Map(messages.map(message => [message.id, { message, slots: slots(message), done: new Set() }]));
    const take = (entry, name) => { if (!entry || entry.done.has(name)) return null; entry.done.add(name); return entry.slots[name] ?? null; };
    const article = (entry, role, children) => h("article", { ...articleProps(entry.message), "data-turn": role,
      "data-testid": `conversation-turn-${entry.message.id}`, "data-chatnpd-turn-item": `${role}-message` }, ...children);
    const items = [], tail = [], notes = [];
    let actions = null;
    for (const item of turn.items) {
      const entry = byId.get(item.chatnpdMessageId);
      if (!entry) continue;
      const s = entry.slots;
      if (TAIL_TYPES.has(item.type)) { tail.push(h(React.Fragment, { key: item.key }, take(entry, "status"))); continue; }
      if (item.type === "user-message") {
        // $F user-message: Hm heading, then the group/user-message column
        // (images, files, quoted selections, bubble).
        items.push(h(React.Fragment, { key: item.key }, article(entry, "user", [take(entry, "heading"),
          h("div", { className: "group/user-message flex flex-col items-end gap-2" }, take(entry, "images"), take(entry, "files"), take(entry, "selectedText"), take(entry, "bubble"))])));
        continue;
      }
      if (item.type === "assistant-message") {
        // Standalone slots the projection did not place still render here, in
        // the legacy order, so no reply part is lost.
        const rest = STANDALONE_SLOTS.map(name => take(entry, name)).filter(node => node != null);
        if (rest.length) items.push(h(React.Fragment, { key: `${item.key}:rest` }, ...rest));
        // $F assistant-message: Hm heading, vr body (gl Markdown, then bn end
        // resources).
        const resources = item.chatnpdEndResources?.length || entry.message.outputFileWarnings?.length
          ? h("div", { className: "mt-3 w-full", "data-chatnpd-end-resources": entry.message.id }, take(entry, "outputFiles")) : null;
        items.push(h(React.Fragment, { key: item.key }, article(entry, "assistant", [take(entry, "heading"), take(entry, "images"), take(entry, "files"),
          take(entry, "answer") ?? take(entry, "placeholder"), resources, take(entry, "outputFiles"), take(entry, "dynamicError"), take(entry, "sources")])));
        // _F En: one action row for the logical answer, after the items.
        actions = take(entry, "actions") ?? actions;
        notes.push(h(React.Fragment, { key: `${item.key}:canonical` }, take(entry, "anthropicError")));
        continue;
      }
      const slot = SLOT_BY_TYPE[item.type];
      const node = slot ? take(entry, slot) : null;
      if (node != null) items.push(h(React.Fragment, { key: item.key }, node));
    }
    for (const entry of byId.values()) { const left = take(entry, "status"); if (left != null) tail.push(h(React.Fragment, { key: `status:${entry.message.id}` }, left)); }
    return h("div", { className: "flex flex-col", "data-chatgpt-conversation-turn": "true", "data-chatgpt-conversation-turn-id": turn.id, "data-chatnpd-original-turn": "_F" },
      h("div", { className: "flex flex-col gap-1.5" },
        h("div", { className: "group flex flex-col", "data-talvt-turn-state": turn.status },
          h("div", { className: "flex flex-col gap-3 browser:gap-1" }, ...items),
          actions),
        // Mqr slot: error / stopped status, then the canonical-context note.
        ...tail, ...notes));
  }

  return function ChatTurn({ messages, threadId, slots, articleProps, renderLegacy }) {
    const resetKey = messages.map(message => `${message.id}:${message.status}`).join("|");
    return h(TurnBoundary, { resetKey, renderLegacy }, h(OriginalTurn, { messages, threadId, slots, articleProps }));
  };
}
