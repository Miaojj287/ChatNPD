"use strict";
const crypto=require("node:crypto");
const {snowflake}=require("./rea-channel-discord-content.cjs");
const {imageMime}=require("./rea-chat-modes-images.cjs");
const API_ORIGIN="https://discord.com",API_PREFIX="/api/v10/";
const MAX_FILE_BYTES=10*1024*1024,MAX_RESPONSE_BYTES=1024*1024;
const object=value=>value!==null&&typeof value==="object"&&!Array.isArray(value);
const text=(value,max)=>typeof value==="string"&&value.length>0&&value.length<=max&&!/[\x00-\x1f\x7f]/.test(value);
const safeErrors=new WeakSet();
function issue(code,message,stage="not-sent"){
  const error=Object.assign(Error(message),{code,retryable:false,delivery:{stage}});
  safeErrors.add(error);return error;
}
function attachmentUrl(value,{channelId,attachmentId,name}){
  if(!text(value,16384)||value.includes("\\"))return false;
  let url;try{url=new URL(value);}catch{return false;}
  const parts=url.pathname.split("/");
  if(url.protocol!=="https:"||url.username||url.password||url.port||url.hash
    ||!["cdn.discordapp.com","media.discordapp.net"].includes(url.hostname)
    ||parts.length!==5||!["attachments","ephemeral-attachments"].includes(parts[1])
    ||parts[2]!==channelId||parts[3]!==attachmentId)return false;
  let filename;try{filename=decodeURIComponent(parts[4]);}catch{return false;}
  return filename===name;
}

