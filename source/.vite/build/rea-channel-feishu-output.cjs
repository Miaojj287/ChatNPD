"use strict";
const crypto=require("node:crypto");
const {imageMime}=require("./rea-chat-modes-images.cjs");
const ORIGIN="https://open.feishu.cn",BASE=ORIGIN+"/open-apis/im/v1",MAX_BYTES=10*1024*1024,MAX_RESPONSE=1024*1024;
const object=value=>value!==null&&typeof value==="object"&&!Array.isArray(value);
const text=(value,max)=>typeof value==="string"&&value.length>0&&value.length<=max&&!/[\x00-\x1f\x7f]/.test(value);
const safeErrors=new WeakSet();
function issue(code,message,stage="not-sent"){const error=Object.assign(Error(message),{code,retryable:false,delivery:{stage}});safeErrors.add(error);return error;}
function fileType(mime,bytes){
 const ole=bytes.length>=8&&bytes.subarray(0,8).equals(Buffer.from([208,207,17,224,161,177,26,225])),zip=bytes.length>=4&&bytes.subarray(0,4).equals(Buffer.from([80,75,3,4]));
 if(mime==="application/pdf"&&bytes.subarray(0,5).toString("ascii")==="%PDF-")return "pdf";
 if(ole)return {"application/msword":"doc","application/vnd.ms-excel":"xls","application/vnd.ms-powerpoint":"ppt"}[mime]??"stream";
 if(zip)return {"application/vnd.openxmlformats-officedocument.wordprocessingml.document":"doc","application/vnd.openxmlformats-officedocument.spreadsheetml.sheet":"xls","application/vnd.openxmlformats-officedocument.presentationml.presentation":"ppt"}[mime]??"stream";
 return "stream";
}
async function sendFeishuOutput({event,file,receiptId,fetch,signal,isCurrent,accessToken}){
 if(typeof fetch!=="function"||typeof accessToken!=="function"||typeof isCurrent!=="function"||typeof signal?.addEventListener!=="function"||!text(event?.replyTo,256)||!text(event?.actorId,256)||!text(event?.conversationId,512)||!text(event?.chatId,256)||!text(receiptId,512))throw issue("feishu_output_invalid","飞书原消息发送上下文尚未就绪。");
 if(!object(file)||!["image","file"].includes(file.kind)||!text(file.name,255)||/[\/\\]/.test(file.name)||[".",".."].includes(file.name)||!Buffer.isBuffer(file.content)||!Number.isSafeInteger(file.bytes)||file.bytes<1||file.bytes>MAX_BYTES||file.bytes!==file.content.length||typeof file.sha256!=="string"||! /^[a-f0-9]{64}$/.test(file.sha256)||!text(file.mimeType,200)||! /^[a-z0-9!#$&^_.+-]+\/[a-z0-9!#$&^_.+-]+$/i.test(file.mimeType))throw issue("feishu_output_invalid","飞书结果原件信息无效或超过本地 10 MiB 限制，文件未发送。");
 if(crypto.createHash("sha256").update(file.content).digest("hex")!==file.sha256||file.kind==="image"&&imageMime(file.content)!==file.mimeType)throw issue("feishu_output_invalid","飞书结果原件摘要或图片格式不符，文件未发送。");
 let sendAttempted=false;
 const current=()=>{if(signal.aborted||!isCurrent())throw issue("feishu_output_canceled",sendAttempted?"飞书原连接或消息已变化，发送结果尚未确认；不会重复发送。":"飞书原连接或消息已变化，文件未发送。",sendAttempted?"outcome-unknown":"not-sent");};
 const kind=file.kind,name=file.name,mime=file.mimeType,replyTo=event.replyTo,replyInThread=event.group===true,content=Buffer.from(file.content);
 const uuid=crypto.createHash("sha256").update(JSON.stringify(["feishu-output-v1",receiptId,file.sha256])).digest("hex").slice(0,32);
 async function call(url,options,timeout){
  if(new URL(url).origin!==ORIGIN)throw issue("feishu_output_invalid","飞书文件请求地址无效。");
  current();const deadline=AbortSignal.any([signal,AbortSignal.timeout(timeout)]),response=await fetch(url,{...options,headers:{accept:"application/json",...options.headers},signal:deadline,redirect:"error",credentials:"omit"});current();
  if(!response.ok||response.redirected===true)throw issue([401,403].includes(response.status)?"feishu_output_auth":"feishu_output_api",[401,403].includes(response.status)?"飞书文件发送授权或机器人权限不足，请检查平台配置。":"飞书平台未确认文件请求。",sendAttempted?"outcome-unknown":"not-sent");
  if(response.url&&new URL(response.url).origin!==ORIGIN)throw issue("feishu_output_api","飞书文件响应归属无效。",sendAttempted?"outcome-unknown":"not-sent");
  const reader=response.body?.getReader();if(!reader)throw issue("feishu_output_api","飞书平台响应为空。",sendAttempted?"outcome-unknown":"not-sent");
  const chunks=[];let bytes=0;
  try{for(;;){const part=await reader.read();current();if(deadline.aborted)throw issue("feishu_output_api","飞书文件请求超时。",sendAttempted?"outcome-unknown":"not-sent");if(part.done)break;bytes+=part.value.length;if(bytes>MAX_RESPONSE)throw issue("feishu_output_api","飞书平台响应超过处理限制。",sendAttempted?"outcome-unknown":"not-sent");chunks.push(Buffer.from(part.value));}}
  finally{try{await reader.cancel();}catch{}try{reader.releaseLock();}catch{}}
  let result;try{result=JSON.parse(Buffer.concat(chunks).toString("utf8"));}catch{throw issue("feishu_output_api","飞书平台返回格式无效。",sendAttempted?"outcome-unknown":"not-sent");}
  if(!object(result)||result.code!==0)throw issue("feishu_output_api","飞书平台未确认文件请求，请检查机器人资源和消息权限。",sendAttempted?"outcome-unknown":"not-sent");
  current();return result;
 }
 try{
  current();const token=await accessToken();current();if(!text(token,8192))throw issue("feishu_output_auth","飞书文件发送授权尚未确认。");
  const form=new FormData();
  if(kind==="image"){form.set("image_type","message");form.set("image",new Blob([content],{type:mime}),name);}
  else{form.set("file_type",fileType(mime,content));form.set("file_name",name);form.set("file",new Blob([content],{type:mime}),name);}
  const uploaded=await call(BASE+(kind==="image"?"/images":"/files"),{method:"POST",headers:{authorization:"Bearer "+token},body:form},45000);
  const key=kind==="image"?uploaded.data?.image_key:uploaded.data?.file_key;
  if(!text(key,256))throw issue("feishu_output_api","飞书没有返回有效文件资源标识，文件未发送。");
  const payload={msg_type:kind,content:JSON.stringify(kind==="image"?{image_key:key}:{file_key:key}),reply_in_thread:replyInThread,uuid};
  current();sendAttempted=true;
  const result=await call(BASE+"/messages/"+encodeURIComponent(replyTo)+"/reply",{method:"POST",headers:{"content-type":"application/json",authorization:"Bearer "+token},body:JSON.stringify(payload)},15000);
  return {sent:true,messageId:text(result.data?.message_id,256)?result.data.message_id:null};
 }catch(error){
  if(safeErrors.has(error))throw error;
  if(signal.aborted||!isCurrent())throw issue("feishu_output_canceled",sendAttempted?"飞书原连接或消息已变化，发送结果尚未确认；不会重复发送。":"飞书原连接或消息已变化，文件未发送。",sendAttempted?"outcome-unknown":"not-sent");
  throw issue(sendAttempted?"feishu_output_unconfirmed":"feishu_output_upload",sendAttempted?"飞书文件发送结果尚未确认，请检查原平台；不会自动重复发送。":"飞书文件上传或授权请求失败，文件未发送。",sendAttempted?"outcome-unknown":"not-sent");
 }finally{content.fill(0);}
}
module.exports={sendFeishuOutput};
