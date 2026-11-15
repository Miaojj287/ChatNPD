import { n as WorkedLabel, r as initializeWorkedLabel } from "./worked-for-item-content-78a5b53d07f6.js";
import { St as ActivityDisclosure, Ct as ActivitySummary, wt as initializeActivityDisclosure,
  reaOriginalThinkingLabel as thinkingLabel, reaOriginalThinkingLabelInit as initializeThinking,
  reaOriginalWebSearchRow as WebSearchRow, reaOriginalWebSearchRowInit as initializeWebSearch } from "./subagent-activity-chip-group-a0fc2223efe0.js";
import { t as ActivityBody, n as initializeActivityBody } from "./timeline-activity-body-e91ecf82464f.js";
import { s as ActivityHeader, c as initializeActivityHeader,
  a as ActivityLayout, o as initializeActivityLayout } from "./agent-activity-item-row-fa5342a7c173.js";
import { t as CitationPill, n as initializeCitation } from "./citation-pill-859845824d7b.js";
import { $c as OriginalMarkdown, el as initializeMarkdown, zVt as OriginalErrorBoundary, VVt as initializeErrorBoundary, pn as formatDuration, mn as initializeDuration } from "./app-initial-feb30b196d11.js";

import { n as initializeNativePrimitives, t as nativePrimitives } from "./src-1edaaae2db67.js";

import { chatMarkdownExtension } from "./rea-chat-markdown.js";
import { publicChatSummaries } from "./rea-chat-public-summary.js";
import { readChatPlan } from "./rea-chat-plan-state.js";
import { F as OriginalPlanPill, I as initializeOriginalPlan } from "./subagent-activity-chip-group-a0fc2223efe0.js";

