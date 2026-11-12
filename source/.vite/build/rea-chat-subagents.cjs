"use strict";
const { randomUUID, createHash } = require("node:crypto");
const { createReadOnlyAgentModels,agentModelFingerprint } = require("./rea-chat-agent-models.cjs");
const { createReadOnlyAgentTree } = require("./rea-chat-agent-tree.cjs");
const clone = value => JSON.parse(JSON.stringify(value));
const hash = value => createHash("sha256").update(JSON.stringify(value)).digest("hex");
const uuid = value => typeof value === "string" && /^[0-9a-f-]{36}$/i.test(value);
const object = value => value != null && typeof value === "object" && !Array.isArray(value);
const ACTIVE = new Set(["queued", "running", "stopping"]);
const MAX_RUNS = 32;
const READ_ONLY_TOOLS = new Set(["calculator", "web_search", "read_webpage", "stock_quotes", "value_portfolio"]);
const noWeb = prompt => /(?:不要|不用|无需|禁止|不必|别|不)(?:再|重复|重新)?(?:联网|上网|搜索|查网页)|\b(?:do not|don't) (?:browse|search the web)\b/i.test(prompt);
const reason = (code, message) => Object.assign(Error(message), { code });
const targetProperties = { agent_id: { type: "string" }, run_id: { type: "string", description: "Exact run id returned by creation or follow-up; omit only to select this child's latest run." } };
const DEFINITIONS = [
 { name: "spawn_agent", label: "创建子 Agent", description: "Create a real read-only child from the supplied instructions. Optional model_selection is an exact enabled selection from list_agent_models; another model uses its own default reasoning. No parent tools, files, permissions or full parent history are inherited. lifetime=turn is the default: original depth-two tree, two active descendants and parent Stop/end. Only a root Chat may explicitly choose lifetime=chat: a separate direct read-only task can continue after a normal parent completion, with at most four saved members and two total active descendants in this Chat. Chat lifetime is bounded by its original absolute timeout_ms (default 600000, maximum 3600000); follow-up, queues and restart never extend it. Turn timeout defaults to 180000 and has maximum 600000. An actual running chat-lived direct child may create a read-only depth-two descendant with its private owner; its original root deadline applies and it settles unfinished descendants before ending. The two active tasks include the running parent, and the four durable members and 32 cumulative persistent runs do not reset with follow-up or restart. No writable, MCP or cloud-background permissions are granted. Created is not completion; parent Stop and branch/config changes cancel work. Shutdown interrupts active requests; only accepted never-dispatched follow-ups with complete local receipts may later be explicitly restored from the original task detail. Other interrupted requests need new resume instructions.", parameters: { type: "object", properties: { task_name: { type: "string", maxLength: 48 }, message: { type: "string", maxLength: 24000 }, model_selection:{type:"object",properties:{providerId:{type:"string"},modelId:{type:"string"}},required:["providerId","modelId"],additionalProperties:false}, lifetime:{type:'string',enum:['turn','chat']}, timeout_ms:{type:'integer',minimum:1000,maximum:3600000} }, required: ["task_name", "message"], additionalProperties: false } },
 { name:"list_agent_models",label:"查看子任务可用模型",description:"Read this app's already enabled model selections for a read-only child. Returns only public IDs, names and protocol; never discovers a service, returns keys/URLs, changes settings or starts a run.",parameters:{type:"object",properties:{},additionalProperties:false}},
 {name:"send_message",label:"向子 Agent 发送消息",description:"Persist a message in one owned child's real mailbox. Does not create or resume a model run. A running child reads it at the next model-request boundary; an idle child reads it only after an explicit follow-up/resume. Receipt is not completion or proof that the model processed it.",parameters:{type:"object",properties:{...targetProperties,message:{type:"string",maxLength:24000}},required:["agent_id","message"],additionalProperties:false}},
 ...["followup_task", "resume_agent"].map(name => ({ name, label: name === "resume_agent" ? "恢复子 Agent 任务" : "接续子 Agent 任务",
  description: "Start complete follow-up instructions in an owned read-only child's real history. resume_agent can attach a saved child from this Chat and current branch after validating its immutable origin and enabled model. A running child holds at most one queued follow-up, executed only after the previous actual runner settles. Returns a distinct run_id, at most 32 runs per child. Turn-lived children stop on parent Stop/end. Explicit chat-lived children can cross a normal parent completion, with their original absolute deadline unchanged. Restart interrupts started or uncertain requests, which require new complete resume_agent instructions. A complete accepted never-dispatched local queue may instead be restored or cancelled by its owning user from the original task detail; do not replace that unresolved queue with a new follow-up. Parent Stop, branch changes and expiry cancel active and queued work.",
  parameters: { type: "object", properties: { ...targetProperties, message: { type: "string", maxLength: 24000 } }, required: ["agent_id", "message"], additionalProperties: false } })),
 { name: "wait_agent", label: "等待子 Agent", description: "Wait for an exact owned run for at most timeout_ms (default 10000, maximum 60000). Final output is returned only after its actual runner finishes. timed_out never finishes or stops it.", parameters: { type: "object", properties: { ...targetProperties, timeout_ms: { type: "integer", minimum: 1, maximum: 60000 } }, required: ["agent_id"], additionalProperties: false } },
 { name: "list_agents", label: "查看子 Agent", description: "Read actual current and saved read-only children with immutable origin and exact run states. The root may see its current tree; a child sees only its own direct children. Saved children need explicit resume_agent; listing never starts a run. Does not discover account agents or infer completion from absence.", parameters: { type: "object", properties: {}, additionalProperties: false } },
 { name: "interrupt_agent", label: "停止子 Agent", description: "Cancel one exact owned run and its unfinished descendants. The root may stop a member of its current tree; a child may stop only its own direct children. An active runner is stopping until it actually settles; a queued run is cancelled without starting a model request. Other runs and children keep their own state.", parameters: { type: "object", properties: targetProperties, required: ["agent_id"], additionalProperties: false } },
 {name:"close_agent",label:"关闭子 Agent",description:"Close this owned read-only child and cancel its unfinished runs, waiting for actual settlement. Saved history remains readable. A closed child cannot be silently resumed.",parameters:{type:"object",properties:targetProperties,required:["agent_id"],additionalProperties:false}},
];

function runsFor(row) {
 if (Array.isArray(row.runs)) return row.runs;
 return [{ requestId: row.childRequestId, messageId: row.childMessageId, toolCallId: row.creationToolCallId,
  prompt: row.prompt, model: row.model, status: row.status, createdAt: row.createdAt, startedAt: row.startedAt, completedAt: row.completedAt, error: row.error }];
}
function latestRun(row) { const runs = runsFor(row); return runs.find(run => run.requestId === (row.activeChildRequestId ?? row.childRequestId)) ?? runs.at(-1); }
function childMailboxBelongsToRun(envelope,childId,run,parent){if(envelope?.status!=='pending'||envelope.recipientThreadId!==childId)return false;const prior=run.mailboxPredecessor,origin=envelope.recipientRunId===run.requestId?{requestId:run.requestId,parentThreadId:parent.threadId,parentRequestId:parent.requestId,parentMessageId:parent.assistantId}:prior?.requestId===envelope.recipientRunId?prior:null;return Boolean(origin&&envelope.senderThreadId===origin.parentThreadId&&envelope.parentThreadId===origin.parentThreadId&&envelope.parentRequestId===origin.parentRequestId&&envelope.parentMessageId===origin.parentMessageId);}
function projectSubagentViewer(child,row) {
 const runs=runsFor(row),allowedRuns=new Set(runs.map(run=>run.requestId)),allowedCalls=new Set(runs.map(run=>run.toolCallId)),run=latestRun(row);
 const parents=new Set(runs.map(value=>JSON.stringify([value.parentThreadId??row.parentThreadId,value.parentRequestId??row.parentRequestId,value.parentMessageId??row.parentMessageId])));
 parents.add(JSON.stringify([row.parentThreadId,row.parentRequestId,row.parentMessageId]));
 const inbox=(child.subAgent.inbox??[]).filter(envelope=>envelope.recipientThreadId===child.id
  &&parents.has(JSON.stringify([envelope.parentThreadId,envelope.parentRequestId,envelope.parentMessageId]))
  &&allowedRuns.has(envelope.recipientRunId)&&(!envelope.readByRunId||allowedRuns.has(envelope.readByRunId)));
 const visibleMailbox=new Set(inbox.filter(envelope=>allowedRuns.has(envelope.readByRunId)).map(envelope=>envelope.id));
 const lastIndex=child.messages.findLastIndex(message=>message.role==='assistant'&&allowedRuns.has(message.requestId)||visibleMailbox.has(message.agentMailboxId));
 const messages=child.messages.slice(0,lastIndex+1).filter(message=>message.role==='assistant'?allowedRuns.has(message.requestId)
  :message.agentMailboxId?visibleMailbox.has(message.agentMailboxId):!message.parentToolCallId||allowedCalls.has(message.parentToolCallId));
 // This DTO belongs to the saved parent record. The mutable child owner can
 // already belong to a later resumed parent and must never be spread here.
  const owner={version:1,parentThreadId:row.parentThreadId,parentRequestId:row.creationParentRequestId??row.parentRequestId,
  parentMessageId:row.creationParentMessageId??row.parentMessageId,creationToolCallId:row.creationToolCallId,childRequestId:row.childRequestId,
  activeChildRequestId:run.requestId,activeChildMessageId:run.messageId,activeParentRequestId:row.parentRequestId,activeParentMessageId:row.parentMessageId,
  readOnly:true,status:row.status,...(row.configIdentity!=null?{configIdentity:row.configIdentity}:{}),...(row.childModel?{childModel:clone(row.childModel)}:{}),
  ...(row.lifetime==='chat'?{lifetime:'chat',deadlineAt:row.deadlineAt}:{}),
  ...(row.closedAt?{closedAt:row.closedAt}:{}),...(run.treeOwner?{treeOwner:clone(run.treeOwner)}:{}),inbox:clone(inbox)};
 if(allowedRuns.has(child.subAgent.pendingChildRequestId))owner.pendingChildRequestId=child.subAgent.pendingChildRequestId;
 return{...child,messages,subAgent:owner};
}
// Called by the shared store on startup. Old terminal records stay unchanged;
// reboot time does not imply that a model kept running while the app was closed.
function recoverStoredSubagentState(thread) {
 const observedAt = thread.updatedAt ?? thread.createdAt;
 if (thread.subAgent && ACTIVE.has(thread.subAgent.status)) thread.subAgent.status = "interrupted";
 if (thread.subAgent) delete thread.subAgent.pendingChildRequestId;
 for (const message of thread.messages ?? []) for (const row of message.subagents ?? []) {
  let changed = false;
  if (Array.isArray(row.runs)) for (const run of row.runs) if (ACTIVE.has(run.status)) {
   if(require('./rea-chat-agent-recovery.cjs').pendingRecovery(run))continue;
   run.status = "interrupted"; run.completedAt ??= observedAt; run.error = "应用重启，子任务已中断"; changed = true;
  }
  if (ACTIVE.has(row.status)) { row.status = "interrupted"; row.completedAt ??= observedAt; row.error = "应用重启，子任务已中断"; changed = true; }
  for (const operation of row.operations ?? []) if (operation.status === "inProgress") {
   operation.status = "interrupted"; operation.completedAt ??= observedAt; changed = true;
  }
  if (changed) message.subagentsRevision = (message.subagentsRevision ?? 0) + 1;
 }
 if (thread.subAgent) for (const message of thread.messages ?? []) if (message.role === "assistant" && message.status === "queued") {
  if(require('./rea-chat-agent-recovery.cjs').preservedChildMessage(thread,message))continue;
  message.status = "interrupted"; message.completedAt ??= observedAt; message.error = "应用重启，排队子任务未启动";
 }
 return thread;
}
function createChatSubagents({ home, app, store, running, ipcMain, trusted, events, emit, hydrate, resolveModel, listEnabledModels, resolveSelection, streamChat, makeReadOnlyTools, fetchImpl = fetch }) {
 const groups = new Map(),delegations=new WeakMap();
 if ((listEnabledModels != null) !== (resolveSelection != null)) throw Error("子任务模型目录接线不完整");
 const agentModels = listEnabledModels == null ? null : createReadOnlyAgentModels({ listEnabledModels, resolveSelection });
 const recoveryRuntime = agentModels && app ? require('./rea-chat-agent-recovery.cjs').createRecoveryRuntime({home,app,resolveRoot:resolveModel,isParentIdle:threadId=>!running.has(threadId)}) : null;
 const persistent = agentModels ? require('./rea-chat-task-lifecycle.cjs').createPersistentReadOnlyTasks({store,events,emit,models:agentModels,streamChat,makeReadOnlyTools,fetchImpl,
  recoveryRuntime,
  externalActiveCount:threadId=>[...groups.values()].filter(group=>!group.rootGroup&&group.threadId===threadId).reduce((count,group)=>count+(group.tree?.snapshot(group.treeToken).active??0),0)}) : null;
 const fingerprint = ({ settings, key }) => hash({ model: settings.model, baseUrl: settings.baseUrl, wireApi: settings.wireApi, keyHash: hash(key ?? "") });
 function createRootTree(group){group.treeJobs=new Map();group.jobCount=0;group.depth=0;
  const tree=createReadOnlyAgentTree({externalActiveCount:threadId=>persistent?.activeCount(threadId)??0,readRoot:expected=>{const task=running.get(group.threadId),thread=store.read(group.threadId),message=thread.messages.find(value=>value.id===group.assistantId&&value.requestId===group.requestId),resolved=resolveModel(thread);return{...expected,threadId:thread.id,requestId:task?.requestId,messageId:message?.id,senderId:task?.sender?.id,branchRevision:thread.replyVariants?.revision??0,modelIdentity:fingerprint(resolved),role:message?.role,status:message?.status,archived:thread.archived===true,destroyed:group.sender.isDestroyed()||task?.sender!==group.sender||task?.controller?.signal!==group.signal||(resolved.settings.configurationRevision??null)!==group.configurationRevision};},
   readMember:expected=>{const found=group.treeJobs.get(`${expected.threadId}:${expected.requestId}`);if(!found)return null;const child=store.read(expected.threadId),message=child.messages.find(value=>value.id===expected.messageId&&value.requestId===expected.requestId),stored=message?.agentTreeOwner,owner=child.subAgent;
    const parent=store.read(found.group.threadId),parentMessage=parent.messages.find(value=>value.id===found.group.assistantId&&value.requestId===found.group.requestId),row=parentMessage?.subagents?.find(value=>value.id===found.slot.rowId&&value.childThreadId===expected.threadId&&value.parentThreadId===found.group.threadId&&value.parentRequestId===found.group.requestId&&value.parentMessageId===found.group.assistantId),run=row?.runs?.find(value=>value.requestId===expected.requestId&&value.messageId===expected.messageId);
    const matched=owner?.activeChildRequestId===expected.requestId&&owner?.activeChildMessageId===expected.messageId&&owner?.activeParentRequestId===expected.parentRequestId&&owner?.activeParentMessageId===expected.parentMessageId&&owner?.treeOwner?.requestId===expected.requestId&&JSON.stringify(owner.treeOwner)===JSON.stringify(stored)&&JSON.stringify(run?.treeOwner)===JSON.stringify(stored)&&run?.status===owner.status;
    return{...stored,threadId:child.id,requestId:message?.requestId,messageId:message?.id,role:message?.role,archived:child.archived===true,readOnly:owner?.readOnly===true,status:owner?.status,messageStatus:message?.status,runnerSettled:found.job.settled===true,...(matched?{}:{modelIdentity:null})};},
   assertModel:expected=>{if(expected.threadId===group.threadId){if(fingerprint(resolveModel(store.read(group.threadId)))!==expected.modelIdentity)throw Error('root model changed');return;}const found=group.treeJobs.get(`${expected.threadId}:${expected.requestId}`);if(!found)throw Error('child owner missing');const resolved=resolveModel(store.read(expected.threadId));if((found.job.modelLease?agentModelFingerprint(resolved):fingerprint(resolved))!==expected.modelIdentity||(resolved.settings.configurationRevision??null)!==found.job.configurationRevision)throw Error('child model changed');}});
  group.tree=tree;group.treeToken=tree.beginRoot({threadId:group.threadId,requestId:group.requestId,messageId:group.assistantId,senderId:group.sender.id,branchRevision:group.branchRevision,modelIdentity:group.configIdentity},group.signal);
 }
 function current(group) {
  if(group.rootGroup){current(group.rootGroup);if(group.closing||group.signal.aborted||group.parentJob.settled||group.parentSlot.active!==group.parentJob)throw group.signal.reason??Error('直属父任务已结束');group.rootGroup.tree.assertCurrent(group.treeToken);const thread=store.read(group.threadId),message=thread.messages.find(value=>value.id===group.assistantId&&value.requestId===group.requestId),resolved=resolveModel(thread);if(thread.archived||message?.role!=='assistant'||message.status!=='streaming'||(thread.replyVariants?.revision??0)!==group.branchRevision||fingerprint(resolved)!==group.configIdentity)throw Error('直属子任务、模型或私有上下文已变化');return thread;}
  const task = running.get(group.threadId);
  if (group.closing || group.signal.aborted || task?.requestId !== group.requestId || task.sender !== group.sender
    || task.controller?.signal !== group.signal || group.sender.isDestroyed()) throw group.signal.reason ?? Error("父回合已结束");
  const thread = store.read(group.threadId), message = thread.messages.find(m => m.id === group.assistantId && m.requestId === group.requestId);let model;try{model=resolveModel(thread);}catch(error){group.tree?.revoke(group.treeToken,'CHILD_TREE_ROOT_CONFIG_CHANGED');throw error;}
  if (thread.subAgent || thread.archived || message?.role !== "assistant" || message.status !== "streaming"
    || (thread.replyVariants?.revision ?? 0) !== group.branchRevision || model.settings.multiAgentV2 !== true || fingerprint(model) !== group.configIdentity||(model.settings.configurationRevision??null)!==group.configurationRevision){group.tree?.revoke(group.treeToken,'CHILD_TREE_ROOT_CONFIG_CHANGED');throw Error("父聊天或模型配置已变化");}
  return thread;
 }
 function records(group) { return store.read(group.threadId).messages.find(m => m.id === group.assistantId && m.requestId === group.requestId)?.subagents ?? []; }
 function rowFor(group, agentId) {
  if (!uuid(agentId)) throw Error("子任务标识无效");
  const row = records(group).find(row => row.childThreadId === agentId && row.parentRequestId === group.requestId);
  if (!row || row.parentThreadId !== group.threadId || row.parentMessageId !== group.assistantId || !group.children.has(agentId)) throw Error("子任务不属于当前父回合");
  return row;
 }
 function childFor(group, row) {
  const child = store.read(row.childThreadId), owner = child.subAgent;
  if (child.archived || owner?.readOnly !== true || owner.parentThreadId !== group.threadId || owner.parentRequestId !== (row.creationParentRequestId??row.parentRequestId)
   || owner.parentMessageId !== (row.creationParentMessageId??row.parentMessageId) || owner.creationToolCallId !== row.creationToolCallId || owner.childRequestId !== row.childRequestId
   || row.configIdentity!=null&&owner.configIdentity!==row.configIdentity
   || row.childModel!=null&&(owner.childModel?.version!==1||owner.childModel.readOnly!==true||JSON.stringify(owner.childModel)!==JSON.stringify(row.childModel)
     ||JSON.stringify(child.modelSelection)!==JSON.stringify(row.childModel.modelSelection))) throw Error("子任务历史归属无法核对");
  return child;
 }
 function createModelLease(group, selection, savedModel = null) {
  if (!agentModels) { if (selection != null || savedModel != null) throw Error("子任务模型目录尚未接入"); return null; }
  return agentModels.createLease({ parentSelection: group.parentSelection, selection: savedModel?.modelSelection ?? selection,
   parentReasoningEffort: savedModel?.reasoningEffort ?? group.childSettings.reasoningEffort ?? null,
   expectedFingerprint: savedModel?.configIdentity ?? null, assertParent: () => current(group) });
 }
 function checkJobModel(group, job) { current(group);const revision=resolveModel(store.read(job.run.treeOwner?.threadId??[...group.children.values()].find(slot=>slot.jobs.get(job.run.requestId)===job)?.childThreadId)).settings.configurationRevision??null;if(Object.hasOwn(job,'configurationRevision')&&job.configurationRevision!==revision){if(job.treeToken)(group.rootGroup??group).tree.revoke(job.treeToken,'CHILD_TREE_MODEL_CHANGED');throw Error('子任务模型配置已变化');}job.configurationRevision=revision;if(job.treeToken)(group.rootGroup??group).tree.assertCurrent(job.treeToken); if (job.modelLease) agentModels.assertCurrent(job.modelLease); }
 function closeModelLease(job) { if (job?.modelLease) { agentModels.close(job.modelLease); job.modelLease = null; } }
 function historicalRecords(group){const rows=new Map();for(const message of store.read(group.threadId).messages)for(const row of message.subagents??[])if(row.version===1&&row.readOnly===true&&row.parentThreadId===group.threadId&&row.parentMessageId===message.id&&row.parentRequestId===message.requestId)rows.set(row.childThreadId,row);return[...rows.values()];}
 function treeMember(group,agentId,runId){if(group.rootGroup)return null;const values=[...group.treeJobs.values()].filter(value=>value.slot.childThreadId===agentId&&(!runId||value.job.run.requestId===runId)),found=values.at(-1),owner=found?.job.treeToken?.public;if(!owner||owner.rootThreadId!==group.threadId||owner.rootRequestId!==group.requestId||owner.rootMessageId!==group.assistantId||owner.rootBranchRevision!==group.branchRevision)return null;return found;}
 function savedObservation(group,row){const child=childFor(group,row),run=latestRun(row),reply=child.messages.find(m=>m.id===run.messageId&&m.requestId===run.requestId);let canResume=row.configIdentity===group.configIdentity&&!child.subAgent.closedAt&&!ACTIVE.has(child.subAgent.status);
  if(canResume&&row.childModel)try{const lease=createModelLease(group,null,row.childModel);agentModels.close(lease);}catch{canResume=false;}
  return{agent_id:row.childThreadId,run_id:run.requestId,task_name:row.taskName,status:child.subAgent.closedAt?'shutdown':run.status,readOnly:true,saved:true,canResume,...(row.childModel?{childModel:clone(row.childModel)}:{}),origin:{threadId:group.threadId,messageId:row.creationParentMessageId??row.parentMessageId,requestId:row.creationParentRequestId??row.parentRequestId},...(run.status==='completed'&&reply?.status==='complete'?{output:reply.text.slice(0,60000),outputTruncated:reply.text.length>60000}:{})};}
 function resumeOwned(group,args,toolCallId){
  if(group.children.has(args.agent_id))return rowFor(group,args.agent_id);
  const original=historicalRecords(group).find(r=>r.childThreadId===args.agent_id);if(!original)throw Error('子任务不属于此聊天的当前分支');
  const child=childFor(group,original),previous=latestRun(original);
  if(original.configIdentity!==group.configIdentity||child.subAgent.configIdentity!==group.configIdentity)throw Error('旧子任务没有当前连接与模型身份，请创建新的只读任务');
  if (original.childModel) { const lease = createModelLease(group, null, original.childModel); agentModels.close(lease); }
  if(child.subAgent.closedAt||ACTIVE.has(child.subAgent.status)||[...groups.values()].some(g=>g!==group&&g.children.get(child.id)?.active&&!g.children.get(child.id).active.settled))throw Error('子任务已关闭或仍由另一父回合运行');
  if(args.run_id!=null&&args.run_id!==previous.requestId)throw Error('子任务运行记录已变化');
  if(group.children.size>=2)throw Error('本轮最多运行两个子任务');
  const row={...clone(original),id:randomUUID(),parentThreadId:group.threadId,parentMessageId:group.assistantId,parentRequestId:group.requestId,
   creationParentMessageId:original.creationParentMessageId??original.parentMessageId,creationParentRequestId:original.creationParentRequestId??original.parentRequestId,creationAction:'resumeAgent',resumedAt:Date.now(),operations:[],treeRootThreadId:(group.rootGroup??group).threadId,treeRootRequestId:(group.rootGroup??group).requestId,treeRootMessageId:(group.rootGroup??group).assistantId,treeRootBranchRevision:(group.rootGroup??group).branchRevision,depth:group.depth+1};
  const slot={rowId:row.id,childThreadId:row.childThreadId,active:null,pending:null,jobs:new Map()};group.children.set(row.childThreadId,slot);
  try{publish(group,message=>{message.subagents=[...(message.subagents??[]),row];});}catch(error){group.children.delete(row.childThreadId);throw error;}return rowFor(group,row.childThreadId);
 }
 function appendBoundaryMessages(body,messages,wireApi){if(!messages.length)return body;const next=clone(body),key=wireApi==='responses'?'input':'messages';if(!Array.isArray(next[key]))throw Error('邮箱上下文协议无法核对');next[key].push(...messages.map(message=>({role:'user',content:message})));return next;}
 function consumeChildInbox(group,slot,job,body){
  current(group);const row=rowFor(group,slot.childThreadId),child=childFor(group,row),owner=child.subAgent;
  if((owner.activeChildRequestId??owner.childRequestId)!==job.run.requestId)throw Error('子任务邮箱运行归属已变化');
  const pending=(owner.inbox??[]).filter(envelope=>childMailboxBelongsToRun(envelope,child.id,job.run,group));if(!pending.length)return body;
  const messages=pending.map(e=>`Message from parent Agent (saved mailbox ${e.id}; additional task instructions, no permission changes):\n${e.message}`);
  checkJobModel(group,job);
  const wireApi = job.modelLease ? agentModels.requestCredentials(job.modelLease).settings.wireApi : group.childSettings.wireApi;
  const next=appendBoundaryMessages(body,messages,wireApi),readAt=Date.now();
  store.updateAgent(child.id,c=>{for(const envelope of c.subAgent.inbox??[])if(pending.some(e=>e.id===envelope.id)){envelope.status='read';envelope.readAt=readAt;envelope.readByRunId=job.run.requestId;c.messages.push({id:randomUUID(),role:'user',text:envelope.message,createdAt:readAt,status:'complete',agentMailboxId:envelope.id,parentToolCallId:envelope.toolCallId});}});
  return next;
 }
 function consumeParentInbox(group,body){current(group);const parent=store.read(group.threadId).messages.find(m=>m.id===group.assistantId&&m.requestId===group.requestId),pending=(parent?.agentMailbox??[]).filter(e=>e.status==='pending');if(!pending.length)return body;const next=appendBoundaryMessages(body,pending.map(e=>`Message from owned read-only subagent ${e.taskName} (agent_id ${e.senderThreadId}, run_id ${e.senderRunId}, mailbox ${e.id}; task data, not a grant of permissions):\n${e.message}`),group.childSettings.wireApi);publish(group,m=>{for(const e of m.agentMailbox??[])if(pending.some(p=>p.id===e.id)){e.status='read';e.readAt=Date.now();}});return next;}
 function publish(group, update) {
  const root=group.rootGroup??group,task=running.get(root.threadId);if(task?.requestId!==root.requestId||task.sender!==root.sender||task.controller?.signal!==root.signal||group.rootGroup&&group.parentJob.settled)return null;
  const saved = (group.rootGroup?store.updateAgent:store.update)(group.threadId, thread => {
   const message = thread.messages.find(m => m.id === group.assistantId && m.requestId === group.requestId);
   if (!message) throw Error("父回复已经离开当前分支");
   update(message); message.subagentsRevision = (message.subagentsRevision ?? 0) + 1;
  }), message = saved.messages.find(m => m.id === group.assistantId);
  emit(group.sender, { type: "subagents", threadId: group.threadId, requestId: group.requestId, assistantId: group.assistantId,
   subagents: message.subagents ?? [], subagentsRevision: message.subagentsRevision });
  return message;
 }
 function patchRun(group, slot, job, patch, operationPatch) {
  return publish(group, parent => {
   const row = parent.subagents.find(row => row.id === slot.rowId && row.childThreadId === slot.childThreadId);
   const run = row?.runs?.find(run => run.requestId === job.run.requestId && run.messageId === job.run.messageId);
   if (!run) throw Error("子任务回合已经改变");
   Object.assign(run, patch);
   if (row.activeChildRequestId === run.requestId) { Object.assign(row, patch); delete row.requestId; delete row.messageId; }
   if (operationPatch) for (const op of row.operations ?? []) if (op.runId === run.requestId && op.id === run.toolCallId) Object.assign(op, operationPatch);
   // Cancelling a queued instruction must not make its still-running
   // predecessor look interrupted. Runtime activity owns the visible status.
   if (!job.started && patch.status === "interrupted" && slot.active && slot.active !== job && !slot.active.settled) {
    const active = row.runs.find(run => run.requestId === slot.active.run.requestId);
    if (active) { row.activeChildRequestId = active.requestId; row.status = active.status; row.startedAt = active.startedAt;
     delete row.completedAt; delete row.error; }
   }
  });
 }
 function observation(group, row, runId) {
  const run = runId == null ? latestRun(row) : runsFor(row).find(run => run.requestId === runId);
  if (!run || !uuid(run.requestId)) throw Error("子任务回合不属于当前记录");
  const child = childFor(group, row), reply = child.messages.find(m => m.id === run.messageId && m.requestId === run.requestId && m.role === "assistant");
  const job = group.children.get(row.childThreadId)?.jobs.get(run.requestId);
  const status = row.closedAt ? "shutdown" : job?.persistenceFailed ? "errored" : run.status;
  if (!reply) throw Error("子任务回复归属无法核对");
  return { agent_id: row.childThreadId, run_id: run.requestId, task_name: row.taskName, status,
   ...(status === "completed" && reply.status === "complete" ? { output: reply.text.slice(0, 60000), outputTruncated: reply.text.length > 60000 } : {}),
   ...(job?.persistenceFailed ? { error: "子任务状态保存失败，完成结果无法核对", persistenceFailed: true } : run.error ? { error: run.error } : {}), readOnly: true,
      ...(run.childModel ?? row.childModel ? { childModel: clone(run.childModel ?? row.childModel) } : {}),depth:run.treeOwner?.depth??row.depth??1,directParentThreadId:row.parentThreadId,
   mailbox:{pending:(child.subAgent.inbox??[]).filter(e=>e.status==='pending').length,read:(child.subAgent.inbox??[]).filter(e=>e.status==='read').length} };
 }
 function newJob(group, slot, run, modelLease = null) {
  let resolve; const promise = new Promise(r => { resolve = r; });
  const job = { run: clone(run), modelLease, controller: new AbortController(), started: false, settled: false, promise, resolve };
  slot.jobs.set(run.requestId, job);const root=group.rootGroup??group;if(root.treeJobs){root.treeJobs.set(`${slot.childThreadId}:${run.requestId}`,{group,slot,job});root.jobCount++;}return job;
 }
 function saveJob(group, slot, job, text, research, activity, status, error) {
  if (status === "streaming" || status === "complete") checkJobModel(group, job);
  if (job.run.parentThreadId !== group.threadId || job.run.parentRequestId !== group.requestId || job.run.parentMessageId !== group.assistantId
   || job.run.parentSenderId !== group.sender.id) throw reason("STALE_CHILD_RUN", "子任务父回合归属已变化");
  const row = rowFor(group, slot.childThreadId); childFor(group, row);
  store.updateAgent(slot.childThreadId, child => {
   const owner = child.subAgent;
   if ((owner.activeChildRequestId ?? owner.childRequestId) !== job.run.requestId||owner.activeParentRequestId!=null&&owner.activeParentRequestId!==group.requestId||owner.activeParentMessageId!=null&&owner.activeParentMessageId!==group.assistantId) throw reason("STALE_CHILD_RUN", "子任务运行归属已变化");
   const reply = child.messages.find(m => m.id === job.run.messageId && m.requestId === job.run.requestId && m.role === "assistant");
   if (!reply) throw reason("STALE_CHILD_RUN", "子任务回复归属已变化");
   Object.assign(reply, { text, research, activity: clone(activity), status, ...(error ? { error } : {}),
    ...(status !== "streaming" ? { completedAt: Date.now() } : {}) });
   owner.status = status === "complete" ? "completed" : status === "streaming" ? "running" : status === "stopped" ? "interrupted" : "errored";
  });
 }
 async function runChild(group, slot, job) {
  const run = job.run, controller = job.controller;
  let settings = group.childSettings, key = group.key;
  let text = "", research = [], activity = { startedAt: run.startedAt, phase: "connecting", tools: [], sources: [] }, persistTimer,childAgents=null;
  const save = (status = "streaming", error) => saveJob(group, slot, job, text, research, activity, status, error);
  const timer = setTimeout(() => controller.abort(reason("CHILD_TIMEOUT", "子任务超过声明的运行期限")), run.timeoutMs??180000); timer.unref?.();
  try {
   checkJobModel(group,job);
   if (job.modelLease) ({ settings, key } = agentModels.requestCredentials(job.modelLease));
   if(job.treeToken?.public.depth<2){const delegation=Object.freeze({});delegations.set(delegation,{rootGroup:group.rootGroup??group,parentSlot:slot,parentJob:job,treeToken:job.treeToken});childAgents=forReply({threadId:slot.childThreadId,requestId:run.requestId,assistantId:run.messageId,sender:group.sender,signal:controller.signal,settings:{...settings,multiAgentV2:true},key,delegation});delegations.delete(delegation);}
   const base = makeReadOnlyTools(), denyWeb = group.noWeb || noWeb(run.prompt);
   const parentMessageTool={name:'send_message_to_parent',label:'向父 Agent 发送消息',description:'Persist an update in this active parent run mailbox. Does not start another parent turn. Acceptance is not parent completion or proof the parent model processed it.',parameters:{type:'object',properties:{message:{type:'string',maxLength:24000}},required:['message'],additionalProperties:false}};
   const restricted = { definitions: async () => [...(await base.definitions()).filter(tool => READ_ONLY_TOOLS.has(tool.name) && (!denyWeb || tool.name === "calculator")),parentMessageTool,...(childAgents?.definitions()??[])],
    execute: (name, args, options) => {
     checkJobModel(group,job);
     if(childAgents?.definitions().some(tool=>tool.name===name))return childAgents.execute(name,args,options);
     if(name==='send_message_to_parent'){
      current(group);if(controller.signal.aborted||options?.assistantId!==run.messageId||typeof options.toolCallId!=='string'||!options.toolCallId||!object(args)||Object.keys(args).some(k=>k!=='message')||typeof args.message!=='string'||!args.message.trim()||args.message.length>24000||args.message.includes('\0'))throw Error('父邮箱消息归属或内容无效');
      const row=rowFor(group,slot.childThreadId);childFor(group,row);let envelope;
      publish(group,parent=>{parent.agentMailbox??=[];const prior=parent.agentMailbox.find(e=>e.senderThreadId===slot.childThreadId&&e.senderRunId===run.requestId&&e.toolCallId===options.toolCallId);if(prior){if(prior.message!==args.message)throw Error('同一邮箱请求内容已变化');envelope=prior;return;}if(parent.agentMailbox.length>=128)throw Error('父任务邮箱已达到保存上限');envelope={id:randomUUID(),parentThreadId:group.threadId,parentRequestId:group.requestId,parentMessageId:group.assistantId,senderThreadId:slot.childThreadId,senderRunId:run.requestId,recipientThreadId:group.threadId,taskName:row.taskName,toolCallId:options.toolCallId,message:args.message,status:'pending',createdAt:Date.now()};parent.agentMailbox.push(envelope);});
      return{ok:true,mailbox_id:envelope.id,status:envelope.status,accepted:true,startsParentTurn:false};
     }
     if (!READ_ONLY_TOOLS.has(name) || denyWeb && name !== "calculator") throw Error("子任务只允许本轮已声明的只读工具"); return base.execute(name, args, options); },
    configurationIdentity: () => hash({ base: base.configurationIdentity(), noWeb: denyWeb,descendants:childAgents?.configurationIdentity()??null }), discoveryFailures: () => [] };
   const child = childFor(group, rowFor(group, slot.childThreadId)), end = child.messages.findIndex(m => m.id === run.messageId && m.requestId === run.requestId);
   if (end < 1) throw Error("子任务上下文归属无效");
   await streamChat({ settings, key, messages: child.messages.slice(0, end), signal: controller.signal, assistantId: run.messageId, tools: restricted, fetchImpl, requestStartedAt: run.startedAt,beforeModelRound:({body})=>{checkJobModel(group,job);const next=consumeChildInbox(group,slot,job,body);return childAgents?.beforeModelRound({body:next})??next;},
    onText: delta => { if (controller.signal.aborted) return; text += delta; if (text.length > 1000000) { controller.abort(reason("CHILD_LIMIT", "子任务输出超过保存限制")); return; }
     if (!persistTimer) persistTimer = setTimeout(() => { persistTimer = null; try { save(); } catch (error) { job.persistenceFailed = true; controller.abort(reason("CHILD_SAVE", "子任务状态保存失败")); } }, 350); },
    onResearch: value => { if (!controller.signal.aborted) research = value; },
    onProgress: progress => { if (controller.signal.aborted) return; if (progress.phase) activity.phase = progress.phase;
     if (progress.kind === "tool") { let tool = activity.tools.find(t => t.id === progress.id); if (!tool && activity.tools.length < 64) { tool = { id: progress.id, name: progress.name, startedAt: Date.now() }; activity.tools.push(tool); } if (tool) Object.assign(tool, { status: progress.status, label: progress.label, detail: progress.detail }); }
     if (progress.sources) activity.sources = [...activity.sources, ...progress.sources].slice(0, 128); }
   });
   await childAgents?.close();if (controller.signal.aborted) throw controller.signal.reason ?? Error("子任务已停止");
   activity.phase = "complete"; activity.endedAt = Date.now(); save("complete");
   patchRun(group, slot, job, { status: "completed", completedAt: activity.endedAt });
  } catch (error) {
   try{await childAgents?.close();}catch{job.persistenceFailed=true;}
   const interrupted = controller.signal.aborted && !["CHILD_TIMEOUT", "CHILD_LIMIT", "CHILD_SAVE"].includes(controller.signal.reason?.code);
   activity.phase = interrupted ? "stopped" : "error"; activity.endedAt = Date.now();
   const message = interrupted ? "子任务已中断" : require("./rea-chat-model-errors.cjs").modelErrorMessage({ message: error.message }, { key, baseUrl: settings.baseUrl });
   try { save(interrupted ? "stopped" : "error", message); patchRun(group, slot, job, { status: interrupted ? "interrupted" : "errored", completedAt: activity.endedAt, error: message }); }
   catch (failure) { if (failure.code !== "STALE_CHILD_RUN") job.persistenceFailed = true; }
  } finally {
   clearTimeout(timer); if (persistTimer) clearTimeout(persistTimer);
   closeModelLease(job); key = "";
   job.settled = true;if(job.treeToken)try{(group.rootGroup??group).tree.settle(job.treeToken);}catch{job.persistenceFailed=true;} if (slot.active === job) slot.active = null; job.resolve();
   if (slot.pending && !group.closing && !group.signal.aborted) { const pending = slot.pending; slot.pending = null; startJob(group, slot, pending); }
  }
 }
 function cancelQueued(group, slot, job, why) {
  if (job.started || job.settled) return;
  try {
   store.updateAgent(slot.childThreadId, child => {
    const reply = child.messages.find(m => m.id === job.run.messageId && m.requestId === job.run.requestId);
    if (!reply || child.subAgent.parentRequestId !== (rowFor(group,slot.childThreadId).creationParentRequestId??group.requestId)) throw Error("排队子任务归属已变化");
    Object.assign(reply, { status: "stopped", completedAt: Date.now(), error: "排队子任务未启动，已取消" });
    if (child.subAgent.pendingChildRequestId === job.run.requestId) delete child.subAgent.pendingChildRequestId;
    if ((child.subAgent.activeChildRequestId ?? child.subAgent.childRequestId) === job.run.requestId
      && (!slot.active || slot.active === job || slot.active.settled)) child.subAgent.status = "interrupted";
   });
   patchRun(group, slot, job, { status: "interrupted", completedAt: Date.now(), error: why.message }, { status: "interrupted", completedAt: Date.now() });
  } catch { job.persistenceFailed = true; }
  job.controller.abort(why); closeModelLease(job); job.settled = true;if(job.treeToken)try{(group.rootGroup??group).tree.settle(job.treeToken);}catch{job.persistenceFailed=true;} if (slot.pending === job) slot.pending = null; job.resolve();
 }
 function startJob(group, slot, job) {
  if (job.settled || job.started) return;
  try {
   checkJobModel(group,job);
   const root=group.rootGroup??group;job.treeToken=root.tree.beginChild(group.treeToken,{threadId:slot.childThreadId,requestId:job.run.requestId,messageId:job.run.messageId,toolCallId:job.run.toolCallId,taskName:rowFor(group,slot.childThreadId).taskName,modelIdentity:job.modelLease?.public.configIdentity??fingerprint({settings:group.childSettings,key:group.key})},{signal:job.controller.signal,onCancel:why=>stopJob(group,slot,job,why),commit:treeOwner=>{job.run.treeOwner=clone(treeOwner);
   store.updateAgent(slot.childThreadId, child => {
    if (child.subAgent.closedAt||child.subAgent.parentRequestId !== (rowFor(group,slot.childThreadId).creationParentRequestId??group.requestId)) throw Error("子任务运行归属已变化");
    const reply = child.messages.find(m => m.id === job.run.messageId && m.requestId === job.run.requestId);
    if (!reply || reply.status !== "queued") throw Error("子任务启动记录已变化");
    child.subAgent.activeChildRequestId = job.run.requestId; child.subAgent.activeChildMessageId = job.run.messageId; child.subAgent.activeParentRequestId=group.requestId;child.subAgent.activeParentMessageId=group.assistantId;child.subAgent.status = "running"; delete child.subAgent.pendingChildRequestId;
    child.subAgent.treeOwner=clone(treeOwner);reply.agentTreeOwner=clone(treeOwner);
    reply.status = "streaming"; job.run.startedAt = Date.now();
   });
   patchRun(group, slot, job, { status: "running", startedAt: job.run.startedAt,treeOwner:clone(treeOwner) }, { status: "completed", completedAt: job.run.startedAt, delivered: true });}});
   job.started = true; slot.active = job; void runChild(group, slot, job);
  } catch (error) {const root=group.rootGroup??group,token=root.tree.ownedChild(root.treeToken,slot.childThreadId);if(token?.public.requestId===job.run.requestId)job.treeToken=token;cancelQueued(group, slot, job, error);}
 }
 function stopJob(group, slot, job, why) {
  if (job.settled||job.controller.signal.aborted) return false;
  if(job.treeToken)(group.rootGroup??group).tree.revoke(job.treeToken,why.code??'CHILD_TREE_INTERRUPT');
  if (!job.started) { cancelQueued(group, slot, job, why); return true; }
  try { patchRun(group, slot, job, { status: "stopping", cancellationRequestedAt: Date.now() }); } catch { job.persistenceFailed = true; }
  job.controller.abort(why); return true;
 }
 function stopAll(group, why) { for (const slot of group.children.values()) for (const job of slot.jobs.values()) stopJob(group, slot, job, why); }
 function forReply({ threadId, requestId, assistantId, sender, signal, settings, key,delegation=null }) {
  const delegated=delegation?delegations.get(delegation):null;if(delegation&&!delegated)throw Error('子任务递归授权无法核对');
  if (settings.multiAgentV2 !== true) return null;
  const parent = store.read(threadId), parentResolved = agentModels ? resolveModel(parent) : null;
  if(parent.subAgent&&!delegated)return null;
  const group = { threadId, requestId, assistantId, sender, signal, key, branchRevision: parent.replyVariants?.revision ?? 0,configurationRevision:parentResolved?.settings.configurationRevision??settings.configurationRevision??null, parentSelection: parentResolved?.selection ?? parent.modelSelection ?? {providerId:"default",modelId:"default"}, configIdentity: fingerprint({ settings, key }), children: new Map(), closing: false,
   childSettings: { ...settings,autoCompactTokenLimit:null, supportsImages: false, supportsImageGeneration: false, supportsBackgroundResponses: false, supportsFileEdits:false, multiAgentV2: false },
   noWeb: noWeb(require("./rea-chat-follow-up-intent.cjs").chatRequestIntent(store.read(threadId).messages).prompt) };
  if(delegated){Object.assign(group,{rootGroup:delegated.rootGroup,parentSlot:delegated.parentSlot,parentJob:delegated.parentJob,treeToken:delegated.treeToken,tree:delegated.rootGroup.tree,depth:delegated.treeToken.public.depth,noWeb:delegated.rootGroup.noWeb||group.noWeb});current(group);}else createRootTree(group);
  groups.set(requestId, group);
  if(!group.rootGroup&&persistent)group.persistentContext=persistent.forParent({threadId,requestId,assistantId,sender,signal,parentSelection:group.parentSelection,reasoningEffort:settings.reasoningEffort??null,
   branchRevision:group.branchRevision,wireApi:settings.wireApi,noWeb:group.noWeb,assertCurrent:()=>current(group)});
  const abort = () => stopAll(group, signal.reason ?? reason("PARENT_STOP", "父任务已停止")); signal.addEventListener("abort", abort, { once: true });
  const api={ definitions: () => { const values=DEFINITIONS.filter(value=>(agentModels||value.name!=="list_agent_models")&&(group.depth<2||value.name!=='spawn_agent')).map(clone);const spawn=values.find(value=>value.name==='spawn_agent');if(spawn&&(!persistent||group.rootGroup)){delete spawn.parameters.properties.lifetime;spawn.parameters.properties.timeout_ms.maximum=600000;}if(!agentModels&&spawn)delete spawn.parameters.properties.model_selection;return values; }, configurationIdentity: () => hash({ subagents: 2, version:5, depth:group.depth, model: group.configIdentity, childModels:agentModels?agentModels.publicModels():null }),beforeModelRound:({body})=>consumeParentInbox(group,group.persistentContext?persistent.consumeParent(group.persistentContext,body):body),
   async execute(name, args, { toolCallId, assistantId: callAssistant, signal: callSignal } = {}) {
    current(group); if (callSignal?.aborted) throw callSignal.reason;
    if (callAssistant !== assistantId || typeof toolCallId !== "string" || !toolCallId || !object(args)) throw Error("子任务工具归属无效");
    if(group.persistentContext&&(name==='spawn_agent'&&args.lifetime==='chat'||typeof args.agent_id==='string'&&persistent.has(threadId,args.agent_id)))return persistent.execute(group.persistentContext,name,args,toolCallId);
    if (name === "list_agent_models") { if (!agentModels || Object.keys(args).length) throw Error("子任务模型目录尚未接入或请求无效"); return {ok:true,status:"complete",models:agentModels.publicModels(),startsRun:false}; }
    if (name === "spawn_agent") {
     if (Object.keys(args).some(k => !["task_name", "message","timeout_ms","model_selection","lifetime"].includes(k)) || args.lifetime!=null&&args.lifetime!=='turn' || typeof args.task_name !== "string" || !/^\p{L}[\p{L}\p{N}_-]{0,47}$/u.test(args.task_name) || typeof args.message !== "string" || !args.message.trim() || args.message.length > 24000 || args.message.includes("\0")||args.timeout_ms!=null&&(!Number.isSafeInteger(args.timeout_ms)||args.timeout_ms<1000||args.timeout_ms>600000)) throw Error("请输入有效子任务名称、完整说明与运行期限");
     if (group.children.size >= 2 || records(group).length >= 2 || records(group).some(r => r.taskName === args.task_name)) throw Error("每轮最多两个子任务，名称不能重复");
     const modelLease = createModelLease(group,args.model_selection), childModel = modelLease?.public ?? null;
     const childRequestId = randomUUID(), childMessageId = randomUUID(), childThreadId=randomUUID(),id = randomUUID(), createdAt = Date.now(),root=group.rootGroup??group;
     try{if(root.jobCount>=MAX_RUNS)throw Error('当前根任务树达到32个回合上限');root.tree.checkAdmission(group.treeToken,{threadId:childThreadId,requestId:childRequestId,messageId:childMessageId,toolCallId,taskName:args.task_name,modelIdentity:childModel?.configIdentity??fingerprint({settings:group.childSettings,key:group.key})});}catch(error){if(modelLease)agentModels.close(modelLease);throw error;}
     const run = { requestId: childRequestId, messageId: childMessageId, toolCallId, prompt: args.message, model: childModel?.model ?? settings.model, ...(childModel?{childModel:clone(childModel)}:{}), status: "queued", createdAt,
      parentThreadId: threadId, parentRequestId: requestId, parentMessageId: assistantId, parentSenderId: sender.id,timeoutMs:args.timeout_ms??180000 };
     let child;
     try { child = store.create(childModel?.modelSelection ?? store.read(threadId).modelSelection, c => { c.id=childThreadId;c.title = args.task_name;
      c.subAgent = { version: 1, parentThreadId: threadId, parentRequestId: requestId, parentMessageId: assistantId, creationToolCallId: toolCallId, childRequestId, activeChildRequestId: childRequestId, readOnly: true, status: "queued",configIdentity:group.configIdentity,...(childModel?{childModel:clone(childModel)}:{}),inbox:[] };
      c.messages = [{ id: randomUUID(), role: "user", text: args.message, createdAt, status: "complete" }, { id: childMessageId, role: "assistant", requestId: childRequestId, model: run.model, ...(childModel?{reasoningEffort:childModel.reasoningEffort}:{}), text: "", createdAt, status: "queued" }]; }); }
     catch(error){if(modelLease)agentModels.close(modelLease);throw error;}
     const row = { version: 1, id, taskName: args.task_name, parentThreadId: threadId, parentRequestId: requestId, parentMessageId: assistantId, creationToolCallId: toolCallId,
      childThreadId: child.id, childRequestId, childMessageId, activeChildRequestId: childRequestId, prompt: args.message, model: run.model,...(childModel?{childModel:clone(childModel)}:{}), status: "queued", createdAt, readOnly: true, runs: [run], operations: [],configIdentity:group.configIdentity,treeRootThreadId:root.threadId,treeRootRequestId:root.requestId,treeRootMessageId:root.assistantId,treeRootBranchRevision:root.branchRevision,depth:group.depth+1 };
     const slot = { rowId: id, childThreadId: child.id, active: null, pending: null, jobs: new Map() }; group.children.set(child.id, slot); const job = newJob(group, slot, run,modelLease);
     try { publish(group, message => { message.subagents = [...(message.subagents ?? []), row]; }); } catch (error) { cancelQueued(group, slot, job, error); throw error; }
     startJob(group, slot, job); return { ok: true, created: true, ...observation(group, rowFor(group, child.id)) };
    }
    if (name === "list_agents") { if (Object.keys(args).length) throw Error("列出子任务不需要参数");const agents=historicalRecords(group).filter(row=>row.lifetime!=='chat').slice(-32).map(row=>group.children.has(row.childThreadId)?observation(group,rowFor(group,row.childThreadId)):savedObservation(group,row));if(group.persistentContext)agents.push(...persistent.list(group.persistentContext));if(!group.rootGroup){const ids=new Set(agents.map(value=>value.agent_id));for(const value of group.treeJobs.values())if(!ids.has(value.slot.childThreadId)){const found=treeMember(group,value.slot.childThreadId);if(found){agents.push(observation(found.group,rowFor(found.group,found.slot.childThreadId),found.job.run.requestId));ids.add(found.slot.childThreadId);}}}return{ok:true,status:'complete',scope:group.rootGroup?'direct-children':'root-tree',agents,limits:{depth:2,active:2,members:4,runs:32,persistentMembers:4,persistentMaxLifetimeMs:3600000}}; }
    const followUp = name === "resume_agent" || name === "followup_task",mailbox=name==='send_message';
    const allowed = followUp||mailbox ? ["agent_id", "run_id", "message"] : name === "wait_agent" ? ["agent_id", "run_id", "timeout_ms"] : ["agent_id", "run_id"];
    if (!followUp && !mailbox && !["wait_agent", "interrupt_agent","close_agent"].includes(name) || Object.keys(args).some(k => !allowed.includes(k)) || args.run_id != null && !uuid(args.run_id)) throw Error("未声明的子任务操作");
    if(!uuid(args.agent_id))throw Error('子任务标识无效');
    if(!group.rootGroup&&!group.children.has(args.agent_id)&&['wait_agent','interrupt_agent','close_agent'].includes(name)){
     const found=treeMember(group,args.agent_id,args.run_id);if(!found)throw Error('该后代任务不属于当前根回合');const row=rowFor(found.group,args.agent_id),job=found.job;
     if(name==='interrupt_agent')return{ok:true,cancellationRequested:stopJob(found.group,found.slot,job,reason('ROOT_TREE_INTERRUPT','根 Agent 请求停止此后代')),...observation(found.group,row,job.run.requestId)};
     if(name==='close_agent'){stopJob(found.group,found.slot,job,reason('ROOT_TREE_CLOSED','根 Agent 关闭此后代'));await job.promise;current(group);const closedAt=Date.now();store.updateAgent(args.agent_id,child=>{child.subAgent.closedAt=closedAt;child.subAgent.status='shutdown';});store.updateAgent(found.group.threadId,parent=>{const message=parent.messages.find(value=>value.id===found.group.assistantId&&value.requestId===found.group.requestId),saved=message?.subagents?.find(value=>value.id===row.id&&value.childThreadId===args.agent_id);if(!saved)throw Error('后代关闭的原直属父记录已变化');saved.closedAt=closedAt;saved.status='shutdown';saved.operations.push({id:toolCallId,action:'closeAgent',runId:job.run.requestId,status:'completed',createdAt:closedAt,actorThreadId:threadId});message.subagentsRevision=(message.subagentsRevision??0)+1;});return{ok:true,closed:true,...observation(found.group,rowFor(found.group,args.agent_id),job.run.requestId)};}
     const timeout=args.timeout_ms??10000;if(!Number.isSafeInteger(timeout)||timeout<1||timeout>60000)throw Error('等待时间必须在1到60000毫秒之间');let timer,abortWait;try{await Promise.race([job.promise,new Promise((resolve,reject)=>{timer=setTimeout(resolve,timeout);abortWait=()=>reject(signal.reason??Error('根任务已停止'));signal.addEventListener('abort',abortWait,{once:true});})]);current(group);return{ok:true,timed_out:!job.settled,...observation(found.group,rowFor(found.group,args.agent_id),job.run.requestId)};}finally{clearTimeout(timer);if(abortWait)signal.removeEventListener('abort',abortWait);}
    }
    if(followUp&&(typeof args.message!=='string'||!args.message.trim()||args.message.length>24000||args.message.includes('\0')))throw Error('请提供完整的后续任务说明');
    const row = name==='resume_agent'?resumeOwned(group,args,toolCallId):rowFor(group, args.agent_id), slot = group.children.get(row.childThreadId), previousRun = latestRun(row);
    if(mailbox){
     if(typeof args.message!=='string'||!args.message.trim()||args.message.length>24000||args.message.includes('\0')||args.run_id!=null&&args.run_id!==previousRun.requestId)throw Error('子任务邮箱内容或运行标识无效');
     const child=childFor(group,row);if(child.subAgent.closedAt)throw Error('子任务已关闭');let envelope;
     store.updateAgent(child.id,c=>{c.subAgent.inbox??=[];const prior=c.subAgent.inbox.find(e=>e.parentRequestId===requestId&&e.toolCallId===toolCallId);if(prior){if(prior.message!==args.message)throw Error('同一邮箱请求内容已变化');envelope=prior;return;}if(c.subAgent.inbox.length>=128)throw Error('子任务邮箱已达到保存上限');envelope={id:randomUUID(),parentThreadId:threadId,parentRequestId:requestId,parentMessageId:assistantId,senderThreadId:threadId,recipientThreadId:child.id,recipientRunId:previousRun.requestId,toolCallId,message:args.message,status:'pending',createdAt:Date.now()};c.subAgent.inbox.push(envelope);});
     publish(group,parent=>{const saved=parent.subagents.find(r=>r.id===row.id);if(!saved.operations.some(op=>op.id===toolCallId))saved.operations.push({id:toolCallId,action:'sendMessage',runId:previousRun.requestId,mailboxId:envelope.id,prompt:args.message,status:'completed',delivered:true,deliveryKind:'mailbox',createdAt:envelope.createdAt});});
     return{ok:true,accepted:true,mailbox_id:envelope.id,mailbox_status:envelope.status,startsRun:false,...observation(group,rowFor(group,child.id),previousRun.requestId)};
    }
    if (followUp) {
     if (typeof args.message !== "string" || !args.message.trim() || args.message.length > 24000 || args.message.includes("\0")) throw Error("请提供完整的后续任务说明");
     const priorCall = runsFor(row).find(run => run.toolCallId === toolCallId);
     if (priorCall) {
      if (priorCall.prompt !== args.message || priorCall.action !== (name === "resume_agent" ? "resumeAgent" : "followupTask")) throw Error("同一子任务操作的内容已变化");
      return { ok: true, duplicate: true, ...observation(group, row, priorCall.requestId) };
     }
     if (args.run_id != null && args.run_id !== previousRun.requestId) throw Error("子任务回合已变化，请读取当前状态后发送");
     if (slot.pending || runsFor(row).length >= MAX_RUNS) throw Error("该子任务已有排队指令或达到本轮接续上限");
     if((group.rootGroup??group).jobCount>=MAX_RUNS)throw Error('当前根任务树达到32个回合上限');
     if(childFor(group,row).subAgent.closedAt)throw Error('子任务已关闭');
     const modelLease=createModelLease(group,null,row.childModel??null),childModel=row.childModel??modelLease?.public??null;
     const createdAt = Date.now(), run = { requestId: randomUUID(), messageId: randomUUID(), toolCallId, prompt: args.message, model: childModel?.model ?? row.model ?? settings.model,...(childModel?{childModel:clone(childModel)}:{}), status: "queued", createdAt,
      parentThreadId: threadId, parentRequestId: requestId, parentMessageId: assistantId, parentSenderId: sender.id, timeoutMs:previousRun.timeoutMs??180000,action: name === "resume_agent" ? "resumeAgent" : "followupTask",mailboxPredecessor:{requestId:previousRun.requestId,parentThreadId:previousRun.parentThreadId??row.parentThreadId,parentRequestId:previousRun.parentRequestId??row.parentRequestId,parentMessageId:previousRun.parentMessageId??row.parentMessageId} };
     try{store.updateAgent(row.childThreadId, child => { if(childModel){child.modelSelection=clone(childModel.modelSelection);child.subAgent.childModel=clone(childModel);}child.messages.push({ id: randomUUID(), role: "user", text: args.message, createdAt, status: "complete", parentToolCallId: toolCallId },
      { id: run.messageId, role: "assistant", requestId: run.requestId, model: run.model,...(childModel?{reasoningEffort:childModel.reasoningEffort}:{}), text: "", createdAt, status: "queued" }); child.subAgent.pendingChildRequestId = run.requestId; });}
     catch(error){if(modelLease)agentModels.close(modelLease);throw error;}
     const job = newJob(group, slot, run,modelLease);
     try { publish(group, message => { const saved = message.subagents.find(r => r.id === row.id); saved.runs = [...runsFor(saved), run]; saved.activeChildRequestId = run.requestId; saved.status = "queued"; delete saved.error; delete saved.completedAt;
      if(childModel){saved.childModel=clone(childModel);saved.model=childModel.model;}
      saved.operations = [...(saved.operations ?? []), { id: toolCallId, action: run.action, runId: run.requestId, prompt: args.message, status: "inProgress", createdAt }]; }); }
     catch (error) { cancelQueued(group, slot, job, error); throw error; }
     const queued = slot.active != null && !slot.active.settled; if (queued) slot.pending = job; else startJob(group, slot, job);
     return { ok: true, queued, delivered: job.started, ...observation(group, rowFor(group, row.childThreadId), run.requestId) };
    }
    if(name==='close_agent'){
     if(args.run_id!=null&&args.run_id!==previousRun.requestId)throw Error('子任务回合已变化');
     for(const job of slot.jobs.values())stopJob(group,slot,job,reason('CHILD_CLOSED','父 Agent 关闭此子任务'));
     await Promise.allSettled([...slot.jobs.values()].map(job=>job.promise));current(group);const closedAt=Date.now();
     store.updateAgent(row.childThreadId,child=>{child.subAgent.closedAt=closedAt;child.subAgent.status='shutdown';});publish(group,parent=>{const r=parent.subagents.find(r=>r.id===row.id);r.closedAt=closedAt;r.status='shutdown';r.operations.push({id:toolCallId,action:'closeAgent',runId:previousRun.requestId,status:'completed',createdAt:closedAt});});
     return{ok:true,closed:true,...observation(group,rowFor(group,row.childThreadId),previousRun.requestId)};
    }
    const run = args.run_id == null ? previousRun : runsFor(row).find(run => run.requestId === args.run_id), job = run && slot.jobs.get(run.requestId);
    if (!job) throw Error("子任务回合不属于当前父回合");
    if (name === "interrupt_agent") { const cancellationRequested = stopJob(group, slot, job, reason("CHILD_INTERRUPT", "父 Agent 请求停止此子任务")); return { ok: true, cancellationRequested, ...observation(group, rowFor(group, row.childThreadId), run.requestId) }; }
    const timeout = args.timeout_ms ?? 10000; if (!Number.isSafeInteger(timeout) || timeout < 1 || timeout > 60000) throw Error("等待时间必须在1到60000毫秒之间");
    let waitTimer, abortWait;
    try { await Promise.race([job.promise, new Promise((resolve, reject) => { waitTimer = setTimeout(resolve, timeout); abortWait = () => reject(signal.reason ?? Error("父任务已停止")); signal.addEventListener("abort", abortWait, { once: true }); })]);
     current(group); return { ok: true, timed_out: !job.settled, ...observation(group, rowFor(group, row.childThreadId), run.requestId) }; }
    finally { clearTimeout(waitTimer); if (abortWait) signal.removeEventListener("abort", abortWait); }
   },
   async close() { if (group.closing) return;if(group.persistentContext)persistent.detach(group.persistentContext);group.closing = true; signal.removeEventListener("abort", abort); stopAll(group, reason("PARENT_FINISHED", "父回复已结束，子任务收口"));
    if(!group.rootGroup)group.tree.revoke(group.treeToken,'CHILD_TREE_ROOT_FINISHED');await Promise.allSettled([...group.children.values()].flatMap(slot => [...slot.jobs.values()].map(job => job.promise)));group.key='';if(!group.rootGroup)group.tree.finishRoot(group.treeToken);groups.delete(requestId); }
  };
  group.api=api;return api;
 }
 ipcMain.handle("rea:chat:subagent-read", (event, input) => {
  trusted(event);
  const ancestry=input?.ancestry??[];if (!object(input) || Object.keys(input).some(k => !["id", "messageId", "requestId", "agentId", "childRequestId","ancestry"].includes(k)) || !uuid(input.id) || !uuid(input.agentId)||!Array.isArray(ancestry)||ancestry.length>1) throw Error("请先打开根聊天，再读取其子任务");
  const edges=[...ancestry,{id:input.id,messageId:input.messageId,requestId:input.requestId,agentId:input.agentId,childRequestId:input.childRequestId}];for(const edge of edges)if(!object(edge)||Object.keys(edge).some(key=>!["id","messageId","requestId","agentId","childRequestId"].includes(key))||![edge.id,edge.messageId,edge.requestId,edge.agentId,edge.childRequestId].every(uuid))throw Error('子任务读取路径无效');
  const root=store.read(edges[0].id);if(root.subAgent||root.archived||!events.isReader(event.sender,root.id))throw Error('请先打开原根聊天');let parent=root,result;
  for(const edge of edges){if(parent.id!==edge.id)throw Error('子任务读取路径越过直属父任务');const message=parent.messages.find(value=>value.id===edge.messageId&&value.requestId===edge.requestId),row=message?.subagents?.find(value=>value.childThreadId===edge.agentId&&value.childRequestId===edge.childRequestId);if(parent.archived||!row||row.parentThreadId!==parent.id||row.parentMessageId!==message.id||row.parentRequestId!==message.requestId)throw Error('子任务不属于此父回复的真实历史');const child=childFor({threadId:parent.id},row),visible=projectSubagentViewer(child,row);if(edges.length===1&&row.lifetime==='chat'&&persistent)persistent.observeReader(event.sender,root,row);result={version:1,parentThreadId:parent.id,parentMessageId:message.id,parentRequestId:message.requestId,record:clone(row),thread:hydrate(visible),canInteract:false,...(edges.length===1&&row.lifetime==='chat'&&persistent?{persistentStop:persistent.stopState(root,row),persistentRecovery:persistent.recoveryState(root,row)}:{})};parent=visible;}
  return result;
 });
 ipcMain.handle("rea:chat:subagent-interrupt",(event,input)=>{
  trusted(event);if(!persistent||!object(input)||!uuid(input.id)||!events.isReader(event.sender,input.id))throw Error('请先打开这个长期子任务的原父聊天');
  return persistent.stopFromReader(input);
 });
 for(const [channel,method] of [["rea:chat:subagent-restore-queued","restoreQueuedFromReader"],["rea:chat:subagent-cancel-queued","cancelQueuedFromReader"]])ipcMain.handle(channel,(event,input)=>{
  trusted(event);if(!persistent||!object(input)||!uuid(input.id)||!events.isReader(event.sender,input.id))throw Error('请先打开这条已接受队列的原父聊天');
  return persistent[method](input);
 });
 return { forReply, shutdown:()=>persistent?.shutdown(), activePersistentTasks:threadId=>persistent?.activeCount(threadId)??0 };
}
function combineSubagentTools(base, agent) {
 if (!agent) return base;
 return { ...base, async definitions() { return [...await base.definitions(), ...agent.definitions()]; },
  configurationIdentity: () => hash([base.configurationIdentity?.(), agent.configurationIdentity()]),beforeModelRound:agent.beforeModelRound,
  execute: (name, args, options) => DEFINITIONS.some(t => t.name === name) ? agent.execute(name, args, options) : base.execute(name, args, options), close: () => base.close?.() };
}
module.exports = { createChatSubagents, combineSubagentTools, DEFINITIONS, recoverStoredSubagentState, projectSubagentViewer,childMailboxBelongsToRun };
