import { applyChatRuntimeFeedback, applyChatElicitationState, newerRuntimeProps } from "./rea-chat-runtime-feedback-state.js";
import { applyMcpAppElicitation } from "./rea-chat-mcp-app-elicitation.js";
// A saved reply belongs to one assistant message and one backend request.
export function lastChatReply(thread) { return [...(thread?.messages ?? [])].reverse().find(message => message.role === "assistant") ?? null; }
export function runningChatRequest(thread) { const reply = lastChatReply(thread); return reply?.status === "streaming" ? reply.requestId ?? null : null; }
import { currentChatQueue, applyChatQueueUpdate } from "./rea-chat-queue-state.js";
import { snapshotChatReferenceSources } from "./rea-chat-citations.js";
import { snapshotInputSourceContext } from "./rea-chat-source-records.js";
import { snapshotChatContextMetadata } from "./rea-chat-context-sources.js";

const streamTypes = new Set(["start", "delta", "progress", "research-views", "metadata", "mcp-apps", "images", "files", "user-input", "elicitation", "proposed-plan", "subagents", "done"]);
const sequence = value => Number.isSafeInteger(value) && value >= 0 ? value : 0;
const sameMessage = (first, second) => first?.id === second?.id && first?.role === second?.role && first?.requestId === second?.requestId;
const samePrefix = (first, second) => Array.isArray(first) && Array.isArray(second) && first.length <= second.length && first.every((message, index) => sameMessage(message, second[index]));
export const chatBranchRevision = thread => sequence(thread?.replyVariants?.revision);
export function acceptsBackgroundRestart(thread, event) {
  const current = lastChatReply(thread), next = lastChatReply(event?.thread), recovery = event?.recovery;
  return event?.type === "start" && current?.backgroundRecovery?.available === true
    && ["interrupted", "stopped", "error"].includes(current.status) && current.id === next?.id && current.requestId === next.requestId
    && recovery?.checkpointId === current.backgroundRecovery.checkpointId && recovery.messageId === current.id
    && recovery.previousEventSeq === sequence(current.replyEventSeq) && event.eventSeq === recovery.previousEventSeq + 1
    && recovery.branchRevision === chatBranchRevision(thread) && chatBranchRevision(event.thread) === chatBranchRevision(thread)
    && event.thread?.id === thread.id && next.status === "streaming" && next.backgroundRecovery?.recovering === true
    && next.backgroundRecovery.checkpointId === recovery.checkpointId
    && thread.messages.length === event.thread.messages.length && samePrefix(thread.messages, event.thread.messages);
}
function acceptsRegeneration(thread, event) {
  const change = event.branchMutation, next = event.thread;
  if (!change || typeof change.operationId !== "string" || !change.operationId
    || change.previousRevision !== chatBranchRevision(thread) || change.revision !== change.previousRevision + 1
    || chatBranchRevision(next) !== change.revision || runningChatRequest(thread)) return false;
  if (change.kind === "prompt-edit") {
    const index = thread.messages.findIndex(message => message.id === change.previousPromptId && message.role === "user");
    const prompt = next.messages[index], reply = next.messages[index + 1];
    return index >= 0 && samePrefix(thread.messages.slice(0, index), next.messages)
      && next.messages.length === index + 2 && prompt?.role === "user" && prompt.id === change.promptMessageId
      && prompt.id !== change.previousPromptId && reply?.role === "assistant" && reply.requestId === event.requestId;
  }
  const oldIndex = thread.messages.findIndex(message => message.id === change.previousAssistantId && message.role === "assistant");
  const prompt = thread.messages[oldIndex - 1];
  return oldIndex > 0 && prompt?.role === "user" && prompt.id === change.promptMessageId
    && next.messages.length === oldIndex + 1 && samePrefix(thread.messages.slice(0, oldIndex), next.messages);
}
export function applyChatBranchSelection(thread, event) {
  const next = event?.thread;
  if (!thread || event.type !== "branch-selected" || event.threadId !== thread.id || next?.id !== thread.id
    || typeof event.operationId !== "string" || !event.operationId || runningChatRequest(thread)
    || event.previousRevision !== chatBranchRevision(thread) || chatBranchRevision(next) !== event.previousRevision + 1) return thread;
  return { ...next, draft: thread.draft, draftImages: thread.draftImages, draftFiles: thread.draftFiles };
}
export function acceptsChatReplyEvent(thread, requestId, event) {
  if (!thread || event.threadId !== thread.id || typeof event.requestId !== "string"
    || !streamTypes.has(event.type) || sequence(event.eventSeq) === 0) return false;
  const current = lastChatReply(thread);
  if (current?.requestId === event.requestId && sequence(event.eventSeq) <= sequence(current.replyEventSeq)) return false;
  if (["delta", "progress", "research-views", "metadata", "mcp-apps", "images", "files", "user-input", "elicitation", "proposed-plan", "subagents"].includes(event.type)
    && current?.requestId === event.requestId && sequence(event.eventSeq) !== sequence(current.replyEventSeq) + 1) return false;
  if (event.type === "start") {
    if (acceptsBackgroundRestart(thread, event)) return !requestId || requestId === event.requestId;
    const next = lastChatReply(event.thread);
    if (event.thread?.id !== thread.id || next?.requestId !== event.requestId || next.status !== "streaming"
      || !(samePrefix(thread.messages, event.thread.messages) && chatBranchRevision(event.thread) === chatBranchRevision(thread)
        || acceptsRegeneration(thread, event))) return false;
    // No earlier start can replace a later transcript or another active request.
    if (requestId && requestId !== event.requestId) return false;
    return acceptsRegeneration(thread, event) || event.thread.messages.length > thread.messages.length || runningChatRequest(thread) === event.requestId;
  }
  if (event.type === "done") {
    const next = lastChatReply(event.thread);
    if (event.thread?.id !== thread.id || next?.requestId !== event.requestId || next.status === "streaming"
      || !samePrefix(thread.messages, event.thread.messages)) return false;
  }
  return requestId === event.requestId;
}
export function updateChatReply(thread, event) {
  const reply = lastChatReply(thread);
  if (!reply || reply.requestId !== event.requestId || reply.status !== "streaming" || event.assistantId != null && event.assistantId !== reply.id
    || !acceptsChatReplyEvent(thread, reply.requestId, event)) return thread;
  const messages = thread.messages.map(message => {
    if (message.id !== reply.id) return message;
    const next = { ...message, replyEventSeq: event.eventSeq };
    if (event.type === "delta") return { ...next, text: message.text + event.delta };
    if (event.type === "progress") return { ...next, activity: event.activity,
      ...(event.replyContent?.version === 1 && event.replyContent.localMessageId === message.id ? { replyContent: event.replyContent } : {}),
      ...(Array.isArray(event.citations) ? { citations: event.citations } : {}),
      ...(Array.isArray(event.citationParts) ? { citationParts: event.citationParts } : {}) };
    if (event.type === "research-views") return { ...next, researchViews: event.researchViews, researchViewsRevision: event.researchViewsRevision };
    if (event.type === "metadata") return { ...next, ...(typeof event.presentationSupplement === "string" ? { presentationSupplement: event.presentationSupplement } : {}), ...(typeof event.text === "string" ? { text: event.text } : {}), dynamicContent: event.dynamicContent, dynamicContentError: event.dynamicContentError, nativeOutputError: event.nativeOutputError };
    if (event.type === "mcp-apps") return { ...next, mcpApps: event.mcpApps, mcpAppsError: event.mcpAppsError };
    if (event.type === "images") return { ...next, generatedImages:event.generatedImages, generatedImageError:event.generatedImageError };
    if (event.type === "files") return { ...next, outputFiles:event.outputFiles, outputFileWarnings:event.outputFileWarnings };
    if (event.type === "user-input") return { ...next, userInputRequests:event.userInputRequests };
    if (event.type === "elicitation") return { ...next, mcpElicitations:event.mcpElicitations };
    if (event.type === "proposed-plan") return { ...next, proposedPlan:event.proposedPlan };
    if (event.type === "subagents") return { ...next, subagents: event.subagents, subagentsRevision: event.subagentsRevision };
    return message;
  });
  return { ...thread, messages };
}

