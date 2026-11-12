"use strict";
const {createHash}=require("node:crypto");
const {publicChannelReceipts}=require("./rea-channel-receipts.cjs");
const {readDingTalkReceiptStatus}=require("./rea-channel-dingtalk-receipt-query.cjs");
const uuid=value=>typeof value==="string"&&/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(value);
const fail=(code,message)=>Object.assign(Error(message),{code,status:409});
const hash=value=>createHash("sha256").update(JSON.stringify(value)).digest("hex");
/** Main-process read owner. A status query never changes the original file
 * delivery, grants sending rights or recreates its message. */
function createOutputReceiptQueries({getState,getContext,getRuntime,getChannel,authorize,assertOpen,persist}){
 const active=new Map();
 function original(receipt,outputId){
  assertOpen();const c=getChannel(receipt.channelId),attempt=receipt.outputDeliveries?.[outputId];
  if(c.kind!=="dingtalk"||receipt.status!=="completed"||attempt?.status!=="sent")throw fail("receipt_query_unavailable","此文件没有可查询的钉钉单聊发送回执。");
  const publicAck=publicChannelReceipts(receipt,c.kind).outputs.find(row=>row.outputId===outputId)?.receipt;
  const ids=publicAck?.identifiers?.filter(row=>row.kind==="process-query")??[];
  const file=receipt.outputFiles?.find(file=>file.id===outputId);
  if(ids.length!==1||!file)throw fail("receipt_query_owner","原文件或平台查询键不可核对。");
  const input={receiptId:receipt.id+":"+outputId,processQueryKey:ids[0].value,sentAt:attempt.requestedAt};
  const ownerHash=hash([receipt.id,receipt.channelId,receipt.actorId,receipt.conversationId,receipt.messageId,outputId,file.sha256,attempt.platformReceipt.ownerHash,ids[0].value,attempt.requestedAt]);
  return{c,attempt,file,input,ownerHash};
 }
 function source(receipt,outputId){
  const base=original(receipt,outputId),{c,input}=base,context=getContext(receipt.id),runtime=getRuntime(c.id);
  if(!context||context.runtime!==runtime||runtime?.status!=="connected"||runtime.abort?.signal.aborted
   ||context.event?.group!==false||!["actorId","conversationId","messageId"].every(key=>receipt[key]===context.event[key])
   ||typeof runtime.adapter?.receiptQueryPolicy!=="function"||typeof runtime.adapter?.queryReceiptStatus!=="function")throw fail("receipt_query_owner","原单聊发送上下文或连接已变化，暂不能查询。");
  authorize(c,{actorId:receipt.actorId});
  const policy=runtime.adapter.receiptQueryPolicy(context.event,input);
  if(policy?.available!==true)throw fail("receipt_query_unavailable",policy?.reason||"原回执不在可查询范围内。");
  return{...base,context,runtime};
 }
 function project(receipt,outputId){
  const attempt=receipt.outputDeliveries?.[outputId];let available=false,reason="此文件没有可查询的钉钉单聊发送回执。",owner;
  try{owner=original(receipt,outputId);}catch{}
  try{owner=source(receipt,outputId);available=true;reason=null;}catch(error){reason=error.code?error.message:"原回执状态暂时不可读取。";}
  const rows=(attempt?.receiptQueries??[]).filter(row=>row?.ownerHash===owner?.ownerHash);
  const latest=rows.at(-1),observed=[...rows].reverse().find(row=>row.status==="observed"&&readDingTalkReceiptStatus(row.observation));
  return{available:available&&!active.has(receipt.id+":"+outputId),reason:active.has(receipt.id+":"+outputId)?"此文件状态正在查询。":reason,
   revision:attempt?.receiptQueryRevision??0,lastAttempt:latest?{status:latest.status,requestedAt:latest.requestedAt,completedAt:latest.completedAt??null}:null,
   observation:observed?readDingTalkReceiptStatus(observed.observation):null};
 }
 async function query(input){
  assertOpen();if(!input||Object.keys(input).some(key=>!["type","channelId","receiptId","outputId","operationId","expectedRevision"].includes(key))
   ||!uuid(input.operationId)||!uuid(input.outputId)||!Number.isSafeInteger(input.expectedRevision)||input.expectedRevision<0)throw fail("receipt_query_invalid","回执查询参数无效。");
  const receipt=getState().receipts.find(row=>row.id===input.receiptId&&row.channelId===input.channelId);if(!receipt)throw fail("receipt_query_owner","原文件消息记录不存在。");
  const owner=source(receipt,input.outputId),key=receipt.id+":"+input.outputId;
  const existing=owner.attempt.receiptQueries?.find(row=>row.operationId===input.operationId);
  if(existing){
   if(existing.ownerHash!==owner.ownerHash||existing.previousRevision!==input.expectedRevision)throw fail("receipt_query_changed","同一查询编号的原回执已变化，未再次查询。");
   const pending=active.get(key);if(pending?.operationId===input.operationId)return pending.promise;
   return{handled:true,repeated:true,operationId:input.operationId,receiptId:receipt.id,outputId:input.outputId,query:project(receipt,input.outputId)};
  }
  if(active.has(key))throw fail("receipt_query_busy","此文件已有状态查询，未重复发送请求。");
  if((owner.attempt.receiptQueryRevision??0)!==input.expectedRevision)throw fail("receipt_query_changed","回执查询版本已变化，请重新读取当前记录。");
  if((owner.attempt.receiptQueries??[]).length>=32)throw fail("receipt_query_limit","此文件已达到本机查询记录上限，请在原平台查看。");
  const row={operationId:input.operationId,ownerHash:owner.ownerHash,previousRevision:input.expectedRevision,revision:input.expectedRevision+1,status:"querying",requestedAt:Date.now()};
  owner.attempt.receiptQueries=[...(owner.attempt.receiptQueries??[]),row];owner.attempt.receiptQueryRevision=row.revision;receipt.updatedAt=Date.now();
  try{persist();}catch(error){owner.attempt.receiptQueries.pop();owner.attempt.receiptQueryRevision=input.expectedRevision;throw error;}
  const entry={operationId:input.operationId,promise:null};active.set(key,entry);
  const current=()=>{try{
   assertOpen();const state=getState();if(!state.receipts.includes(receipt)||getChannel(receipt.channelId)!==owner.c||getRuntime(owner.c.id)!==owner.runtime
    ||getContext(receipt.id)!==owner.context||owner.runtime.abort.signal.aborted||receipt.outputDeliveries?.[input.outputId]!==owner.attempt
    ||owner.attempt.receiptQueryRevision!==row.revision||active.get(key)!==entry)return false;
   return source(receipt,input.outputId).ownerHash===owner.ownerHash;
  }catch{return false;}};
  entry.promise=Promise.resolve().then(async()=>{
   try{
    if(!current())throw fail("receipt_query_changed","原回执或连接已变化，查询未开始。");
    const observation=await owner.runtime.adapter.queryReceiptStatus(owner.context.event,owner.input,current);
    if(!current()||!readDingTalkReceiptStatus(observation))throw fail("receipt_query_unconfirmed","回执查询结果或原归属未确认。");
    row.status="observed";row.observation=readDingTalkReceiptStatus(observation);row.completedAt=Date.now();receipt.updatedAt=row.completedAt;persist();
   }catch(error){
    row.status=error?.query?.stage==="not-queried"||error?.query?.stage==="rejected"?"rejected":"unconfirmed";row.completedAt=Date.now();
    row.message="本次状态查询未确认；原发送回执和文件保留，没有自动重试或重发消息。";receipt.updatedAt=row.completedAt;
    try{persist();}catch{throw fail("receipt_query_unconfirmed","状态查询保存未确认，原发送回执保留；未重发消息。");}
   }finally{if(active.get(key)===entry)active.delete(key);}
   return{handled:true,repeated:false,operationId:input.operationId,receiptId:receipt.id,outputId:input.outputId,query:project(receipt,input.outputId)};
  });return entry.promise;
 }
 return{project,query};
}
module.exports={createOutputReceiptQueries};
