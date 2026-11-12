import { HD as BackgroundAgentOpener, UD as initializeAgentOpener, $c as OriginalMarkdown, el as initializeMarkdown,
  zVt as ErrorBoundary, VVt as initializeErrorBoundary } from "./app-initial-feb30b196d11.js";
import { ReaMultiAgentAction, initializeReaMultiAgentAction, ReaSubagentActivity, initializeReaSubagentActivity } from "./subagent-activity-chip-group-a0fc2223efe0.js";
import { MN as Dialog, IN as initializeDialog, wN as DialogBody, AN as initializeDialogBody, DN as DialogSection,
  EN as DialogHeader, FN as DialogTitle, T6 as Button, tkt as initializeButton, D6 as initializeButtonStyles } from "./app-shared-2cae01273bae.js";

// Long-lived state uses its own saved message revision, including after the
// parent is complete. It cannot replace reply text, status, drafts or branches.
export function applyPersistentSubagentState(thread,event){
  if(!thread||thread.subAgent||thread.archived||event?.type!=="subagent-state"||event.threadId!==thread.id
    ||event.branchRevision!==(thread.replyVariants?.revision??0)||!Number.isSafeInteger(event.subagentsRevision)||!Array.isArray(event.subagents)||event.subagents.length>6
    ||event.agentMailbox!=null&&(!Array.isArray(event.agentMailbox)||event.agentMailbox.length>128))return thread;
  const index=thread.messages.findIndex(message=>message.id===event.assistantId&&message.requestId===event.requestId&&message.role==="assistant");
  if(index<0)return thread;const message=thread.messages[index];if(event.subagentsRevision<=(message.subagentsRevision??0))return thread;
  const incoming=event.subagents.filter(row=>row.lifetime==="chat"),ids=new Set();
  for(const row of incoming){if(row.version!==1||row.readOnly!==true||row.parentThreadId!==thread.id||row.parentRequestId!==message.requestId||row.parentMessageId!==message.id
    ||typeof row.persistentEdgeId!=="string"||typeof row.childThreadId!=="string"||!Array.isArray(row.runs)||row.runs.length>32||ids.has(row.childThreadId))return thread;
    ids.add(row.childThreadId);const old=message.subagents?.find(value=>value.childThreadId===row.childThreadId);
    if(old&&(["persistentEdgeId","creationToolCallId","childRequestId","creationParentRequestId","creationParentMessageId","configIdentity","deadlineAt"].some(key=>old[key]!==row[key])
      ||JSON.stringify(old.childModel)!==JSON.stringify(row.childModel)))return thread;
  }
  const rows=(message.subagents??[]).map(row=>row.lifetime==="chat"?incoming.find(value=>value.childThreadId===row.childThreadId)??row:row);
  for(const row of incoming)if(!rows.some(value=>value.childThreadId===row.childThreadId))rows.push(row);
  const mailbox=(event.agentMailbox??[]).filter(envelope=>envelope.edgeId&&incoming.some(row=>row.persistentEdgeId===envelope.edgeId&&row.childThreadId===envelope.senderThreadId&&row.runs.some(run=>run.requestId===envelope.senderRunId))
    &&envelope.parentThreadId===thread.id&&envelope.parentMessageId===message.id&&envelope.parentRequestId===message.requestId);
  const previousMailbox=message.agentMailbox??[],mergedMailbox=[...previousMailbox.filter(envelope=>!mailbox.some(value=>value.id===envelope.id)),...mailbox];
  return{...thread,messages:thread.messages.map((value,at)=>at===index?{...value,subagents:rows,subagentsRevision:event.subagentsRevision,agentMailbox:mergedMailbox}:value)};
}

export function readChatSubagents(message, threadId) {
  return (message?.subagents ?? []).filter(row => row.version === 1 && row.parentThreadId === threadId
    && row.parentMessageId === message.id && row.parentRequestId === message.requestId && row.readOnly === true
    && typeof row.childThreadId === "string" && typeof row.childRequestId === "string").slice(0, 6);
}

