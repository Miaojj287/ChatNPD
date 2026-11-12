"use strict";
const { randomUUID } = require("node:crypto");
const object = value => value !== null && typeof value === "object" && !Array.isArray(value);
const uuid = value => typeof value === "string" && /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(value);
const digest = value => typeof value === "string" && /^[a-f0-9]{64}$/.test(value);
const bounded = (value, max) => typeof value === "string" && value.length > 0 && value.length <= max && !/[\0\r\n]/.test(value);
const fail = (code, message) => Object.assign(Error(message), { code });
const terminal = new Set(["completed", "errored", "interrupted", "shutdown"]);
const rootKeys = new Set(["threadId", "requestId", "messageId", "senderId", "branchRevision", "modelIdentity"]);
const childKeys = new Set(["threadId", "requestId", "messageId", "toolCallId", "taskName", "modelIdentity"]);

/** Main-process authority primitive. It owns provisional membership
 * until the caller proves persistence and actual runner settlement. It starts
 * no model/process and exposes no recursive tools or writable permissions. */
function createReadOnlyAgentTree({ readRoot, readMember, assertModel, externalActiveCount = () => 0, maxDepth = 2, maxActive = 2, maxMembers = 4, maxRuns = 32 }) {
  if (![readRoot, readMember, assertModel, externalActiveCount].every(value => typeof value === "function")
    || ![maxDepth, maxActive, maxMembers].every(value => Number.isSafeInteger(value) && value > 0)
    || maxDepth > 2 || maxActive > 2 || maxMembers > 4 || !Number.isSafeInteger(maxRuns) || maxRuns<1 || maxRuns>32) throw TypeError("Read-only tree ownership callbacks and bounded limits are required");
  const owners = new WeakMap();
  function known(token) { const data = owners.get(token); if (!data) throw fail("CHILD_TREE_OWNER", "子任务树所有者无法核对"); return data; }
  function validateInput(value, keys) {
    if (!object(value) || Object.keys(value).some(key => !keys.has(key))
      || ![value.threadId, value.requestId, value.messageId].every(uuid) || !digest(value.modelIdentity)) throw fail("CHILD_TREE_INPUT", "子任务树身份格式无效");
  }
  function matches(proof, value, child = false) {
    const fields = child ? ["threadId", "requestId", "messageId", "rootThreadId", "rootRequestId", "rootMessageId", "rootBranchRevision",
      "parentThreadId", "parentRequestId", "parentMessageId", "creationToolCallId", "depth", "modelIdentity"] : [...rootKeys];
    return object(proof) && fields.every(key => proof[key] === value[key]) && proof.archived === false && proof.role === "assistant"
      && (child ? proof.readOnly === true : proof.destroyed === false && proof.role === "assistant");
  }
  function cancel(data, code) {
    if (data.state === "settled" || data.state === "revoked") return;
    data.state = "revoked";
    try { data.onCancel?.(fail(code, "父任务或子任务树已结束")); } catch { data.cancellationUnconfirmed = true; }
  }
  function revoke(token, code = "CHILD_TREE_REVOKED") {
    const data = known(token), root = data.root ?? data;
    const descendants = [...root.members.values()].filter(member => {
      for (let current = member; current?.parent; current = current.parent) if (current === data || current.parent === data) return true;
      return data === root;
    }).sort((first, second) => second.public.depth - first.public.depth);
    for (const member of descendants) cancel(member, code);
    if (data === root) root.state = "closing"; else cancel(data, code);
    return { revoked: true, pendingSettlement: descendants.filter(member => member.state !== "settled").length };
  }
  function rootCurrent(root) {
    if (root.state !== "open" || root.signal.aborted) throw fail("CHILD_TREE_ENDED", "原父任务树已结束");
    let proof;try{proof=readRoot(root.public);}catch{revoke(root.token,"CHILD_TREE_SOURCE_CHANGED");throw fail("CHILD_TREE_SOURCE_CHANGED","父回合或模型来源已无法读取");}
    if (!matches(proof, root.public) || proof.status !== "streaming") {
      revoke(root.token, "CHILD_TREE_SOURCE_CHANGED"); throw fail("CHILD_TREE_SOURCE_CHANGED", "父回合、窗口或分支已变化");
    }
    try { assertModel(root.public); } catch { revoke(root.token, "CHILD_TREE_MODEL_CHANGED"); throw fail("CHILD_TREE_MODEL_CHANGED", "原父任务模型身份已变化"); }
  }
  function active(token) {
    const data = known(token), root = data.root ?? data; rootCurrent(root);
    for (let current = data; current !== root; current = current.parent) {
      if (!current || current.state !== "active" || current.signal.aborted) throw fail("CHILD_TREE_ENDED", "直接父子任务已结束");
      const proof = readMember(current.public);
      if (!matches(proof, current.public, true) || proof.status !== "running" || proof.messageStatus !== "streaming") {
        revoke(current.token, "CHILD_TREE_SOURCE_CHANGED"); throw fail("CHILD_TREE_SOURCE_CHANGED", "子任务树的真实运行归属已变化");
      }
      try { assertModel(current.public); } catch { revoke(current.token, "CHILD_TREE_MODEL_CHANGED"); throw fail("CHILD_TREE_MODEL_CHANGED", "子任务模型身份已变化"); }
    }
    return data;
  }
  function admission(parentToken,value){const parent=active(parentToken),root=parent.root??parent,depth=parent===root?1:parent.public.depth+1;validateInput(value,childKeys);if(!bounded(value.toolCallId,256)||!bounded(value.taskName,48))throw fail("CHILD_TREE_INPUT","子任务创建来源格式无效");
    const previous=root.members.get(value.threadId);if(depth>maxDepth||!previous&&root.members.size>=maxMembers||root.startedRuns>=maxRuns)throw fail("CHILD_TREE_LIMIT","只读子任务树达到层级、成员或总回合上限");
    const external = externalActiveCount(root.public.threadId);
    if (!Number.isSafeInteger(external) || external < 0) throw fail("CHILD_TREE_OWNER", "其它只读任务运行槽无法核对");
    if(root.activeCount+external>=maxActive)throw fail("CHILD_TREE_BUSY","只读子任务树已满，本次没有排队或创建孙任务");
    if(value.threadId===root.public.threadId||previous&&(previous.state!=="settled"||previous.public.parentThreadId!==parent.public.threadId)||[...root.members.values()].some(member=>member.state!=="settled"&&member.public.parentRequestId===parent.public.requestId&&member.public.creationToolCallId===value.toolCallId))throw fail("CHILD_TREE_DUPLICATE","子任务身份或创建请求已存在，不会重复创建");
    return{parent,root,depth};}
  return Object.freeze({
    beginRoot(value, signal) {
      validateInput(value, rootKeys);
      if (!Number.isSafeInteger(value.senderId) || !Number.isSafeInteger(value.branchRevision) || value.branchRevision < 0
        || typeof signal?.addEventListener !== "function" || signal.aborted) throw fail("CHILD_TREE_INPUT", "父任务窗口或取消信号无效");
      const token = Object.freeze({ public: Object.freeze({ ...value, version: 1, policy: "read-only-descendants" }) });
      const root = { token, public: token.public, signal, state: "open", members: new Map(), activeCount: 0, startedRuns:0 };
      owners.set(token, root); rootCurrent(root);
      root.abort = () => { revoke(token, "CHILD_TREE_PARENT_STOPPED"); };
      signal.addEventListener("abort", root.abort, { once: true }); if (signal.aborted) root.abort(); return token;
    },
    beginChild(parentToken, value, { signal, onCancel, commit }) {
      const {parent,root,depth}=admission(parentToken,value);
      if (!bounded(value.toolCallId, 256) || !bounded(value.taskName, 48) || typeof commit !== "function"
        || typeof onCancel !== "function" || typeof signal?.addEventListener !== "function" || signal.aborted) throw fail("CHILD_TREE_INPUT", "子任务创建合同无效");
      const publicValue = Object.freeze({ version: 1, membershipId: randomUUID(), threadId: value.threadId, requestId: value.requestId, messageId: value.messageId,
        rootThreadId: root.public.threadId, rootRequestId: root.public.requestId, rootMessageId: root.public.messageId, rootBranchRevision: root.public.branchRevision,
        parentThreadId: parent.public.threadId, parentRequestId: parent.public.requestId, parentMessageId: parent.public.messageId,
        creationToolCallId: value.toolCallId, taskName: value.taskName, modelIdentity: value.modelIdentity, depth, readOnly: true });
      const token = Object.freeze({ public: publicValue }), data = { token, public: publicValue, root, parent, signal, onCancel, state: "provisional", capacityHeld: true };
      owners.set(token, data); root.members.set(value.threadId, data); root.activeCount++;root.startedRuns++;
      data.abort = () => { revoke(token, "CHILD_TREE_CHILD_STOPPED"); }; signal.addEventListener("abort", data.abort, { once: true });
      try {
        // The caller commits its exact child + parent edge synchronously before
        // starting a model. An unknown commit retains provisional ownership.
        const result = commit(publicValue);
        if (result && typeof result.then === "function") throw fail("CHILD_TREE_COMMIT_UNCONFIRMED", "子任务保存结果未知，不能启动或重复创建");
        active(parentToken);
        const proof = readMember(publicValue);
        if (!matches(proof, publicValue, true) || proof.status !== "running" || proof.messageStatus !== "streaming") throw fail("CHILD_TREE_COMMIT_UNCONFIRMED", "子任务真实保存与运行归属未确认");
        data.state = "active"; active(token); return token;
      } catch (error) { revoke(token, "CHILD_TREE_COMMIT_UNCONFIRMED"); throw error; }
    },
    assertCurrent: token => { active(token); },
    checkAdmission: (token,value)=>{admission(token,value);return{admitted:false,canStart:true};},
    ownedChild: (rootToken, threadId) => { const root = known(rootToken); if (root.root) throw fail("CHILD_TREE_OWNER", "请使用原根任务所有者"); return root.members.get(threadId)?.token ?? null; },
    revoke,
    settle(token) {
      const data = known(token); if (!data.root) throw fail("CHILD_TREE_OWNER", "根任务不能冒充已结束子任务");
      if (data.state === "settled") return { settled: true, repeated: true };
      const proof = readMember(data.public);
      const consistent = proof?.status === "completed" ? proof.messageStatus === "complete" : proof?.status === "errored" ? proof.messageStatus === "error"
        : proof?.status === "interrupted" ? ["stopped", "interrupted"].includes(proof.messageStatus) : ["complete", "error", "stopped", "interrupted"].includes(proof?.messageStatus);
      if (!matches(proof, data.public, true) || !terminal.has(proof.status) || !consistent || proof.runnerSettled !== true) throw fail("CHILD_TREE_SETTLEMENT_UNCONFIRMED", "子任务实际退出或保存未确认");
      data.state = "settled"; data.signal.removeEventListener("abort", data.abort);
      if (data.capacityHeld) { data.capacityHeld = false; data.root.activeCount--; }
      return { settled: true, taskStatus: proof.status };
    },
    finishRoot(token) {
      const root = known(token); if (root.root) throw fail("CHILD_TREE_OWNER", "请使用原根任务所有者");
      if (root.state !== "closing" || [...root.members.values()].some(member => member.state !== "settled")) throw fail("CHILD_TREE_SETTLEMENT_UNCONFIRMED", "后代尚未实际结束，任务树没有关闭");
      root.state = "closed"; root.signal.removeEventListener("abort", root.abort); return { treeClosed: true };
    },
    snapshot(token) {
      const data = known(token), root = data.root ?? data;
      return { version: 1, rootThreadId: root.public.threadId, rootRequestId: root.public.requestId, state: root.state,
        active: root.activeCount, startedRuns:root.startedRuns, members: [...root.members.values()].filter(member=>data===root||member.parent===data).map(member => ({ ...member.public, membershipState: member.state,
          cancellationUnconfirmed: member.cancellationUnconfirmed === true })) };
    },
  });
}
module.exports = { createReadOnlyAgentTree };
