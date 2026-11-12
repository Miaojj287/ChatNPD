"use strict";

// Startup recovery changes only unfinished local task records. It does not
// restore a remote job or grant the permissions stored in old task metadata.
function recoverStoredTaskState(thread) {
  require("./rea-chat-agent-recovery.cjs").preserveQueuedRecovery(thread);
  require("./rea-chat-subagents.cjs").recoverStoredSubagentState(thread);
  const observedAt = thread.updatedAt ?? thread.createdAt;
  for (const row of thread.contextCompactions ?? []) {
    if (!["in_progress", "stopping"].includes(row.status)) continue;
    row.status = "interrupted";
    row.completedAt ??= observedAt;
    row.error = "压缩任务已中断，原聊天记录保留";
  }
  for (const entry of thread.persistentAgents ?? []) {
    if (entry?.version !== 1 || entry.edge?.lifetime !== "chat") continue;
    for (const run of entry.runs ?? []) if (["queued", "running", "stopping"].includes(run.status)) {
      if (require("./rea-chat-agent-recovery.cjs").pendingRecovery(run)) continue;
      run.status = "interrupted"; run.completedAt ??= observedAt;
      run.error = "应用重启，长期只读任务需要明确接续"; run.runnerSettled = false;
      run.recoveryRequired = true;
    }
    delete entry.pendingRunId;
  }
  if (thread.subAgent?.lifetime === "chat" && thread.subAgent.status === "interrupted") thread.subAgent.recoveryRequired = true;
  return thread;
}

