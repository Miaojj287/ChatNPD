import { ChatUrlElicitation } from "./rea-chat-elicitation-url.js";
import { acquireChatMcpFormLock, useChatMcpFormBusy, guardChatMcpFormInteraction, settleChatMcpFormLock } from "./rea-chat-elicitation-lock.js";
import { t as RequestPanel, n as initializeRequestPanel } from "./request-panel-530ed5012963.js";
import { Bst as StoreToken, rCt as useOriginalStore } from "./app-shared-2cae01273bae.js";
import { n as draftKey, t as clearDraft, r as initializeDraft } from "./request-input-draft-state-7d6f726a4421.js";

export function pendingChatElicitation(message,threadId){
 if(message?.role!=="assistant"||message.status!=="streaming")return null;
 return(message.mcpElicitations??[]).find(row=>row.status==="pending"&&row.threadId===threadId&&row.localMessageId===message.id&&row.requestId===message.requestId)??null;
}
export function ChatElicitation({React,request,api,isCurrent,disabled=false}){
 initializeRequestPanel();initializeDraft();const scope=useOriginalStore(StoreToken),channelBusy=useChatMcpFormBusy(React,scope,request.id);const h=React.createElement,[busy,setBusy]=React.useState(false),[error,setError]=React.useState(""),sending=React.useRef(false),alive=React.useRef(true);
 React.useEffect(()=>{alive.current=true;return()=>{alive.current=false;};},[]);
 async function reply(action,content){
  if(sending.current||disabled||!alive.current||!isCurrent())return false;const lock=acquireChatMcpFormLock(scope,request.id,"desktop",draftKey("local",request.threadId,request.id));if(!lock)return false;sending.current=true;setBusy(true);setError("");
  try{const decision=await api.elicitationAnswer({id:request.threadId,inputId:request.id,action,...(action==="accept"&&request.kind!=="urlAction"?{content}:{})});
   if(decision?.handled!==true||decision.inputId!==request.id){
    const rejected=decision?.handled===false&&decision.inputId===request.id&&decision.status==="rejected"&&decision.definitelyNotSubmitted===true&&decision.submitted===false;
    if(!rejected)lock.markUnknown();if(alive.current&&isCurrent())setError(rejected?"插件表单没有提交，请检查字段及当前聊天后重试。":"插件表单结果尚未确认，请在桌面查看；不会重复提交");return false;
   }return true;}
  catch(e){if(e?.operationRejected!==true&&e?.definitelyNotSubmitted!==true)lock.markUnknown();if(alive.current&&isCurrent())setError(e.message??"插件表单结果尚未确认，请在桌面查看；不会重复提交");return false;}
  finally{sending.current=false;if(alive.current)setBusy(false);lock.release();}
 }
 if(request.kind==="urlAction")return h(ChatUrlElicitation,{React,request,api,scope,isCurrent,disabled:disabled||busy||channelBusy,onReply:reply,error});
 const guard=event=>guardChatMcpFormInteraction(scope,request.id,event);
 return h("div",{"data-chatnpd-mcp-form":request.id,className:"min-w-0",onBeforeInputCapture:guard,onChangeCapture:guard,onKeyDownCapture:guard,onPointerDownCapture:guard,onPasteCapture:guard,onDropCapture:guard},h(RequestPanel,{conversationId:request.threadId,hostId:"local",requestId:request.id,turnId:request.requestId,
  elicitation:{kind:"formElicitation",serverName:request.serverName,message:request.message,schema:request.schema},retainDraft:true,onReply:reply,disabled:disabled||busy||channelBusy,isSubmitting:busy||channelBusy}),
  error?h("p",{role:"alert",className:"px-4 pb-2 text-sm text-danger"},error):null);
}
export function ChatElicitationHistory({React,message,threadId}){
 initializeDraft();const store=useOriginalStore(StoreToken),rows=(message.mcpElicitations??[]).filter(row=>row.threadId===threadId&&row.localMessageId===message.id&&row.requestId===message.requestId);
 React.useEffect(()=>{for(const row of rows){if(row.status!=="pending"||message.status!=="streaming"){settleChatMcpFormLock(store,row.id,row.status!=="pending"?row.status:"interrupted");clearDraft(store,draftKey("local",threadId,row.id),row.id);}}},[store,threadId,rows,message.status]);
 if(!rows.length)return null;const h=React.createElement,status={pending:"等待补充信息",accept:"已确认",decline:"已拒绝",cancel:"已取消",stopped:"回复已停止",interrupted:"信息请求已结束"};
 return h("div",{"data-chatnpd-mcp-form-history":message.id,className:"flex flex-col gap-1 py-1"},...rows.map(row=>h("p",{key:row.id,className:"text-xs text-tertiary"},`${row.serverName} · ${row.kind==="urlAction"&&row.status==="accept"?(row.interactionStatus==="completed"?"插件已通知网页操作完成":row.deliveryStatus==="unknown"?"网页决定送达未确认，不会重复提交":"已同意网页操作，等待插件完成通知"):status[row.status]??"信息请求已结束"}`)));
}
