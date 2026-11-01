import { n as WorkedLabel, r as initializeWorkedLabel } from "./worked-for-item-content-78a5b53d07f6.js";
import { St as ActivityDisclosure, Ct as ActivitySummary, wt as initializeActivityDisclosure,
  reaOriginalThinkingLabel as thinkingLabel, reaOriginalThinkingLabelInit as initializeThinking,
  reaOriginalWebSearchRow as WebSearchRow, reaOriginalWebSearchRowInit as initializeWebSearch } from "./subagent-activity-chip-group-a0fc2223efe0.js";
import { t as ActivityBody, n as initializeActivityBody } from "./timeline-activity-body-e91ecf82464f.js";
import { s as ActivityHeader, c as initializeActivityHeader,
  a as ActivityLayout, o as initializeActivityLayout } from "./agent-activity-item-row-fa5342a7c173.js";
import { t as CitationPill, n as initializeCitation } from "./citation-pill-859845824d7b.js";
import { $c as OriginalMarkdown, el as initializeMarkdown, zVt as OriginalErrorBoundary, VVt as initializeErrorBoundary } from "./app-initial-feb30b196d11.js";

import { n as initializeNativePrimitives, t as nativePrimitives } from "./src-1edaaae2db67.js";

import { chatMarkdownExtension } from "./rea-chat-markdown.js";

const labels = { stock_quotes: "查询股票与ETF报价", value_portfolio: "读取报价并计算持仓", web_search: "搜索网页", read_webpage: "读取网页", calculator: "计算", validate_native_content: "检查交互内容" };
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
function ChatActivityContent({ React, message, threadId }) {
  initializeWorkedLabel(); initializeActivityDisclosure(); initializeActivityBody(); initializeActivityHeader(); initializeActivityLayout(); initializeThinking(); initializeWebSearch(); initializeCitation(); initializeMarkdown(); initializeNativePrimitives();
  const h = React.createElement, activity = message.activity;
  const [expandedChoice, setExpandedChoice] = React.useState(null);
  React.useEffect(() => { setExpandedChoice(null); }, [threadId, message.id]);
  const active = message.status === "streaming";
  if (!activity) return null;
  const tools = activity.tools ?? [], comments = (activity.comments ?? []).filter(item => typeof item.text === "string" && item.text.trim()), phase = activity.phase ?? "connecting";
  const hasReply = Boolean(message.text?.trim() || message.dynamicContent?.contentReferences?.some(ref => ref.model_dil_v2));
  const visibleComment = active && !hasReply ? comments.at(-1) : null;
  const currentTool = active ? [...tools].reverse().find(tool => tool.status === "in_progress") ?? (phase !== "answering" ? tools.at(-1) : null) : null;
  const roundEnded = activity.endedAt ?? message.completedAt ?? Date.now();
  const processedAt = activity.processingEndedAt ?? (!active ? activity.answerStartedAt ?? activity.firstTextAt : undefined);
  const ended = Number.isFinite(processedAt) ? processedAt : roundEnded;
  const seconds = Math.max(0, Math.floor((ended - (activity.startedAt ?? message.createdAt)) / 1000));
  const elapsed = seconds >= 60 ? `${Math.floor(seconds / 60)}m ${seconds % 60}s` : `${seconds}s`;
  const phaseLabel = phase === "rendering" ? "正在生成交互内容…" : phase === "connecting" ? "正在连接模型…" : phase === "answering" || phase === "reasoning" && hasReply ? "正在回复…" : phase === "composing" ? "正在整理回复…" : "正在使用工具…";
  const title = ["stopped", "interrupted"].includes(message.status)
    ? h(WorkedLabel, { status: "stopped", startedAtMs: activity.startedAt ?? message.createdAt, completedAtMs: roundEnded })
    : active && (phase !== "reasoning" || hasReply)
      ? h("span", { className: "inline-flex items-center gap-2" }, h(WorkedLabel, { status: processedAt ? "worked" : "working", startedAtMs: activity.startedAt ?? message.createdAt, completedAtMs: processedAt ?? null }), h("span", {}, phaseLabel))
      : thinkingLabel(active, elapsed);
  const finalStarted = !active || Number.isFinite(processedAt);
  const expanded = expandedChoice ?? !finalStarted;
  const hasDetails = Boolean(tools.length || activity.reasoningSummary || comments.length || activity.sources?.length);
  const entries = activity.entries?.length ? activity.entries : [...comments.map(item => ({ kind: "commentary", id: item.id })), ...tools.map(item => ({ kind: "tool", id: item.id }))];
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
        summaryTransition: "static", className: hasDetails ? "shrink group-hover/activity-header:text-default" : undefined }),
    }), body: hasDetails ? h("div", { hidden: !expanded, "data-chat-activity-details": true },
      h(ActivityBody, { className: "gap-3" },
        activity.reasoningSummary ? h(OriginalMarkdown, { key: "reasoning", hostId: "local", conversationId: threadId, isStreaming: active, className: "text-size-chat text-tertiary [&_*]:text-tertiary", extensions: [chatMarkdownExtension], children: activity.reasoningSummary }) : null,
        ...entries.map(entry => {
          if (entry.kind === "commentary") { const item = comments.find(item => item.id === entry.id); return item && item.id !== visibleComment?.id ? h(OriginalMarkdown, { key: `comment:${entry.id}`, hostId: "local", conversationId: threadId, extensions: [chatMarkdownExtension], className: "text-size-chat", children: item.text }) : null; }
          const tool = tools.find(item => item.id === entry.id); if (!tool) return null;
          if (tool.id === currentTool?.id) return null;
          return h("div", { key: tool.id, className: "min-w-0", "data-chat-tool-status": tool.status }, toolRow(tool), sourcesRow(tool.sources, tool.status, tool.name));
        }),
        !tools.some(tool => tool.sources?.length) && activity.sources?.length ? sourcesRow(activity.sources, "complete", "provider") : null)) : null }),
    visibleComment ? h(OriginalMarkdown, { hostId: "local", conversationId: threadId, extensions: [chatMarkdownExtension], className: "pt-2 text-size-chat", isStreaming: true,
      "data-chat-public-progress": true, children: visibleComment.text }) : null,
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
