import { a as saveOriginalDraft, i as originalDraftAtom, n as originalDraftKey, r as initializeOriginalDraft, t as clearOriginalDraft } from "./request-input-draft-state-7d6f726a4421.js";
import { n as initializeRequestPanel } from "./request-panel-530ed5012963.js";
import { Dwn as originalFields, Ewn as originalDefaults, Cwn as originalCanonical } from "./app-initial-feb30b196d11.js";
import { acquireChatMcpFormLock, withChatMcpFormDraftWrite } from "./rea-chat-elicitation-lock.js";
export { acquireChatMcpFormLock, isChatMcpFormBusy, subscribeChatMcpFormBusy, useChatMcpFormBusy, guardChatMcpFormInteraction, settleChatMcpFormLock, canWriteChatMcpFormDraft, withChatMcpFormDraftWrite } from "./rea-chat-elicitation-lock.js";

const UUID=/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i,HEX=/^[a-f0-9]{64}$/;
const object=v=>v!==null&&typeof v==="object"&&!Array.isArray(v),own=(v,k)=>Object.hasOwn(v,k),clone=v=>JSON.parse(JSON.stringify(v));
const sensitive=/(?:password|passwd|passcode|secret|token|api[ _-]?key|credential|authorization|authentication|cookie|\botp\b|private[ _-]?key|密码|口令|密钥|凭据|验证码|身份证|银行卡|私钥|令牌|\/Users\/[^\s/]+|\bBearer\s+\S+|\bsk[-_][A-Za-z0-9_-]{12,}|https?:\/\/[^/\s]*@)/i;
const NOTICE="这份插件表单请在桌面处理。频道会继续等待同一任务的最终结果。";
const fail=(message,code="channel_form_invalid",operationRejected=true)=>Object.assign(Error(message),{code,status:409,operationRejected,submitted:!operationRejected,definitelyNotSubmitted:operationRejected});
function stable(v){if(Array.isArray(v))return v.map(stable);if(object(v))return Object.fromEntries(Object.keys(v).sort().map(k=>[k,stable(v[k])]));return v;}
const equal=(a,b)=>JSON.stringify(stable(a))===JSON.stringify(stable(b));
const scopeIds=new WeakMap();

const defaults={initialize(){initializeRequestPanel();initializeOriginalDraft();},atom:()=>originalDraftAtom,key:originalDraftKey,save:saveOriginalDraft,clear:clearOriginalDraft,
 initial(schema){return{kind:"formElicitation",values:originalDefaults(originalFields(schema)),customDrafts:{},fileOptions:{}};}};
