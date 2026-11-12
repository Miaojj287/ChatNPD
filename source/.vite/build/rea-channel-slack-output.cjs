"use strict";
const crypto=require("node:crypto");
const {imageMime}=require("./rea-chat-modes-images.cjs");
const {validId,validTs}=require("./rea-channel-slack-content.cjs");
const MAX_FILE_BYTES=10*1024*1024,MAX_RESPONSE_BYTES=1024*1024;
const object=value=>value!==null&&typeof value==="object"&&!Array.isArray(value);
const text=(value,max)=>typeof value==="string"&&value.length>0&&value.length<=max&&!/[\x00-\x1f\x7f]/.test(value);
const safeErrors=new WeakSet();
function issue(code,message,stage="not-sent"){
  const error=Object.assign(Error(message),{code,retryable:false,delivery:{stage}});safeErrors.add(error);return error;
}
function slackUploadUrl(value){
  if(!text(value,16384)||value.includes("\\"))throw issue("slack_output_url","Slack 返回的文件上传地址无效，原件未发送。");
  let url;try{url=new URL(value);}catch{throw issue("slack_output_url","Slack 返回的文件上传地址无效，原件未发送。");}
  if(url.protocol!=="https:"||url.hostname!=="files.slack.com"||url.username||url.password||url.port||url.hash
    ||!/^\/upload\/v1\/[A-Za-z0-9._~-]+$/.test(url.pathname))
    throw issue("slack_output_url","Slack 返回的上传地址不属于当前支持的官方文件服务，原件未发送。");
  return url.href;
}

/** One confirmed saved-result send. Adapter owns original-context/dedup state.
 * File upload URLs receive only bytes; credentials stay on fixed Slack APIs. */
