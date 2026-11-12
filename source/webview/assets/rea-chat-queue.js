import { QueuedMessageList } from "./queued-message-list-238d773a8fb8.js";
import { hD as OriginalBanner, gD as initializeBanner, okt as OriginalMessage, tkt as initializeIntl } from "./app-shared-2cae01273bae.js";

// 26.1103 composer.queueDelete: a failed queued-message deletion keeps an error banner in this chat until dismissed.
function QueueDeleteUnconfirmedBanner({ jsx, failure, onDismiss }) {
  initializeIntl(); initializeBanner();
  return jsx(OriginalBanner, { type: "error", role: "alert",
    title: jsx(OriginalMessage, { id: "composer.queueDelete.unconfirmed", defaultMessage: "Couldn’t confirm queued message deletion",
      description: "Title shown in the original chat when deleting a queued message returns an error. The host may already have deleted it." }),
    content: failure?.message || undefined,
    secondaryCtaText: jsx(OriginalMessage, { id: "composer.queueDelete.dismiss", defaultMessage: "Dismiss",
      description: "Button that dismisses the queued message deletion error in this chat" }),
    onSecondaryCtaClick: onDismiss });
}

export function ChatQueuedMessages({ React, jsx, queue, busy, disabled, onAction }) {
  const [deleteFailure, setDeleteFailure] = React.useState(null);
  const rows = queue?.messages ?? [];
  const banner = deleteFailure ? jsx(QueueDeleteUnconfirmedBanner, { jsx, failure: deleteFailure, onDismiss: () => setDeleteFailure(null) }) : null;
  if (!rows.length) return banner;
  const invoke = (action, extra = {}) => {
    if (disabled) return;
    if (action === "delete") { setDeleteFailure(null); extra = { ...extra, onDeleteFailure: setDeleteFailure }; }
    void onAction(action, extra);
  };
  const messages = rows.map(row => ({ id: row.id, text: row.text,
    context: { imageAttachments: (row.images ?? Array.from({ length: row.imageCount ?? 0 }, () => ({})))
      .map((image, index) => ({ ...image, previewSrc: index === 0 ? row.previewSrc ?? undefined : undefined })),
      fileAttachments: (row.files ?? []).map(file => ({ path: file.name })),
      selectedTextAttachments: row.selectedTextAttachments ?? [],
      pastedTextAttachments: row.files?.map(file => ({ preview: file.name }))
        ?? Array.from({ length: row.fileCount ?? 0 }, () => ({ preview: "文件附件" })) },
    submission: row.submission, pausedReason: queue.enabled ? null : "paused", canSendNow: !busy }));
  return jsx("div", { "data-chatnpd-message-queue": true, className: "min-w-0", children: [banner, jsx(QueuedMessageList, {
    messages, hostId: "local", isReorderDisabled: disabled, isMessagePaused: () => !queue.enabled,
    isInterrupted: !queue.enabled && queue.pausedReason === "interrupted", isResponseInProgress: busy, isQueueingEnabled: queue.enabled,
    isSendNowDisabled: disabled || busy, onSendNowMessage: () => invoke("resume"),
    onEditMessage: id => invoke("edit", { messageId: id }), onDeleteMessage: id => invoke("delete", { messageId: id }),
    onReorderMessages: messageIds => invoke("reorder", { messageIds }),
    onQueueingChange: enabled => invoke(enabled ? "resume" : "pause"), onResumeInterruptedQueue: () => invoke("resume"),
  }, "queue")] });
}
