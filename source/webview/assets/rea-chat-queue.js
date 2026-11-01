import { QueuedMessageList } from "./queued-message-list-238d773a8fb8.js";

export function ChatQueuedMessages({ React, jsx, queue, busy, disabled, onAction }) {
  const rows = queue?.messages ?? [];
  if (!rows.length) return null;
  const invoke = (action, extra = {}) => { if (!disabled) void onAction(action, extra); };
  const messages = rows.map(row => ({ id: row.id, text: row.text,
    context: { imageAttachments: (row.images ?? Array.from({ length: row.imageCount ?? 0 }, () => ({})))
      .map((image, index) => ({ ...image, previewSrc: index === 0 ? row.previewSrc ?? undefined : undefined })),
      fileAttachments: (row.files ?? []).map(file => ({ path: file.name })),
      selectedTextAttachments: row.selectedTextAttachments ?? [],
      pastedTextAttachments: row.files?.map(file => ({ preview: file.name }))
        ?? Array.from({ length: row.fileCount ?? 0 }, () => ({ preview: "文件附件" })) },
    submission: row.submission, pausedReason: queue.enabled ? null : "paused", canSendNow: !busy }));
  return jsx("div", { "data-chatnpd-message-queue": true, className: "min-w-0", children: jsx(QueuedMessageList, {
    messages, hostId: "local", isReorderDisabled: disabled, isMessagePaused: () => !queue.enabled,
    isInterrupted: !queue.enabled && queue.pausedReason === "interrupted", isResponseInProgress: busy, isQueueingEnabled: queue.enabled,
    isSendNowDisabled: disabled || busy, onSendNowMessage: () => invoke("resume"),
    onEditMessage: id => invoke("edit", { messageId: id }), onDeleteMessage: id => invoke("delete", { messageId: id }),
    onReorderMessages: messageIds => invoke("reorder", { messageIds }),
    onQueueingChange: enabled => invoke(enabled ? "resume" : "pause"), onResumeInterruptedQueue: () => invoke("resume"),
  }) });
}
