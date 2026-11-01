"use strict";
const crypto=require("node:crypto"),{imageMime}=require("./rea-chat-modes-images.cjs");
const MAX_FILE_BYTES=10*1024*1024,MAX_RESPONSE_BYTES=1024*1024;
const FILE_TYPES=new Set(["xlsx","pdf","zip","rar","doc","docx"]);
const IMAGE_TYPES={"image/png":["png"],"image/jpeg":["jpg","jpeg"],"image/gif":["gif"]};
const object=value=>value!==null&&typeof value==="object"&&!Array.isArray(value);
const text=(value,max)=>typeof value==="string"&&value.length>0&&value.length<=max&&!/[\x00-\x1f\x7f]/.test(value);
const identifier=value=>text(value,4096)&&value.trim()===value;
const extension=name=>typeof name==="string"?name.match(/\.([a-z0-9]+)$/i)?.[1]?.toLowerCase()??"":"";
const safeErrors=new WeakSet();
function issue(code,message,stage="not-sent"){
  const error=Object.assign(Error(message),{code,retryable:false,delivery:{stage}});safeErrors.add(error);return error;
}
function validDingTalkWebhook(value){
  if(!text(value,16384)||value.includes("\\"))return false;
  let url;try{url=new URL(value);}catch{return false;}
  if(url.protocol!=="https:"||url.hostname!=="oapi.dingtalk.com"||url.username||url.password||url.port||url.hash
    ||!["/robot/send","/robot/sendBySession"].includes(url.pathname))return false;
  const key=url.pathname==="/robot/sendBySession"?"session":"access_token";
  return url.searchParams.getAll(key).length===1&&identifier(url.searchParams.get(key));
}
// Metadata only: used before the native file-send confirmation. No I/O,
// credential refresh, uploads or mutation belongs in this policy.
function dingtalkOutputPolicy(file){
  if(!object(file)||!["image","file"].includes(file.kind)||!text(file.name,255)||file.name.trim()!==file.name
    ||/[\/\\]/.test(file.name)||[".",".."].includes(file.name)||Buffer.from(file.name,"utf8").toString("utf8")!==file.name
    ||!Number.isSafeInteger(file.bytes)||file.bytes<1||typeof file.sha256!=="string"||!/^[a-f0-9]{64}$/.test(file.sha256)
    ||!text(file.mimeType,200)||!/^[a-z0-9][a-z0-9!#$&^_.+-]*\/[a-z0-9][a-z0-9!#$&^_.+-]*$/i.test(file.mimeType))
    return {available:false,reason:"钉钉结果原件信息无效，文件未发送。"};
  if(file.bytes>MAX_FILE_BYTES)return {available:false,reason:"钉钉结果回传当前上限为10 MiB；此原件可在桌面下载。"};
  const ext=extension(file.name);
  if(file.kind==="image"){
    if(!IMAGE_TYPES[file.mimeType]||!IMAGE_TYPES[file.mimeType].includes(ext))
      return {available:false,reason:"钉钉图片回传支持PNG、JPEG和GIF，文件名与图片格式需要一致；此原件可在桌面下载。"};
  }else if(!FILE_TYPES.has(ext))return {available:false,reason:"钉钉文件回传目前支持DOC、DOCX、XLSX、PDF、ZIP和RAR；此格式可在桌面下载。"};
  return {available:true,reason:null};
}

/** Explicit result send through the official robot API to its saved target.
 * This is the selected delivery route; there is no failed-webhook fallback. */
async function sendDingTalkOutput({event,file,receiptId,robotCode,senderStaffId,fetch,signal,isCurrent,accessToken}){
  if(!object(event)||!identifier(event.messageId)||!identifier(event.actorId)||!identifier(event.conversationId)
    ||typeof event.group!=="boolean"||!validDingTalkWebhook(event.webhook)
    ||!Number.isSafeInteger(Number(event.webhookExpiresAt))||Number(event.webhookExpiresAt)<=Date.now()
    ||!identifier(robotCode)||!event.group&&(!identifier(senderStaffId)||senderStaffId!==event.actorId)
    ||!text(receiptId,512)||typeof fetch!=="function"||typeof accessToken!=="function"
    ||typeof isCurrent!=="function"||typeof signal?.addEventListener!=="function")
    throw issue("dingtalk_output_invalid","钉钉原消息、机器人或会话回复身份不可用，请在平台发送新消息后继续。");
  const policy=dingtalkOutputPolicy(file);if(!policy.available)throw issue("dingtalk_output_unsupported",policy.reason);
  if(!Buffer.isBuffer(file.content)||file.content.length!==file.bytes
    ||crypto.createHash("sha256").update(file.content).digest("hex")!==file.sha256
    ||file.kind==="image"&&imageMime(file.content)!==file.mimeType)
    throw issue("dingtalk_output_invalid","钉钉结果原件大小、摘要或图片内容不符，文件未发送。");
  const content=Buffer.from(file.content),name=file.name,uploadType=file.kind==="image"?"image":"file";
  const deadline=AbortSignal.any([signal,AbortSignal.timeout(45000)]);
  let stage="not-sent";
  const current=()=>{
    if(deadline.aborted||!isCurrent()||Number(event.webhookExpiresAt)<=Date.now())
      throw issue("dingtalk_output_canceled",stage==="message-attempted"
        ?"钉钉原会话或连接已变化，文件提交结果未确认；不会自动重复发送。"
        :"钉钉原会话或连接已变化，文件未发送。",stage==="message-attempted"?"outcome-unknown":"not-sent");
  };
  async function request(target,options){
    let response,reader;
    try{
      current();response=await fetch(target,{...options,signal:deadline,redirect:"error",credentials:"omit"});current();
      if(response.redirected===true||response.url&&response.url!==target)
        throw issue("dingtalk_output_unconfirmed","钉钉文件回传响应来源未确认。",stage==="message-attempted"?"outcome-unknown":"not-sent");
      if(!response.ok)throw issue("dingtalk_output_rejected",[401,403].includes(response.status)
        ?"钉钉上传或机器人发送权限被拒绝，请检查应用权限。"
        :response.status===429?"钉钉要求暂缓请求，文件未确认提交；不会自动重试。"
        :"钉钉未接受文件回传，请检查原平台与应用权限。",stage==="message-attempted"?"outcome-unknown":"not-sent");
      const declared=response.headers?.get("content-length");
      if(declared!=null&&(!/^\d+$/.test(declared)||Number(declared)>MAX_RESPONSE_BYTES))
        throw issue("dingtalk_output_unconfirmed","钉钉文件回传确认内容超限。",stage==="message-attempted"?"outcome-unknown":"not-sent");
      reader=response.body?.getReader();if(!reader)throw issue("dingtalk_output_unconfirmed","钉钉没有返回完整文件回传确认。",stage==="message-attempted"?"outcome-unknown":"not-sent");
      const chunks=[];let size=0;
      for(;;){const part=await reader.read();current();if(part.done)break;size+=part.value.length;
        if(size>MAX_RESPONSE_BYTES)throw issue("dingtalk_output_unconfirmed","钉钉文件回传确认内容超限。",stage==="message-attempted"?"outcome-unknown":"not-sent");
        chunks.push(Buffer.from(part.value));}
      current();let value;try{value=JSON.parse(Buffer.concat(chunks).toString("utf8"));}catch{
        throw issue("dingtalk_output_unconfirmed","钉钉文件回传确认格式无效。",stage==="message-attempted"?"outcome-unknown":"not-sent");}
      if(!object(value))throw issue("dingtalk_output_unconfirmed","钉钉文件回传确认格式无效。",stage==="message-attempted"?"outcome-unknown":"not-sent");
      return value;
    }finally{try{await reader?.cancel();}catch{}try{reader?.releaseLock();}catch{}if(!reader)try{await response?.body?.cancel();}catch{}}
  }
  try{
    current();const token=await accessToken();current();
    if(!text(token,8192)||token.trim()!==token)throw issue("dingtalk_output_invalid","钉钉文件回传授权未确认，文件未发送。");
    const form=new FormData();form.set("type",uploadType);form.set("media",new Blob([content],{type:file.mimeType}),name);
    const upload=new URL("https://oapi.dingtalk.com/media/upload");upload.searchParams.set("access_token",token);upload.searchParams.set("type",uploadType);
    stage="upload-attempted";
    const uploaded=await request(upload.href,{method:"POST",body:form,headers:{accept:"application/json"}});
    if(uploaded.errcode!==0||uploaded.type!==uploadType||!identifier(uploaded.media_id))
      throw issue("dingtalk_output_unconfirmed","钉钉没有确认上传的原件类型和媒体标识，文件未发送。");
    current();
    const msgParam=uploadType==="image"?{photoURL:uploaded.media_id}:{mediaId:uploaded.media_id,fileName:name,fileType:extension(name)};
    const payload={robotCode,msgKey:uploadType==="image"?"sampleImageMsg":"sampleFile",msgParam:JSON.stringify(msgParam),
      ...event.group?{openConversationId:event.conversationId}:{userIds:[senderStaffId]}};
    const target="https://api.dingtalk.com/v1.0/robot/"+(event.group?"groupMessages/send":"oToMessages/batchSend");
    current();stage="message-attempted";
    const sent=await request(target,{method:"POST",headers:{accept:"application/json","content-type":"application/json","x-acs-dingtalk-access-token":token},body:JSON.stringify(payload)});
    if(sent.code!=null&&![0,"0"].includes(sent.code)||!identifier(sent.processQueryKey))
      throw issue("dingtalk_output_unconfirmed","钉钉未确认文件消息已提交，请查看原平台；不会自动重发。","outcome-unknown");
    if(!event.group){
      for(const key of ["invalidStaffIdList","flowControlledStaffIdList"]){
        const rows=sent[key];if(rows!=null&&(!Array.isArray(rows)||rows.some(value=>typeof value!=="string")||rows.includes(senderStaffId)))
          throw issue("dingtalk_output_rejected","钉钉原接收人无效或被限流，文件未确认提交；不会自动重发。","outcome-unknown");
      }
    }
    current();return {sent:true,platformAccepted:true,messageId:sent.processQueryKey,mediaId:uploaded.media_id};
  }catch(error){
    if(deadline.aborted||!isCurrent()||Number(event.webhookExpiresAt)<=Date.now())
      throw issue("dingtalk_output_canceled",stage==="message-attempted"
        ?"钉钉原会话或连接已变化，文件提交结果未确认；不会自动重复发送。"
        :"钉钉原会话或连接已变化，文件未发送。",stage==="message-attempted"?"outcome-unknown":"not-sent");
    if(safeErrors.has(error))throw error;
    throw issue("dingtalk_output_unconfirmed",stage==="message-attempted"
      ?"钉钉文件提交结果尚未确认，请查看原平台；不会自动重复发送。"
      :"钉钉文件上传未确认，文件未发送，请检查连接和应用权限。",stage==="message-attempted"?"outcome-unknown":"not-sent");
  }finally{content.fill(0);}
}
module.exports={sendDingTalkOutput,dingtalkOutputPolicy,validDingTalkWebhook,MAX_FILE_BYTES};
