"use strict";
const {randomUUID}=require('node:crypto'),{requestOf,contentOf}=require('./rea-chat-elicitation-schema.cjs');
const object=value=>value!=null&&typeof value==='object'&&!Array.isArray(value);
function createChatElicitation({ipcMain,trusted,store,running,events,emit,openUrl}){
 const pending=new Map();
 const urlElicitation=require('./rea-chat-elicitation-url.cjs').createChatUrlElicitation({ipcMain,trusted,store,running,events,emit,openUrl,hasOtherPending:threadId=>[...pending.values()].some(row=>row.threadId===threadId)});
 function publish(row,change){const thread=store.update(row.threadId,t=>{const m=t.messages.find(m=>m.id===row.assistantId&&m.requestId===row.turnRequestId);if(!m)throw Error('插件表单已离开原回复');change(m);});
  const message=thread.messages.find(m=>m.id===row.assistantId);emit(row.sender,{type:'elicitation',threadId:row.threadId,requestId:row.turnRequestId,assistantId:row.assistantId,mcpElicitations:message.mcpElicitations});}
 function active(row){const task=running.get(row.threadId);row.assertCurrent();if(task?.requestId!==row.turnRequestId||task.sender!==row.sender||row.sender.isDestroyed()||row.signal.aborted)throw Error('原插件信息请求已结束');}
 ipcMain.handle('rea:chat:elicitation:answer',(event,input)=>{
  if(urlElicitation.owns(input?.inputId))return urlElicitation.answer(event,input);
  let dispatched=false;
  try{
   trusted(event);if(!object(input)||Object.keys(input).some(k=>!['id','inputId','action','content'].includes(k))||!['accept','decline','cancel'].includes(input.action))throw Error('插件表单回答无效');
   const row=pending.get(input.inputId);if(!row||row.threadId!==input.id||event.sender!==row.sender||!events.isReader(event.sender,input.id)||store.read(input.id).archived)throw Error('插件表单不属于当前聊天窗口');active(row);
   const content=input.action==='accept'?contentOf(row.rawSchema,input.content):undefined;
   if(input.action!=='accept'&&input.content!=null)throw Error('拒绝或取消不能提交表单字段');
   dispatched=true;const decision=row.finish(input.action,{action:input.action,...(content?{content}:{})});if(decision?.handled!==true)throw Error('原插件表单决定未确认');return{handled:true,inputId:row.id};
  }catch{
   // Electron invoke does not retain arbitrary Error properties. Return a
   // bounded decision record so pre-submit rejection cannot lock the form.
   const inputId=typeof input?.inputId==='string'&&/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(input.inputId)?input.inputId:null;
   return{handled:false,inputId,status:dispatched?'outcome-unknown':'rejected',definitelyNotSubmitted:!dispatched,submitted:dispatched,
    message:dispatched?'原插件表单决定未确认，请在桌面检查；不会重复提交。':'插件表单没有提交，请检查字段及当前聊天后重试。'};
  }
 });
 function channelRow(proof,inputId){
  const task=running.get(proof.threadId),thread=store.read(proof.threadId);
  if(thread.archived||task!==proof.task||task?.requestId!==proof.requestId||task.sender!==proof.sender||proof.sender.isDestroyed()||task.controller?.signal.aborted)throw Error('原频道插件任务已结束');
  const user=thread.messages.filter(m=>m.role==='user'&&m.channelClientMessageId===proof.clientMessageId);
  const assistant=user.length===1?thread.messages[thread.messages.indexOf(user[0])+1]:null;
  if(assistant?.id!==proof.messageId||assistant.requestId!==proof.requestId||assistant.status!=='streaming')throw Error('插件表单不属于原频道消息');
  const rows=[...pending.values()].filter(r=>r.threadId===proof.threadId&&r.assistantId===proof.messageId&&r.turnRequestId===proof.requestId&&(inputId==null||r.id===inputId));
  if(rows.length===0)return null;if(rows.length!==1)throw Error('原插件表单归属不唯一');
  const row=rows[0];active(row);
  const saved=assistant.mcpElicitations?.find(r=>r.id===row.id&&r.toolCallId===row.toolCallId&&r.threadId===row.threadId&&r.localMessageId===row.assistantId&&r.requestId===row.turnRequestId&&r.status==='pending');
  if(row.sender!==proof.sender||!saved||saved.expiresAt!==row.expiresAt||row.expiresAt<=Date.now())throw Error('原插件表单已变化或到期');
  return{row,saved};
 }
 function readChannelOwned(proof,inputId){const found=channelRow(proof,inputId);if(!found)return null;const{row,saved}=found;return{id:row.id,threadId:row.threadId,assistantId:row.assistantId,turnRequestId:row.turnRequestId,toolCallId:row.toolCallId,sender:row.sender,createdAt:row.createdAt,expiresAt:row.expiresAt,rawSchema:row.rawSchema,schema:saved.schema,standardChannelEligible:row.standardChannelEligible};}
 function answerChannelOwned(proof,input){
  let dispatched=false;
  try{
   const found=channelRow(proof,input.inputId);if(!found||!found.row.standardChannelEligible)throw Error('这份表单请在桌面处理');
   if(!['accept','decline','cancel'].includes(input.action)||input.action!=='accept'&&input.content!=null)throw Error('插件表单回答无效');
   const content=input.action==='accept'?contentOf(found.row.rawSchema,input.content):undefined;
   dispatched=true;const result=found.row.finish(input.action,{action:input.action,...(content?{content}:{})});
   if(result?.handled!==true)throw Error('原插件表单决定未确认，不能重复提交');
   return{handled:true,inputId:found.row.id,turnId:found.row.turnRequestId,action:input.action};
  }catch(error){Object.assign(error,{operationRejected:!dispatched,submitted:dispatched,definitelyNotSubmitted:!dispatched});throw error;}
 }
 return{readChannelOwned,answerChannelOwned,onServerNotification:(message,owner)=>urlElicitation.notify(message,owner),onServerReply:(message,owner,status)=>urlElicitation.replyDelivery(message,owner,status),async request(message,context){
  if(message?.params?.mode==='url')return urlElicitation.request(message,context);
  if(message?.method!=='elicitation/create'||!context?.budget||typeof context.assertCurrent!=='function')throw Error('当前工具不能接收这类服务请求');
  context.assertCurrent();const task=running.get(context.chatId),thread=store.read(context.chatId),assistant=thread.messages.find(m=>m.id===context.assistantId&&m.requestId===context.turnRequestId);
  if(!task||task.requestId!==context.turnRequestId||!assistant||assistant.status!=='streaming'||task.sender.isDestroyed()||thread.archived
   ||[...pending.values()].some(row=>row.threadId===context.chatId)||urlElicitation.hasPending(context.chatId)||(assistant.mcpElicitations??[]).length>=16)throw Error('插件表单没有当前运行回合的归属');
  const standardChannelEligible=require("./rea-channel-chat-elicitation.cjs").channelFormEligibility(message.params).eligible;
  const raw=requestOf(message.params),safe=requestOf(context.sanitize(message.params));
  return context.budget.userWait(signal=>new Promise((resolve,reject)=>{
   const row={id:randomUUID(),threadId:context.chatId,assistantId:context.assistantId,turnRequestId:context.turnRequestId,toolCallId:context.toolCallId,sender:task.sender,signal,rawSchema:raw.schema,standardChannelEligible,assertCurrent:context.assertCurrent,createdAt:Date.now()};
   const finish=(status,value)=>{if(!pending.has(row.id))return{handled:false};pending.delete(row.id);signal.removeEventListener('abort',abort);row.sender.removeListener('destroyed',abort);
    try{publish(row,m=>{const r=m.mcpElicitations.find(r=>r.id===row.id);r.status=status;r.completedAt=Date.now();});}catch(e){reject(e);return{handled:false};}if(value){resolve(value);return{handled:true};}reject(signal.reason??Error('插件表单等待已结束'));return{handled:false};};
   const abort=()=>finish(signal.reason?.code==='USER_STOP'?'stopped':'interrupted');row.finish=finish;pending.set(row.id,row);signal.addEventListener('abort',abort,{once:true});row.sender.once('destroyed',abort);
   row.expiresAt=row.createdAt+context.budget.remainingWaitMs();
   try{publish(row,m=>{m.mcpElicitations=[...(m.mcpElicitations??[]),{id:row.id,threadId:row.threadId,localMessageId:row.assistantId,requestId:row.turnRequestId,toolCallId:row.toolCallId,
     serverName:context.serverName,message:safe.message,schema:safe.schema,status:'pending',createdAt:row.createdAt,expiresAt:row.expiresAt}];});}
   catch(e){pending.delete(row.id);signal.removeEventListener('abort',abort);row.sender.removeListener('destroyed',abort);reject(e);}
   if(signal.aborted)abort();
  }));
 }};
}
module.exports={createChatElicitation};
