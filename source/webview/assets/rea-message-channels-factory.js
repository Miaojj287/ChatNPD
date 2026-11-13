import { readChatMcpFormDraft, saveChatMcpFormDraft, answerChatMcpFormDraft } from "./rea-channel-chat-elicitation-draft.js";
import {readWorkChannelOutputs} from "./rea-message-channels-work-outputs.js";
import {workChannelApprovals,decideWorkChannelApproval} from "./rea-message-channels-work-approvals.js";
import {workChannelInputs,saveWorkChannelInputDraft,answerWorkChannelInput} from "./rea-message-channels-work-user-input.js";
import { createChannelChatSessions } from "./rea-message-channels-chat-session.js";
import { workChannelContent } from "./rea-channel-public-content.js";
import { prepareWorkChannelMessage,verifyWorkChannelMessage } from "./rea-message-channels-work-attachments.js";
import { LW as initializeOriginalCreation, RW as startOriginalConversation, irr as getOriginalManager, Xzn as readOriginalResumeInputs, Zzn as initializeOriginalResumeInputs } from "./app-initial-feb30b196d11.js";

const operations=new Set(["create","list","verify","resume","send","status","stop","outputs","approvals","approve","inputs","input-draft","input-answer","form-read","form-draft","form-answer"]);
const operationFields={create:["cwd","title","mode"],list:[],verify:["sessionId"],resume:["sessionId","cwd"],send:["sessionId","text","clientMessageId","createdAt","attachmentTicket"],status:["sessionId","turnId"],stop:["sessionId","turnId"],outputs:["sessionId","turnId","clientMessageId"],approvals:["sessionId","turnId","clientMessageId"],approve:["sessionId","turnId","clientMessageId","approvalId","approved"],inputs:["sessionId","turnId","clientMessageId"],"input-draft":["sessionId","turnId","clientMessageId","inputId","draft","expectedDraftToken"],"input-answer":["sessionId","turnId","clientMessageId","inputId","draft","expectedDraftToken"],"form-read":["sessionId","turnId","clientMessageId","inputId","formToken","schema","createdAt","expiresAt"],"form-draft":["sessionId","turnId","clientMessageId","inputId","formToken","schema","createdAt","expiresAt","fieldName","value","expectedDraftToken"],"form-answer":["sessionId","turnId","clientMessageId","inputId","formToken","schema","createdAt","expiresAt","action","expectedDraftToken","expectedContent","scopeReplyPermit"]};
const error=(code,message)=>Object.assign(new Error(message),{code});
const chatSessions=createChannelChatSessions({api:()=>window.electronBridge?.reaChat});
const assertId=value=>{if(typeof value!=="string"||!value.trim()||value.length>256||/[\x00-\x1f\x7f]/.test(value))throw error("invalid_id","桌面会话标识无效");};
function failedTurnDetails(turn){
  const message=typeof turn?.error?.message==="string"?turn.error.message:"";
  if(message.includes("stream disconnected before completion")||message.includes("stream closed before response.completed"))return {code:"turn_stream_incomplete",message:"模型服务的回复流在完成前中断，本回合未完成。请检查模型连接后在桌面重试。"};
  return {code:"turn_failed",message:"桌面回合失败，请在对应聊天查看错误。"};
}