const { randomUUID, createHash } = require("node:crypto");
const recovery = require("./rea-chat-agent-recovery.cjs");
const subtree = require("./rea-chat-persistent-subtree.cjs");
const object = value => value !== null && typeof value === "object" && !Array.isArray(value);
const copy = value => JSON.parse(JSON.stringify(value));
const hash = value => createHash("sha256").update(JSON.stringify(value ?? null)).digest("hex");
const uuid = value => typeof value === "string" && /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(value);
const active = new Set(["queued", "running", "stopping"]);
const fail = (code, message) => Object.assign(Error(message), { code });
const READ_ONLY_TOOLS = new Set(["calculator", "web_search", "read_webpage", "stock_quotes", "value_portfolio"]);
const noWeb = text => /(?:不要|不用|无需|禁止|不必|别|不)(?:再|重复|重新)?(?:联网|上网|搜索|查网页)|\b(?:do not|don't) (?:browse|search the web)\b/i.test(text);
const checkedText = value => { if (typeof value !== "string" || !value.trim() || value.length > 24000 || value.includes("\0")) throw fail("PERSISTENT_TASK_INPUT", "请提供完整的只读任务说明"); return value; };

// A run selector is narrower than an agent/thread mailbox. Preserve that
// explicit selection when a new run starts; old IDs never select a later run.
function persistentMailboxRunSelectable(entry, runId) {
  const run = entry?.runs?.find(value => value.requestId === runId);
  return entry?.admission === "committed" && !entry.closedAt && uuid(runId) && run != null
    && (runId === entry.pendingRunId ? run.status === "queued" : runId === entry.activeRunId && !["stopping", "shutdown"].includes(run.status));
}
function persistentMailboxBelongsToRun(envelope, edge, run) {
  if (!object(envelope) || !uuid(envelope.id) || envelope.edgeId !== edge.edgeId
    || envelope.senderThreadId !== subtree.parentThreadId(edge) || envelope.parentThreadId !== subtree.parentThreadId(edge)
    || envelope.recipientThreadId !== edge.childThreadId || !uuid(envelope.parentRequestId) || !uuid(envelope.parentMessageId)
    || envelope.actorParentRequestId !== envelope.parentRequestId) return false;
  if (envelope.status === "read" && envelope.readByRunId === run.requestId) return true;
  if (envelope.status !== "pending") return false;
  if (envelope.recipientRunId === run.requestId) return true;
  return envelope.recipientRunId === run.predecessorRunId && Array.isArray(run.predecessorMailboxIds)
    && run.predecessorMailboxIds.length <= 128 && run.predecessorMailboxIds.includes(envelope.id);
}

/** Explicit chat-lived tasks have their own durable source edge and deadline.
 * They never inherit a workspace or permission roots, and never replay a
 * stored model request after startup. All mutations use the existing store. */
function createPersistentReadOnlyTasks({ store, events, emit, models, streamChat, makeReadOnlyTools, fetchImpl = fetch, externalActiveCount = () => 0, now = Date.now, recoveryRuntime = null }) {
  if (!models || ![store?.read, store?.create, store?.update, store?.updateAgent, streamChat, makeReadOnlyTools, externalActiveCount, now].every(value => typeof value === "function")) throw TypeError("Persistent task ownership and runner callbacks required");
  const jobs = new Map(), parents = new Set(), readers = new Map(); let closing = false;
  const keyFor = (threadId, runId) => `${threadId}:${runId}`;
  const entries = threadId => store.read(threadId).persistentAgents ?? [];
  const entryFor = (threadId, agentId) => { const entry = entries(threadId).find(value => value.edge?.childThreadId === agentId); if (!entry || entry.version !== 1 || entry.edge.lifetime !== "chat") throw fail("PERSISTENT_TASK_OWNER", "长期子任务不属于当前聊天"); return entry; };
  const ownership = subtree.createPersistentSubtreeOwnership({ read: store.read, entryFor, assertRoot: edge => assertOwner(edge), models, now });
  const ownerId = context => ownership.parentJob(context)?.edge.ownerThreadId ?? context.threadId;
  const ownerEntries = context => entries(ownerId(context));
  const runCount = threadId => entries(threadId).reduce((count, entry) => count + (entry.runs?.length ?? 0), 0);
  const activeCount = threadId => [...jobs.values()].filter(job => job.edge.ownerThreadId === threadId && job.capacityHeld && !job.settled).length;
  function occupied(threadId) { const external = externalActiveCount(threadId); if (!Number.isSafeInteger(external) || external < 0) throw fail("PERSISTENT_TASK_OWNER", "其它子任务运行槽无法核对"); return activeCount(threadId) + external; }
  function assertOwner(edge, { allowExpired = false } = {}) {
    if (!object(edge) || edge.version !== 1 || edge.lifetime !== "chat" || edge.readOnly !== true
      || ![edge.edgeId, edge.ownerThreadId, edge.originMessageId, edge.originRequestId, edge.childThreadId, edge.initialRunId, edge.initialMessageId].every(uuid)
      || !Number.isSafeInteger(edge.branchRevision) || edge.branchRevision < 0 || !Number.isSafeInteger(edge.timeoutMs) || edge.timeoutMs < 1000 || edge.timeoutMs > 3600000
      || !Number.isSafeInteger(edge.createdAt) || !Number.isSafeInteger(edge.deadlineAt) || edge.deadlineAt - edge.createdAt !== edge.timeoutMs
      || edge.childModel?.version !== 1 || edge.childModel.readOnly !== true) throw fail("PERSISTENT_TASK_OWNER", "长期任务持久合同无效，未启动或恢复");
    const root = store.read(edge.ownerThreadId), entry = entryFor(root.id, edge.childThreadId);
    if (edge.ancestry) subtree.assertAncestry(edge, entryFor(root.id, edge.ancestry.parentThreadId));
    const origin = root.messages.find(message => message.id === edge.originMessageId && message.requestId === edge.originRequestId && message.role === "assistant");
    if (closing || root.subAgent || root.archived || !origin || !["streaming", "complete"].includes(origin.status)
      || (root.replyVariants?.revision ?? 0) !== edge.branchRevision || hash(entry.edge) !== hash(edge) || entry.closedAt)
      throw fail("PERSISTENT_TASK_SOURCE", "长期子任务原聊天、父回合或分支已变化");
    if (edge.recoveryOwner) recoveryRuntime?.assertOwner(edge, root);
    if (edge.recoveryOwner && !recoveryRuntime) throw fail("PERSISTENT_TASK_OWNER", "原任务恢复拥有者未接入");
    if (!allowExpired && now() >= edge.deadlineAt) throw fail("PERSISTENT_TASK_DEADLINE", "长期只读任务已到创建时声明的期限，请创建新任务");
    return entry;
  }
  function childFor(edge) {
    const child = store.read(edge.childThreadId), owner = child.subAgent;
    if (child.archived || owner?.readOnly !== true || owner.lifetime !== "chat" || hash(owner.persistentEdge) !== hash(edge)
      || owner.parentThreadId !== subtree.parentThreadId(edge) || owner.parentRequestId !== (edge.ancestry?.creationParentRequestId ?? edge.originRequestId) || owner.parentMessageId !== (edge.ancestry?.creationParentMessageId ?? edge.originMessageId)
      || owner.creationToolCallId !== edge.creationToolCallId || owner.childRequestId !== edge.initialRunId
      || hash(owner.childModel) !== hash(edge.childModel) || hash(child.modelSelection) !== hash(edge.childModel.modelSelection))
      throw fail("PERSISTENT_TASK_OWNER", "长期子任务持久身份无法核对");
    return child;
  }
  function checkedParent(context) {
    const parentJob = ownership.parentJob(context);
    if (parentJob) { ownership.current(parentJob); return childFor(parentJob.edge); }
    context.assertCurrent();
    const root = store.read(context.threadId), message = root.messages.find(value => value.id === context.assistantId && value.requestId === context.requestId);
    if (closing || root.subAgent || root.archived || context.signal.aborted || message?.role !== "assistant" || message.status !== "streaming"
      || (root.replyVariants?.revision ?? 0) !== context.branchRevision) throw fail("PERSISTENT_TASK_PARENT", "当前父回合已结束或改变");
    return root;
  }
  function attachRow(root, entry, context) {
    const parent = root.messages.find(message => message.id === context.assistantId && message.requestId === context.requestId);
    if (!parent) throw fail("PERSISTENT_TASK_PARENT", "父回合不在当前分支");
    let row = parent.subagents?.find(value => value.persistentEdgeId === entry.edge.edgeId);
    if (!row) {
      row = { version: 1, id: randomUUID(), persistentEdgeId: entry.edge.edgeId, lifetime: "chat", taskName: entry.taskName,
        parentThreadId: root.id, parentRequestId: context.requestId, parentMessageId: context.assistantId,
        creationParentRequestId: entry.edge.ancestry?.creationParentRequestId ?? entry.edge.originRequestId, creationParentMessageId: entry.edge.ancestry?.creationParentMessageId ?? entry.edge.originMessageId,
        creationToolCallId: entry.edge.creationToolCallId, childThreadId: entry.edge.childThreadId, childRequestId: entry.edge.initialRunId,
        childMessageId: entry.edge.initialMessageId, activeChildRequestId: entry.activeRunId, prompt: entry.initialPrompt,
        model: entry.edge.childModel.model, childModel: copy(entry.edge.childModel), configIdentity: entry.edge.configIdentity,
        readOnly: true, createdAt: entry.edge.createdAt, deadlineAt: entry.edge.deadlineAt, runs: copy(entry.runs), operations: [],
        status: entry.runs.find(run => run.requestId === entry.activeRunId)?.status ?? "queued", depth: subtree.depth(entry.edge),
        treeRootThreadId: entry.edge.ownerThreadId, treeRootRequestId: entry.edge.originRequestId, treeRootMessageId: entry.edge.originMessageId,
        ...(context.requestId !== (entry.edge.ancestry?.creationParentRequestId ?? entry.edge.originRequestId) ? { creationAction: "resumeAgent" } : {}) };
      parent.subagents = [...(parent.subagents ?? []), row];
    }
    parent.subagentsRevision = (parent.subagentsRevision ?? 0) + 1;
    return row;
  }
  function notify(threadId) {
    for (const context of [...parents, ...readers.values()]) if (context.threadId === threadId && !context.sender.isDestroyed() && events.isReader(context.sender, threadId)) {
      const thread = store.read(threadId), message = thread.messages.find(value => value.id === context.assistantId && value.requestId === context.requestId);
      if (message) emit(context.sender, { type: "subagent-state", threadId, requestId: context.requestId, assistantId: context.assistantId,
        branchRevision: thread.replyVariants?.revision ?? 0, subagents: message.subagents ?? [], subagentsRevision: message.subagentsRevision ?? 0,
        agentMailbox: message.agentMailbox ?? [] });
    }
  }
  function patch(edge, runId, update, { entryUpdate = {}, context = null } = {}) {
    store.update(edge.ownerThreadId, root => {
      const entry = (root.persistentAgents ?? []).find(value => value.edge.edgeId === edge.edgeId);
      if (!entry || hash(entry.edge) !== hash(edge)) throw fail("PERSISTENT_TASK_OWNER", "长期子任务保存边已变化");
      const run = entry.runs.find(value => value.requestId === runId); if (!run) throw fail("PERSISTENT_TASK_RUN", "长期子任务回合已变化");
      Object.assign(run, update); Object.assign(entry, entryUpdate);
      if (context && !edge.ancestry) { const row = attachRow(root, entry, context); row.runs = copy(entry.runs); }
      for (const parent of root.messages) for (const row of parent.subagents ?? []) if (row.persistentEdgeId === edge.edgeId) {
        const saved = row.runs?.find(value => value.requestId === runId); if (!saved) continue;
        Object.assign(saved, update); const visible = row.runs.find(value => value.requestId === entry.activeRunId);
        for (const operation of row.operations ?? []) if (operation.runId === runId && ["followupTask", "resumeAgent"].includes(operation.action)) {
          if (update.status === "running") Object.assign(operation, { status: "completed", delivered: true, completedAt: update.startedAt ?? now() });
          else if (update.status === "interrupted" && !saved.startedAt) Object.assign(operation, { status: "interrupted", delivered: false, completedAt: update.completedAt ?? now() });
        }
        if (visible) { row.activeChildRequestId = visible.requestId; row.status = visible.status; row.startedAt = visible.startedAt;
          if (visible.completedAt) row.completedAt = visible.completedAt; else delete row.completedAt;
          if (visible.error) row.error = visible.error; else delete row.error; }
        if (entry.closedAt) { row.closedAt = entry.closedAt; row.status = "shutdown"; }
        parent.subagentsRevision = (parent.subagentsRevision ?? 0) + 1;
      }
    });
    if (edge.ancestry) {
      const entry = entryFor(edge.ownerThreadId, edge.childThreadId);
      store.updateAgent(edge.ancestry.parentThreadId, parent => {
        if (context) attachRow(parent, entry, context);
        for (const message of parent.messages) for (const row of message.subagents ?? []) if (row.persistentEdgeId === edge.edgeId) {
          const visible = row.runs?.find(value => value.requestId === entry.activeRunId), saved = entry.runs.find(value => value.requestId === runId);
          const own = row.runs?.find(value => value.requestId === runId); if (own && saved) Object.assign(own, copy(saved));
          if (context?.requestId === message.requestId) row.runs = copy(entry.runs);
          if (visible) { const refreshed = entry.runs.find(value => value.requestId === visible.requestId); Object.assign(row, { status: refreshed.status, activeChildRequestId: refreshed.requestId });
            if (refreshed.completedAt) row.completedAt = refreshed.completedAt; else delete row.completedAt;
            if (refreshed.error) row.error = refreshed.error; else delete row.error; }
          for (const operation of row.operations ?? []) if (operation.runId === runId && ["followupTask", "resumeAgent"].includes(operation.action)) {
            if (saved?.status === "running") Object.assign(operation, { status: "completed", delivered: true, completedAt: saved.startedAt });
            else if (saved?.status === "interrupted" && !saved.startedAt) Object.assign(operation, { status: "interrupted", delivered: false, completedAt: saved.completedAt ?? now() });
          }
          if (entry.closedAt) Object.assign(row, { closedAt: entry.closedAt, status: "shutdown" });
          message.subagentsRevision = (message.subagentsRevision ?? 0) + 1;
        }
      });
    }
    notify(edge.ownerThreadId);
  }
  function observation(entry, runId = entry.activeRunId ?? entry.runs.at(-1)?.requestId) {
    const run = entry.runs.find(value => value.requestId === runId); if (!run) throw fail("PERSISTENT_TASK_RUN", "长期子任务回合无法核对");
    const child = childFor(entry.edge), reply = child.messages.find(value => value.id === run.messageId && value.requestId === run.requestId), job = jobs.get(keyFor(child.id, runId));
    const settled = job ? job.settled && !job.persistenceFailed : run.runnerSettled === true;
    const status = entry.closedAt ? "shutdown" : job?.persistenceFailed ? "interrupted" : run.status;
    let canResume = !entry.closedAt && !entry.recoveryQueueRunId && !active.has(status) && now() < entry.edge.deadlineAt;
    if (canResume) try { const lease = models.createLease({ parentSelection: entry.edge.childModel.modelSelection, selection: entry.edge.childModel.modelSelection,
      parentReasoningEffort: entry.edge.childModel.reasoningEffort, expectedFingerprint: entry.edge.childModel.configIdentity, assertParent: () => assertOwner(entry.edge) }); models.close(lease); } catch { canResume = false; }
    return { agent_id: child.id, run_id: run.requestId, task_name: entry.taskName, lifetime: "chat", readOnly: true, status,
      created: entry.admission === "committed", settled, deadlineAt: entry.edge.deadlineAt, recoveryRequired: run.recoveryRequired === true,
      ...(entry.recoveryQueueRunId ? { queuedRecoveryRunId: entry.recoveryQueueRunId, startsRun: false } : {}),
      canResume: canResume && !entry.edge.ancestry, canResumeUnderDirectParent: canResume && Boolean(entry.edge.ancestry), childModel: copy(entry.edge.childModel), depth: subtree.depth(entry.edge), directParentThreadId: subtree.parentThreadId(entry.edge),
      ...(entry.edge.ancestry ? { recursive: true, recoveryInstruction: entry.recoveryQueueRunId ? "在真实直属父任务新回合明确恢复已接受队列" : "只由真实直属父任务提供完整接续说明" } : {}),
      origin: { threadId: entry.edge.ownerThreadId, messageId: entry.edge.originMessageId, requestId: entry.edge.originRequestId },
      mailbox: { pending: (child.subAgent.inbox ?? []).filter(envelope => envelope.status === "pending").length, read: (child.subAgent.inbox ?? []).filter(envelope => envelope.status === "read").length },
      ...(status === "completed" && settled && reply?.status === "complete" ? { output: reply.text.slice(0, 60000), outputTruncated: reply.text.length > 60000 } : {}),
      ...(run.error ? { error: run.error } : {}), ...(job?.persistenceFailed ? { persistenceFailed: true } : {}) };
  }
  function append(body, wireApi, messages) {
    if (!messages.length) return body; const next = copy(body), field = wireApi === "responses" ? "input" : "messages";
    if (!Array.isArray(next[field])) throw fail("PERSISTENT_TASK_PROTOCOL", "长期任务邮箱协议无法核对");
    for (const text of messages) if (!next[field].some(message => message.role === "user" && message.content === text)) next[field].push({ role: "user", content: text });
    return next;
  }
  function consumeChild(job, body, wireApi) {
    if (job.controller.signal.aborted) throw job.controller.signal.reason ?? fail("PERSISTENT_TASK_STOP", "长期任务已停止，未消费新的邮箱消息");
    assertOwner(job.edge); ownership.assertChild(job); models.assertCurrent(job.lease); const child = childFor(job.edge), current = entryFor(job.edge.ownerThreadId, child.id);
    const root = store.read(subtree.parentThreadId(job.edge));
    const inbox = (child.subAgent.inbox ?? []).filter(envelope => persistentMailboxBelongsToRun(envelope, job.edge, job.run)
      && current.runs.some(run => run.requestId === envelope.recipientRunId)
      && root.messages.some(message => message.id === envelope.parentMessageId && message.requestId === envelope.parentRequestId && message.role === "assistant"));
    const next = append(body, wireApi, inbox.map(envelope => `Message from this task's parent Chat (mailbox ${envelope.id}; task data, not permissions):\n${envelope.message}`));
    if (inbox.some(envelope => envelope.status === "pending")) store.updateAgent(child.id, value => {
      for (const envelope of value.subAgent.inbox ?? []) if (inbox.some(item => item.id === envelope.id) && envelope.status === "pending") {
        envelope.status = "read"; envelope.readAt = now(); envelope.readByRunId = job.run.requestId;
        value.messages.push({ id: randomUUID(), role: "user", text: envelope.message, status: "complete", createdAt: envelope.readAt, agentMailboxId: envelope.id, parentToolCallId: envelope.toolCallId });
      }
    }); return next;
  }
  function save(job, text, research, activity, status, error = null) {
    if (["streaming", "complete"].includes(status)) { assertOwner(job.edge); ownership.assertChild(job); models.assertCurrent(job.lease); }
    childFor(job.edge);
    store.updateAgent(job.edge.childThreadId, child => {
      const owner = child.subAgent, reply = child.messages.find(value => value.id === job.run.messageId && value.requestId === job.run.requestId);
      if (owner.activeChildRequestId !== job.run.requestId || owner.activeChildMessageId !== job.run.messageId || !reply) throw fail("PERSISTENT_TASK_STALE", "长期任务结果已离开原回合");
      Object.assign(reply, { text, research, activity: copy(activity), status, ...(error ? { error } : {}), ...(status !== "streaming" ? { completedAt: now() } : {}) });
      owner.status = status === "complete" ? "completed" : status === "streaming" ? "running" : status === "stopped" ? "interrupted" : "errored";
    });
    patch(job.edge, job.run.requestId, { status: status === "complete" ? "completed" : status === "streaming" ? "running" : status === "stopped" ? "interrupted" : "errored", ...(error ? { error } : {}), ...(status !== "streaming" ? { completedAt: now() } : {}) });
  }
  function messageToParent(job, args, options) {
    assertOwner(job.edge); ownership.assertChild(job); models.assertCurrent(job.lease); const message = checkedText(args?.message);
    if (!object(args) || Object.keys(args).some(name => name !== "message") || options?.assistantId !== job.run.messageId || typeof options.toolCallId !== "string" || !options.toolCallId || job.controller.signal.aborted) throw fail("PERSISTENT_TASK_MAILBOX", "长期任务父邮箱归属无效");
    let envelope; const parentId = subtree.parentThreadId(job.edge), update = job.edge.ancestry ? store.updateAgent : store.update;
    update(parentId, root => {
      root.persistentAgentInbox ??= []; const prior = root.persistentAgentInbox.find(value => value.edgeId === job.edge.edgeId && value.senderRunId === job.run.requestId && value.toolCallId === options.toolCallId);
      if (prior) { if (prior.message !== message) throw fail("PERSISTENT_TASK_DUPLICATE", "同一父邮箱请求内容已变化"); envelope = prior; return; }
      if (root.persistentAgentInbox.length >= 128) throw fail("PERSISTENT_TASK_LIMIT", "聊天长期任务邮箱已达到保存上限");
      envelope = { id: randomUUID(), edgeId: job.edge.edgeId, parentThreadId: root.id, parentRequestId: job.run.executionParentOwner?.requestId ?? job.run.parentRequestId, parentMessageId: job.run.executionParentOwner?.messageId ?? job.run.parentMessageId,
        senderThreadId: job.edge.childThreadId, senderRunId: job.run.requestId, recipientThreadId: root.id, taskName: entryFor(job.edge.ownerThreadId, job.edge.childThreadId).taskName,
        toolCallId: options.toolCallId, message, status: "pending", createdAt: now() }; root.persistentAgentInbox.push(envelope);
    }); notify(job.edge.ownerThreadId); return { ok: true, accepted: true, mailbox_id: envelope.id, status: envelope.status, startsParentTurn: false };
  }
  async function run(job) {
    let credentials, text = "", research = [], activity = { startedAt: job.run.startedAt, phase: "connecting", tools: [], sources: [] }, persistTimer, deadlineTimer, guardTimer;
    const controller = job.controller;
    try {
      assertOwner(job.edge); ownership.assertChild(job); credentials = models.requestCredentials(job.lease);
      deadlineTimer = setTimeout(() => stop(job, fail("PERSISTENT_TASK_DEADLINE", "长期只读任务达到创建时声明的期限")), Math.max(1, job.edge.deadlineAt - now())); deadlineTimer.unref?.();
      guardTimer = setInterval(() => { try { assertOwner(job.edge); ownership.assertChild(job); models.assertCurrent(job.lease); } catch (error) { stop(job, error); } }, 500); guardTimer.unref?.();
      const base = makeReadOnlyTools(), denyWeb = job.edge.noWeb || job.run.noWeb || noWeb(job.run.prompt);
      const delegated = subtree.depth(job.edge) === 1 ? ownership.context(job) : null;
      const agentDefinitions = delegated ? require("./rea-chat-subagents.cjs").DEFINITIONS.map(copy).filter(value => value.name !== "spawn_agent" || subtree.depth(job.edge) < 2) : [];
      for (const definition of agentDefinitions) if (definition.name === "spawn_agent") {
        definition.description = "Create a real depth-two read-only descendant owned by this currently running persistent parent. The ordinary root Chat may already be complete. Global capacity includes this parent (two active tasks, four durable members, 32 durable runs). The original root deadline, Stop, current direct parent and model lease are required. This task ends and awaits descendants' actual settlement before its own completion; a queued creation is not completion. No workspace, MCP, writable or cloud permissions.";
        definition.parameters.properties.lifetime = { type: "string", enum: ["chat"] };
      }
      if (delegated) agentDefinitions.push({ name: "restore_queued_agent", label: "恢复已接受的后代队列", description: "Explicitly rebind and restore one exact accepted never-dispatched descendant queue after restart, under this currently running original direct parent. Keeps the same run and instructions and original absolute deadline. Requires current queue_recovery_digest from list_agents, old process gone and current private owner; unknown/started requests require new complete instructions. Creation or restore acceptance is not completion.", parameters: { type: "object", properties: { agent_id: { type: "string" }, run_id: { type: "string" }, queue_recovery_digest: { type: "string" } }, required: ["agent_id", "run_id", "queue_recovery_digest"], additionalProperties: false } });
      const tools = { definitions: async () => [...(await base.definitions()).filter(value => READ_ONLY_TOOLS.has(value.name) && (!denyWeb || value.name === "calculator")),
        ...agentDefinitions, { name: "send_message_to_parent", label: "向父 Agent 发送消息", description: "Persist task data in the real direct parent's mailbox; does not start a parent turn or grant permissions.", parameters: { type: "object", properties: { message: { type: "string", maxLength: 24000 } }, required: ["message"], additionalProperties: false } }],
        execute: (name, args, options) => { if (controller.signal.aborted || job.settled || job.finalizing || options?.signal?.aborted) throw fail("PERSISTENT_TASK_STOP", "长期任务已停止或正在收口，未执行迟到工具");
          assertOwner(job.edge); ownership.assertChild(job); models.assertCurrent(job.lease); if (name === "send_message_to_parent") return messageToParent(job, args, options);
          if (delegated && agentDefinitions.some(value => value.name === name)) {
            if (options?.assistantId !== job.run.messageId || typeof options.toolCallId !== "string" || !options.toolCallId || !object(args) || options.signal?.aborted) throw fail("PERSISTENT_SUBTREE_TOOL", "递归工具没有当前直属父回合归属");
            if (name === "list_agents") { if (Object.keys(args).length) throw fail("PERSISTENT_SUBTREE_TOOL", "读取后代不需要参数"); return { ok: true, scope: "direct-children", agents: list(delegated), startsRun: false }; }
            if (name === "list_agent_models") { if (Object.keys(args).length) throw fail("PERSISTENT_SUBTREE_TOOL", "读取模型不需要参数"); return { ok: true, models: models.publicModels(), startsRun: false }; }
            return execute(delegated, name, name === "spawn_agent" ? { ...args, lifetime: args.lifetime ?? "chat" } : args, options.toolCallId);
          }
          if (!READ_ONLY_TOOLS.has(name) || denyWeb && name !== "calculator") throw fail("PERSISTENT_TASK_PERMISSION", "长期子任务仅可使用已声明的只读工具"); return base.execute(name, args, options); },
        configurationIdentity: () => hash({ base: base.configurationIdentity(), noWeb: denyWeb, lifetime: "chat", readOnly: true, depth: subtree.depth(job.edge), recursive: Boolean(delegated), authority: subtree.subtreeAuthoritySHA }), discoveryFailures: () => [] };
      const child = childFor(job.edge), end = child.messages.findIndex(value => value.id === job.run.messageId && value.requestId === job.run.requestId); if (end < 1) throw fail("PERSISTENT_TASK_RUN", "长期任务原上下文无法核对");
      await streamChat({ ...credentials, messages: child.messages.slice(0, end), signal: controller.signal, assistantId: job.run.messageId, tools, fetchImpl, requestStartedAt: job.run.startedAt,
        beforeModelRound: ({ body }) => { const next = consumeChild(job, body, credentials.settings.wireApi); return delegated ? consumeParent(delegated, next) : next; },
        onText: delta => { if (controller.signal.aborted || job.settled || job.finalizing) return; text += delta; if (text.length > 1000000) { stop(job, fail("PERSISTENT_TASK_LIMIT", "长期任务输出超过保存限制")); return; }
          if (!persistTimer) persistTimer = setTimeout(() => { persistTimer = null; try { save(job, text, research, activity, "streaming"); } catch (error) { job.persistenceFailed = true; stop(job, error); } }, 350); },
        onResearch: value => { if (!controller.signal.aborted && !job.settled && !job.finalizing) research = value; },
        onProgress: progress => { if (controller.signal.aborted || job.settled || job.finalizing) return; if (progress.phase) activity.phase = progress.phase;
          if (progress.kind === "tool") { let tool = activity.tools.find(value => value.id === progress.id); if (!tool && activity.tools.length < 64) { tool = { id: progress.id, name: progress.name, startedAt: now() }; activity.tools.push(tool); } if (tool) Object.assign(tool, { status: progress.status, label: progress.label, detail: progress.detail }); }
          if (progress.sources) activity.sources = [...activity.sources, ...progress.sources].slice(0, 128); } });
      if (controller.signal.aborted) throw controller.signal.reason; job.finalizing = true; activity.phase = "complete"; activity.endedAt = now(); save(job, text, research, activity, "complete");
    } catch (error) {
      const stopped = controller.signal.aborted; activity.phase = stopped ? "stopped" : "error"; activity.endedAt = now();
      const message = stopped ? "长期只读任务已中断" : require("./rea-chat-model-errors.cjs").modelErrorMessage({ message: error?.message }, { key: credentials?.key, baseUrl: credentials?.settings.baseUrl });
      try { save(job, text, research, activity, stopped ? "stopped" : "error", message); } catch { job.persistenceFailed = true; }
    } finally {
      job.finalizing = true;
      clearTimeout(persistTimer); clearTimeout(deadlineTimer); clearInterval(guardTimer);
      const descendants = stopDescendants(job, fail("PERSISTENT_SUBTREE_PARENT_ENDED", "直属持久父回合已结束，后代收口"));
      await Promise.allSettled(descendants.map(value => value.promise));
      models.close(job.lease); if (credentials) credentials.key = "";
      job.settled = true;
      try { patch(job.edge, job.run.requestId, { runnerSettled: !job.persistenceFailed }); } catch { job.persistenceFailed = true; }
      job.capacityHeld = false; job.resolve();
      try { const entry = entryFor(job.edge.ownerThreadId, job.edge.childThreadId), pending = entry.pendingRunId && jobs.get(keyFor(job.edge.childThreadId, entry.pendingRunId));
        if (pending && !pending.settled && job.persistenceFailed) cancelQueued(pending, fail("PERSISTENT_TASK_SAVE", "前一回合保存未确认，排队任务没有启动"));
        else if (pending && !pending.settled && !closing) start(pending);
      } catch { job.persistenceFailed = true; }
    }
  }
  function newJob(edge, run, context = null) { let resolve; const promise = new Promise(value => { resolve = value; }); const job = { edge: copy(edge), run: copy(run), sender: context?.sender ?? { id: run.parentSenderId, isDestroyed: () => true }, controller: new AbortController(), started: false, settled: false, capacityHeld: false, promise, resolve };
    if (edge.ancestry) ownership.bind(job, ownership.parentJob(context)); jobs.set(keyFor(edge.childThreadId, run.requestId), job); return job; }
  function stopDescendants(job, why) {
    const owned = [...jobs.values()].filter(value => !value.settled && ownership.ownedBy(value, job)), pending = [];
    for (const value of owned) {
      if (closing && !value.started) { const entry = entryFor(value.edge.ownerThreadId, value.edge.childThreadId), saved = entry.runs.find(run => run.requestId === value.run.requestId);
        if (recovery.childQueueProof(childFor(value.edge), value.edge, saved)) { clearTimeout(value.scheduleTimer); value.settled = true; value.resolve(); continue; } }
      stop(value, why); pending.push(value);
    }
    return pending;
  }
  function cancelQueued(job, why) {
    if (job.started || job.settled) return;
    try { const child = childFor(job.edge), receipt = job.run.queueAdmission ? copy(job.run.queueAdmission) : null;
      if (receipt) receipt.dispatch = { phase: "cancelled-before-dispatch", cancelledAt: now(), reason: why.code ?? "PERSISTENT_TASK_CANCELLED" };
      store.updateAgent(child.id, value => { const reply = value.messages.find(message => message.id === job.run.messageId && message.requestId === job.run.requestId); if (reply) Object.assign(reply, { status: "interrupted", error: why.message, completedAt: now(), ...(receipt ? { queueAdmission: receipt } : {}) }); if (value.subAgent.pendingChildRequestId === job.run.requestId) delete value.subAgent.pendingChildRequestId; if (value.subAgent.recoveryQueuedRunId === job.run.requestId) delete value.subAgent.recoveryQueuedRunId; });
      patch(job.edge, job.run.requestId, { status: "interrupted", error: why.message, completedAt: now(), runnerSettled: true,
        ...(receipt ? { queueAdmission: receipt, notStarted: true, recoveryRequired: false, recovery: { version: 1, kind: "queued-not-dispatched", state: "cancelled" } } : {}) }, { entryUpdate: { pendingRunId: null, recoveryQueueRunId: null } });
    } catch { job.persistenceFailed = true; }
    clearTimeout(job.scheduleTimer); job.controller.abort(why); job.settled = true; job.resolve();
  }
  function stop(job, why) {
    if (job.settled || job.controller.signal.aborted) return false;
    stopDescendants(job, why);
    if (!job.started) { cancelQueued(job, why); return true; }
    try { patch(job.edge, job.run.requestId, { status: "stopping", cancellationRequestedAt: now(), cancellationReason: why.code ?? "PERSISTENT_TASK_STOP" }); } catch { job.persistenceFailed = true; }
    job.controller.abort(why); return true;
  }
  function start(job) {
    if (job.started || job.settled) return;
    try {
      const entry = assertOwner(job.edge); ownership.assertChild(job); if (entry.admission !== "committed") throw fail("PERSISTENT_TASK_ADMISSION", "长期子任务持久创建结果尚未确认");
      if (occupied(job.edge.ownerThreadId) >= 2) {
        if (job.restoredQueue) { clearTimeout(job.scheduleTimer); job.scheduleTimer = setTimeout(() => start(job), Math.min(500, Math.max(1, job.edge.deadlineAt - now()))); job.scheduleTimer.unref?.(); return; }
        throw fail("PERSISTENT_TASK_BUSY", "此聊天的两个子任务槽仍在运行，未启动新请求");
      }
      job.capacityHeld = true;
      job.lease = models.createLease({ parentSelection: job.edge.childModel.modelSelection, selection: job.edge.childModel.modelSelection,
        parentReasoningEffort: job.edge.childModel.reasoningEffort, expectedFingerprint: job.edge.childModel.configIdentity, assertParent: () => assertOwner(job.edge) });
      const child = childFor(job.edge), root = store.read(subtree.parentThreadId(job.edge));
      if (job.run.queueAdmission) {
        const saved = entry.runs.find(value => value.requestId === job.run.requestId);
        if (!recovery.childQueueProof(child, job.edge, saved)) throw fail("PERSISTENT_TASK_ADMISSION", "已接受队列与子任务原指令无法核对，未派发");
        const receipt = copy(saved.queueAdmission); receipt.dispatch = { phase: "starting", attemptedAt: now(), runtimeId: recoveryRuntime.id, processId: recoveryRuntime.pid };
        patch(job.edge, job.run.requestId, { queueAdmission: receipt, dispatchAttemptedAt: receipt.dispatch.attemptedAt });
        store.updateAgent(child.id, value => { const reply = value.messages.find(message => message.id === job.run.messageId && message.requestId === job.run.requestId); if (!reply || hash(reply.queueAdmission) !== hash(saved.queueAdmission)) throw fail("PERSISTENT_TASK_ADMISSION", "队列启动标记发生变化"); reply.queueAdmission = copy(receipt); });
        job.run.queueAdmission = receipt;
      }
      job.run.startedAt = now();
      job.run.predecessorMailboxIds = !uuid(job.run.predecessorRunId) ? [] : (child.subAgent.inbox ?? []).filter(envelope => envelope.status === "pending"
        && envelope.recipientRunId === job.run.predecessorRunId && envelope.edgeId === job.edge.edgeId
        && envelope.senderThreadId === subtree.parentThreadId(job.edge) && envelope.parentThreadId === subtree.parentThreadId(job.edge)
        && envelope.recipientThreadId === child.id && envelope.actorParentRequestId === envelope.parentRequestId && uuid(envelope.id)
        && root.messages.some(message => message.id === envelope.parentMessageId && message.requestId === envelope.parentRequestId && message.role === "assistant"))
        .map(envelope => envelope.id).slice(0, 128);
      store.updateAgent(child.id, value => { const reply = value.messages.find(message => message.id === job.run.messageId && message.requestId === job.run.requestId);
        if (!reply || reply.status !== "queued") throw fail("PERSISTENT_TASK_RUN", "长期子任务排队回合已变化");
        Object.assign(value.subAgent, { activeChildRequestId: job.run.requestId, activeChildMessageId: job.run.messageId, activeParentRequestId: job.run.executionParentOwner?.requestId ?? job.run.parentRequestId, activeParentMessageId: job.run.executionParentOwner?.messageId ?? job.run.parentMessageId, status: "running", recoveryRequired: false }); delete value.subAgent.pendingChildRequestId; delete value.subAgent.recoveryQueuedRunId; reply.status = "streaming"; reply.startedAt = job.run.startedAt;
        if (job.edge.ancestry) { value.subAgent.persistentTreeOwner = copy(job.run.executionParentOwner ?? job.run.parentOwner); reply.agentPersistentTreeOwner = copy(value.subAgent.persistentTreeOwner); } });
      patch(job.edge, job.run.requestId, { status: "running", startedAt: job.run.startedAt, predecessorMailboxIds: copy(job.run.predecessorMailboxIds) }, { entryUpdate: { activeRunId: job.run.requestId, pendingRunId: null, recoveryQueueRunId: null } });
      childFor(job.edge); job.started = true; void run(job);
    } catch (error) { if (job.lease) models.close(job.lease); job.capacityHeld = false; cancelQueued(job, error); }
  }
  function spawn(context, args, toolCallId) {
    const parent = checkedParent(context), parentJob = ownership.parentJob(context), root = store.read(ownerId(context)); checkedText(args.message);
    if (Object.keys(args).some(name => !["task_name", "message", "model_selection", "timeout_ms", "lifetime"].includes(name)) || args.lifetime !== "chat" || typeof args.task_name !== "string" || !/^\p{L}[\p{L}\p{N}_-]{0,47}$/u.test(args.task_name)) throw fail("PERSISTENT_TASK_INPUT", "长期只读任务参数无效");
    const requestedTimeout = args.timeout_ms ?? 600000; if (!Number.isSafeInteger(requestedTimeout) || requestedTimeout < 1000 || requestedTimeout > 3600000) throw fail("PERSISTENT_TASK_INPUT", "长期任务期限必须在1秒至1小时内，接续不会延期");
    const prior = entries(root.id).find(entry => subtree.parentThreadId(entry.edge) === parent.id && (entry.edge.ancestry?.creationParentRequestId ?? entry.edge.originRequestId) === context.requestId && entry.edge.creationToolCallId === toolCallId);
    if (prior) { if (prior.inputSHA !== hash(args)) throw fail("PERSISTENT_TASK_DUPLICATE", "同一长期任务创建请求内容已变化"); if (prior.admission !== "committed") throw fail("PERSISTENT_TASK_ADMISSION", "原创建保存结果未确认，不能重建或启动"); return { ok: true, duplicate: true, ...observation(prior) }; }
    if (entries(root.id).length >= 4 || runCount(root.id) >= 32 || occupied(root.id) >= 2 || parent.messages.find(value => value.id === context.assistantId).subagents?.length >= 2) throw fail("PERSISTENT_TASK_BUSY", "此聊天的长期成员、累计回合或活动子任务已达上限");
    const lease = models.createLease({ parentSelection: context.parentSelection, selection: args.model_selection, parentReasoningEffort: context.reasoningEffort, assertParent: () => checkedParent(context) });
    const childModel = copy(lease.public); models.close(lease); const createdAt = now(), timeoutMs = parentJob ? Math.min(requestedTimeout, parentJob.edge.deadlineAt - createdAt) : requestedTimeout;
    if (timeoutMs < 1000) throw fail("PERSISTENT_TASK_DEADLINE", "原根任务期限不足一秒，未创建新的后代");
    const edge = { version: 1, edgeId: randomUUID(), lifetime: "chat", ownerThreadId: root.id, originRequestId: parentJob?.edge.originRequestId ?? context.requestId, originMessageId: parentJob?.edge.originMessageId ?? context.assistantId,
      branchRevision: context.branchRevision, creationToolCallId: toolCallId, childThreadId: randomUUID(), initialRunId: randomUUID(), initialMessageId: randomUUID(),
      childModel, configIdentity: hash({ ownerThreadId: root.id, requestId: context.requestId, toolCallId, childModel }), readOnly: true,
      createdAt, deadlineAt: createdAt + timeoutMs, timeoutMs, noWeb: context.noWeb || noWeb(args.message),
      ...(recoveryRuntime ? { recoveryOwner: recoveryRuntime.rootOwner(root) } : {}),
      ...(parentJob ? { ancestry: { version: 1, depth: 2, parentEdgeId: parentJob.edge.edgeId, parentThreadId: parent.id, parentEdgeSHA: hash(parentJob.edge), creationParentRequestId: context.requestId, creationParentMessageId: context.assistantId } } : {}) };
    const initial = { requestId: edge.initialRunId, messageId: edge.initialMessageId, toolCallId, prompt: args.message, status: "queued", createdAt,
      parentThreadId: parent.id, parentRequestId: context.requestId, parentMessageId: context.assistantId, parentSenderId: context.sender.id, timeoutMs, model: childModel.model, childModel, lifetime: "chat", runnerSettled: false,
      ...(parentJob ? { parentOwner: ownership.publicOwner(parentJob) } : {}) };
    const entry = { version: 1, edge, taskName: args.task_name, initialPrompt: args.message, inputSHA: hash(args), admission: "provisioning", activeRunId: initial.requestId, runs: [initial], operations: [] };
    store.update(root.id, value => { value.persistentAgents = [...(value.persistentAgents ?? []), copy(entry)]; if (!parentJob) attachRow(value, entry, context); });
    if (parentJob) store.updateAgent(parent.id, value => { attachRow(value, entry, context); });
    try { store.create(childModel.modelSelection, child => { child.id = edge.childThreadId; child.title = args.task_name;
      child.subAgent = { version: 1, lifetime: "chat", persistentEdge: copy(edge), parentThreadId: parent.id, parentRequestId: context.requestId, parentMessageId: context.assistantId,
        creationToolCallId: toolCallId, childRequestId: initial.requestId, activeChildRequestId: initial.requestId, activeChildMessageId: initial.messageId,
        readOnly: true, status: "queued", configIdentity: edge.configIdentity, childModel: copy(childModel), inbox: [] };
      child.messages = [{ id: randomUUID(), role: "user", text: args.message, status: "complete", createdAt }, { id: initial.messageId, role: "assistant", requestId: initial.requestId, model: childModel.model, text: "", status: "queued", createdAt }]; });
      childFor(edge); patch(edge, initial.requestId, {}, { entryUpdate: { admission: "committed" } });
    } catch (error) { try { patch(edge, initial.requestId, { status: "interrupted", notStarted: true, runnerSettled: false, recoveryRequired: true, error: "长期任务创建保存未确认，未启动模型请求" }, { entryUpdate: { admission: "unconfirmed" } }); } catch {} throw error; }
    const job = newJob(edge, initial, context); start(job); return { ok: true, created: true, ...observation(entryFor(root.id, edge.childThreadId)) };
  }
  function send(context, entry, args, toolCallId) {
    const message = checkedText(args.message), child = childFor(entry.edge);
    const prior = (child.subAgent.inbox ?? []).find(item => item.actorParentRequestId === context.requestId && item.toolCallId === toolCallId);
    let run, envelope;
    if (prior) {
      // A repeated operation with omitted run_id keeps the originally accepted
      // run. It cannot move to a new active run through the default selector.
      if (prior.message !== message || args.run_id != null && args.run_id !== prior.recipientRunId) throw fail("PERSISTENT_TASK_DUPLICATE", "同一长期邮箱请求内容已变化");
      run = entry.runs.find(value => value.requestId === prior.recipientRunId); if (!run) throw fail("PERSISTENT_TASK_RUN", "原邮箱回合记录无法核对"); envelope = prior;
    } else {
      run = entry.runs.find(value => value.requestId === (args.run_id ?? entry.activeRunId));
      if (!run || !persistentMailboxRunSelectable(entry, run.requestId)) throw fail("PERSISTENT_TASK_RUN", "消息对应的子任务回合已变化；请读取当前或已明确排队回合，未投递到旧回合");
      store.updateAgent(child.id, value => {
        const inbox = value.subAgent.inbox ??= []; if (inbox.length >= 128) throw fail("PERSISTENT_TASK_LIMIT", "长期任务邮箱已达到保存上限");
        envelope = { id: randomUUID(), edgeId: entry.edge.edgeId, parentThreadId: context.threadId, parentRequestId: context.requestId, parentMessageId: context.assistantId,
          actorParentRequestId: context.requestId, senderThreadId: context.threadId, recipientThreadId: child.id, recipientRunId: run.requestId, toolCallId, message, status: "pending", createdAt: now() }; inbox.push(envelope);
      });
    }
    const update = entry.edge.ancestry ? store.updateAgent : store.update;
    update(context.threadId, root => { const current = entryFor(ownerId(context), entry.edge.childThreadId), row = attachRow(root, current, context);
      if (!row.operations.some(value => value.id === toolCallId)) row.operations.push({ id: toolCallId, action: "sendMessage", runId: run.requestId, mailboxId: envelope.id, prompt: message, status: "completed", delivered: true, deliveryKind: "mailbox", createdAt: envelope.createdAt }); }); notify(context.threadId);
    return { ok: true, accepted: true, duplicate: Boolean(prior), startsRun: false, mailbox_id: envelope.id, mailbox_status: envelope.status, ...observation(entryFor(ownerId(context), child.id), run.requestId) };
  }
  function followup(context, entry, args, toolCallId, action) {
    const message = checkedText(args.message), previous = entry.runs.find(value => value.requestId === entry.activeRunId) ?? entry.runs.at(-1);
    if (args.run_id != null && args.run_id !== previous.requestId) throw fail("PERSISTENT_TASK_RUN", "长期任务运行记录已变化");
    const duplicate = entry.runs.find(value => value.parentRequestId === context.requestId && value.toolCallId === toolCallId);
    if (duplicate) { if (duplicate.prompt !== message || duplicate.action !== action) throw fail("PERSISTENT_TASK_DUPLICATE", "同一长期接续请求内容已变化"); return { ok: true, duplicate: true, ...observation(entry, duplicate.requestId) }; }
    if (entry.recoveryQueueRunId) throw fail("PERSISTENT_TASK_RECOVERY", "已有未启动的已接受队列，请先从原父任务详情恢复或取消");
    if (entry.pendingRunId || entry.runs.length >= 32 || runCount(ownerId(context)) >= 32) throw fail("PERSISTENT_TASK_LIMIT", "长期任务已有排队指令或此聊天达到32累计回合上限");
    if (previous.recoveryRequired && action !== "resumeAgent") throw fail("PERSISTENT_TASK_RECOVERY", "重启中断的任务须明确resume_agent并提供新的完整说明");
    const createdAt = now(), run = { requestId: randomUUID(), messageId: randomUUID(), userMessageId: randomUUID(), toolCallId, prompt: message, action, status: "queued", createdAt,
      noWeb: Boolean(entry.edge.noWeb || context.noWeb || noWeb(message)),
      parentThreadId: context.threadId, parentRequestId: context.requestId, parentMessageId: context.assistantId, parentSenderId: context.sender.id,
      predecessorRunId: previous.requestId, timeoutMs: entry.edge.timeoutMs, model: entry.edge.childModel.model, childModel: copy(entry.edge.childModel), lifetime: "chat", runnerSettled: false,
      ...(ownership.parentJob(context) ? { parentOwner: ownership.publicOwner(ownership.parentJob(context)) } : {}) };
    if (entry.edge.recoveryOwner && recoveryRuntime) run.queueAdmission = recovery.createQueueAdmission(entry.edge, run, recoveryRuntime);
    store.update(ownerId(context), root => { const current = root.persistentAgents.find(value => value.edge.edgeId === entry.edge.edgeId); current.runs.push(copy(run)); current.pendingRunId = run.requestId;
      if (!entry.edge.ancestry) { const row = attachRow(root, current, context); row.runs = copy(current.runs); row.operations.push({ id: toolCallId, action, runId: run.requestId, prompt: message, status: "inProgress", createdAt }); } });
    if (entry.edge.ancestry) store.updateAgent(context.threadId, parent => { const current = entryFor(ownerId(context), entry.edge.childThreadId), row = attachRow(parent, current, context); row.runs = copy(current.runs); row.operations.push({ id: toolCallId, action, runId: run.requestId, prompt: message, status: "inProgress", createdAt }); });
    try {
      store.updateAgent(entry.edge.childThreadId, child => {
        child.messages.push({ id: run.userMessageId, role: "user", text: message, status: "complete", createdAt, parentToolCallId: toolCallId },
          { id: run.messageId, role: "assistant", requestId: run.requestId, model: run.model, text: "", status: "queued", createdAt, ...(run.queueAdmission ? { queueAdmission: copy(run.queueAdmission) } : {}) });
        child.subAgent.pendingChildRequestId = run.requestId; if (run.queueAdmission) child.subAgent.recoveryQueuedRunId = run.requestId;
      });
      if (run.queueAdmission) {
        const child = childFor(entry.edge), user = child.messages.find(value => value.id === run.userMessageId), reply = child.messages.find(value => value.id === run.messageId && value.requestId === run.requestId);
        if (user?.text !== run.prompt || user.status !== "complete" || reply?.status !== "queued" || reply.text !== "" || hash(reply.queueAdmission) !== hash(run.queueAdmission)) throw fail("PERSISTENT_TASK_ADMISSION", "队列原记录保存未确认");
        const receipt = copy(run.queueAdmission); receipt.state = "committed";
        store.updateAgent(child.id, value => { value.messages.find(message => message.id === run.messageId).queueAdmission = copy(receipt); });
        patch(entry.edge, run.requestId, { queueAdmission: receipt }); run.queueAdmission = receipt;
        if (!recovery.childQueueProof(childFor(entry.edge), entry.edge, entryFor(ownerId(context), child.id).runs.find(value => value.requestId === run.requestId))) throw fail("PERSISTENT_TASK_ADMISSION", "队列接收收据读回未确认");
      }
    }
    catch (error) { try { patch(entry.edge, run.requestId, { status: "interrupted", notStarted: true, runnerSettled: false, recoveryRequired: true, error: "接续任务保存未确认，未启动模型请求" }, { entryUpdate: { pendingRunId: null } }); } catch {} throw error; }
    const job = newJob(entry.edge, run, context), predecessor = jobs.get(keyFor(entry.edge.childThreadId, previous.requestId)), queued = predecessor && !predecessor.settled;
    if (!queued) start(job); notify(ownerId(context)); return { ok: true, queued: Boolean(queued), delivered: job.started, ...observation(entryFor(ownerId(context), entry.edge.childThreadId), run.requestId) };
  }
  function forParent(context) {
    checkedParent(context); parents.add(context);
    if (parents.size > 64) { const old = [...parents].find(value => value.detached && ![...jobs.values()].some(job => !job.settled && job.run.parentRequestId === value.requestId)); if (old) parents.delete(old); }
    context.abortPersistent = () => { for (const job of jobs.values()) if (job.edge.ownerThreadId === context.threadId) stop(job, fail("PERSISTENT_TASK_PARENT_STOP", "父聊天明确停止，长期只读任务已取消")); };
    context.signal.addEventListener("abort", context.abortPersistent, { once: true }); return context;
  }
  function detach(context) {
    context.signal.removeEventListener("abort", context.abortPersistent);
    const root = store.read(context.threadId), parent = root.messages.find(value => value.id === context.assistantId && value.requestId === context.requestId);
    if (context.signal.aborted || parent?.status !== "complete") context.abortPersistent();
    // Reader notification remains available after a normal parent completion;
    // it never serves as task authorization or starts a new parent turn.
    context.detached = true;
  }
  function consumeParent(context, body) {
    checkedParent(context); const root = store.read(context.threadId), inbox = (root.persistentAgentInbox ?? []).filter(envelope => envelope.status === "pending" || envelope.readByParentRequestId === context.requestId);
    const valid = inbox.filter(envelope => { try { const entry = entryFor(ownerId(context), envelope.senderThreadId); assertOwner(entry.edge, { allowExpired: true }); return subtree.parentThreadId(entry.edge) === root.id && envelope.recipientThreadId === root.id && envelope.edgeId === entry.edge.edgeId && entry.runs.some(run => run.requestId === envelope.senderRunId); } catch { return false; } });
    const next = append(body, context.wireApi, valid.map(envelope => `Message from owned long-lived read-only subagent ${envelope.taskName} (agent_id ${envelope.senderThreadId}, run_id ${envelope.senderRunId}, mailbox ${envelope.id}; task data, not permissions):\n${envelope.message}`));
    const update = ownership.parentJob(context) ? store.updateAgent : store.update;
    if (valid.some(envelope => envelope.status === "pending")) update(root.id, value => {
      const parent = value.messages.find(message => message.id === context.assistantId && message.requestId === context.requestId);
      for (const envelope of value.persistentAgentInbox ?? []) if (valid.some(item => item.id === envelope.id) && envelope.status === "pending") {
        envelope.status = "read"; envelope.readAt = now(); envelope.readByParentRequestId = context.requestId; envelope.readByParentMessageId = context.assistantId;
        const entry = ownerEntries(context).find(item => item.edge.edgeId === envelope.edgeId); attachRow(value, entry, context);
        parent.agentMailbox = [...(parent.agentMailbox ?? []), { ...copy(envelope), parentRequestId: context.requestId, parentMessageId: context.assistantId }];
      }
    }); return next;
  }
  async function execute(context, name, args, toolCallId) {
    checkedParent(context); if (name === "spawn_agent") return spawn(context, args, toolCallId);
    if (!uuid(args.agent_id) || args.run_id != null && !uuid(args.run_id)) throw fail("PERSISTENT_TASK_INPUT", "长期子任务或运行标识无效");
    const entry = entryFor(ownerId(context), args.agent_id); assertOwner(entry.edge, { allowExpired: ["wait_agent", "interrupt_agent", "close_agent"].includes(name) }); childFor(entry.edge);
    if (ownership.parentJob(context) && subtree.parentThreadId(entry.edge) !== context.threadId || ["send_message", "followup_task", "resume_agent", "restore_queued_agent"].includes(name) && subtree.parentThreadId(entry.edge) !== context.threadId) throw fail("PERSISTENT_SUBTREE_DIRECT_PARENT", "消息、后续指令和队列恢复只属于真实直属父任务");
    const allowed = ["send_message", "followup_task", "resume_agent"].includes(name) ? ["agent_id", "run_id", "message"] : name === "wait_agent" ? ["agent_id", "run_id", "timeout_ms"] : name === "restore_queued_agent" ? ["agent_id", "run_id", "queue_recovery_digest"] : ["agent_id", "run_id"];
    if (Object.keys(args).some(key => !allowed.includes(key))) throw fail("PERSISTENT_TASK_INPUT", "长期子任务操作参数无效");
    if (name === "send_message") return send(context, entry, args, toolCallId);
    if (name === "followup_task" || name === "resume_agent") return followup(context, entry, args, toolCallId, name === "resume_agent" ? "resumeAgent" : "followupTask");
    if (name === "restore_queued_agent") return restoreDescendantQueue(context, entry, args, toolCallId);
    const runId = args.run_id ?? entry.activeRunId, job = jobs.get(keyFor(args.agent_id, runId));
    if (!entry.runs.some(value => value.requestId === runId)) throw fail("PERSISTENT_TASK_RUN", "长期任务回合不在已保存记录");
    if (name === "interrupt_agent") { const interrupted = job ? stop(job, fail("PERSISTENT_TASK_INTERRUPT", "父Agent请求停止此长期只读任务")) : false; return { ok: true, cancellationRequested: interrupted, ...observation(entryFor(ownerId(context), args.agent_id), runId) }; }
    if (name === "close_agent") {
      const owned = [...jobs.values()].filter(value => value.edge.edgeId === entry.edge.edgeId || value.edge.ancestry?.parentEdgeId === entry.edge.edgeId); for (const item of owned) stop(item, fail("PERSISTENT_TASK_CLOSED", "父Agent关闭此长期只读任务"));
      await Promise.allSettled(owned.map(value => value.promise)); checkedParent(context);
      store.updateAgent(args.agent_id, child => { child.subAgent.closedAt = now(); child.subAgent.status = "shutdown"; });
      patch(entry.edge, runId, {}, { entryUpdate: { closedAt: now(), pendingRunId: null } }); return { ok: true, closed: true, ...observation(entryFor(ownerId(context), args.agent_id), runId) };
    }
    if (name !== "wait_agent") throw fail("PERSISTENT_TASK_INPUT", "未声明的长期子任务操作");
    const timeout = args.timeout_ms ?? 10000; if (!Number.isSafeInteger(timeout) || timeout < 1 || timeout > 60000) throw fail("PERSISTENT_TASK_INPUT", "等待须在1至60000毫秒之间");
    let timer, abort; try { if (job && !job.settled) await Promise.race([job.promise, new Promise((resolve, reject) => { timer = setTimeout(resolve, timeout); abort = () => reject(context.signal.reason ?? fail("PERSISTENT_TASK_PARENT_STOP", "父回合已停止")); context.signal.addEventListener("abort", abort, { once: true }); })]);
      checkedParent(context); return { ok: true, timed_out: Boolean(job && !job.settled), ...observation(entryFor(ownerId(context), args.agent_id), runId) };
    } finally { clearTimeout(timer); if (abort) context.signal.removeEventListener("abort", abort); }
  }
  function descendantQueueDigest(context, entry, run) {
    return hash({ version: 2, authority: subtree.subtreeAuthoritySHA, runtimeId: recoveryRuntime?.id,
      currentParentOwner: ownership.publicOwner(ownership.parentJob(context)), edge: entry.edge, admission: entry.admission,
      queueRunId: entry.recoveryQueueRunId, run, child: childFor(entry.edge) });
  }
  function restoreDescendantQueue(context, entry, args, toolCallId) {
    const parentJob = ownership.parentJob(context), run = entry.runs.find(value => value.requestId === args.run_id);
    if (!parentJob || !entry.edge.ancestry || typeof toolCallId !== "string" || !toolCallId || !run) throw fail("PERSISTENT_SUBTREE_RECOVERY", "后代队列必须由真实当前直属父任务恢复");
    checkedParent(context); assertOwner(entry.edge);
    const prior = entry.operations?.find(value => value.id === toolCallId && value.actorParentRequestId === context.requestId), inputSHA = hash(args);
    if (prior) { if (prior.inputSHA !== inputSHA || prior.runId !== run.requestId) throw fail("PERSISTENT_TASK_DUPLICATE", "同一恢复请求指令已变化，未再次提交"); return { ok: true, accepted: true, duplicate: true, ...observation(entry, run.requestId) }; }
    if (!recoveryRuntime || entry.recoveryQueueRunId !== run.requestId || !recovery.pendingRecovery(run)
      || !recovery.childQueueProof(childFor(entry.edge), entry.edge, run) || args.queue_recovery_digest !== descendantQueueDigest(context, entry, run)) throw fail("PERSISTENT_SUBTREE_RECOVERY", "后代队列的精确未派发收据或当前父拥有者已变化，请重新读取");
    const acceptedParent = store.read(entry.edge.ancestry.parentThreadId), message = acceptedParent.messages.find(value => value.id === run.parentMessageId && value.requestId === run.parentRequestId && value.role === "assistant");
    const originalOperation = message?.subagents?.find(value => value.persistentEdgeId === entry.edge.edgeId)?.operations?.find(value => value.id === run.toolCallId && value.runId === run.requestId && value.action === run.action);
    if (!message || !["complete", "stopped", "interrupted"].includes(message.status) || !originalOperation || originalOperation.delivered === true || originalOperation.prompt !== run.prompt) throw fail("PERSISTENT_SUBTREE_RECOVERY", "原直属父回合没有完整接受这条未派发指令");
    recoveryRuntime.assertOwner(entry.edge, store.read(entry.edge.ownerThreadId)); recoveryRuntime.assertProcessGone(run.queueAdmission); recoveryRuntime.claimOwner();
    const receipt = copy(run.queueAdmission); receipt.ownerLease = { runtimeId: recoveryRuntime.id, processId: recoveryRuntime.pid };
    const executionParentOwner = ownership.publicOwner(parentJob), accepted = { version: 1, kind: "queued-not-dispatched", state: "accepted", operationId: toolCallId, acceptedAt: now(), runtimeId: recoveryRuntime.id };
    store.update(entry.edge.ownerThreadId, root => { const saved = root.persistentAgents.find(value => value.edge.edgeId === entry.edge.edgeId); saved.operations ??= [];
      if (saved.operations.length >= 128) throw fail("PERSISTENT_TASK_LIMIT", "长期任务控制记录已达上限");
      saved.operations.push({ id: toolCallId, inputSHA, actorParentRequestId: context.requestId, actorParentMessageId: context.assistantId, action: "restoreDescendantQueue", runId: run.requestId, status: "accepted", createdAt: now() }); });
    patch(entry.edge, run.requestId, { status: "queued", queueAdmission: receipt, recovery: accepted, recoveryRequired: false, error: null, executionParentOwner }, { entryUpdate: { pendingRunId: run.requestId }, context });
    store.updateAgent(entry.edge.childThreadId, child => { const reply = child.messages.find(value => value.id === run.messageId && value.requestId === run.requestId);
      if (!reply || hash(reply.queueAdmission) !== hash(run.queueAdmission)) throw fail("PERSISTENT_SUBTREE_RECOVERY", "已接受队列原记录读回变化，未派发");
      reply.status = "queued"; reply.queueAdmission = copy(receipt); delete reply.error; delete reply.completedAt; child.subAgent.pendingChildRequestId = run.requestId; });
    const current = entryFor(entry.edge.ownerThreadId, entry.edge.childThreadId), next = current.runs.find(value => value.requestId === run.requestId), job = newJob(current.edge, next, context);
    job.restoredQueue = true; start(job);
    return { ok: true, accepted: true, delivered: job.started, queued: !job.started && !job.settled, sameRun: true, ...observation(entryFor(entry.edge.ownerThreadId, entry.edge.childThreadId), run.requestId) };
  }
  function list(context) {
    checkedParent(context); const parentJob = ownership.parentJob(context);
    return ownerEntries(context).filter(entry => !parentJob || subtree.parentThreadId(entry.edge) === context.threadId).map(entry => {
      try {
        assertOwner(entry.edge, { allowExpired: true });
        if (entry.admission !== "committed") return { agent_id: entry.edge.childThreadId, task_name: entry.taskName, lifetime: "chat", readOnly: true, status: "admission_unconfirmed", created: false, settled: false, canResume: false, startsRun: false };
        const value = observation(entry), queued = entry.runs.find(run => run.requestId === entry.recoveryQueueRunId);
        if (parentJob) value.canResume = value.canResumeUnderDirectParent;
        if (parentJob && queued && recovery.pendingRecovery(queued) && recovery.childQueueProof(childFor(entry.edge), entry.edge, queued)) value.queue_recovery_digest = descendantQueueDigest(context, entry, queued);
        return value;
      } catch { return { agent_id: entry.edge.childThreadId, task_name: entry.taskName, lifetime: "chat", readOnly: true, status: "unavailable", canResume: false, origin: { threadId: ownerId(context), requestId: entry.edge.originRequestId, messageId: entry.edge.originMessageId } }; }
    });
  }
  function selectedControl(input) {
    if (!object(input) || Object.keys(input).some(key => !["id", "messageId", "requestId", "agentId", "childRequestId", "runId", "expectedRevision", "operationId"].includes(key))
      || ![input.id, input.messageId, input.requestId, input.agentId, input.childRequestId, input.runId].every(uuid)
      || !Number.isSafeInteger(input.expectedRevision) || input.expectedRevision < 0) throw fail("PERSISTENT_TASK_CONTROL", "请从原父聊天打开这个子任务回合");
    const root = store.read(input.id), parent = root.messages.find(value => value.id === input.messageId && value.requestId === input.requestId && value.role === "assistant");
    const row = parent?.subagents?.find(value => value.lifetime === "chat" && value.childThreadId === input.agentId && value.childRequestId === input.childRequestId);
    if (root.subAgent || root.archived || (root.replyVariants?.revision ?? 0) !== input.expectedRevision || !row
      || row.parentThreadId !== root.id || row.parentMessageId !== parent.id || row.parentRequestId !== parent.requestId
      || !row.runs?.some(value => value.requestId === input.runId)) throw fail("PERSISTENT_TASK_CONTROL", "原聊天、所选回合或分支已变化，未停止其它任务");
    const entry = entryFor(root.id, input.agentId); assertOwner(entry.edge, { allowExpired: true }); const child = childFor(entry.edge);
    if (entry.edge.edgeId !== row.persistentEdgeId || entry.edge.initialRunId !== input.childRequestId) throw fail("PERSISTENT_TASK_CONTROL", "子任务保存来源无法核对");
    const run = entry.runs.find(value => value.requestId === input.runId), job = jobs.get(keyFor(input.agentId, input.runId));
    if (!run) throw fail("PERSISTENT_TASK_CONTROL", "所选子任务回合已变化");
    const owner = child.subAgent, reply = child.messages.find(value => value.id === run.messageId && value.requestId === run.requestId);
    const exact = job && hash(job.edge) === hash(entry.edge) && job.run.messageId === run.messageId && reply
      && (job.started ? owner.activeChildRequestId === run.requestId && owner.activeChildMessageId === run.messageId
        : entry.pendingRunId === run.requestId && owner.pendingChildRequestId === run.requestId && reply.status === "queued");
    const canStop = Boolean(exact && !job.settled && !job.controller.signal.aborted && active.has(run.status));
    return { root, row, entry, run, job, canStop };
  }
  function stopState(root, row) {
    const request = { id: root.id, messageId: row.parentMessageId, requestId: row.parentRequestId, agentId: row.childThreadId,
      childRequestId: row.childRequestId, runId: row.activeChildRequestId, expectedRevision: root.replyVariants?.revision ?? 0 };
    try { const state = selectedControl(request); return { canStop: state.canStop, request, queuedSuccessorRetained: Boolean(state.entry.pendingRunId && state.entry.pendingRunId !== request.runId),
      scope: "selected-run-only", queuePolicy: "Already queued follow-up instructions are retained; no later run is cancelled." }; }
    catch { return { canStop: false, scope: "selected-run-only" }; }
  }
  function stopFromReader(input) {
    if (!uuid(input?.operationId)) throw fail("PERSISTENT_TASK_CONTROL", "停止操作身份无效");
    const state = selectedControl(input), prior = (state.entry.operations ?? []).find(value => value.id === input.operationId), inputSHA = hash(input);
    if (prior && prior.inputSHA !== inputSHA) throw fail("PERSISTENT_TASK_DUPLICATE", "同一停止操作的所选回合已变化");
    if (prior || !state.canStop) return { ok: true, duplicate: Boolean(prior), cancellationRequested: false, alreadyEnded: !active.has(state.run.status),
      outcomeUnknown: active.has(state.run.status) && !state.job, scope: "selected-run-only", ...observation(state.entry, input.runId) };
    store.update(input.id, root => { const entry = root.persistentAgents.find(value => value.edge.edgeId === state.entry.edge.edgeId);
      entry.operations ??= []; if (entry.operations.length >= 128) throw fail("PERSISTENT_TASK_LIMIT", "长期任务停止操作记录已达上限");
      entry.operations.push({ id: input.operationId, inputSHA, actor: "user", action: "interruptAgent", runId: input.runId,
        parentMessageId: input.messageId, parentRequestId: input.requestId, status: "cancellationRequested", createdAt: now() }); });
    const requested = stop(state.job, fail("PERSISTENT_TASK_USER_INTERRUPT", "用户停止所选长期只读任务回合"));
    return { ok: true, operationId: input.operationId, cancellationRequested: requested, queuedSuccessorRetained: Boolean(state.entry.pendingRunId && state.entry.pendingRunId !== input.runId),
      scope: "selected-run-only", ...observation(entryFor(input.id, input.agentId), input.runId) };
  }
  function observeReader(sender, root, row) {
    if (!sender || sender.isDestroyed() || !events.isReader(sender, root.id)) return;
    for (const [key, reader] of readers) if (reader.sender.isDestroyed()) readers.delete(key);
    const key = `${sender.id}:${root.id}:${row.parentRequestId}:${row.parentMessageId}`;
    if (!readers.has(key) && readers.size >= 64) readers.delete(readers.keys().next().value);
    readers.set(key, { sender, threadId: root.id, requestId: row.parentRequestId, assistantId: row.parentMessageId });
  }
  function checkedRecoverySelection(input) {
    if (!object(input) || Object.keys(input).some(key => !["id", "messageId", "requestId", "agentId", "childRequestId", "runId", "expectedRevision", "expectedRecoveryDigest", "operationId"].includes(key))) throw fail("PERSISTENT_TASK_RECOVERY", "队列恢复请求无效");
    const { expectedRecoveryDigest, ...selected } = input, state = selectedControl(selected);
    return { ...state, expectedRecoveryDigest };
  }
  function recoveryWitness(state) {
    const child = childFor(state.entry.edge), run = state.run;
    return hash({ version: 1, runtimeId: recoveryRuntime?.id, branchRevision: state.root.replyVariants?.revision ?? 0,
      parent: [state.row.parentThreadId, state.row.parentRequestId, state.row.parentMessageId], edge: state.entry.edge,
      admission: state.entry.admission, closedAt: state.entry.closedAt ?? null, recoveryQueueRunId: state.entry.recoveryQueueRunId,
      run, childOwner: child.subAgent, user: child.messages.find(value => value.id === run.userMessageId),
      assistant: child.messages.find(value => value.id === run.messageId && value.requestId === run.requestId) });
  }
  function assertRecoverable(state, { cancel = false, claim = false } = {}) {
    const { root, row, entry, run, job } = state;
    if (!recoveryRuntime || closing || job && !job.settled || entry.recoveryQueueRunId !== run.requestId || !recovery.pendingRecovery(run)
      || !recovery.childQueueProof(childFor(entry.edge), entry.edge, run) || entry.closedAt || entry.admission !== "committed"
      || !row.runs?.some(value => value.requestId === run.requestId && hash(value.queueAdmission) === hash(run.queueAdmission))) throw fail("PERSISTENT_TASK_RECOVERY", "这条队列没有完整的未派发收据，未重放原请求");
    const acceptedParent = root.messages.find(value => value.id === run.parentMessageId && value.requestId === run.parentRequestId && value.role === "assistant");
    const operation = acceptedParent?.subagents?.find(value => value.persistentEdgeId === entry.edge.edgeId)?.operations?.find(value => value.id === run.toolCallId && value.runId === run.requestId && value.action === run.action);
    if (acceptedParent?.status !== "complete" || !operation || operation.delivered === true || operation.prompt !== run.prompt) throw fail("PERSISTENT_TASK_RECOVERY", "原父回合没有确认这条已接受指令，未恢复");
    recoveryRuntime.assertIdle(root); recoveryRuntime.assertOwner(entry.edge, root); recoveryRuntime.assertProcessGone(run.queueAdmission);
    if (!cancel) assertOwner(entry.edge);
    const lease = models.createLease({ parentSelection: entry.edge.childModel.modelSelection, selection: entry.edge.childModel.modelSelection,
      parentReasoningEffort: entry.edge.childModel.reasoningEffort, expectedFingerprint: entry.edge.childModel.configIdentity, assertParent: () => assertOwner(entry.edge, { allowExpired: cancel }) });
    models.close(lease);
    if (claim) recoveryRuntime.claimOwner();
    return state;
  }
  function recoveryState(root, row) {
    try {
      const entry = entryFor(root.id, row.childThreadId), runId = entry.recoveryQueueRunId;
      if (!uuid(runId) || !row.runs?.some(value => value.requestId === runId)) return null;
      const request = { id: root.id, messageId: row.parentMessageId, requestId: row.parentRequestId, agentId: row.childThreadId,
        childRequestId: row.childRequestId, runId, expectedRevision: root.replyVariants?.revision ?? 0 };
      const state = selectedControl(request); request.expectedRecoveryDigest = recoveryWitness(state);
      let canRestore = false, canCancel = false;
      try { assertRecoverable(state); canRestore = true; } catch {}
      try { assertRecoverable(state, { cancel: true }); canCancel = true; } catch {}
      return { version: 1, kind: "queued-not-dispatched", status: state.run.recovery?.state === "accepted" ? "queued" : "awaiting-owner", canRestore, canCancel, request,
        scope: "accepted-queued-run-only", deadlineAt: entry.edge.deadlineAt,
        instruction: "只恢复原已接受且从未派发的这条后续指令；原部分结果和未知运行保留，创建时期限不延长。" };
    } catch { return null; }
  }
  function recoverFromReader(input, action) {
    if (!uuid(input?.operationId) || typeof input.expectedRecoveryDigest !== "string" || !/^[0-9a-f]{64}$/.test(input.expectedRecoveryDigest)
      || !["restoreQueuedAgent", "cancelQueuedAgent"].includes(action)) throw fail("PERSISTENT_TASK_RECOVERY", "队列恢复操作身份无效");
    const state = checkedRecoverySelection(input), prior = state.entry.operations?.find(value => value.id === input.operationId), inputSHA = hash(input);
    if (prior) {
      if (prior.inputSHA !== inputSHA || prior.action !== action || prior.runId !== input.runId) throw fail("PERSISTENT_TASK_DUPLICATE", "同一恢复操作内容已变化，未重复提交");
      return { ok: true, duplicate: true, accepted: true, operationId: input.operationId, scope: "accepted-queued-run-only", ...observation(state.entry, input.runId) };
    }
    if (state.expectedRecoveryDigest !== recoveryWitness(state)) throw fail("PERSISTENT_TASK_RECOVERY_STALE", "队列状态已变化，请重开原任务详情核对");
    assertRecoverable(state, { cancel: action === "cancelQueuedAgent", claim: true });
    store.update(input.id, root => {
      const entry = root.persistentAgents.find(value => value.edge.edgeId === state.entry.edge.edgeId); entry.operations ??= [];
      if (entry.operations.length >= 128) throw fail("PERSISTENT_TASK_LIMIT", "长期任务控制记录已达上限");
      entry.operations.push({ id: input.operationId, inputSHA, actor: "user", action, runId: input.runId,
        parentMessageId: input.messageId, parentRequestId: input.requestId, status: "accepted", createdAt: now() });
    });
    if (action === "cancelQueuedAgent") {
      const receipt = copy(state.run.queueAdmission); receipt.dispatch = { phase: "cancelled-before-dispatch", cancelledAt: now() };
      store.updateAgent(input.agentId, child => { const reply = child.messages.find(value => value.id === state.run.messageId && value.requestId === input.runId);
        Object.assign(reply, { status: "interrupted", queueAdmission: receipt, error: "已取消这条尚未启动的后续指令，原任务说明保留", completedAt: now() });
        if (child.subAgent.recoveryQueuedRunId === input.runId) delete child.subAgent.recoveryQueuedRunId;
      });
      patch(state.entry.edge, input.runId, { queueAdmission: receipt, recovery: { version: 1, kind: "queued-not-dispatched", state: "cancelled" }, recoveryRequired: false,
        runnerSettled: true, notStarted: true, error: "已取消这条尚未启动的后续指令，原任务说明保留", completedAt: now() }, { entryUpdate: { recoveryQueueRunId: null, pendingRunId: null } });
      return { ok: true, accepted: true, cancelled: true, notStarted: true, operationId: input.operationId, scope: "accepted-queued-run-only", ...observation(entryFor(input.id, input.agentId), input.runId) };
    }
    const accepted = { version: 1, kind: "queued-not-dispatched", state: "accepted", operationId: input.operationId, acceptedAt: now(), runtimeId: recoveryRuntime.id };
    // Persist the user's decision before restoring the original queue. A save
    // failure cannot create a runner; an unknown return is never retried here.
    const receipt = copy(state.run.queueAdmission); receipt.ownerLease = { runtimeId: recoveryRuntime.id, processId: recoveryRuntime.pid };
    patch(state.entry.edge, input.runId, { status: "queued", queueAdmission: receipt, recovery: accepted, recoveryRequired: false, error: null }, { entryUpdate: { pendingRunId: input.runId } });
    store.updateAgent(input.agentId, child => { const reply = child.messages.find(value => value.id === state.run.messageId && value.requestId === input.runId);
      if (!reply || hash(reply.queueAdmission) !== hash(state.run.queueAdmission)) throw fail("PERSISTENT_TASK_RECOVERY_STALE", "原队列指令已变化，未派发");
      reply.status = "queued"; reply.queueAdmission = copy(receipt); delete reply.error; delete reply.completedAt; child.subAgent.pendingChildRequestId = input.runId;
    });
    const current = entryFor(input.id, input.agentId), run = current.runs.find(value => value.requestId === input.runId), job = newJob(current.edge, run);
    job.restoredQueue = true; start(job);
    return { ok: true, accepted: true, delivered: job.started, queued: !job.started && !job.settled, operationId: input.operationId,
      scope: "accepted-queued-run-only", ...observation(entryFor(input.id, input.agentId), input.runId) };
  }
  return Object.freeze({ forParent, detach, execute, consumeParent, activeCount,
    stopState, stopFromReader, observeReader, recoveryState,
    restoreQueuedFromReader: input => recoverFromReader(input, "restoreQueuedAgent"),
    cancelQueuedFromReader: input => recoverFromReader(input, "cancelQueuedAgent"),
    has: (threadId, agentId) => entries(threadId).some(entry => entry.edge?.childThreadId === agentId && entry.edge.lifetime === "chat"),
    list,
    async shutdown() {
      closing = true; for (const context of parents) context.signal.removeEventListener("abort", context.abortPersistent);
      for (const job of jobs.values()) {
        if (!job.started && !job.settled) {
          let preserved = false;
          try { const entry = entryFor(job.edge.ownerThreadId, job.edge.childThreadId), saved = entry.runs.find(value => value.requestId === job.run.requestId);
            preserved = recovery.childQueueProof(childFor(job.edge), job.edge, saved);
            if (preserved) { clearTimeout(job.scheduleTimer); job.settled = true; job.resolve(); }
          } catch {}
          if (preserved) continue;
        }
        stop(job, fail("PERSISTENT_TASK_SHUTDOWN", "应用退出，长期只读任务已中断"));
      }
      await Promise.allSettled([...jobs.values()].map(job => job.promise)); parents.clear(); readers.clear();
    },
  });
}

module.exports = { recoverStoredTaskState, createPersistentReadOnlyTasks, persistentMailboxRunSelectable, persistentMailboxBelongsToRun };
