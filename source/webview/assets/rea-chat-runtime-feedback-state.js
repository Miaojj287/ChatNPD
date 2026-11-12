import { nativeMetadataFingerprint } from "./rea-chat-native-state.js";

const currentNotice = (message, notice) => notice?.sourceKind === "research-view"
  ? message.researchViews?.some(view => view.id === notice.researchViewId && view.carrierSha256 === notice.referenceRevision && view.sourceCallId === notice.sourceCallId)
  : notice?.referenceRevision === nativeMetadataFingerprint(message.dynamicContent)
    && (notice.kind !== "inline-visualization-error" || notice.sourceStart >= 0 && notice.sourceEnd <= message.text?.length);

export function applyChatRuntimeFeedback(thread, event) {
  if (!thread || event?.type !== "native-runtime" || event.threadId !== thread.id || event.branchRevision !== (thread.replyVariants?.revision ?? 0)
    || !Number.isSafeInteger(event.revision) || !Array.isArray(event.errors) || event.errors.length < 1 || event.errors.length > 32
    || typeof event.supplement !== "string" || event.supplement.length > 192000) return thread;
  const message = thread.messages.find(value => value.id === event.messageId && value.role === "assistant" && value.requestId === event.requestId);
  if (!message || message.status === "stopped" || event.revision <= (message.nativeRuntimeFeedbackRevision ?? 0)
    || !currentNotice(message, event.errors.at(-1))) return thread;
  return { ...thread, updatedAt: Math.max(thread.updatedAt ?? 0, event.updatedAt ?? 0), messages: thread.messages.map(value => value.id === message.id ? { ...value,
    nativeRuntimeErrors: event.errors, nativeRuntimeRevision: event.referenceRevision, nativeRuntimeFeedbackRevision: event.revision,
    runtimePresentationSupplement: event.supplement } : value) };
}

export function applyChatElicitationState(thread, event) {
  if (!thread || event?.type !== "elicitation-state" || event.threadId !== thread.id || event.branchRevision !== (thread.replyVariants?.revision ?? 0)
    || event.row?.id !== event.inputId || event.row?.kind !== "urlAction" || !Number.isSafeInteger(event.revision)
    || event.row.stateRevision !== event.revision) return thread;
  const message = thread.messages.find(value => value.id === event.messageId && value.requestId === event.requestId && value.role === "assistant");
  const row = message?.mcpElicitations?.find(row => row.id === event.inputId && row.kind === "urlAction");
  if (!message || !row || row.localMessageId !== message.id || event.row.localMessageId !== message.id
    || event.row.requestId !== message.requestId || event.row.threadId !== thread.id || event.revision <= (row.stateRevision ?? 0)) return thread;
  return { ...thread, updatedAt: Math.max(thread.updatedAt ?? 0, event.updatedAt ?? 0), messages: thread.messages.map(value => value.id === message.id ? { ...value,
    mcpElicitations: value.mcpElicitations.map(row => row.id === event.inputId ? event.row : row) } : value) };
}

export function newerRuntimeProps(previous, incoming) {
  if (previous?.requestId !== incoming?.requestId || previous?.id !== incoming?.id) return {};
  const result = {};
  if ((previous.mcpAppElicitationRevision ?? 0) > (incoming.mcpAppElicitationRevision ?? 0)) Object.assign(result, {mcpAppElicitations:previous.mcpAppElicitations,mcpAppElicitationRevision:previous.mcpAppElicitationRevision});
  if ((previous.researchViewsRevision ?? 0) > (incoming.researchViewsRevision ?? 0)) Object.assign(result, { researchViews: previous.researchViews, researchViewsRevision: previous.researchViewsRevision });
  const merged = { ...incoming, ...result };
  if ((previous.nativeRuntimeFeedbackRevision ?? 0) > (incoming.nativeRuntimeFeedbackRevision ?? 0)
    && previous.nativeRuntimeErrors?.some(row => currentNotice(merged, row))) Object.assign(result, {
      nativeRuntimeErrors: previous.nativeRuntimeErrors, nativeRuntimeRevision: previous.nativeRuntimeRevision,
      nativeRuntimeFeedbackRevision: previous.nativeRuntimeFeedbackRevision, runtimePresentationSupplement: previous.runtimePresentationSupplement });
  if (Array.isArray(incoming.mcpElicitations)) result.mcpElicitations = incoming.mcpElicitations.map(row => {
    const old = previous.mcpElicitations?.find(value => value.id === row.id && value.kind === "urlAction" && value.requestId === row.requestId);
    return old && (old.stateRevision ?? 0) > (row.stateRevision ?? 0) ? old : row;
  });
  return result;
}

export function runtimeFeedbackSupplement(message) {
  return message?.nativeRuntimeErrors?.some(row => currentNotice(message, row)) ? message.runtimePresentationSupplement ?? "" : "";
}
