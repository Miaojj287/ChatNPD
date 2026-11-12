import { ReaContextCompaction as OriginalCompaction, initializeReaContextCompaction } from "./subagent-activity-chip-group-a0fc2223efe0.js";
import { zVt as ErrorBoundary, VVt as initializeErrorBoundary } from "./app-initial-feb30b196d11.js";

export function runningContextCompaction(thread) {
  const task = thread?.contextCompacting;
  return task?.status === "in_progress" && typeof task.requestId === "string" ? task : null;
}

export function parseContextCompactionCommand(text) {
  const value = text.trim();
  if (!/^\/compact(?:\s|$)/.test(value)) return null;
  const match = /^\/compact(?:\s+keep(?:=|\s+)(\d{1,2}))?$/.exec(value);
  if (!match || match[1] != null && Number(match[1]) > 20) return { error: "使用 /compact 或 /compact keep=0 至 /compact keep=20；最近完整回合会原样保留。" };
  return { keepRecentTurns: match[1] == null ? null : Number(match[1]) };
}

export function applyContextCompaction(thread, event) {
  const next = event?.thread;
  if (!thread || event.type !== "context-compaction" || event.threadId !== thread.id || next?.id !== thread.id
    || event.branchRevision !== (thread.replyVariants?.revision ?? 0)
    || !Number.isSafeInteger(next.contextRevision) || next.contextRevision <= (thread.contextRevision ?? 0)
    || !Array.isArray(next.contextCompactions)
    || next.messages?.length !== thread.messages.length
    || next.messages.some((message, index) => message.id !== thread.messages[index].id || message.text !== thread.messages[index].text)) return thread;
  return { ...thread, contextRevision: next.contextRevision, contextCompactions: next.contextCompactions,
    contextKeepRecentTurns: next.contextKeepRecentTurns ?? thread.contextKeepRecentTurns ?? 0,
    activeCompactionId: next.activeCompactionId ?? null, contextCompacting: next.contextCompacting ?? null,
    updatedAt: Math.max(thread.updatedAt ?? 0, next.updatedAt ?? 0) };
}

export function ChatContextCompaction({ React, record }) {
  initializeReaContextCompaction(); initializeErrorBoundary();
  const h = React.createElement;
  const status = ["in_progress", "stopping"].includes(record.status) ? "inProgress" : record.status === "complete" ? "completed" : "interrupted";
  return h("div", { "data-chatnpd-compaction": record.id, "data-compaction-status": record.status,
    "data-thread-find-skip": true, "data-markdown-copy": "exclude", role: "status" },
    h(ErrorBoundary, { fallback: h("span", { className: "text-size-chat text-tertiary" }, "上下文状态暂时无法显示") },
      h(OriginalCompaction, { status, startedAtMs: record.createdAt ?? null, isWorkMode: false, source: record.source === "automatic" ? "automatic" : "manual" })),
    record.status === "stopping" ? h("p", { className: "text-size-chat text-tertiary mt-2" }, "正在停止上下文压缩…") : null,
    record.tailPolicy?.kind === "keep-recent-complete-turns" ? h("p", { className: "text-size-chat text-tertiary mt-2" },
      record.status === "complete" ? `保留最近 ${record.tailPolicy.keptTurns} 个完整回合原文；较早历史已用于摘要。` : `本次计划保留最近 ${record.tailPolicy.keptTurns} 个完整回合原文。`) : null,
    record.error ? h("p", { className: "text-size-chat text-tertiary mt-2" }, record.error) : null);
}