export function ChatSubagents({ React, message, threadId, onOpen, extrasOnly = false }) {
  initializeAgentOpener(); initializeReaMultiAgentAction(); initializeReaSubagentActivity(); initializeErrorBoundary();
  const h=React.createElement, rows=readChatSubagents(message,threadId);
  const opener=React.useMemo(()=>({canOpen:id=>rows.some(row=>row.childThreadId===id),open:id=>{const row=rows.find(row=>row.childThreadId===id);if(row)onOpen(row);}}),[message.subagents,threadId,onOpen]);
  // With the original activity chain mounted, its subagent chips already show
  // each child; this block then keeps only follow-up operations, mailbox
  // messages, long-lived status and errors that the chips don't carry.
  const hasExtras=row=>row.lifetime==="chat"||row.error||(row.operations??[]).some(operation=>["sendMessage","followupTask","resumeAgent","closeAgent"].includes(operation.action))
    ||(message.agentMailbox??[]).some(envelope=>envelope.senderThreadId===row.childThreadId&&envelope.parentRequestId===message.requestId);
  if(!rows.length||extrasOnly&&!rows.some(hasExtras))return null;
  return h(BackgroundAgentOpener.Provider,{value:opener},h("div",{"data-chatnpd-subagents":message.id,className:"min-w-0 py-2"},
    h(ErrorBoundary,{fallback:h("p",{className:"text-size-chat text-tertiary"},"子任务状态暂时无法显示，请重新打开聊天")},
      ...rows.filter(row=>!extrasOnly||hasExtras(row)).map(row=>h(React.Fragment,{key:row.id},
        extrasOnly?null:h(ReaMultiAgentAction,{conversationId:threadId,items:[{id:row.id,type:"multi-agent-action",action:row.creationAction??"spawnAgent",status:"completed",senderThreadId:threadId,
          receiverThreads:[{threadId:row.childThreadId,thread:{id:row.childThreadId,agentNickname:row.taskName,agentRole:"read_only"}}],prompt:row.prompt,model:row.model,
          agentsStates:{[row.childThreadId]:{status:row.status==="stopping"?"running":row.status==="queued"?"pendingInit":row.status}}}]}),
        ...(row.operations??[]).filter(operation=>["sendMessage","followupTask","resumeAgent","closeAgent"].includes(operation.action)).slice(-31).map(operation=>
          h(React.Fragment,{key:operation.id},
            h(ReaMultiAgentAction,{conversationId:threadId,items:[{id:operation.id,type:"multi-agent-action",action:operation.action,status:operation.status,
              senderThreadId:operation.actorThreadId??threadId,receiverThreads:[{threadId:row.childThreadId,thread:{id:row.childThreadId,agentNickname:row.taskName,agentRole:"read_only"}}],
              prompt:operation.prompt,model:row.model,agentsStates:{}}]}),
            operation.delivered===true?h(ReaSubagentActivity,{item:{type:"subagent-activity",id:operation.id+":message",agentThreadId:row.childThreadId,isMessage:true,displayName:row.taskName}}):null)),
        ...(message.agentMailbox??[]).filter(envelope=>envelope.senderThreadId===row.childThreadId&&envelope.parentRequestId===message.requestId).map(envelope=>h("div",{key:envelope.id,className:"min-w-0 pl-6 py-1"},h(ReaSubagentActivity,{item:{type:"subagent-activity",id:envelope.id,agentThreadId:row.childThreadId,isMessage:true,displayName:row.taskName}}),h("p",{className:"text-size-chat text-secondary whitespace-pre-wrap"},envelope.message),h("p",{className:"text-xs text-tertiary",role:"status"},envelope.status==="read"?"已加入父 Agent 的下一次请求上下文":"消息已保存，等待父 Agent 的下一次请求"))),
        extrasOnly?null:h(ReaSubagentActivity,{item:{type:"subagent-activity",id:row.id+":activity",agentThreadId:row.childThreadId,isMessage:false,displayName:row.taskName,
          displayStatus:row.status==="completed"?"completed":row.status==="interrupted"||row.status==="errored"?"interrupted":"active"}}),
        row.lifetime==="chat"?h("p",{className:"text-xs text-tertiary pl-6",role:"status"},`长期只读任务 · ${{completed:"已完成",interrupted:"已中断，需明确接续",stopping:"正在停止",queued:"等待前一回合结束",running:"可在父回复正常完成后继续",errored:"任务出错",shutdown:"已关闭"}[row.status]??"状态暂未确认"}${Number.isFinite(row.deadlineAt)?` · 期限 ${new Date(row.deadlineAt).toLocaleTimeString()}`:""}`):null,
        row.error?h("p",{className:"text-size-chat text-tertiary pl-6",role:"status"},row.error):null)))));
}

