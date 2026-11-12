"use strict";
const { createHash } = require("node:crypto");
const hash = value => createHash("sha256").update(JSON.stringify(value ?? null)).digest("hex");
const uuid = value => typeof value === "string" && /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(value);
const fail = (code, message) => Object.assign(Error(message), { code });
const SUBTREE_AUTHORITY = Object.freeze({ version: 2, lifetime: "chat", readOnly: true, workspace: false, mcp: false,
  recursive: true, maximumDepth: 2, maximumActive: 2, maximumMembers: 4, maximumRuns: 32, directParentRequired: true });
const subtreeAuthoritySHA = hash(SUBTREE_AUTHORITY);

// Public ancestry describes saved history. It cannot grant a runtime owner:
// each current delegated context and child job must also hold a private token.
function parentThreadId(edge) { return edge.ancestry?.parentThreadId ?? edge.ownerThreadId; }
function depth(edge) { return edge.ancestry ? 2 : 1; }
function parentOwner(job) {
  return { version: 1, edgeId: job.edge.edgeId, threadId: job.edge.childThreadId, requestId: job.run.requestId,
    messageId: job.run.messageId, ownerThreadId: job.edge.ownerThreadId, branchRevision: job.edge.branchRevision,
    modelIdentity: job.edge.childModel.configIdentity, deadlineAt: job.edge.deadlineAt };
}
function assertAncestry(edge, parentEntry) {
  const a = edge.ancestry, p = parentEntry?.edge;
  if (!a || a.version !== 1 || a.depth !== 2 || !p || p.ancestry || p.lifetime !== "chat" || p.readOnly !== true
    || ![a.parentEdgeId, a.parentThreadId, a.creationParentRequestId, a.creationParentMessageId].every(uuid)
    || a.parentEdgeId !== p.edgeId || a.parentThreadId !== p.childThreadId || a.parentEdgeSHA !== hash(p)
    || parentEntry.closedAt || p.ownerThreadId !== edge.ownerThreadId || p.originRequestId !== edge.originRequestId
    || p.originMessageId !== edge.originMessageId || p.branchRevision !== edge.branchRevision
    || edge.deadlineAt > p.deadlineAt || hash(edge.recoveryOwner) !== hash(p.recoveryOwner)
    || !parentEntry.runs.some(run => run.requestId === a.creationParentRequestId && run.messageId === a.creationParentMessageId))
    throw fail("PERSISTENT_SUBTREE_ANCESTRY", "长期后代与原根聊天、直属父任务或创建来源无法核对");
  return p;
}
function createPersistentSubtreeOwnership({ read, entryFor, assertRoot, models, now = Date.now }) {
  const contexts = new WeakMap(), childOwners = new WeakMap();
  function current(job) {
    if (!job?.started || job.settled || job.controller.signal.aborted || !job.lease || !job.capacityHeld)
      throw fail("PERSISTENT_SUBTREE_PARENT", "直属持久父任务没有实际运行所有者");
    assertRoot(job.edge); models.assertCurrent(job.lease);
    const child = read(job.edge.childThreadId), entry = entryFor(job.edge.ownerThreadId, child.id), owner = child.subAgent;
    const stored = entry.runs.find(run => run.requestId === job.run.requestId && run.messageId === job.run.messageId);
    const reply = child.messages.find(message => message.id === job.run.messageId && message.requestId === job.run.requestId);
    if (entry.activeRunId !== job.run.requestId || stored?.status !== "running" || stored.runnerSettled === true
      || owner?.activeChildRequestId !== job.run.requestId || owner?.activeChildMessageId !== job.run.messageId
      || owner.status !== "running" || reply?.role !== "assistant" || reply.status !== "streaming"
      || now() >= job.edge.deadlineAt) throw fail("PERSISTENT_SUBTREE_PARENT", "直属父任务当前回合、保存状态或期限已变化");
    return child;
  }
  function context(job) {
    current(job); if (depth(job.edge) !== 1) throw fail("PERSISTENT_SUBTREE_DEPTH", "只读持久任务的真实根到后代最多两层");
    const value = { threadId: job.edge.childThreadId, requestId: job.run.requestId, assistantId: job.run.messageId,
      signal: job.controller.signal, sender: job.sender, branchRevision: job.edge.branchRevision,
      parentSelection: job.edge.childModel.modelSelection, reasoningEffort: job.edge.childModel.reasoningEffort,
      noWeb: job.edge.noWeb || job.run.noWeb, wireApi: job.edge.childModel.wireApi, assertCurrent: () => current(job) };
    contexts.set(value, job); return value;
  }
  return Object.freeze({ context, parentJob: value => contexts.get(value) ?? null, current,
    bind(job, parentJob) {
      current(parentJob); assertAncestry(job.edge, entryFor(parentJob.edge.ownerThreadId, parentJob.edge.childThreadId));
      const expected = job.run.executionParentOwner ?? job.run.parentOwner;
      if (parentThreadId(job.edge) !== parentJob.edge.childThreadId || hash(expected) !== hash(parentOwner(parentJob)))
        throw fail("PERSISTENT_SUBTREE_OWNER", "后代没有本次直属父回合的明确所有者，未启动请求");
      childOwners.set(job, parentJob);
    },
    assertChild(job) {
      if (!job.edge.ancestry) return;
      const parentJob = childOwners.get(job); if (!parentJob) throw fail("PERSISTENT_SUBTREE_OWNER", "旧持久数据不能恢复私有递归权限");
      current(parentJob);
      const expected = job.run.executionParentOwner ?? job.run.parentOwner;
      if (hash(expected) !== hash(parentOwner(parentJob))) throw fail("PERSISTENT_SUBTREE_OWNER", "后代已经离开明确绑定的直属父回合");
      if (job.started) {
        const child = read(job.edge.childThreadId), owner = child.subAgent,
          reply = child.messages.find(value => value.id === job.run.messageId && value.requestId === job.run.requestId);
        const storedRun = entryFor(job.edge.ownerThreadId, job.edge.childThreadId).runs.find(value => value.requestId === job.run.requestId && value.messageId === job.run.messageId);
        if (owner?.activeChildRequestId !== job.run.requestId || owner?.activeChildMessageId !== job.run.messageId
          || owner.activeParentRequestId !== expected.requestId || owner.activeParentMessageId !== expected.messageId
          || hash(owner.persistentTreeOwner) !== hash(expected) || hash(reply?.agentPersistentTreeOwner) !== hash(expected)
          || hash(storedRun?.executionParentOwner ?? storedRun?.parentOwner) !== hash(expected))
          throw fail("PERSISTENT_SUBTREE_OWNER", "后代私有任务、原消息和保存所有者不一致");
      }
    },
    ownedBy: (job, parentJob) => childOwners.get(job) === parentJob,
    publicOwner: parentOwner,
  });
}
module.exports = { SUBTREE_AUTHORITY, subtreeAuthoritySHA, parentThreadId, depth, parentOwner, assertAncestry, createPersistentSubtreeOwnership };
