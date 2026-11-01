"use strict";
const crypto=require("node:crypto");
const UUID=/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const fail=message=>Object.assign(Error(message),{code:"channel_approval_unavailable",status:409});
const command=event=>!event?.media?.length&&!event?.attachments?.length?event?.text?.trim().match(/^\/(approve|deny) ([a-f0-9]{12})$/i):null;
function createChannelApprovals({getState,getRuntime,authorize,desktop,persist,storeReply,readReceipt,jobs}){
 const pending=new Map(),completed=new Map(),finishedNative=new Set();
 function reference(receipt){return {sessionId:receipt.sessionId,turnId:receipt.turnId,clientMessageId:"channel:"+receipt.id};}
 function assertOwner(receipt,runtime,actorId){
  const state=getState(),channel=state.channels.find(c=>c.id===receipt.channelId);
  if(!channel||!state.receipts.includes(receipt)||receipt.controlCommand||receipt.status!=="running"||!receipt.sessionId||!receipt.turnId||getRuntime(channel.id)!==runtime||runtime.abort.signal.aborted)throw fail("原频道任务或连接已结束，审批未提交");
  if(actorId!=null&&actorId!==receipt.actorId)throw fail("只能处理自己频道消息中的审批");
  authorize(channel,{actorId:receipt.actorId});return channel;
 }
 function shape(row){
  if(!row||typeof row!=="object"||Array.isArray(row)||typeof row.approvalId!=="string"||!row.approvalId||row.approvalId.length>256||!["tool","command","file-change"].includes(row.kind)||typeof row.title!=="string"||row.title.length>200||row.expiresAt!=null&&(!Number.isSafeInteger(row.expiresAt)||row.expiresAt<0))throw fail("桌面审批内容尚未确认，请打开原聊天处理");
  const args=row.arguments??{};if(JSON.stringify(args).length>32768)throw fail("审批详情超过频道显示范围，请打开原聊天处理");
  return {...row,arguments:structuredClone(args)};
 }
 function publicRow(entry){return {approvalId:entry.id,code:entry.code,kind:entry.row.kind,title:entry.row.title,serverName:entry.row.serverName??null,arguments:entry.row.arguments,expiresAt:entry.expiresAt,deciding:entry.deciding===true,outcomeUnknown:entry.outcomeUnknown===true,actionable:entry.row.actionable!==false};}
 function publicRequests(receiptId){return [...pending.values()].filter(row=>row.receipt.id===receiptId&&row.expiresAt>Date.now()&&row.receipt.status==="running"&&getRuntime(row.receipt.channelId)===row.runtime&&!row.runtime.abort.signal.aborted).map(publicRow);}
 function clear(receipt){for(const [key,entry]of pending)if(entry.receipt===receipt)pending.delete(key);for(const key of finishedNative)if(key.startsWith(receipt.id+":"))finishedNative.delete(key);if(receipt.waitingForApproval){receipt.waitingForApproval=false;receipt.updatedAt=Date.now();}}
 async function sync(receipt,event,runtime,rows){
  const channel=assertOwner(receipt,runtime);if(!Array.isArray(rows)||rows.length>16)throw fail("待处理审批内容无效");
  const present=new Set(),fresh=[];
  for(const source of rows){const row=shape(source);if(row.turnId!==receipt.turnId)throw fail("审批回合与原消息不一致");const key=receipt.id+":"+row.approvalId;present.add(key);
   if(pending.has(key)||finishedNative.has(key))continue;
   const entry={id:crypto.randomUUID(),code:crypto.randomBytes(6).toString("hex"),row,receipt,runtime,event,expiresAt:Math.min(row.expiresAt??Date.now()+5*60*1000,Date.now()+5*60*1000)};
   if(entry.expiresAt<=Date.now())continue;pending.set(key,entry);receipt.waitingForApproval=true;receipt.updatedAt=Date.now();persist();
   fresh.push(entry);
  }
  for(const [key,entry]of pending)if(entry.receipt===receipt&&(!present.has(key)||entry.expiresAt<=Date.now()))pending.delete(key);
  if(fresh.length){
   const active=[...pending.values()].filter(e=>e.receipt===receipt&&e.expiresAt>Date.now());
   const blocks=active.map(entry=>{const row=entry.row;return row.title+(row.serverName?" · "+row.serverName:"")+"\n"+JSON.stringify(row.arguments,null,2)+(row.actionable===false?"\n请在对应桌面聊天处理。":"\n仅允许这次：/approve "+entry.code+"\n拒绝：/deny "+entry.code);});
   const text="此任务正在等待你的批准：\n\n"+blocks.join("\n\n")+"\n\n也可在 ChatNPD 的频道最近消息或对应桌面聊天处理。";
   let noticeStatus="available";
   if(channel.kind!=="api"){
    try{assertOwner(receipt,runtime);const send=runtime.adapter.notify??runtime.adapter.reply;await send.call(runtime.adapter,event,text,receipt.id+":approval:"+fresh.map(e=>e.id).join(":"));noticeStatus="sent";}
    catch{noticeStatus="failed";}
   }
   for(const entry of fresh)entry.noticeStatus=noticeStatus;
  }

  const waiting=publicRequests(receipt.id).length>0;if(receipt.waitingForApproval!==waiting){receipt.waitingForApproval=waiting;receipt.updatedAt=Date.now();persist();}
 }
 async function decide({channelId,receiptId,actorId,approvalId,approved}){
  if(!UUID.test(approvalId??"")||typeof approved!=="boolean")throw fail("请选择一条审批及明确决定");
  const old=completed.get(approvalId);if(old){if(old.channelId!==channelId||old.receiptId!==receiptId||old.approved!==approved||actorId!=null&&old.actorId!==actorId)throw fail("这条审批已经结束，不能修改决定");return {...old,duplicate:true};}
  const entry=[...pending.values()].find(e=>e.id===approvalId&&e.receipt.id===receiptId&&e.receipt.channelId===channelId);if(!entry||entry.expiresAt<=Date.now())throw fail("审批已结束或过期，请查看原桌面聊天");
  assertOwner(entry.receipt,entry.runtime,actorId);if(entry.row.actionable===false)throw fail("请到对应桌面聊天查看完整审批内容并处理。");if(entry.outcomeUnknown)throw fail("审批结果未确认，请到原桌面聊天处理；此处不会重复提交。");if(entry.deciding)throw fail("这条审批正在提交，请稍候");entry.deciding=true;
  try{
   const current=await desktop.approvals(reference(entry.receipt));assertOwner(entry.receipt,entry.runtime,actorId);
   if(!Array.isArray(current)||!current.some(row=>row.approvalId===entry.row.approvalId&&row.turnId===entry.receipt.turnId&&JSON.stringify(shape(row).arguments)===JSON.stringify(entry.row.arguments)))throw fail("桌面审批已变化，本次没有批准，请刷新或打开原聊天");
   entry.outcomeUnknown=true;const result=await desktop.approve({...reference(entry.receipt),approvalId:entry.row.approvalId,approved});
   if(result?.handled!==true||result.approved!==approved)throw fail("桌面尚未确认审批结果，请打开原聊天检查；不会自动重复提交");
   const receipt={channelId,receiptId,actorId:entry.receipt.actorId,approvalId,approved,handled:true,duplicate:false};finishedNative.add(entry.receipt.id+":"+entry.row.approvalId);completed.set(approvalId,receipt);while(completed.size>256)completed.delete(completed.keys().next().value);
   for(const [key,row]of pending)if(row===entry)pending.delete(key);entry.receipt.waitingForApproval=publicRequests(receiptId).length>0;entry.receipt.updatedAt=Date.now();persist();return receipt;
  }finally{entry.deciding=false;}
 }
 async function handleCommand(channel,event,runtime){
  const match=command(event);if(!match)return null;
  const approved=match[1].toLowerCase()==="approve",code=match[2].toLowerCase(),fingerprint=crypto.createHash("sha256").update(JSON.stringify([event.actorId,event.conversationId,event.text])).digest("hex");
  const old=getState().receipts.find(r=>r.channelId===channel.id&&r.messageId===event.messageId);
  if(old){if(old.actorId!==event.actorId||old.digest!==fingerprint)throw fail("消息 ID 已用于其它内容");return {...readReceipt(channel.id,event.actorId,event.messageId),duplicate:true,controlCommand:"approval"};}
  const candidates=[...pending.values()].filter(e=>e.code===code&&e.receipt.channelId===channel.id&&e.receipt.actorId===event.actorId&&e.receipt.conversationId===event.conversationId);
  const entry=candidates.length===1?candidates[0]:null;
  const receipt={id:crypto.randomUUID(),channelId:channel.id,actorId:event.actorId,conversationId:event.conversationId,messageId:event.messageId,digest:fingerprint,controlCommand:"approval",status:"running",deliveryStatus:"pending",createdAt:Date.now(),updatedAt:Date.now(),...entry?{sessionId:entry.receipt.sessionId,turnId:entry.receipt.turnId}: {}};
  const state=getState(),before=state.receipts;state.receipts=[...before,receipt];try{persist();}catch(error){state.receipts=before;throw error;}
  const run=Promise.resolve().then(async()=>{
   let text;
   try{
    if(getRuntime(channel.id)!==runtime||runtime.abort.signal.aborted)throw fail("频道连接已变化，审批未提交");authorize(channel,event);
    if(!entry)throw fail("此审批已结束、过期或不属于你在这个平台会话的任务，请在桌面查看。");
    await decide({channelId:channel.id,receiptId:entry.receipt.id,actorId:event.actorId,approvalId:entry.id,approved});receipt.status="completed";text=approved?"已仅允许这次操作，原任务继续。":"已拒绝这次操作，工具未获得许可。";
   }catch(error){receipt.status="failed";receipt.error=error.message;text=error.message;}
   try{storeReply(receipt,text);}catch{receipt.deliveryError="审批结果无法保存，请在桌面查看。";}
   if(!receipt.deliveryError){try{if(getRuntime(channel.id)!==runtime||runtime.abort.signal.aborted)throw fail("频道已断开");await runtime.adapter.reply(event,text,receipt.id);receipt.deliveryStatus="sent";}catch{receipt.deliveryStatus="failed";receipt.deliveryError="审批结果送达未确认，请在原桌面聊天查看；不会自动重发。";}}
   receipt.updatedAt=Date.now();persist();
  }).finally(()=>jobs.delete(receipt.id));jobs.set(receipt.id,run);
  return {receiptId:receipt.id,messageId:event.messageId,status:receipt.status,controlCommand:"approval"};
 }
 return {sync,clear,publicRequests,decide,handleCommand};
}
module.exports={createChannelApprovals,isApprovalCommand:event=>command(event)!=null};
