"use strict";
const UUID=/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
let current=null;
const fail=message=>Object.assign(Error(message),{code:"channel_approval_unavailable",status:409});
function registerChannelChatApprovals({store,running,toolApproval}){
 function owned(sessionId,turnId,clientMessageId){
  if(typeof sessionId!=="string"||!sessionId.startsWith("chat:")||!UUID.test(sessionId.slice(5))||!UUID.test(turnId??""))throw fail("频道聊天审批归属无效");
  const id=sessionId.slice(5),thread=store.read(id),task=running.get(id);
  if(thread.archived||!task||task.requestId!==turnId||task.controller.signal.aborted||task.sender?.isDestroyed())throw fail("此频道回复已结束或停止，审批未提交");
  const matches=thread.messages.map((message,index)=>({message,index})).filter(({message})=>message.role==="user"&&message.channelClientMessageId===clientMessageId);
  if(matches.length!==1||thread.messages[matches[0].index+1]?.requestId!==turnId)throw fail("这条审批不属于原频道消息");
  return id;
 }
 current={pending({sessionId,turnId,clientMessageId}){
  const id=owned(sessionId,turnId,clientMessageId);
  return toolApproval.phoneSnapshot(id,turnId).map(row=>({approvalId:row.approvalId,turnId:row.turnId,kind:"tool",title:row.toolName,serverName:row.serverName,arguments:row.arguments,expiresAt:row.expiresAt}));
 },decide({sessionId,turnId,clientMessageId,approvalId,approved}){
  const id=owned(sessionId,turnId,clientMessageId);
  return toolApproval.phoneDecide({threadId:id,requestId:turnId,approvalId,approved});
 }};
 return current;
}
function channelChatApprovals(){if(!current)throw fail("频道聊天审批服务尚未就绪");return current;}
module.exports={registerChannelChatApprovals,channelChatApprovals};
