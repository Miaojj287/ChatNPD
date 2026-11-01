"use strict";
const crypto=require("node:crypto");
const {imageMime}=require("./rea-chat-modes-images.cjs");
const API="https://api.bot.qq.com",MAX_FILE_BYTES=10*1024*1024;
// Official direct file_data uploads are limited to 5M. Use decimal bytes so
// this path never treats the documentation's limit as a larger MiB allowance.
const MAX_DIRECT_BYTES=5000000,MAX_RESPONSE_BYTES=1024*1024;
const object=value=>value!==null&&typeof value==="object"&&!Array.isArray(value);
const text=(value,max)=>typeof value==="string"&&value.length>0&&value.length<=max&&!/[\x00-\x1f\x7f]/.test(value);
const id=value=>text(value,512)&&!/[\x20]/.test(value);
const safeErrors=new WeakSet();
function issue(code,message,stage="not-sent"){
  const error=Object.assign(Error(message),{code,retryable:false,delivery:{stage}});
  safeErrors.add(error);return error;
}

/** Upload the saved bytes, then send one passive rich-media reply. */
async function sendQQOutput({file,receiptId,kind,targetId,messageId,token,fetch,signal,isCurrent,reserveSequence}){
  if(!["c2c","group"].includes(kind)||!id(targetId)||!id(messageId)||!text(receiptId,512)
    ||!text(token,8192)||token.trim()!==token||typeof fetch!=="function"
    ||typeof isCurrent!=="function"||typeof reserveSequence!=="function"||typeof signal?.addEventListener!=="function")
    throw issue("qq_output_invalid","QQ 文件回传入口或原消息上下文不可用，请发送新消息后继续。");
  if(!object(file)||!["image","file"].includes(file.kind)||!text(file.name,255)||file.name.trim()!==file.name
    ||/[\/\\]/.test(file.name)||[".",".."].includes(file.name)||Buffer.from(file.name,"utf8").toString("utf8")!==file.name
    ||!Buffer.isBuffer(file.content)||!Number.isSafeInteger(file.bytes)||file.bytes<1||file.bytes>MAX_FILE_BYTES
    ||file.content.length!==file.bytes||typeof file.sha256!=="string"||!/^[a-f0-9]{64}$/.test(file.sha256)
    ||!text(file.mimeType,200)||!/^[a-z0-9][a-z0-9!#$&^_.+-]*\/[a-z0-9][a-z0-9!#$&^_.+-]*$/i.test(file.mimeType))
    throw issue("qq_output_invalid","QQ 结果原件信息无效或超过本地10 MiB限制，文件未发送。");
  if(file.bytes>MAX_DIRECT_BYTES)
    throw issue("qq_output_too_large","QQ 当前直接回传上限为5 MB；更大的原件保留在桌面结果中，尚未分片上传。");
  if(crypto.createHash("sha256").update(file.content).digest("hex")!==file.sha256
    ||file.kind==="image"&&imageMime(file.content)!==file.mimeType)
    throw issue("qq_output_invalid","QQ 结果原件摘要或图片格式不符，文件未发送。");
  if(file.kind==="image"&&!["image/png","image/jpeg"].includes(file.mimeType))
    throw issue("qq_output_image_unsupported","QQ 图片回传目前支持PNG和JPEG；此原件保留在桌面结果中。");
  const content=Buffer.from(file.content),name=file.name,fileType=file.kind==="image"?1:4;
  const prefix=API+"/v2/"+(kind==="c2c"?"users":"groups")+"/"+encodeURIComponent(targetId);
  const deadline=AbortSignal.any([signal,AbortSignal.timeout(45000)]);
  let stage="not-sent";
  const current=()=>{
    if(deadline.aborted||!isCurrent())throw issue("qq_output_canceled",stage==="message-attempted"
      ?"QQ 连接或原消息已变化，文件发送结果未确认；不会自动重复发送。"
      :"QQ 连接或原消息已变化，文件未发送。",stage==="message-attempted"?"outcome-unknown":"not-sent");
  };
  async function request(suffix,body){
    const target=prefix+suffix;let response,reader;
    try{
      current();response=await fetch(target,{method:"POST",headers:{accept:"application/json","content-type":"application/json",authorization:"QQBot "+token},
        body:JSON.stringify(body),signal:deadline,redirect:"error",credentials:"omit"});
      current();
      if(response.redirected===true||response.url&&response.url!==target)
        throw issue("qq_output_unconfirmed","QQ 文件回传响应来源未确认，请查看原平台。",stage==="message-attempted"?"outcome-unknown":"not-sent");
      if(!response.ok)throw issue("qq_output_rejected",[401,403].includes(response.status)
        ?"QQ 凭据或富媒体权限被拒绝，请检查开放平台配置。"
        :response.status===429?"QQ 要求暂缓请求，文件未确认发送；不会自动重复发送。"
        :"QQ 未接受文件回传，请检查原平台和富媒体权限。",stage==="message-attempted"?"outcome-unknown":"not-sent");
      const declared=response.headers?.get("content-length");
      if(declared!=null&&(!/^\d+$/.test(declared)||Number(declared)>MAX_RESPONSE_BYTES))
        throw issue("qq_output_unconfirmed","QQ 文件回传确认内容超限。",stage==="message-attempted"?"outcome-unknown":"not-sent");
      reader=response.body?.getReader();if(!reader)throw issue("qq_output_unconfirmed","QQ 没有返回完整文件回传确认。",stage==="message-attempted"?"outcome-unknown":"not-sent");
      const parts=[];let size=0;
      for(;;){const part=await reader.read();current();if(part.done)break;size+=part.value.length;
        if(size>MAX_RESPONSE_BYTES)throw issue("qq_output_unconfirmed","QQ 文件回传确认内容超限。",stage==="message-attempted"?"outcome-unknown":"not-sent");
        parts.push(Buffer.from(part.value));}
      current();let value;try{value=JSON.parse(Buffer.concat(parts).toString("utf8"));}catch{
        throw issue("qq_output_unconfirmed","QQ 文件回传确认格式无效。",stage==="message-attempted"?"outcome-unknown":"not-sent");}
      if(!object(value)||value.code!=null&&value.code!==0)
        throw issue("qq_output_rejected","QQ 未接受文件回传，请检查原平台与消息权限。",stage==="message-attempted"?"outcome-unknown":"not-sent");
      return value;
    }finally{try{await reader?.cancel();}catch{}try{reader?.releaseLock();}catch{}if(!reader)try{await response?.body?.cancel();}catch{}}
  }
  try{
    current();stage="upload-attempted";
    const uploaded=await request("/files",{file_type:fileType,file_name:name,file_data:content.toString("base64"),srv_send_msg:false});
    if(!id(uploaded.file_uuid)||!text(uploaded.file_info,512*1024)||!Number.isSafeInteger(uploaded.ttl)||uploaded.ttl<0)
      throw issue("qq_output_unconfirmed","QQ 未返回有效文件资料，文件未发送。","not-sent");
    const uploadedAt=Date.now(),expiresAt=uploaded.ttl===0?Infinity:uploadedAt+uploaded.ttl*1000;
    if(uploaded.ttl!==0&&!Number.isSafeInteger(expiresAt))
      throw issue("qq_output_unconfirmed","QQ 文件资料有效期无效，文件未发送。","not-sent");
    current();if(Date.now()>=expiresAt)throw issue("qq_output_expired","QQ 文件资料已过期，文件未发送。","not-sent");
    // The adapter checks the original context and its shared passive-reply
    // quota here, then consumes exactly one sequence before the send attempt.
    const seq=reserveSequence();if(!Number.isSafeInteger(seq)||seq<1)throw issue("qq_output_invalid","QQ 被动回复序号不可用，文件未发送。");
    current();stage="message-attempted";
    const sent=await request("/messages",{msg_type:7,media:{file_info:uploaded.file_info},msg_id:messageId,msg_seq:seq});
    if(!id(sent.id))throw issue("qq_output_unconfirmed","QQ 未确认文件回复发送结果，请查看原平台；不会自动重发。","outcome-unknown");
    current();return {sent:true,messageId:sent.id,fileUuid:uploaded.file_uuid};
  }catch(error){
    if(deadline.aborted||!isCurrent())throw issue("qq_output_canceled",stage==="message-attempted"
      ?"QQ 连接或原消息已变化，文件发送结果未确认；不会自动重复发送。"
      :"QQ 连接或原消息已变化，文件未发送。",stage==="message-attempted"?"outcome-unknown":"not-sent");
    if(safeErrors.has(error))throw error;
    throw issue("qq_output_unconfirmed",stage==="message-attempted"
      ?"QQ 文件发送结果尚未确认，请查看原平台；不会自动重复发送。"
      :"QQ 文件上传未确认，文件未发送，请检查连接和富媒体权限。",stage==="message-attempted"?"outcome-unknown":"not-sent");
  }finally{content.fill(0);}
}
module.exports={sendQQOutput,MAX_FILE_BYTES,MAX_DIRECT_BYTES};