/** Original callbacks stay on kg(scope,local); bounded results cross appActions. */
export async function runDesktopChannelAction(scope,request,isCurrent=()=>true){
  const bridge=window.electronBridge?.reaMessageChannels;
  if(!operations.has(request?.operation))throw error("invalid_operation","未知桌面频道操作");
  const claim={type:"claim-original-action",operation:request.operation,actionPermit:request.actionPermit};
  for(const key of operationFields[request.operation])if(request[key]!==undefined)claim[key]=request[key];
  if(!bridge||await bridge.request(claim)!==true)throw error("operation_owner_invalid","此请求没有本机消息频道授权");
  initializeOriginalCreation();initializeOriginalResumeInputs();
  if (["form-read","form-draft","form-answer"].includes(request.operation)) {
    if (!request.sessionId?.startsWith("chat:")) throw error("invalid_session", "插件表单只支持普通Chat");
    const action = {"form-read":readChatMcpFormDraft,"form-draft":saveChatMcpFormDraft,"form-answer":answerChatMcpFormDraft}[request.operation];
    try { return await action(scope,request,window.electronBridge?.reaChat,isCurrent); }
    catch (cause) {
      const rejected=request.operation!=="form-answer"||cause?.definitelyNotSubmitted===true||cause?.operationRejected===true;
      return {status:rejected?"error":"outcome-unknown",sessionId:request.sessionId,turnId:request.turnId,inputId:request.inputId,
        code:rejected?(cause?.code??"channel_form_invalid"):"channel_form_outcome_unknown",
        message:rejected?(cause?.message??"插件字段未保存，请重新读取表单。") : "插件回答结果未确认，请在桌面检查；不会自动重发。",
        definitelyNotSubmitted:rejected,submitted:!rejected};
    }
  }
  if(request.operation==="create"&&request.mode==="chat"||request.operation!=="list"&&request.sessionId?.startsWith("chat:"))return chatSessions.run(request,isCurrent);
  const original=await runOriginalDesktopChannelAction({scope,request,isCurrent,getManager:getOriginalManager,readResumeInputs:readOriginalResumeInputs,startOriginalConversation});
  if(request.operation!=="list"||original.status!=="ready")return original;
  const chat=await chatSessions.run({operation:"list"},isCurrent);
  if(chat.status!=="ready")return chat;
  return {...original,sessions:[...chat.sessions,...original.sessions.map(session=>({...session,mode:"work"}))]};
}

export async function createDesktopChannelSession(scope,request,isCurrent=()=>true){
  const bridge=window.electronBridge?.reaMessageChannels;
  if(!bridge||await bridge.request({type:"claim-original-creation",creationPermit:request?.creationPermit,cwd:request?.cwd,title:request?.title})!==true)throw error("operation_owner_invalid","此请求没有本机消息频道创建授权");
  initializeOriginalCreation();
  return runOriginalChannelCreation({scope,request,isCurrent,startOriginalConversation});
}

export async function runOriginalChannelCreation({scope,request,isCurrent,startOriginalConversation}){
  if(!scope||typeof scope.get!=="function")throw error("desktop_unavailable","ChatNPD 主窗口会话上下文尚未就绪");
  if(typeof request?.cwd!=="string"||!request.cwd.startsWith("/")||request.cwd.length>4096||/[\0\r\n]/.test(request.cwd))throw error("invalid_workspace","频道工作目录无效");
  if(typeof request.title!=="string"||!request.title.trim()||request.title.length>160)throw error("invalid_title","频道会话名称无效");
  const assertCurrent=()=>{if(!isCurrent())throw error("desktop_changed","ChatNPD 主窗口上下文已变化，请重试");};
  assertCurrent();
  const result=await startOriginalConversation(scope,"local",{
    input:[],cwd:request.cwd,workspaceRoots:[request.cwd],workspaceKind:"project",
    mode:"default",threadStartKind:"default",threadSource:"user",initialTitle:request.title,
    useAppServerPermissionDefault:true,multiAgentMode:"explicitRequestOnly"
  },{assertRequestCurrent:assertCurrent});
  const sessionId=typeof result?.conversationId==="string"?result.conversationId:null;
  const firstTurnStatus=result?.firstTurn?.status??null;
  const firstTurnMessage=typeof result?.firstTurn?.message==="string"?result.firstTurn.message.slice(0,2000):null;
  const contextChanged=!isCurrent();
  return {status:result?.status==="created"&&!contextChanged?"created":"outcome-unknown",sessionId,firstTurnStatus,firstTurnMessage,contextChanged};
}