// Snapshot returns may arrive after the live done event, another turn, or an
// edit. Keep the same transcript prefix and retain newer message revisions.
export function reconcileChatReplySnapshot(thread, snapshot) {
  if (!thread || snapshot?.id !== thread.id || chatBranchRevision(snapshot) !== chatBranchRevision(thread) || !samePrefix(thread.messages, snapshot.messages)) return thread;
  const current = new Map(thread.messages.map(message => [message.id, message]));
  const messages = snapshot.messages.map(message => {
    const previous = current.get(message.id);
    if (!previous) return message;
    if ((previous.editedAt ?? 0) > (message.editedAt ?? 0)
      || sequence(previous.replyEventSeq) > sequence(message.replyEventSeq)
      || previous.status !== "streaming" && message.status === "streaming"
        && !(previous.backgroundRecovery?.available === true && message.backgroundRecovery?.recovering === true
          && previous.backgroundRecovery.checkpointId === message.backgroundRecovery.checkpointId
          && previous.id === message.id && previous.requestId === message.requestId)) return previous;
    const oldPlan=previous.proposedPlan,newPlan=message.proposedPlan;
    const newerPlan=oldPlan&&newPlan?.id===oldPlan.id&&(oldPlan.revision>newPlan.revision
      ||oldPlan.revision===newPlan.revision&&(oldPlan.draftRevision??0)>(newPlan.draftRevision??0));
    return { ...previous, ...message, ...newerRuntimeProps(previous,message), ...(newerPlan?{proposedPlan:oldPlan}:{}), ...((previous.subagentsRevision??0)>(message.subagentsRevision??0)?{subagents:previous.subagents,subagentsRevision:previous.subagentsRevision}:{}), ...((previous.outputDocumentRevision??0)>(message.outputDocumentRevision??0)?{outputDocumentEdits:previous.outputDocumentEdits,outputDocumentRevision:previous.outputDocumentRevision}:{}) };
  });
  const newerThread = (thread.updatedAt ?? 0) > (snapshot.updatedAt ?? 0);
  const newerContext = (thread.contextRevision ?? 0) > (snapshot.contextRevision ?? 0);
  return { ...thread, ...snapshot, messages, draft: thread.draft, draftImages: thread.draftImages, draftFiles: thread.draftFiles,
    draftSelectedTextAttachments: thread.draftSelectedTextAttachments, draftMcpAppSources: thread.draftMcpAppSources,
    queuedMessages: currentChatQueue(thread.queuedMessages, snapshot.queuedMessages),
    updatedAt: Math.max(thread.updatedAt ?? 0, snapshot.updatedAt ?? 0),
    ...(newerContext ? { contextRevision: thread.contextRevision, contextCompactions: thread.contextCompactions,
      activeCompactionId: thread.activeCompactionId, contextCompacting: thread.contextCompacting } : {}),
    ...(newerThread ? { title: thread.title, archived: thread.archived, modelSelection: thread.modelSelection, toolConnections: thread.toolConnections } : {}) };
}

