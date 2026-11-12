"use strict";
const { createHash, randomUUID } = require("node:crypto");
const hash = value => createHash("sha256").update(JSON.stringify(value ?? null)).digest("hex");
const uuid = value => typeof value === "string" && /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(value);
const digest = value => typeof value === "string" && /^[0-9a-f]{64}$/.test(value);
const object = value => value != null && typeof value === "object" && !Array.isArray(value);
const AUTHORITY = Object.freeze({ version: 1, lifetime: "chat", readOnly: true, workspace: false, mcp: false, recursive: false, maximumActive: 2 });
const authoritySHA = hash(AUTHORITY);
const pendingRecovery = run => run?.recovery?.version === 1 && run.recovery.kind === "queued-not-dispatched" && run.recovery.state === "awaiting-owner";

// This is a local admission receipt, not a remote job ID. Both parent and child
// save it before a runner is created; the dispatch fence changes both copies
// before the first request. Missing or mismatched copies never prove absence.
function createQueueAdmission(edge, run, runtime) {
  const subtree = require("./rea-chat-persistent-subtree.cjs"), recursive = Boolean(edge.ancestry), version = recursive ? 2 : 1;
  const binding = { version: 1, edgeId: edge.edgeId, ownerThreadId: edge.ownerThreadId, childThreadId: edge.childThreadId,
    runId: run.requestId, assistantId: run.messageId, userMessageId: run.userMessageId, parentThreadId: run.parentThreadId,
    parentRequestId: run.parentRequestId, parentMessageId: run.parentMessageId, toolCallId: run.toolCallId, action: run.action,
    promptSHA: hash(run.prompt), noWeb: run.noWeb === true, createdAt: run.createdAt,
    deadlineAt: edge.deadlineAt, edgeSHA: hash(edge), ownerSHA: hash(edge.recoveryOwner),
    runtimeId: runtime.id, processId: runtime.pid, authoritySHA: recursive ? subtree.subtreeAuthoritySHA : authoritySHA,
    ...(recursive ? { version, ancestrySHA: hash(edge.ancestry), parentOwnerSHA: hash(run.parentOwner) } : {}) };
  return { version, state: "provisioning", binding, bindingSHA: hash(binding), dispatch: { phase: "not-dispatched" }, ownerLease: { runtimeId: runtime.id, processId: runtime.pid } };
}
function validAdmission(edge, run) {
  const receipt = run?.queueAdmission, b = receipt?.binding;
  const subtree = require("./rea-chat-persistent-subtree.cjs"), recursive = Boolean(edge.ancestry), version = recursive ? 2 : 1;
  return object(receipt) && receipt.version === version && receipt.state === "committed" && object(b) && b.version === version
    && receipt.bindingSHA === hash(b) && receipt.dispatch?.phase === "not-dispatched"
    && uuid(receipt.ownerLease?.runtimeId) && Number.isSafeInteger(receipt.ownerLease.processId) && receipt.ownerLease.processId > 0
    && !run.startedAt && !run.dispatchAttemptedAt && !run.cancellationRequestedAt && !run.notStarted
    && [run.requestId, run.messageId, run.userMessageId, b.runtimeId].every(uuid)
    && Number.isSafeInteger(b.processId) && b.processId > 0 && ["followupTask", "resumeAgent"].includes(run.action)
    && digest(edge.recoveryOwner?.profileSHA) && edge.recoveryOwner?.version === 1 && edge.recoveryOwner.authoritySHA === authoritySHA
    && b.edgeId === edge.edgeId && b.ownerThreadId === edge.ownerThreadId && b.childThreadId === edge.childThreadId
    && b.runId === run.requestId && b.assistantId === run.messageId && b.userMessageId === run.userMessageId
    && b.parentThreadId === run.parentThreadId && b.parentThreadId === subtree.parentThreadId(edge)
    && b.parentRequestId === run.parentRequestId && b.parentMessageId === run.parentMessageId
    && [b.parentRequestId, b.parentMessageId].every(uuid) && b.toolCallId === run.toolCallId && b.action === run.action
    && b.promptSHA === hash(run.prompt) && b.noWeb === (run.noWeb === true) && b.createdAt === run.createdAt
    && b.deadlineAt === edge.deadlineAt && b.edgeSHA === hash(edge) && b.ownerSHA === hash(edge.recoveryOwner)
    && b.authoritySHA === (recursive ? subtree.subtreeAuthoritySHA : authoritySHA)
    && (!recursive || b.ancestrySHA === hash(edge.ancestry) && b.parentOwnerSHA === hash(run.parentOwner)
      && run.parentOwner?.version === 1 && run.parentOwner.threadId === b.parentThreadId
      && run.parentOwner.requestId === b.parentRequestId && run.parentOwner.messageId === b.parentMessageId
      && run.parentOwner.ownerThreadId === edge.ownerThreadId && run.parentOwner.deadlineAt >= edge.deadlineAt);
}
function childQueueProof(child, edge, run) {
  if (!validAdmission(edge, run)) return false;
  const user = child.messages?.find(value => value.id === run.userMessageId), reply = child.messages?.find(value => value.id === run.messageId && value.requestId === run.requestId);
  return child.subAgent?.recoveryQueuedRunId === run.requestId && user?.role === "user" && user.text === run.prompt
    && user.status === "complete" && user.createdAt === run.createdAt && user.parentToolCallId === run.toolCallId
    && reply?.role === "assistant" && ["queued", "interrupted"].includes(reply.status) && reply.text === ""
    && reply.createdAt === run.createdAt && !reply.startedAt && hash(reply.queueAdmission) === hash(run.queueAdmission);
}
function preserveQueuedRecovery(thread) {
  for (const entry of thread.persistentAgents ?? []) {
    if (entry?.version !== 1 || entry.edge?.lifetime !== "chat" || entry.closedAt || entry.admission !== "committed") continue;
    const previouslyRecovered = (entry.runs ?? []).find(run => run.requestId === entry.recoveryQueueRunId);
    if (previouslyRecovered && !validAdmission(entry.edge, previouslyRecovered)) {
      delete entry.recoveryQueueRunId;
      if (previouslyRecovered.recovery) previouslyRecovered.recovery = { version: 1, kind: "dispatch-unknown", state: "needs-new-instructions" };
      for (const message of thread.messages ?? []) for (const row of message.subagents ?? []) if (row.persistentEdgeId === entry.edge.edgeId) delete row.recoveryQueueRunId;
    }
    const candidates = (entry.runs ?? []).filter(run => (run.status === "queued" || pendingRecovery(run)) && validAdmission(entry.edge, run));
    if (candidates.length !== 1) continue;
    const run = candidates[0];
    if (entry.pendingRunId !== run.requestId && entry.recoveryQueueRunId !== run.requestId) continue;
    run.status = "interrupted"; run.runnerSettled = false; run.recoveryRequired = true;
    run.recovery = { version: 1, kind: "queued-not-dispatched", state: "awaiting-owner", admissionSHA: run.queueAdmission.bindingSHA };
    run.error = entry.edge.ancestry ? "已接受的后代指令尚未启动，等待真实直属父任务明确恢复或取消" : "已接受的后续指令尚未启动，等待原聊天明确恢复或取消";
    entry.recoveryQueueRunId = run.requestId;
    for (const message of thread.messages ?? []) for (const row of message.subagents ?? []) {
      if (row.persistentEdgeId !== entry.edge.edgeId) continue;
      const saved = row.runs?.find(value => value.requestId === run.requestId); if (!saved) continue;
      Object.assign(saved, JSON.parse(JSON.stringify(run))); row.recoveryQueueRunId = run.requestId;
      message.subagentsRevision = (message.subagentsRevision ?? 0) + 1;
    }
  }
}
function preservedChildMessage(thread, message) {
  const receipt = message?.queueAdmission;
  return thread.subAgent?.lifetime === "chat" && thread.subAgent.recoveryQueuedRunId === message.requestId
    && message.role === "assistant" && message.text === "" && !message.startedAt && receipt?.state === "committed"
    && receipt.dispatch?.phase === "not-dispatched" && receipt.bindingSHA === hash(receipt.binding)
    && receipt.binding?.childThreadId === thread.id && receipt.binding.assistantId === message.id && receipt.binding.runId === message.requestId;
}
function createRecoveryRuntime({ home, app, resolveRoot, isParentIdle, pid = process.pid, processGone } = {}) {
  const runtime = { id: randomUUID(), pid, profileSHA: hash({ version: 1, namespace: "chatnpd-agent-recovery", home }), authoritySHA };
  function rootOwner(root) {
    if (typeof resolveRoot !== "function") throw Error("长期任务恢复缺少真实父模型合同");
    const resolved = resolveRoot(root), { agentModelFingerprint } = require("./rea-chat-agent-models.cjs");
    if (resolved?.settings?.multiAgentV2 !== true || !object(resolved.selection)) throw Error("原父聊天的子任务能力或模型已停用");
    return { version: 1, profileSHA: runtime.profileSHA, authoritySHA, rootSelection: resolved.selection,
      rootModelSHA: agentModelFingerprint(resolved), configurationRevision: resolved.settings.configurationRevision ?? null };
  }
  function assertOwner(edge, root) { if (hash(rootOwner(root)) !== hash(edge.recoveryOwner)) throw Error("原父模型、配置、个人资料或只读权限合同已变化"); }
  function assertIdle(root) {
    if (typeof isParentIdle !== "function" || isParentIdle(root.id) !== true || root.messages?.some(value => value.role === "assistant" && ["streaming", "queued"].includes(value.status))
      || root.contextCompactions?.some(value => ["in_progress", "stopping"].includes(value.status))) throw Error("请等待原父聊天和压缩任务结束后恢复这条队列");
  }
  function assertProcessGone(receipt) {
    const b = receipt.ownerLease ?? receipt.binding;
    if (b.runtimeId === runtime.id || b.processId === runtime.pid) throw Error("原队列仍可能由当前进程拥有，未重复恢复");
    if (typeof processGone === "function") { if (processGone(b.processId) !== true) throw Error("原任务进程是否结束尚未确认，未恢复"); return; }
    try { process.kill(b.processId, 0); } catch (error) { if (error.code === "ESRCH") return; }
    throw Error("原任务进程是否结束尚未确认，未恢复");
  }
  function claimOwner() {
    if (typeof app?.hasSingleInstanceLock !== "function" || typeof app?.requestSingleInstanceLock !== "function"
      || !(app.hasSingleInstanceLock() || app.requestSingleInstanceLock({ agentRecovery: true }))) throw Error("当前应用没有取得本机单实例拥有权，未恢复队列");
  }
  return Object.freeze({ ...runtime, rootOwner, assertOwner, assertIdle, assertProcessGone, claimOwner });
}
module.exports = { authoritySHA, pendingRecovery, createQueueAdmission, validAdmission, childQueueProof, preserveQueuedRecovery, preservedChildMessage, createRecoveryRuntime };