export async function runOriginalDesktopChannelAction({scope,request,isCurrent=()=>true,getManager,readResumeInputs,startOriginalConversation}){
  let accepted=null,sendDispatched=false;
  const held=[];const hold=async promise=>{const value=await promise;if(typeof value?.[Symbol.dispose]==="function")held.push(value);return value;};
  const current=()=>{if(!isCurrent())throw error("desktop_changed","ChatNPD 主窗口上下文已变化");};
  try{
    if(!scope||typeof scope.get!=="function")throw error("desktop_unavailable","ChatNPD 主窗口会话上下文尚未就绪");
    if(!operations.has(request?.operation))throw error("invalid_operation","未知桌面频道操作");
    current();
    if(request.operation==="create")return await runOriginalChannelCreation({scope,request,isCurrent,startOriginalConversation});
    const manager=getManager(scope,"local");
    if(request.operation==="list"){
      const entries=await hold(manager.getForkTitleEntries());current();
      const unique=[...new Map((entries??[]).map(entry=>[entry.conversationId,entry])).values()].slice(0,100);
      const results=await Promise.allSettled(unique.map(async entry=>{
        const metadata=await hold(manager.getCachedConversationMetadata(entry.conversationId));
        const execution=metadata==null?null:await hold(manager.getThreadExecutionState(entry.conversationId));
        return {sessionId:entry.conversationId,title:metadata?.title??entry.title??"未命名聊天",cwd:metadata?.cwd??null,loaded:metadata!=null,active:execution?.inProgress===true};
      }));for(const result of results)if(result.status==="rejected")throw result.reason;current();return {status:"ready",sessions:results.map(result=>result.value)};
    }
    assertId(request.sessionId);
    let metadata=await hold(manager.getCachedConversationMetadata(request.sessionId));
    let context=await hold(manager.getFollowUpContext(request.sessionId,false));current();
    if(request.operation==="resume"||(request.operation==="send"&&context?.needsResume)){
      if(context?.ephemeral||context?.mode==="durable")throw error("session_unavailable","请选择本机持久聊天");
      const resumed=await hold(manager.resumeConversation({conversationId:request.sessionId,model:null,reasoningEffort:null,workspaceRoots:request.cwd?[request.cwd]:context?.cwd?[context.cwd]:[],useAppServerPermissionDefault:true,collaborationMode:context?.latestCollaborationMode??null,showThreadGoalResumeConfirmation:false},{readResumeInputs:readResumeInputs(scope,"local")}));
      current();
      if(resumed?.status!=="ready")return {status:"not-ready",sessionId:request.sessionId,reason:resumed?.reason??"resume-unconfirmed"};
      metadata=await hold(manager.getCachedConversationMetadata(request.sessionId));context=await hold(manager.getFollowUpContext(request.sessionId,false));current();
    }
    if(!metadata||!context||context.ephemeral||context.mode==="durable"){
      if(request.operation==="verify")return {status:"ready",sessionId:request.sessionId,available:false,loaded:!!metadata};
      throw error("session_unavailable","该桌面聊天尚未加载");
    }
    if(request.operation==="verify"||request.operation==="resume")return {status:"ready",sessionId:request.sessionId,available:true,loaded:true};
    if(request.operation==="send"){
      if(typeof request.text!=="string"||!request.text.trim()&&!request.attachmentTicket||request.text.length>24000)throw error("invalid_text","频道消息无效");
      assertId(request.clientMessageId);
      const execution=await hold(manager.getThreadExecutionState(request.sessionId));current();
      if(execution?.inProgress)throw error("session_busy","该桌面聊天正在执行，请稍后再发送");
      const prepared=await prepareWorkChannelMessage(request,context,current);current();
      const latest=await hold(manager.getThreadExecutionState(request.sessionId));current();
      if(latest?.inProgress||latest?.latestModel!==execution?.latestModel||latest?.latestReasoningEffort!==execution?.latestReasoningEffort)throw error("session_changed","附件准备期间工作会话状态已变化，消息未提交");
      await verifyWorkChannelMessage(request,current);
      const restore={id:request.clientMessageId,text:request.text,createdAt:request.createdAt,cwd:context.cwd,context:prepared.messageContext};
      sendDispatched=true;
      const result=await hold(manager.startTurn(request.sessionId,{request:{threadId:request.sessionId,input:prepared.input,clientUserMessageId:request.clientMessageId,multiAgentMode:"explicitRequestOnly",collaborationMode:context.latestCollaborationMode,model:context.latestCollaborationMode?null:execution?.latestModel,effort:execution?.latestReasoningEffort},context:{restoreMessage:restore,useAppServerPermissionDefault:true,attachments:prepared.attachments,commentAttachments:[],responseItems:prepared.responseItems,localTurnMetadata:prepared.localTurnMetadata,assertRequestCurrent:async()=>verifyWorkChannelMessage(request,current)}}));
      const turnId=result?.turn?.id??result?.turnId;
      accepted={sessionId:request.sessionId,turnId:typeof turnId==="string"?turnId:null};
      return {status:accepted.turnId&&isCurrent()?"accepted":"outcome-unknown",...accepted,contextChanged:!isCurrent()};
    }
    assertId(request.turnId);
    if(request.operation==="outputs"){const result=await readWorkChannelOutputs({manager,request,current});return {status:"ready",sessionId:request.sessionId,turnId:request.turnId,...result,warnings:result.references?.length?["部分结果只有远端或文档引用，请在桌面导出原件。"]:result.warnings?.length?["部分工作结果原件暂时不可读取，请在桌面查看。"]:[]};}
    if(request.operation==="approvals")return {status:"ready",sessionId:request.sessionId,turnId:request.turnId,approvals:await workChannelApprovals({manager,request,current})};
    if(request.operation==="approve")return decideWorkChannelApproval({manager,request,current});
    if(request.operation==="inputs")return await workChannelInputs({scope,manager,request,current});
    if(request.operation==="input-draft")return await saveWorkChannelInputDraft({scope,manager,request,current});
    if(request.operation==="input-answer")return await answerWorkChannelInput({scope,manager,request,current});
    if(request.operation==="stop"){
      let interruptedTurnId,goalPauseFailed=false;
      try{interruptedTurnId=await manager.interruptConversation(request.sessionId,"user-stop",request.turnId);}
      catch(cause){if(cause?.interruptedTurnId!==request.turnId)throw cause;interruptedTurnId=cause.interruptedTurnId;goalPauseFailed=true;}
      current();
      return {status:interruptedTurnId===request.turnId?"stop-requested":"stop-unconfirmed",sessionId:request.sessionId,turnId:request.turnId,interruptedTurnId:typeof interruptedTurnId==="string"?interruptedTurnId:null,...goalPauseFailed?{goalPauseFailed:true}:{}};
    }
    const turn=await hold(manager.getTurnById(request.sessionId,request.turnId));current();
    if(!turn)return {status:"pending",sessionId:request.sessionId,turnId:request.turnId};
    const turnStatus=turn.status;
    if(["inProgress","in_progress","running"].includes(turnStatus))return {status:"running",sessionId:request.sessionId,turnId:request.turnId};
    if(["failed","interrupted","canceled"].includes(turnStatus))return {status:"failed",sessionId:request.sessionId,turnId:request.turnId,...turnStatus==="failed"?failedTurnDetails(turn):{code:"turn_"+turnStatus,message:"桌面回合已停止"}};
    if(turnStatus!=="completed")return {status:"pending",sessionId:request.sessionId,turnId:request.turnId};
    const text=(turn.items??[]).filter(item=>item.type==="agentMessage"&&typeof item.text==="string"&&(item.phase==null||item.phase==="final_answer")).map(item=>item.text).join("\n\n");
    if(new TextEncoder().encode(text).byteLength>1024*1024)return {status:"completed",sessionId:request.sessionId,turnId:request.turnId,text:"",replyError:{code:"reply_too_large",message:"完整回复超过频道 1 MiB 文字上限，请在桌面聊天查看；不会截断或重复执行回合"}};
    return {status:"completed",sessionId:request.sessionId,turnId:request.turnId,text,channelContent:workChannelContent(turn.items,text)};
  }catch(cause){
    const uncertain=cause?.delivery?.stage==="outcome-unknown"||sendDispatched&&cause?.delivery?.stage!=="not-sent"&&!(cause instanceof Error&&"jsonRpcCode"in cause);
    return {status:uncertain?"outcome-unknown":"error",...accepted,sessionId:accepted?.sessionId??request?.sessionId??null,code:uncertain?"send_unconfirmed":cause?.code??"desktop_operation_failed",message:(cause instanceof Error?cause.message:String(cause)).slice(0,2000),contextChanged:!isCurrent()};
  }finally{for(const value of held.reverse())try{value[Symbol.dispose]();}catch{}}
}