export function chatStopRequest(thread) {
  const requestId = runningChatRequest(thread) ?? runningContextCompaction(thread)?.requestId;
  return thread?.id && requestId ? { id: thread.id, requestId } : null;
}

export function replayChatReplyEvents(thread, events) {
  let current = thread;
  for (const event of events) {
    if(event.type==="mcp-app-elicitation"){current=applyMcpAppElicitation(current,event);continue;}
    if (event.type === "native-runtime") { current = applyChatRuntimeFeedback(current, event); continue; }
    if (event.type === "elicitation-state") { current = applyChatElicitationState(current, event); continue; }
    if(event.type==='output-document-updated'){current=applyOutputDocumentUpdate(current,event);continue;}
    if (event.type === "context-compaction") { current = applyContextCompaction(current, event); continue; }
    if (event.type === "queue") { if (event.threadId === current?.id) current = applyChatQueueUpdate(current, event.queue); continue; }
    if (event.type === "branch-selected") { current = applyChatBranchSelection(current, event); continue; }
    if (event.type === "message-updated") { current = applyChatMessageUpdate(current, event); continue; }
    if (event.type === "plan-updated") { current = applyChatPlanUpdate(current,event);continue; }
    if (event.threadId !== current?.id) continue;
    if (event.type === "mcp-app-context" || event.type === "mcp-app-actions") {
      const messages = current.messages.map(message => message.id === event.messageId ? { ...message,
        ...(event.type === "mcp-app-context" ? { mcpAppContexts: event.contexts } : { mcpAppActions: event.actions }) } : message);
      current = { ...current, messages }; continue;
    }
    if (!acceptsChatReplyEvent(current, runningChatRequest(current), event)) continue;
    current = event.type === "start" && event.branchMutation ? { ...event.thread, draft: current.draft, draftImages: current.draftImages, draftFiles: current.draftFiles }
      : event.type === "start" || event.type === "done" ? reconcileChatReplySnapshot(current, event.thread) : updateChatReply(current, event);
  }
  return current;
}