export function ChatSubagentPanel({ React, selection, api, isCurrent, onClose }) {
  initializeDialog();initializeDialogBody();initializeMarkdown();initializeButton();initializeButtonStyles();
  const h=React.createElement,[value,setValue]=React.useState(null),[error,setError]=React.useState(""),[nested,setNested]=React.useState(null),[stopPending,setStopPending]=React.useState(false),[stopStatus,setStopStatus]=React.useState(""),[recoveryPending,setRecoveryPending]=React.useState(false),[recoveryStatus,setRecoveryStatus]=React.useState(""),[recoveryRefresh,setRecoveryRefresh]=React.useState(0);
  React.useEffect(()=>{setNested(null);if(!selection)return;let disposed=false,timer=null,inFlight=false,attempts=0;setValue(null);setError("");setStopPending(false);setStopStatus("");setRecoveryPending(false);setRecoveryStatus("");
    const request={id:selection.parentThreadId,messageId:selection.parentMessageId,requestId:selection.parentRequestId,agentId:selection.childThreadId,childRequestId:selection.childRequestId,...(selection.ancestry?.length?{ancestry:selection.ancestry}:{})};
    async function read(){if(disposed||inFlight||!isCurrent(selection))return;const long=selection.lifetime==="chat";if(attempts++>=(long?1810:100)){if(long)setError("长期任务状态刷新已暂停，关闭后重新打开可读取当前状态");return;}inFlight=true;let timeout;
      try{const next=await Promise.race([api.readSubagent(request),new Promise((resolve,reject)=>{timeout=setTimeout(()=>reject(Error("子任务历史读取超时")),30000);})]);
        if(disposed||!isCurrent(selection))return;if(next.parentThreadId!==request.id||next.parentMessageId!==request.messageId||next.parentRequestId!==request.requestId||next.record.childThreadId!==request.agentId||next.canInteract!==false)throw Error("子任务记录归属无法核对");
        setValue(next);setError("");if(["queued","running","stopping"].includes(next.record.status)||next.persistentRecovery?.status==="queued")timer=setTimeout(read,2000);
      }catch(failure){if(!disposed)setError(failure.message??"子任务历史暂时无法读取");}
      finally{clearTimeout(timeout);inFlight=false;}}
    void read();return()=>{disposed=true;clearTimeout(timer);};
  },[selection?.childThreadId,selection?.parentRequestId,recoveryRefresh]);
  async function recoverQueue(action){
    const recovery=value?.persistentRecovery,method=action==="restore"?api.restoreQueuedSubagent:api.cancelQueuedSubagent;
    if(recoveryPending||!isCurrent(selection)||typeof method!=="function"||recovery?.[action==="restore"?"canRestore":"canCancel"]!==true)return;
    const request={...recovery.request,operationId:crypto.randomUUID()};setRecoveryPending(true);setRecoveryStatus(action==="restore"?"正在恢复这条已接受的后续指令…":"正在取消这条尚未启动的后续指令…");
    try{const result=await method(request);if(!isCurrent(selection))return;
      if(result.scope!=="accepted-queued-run-only"||result.run_id!==request.runId||result.agent_id!==request.agentId||result.accepted!==true)throw Error("队列恢复结果归属无法核对");
      setRecoveryStatus(action==="cancel"&&result.cancelled?"这条队列已取消，原任务说明保留":result.delivered?"原队列已启动，等待实际完成":result.queued?"恢复决定已保存，等待可用任务槽":result.status==="completed"&&result.settled?"这条队列已实际完成":"恢复决定已保存，请读取当前任务状态");
      setRecoveryRefresh(value=>value+1);
    }catch(failure){if(isCurrent(selection))setRecoveryStatus("操作结果未确认，请关闭后重开核对；没有自动重复提交");}
  }
  if(nested)return h(ChatSubagentPanel,{React,selection:nested,api,isCurrent:()=>isCurrent(selection),onClose:()=>setNested(null)});
  return h(Dialog,{open:selection!=null,onOpenChange:open=>{if(!open)onClose();},size:"default",dialogCloseLabel:"返回父聊天",children:h(DialogBody,{className:"min-h-0 max-h-[75vh] overflow-y-auto",
    children:[h(DialogSection,{key:"heading",children:h(DialogHeader,{title:h(DialogTitle,{children:selection?.taskName??"子任务"}),titleSize:"base"})}),
      h(DialogSection,{key:"body",children:h("div",{"data-chatnpd-subagent-panel":selection?.childThreadId,"data-can-interact":"false",className:"flex min-w-0 flex-col gap-5"},
        value?h("p",{className:"text-sm text-secondary",role:"status"},`${value.record.taskName} · ${({queued:"后续指令等待执行",running:"正在运行",stopping:"正在停止",completed:"已完成",interrupted:"已中断",errored:"出错",shutdown:"已关闭"})[value.record.status]??"状态未知"} · ${value.record.childModel?.model??value.record.model??"模型未知"} · ${value.record.lifetime==="chat"?"长期只读任务":"只读任务"}${value.record.lifetime==="chat"&&Number.isFinite(value.record.deadlineAt)?` · 创建时期限 ${new Date(value.record.deadlineAt).toLocaleString()}`:""}`):null,
        value?.persistentRecovery?h("div",{className:"flex flex-col items-start gap-2","data-chatnpd-agent-queued-recovery":value.persistentRecovery.request?.runId},
          h("p",{className:"text-sm text-secondary",role:"status"},value.persistentRecovery.status==="queued"?"已接受的后续指令正在等待可用任务槽":"应用重启前已经接受一条后续指令，尚未启动"),
          h("p",{className:"text-xs text-tertiary"},value.persistentRecovery.instruction),
          h("div",{className:"flex flex-wrap gap-2"},
            typeof api.restoreQueuedSubagent==="function"?h(Button,{variant:"secondary",size:"sm",disabled:recoveryPending||value.persistentRecovery.canRestore!==true,onClick:()=>recoverQueue("restore"),children:"恢复已排队后续任务"}):null,
            typeof api.cancelQueuedSubagent==="function"?h(Button,{variant:"secondary",size:"sm",disabled:recoveryPending||value.persistentRecovery.canCancel!==true,onClick:()=>recoverQueue("cancel"),children:"取消这条排队任务"}):null),
          !value.persistentRecovery.canRestore&&!value.persistentRecovery.canCancel?h("p",{className:"text-xs text-tertiary"},"当前拥有者、模型、父回合或期限条件不满足，请核对原聊天状态。"):null,
          recoveryStatus?h("p",{className:"text-xs text-tertiary",role:"status"},recoveryStatus):null):recoveryStatus?h("p",{className:"text-xs text-tertiary",role:"status"},recoveryStatus):null,
        value?.persistentStop&&typeof api.interruptSubagent==="function"?h("div",{className:"flex flex-col items-start gap-2"},
          h(Button,{variant:"secondary",size:"sm",disabled:stopPending||value.persistentStop.canStop!==true,onClick:async()=>{
            if(stopPending||!isCurrent(selection)||value.persistentStop.canStop!==true)return;const request={...value.persistentStop.request,operationId:crypto.randomUUID()};setStopPending(true);setStopStatus("正在提交所选回合的停止请求…");
            try{const result=await api.interruptSubagent(request);if(!isCurrent(selection))return;if(result.run_id!==request.runId||result.agent_id!==request.agentId||result.scope!=="selected-run-only")throw Error("停止结果的回合无法核对");setStopStatus(result.cancellationRequested?"停止已请求，等待该回合实际结束":result.alreadyEnded?"所选回合已结束，没有停止后来的回合":"所选回合状态未确认，请关闭后重开核对");const next=await api.readSubagent({id:selection.parentThreadId,messageId:selection.parentMessageId,requestId:selection.parentRequestId,agentId:selection.childThreadId,childRequestId:selection.childRequestId});if(isCurrent(selection))setValue(next);
            }catch(failure){if(isCurrent(selection))setStopStatus("停止结果未确认，请关闭后重开核对；没有自动重复提交");}
          },children:"停止此子任务回合"}),
          h("p",{className:"text-xs text-tertiary"},value.persistentStop.queuedSuccessorRetained?"只停止所选回合；已经排队的后续指令保留，前一回合实际结束后才会继续。":"只停止所选原回合；不会停止后来新建的回合。"),
          stopStatus?h("p",{className:"text-xs text-tertiary",role:"status"},stopStatus):null):null,
        ...(value?.thread.messages??[]).map(message=>h("article",{key:message.id,"data-message-author-role":message.role,className:"min-w-0"},h("p",{className:"text-xs text-tertiary mb-2"},message.role==="user"?message.agentMailboxId?"父 Agent 消息":"任务说明":"子 Agent"),
          message.text?h(OriginalMarkdown,{children:message.text,hostId:"local",conversationId:value.thread.id}):["streaming","queued"].includes(message.status)?h("span",{className:"text-size-chat text-tertiary"},message.status==="queued"?"后续指令等待前一任务结束…":"正在处理子任务…"):null,
          message.error?h("p",{className:"text-size-chat text-tertiary",role:"status"},message.error):null,
          h(ChatSubagents,{React,message,threadId:value.thread.id,onOpen:row=>{if((selection.ancestry?.length??0)>=1)return;setNested({...row,ancestry:[{id:selection.parentThreadId,messageId:selection.parentMessageId,requestId:selection.parentRequestId,agentId:selection.childThreadId,childRequestId:selection.childRequestId}]});}}))),
        error?h("p",{role:"alert",className:"text-sm text-danger"},error):null)})]})});
}
