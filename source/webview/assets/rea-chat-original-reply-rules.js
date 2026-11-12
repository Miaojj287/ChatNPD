// REA step 8: original rules for the Chat user bubble, the regenerate menu and
// the stop button, as pure functions. Each sub-feature has its own switch;
// turning one off returns that part to the previous ChatNPD behaviour.
//
// Evidence (reference/fixed-26.1021.31345/readable/webview/assets):
//  - Prompt editing. suggestion-bindings `F` passes onEditUserMessage to every
//    rendered turn; _F (chatgpt-conversation-turn-content 26111, 26366-26373)
//    gives onEditMessage to the turn's last user-message item unless it has a
//    targetedReplyLabel or a big-paste file attachment (`TF`: isBigPaste);
//    user-message `jt` (1049-1050) hides edit for the synthetic
//    "PLEASE IMPLEMENT THIS PLAN:" prompt (plan-implementation-request `r`).
//    Images do not block editing.
//  - Regenerate menu content `dD` (9171-9564): feedback input, Try again •
//    model, model rows, Think longer, Search / Don't search the web (chosen by
//    whether the reply came from web search: real_author === "tool:web").
//  - Stop button (app-primary hii 262555-262663): isLoading while stopping.

/** "original": the shipped gate above; "latest-without-files": only the newest prompt, and only without files; "legacy": every prompt. */
export const PROMPT_EDIT_RULE = "original";
/** Regenerate menu with the original dD items and strings (adds Think longer and the web-search switch). */
export const USE_ORIGINAL_REGENERATE_MENU = true;
/** Stop button shows the original loading state from the click until the stream ends. */
export const USE_STOPPING_STATE = true;

const PLAN_IMPLEMENTATION_PREFIX = "PLEASE IMPLEMENT THIS PLAN:";
const list = value => Array.isArray(value) ? value : [];

/** Whether a saved user prompt may be edited. `latestPrompt`: it is the newest user message of the thread. */
export function promptEditable(message, { latestPrompt = false, rule = PROMPT_EDIT_RULE } = {}) {
  if (message?.role !== "user") return false;
  if (rule === "legacy") return true;
  if (rule === "latest-without-files") return latestPrompt === true && list(message.files).length === 0;
  const text = typeof message.text === "string" ? message.text : "";
  if (text.startsWith(PLAN_IMPLEMENTATION_PREFIX)) return false;
  if (message.targetedReplyLabel != null) return false;
  return !list(message.files).some(file => file?.isBigPaste === true);
}

const WEB_TOOLS = new Set(["web_search", "read_webpage"]);
/** Whether a reply used web search (the original's real_author === "tool:web"). */
export function replyUsedWebSearch(message) {
  if (list(message?.activity?.tools).some(tool => WEB_TOOLS.has(tool?.name) && tool.status !== "error")) return true;
  return list(message?.research).some(row => WEB_TOOLS.has(row?.tool) && row.isError !== true);
}

/**
 * Think longer: the highest reasoning effort the reply's model lists (its
 * catalog row keeps them in ascending order), or null when it lists none or
 * the reply already used it.
 */
export function thinkLongerEffort(modelRow, message) {
  const efforts = list(modelRow?.reasoningEfforts).filter(value => typeof value === "string" && value);
  const highest = efforts.at(-1) ?? null;
  return highest && message?.reasoningEffort !== highest ? highest : null;
}

/** Key of a running request for the stopping state (null when nothing runs). */
export function stopRequestKey(request) {
  return request?.id && request?.requestId ? `${request.id}\u0000${request.requestId}` : null;
}
