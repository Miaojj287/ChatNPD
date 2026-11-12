import { ps as OriginalTurnStatus, ms as initializeOriginalTurnStatus } from "./app-primary-7d7313419f84.js";
import { Bst as AppScope, rCt as useOriginalScope } from "./app-shared-2cae01273bae.js";
import { reaOriginalConversationError as conversationError, reaOriginalConversationLoaded as conversationLoaded,
  reaOriginalConversationStreamRequestId as conversationStreamRequestId, SFt as fallbackStreamRequests,
  Wdn as initializeConversationAtoms, EFt as initializeFallbackStreams } from "./app-initial-feb30b196d11.js";

// Local Chat errors are persisted as text only. These are the fixed summaries
// written by the main process; they map onto the original error codes that the
// shipped Mqr understands (Oze: conversation_not_found / conversation_too_large).
const SESSION_INVALID = [
  [/^Chat 会话不存在/, "conversation_not_found"],
  [/^聊天上下文超过回合请求大小限制/, "conversation_too_large"],
  [/历史上下文超过1 MiB，请减少内容或另开聊天/, "conversation_too_large"],
  [/context[_ ]length[_ ]exceeded|maximum context length|prompt is too long/i, "conversation_too_large"],
];
// Errors tied to the selected model, where the original offers "使用默认模型".
const MODEL_UNAVAILABLE = [
  [/^模型服务限流或额度不足/, "model_cap_exceeded"],
  [/^模型或接口不存在/, "model_not_found"],
  [/^当前模型已明确不支持函数工具/, "model_tools_unsupported"],
];

export function chatReplyErrorKind(text) {
  if (typeof text !== "string" || !text) return null;
  for (const [pattern, code] of SESSION_INVALID) if (pattern.test(text)) return { kind: "session", code };
  for (const [pattern, code] of MODEL_UNAVAILABLE) if (pattern.test(text)) return { kind: "model", code };
  return { kind: "retry", code: null };
}

const sameSelection = (a, b) => a?.providerId === b?.providerId && a?.modelId === b?.modelId;
/** The default-model CTA appears only for model errors when a different, enabled default exists. */
export function chatReplyDefaultModel(kind, defaultSelection, failedSelection) {
  return kind?.kind === "model" && defaultSelection && !sameSelection(defaultSelection, failedSelection) ? defaultSelection : null;
}

/** Original Mqr: error banner (retry / use default model / start new chat) and
 * the reconnecting notice. Its CTA keeps a local loading state until onRetry
 * settles, so onRetry always resolves. The session-invalid code and the
 * recovering request are written into the original conversation atoms under a
 * ChatNPD-only key, never under an original conversation id. */
export function ChatReplyError({ React, threadId, message, errorCode = null, reconnecting = false, onRetry, isRetryDisabled = false, useDefaultModel = false }) {
  initializeOriginalTurnStatus(); initializeConversationAtoms(); initializeFallbackStreams();
  const scope = useOriginalScope(AppScope);
  const conversationId = `chatnpd-local-chat:${threadId}`;
  const error = typeof message?.error === "string" && message.error ? message.error : null;
  const sessionError = error && errorCode ? error : null;
  const streamId = !error && reconnecting && message?.requestId ? `${conversationId}:${message.requestId}` : null;
  React.useLayoutEffect(() => {
    if (!sessionError && !streamId) return undefined;
    scope.set(conversationLoaded, conversationId, true);
    if (sessionError) scope.set(conversationError, conversationId, { message: sessionError, metadata: { errorCode } });
    if (streamId) {
      scope.set(conversationStreamRequestId, conversationId, streamId);
      scope.set(fallbackStreamRequests, ids => new Set(ids).add(streamId));
    }
    return () => {
      if (streamId) {
        scope.set(fallbackStreamRequests, ids => { const next = new Set(ids); next.delete(streamId); return next; });
        scope.set(conversationStreamRequestId, conversationId, null);
      }
      if (sessionError) scope.set(conversationError, conversationId, null);
      scope.set(conversationLoaded, conversationId, false);
    };
  }, [scope, conversationId, sessionError, errorCode, streamId]);
  return React.createElement("div", { className: "contents", "data-chatnpd-reply-error": true },
    React.createElement(OriginalTurnStatus, { conversationId, errorClassName: "pt-2", errorMessage: error ?? undefined,
      isTemporaryChat: false, isWorkConversation: false, isRetryDisabled, trackShownImpressions: false,
      useDefaultModel: useDefaultModel === true, onRetry: typeof onRetry === "function" ? () => Promise.resolve().then(onRetry).catch(() => {}) : undefined }));
}
