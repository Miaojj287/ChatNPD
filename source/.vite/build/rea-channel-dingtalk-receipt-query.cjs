"use strict";
// Read one already accepted single-chat robot message. This module cannot send,
// upload, recall, re-create a message or acquire a new message owner.
const SEND_WINDOW_MS=24*60*60*1000,MAX_RESPONSE_BYTES=1024*1024;
const ENDPOINT="https://api.dingtalk.com/v1.0/robot/oToMessages/readStatus";
const object=value=>value!==null&&typeof value==="object"&&!Array.isArray(value);
const own=(value,key)=>{if(!object(value))return undefined;const d=Object.getOwnPropertyDescriptor(value,key);return d&&Object.hasOwn(d,"value")?d.value:undefined;};
const identifier=(value,max=4096)=>typeof value==="string"&&value.length>0&&value.length<=max&&value.trim()===value&&!/[\x00-\x20\x7f]/.test(value)&&Buffer.from(value,"utf8").toString("utf8")===value;
const processKey=value=>identifier(value)&&(!/[/\\?#:]/.test(value)||/^[A-Za-z0-9_+./=-]+$/.test(value)&&!value.startsWith("//"));
const safeErrors=new WeakSet();
function issue(code,message,stage="not-queried"){
 const error=Object.assign(Error(message),{code,retryable:false,query:{stage}});safeErrors.add(error);return error;
}
function dingtalkReceiptQueryPolicy({event,receiptId,processQueryKey,sentAt,robotCode,recipientUserId,now=Date.now()}={}){
 if(!object(event)||own(event,"group")!==false||!["messageId","actorId","conversationId"].every(key=>identifier(own(event,key),1024))
  ||!identifier(receiptId,1024)||!processKey(processQueryKey)||!identifier(robotCode,256)
  ||!identifier(recipientUserId,1024)||recipientUserId!==own(event,"actorId")
  ||!Number.isSafeInteger(sentAt)||sentAt<=0||!Number.isSafeInteger(now)||now<=0||sentAt>now)
  return{available:false,code:"dingtalk_receipt_owner",reason:"钉钉原单聊文件回执、机器人或接收人归属不可证明，暂不能查询。"};
 if(now-sentAt>=SEND_WINDOW_MS)return{available:false,code:"dingtalk_receipt_expired",reason:"钉钉此消息已超过发送后24小时查询窗口，请在原平台查看。"};
 return{available:true,code:null,reason:null};
}
// Safe persistent/public projection. The service must separately bind this
// observation to the exact saved receipt/output owner and query revision.
function readDingTalkReceiptStatus(value){
 if(own(value,"version")!==1||own(value,"queryState")!=="observed"||!Number.isSafeInteger(own(value,"observedAt"))||own(value,"observedAt")<=0
   ||!["SUCCESS","RECALLED","PROCESSING"].includes(own(value,"sendStatus"))||typeof own(value,"recipientMatched")!=="boolean")return null;
 const sendStatus=own(value,"sendStatus"),readStatus=own(value,"readStatus"),humanRead=own(value,"humanRead"),matched=own(value,"recipientMatched");
 if(readStatus!==null&&!["READ","UNREAD"].includes(readStatus)||!["read","unread","unknown"].includes(humanRead))return null;
 const expected=sendStatus==="SUCCESS"&&matched&&readStatus!==null?(readStatus==="READ"?"read":"unread"):"unknown";
 if(humanRead!==expected||!matched&&readStatus!==null||sendStatus!=="SUCCESS"&&readStatus!==null)return null;
 return{version:1,queryState:"observed",observedAt:own(value,"observedAt"),sendStatus,recipientMatched:matched,readStatus,humanRead};
}
function statusObservation(raw,recipientUserId,observedAt){
 if(!object(raw)||own(raw,"code")!=null&&![0,"0"].includes(own(raw,"code"))||!["SUCCESS","RECALLED","PROCESSING"].includes(own(raw,"sendStatus")))
  throw issue("dingtalk_receipt_unconfirmed","钉钉没有返回明确的消息发送状态；未改为发送或阅读成功。","outcome-unknown");
 const list=own(raw,"messageReadInfoList");
 if(list!=null&&(!Array.isArray(list)||list.length>1))throw issue("dingtalk_receipt_owner","钉钉查询结果接收人不属于原单人消息，状态未采用。","outcome-unknown");
 let recipientMatched=false,readStatus=null;
 if(list?.length){const row=list[0];if(!object(row)||own(row,"userId")!==recipientUserId)
   throw issue("dingtalk_receipt_owner","钉钉查询结果接收人不属于原单人消息，状态未采用。","outcome-unknown");
  recipientMatched=true;if(!["READ","UNREAD"].includes(own(row,"readStatus")))throw issue("dingtalk_receipt_unconfirmed","钉钉没有返回明确的接收人阅读状态，未采用结果。","outcome-unknown");
  if(own(raw,"sendStatus")==="SUCCESS")readStatus=own(row,"readStatus");
 }
 return readDingTalkReceiptStatus({version:1,queryState:"observed",observedAt,sendStatus:own(raw,"sendStatus"),recipientMatched,readStatus,
  humanRead:readStatus===null?"unknown":readStatus==="READ"?"read":"unread"});
}
async function queryDingTalkReceiptStatus({event,receiptId,processQueryKey,sentAt,robotCode,recipientUserId,fetch,signal,isCurrent,accessToken,now=Date.now}={}){
 if(typeof fetch!=="function"||typeof isCurrent!=="function"||typeof accessToken!=="function"||typeof now!=="function"||typeof signal?.addEventListener!=="function")
  throw issue("dingtalk_receipt_owner","钉钉原回执查询所有者不可用，未发起查询。");
 const initial=dingtalkReceiptQueryPolicy({event,receiptId,processQueryKey,sentAt,robotCode,recipientUserId,now:now()});
 if(!initial.available)throw issue(initial.code,initial.reason);
 // Freeze values before awaits; caller objects cannot retarget this read.
 const fixedEvent=Object.freeze({messageId:own(event,"messageId"),actorId:own(event,"actorId"),conversationId:own(event,"conversationId"),group:false});
 const identity={event:fixedEvent,receiptId,processQueryKey,sentAt,robotCode,recipientUserId};
 const deadline=AbortSignal.any([signal,AbortSignal.timeout(15000)]);let stage="not-queried",response,reader;
 function current(){const policy=dingtalkReceiptQueryPolicy({...identity,now:now()});
  if(!policy.available)throw issue(policy.code,policy.reason,stage==="query-attempted"?"outcome-unknown":stage);
  if(deadline.aborted||isCurrent()!==true)throw issue("dingtalk_receipt_canceled",stage==="query-attempted"?"钉钉原回执或连接已变化，查询结果未确认；没有重发消息。":"钉钉原回执或连接已变化，未查询消息状态。",stage==="query-attempted"?"outcome-unknown":stage);
 }
 try{
  current();const token=await accessToken();current();if(!identifier(token,8192))throw issue("dingtalk_receipt_auth","钉钉回执查询授权未确认，未发起状态查询。");
  const target=new URL(ENDPOINT);target.searchParams.set("robotCode",robotCode);target.searchParams.set("processQueryKey",processQueryKey);
  stage="query-attempted";response=await fetch(target.href,{method:"GET",headers:{accept:"application/json","x-acs-dingtalk-access-token":token},redirect:"error",credentials:"omit",signal:deadline});current();
  if(response.redirected===true||response.url&&response.url!==target.href)throw issue("dingtalk_receipt_unconfirmed","钉钉状态响应来源未确认，结果未采用。","outcome-unknown");
  const declared=response.headers?.get("content-length");if(declared!=null&&(!/^\d+$/.test(declared)||Number(declared)>MAX_RESPONSE_BYTES))throw issue("dingtalk_receipt_unconfirmed","钉钉状态响应超过读取范围，結果未采用。","outcome-unknown");
  reader=response.body?.getReader();if(!reader)throw issue("dingtalk_receipt_unconfirmed","钉钉没有返回完整状态响应，结果未采用。","outcome-unknown");
  const chunks=[];let bytes=0;for(;;){const part=await reader.read();current();if(part.done)break;bytes+=part.value.length;if(bytes>MAX_RESPONSE_BYTES)throw issue("dingtalk_receipt_unconfirmed","钉钉状态响应超过读取范围，结果未采用。","outcome-unknown");chunks.push(Buffer.from(part.value));}
  let raw;try{raw=JSON.parse(new TextDecoder("utf-8",{fatal:true}).decode(Buffer.concat(chunks)));}catch{throw issue("dingtalk_receipt_unconfirmed","钉钉状态响应格式无法确认，结果未采用。","outcome-unknown");}
  if(!response.ok){
   if([401,403].includes(response.status))throw issue("dingtalk_receipt_permission","钉钉状态查询权限被拒绝，请核对企业内机器人发送消息权限。","rejected");
   if(response.status===400&&own(raw,"code")==="processQueryKey.expireTime")throw issue("dingtalk_receipt_data_unavailable","钉钉尚未生成可查询数据或已过期，当前状态未确认。","rejected");
   if(response.status===429)throw issue("dingtalk_receipt_rate_limit","钉钉要求暂缓状态查询，没有自动重试。","rejected");
   throw issue("dingtalk_receipt_rejected","钉钉未接受状态查询，结果未采用；没有重发消息。","rejected");
  }
  current();const result=statusObservation(raw,recipientUserId,now());current();return result;
 }catch(error){if(safeErrors.has(error))throw error;
  throw issue("dingtalk_receipt_unconfirmed",stage==="query-attempted"?"钉钉状态查询结果未确认，没有自动重试或重发消息。":"钉钉查询授权或原归属无法确认，未发起状态查询。",stage==="query-attempted"?"outcome-unknown":"not-queried");
 }finally{try{await reader?.cancel();}catch{}try{reader?.releaseLock();}catch{}if(!reader)try{await response?.body?.cancel();}catch{}}
}
module.exports={queryDingTalkReceiptStatus,dingtalkReceiptQueryPolicy,readDingTalkReceiptStatus,SEND_WINDOW_MS};