export function createChannelElicitationDraftAdapter({draftApi=defaults,canonical=originalCanonical}={}){
 const api={...defaults,...draftApi};
 function current(scope,request,isCurrent){
  if(!scope||typeof scope.get!=="function"||typeof scope.set!=="function"||!isCurrent())throw fail("主窗口原表单保存区已变化。","channel_form_draft_changed");
  if(!object(request)||typeof request.sessionId!=="string"||!request.sessionId.startsWith("chat:")||!UUID.test(request.sessionId.slice(5))||!UUID.test(request.turnId??"")||!UUID.test(request.inputId??"")
   ||!/^channel:[0-9a-f-]{36}$/i.test(request.clientMessageId??"")||!HEX.test(request.formToken??"")||!object(request.schema)||request.schema.type!=="object"||!object(request.schema.properties)
   ||!Number.isSafeInteger(request.createdAt)||!Number.isSafeInteger(request.expiresAt)||request.createdAt>Date.now()||request.expiresAt<=Date.now())throw fail("原表单已变化或到期。");
 }
 const privateReference=request=>({id:request.sessionId.slice(5),inputId:request.inputId,turnId:request.turnId,clientMessageId:request.clientMessageId});
 async function owned(scope,request,bridge,isCurrent){
  current(scope,request,isCurrent);
  if(typeof bridge?.elicitationOwned!=="function")throw fail(NOTICE,"channel_form_desktop_only");
  const row=await bridge.elicitationOwned(privateReference(request));current(scope,request,isCurrent);
  if(!object(row)||row.standardChannelEligible!==true)throw fail(NOTICE,"channel_form_desktop_only");
  if(row.id!==request.inputId||row.threadId!==request.sessionId.slice(5)||row.turnRequestId!==request.turnId||!UUID.test(row.assistantId??"")
   ||typeof row.toolCallId!=="string"||!row.toolCallId||row.toolCallId.length>256||row.createdAt!==request.createdAt||row.expiresAt!==request.expiresAt
   ||!equal(row.schema,request.schema)||!equal(Object.keys(row.schema.properties),Object.keys(request.schema.properties)))throw fail("原表单归属或内容已变化。");
  return row;
 }
 function state(scope,request){
  api.initialize();const key=api.key("local",request.sessionId.slice(5),request.inputId),map=scope.get(api.atom());
  if(!(map instanceof Map))throw fail("原表单保存区不可读取。");
  const entry=map.get(key),exists=entry!==undefined;
  if(exists&&(entry.requestId!==request.inputId||entry.conversationId!==request.sessionId.slice(5)))throw fail("原保存区已属于另一份表单。","channel_form_draft_changed");
  const draft=exists?entry.draft:api.initial(request.schema);
  if(!object(draft)||draft.kind!=="formElicitation"||Object.keys(draft).some(k=>!["kind","values","customDrafts","fileOptions"].includes(k))
   ||!object(draft.values)||!object(draft.customDrafts)||Object.keys(draft.customDrafts).length||!object(draft.fileOptions)||Object.keys(draft.fileOptions).length
   ||Object.keys(draft.values).some(k=>!own(request.schema.properties,k)))throw fail(NOTICE,"channel_form_desktop_only");
  if(Object.values(draft.values).some(v=>typeof v==="string"&&sensitive.test(v)))throw fail(NOTICE,"channel_form_desktop_only");
  const serialized=JSON.stringify({exists,entry:exists?entry:null,draft:exists?undefined:draft});
  if(new TextEncoder().encode(serialized).byteLength>65536)throw fail(NOTICE,"channel_form_desktop_only");
  return{key,exists,entry:exists?clone(entry):null,draft:clone(draft),serialized};
 }
 async function digest(scope,request,snapshot){
  let id=scopeIds.get(scope);if(!id){id=crypto.randomUUID();scopeIds.set(scope,id);}
  const bytes=new TextEncoder().encode(JSON.stringify([id,request.inputId,request.formToken,snapshot.serialized]));
  return [...new Uint8Array(await crypto.subtle.digest("SHA-256",bytes))].map(v=>v.toString(16).padStart(2,"0")).join("");
 }
 async function result(scope,request,snapshot,isCurrent){const draftToken=await digest(scope,request,snapshot);current(scope,request,isCurrent);return{handled:true,inputId:request.inputId,turnId:request.turnId,draftToken,draft:snapshot.draft,entryExists:snapshot.exists};}
 function unchanged(scope,request,snapshot){if(state(scope,request).serialized!==snapshot.serialized)throw fail("桌面草稿已变化，请发送 /表单 重新读取。","channel_form_draft_changed");}
 async function checked(scope,request,bridge,isCurrent){
  await owned(scope,request,bridge,isCurrent);const snapshot=state(scope,request),draftToken=await digest(scope,request,snapshot);
  current(scope,request,isCurrent);
  if(!HEX.test(request.expectedDraftToken??"")||draftToken!==request.expectedDraftToken)throw fail("桌面草稿已变化，请发送 /表单 重新读取。","channel_form_draft_changed");
  await owned(scope,request,bridge,isCurrent);unchanged(scope,request,snapshot);return snapshot;
 }
 async function read(scope,request,bridge,isCurrent=()=>true){await owned(scope,request,bridge,isCurrent);return result(scope,request,state(scope,request),isCurrent);}
 async function save(scope,request,bridge,isCurrent=()=>true){
  const snapshot=await checked(scope,request,bridge,isCurrent),field=request.fieldName;
  if(typeof field!=="string"||!own(request.schema.properties,field)||!own(request,"value"))throw fail("原字段标识无效。");
  if(request.value===null){if(request.schema.required?.includes(field))throw fail("必填字段不能留空。");}
  else{
   if(typeof request.value==="string"&&sensitive.test(request.value))throw fail(NOTICE,"channel_form_desktop_only");
   const mini={type:"object",properties:Object.fromEntries([[field,request.schema.properties[field]]]),required:request.schema.required?.includes(field)?[field]:[]};
   const validated=canonical(mini,Object.fromEntries([[field,request.value]]));
   if(validated?.content==null)throw fail("这个字段不符合原表单要求。");
  }
  const lock=acquireChatMcpFormLock(scope,request.inputId,"channel-draft",snapshot.key);if(!lock)throw fail("原表单正在提交，字段没有保存。","channel_form_draft_changed");
  let saved;
  try{
   current(scope,request,isCurrent);unchanged(scope,request,snapshot);
   const values=Object.fromEntries(Object.entries(snapshot.draft.values).filter(([name])=>name!==field));
   if(request.value!==null)Object.defineProperty(values,field,{value:clone(request.value),enumerable:true,writable:true,configurable:true});
   const draft={...snapshot.draft,values},entry=snapshot.exists?{...snapshot.entry,draft}:{conversationId:request.sessionId.slice(5),requestId:request.inputId,cleanupOwner:"hosted",draft};
   withChatMcpFormDraftWrite(scope,snapshot.key,request.inputId,lock,()=>api.save(scope,snapshot.key,entry));saved=state(scope,request);
  }finally{lock.release();}
  return result(scope,request,saved,isCurrent);
 }
 async function answer(scope,request,bridge,isCurrent=()=>true){
  if(!["accept","decline","cancel"].includes(request?.action)||!UUID.test(request.scopeReplyPermit??"")||typeof bridge?.elicitationAnswerOwned!=="function")throw fail("原表单提交许可尚未就绪。");
  const snapshot=await checked(scope,request,bridge,isCurrent);
  const lock=acquireChatMcpFormLock(scope,request.inputId,"channel",snapshot.key);if(!lock)throw fail("原表单正在提交。","channel_form_draft_changed");
  let submitted=false;
  try{
   current(scope,request,isCurrent);unchanged(scope,request,snapshot);
   let content;
   if(request.action==="accept"){
    const checked=canonical(request.schema,snapshot.draft.values);if(checked?.content==null)throw fail("请完成原表单要求的字段。");
    content=checked.content;if(!equal(content,request.expectedContent))throw fail("原草稿与频道明确保存的内容不一致。","channel_form_draft_changed");
   }else if(request.expectedContent!=null)throw fail("拒绝或取消不应提交字段值。");
   submitted=true;
   const reply=await bridge.elicitationAnswerOwned({...privateReference(request),action:request.action,...(content?{content}:{}),expectedDraftToken:request.expectedDraftToken,scopeReplyPermit:request.scopeReplyPermit});
   if(reply?.handled!==true||reply.inputId!==request.inputId||reply.turnId!==request.turnId||reply.action!==request.action)throw fail("原表单决定未确认，不会重复提交。","channel_form_outcome_unknown",false);
   current(scope,request,isCurrent);if(snapshot.exists)withChatMcpFormDraftWrite(scope,snapshot.key,request.inputId,lock,()=>api.clear(scope,snapshot.key,request.inputId));return reply;
  }catch(error){
   if(submitted&&error?.operationRejected!==true&&error?.definitelyNotSubmitted!==true){lock.markUnknown();Object.assign(error,{operationRejected:false,submitted:true,definitelyNotSubmitted:false});}
   else Object.assign(error,{operationRejected:true,submitted:false,definitelyNotSubmitted:true});
   throw error;
  }finally{lock.release();}
 }
 return{read,save,answer};
}
const defaultAdapter=createChannelElicitationDraftAdapter();
export const readChatMcpFormDraft=(...args)=>defaultAdapter.read(...args);
export const saveChatMcpFormDraft=(...args)=>defaultAdapter.save(...args);
export const answerChatMcpFormDraft=(...args)=>defaultAdapter.answer(...args);
