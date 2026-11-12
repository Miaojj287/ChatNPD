import { acquireChatMcpFormLock, useChatMcpFormBusy, guardChatMcpFormInteraction, settleChatMcpFormLock } from "./rea-chat-elicitation-lock.js";
import { t as RequestPanel, n as initializeRequestPanel } from "./request-panel-530ed5012963.js";
import { Bst as StoreToken, rCt as useOriginalStore } from "./app-shared-2cae01273bae.js";
import { n as draftKey, t as clearDraft, r as initializeDraft } from "./request-input-draft-state-7d6f726a4421.js";
import { T6 as Button, D6 as initializeButton } from "./app-shared-2cae01273bae.js";

const UUID=/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const validRow=(row,message,threadId)=>row?.kind==="mcpAppForm"&&UUID.test(row.id??"")&&row.threadId===threadId
 &&row.localMessageId===message.id&&row.parentRequestId===message.requestId&&message.mcpApps?.some(source=>source.callId===row.callId&&source.serverName===row.serverName);
export function readMcpAppElicitations(message,threadId){return message?.role==="assistant"?(message.mcpAppElicitations??[]).filter(row=>validRow(row,message,threadId)):[];}
export function applyMcpAppElicitation(thread,event){
 if(event?.type!=="mcp-app-elicitation"||event.threadId!==thread?.id||!Array.isArray(event.mcpAppElicitations)||event.mcpAppElicitations.length>16
  ||event.branchRevision!==(thread.replyVariants?.revision??0)
  ||!Number.isSafeInteger(event.mcpAppElicitationRevision)||event.mcpAppElicitationRevision<1)return thread;
 const message=thread.messages?.find(item=>item.id===event.messageId&&item.requestId===event.parentRequestId&&item.role==="assistant");
 if(!message||event.mcpAppElicitationRevision<=(message.mcpAppElicitationRevision??0)
  ||event.mcpAppElicitations.some(row=>!validRow(row,message,thread.id)))return thread;
 return{...thread,messages:thread.messages.map(item=>item===message?{...message,mcpAppElicitations:event.mcpAppElicitations,mcpAppElicitationRevision:event.mcpAppElicitationRevision}:item)};
}
export function ChatMcpAppElicitation({React,request,api,isCurrent,disabled=false}){
 initializeRequestPanel();initializeDraft();const scope=useOriginalStore(StoreToken),sharedBusy=useChatMcpFormBusy(React,scope,request.id);
 const h=React.createElement,[busy,setBusy]=React.useState(false),[error,setError]=React.useState(""),sending=React.useRef(false),alive=React.useRef(true);
 React.useEffect(()=>{alive.current=true;return()=>{alive.current=false;};},[]);
 async function reply(action,content){
  if(sending.current||disabled||request.status!=="pending"||!alive.current||!isCurrent(request))return false;
  const lock=acquireChatMcpFormLock(scope,request.id,"desktop-mcp-app",draftKey("local",request.threadId,request.id));if(!lock)return false;
  sending.current=true;setBusy(true);setError("");let submitted=false;
  try{
   const current=await api.mcpAppElicitationRead({id:request.threadId,inputId:request.id});
   if(!alive.current||!isCurrent(request)||current?.status!=="pending"||current.id!==request.id||current.appRequestId!==request.appRequestId
    ||current.sessionId!==request.sessionId||current.sourceDigest!==request.sourceDigest)throw Error("原插件页面表单已变化，请返回当前回复。");
   submitted=true;
   const decision=await api.mcpAppElicitationAnswer({id:request.threadId,inputId:request.id,action,...(action==="accept"?{content}:{})});
   if(decision?.handled!==true||decision.inputId!==request.id){
    const rejected=decision?.handled===false&&decision.inputId===request.id&&decision.status==="rejected"&&decision.definitelyNotSubmitted===true&&decision.submitted===false;
    if(!rejected)lock.markUnknown();if(alive.current&&isCurrent(request))setError(rejected?"插件页面表单没有提交，请检查字段后重试。":"表单决定结果尚未确认；不会重复提交。");return false;
   }
   return true;
  }catch(error){if(submitted)lock.markUnknown();if(alive.current&&isCurrent(request))setError(submitted?"表单决定结果尚未确认；不会重复提交。":error.message??"原插件页面表单已经结束。");return false;}
  finally{sending.current=false;if(alive.current)setBusy(false);lock.release();}
 }
 const guard=event=>guardChatMcpFormInteraction(scope,request.id,event);
 return h("div",{"data-chatnpd-mcp-app-form":request.id,className:"min-w-0",onBeforeInputCapture:guard,onChangeCapture:guard,onKeyDownCapture:guard,onPointerDownCapture:guard,onPasteCapture:guard,onDropCapture:guard},
  h(RequestPanel,{conversationId:request.threadId,hostId:"local",requestId:request.id,turnId:request.appRequestId,
   elicitation:{kind:"formElicitation",serverName:request.serverName,message:request.message,schema:request.schema},retainDraft:true,
   onReply:reply,disabled:disabled||busy||sharedBusy,isSubmitting:busy||sharedBusy}),
  error?h("p",{role:"alert",className:"px-4 pb-2 text-sm text-danger"},error):null);
}
export function ChatMcpAppElicitations({React,message,threadId,api,isCurrent,disabled=false}){
 initializeDraft();initializeButton();const scope=useOriginalStore(StoreToken),rows=readMcpAppElicitations(message,threadId),h=React.createElement;
 const [stopError,setStopError]=React.useState("");
 React.useEffect(()=>{for(const row of rows)if(["accept","decline","cancel","stopped","interrupted"].includes(row.status)){
  settleChatMcpFormLock(scope,row.id,row.status);clearDraft(scope,draftKey("local",threadId,row.id),row.id);
 }},[scope,threadId,message.mcpAppElicitationRevision]);
 if(!rows.length)return null;
 const labels={pending:"等待插件补充信息",submitted:"决定已收取，等待原插件操作结果",accept:"表单已确认，原插件操作已返回",decline:"表单已拒绝，原插件操作已返回",cancel:"表单已取消，原插件操作已返回",stopped:"插件操作已停止",interrupted:"插件表单等待已结束","outcome-unknown":"插件操作结果未确认；不会重复提交"};
 async function stop(row){if(!isCurrent(row))return;setStopError("");try{await api.cancelMcpAppRequest({sessionId:row.sessionId,requestId:row.appRequestId});}catch{setStopError("插件操作停止结果未确认，请查看原插件页面。");}}
 return h("div",{"data-chatnpd-mcp-app-forms":message.id,className:"flex flex-col gap-2 py-1"},...rows.map(row=>h("div",{key:row.id,className:"min-w-0"},
  row.status==="pending"?h(ChatMcpAppElicitation,{React,request:row,api,isCurrent,disabled}):h("p",{className:"text-xs text-tertiary",role:"status"},`${row.serverName} · ${labels[row.status]??"信息请求已结束"}`),
  ["pending","submitted"].includes(row.status)?h(Button,{type:"button",color:"ghost",size:"toolbar",disabled:disabled,onClick:()=>void stop(row)},"停止插件操作"):null)),
  stopError?h("p",{role:"alert",className:"text-xs text-danger"},stopError):null);
}