export function applyChatPlanUpdate(thread,event){
  const plan=event?.plan;if(!thread||event.type!=="plan-updated"||event.threadId!==thread.id||!plan||plan.threadId!==thread.id
    ||plan.localMessageId!==event.messageId||plan.requestId!==event.requestId||typeof event.operationId!=="string")return thread;
  const message=thread.messages.find(m=>m.id===event.messageId&&m.requestId===event.requestId),previous=message?.proposedPlan;
  if(!previous||previous.id!==plan.id||!Number.isSafeInteger(plan.revision)||plan.revision<previous.revision
    ||plan.revision===previous.revision&&(plan.draftRevision??0)<=(previous.draftRevision??0))return thread;
  return{...thread,updatedAt:Math.max(thread.updatedAt??0,event.updatedAt??0),messages:thread.messages.map(m=>m.id===message.id?{...m,proposedPlan:plan}:m)};
}

// Editing a saved assistant message has its own mutation identity. It must
// not inherit the currently streaming request or replace the live composer.
export function applyChatMessageUpdate(thread, event) {
  const saved = event?.message;
  if (!thread || event.type !== "message-updated" || event.threadId !== thread.id
    || typeof event.operationId !== "string" || !event.operationId
    || !saved || saved.role !== "assistant" || typeof saved.text !== "string"
    || !Number.isFinite(saved.editedAt)) return thread;
  const current = thread.messages.find(message => message.id === saved.id && message.role === "assistant");
  if (!current || current.status === "streaming" || saved.status !== current.status
    || saved.requestId !== current.requestId || saved.createdAt !== current.createdAt
    || saved.editedAt <= (Number.isFinite(current.editedAt) ? current.editedAt : 0)) return thread;
  return { ...thread,
    updatedAt: Math.max(thread.updatedAt ?? 0, Number.isFinite(event.updatedAt) ? event.updatedAt : saved.editedAt),
    messages: thread.messages.map(message => message.id === saved.id ? { ...message, ...saved } : message) };
}

// History summaries only own thread metadata. Message deltas and saved source
// updates keep their separate identities, while unsent input remains local.
export function mergeChatThreadMetadata(thread, summary) {
  if (!thread || summary?.id !== thread.id || !Number.isFinite(summary.updatedAt)
    || summary.updatedAt < (thread.updatedAt ?? 0)) return thread;
  const title = typeof summary.title === "string" ? summary.title : thread.title;
  const archived = typeof summary.archived === "boolean" ? summary.archived : thread.archived;
  const newerPin = Number.isSafeInteger(summary.pinRevision) && summary.pinRevision > (thread.pinRevision ?? 0);
  if (title === thread.title && archived === thread.archived && summary.updatedAt === thread.updatedAt && !newerPin) return thread;
  return { ...thread, title, archived, updatedAt: summary.updatedAt,
    ...(newerPin ? { pinned: summary.pinned === true, pinnedAt: summary.pinnedAt ?? null, pinRevision: summary.pinRevision } : {}) };
}

// Each assistant receives only earlier saved source records. Persistent
// snapshots avoid future records leaking backwards and bound render work.
export function priorChatSourceContexts(messages) {
  const contexts = new Map();
  let previous = [];
  for (const message of messages ?? []) {
    const input = snapshotInputSourceContext(message);
    if (input) { previous = [...previous, input].slice(-64); continue; }
    if (message.role !== "assistant") continue;
    contexts.set(message.id, previous);
    previous = [...previous, { messageId: message.id, status: message.status, retrievedAt: message.completedAt ?? message.createdAt,
      sources: Array.isArray(message.activity?.sources) ? message.activity.sources.slice(0, 128) : [],
      research: Array.isArray(message.research) ? message.research.slice(0, 128) : message.research ?? [],
      citations: Array.isArray(message.citations) ? message.citations.slice(0, 128) : [],
      citationParts: Array.isArray(message.citationParts) ? message.citationParts.slice(0, 128) : [],
      referenceSources: snapshotChatReferenceSources(message), contextSourceMetadata: snapshotChatContextMetadata(message) }].slice(-64);
  }
  return contexts;
}
import { runningContextCompaction, applyContextCompaction } from "./rea-chat-context-compaction.js";
import { applyOutputDocumentUpdate } from "./rea-chat-output-document-edit.js";