async function sendSlackOutput({event,file,receiptId,token,botId,fetch,signal,isCurrent}){
  if(!object(event)||!text(event.messageId,256)||!validId(event.actorId)||!text(event.conversationId,256)
    ||!validId(event.channelId)||!validTs(event.threadTs)||!validTs(event.replyTo)
    ||!text(receiptId,512)||typeof token!=="string"||!/^xoxb-[A-Za-z0-9-]{8,8192}$/.test(token)
    ||botId!=null&&!validId(botId)||typeof fetch!=="function"||typeof isCurrent!=="function"
    ||typeof signal?.addEventListener!=="function")
    throw issue("slack_output_invalid","Slack 原消息、机器人或文件回传入口尚未就绪。");
  if(!object(file)||!["image","file"].includes(file.kind)||!text(file.name,255)||file.name.trim()!==file.name
    ||/[\/\\:]/.test(file.name)||[".",".."].includes(file.name)||Buffer.from(file.name,"utf8").toString("utf8")!==file.name
    ||!Buffer.isBuffer(file.content)||!Number.isSafeInteger(file.bytes)||file.bytes<1||file.bytes>MAX_FILE_BYTES
    ||file.content.length!==file.bytes||typeof file.sha256!=="string"||!/^[a-f0-9]{64}$/.test(file.sha256)
    ||!text(file.mimeType,200)||!/^[a-z0-9!#$&^_.+-]+\/[a-z0-9!#$&^_.+-]+$/i.test(file.mimeType))
    throw issue("slack_output_invalid","Slack 结果原件信息无效或超过本地10 MiB限制，文件未发送。");
  if(crypto.createHash("sha256").update(file.content).digest("hex")!==file.sha256
    ||file.kind==="image"&&imageMime(file.content)!==file.mimeType)
    throw issue("slack_output_invalid","Slack 结果原件大小、摘要或图片格式不符，文件未发送。");
  const content=Buffer.from(file.content),name=file.name,channelId=event.channelId,threadTs=event.threadTs;
  const deadline=AbortSignal.any([signal,AbortSignal.timeout(90000)]);
  let uploadAttempted=false;
  const current=()=>{
    if(deadline.aborted||!isCurrent())throw issue("slack_output_canceled",uploadAttempted
      ?"Slack 原连接或消息已变化，文件上传或提交结果尚未确认；不会自动重复上传。"
      :"Slack 原连接或消息已变化，原件尚未上传。",uploadAttempted?"outcome-unknown":"not-sent");
  };
  async function readResponse(target,options,{json=true,timeout=15000,exact200=false}={}){
    let response,reader;
    const requestDeadline=AbortSignal.any([deadline,AbortSignal.timeout(timeout)]);
    const fail=(code,message)=>issue(code,message,uploadAttempted?"outcome-unknown":"not-sent");
    try{
      current();response=await fetch(target,{...options,signal:requestDeadline,redirect:"error",credentials:"omit"});current();
      if(requestDeadline.aborted)throw fail("slack_output_timeout","Slack 文件请求超时，结果未确认；不会自动重复上传。");
      if(response.redirected===true||response.url&&response.url!==target)
        throw fail("slack_output_unconfirmed","Slack 文件请求响应来源未确认；不会自动重复上传。");
      if(exact200?response.status!==200:!response.ok)
        throw Object.assign(fail("slack_output_rejected",[401,403].includes(response.status)
          ?"Slack 文件上传或分享权限被拒绝，请检查机器人配置。"
          :response.status===429?"Slack 要求暂缓文件请求，结果未确认；不会自动重复上传。"
          :"Slack 未确认文件请求，请检查原频道和机器人权限。"),json&&response.status===401?{reauthorize:true}:{});
      const declared=response.headers?.get("content-length");
      if(declared!=null&&(!/^\d+$/.test(declared)||Number(declared)>MAX_RESPONSE_BYTES))
        throw fail("slack_output_unconfirmed","Slack 文件请求确认内容超限。");
      reader=response.body?.getReader();
      if(!reader){if(!json)return null;throw fail("slack_output_unconfirmed","Slack 没有返回完整文件请求确认。");}
      const chunks=[];let size=0;
      for(;;){const part=await reader.read();current();if(requestDeadline.aborted)throw fail("slack_output_timeout","Slack 文件请求超时，结果未确认。");if(part.done)break;
        size+=part.value.length;if(size>MAX_RESPONSE_BYTES)throw fail("slack_output_unconfirmed","Slack 文件请求确认内容超限。");
        if(json)chunks.push(Buffer.from(part.value));}
      current();if(!json)return null;
      let result;try{result=JSON.parse(Buffer.concat(chunks).toString("utf8"));}catch{throw fail("slack_output_unconfirmed","Slack 文件请求确认格式无效。");}
      if(!object(result)||result.ok!==true){
        const auth=["invalid_auth","token_revoked","token_expired","missing_scope","not_authed"].includes(result?.error);
        throw Object.assign(fail("slack_output_rejected",auth?"Slack 令牌或文件分享权限不足，请检查files:write授权。":"Slack 未接受文件请求，请检查原频道与文件权限。"),
          ["invalid_auth","token_revoked","token_expired","not_authed"].includes(result?.error)?{reauthorize:true}:{});
      }
      return result;
    }finally{try{await reader?.cancel();}catch{}try{reader?.releaseLock();}catch{}if(!reader)try{await response?.body?.cancel();}catch{}}
  }
  const api=(method,body,timeout)=>readResponse("https://slack.com/api/"+method,{method:"POST",headers:{authorization:"Bearer "+token,
    accept:"application/json","content-type":"application/json; charset=utf-8"},body:JSON.stringify(body)},{timeout});
  try{
    current();const prepared=await api("files.getUploadURLExternal",{filename:name,length:content.length},15000);
    if(!validId(prepared.file_id)||!prepared.file_id.startsWith("F"))
      throw issue("slack_output_unconfirmed","Slack 没有返回有效文件标识，原件未发送。");
    const uploadUrl=slackUploadUrl(prepared.upload_url),fileId=prepared.file_id;
    // The official raw-byte upload accepts HTTP 200. No Authorization,
    // session cookie, public sharing or remote-file substitution is sent.
    current();uploadAttempted=true;
    await readResponse(uploadUrl,{method:"POST",headers:{"content-type":"application/octet-stream"},body:content},
      {json:false,timeout:45000,exact200:true});
    current();
    const completed=await api("files.completeUploadExternal",{files:[{id:fileId,title:name}],channel_id:channelId,thread_ts:threadTs},45000);
    if(!Array.isArray(completed.files)||completed.files.length!==1||!object(completed.files[0])
      ||completed.files[0].id!==fileId||completed.files[0].title!==name)
      throw issue("slack_output_unconfirmed","Slack 未确认本次文件已提交，请查看原频道；不会自动重复上传。","outcome-unknown");
    const ack=completed.files[0];
    if(ack.name!=null&&ack.name!==name||ack.size!=null&&ack.size!==content.length
      ||ack.mimetype!=null&&(typeof ack.mimetype!=="string"||ack.mimetype.length>200
        ||file.kind==="image"&&ack.mimetype.split(";",1)[0].trim().toLowerCase()!==file.mimeType.toLowerCase())
      ||botId!=null&&ack.user!=null&&ack.user!==botId||ack.is_external===true||ack.mode==="external"||ack.public_url_shared===true)
      throw issue("slack_output_unconfirmed","Slack 返回的原件或上传身份未确认，请查看原频道；不会自动重发。","outcome-unknown");
    current();return {sent:true,platformAccepted:true,fileId,messageId:null};
  }catch(error){
    if(deadline.aborted||!isCurrent())throw issue("slack_output_canceled",uploadAttempted
      ?"Slack 原连接或消息已变化，文件上传或提交结果尚未确认；不会自动重复上传。"
      :"Slack 原连接或消息已变化，原件尚未上传。",uploadAttempted?"outcome-unknown":"not-sent");
    if(safeErrors.has(error))throw error;
    throw issue("slack_output_unconfirmed",uploadAttempted
      ?"Slack 文件上传或提交结果尚未确认，请检查原频道；不会自动重复上传。"
      :"Slack 文件上传入口尚未确认，原件未上传。",uploadAttempted?"outcome-unknown":"not-sent");
  }finally{content.fill(0);}
}
module.exports={sendSlackOutput,slackUploadUrl,MAX_FILE_BYTES};