const labels = { stock_quotes: "查询股票与ETF报价", value_portfolio: "读取报价并计算持仓", web_search: "搜索网页", read_webpage: "读取网页", calculator: "计算", validate_native_content: "检查交互内容", update_plan: "更新计划", image_generation_call:"生成图片", read_local_context:"读取本地资料" };
function safeSource(source) {
  try { const url = new URL(source.url); return ["https:", "http:"].includes(url.protocol) && !url.username && !url.password ? { ...source, url: url.href, host: url.hostname.replace(/^www\./, "") } : null; } catch { return null; }
}
function sourceTooltip(source) {
  const lines = [source.title || source.url];
  if (source.dateStatus === "conflicting") lines.push("网页声明日期存在冲突");
  else {
    if (/^\d{4}-\d{2}-\d{2}$/.test(source.publishedDate ?? "")) lines.push(`网页声明发布日：${source.publishedDate}`);
    if (/^\d{4}-\d{2}-\d{2}$/.test(source.modifiedDate ?? "")) lines.push(`网页声明修改日：${source.modifiedDate}`);
  }
  return lines.join("\n");
}
// Model thinking records (rounds[].thinking) and reasoning spans are written
// by the stream module beside the item records. Rows carry start times and
// round indexes so they interleave with tool activity in time order.
const finiteTime = value => Number.isFinite(value) ? value : null;
function reasoningRecords(message) {
  const content = message?.replyContent, rows = [], spans = [], itemTimes = new Map();
  if (content?.version !== 1 || content.localMessageId !== message?.id || !Array.isArray(content.rounds)) return { rows, spans, itemTimes };
  for (const round of content.rounds.slice(0, 12)) {
    for (const span of Array.isArray(round.reasoningSpans) ? round.reasoningSpans.slice(0, 256) : [])
      if (finiteTime(span?.startedAt) != null) spans.push({ startedAt: span.startedAt, endedAt: finiteTime(span.endedAt) });
    for (const item of Array.isArray(round.items) ? round.items.slice(0, 512) : [])
      if (item?.kind === "reasoning-summary" && finiteTime(item.startedAt) != null) itemTimes.set(JSON.stringify([round.roundIndex, item.outputIndex, item.providerItemId]), item.startedAt);
    if (round.presentation === "withheld-unverified") continue;
    const thinking = Array.isArray(round.thinking) ? round.thinking.slice(0, 64) : [];
    thinking.forEach((item, index) => {
      if (item?.kind !== "reasoning-summary") return;
      // One reasoning item is one row: its summary parts are joined as the
      // original reasoning content (bla) joins item.summary.
      const parts = (Array.isArray(item.parts) ? item.parts : []).filter(part => part?.kind === "summary" && typeof part.text === "string" && part.text.trim());
      if (!parts.length) return;
      rows.push({ key: `thinking:${round.roundIndex}:${item.providerItemId}:${Number.isSafeInteger(item.outputIndex) ? item.outputIndex : `i${index}`}`,
        text: joinSummaryParts(parts.map(part => part.text)), excerpt: parts.some(part => part.excerpt === true),
        streaming: message.status === "streaming" && item.status === "streaming", startedAt: finiteTime(item.startedAt), endedAt: finiteTime(item.endedAt),
        roundIndex: Number.isSafeInteger(round.roundIndex) ? round.roundIndex : null });
    });
  }
  return { rows, spans, itemTimes };
}
// Sum reasoning time only (overlapping spans merged); tool time is excluded.
function reasoningMilliseconds(spans, now) {
  const ranges = spans.map(span => [span.startedAt, span.endedAt ?? now]).filter(([a, b]) => b >= a).sort((x, y) => x[0] - y[0]);
  let total = 0, start = null, end = null;
  for (const [a, b] of ranges) {
    if (start == null || a > end) { if (start != null) total += end - start; start = a; end = b; }
    else end = Math.max(end, b);
  }
  return start == null ? 0 : total + end - start;
}
// Original bla: a multi-part summary keeps one content; the first part becomes
// its **heading** unless it already is one.
function joinSummaryParts(parts) {
  const [first, ...rest] = parts ?? [];
  return !first || rest.length === 0 ? first ?? "" : first.startsWith("**") ? [first, ...rest].join("\n\n") : [`**${first}**`, ...rest].join("\n\n");
}
// The original reasoning item uses a leading **heading** as its status text.
const leadingHeading = text => /^\s*\*\*([^\n]*?)\*\*/.exec(text ?? "")?.[1]?.trim() || null;
// Streaming body (original uO + trimStart): an unclosed leading ** hides the partial heading.
const withoutHeading = text => { const value = (text ?? "").trimStart(), match = value.match(/^\*\*([^\n]*?)\*\*/); return (match ? value.slice(match[0].length) : value.startsWith("**") ? "" : value).trimStart(); };
// Finished body (original Lsa): drop a leading **heading** or #-#### heading line;
// the mdast fallback (a first heading block, or a paragraph that is one strong) is
// approximated on the first block's text.
function finishedBody(text) {
  const raw = text ?? "", value = raw.trimStart(), bold = value.match(/^\*\*[^\n]*?\*\*\s*/);
  if (bold) return value.slice(bold[0].length).trim();
  const atx = raw.match(/^#{1,3}[ \t]+([^#\\*_[\]`<>&\r\n]+)(?:\r?\n|$)/);
  if (atx?.[1]?.trim()) return raw.slice(atx[0].length).trim();
  const block = /^\s*([^\n]+(?:\n(?!\s*\n)[^\n]*)*)(?:\n\s*\n|\s*$)/.exec(raw);
  const first = block?.[1]?.trim() ?? "";
  if (/^#{1,6}[ \t]+\S[^\n]*$/.test(first) || /^[^\n]+\n(?:=+|-+)[ \t]*$/.test(first) || /^(\*\*|__)(?:(?!\1)[\s\S])+\1$/.test(first))
    return raw.slice(block.index + block[0].length).trim();
  return raw;
}
// Original reasoning label (lO/dO): l4s duration, null under one second.
const thinkingElapsed = (ms, format) => Number.isFinite(ms) && ms >= 1000 ? format(ms) ?? null : null;
// Original oO markdown overrides. The CSS-module classes are kept (they apply
// when the shipped module CSS is loaded); m-0/my-0 keep its zero margins otherwise.
const reasoningComponentCache = new WeakMap();
function reasoningComponents(React) {
  let components = reasoningComponentCache.get(React);
  if (components) return components;
  const h = React.createElement, heading = tag => ({ children }) => h(tag, { className: "_heading_ysnbw_1 m-0 font-semibold" }, children);
  components = Object.freeze({
    p: ({ children }) => h("p", { className: "_paragraph_ysnbw_2 m-0 has-[[data-markdown-copy=inline-code]]:py-0.5" }, children),
    h1: heading("h1"), h2: heading("h2"), h3: heading("h3"),
    ul: ({ children }) => h("ul", { className: "_list_ysnbw_6 my-0 list-disc ps-4" }, children),
    ol: ({ children, start }) => h("ol", { className: "_list_ysnbw_6 my-0 list-decimal ps-4", start }, children),
    li: ({ children }) => h("li", { className: "m-0" }, children),
  });
  reasoningComponentCache.set(React, components);
  return components;
}
function ChatActivityContent({ React, message, threadId }) {
  initializeWorkedLabel(); initializeActivityDisclosure(); initializeActivityBody(); initializeActivityHeader(); initializeActivityLayout(); initializeThinking(); initializeWebSearch(); initializeCitation(); initializeMarkdown(); initializeNativePrimitives(); initializeDuration();
  const h = React.createElement, activity = message.activity;
  const [expandedChoice, setExpandedChoice] = React.useState(null);
  React.useEffect(() => { setExpandedChoice(null); }, [threadId, message.id]);
  const active = message.status === "streaming";
  if (!activity) return null;
  const publicSummary = publicChatSummaries(message);
  const reasoningData = reasoningRecords(message);
  // Provider thinking also reaches the legacy progress text; its typed rows replace that copy.
  const rawSummaryRows = [...publicSummary.rows.filter(row => !(reasoningData.rows.length && row.key === "legacy-public-summary")).map(row => {
    let roundIndex = null, startedAt = null;
    try { const key = JSON.parse(row.key); if (Array.isArray(key)) { roundIndex = Number.isSafeInteger(key[0]) ? key[0] : null; startedAt = reasoningData.itemTimes.get(JSON.stringify(key.slice(0, 3))) ?? null; } } catch { /* Legacy summary keys have no position. */ }
    return { ...row, roundIndex, startedAt };
  }), ...reasoningData.rows];
  // Finished rows drop their leading heading (original Lsa); rows left empty
  // have nothing to expand.
  const summaryRows = rawSummaryRows.map(row => ({ ...row, body: row.streaming ? withoutHeading(row.text) : finishedBody(row.text) })).filter(row => row.body.trim());
  const plan = readChatPlan(message);
  if (plan) initializeOriginalPlan();
  const tools = activity.tools ?? [], comments = (activity.comments ?? []).filter(item => typeof item.text === "string" && item.text.trim()), phase = activity.phase ?? "connecting";
  const hasReply = Boolean(message.text?.trim() || message.dynamicContent?.contentReferences?.some(ref => ref.model_dil_v2));
  const visibleComment = active && !hasReply ? comments.at(-1) : null;
  const currentTool = active ? [...tools].reverse().find(tool => tool.status === "in_progress") ?? (phase !== "answering" ? tools.at(-1) : null) : null;
  const roundEnded = activity.endedAt ?? message.completedAt ?? Date.now();
  const processedAt = activity.processingEndedAt ?? (!active ? activity.answerStartedAt ?? activity.firstTextAt : undefined);
  const ended = Number.isFinite(processedAt) ? processedAt : roundEnded;
  const reasoningObserved = reasoningData.spans.length > 0 || rawSummaryRows.length > 0;
  const thinkingSpans = reasoningData.spans.length ? reasoningData.spans : rawSummaryRows.filter(row => row.startedAt != null && row.endedAt != null).map(row => ({ startedAt: row.startedAt, endedAt: row.endedAt }));
  // Original l4s via dO is called without a locale (narrow "en" units: "3s", "1m 5s").
  const elapsed = thinkingSpans.length ? thinkingElapsed(reasoningMilliseconds(thinkingSpans, active ? Date.now() : roundEnded), ms => formatDuration(ms)) : null;
  const liveRow = active ? [...rawSummaryRows].reverse().find(row => row.streaming) ?? null : null;
  const liveHeading = liveRow ? leadingHeading(liveRow.text) : null;
  const phaseLabel = phase === "rendering" ? "正在生成交互内容…" : phase === "connecting" ? activity?.localModel ? "本机模型正在读取上下文…" : "正在连接模型…" : phase === "answering" || phase === "reasoning" && hasReply ? "正在回复…" : phase === "composing" ? "正在整理回复…" : "正在使用工具…";
  const stopped = ["stopped", "interrupted"].includes(message.status);
  const thinkingTitle = !stopped && (active ? phase === "reasoning" && !hasReply : reasoningObserved);
  const title = stopped
    ? h(WorkedLabel, { status: "stopped", startedAtMs: activity.startedAt ?? message.createdAt, completedAtMs: roundEnded })
    // Once thinking is done and the answer is streaming, the header already
    // reads as finished thinking ("已思考 3s"), as in the original.
    : active && hasReply && reasoningObserved && phase !== "rendering" ? thinkingLabel(false, elapsed)
    : active && (phase !== "reasoning" || hasReply)
      ? h("span", { className: "inline-flex items-center gap-2" }, h(WorkedLabel, { status: processedAt ? "worked" : "working", startedAtMs: activity.startedAt ?? message.createdAt, completedAtMs: processedAt ?? null }), h("span", {}, phaseLabel))
      : active ? h("span", { className: "inline-flex min-w-0 items-center gap-2" }, thinkingLabel(true, null), liveHeading ? h("span", { className: "min-w-0 truncate text-tertiary" }, liveHeading) : null)
      // Finished: thinking time covers reasoning segments only; with no
      // observed reasoning, use the original worked-for label ("用时").
      : reasoningObserved ? thinkingLabel(false, elapsed)
      : h(WorkedLabel, { status: "worked", startedAtMs: activity.startedAt ?? message.createdAt, completedAtMs: ended });
  // Like the original reasoning item, the live preview collapses once the
  // visible answer starts streaming; the user's own toggle still wins.
  const finalStarted = !active || Number.isFinite(processedAt) || hasReply;
  const expanded = expandedChoice ?? !finalStarted;
  const hasDetails = Boolean(tools.length || summaryRows.length || publicSummary.unavailableText || comments.length || activity.sources?.length);
  // Like the original, a finished turn shows no worked-for header when it has
  // nothing to disclose (no "用时 0秒" above failed turns). Hooks are above.
  if (!active && !hasDetails && !plan && !visibleComment && !reasoningObserved) return null;
  const entries = activity.entries?.length ? activity.entries : [...comments.map(item => ({ kind: "commentary", id: item.id })), ...tools.map(item => ({ kind: "tool", id: item.id }))];
  // Interleave thinking rows with commentary/tool entries: by start time when
  // both sides have one, otherwise by model round; untimed rows lead (legacy).
  const entryPosition = entry => {
    const tool = entry.kind === "tool" ? tools.find(item => item.id === entry.id) : null;
    const round = /^(?:round:)?(\d+)(?::|$)/.exec(String(entry.id ?? ""))?.[1];
    return { startedAt: finiteTime(tool?.startedAt), roundIndex: round == null ? null : Number(round) };
  };
  const rowLeads = (row, position) => row.startedAt != null && position.startedAt != null ? row.startedAt <= position.startedAt
    : row.roundIndex != null && position.roundIndex != null ? row.roundIndex <= position.roundIndex : true;
  const orderedEntries = [], pendingRows = [...summaryRows];
  for (const entry of entries) {
    const position = entryPosition(entry);
    while (pendingRows.length && rowLeads(pendingRows[0], position)) orderedEntries.push({ kind: "summary", row: pendingRows.shift() });
    orderedEntries.push(entry);
  }
  orderedEntries.push(...pendingRows.map(row => ({ kind: "summary", row })));
  function sourcesRow(raw, status, kind) {
    const sources = (raw ?? []).map(safeSource).filter(Boolean);
    if (!sources.length) return null;
    const unique = [...new Map(sources.map(source => [source.url, source])).values()];
    const pageReads = unique.filter(source => source.evidence === "page-read").length;
    const searchResults = unique.filter(source => source.evidence === "search-result").length;
    const otherResults = unique.length - pageReads - searchResults;
    // Returned URLs alone do not establish a successful page read. A partial
    // or failed operation reports the records it returned and its real state.
    const sourceSummary = status === "partial" ? `实际返回 ${unique.length} 个来源 · 部分资料不可用`
      : status === "error" ? `实际返回 ${unique.length} 个来源 · 本次操作未完成`
      : status === "stopped" ? `实际返回 ${unique.length} 个来源 · 已停止`
      : [pageReads ? `已读取 ${pageReads} 个网页` : "", searchResults ? `搜索返回 ${searchResults} 个网页` : "",
        otherResults ? `返回 ${otherResults} 个来源` : ""].filter(Boolean).join(" · ");
    const icon = source => h(nativePrimitives.favicon, { url: source.url, alt: "", size: 16 });
    const summary = h("span", { className: "inline-flex min-w-0 items-center gap-2 text-size-chat text-tertiary" },
      h("span", { className: "inline-flex items-center gap-0.5", "aria-hidden": true }, ...[...new Map(unique.map(source => [source.host, source])).values()].slice(0, 2).map(source => h("span", { key: source.host }, icon(source)))),
      sourceSummary);
    return h("div", { className: "min-w-0", "data-chat-source-group": kind },
      h(ActivityDisclosure, { summary, summaryKey: "sources", defaultExpanded: false, shouldAnimateInitialCollapse: false },
        h(ActivityBody, { className: "gap-1" }, ...unique.map(source => h("div", { key: source.url, className: "min-w-0 flex items-baseline gap-1 text-sm text-tertiary" },
          h(CitationPill, { href: source.url, label: source.host, icon: icon(source), ariaLabel: source.title || source.host, tooltipContent: sourceTooltip(source) }),
          h("span", { className: "min-w-0 truncate", children: source.title || source.host }))))));
  }
  const toolRow = tool => {
    const detail = typeof tool.detail === "string" ? tool.detail : "";
    const declared = tool.action;
    let action;
    if (declared?.type === "search") action = { type: "search", query: typeof declared.query === "string" ? declared.query : null,
      queries: Array.isArray(declared.queries) ? declared.queries.filter(query => typeof query === "string") : null };
    else if (["openPage", "open_page"].includes(declared?.type)) action = { type: "openPage", url: typeof declared.url === "string" ? declared.url : detail };
    else if (["findInPage", "find_in_page", "find"].includes(declared?.type)) action = { type: "findInPage",
      url: typeof declared.url === "string" ? declared.url : null, pattern: typeof declared.pattern === "string" ? declared.pattern : null };
    else action = tool.name === "read_webpage" ? { type: "openPage", url: detail }
      : tool.name === "web_search" ? { type: "search", query: detail, queries: null } : { type: "other" };
    const failed = ["error", "partial", "stopped"].includes(tool.status);
    const readLabel = tool.status === "in_progress" ? "正在读取网页"
      : tool.sources?.some(source => source.evidence === "page-read") ? "已读取网页" : "网页请求已结束";
    const row = h(WebSearchRow, { item: { query: detail, action, completed: tool.status !== "in_progress",
      title: failed ? `${tool.label ?? labels[tool.name] ?? tool.name} · ${tool.error ?? (tool.status === "partial" ? "部分结果未取得" : tool.status === "error" ? "未取得结果" : "已停止")}`
        : tool.name === "read_webpage" ? `${readLabel}${action.url ? ` · ${action.url}` : ""}`
        : tool.name === "web_search" || declared?.type === "search" ? undefined : tool.label ?? labels[tool.name] ?? tool.name } });
    const attempts = Array.isArray(tool.searchAttempts) ? tool.searchAttempts : [];
    if (!attempts.length) return row;
    const current = attempts.at(-1);
    const summary = h("span", { className: "text-sm text-tertiary" },
      `${current.engine} · ${current.status === "in_progress" ? "正在搜索" : current.status === "complete" ? "已返回结果" : "未取得结果"}${attempts.length > 1 ? ` · 已切换 ${attempts.length - 1} 次来源` : ""}`);
    return h("div", { className: "min-w-0", "data-chat-search-engine": current.engine }, row,
      h(ActivityDisclosure, { summary, summaryKey: "search-attempts", defaultExpanded: false, shouldAnimateInitialCollapse: false },
        h(ActivityBody, { className: "gap-1" }, ...attempts.map(attempt => h("div", { key: attempt.engine, className: "text-sm text-tertiary" },
          `${attempt.engine} · ${attempt.status === "in_progress" ? "正在搜索" : attempt.status === "complete" ? `返回 ${attempt.resultCount ?? ""} 个结果` : attempt.error || "未取得结果"}`)))));
  };
  return h("div", { className: "min-w-0 text-size-chat", "data-chat-activity": phase },
    // Iv's expanded state is internal and defaultExpanded applies only once.
    // Use its same original header/layout/summary primitives with one choice
    // per reply so phase changes can collapse, and deltas preserve user choice.
    h(ActivityLayout, { header: h(ActivityHeader, {
      disclosure: hasDetails ? { expanded, onToggle: () => setExpandedChoice(!expanded) } : undefined,
      children: h(ActivitySummary, { summary: title, summaryKey: finalStarted ? "done" : "working",
        summaryTransition: "static", className: thinkingTitle ? `${hasDetails ? "shrink " : ""}text-text/30 text-size-chat truncate group-hover/activity-header:text-default`
          : hasDetails ? "shrink group-hover/activity-header:text-default" : undefined }),
    }), body: hasDetails ? h("div", { hidden: !expanded, "data-chat-activity-details": true },
      h(ActivityBody, { className: "gap-3" },
        publicSummary.unavailableText ? h("span", { className: "text-xs text-tertiary", children: "部分公开摘要文字超出记录范围" }) : null,
        ...orderedEntries.map(entry => {
          // Original oO: one fade-masked 8.75rem scroll area in preview and expanded states.
          if (entry.kind === "summary") { const summary = entry.row; return h("div", { key: summary.key, "data-chat-public-summary": true,
            className: "vertical-scroll-fade-mask overflow-y-auto [--edge-fade-distance:1rem]", style: { maxHeight: "8.75rem" },
            ...(summary.streaming ? { "data-chat-live-reasoning": true, ref: element => { if (element) element.scrollTop = element.scrollHeight; } } : {}) },
            h(OriginalMarkdown, { hostId: "local", conversationId: threadId, isStreaming: summary.streaming, components: reasoningComponents(React),
              className: "_content_ysnbw_10 text-text/60 [&_*]:text-text/50 break-words text-size-chat [&_*]:text-size-chat", extensions: [chatMarkdownExtension], children: summary.body }),
            summary.excerpt ? h("span", { className: "text-xs text-tertiary", children: "公开摘要节选" }) : null); }
          if (entry.kind === "commentary") { const item = comments.find(item => item.id === entry.id); return item && item.id !== visibleComment?.id ? h(OriginalMarkdown, { key: `comment:${entry.id}`, hostId: "local", conversationId: threadId, extensions: [chatMarkdownExtension], className: "text-size-chat", children: item.text }) : null; }
          const tool = tools.find(item => item.id === entry.id); if (!tool) return null;
          if (tool.id === currentTool?.id) return null;
          return h("div", { key: tool.id, className: "min-w-0", "data-chat-tool-status": tool.status }, toolRow(tool), sourcesRow(tool.sources, tool.status, tool.name));
        }),
        !tools.some(tool => tool.sources?.length) && activity.sources?.length ? sourcesRow(activity.sources, "complete", "provider") : null)) : null }),
    visibleComment ? h(OriginalMarkdown, { hostId: "local", conversationId: threadId, extensions: [chatMarkdownExtension], className: "pt-2 text-size-chat", isStreaming: true,
      "data-chat-public-progress": true, children: visibleComment.text }) : null,
    plan ? h("div", { className: "pt-2", "data-chat-plan": plan.id },
      h(OriginalPlanPill, { item: plan, isComplete: plan.isComplete }),
      plan.inactiveLabel ? h("span", { className: "ms-2 text-xs text-tertiary", children: plan.inactiveLabel }) : null) : null,
    currentTool ? h("div", { key: currentTool.id, className: "pt-1", "data-chat-current-tool": currentTool.name }, toolRow(currentTool), sourcesRow(currentTool.sources, currentTool.status, currentTool.name)) : null);
}
export function ChatActivity(props) {
  initializeErrorBoundary();
  const h = props.React.createElement;
  return h(OriginalErrorBoundary, { name: "Chat activity", resetKey: props.message.activity,
    fallback: h("div", { className: "text-size-chat text-tertiary", role: "status" }, "活动暂时无法显示，回复与查询记录已保留") }, h(ChatActivityContent, props));
}
// Sources are shown with the actual tool activity, and cited links remain in
// the answer. Do not repeat an unqualified list below every streamed delta.
export function ChatSources() { return null; }
// Shared with the original activity adapter (rea-chat-original-activity.js);
// this file's ChatActivityContent stays as that path's per-reply fallback.
export { reasoningRecords, reasoningMilliseconds, joinSummaryParts, leadingHeading };