/** Upload one saved result to the original Discord channel and reply message. */
async function sendDiscordOutput({event,file,receiptId,token,botId,fetch,signal,isCurrent}){
  if(typeof fetch!=="function"||typeof isCurrent!=="function"||typeof signal?.addEventListener!=="function"
    ||!text(token,8192)||token.trim()!==token||!snowflake(botId))
    throw issue("discord_output_invalid","Discord 文件发送入口或机器人身份尚未就绪。");
  const channelId=event?.conversationId,messageId=event?.replyTo,actorId=event?.actorId;
  if(!snowflake(channelId)||!snowflake(messageId)||!snowflake(actorId)||!snowflake(event?.messageId)
    ||!text(receiptId,512))throw issue("discord_output_invalid","Discord 原消息上下文无效，请发送新消息后继续。");
  if(!object(file)||!["image","file"].includes(file.kind)||!text(file.name,255)||file.name.trim()!==file.name
    ||/[\/\\]/.test(file.name)||file.name==="."||file.name===".."
    ||Buffer.from(file.name,"utf8").toString("utf8")!==file.name
    ||!Buffer.isBuffer(file.content)||!Number.isSafeInteger(file.bytes)||file.bytes<1||file.bytes>MAX_FILE_BYTES
    ||file.content.length!==file.bytes||typeof file.sha256!=="string"||!/^[a-f0-9]{64}$/.test(file.sha256)
    ||!text(file.mimeType,200)||!/^[a-z0-9][a-z0-9!#$&^_.+-]*\/[a-z0-9][a-z0-9!#$&^_.+-]*$/i.test(file.mimeType))
    throw issue("discord_output_invalid","Discord 结果原件信息无效或超过本地10 MiB限制，文件未发送。");
  if(crypto.createHash("sha256").update(file.content).digest("hex")!==file.sha256
    ||file.kind==="image"&&imageMime(file.content)!==file.mimeType)
    throw issue("discord_output_invalid","Discord 结果原件摘要或图片格式不符，文件未发送。");
  const content=Buffer.from(file.content),name=file.name,bytes=file.bytes,mimeType=file.mimeType;
  const nonce=crypto.createHash("sha256").update(JSON.stringify(["discord-output-v1",receiptId,file.sha256])).digest("hex").slice(0,24);
  let attempted=false,response,reader;
  const deadline=AbortSignal.any([signal,AbortSignal.timeout(45000)]);
  const current=()=>{
    if(deadline.aborted||!isCurrent())throw issue("discord_output_canceled",attempted
      ?"Discord 连接或消息已变化，文件发送结果未确认；不会自动重复上传。"
      :"Discord 连接或消息已变化，文件未发送。",attempted?"outcome-unknown":"not-sent");
  };
  try{
    current();
    const form=new FormData();
    form.set("payload_json",JSON.stringify({attachments:[{id:0,filename:name}],allowed_mentions:{parse:[],replied_user:false},
      message_reference:{message_id:messageId,channel_id:channelId,fail_if_not_exists:true},nonce,enforce_nonce:true}));
    form.set("files[0]",new Blob([content],{type:mimeType}),name);
    const target=API_ORIGIN+API_PREFIX+"channels/"+channelId+"/messages";
    current();attempted=true;
    // FormData supplies the multipart Content-Type boundary. Bot credentials
    // are sent only to this fixed Discord REST endpoint and never redirected.
    response=await fetch(target,{method:"POST",headers:{authorization:"Bot "+token},body:form,
      signal:deadline,redirect:"error",credentials:"omit"});
    current();
    if(response.redirected===true||response.url&&response.url!==target)
      throw issue("discord_output_unconfirmed","Discord 文件发送响应来源无效；不会自动重复上传。","outcome-unknown");
    if(!response.ok)throw issue("discord_output_rejected",[401,403].includes(response.status)
      ?"Discord 凭据或发送文件权限被拒绝，请检查机器人配置。"
      :response.status===429?"Discord 要求暂缓请求，文件未确认发送；不会自动重复上传。"
      :"Discord 未接受文件发送，请检查原平台与消息权限。","outcome-unknown");
    const declared=response.headers?.get("content-length");
    if(declared!=null&&(!/^\d+$/.test(declared)||Number(declared)>MAX_RESPONSE_BYTES))
      throw issue("discord_output_unconfirmed","Discord 文件发送返回内容超限；结果未确认。","outcome-unknown");
    reader=response.body?.getReader();if(!reader)throw issue("discord_output_unconfirmed","Discord 没有返回完整文件发送确认。","outcome-unknown");
    const chunks=[];let size=0;
    for(;;){const part=await reader.read();current();if(part.done)break;size+=part.value.length;
      if(size>MAX_RESPONSE_BYTES)throw issue("discord_output_unconfirmed","Discord 文件发送返回内容超限；结果未确认。","outcome-unknown");
      chunks.push(Buffer.from(part.value));}
    current();let result;try{result=JSON.parse(Buffer.concat(chunks).toString("utf8"));}catch{
      throw issue("discord_output_unconfirmed","Discord 文件发送确认格式无效；不会自动重复上传。","outcome-unknown");}
    if(!object(result)||!snowflake(result.id)||result.channel_id!==channelId||result.author?.id!==botId
      ||!Array.isArray(result.attachments)||result.attachments.length!==1)
      throw issue("discord_output_unconfirmed","Discord 未确认原频道、机器人和文件发送结果；不会自动重复上传。","outcome-unknown");
    const attachment=result.attachments[0],reference=result.message_reference;
    if(!object(attachment)||!snowflake(attachment.id)||attachment.filename!==name||attachment.size!==bytes
      ||attachment.content_type!=null&&(typeof attachment.content_type!=="string"||attachment.content_type.length>200
        ||attachment.content_type.split(";",1)[0].trim().toLowerCase()!==mimeType.toLowerCase())
      ||!attachmentUrl(attachment.url,{channelId,attachmentId:attachment.id,name})
      ||!object(reference)||reference.message_id!==messageId||reference.channel_id!==channelId
      ||reference.type!=null&&reference.type!==0||result.nonce!=null&&String(result.nonce)!==nonce)
      throw issue("discord_output_unconfirmed","Discord 附件或原消息归属未确认；不会自动重复上传。","outcome-unknown");
    current();return {sent:true,messageId:result.id,attachmentId:attachment.id};
  }catch(error){
    if(deadline.aborted||!isCurrent())throw issue("discord_output_canceled",attempted
      ?"Discord 连接或消息已变化，文件发送结果未确认；不会自动重复上传。"
      :"Discord 连接或消息已变化，文件未发送。",attempted?"outcome-unknown":"not-sent");
    if(safeErrors.has(error))throw error;
    throw issue("discord_output_unconfirmed",attempted
      ?"Discord 文件发送结果尚未确认，请检查原平台；不会自动重复上传。"
      :"Discord 文件发送尚未发起，请检查连接后继续。",attempted?"outcome-unknown":"not-sent");
  }finally{
    content.fill(0);try{await reader?.cancel();}catch{}try{reader?.releaseLock();}catch{}
    if(!reader)try{await response?.body?.cancel();}catch{}
  }
}
module.exports={sendDiscordOutput,MAX_FILE_BYTES};
