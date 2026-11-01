"use strict";
const crypto=require("node:crypto");
const {imageMime}=require("./rea-chat-modes-images.cjs");
const CDN_ORIGIN="https://novac2c.cdn.weixin.qq.com",CDN_UPLOAD=CDN_ORIGIN+"/c2c/upload";
const MAX_BYTES=10*1024*1024,CHANNEL_VERSION="2.0.1";
const object=value=>value!==null&&typeof value==="object"&&!Array.isArray(value);
const text=(value,max)=>typeof value==="string"&&value.length>0&&value.length<=max&&!/[\x00-\x1f\x7f]/.test(value);
const safeErrors=new WeakSet();
const issue=(code,message,stage="not-sent")=>{const error=Object.assign(Error(message),{code,retryable:false,delivery:{stage}});safeErrors.add(error);return error;};

function uploadUrl(result,filekey){
 const full=result.upload_full_url;
 if(full!=null&&full!==""){
  if(!text(full,16384)||full.includes("\\"))throw issue("wechat_output_protocol","微信文件上传地址无效，文件未发送。");
  let url;try{url=new URL(full);}catch{throw issue("wechat_output_protocol","微信文件上传地址无效，文件未发送。");}
  if(url.origin!==CDN_ORIGIN||url.pathname!=="/c2c/upload"||url.username||url.password||url.hash)throw issue("wechat_output_protocol","微信文件上传地址不属于支持的 CDN，文件未发送。");
  const keys=url.searchParams.getAll("filekey");
  if(keys.length>1||keys.length===1&&keys[0]!==filekey)throw issue("wechat_output_protocol","微信文件上传归属不一致，文件未发送。");
  return url.href;
 }
 if(!text(result.upload_param,8192))throw issue("wechat_output_protocol","微信未返回有效上传参数，文件未发送。");
 return CDN_UPLOAD+"?encrypted_query_param="+encodeURIComponent(result.upload_param)+"&filekey="+filekey;
}

/** Send one already validated stored output to its original WeChat message context. */
async function sendWechatOutput({event,file,receiptId,fetch,signal,isCurrent,request,validate}){
 if(typeof fetch!=="function"||typeof request!=="function"||typeof validate!=="function"||typeof isCurrent!=="function"||typeof signal?.addEventListener!=="function")throw issue("wechat_output_invalid","微信文件发送入口尚未就绪。");
 const actorId=event?.actorId,contextToken=event?.contextToken??event?.context_token;
 if(!text(actorId,256)||!text(contextToken,8192)||event.group===true||event.contextToken!=null&&event.context_token!=null&&event.contextToken!==event.context_token)throw issue("wechat_output_invalid","微信原消息上下文无效，请发送新消息后继续。");
 if(!text(receiptId,512)||!object(file)||!["image","file"].includes(file.kind)||!text(file.name,255)||/[\/\\]/.test(file.name)||file.name==="."||file.name===".."||!Buffer.isBuffer(file.content)||!Number.isSafeInteger(file.bytes)||file.bytes<1||file.bytes>MAX_BYTES||file.content.length!==file.bytes||typeof file.sha256!=="string"||! /^[a-f0-9]{64}$/.test(file.sha256)||!text(file.mimeType,200))throw issue("wechat_output_invalid","微信结果原件信息无效或超过本地 10 MiB 限制，文件未发送。");
 if(crypto.createHash("sha256").update(file.content).digest("hex")!==file.sha256||file.kind==="image"&&imageMime(file.content)!==file.mimeType)throw issue("wechat_output_invalid","微信结果原件摘要或图片格式不符，文件未发送。");
 let sendAttempted=false,key,ciphertext,response;
 const current=()=>{if(signal.aborted||!isCurrent())throw issue("wechat_canceled",sendAttempted?"微信连接已变化，文件发送结果尚未确认；不会自动重复发送。":"微信连接已变化，文件未发送。",sendAttempted?"outcome-unknown":"not-sent");};
 const kind=file.kind,name=file.name,content=Buffer.from(file.content),rawsize=content.length,rawfilemd5=crypto.createHash("md5").update(content).digest("hex");
 const clientId=crypto.createHash("sha256").update(JSON.stringify(["wechat-output-v1",receiptId,file.sha256])).digest("hex");
 try{
  current();key=crypto.randomBytes(16);const filekey=crypto.randomBytes(16).toString("hex");
  const cipher=crypto.createCipheriv("aes-128-ecb",key,null);
  ciphertext=Buffer.concat([cipher.update(content),cipher.final()]);
  const filesize=ciphertext.length,aeskey=key.toString("hex");
  if(filesize!==(Math.floor(rawsize/16)+1)*16)throw issue("wechat_output_invalid","微信文件加密结果无效，文件未发送。");
  current();
  const upload=await request("getuploadurl",{filekey,media_type:kind==="image"?1:3,to_user_id:actorId,rawsize,rawfilemd5,filesize,aeskey,no_need_thumb:true,base_info:{channel_version:CHANNEL_VERSION}});
  current();validate(upload,false);
  if(!object(upload))throw issue("wechat_output_protocol","微信上传返回格式无效，文件未发送。");
  const url=uploadUrl(upload,filekey),deadline=AbortSignal.any([signal,AbortSignal.timeout(45000)]);
  current();
  response=await fetch(url,{method:"POST",headers:{"Content-Type":"application/octet-stream"},body:ciphertext,signal:deadline,redirect:"error",credentials:"omit"});
  current();
  if(deadline.aborted||response.status!==200||response.redirected===true)throw issue("wechat_output_upload","微信 CDN 未确认文件上传，文件未发送。");
  if(response.url){let actual;try{actual=new URL(response.url);}catch{throw issue("wechat_output_upload","微信 CDN 上传响应无效，文件未发送。");}if(actual.origin!==CDN_ORIGIN||actual.pathname!=="/c2c/upload")throw issue("wechat_output_upload","微信 CDN 上传响应归属无效，文件未发送。");}
  const parameter=response.headers?.get("x-encrypted-param")??response.headers?.get("X-Encrypted-Param");
  if(!text(parameter,8192))throw issue("wechat_output_upload","微信 CDN 未返回有效下载参数，文件未发送。");
  try{await response.body?.cancel();}catch{}response=null;
  current();
  // Current official senders encode the 32-character hexadecimal key as base64.
  const media={encrypt_query_param:parameter,aes_key:Buffer.from(aeskey,"ascii").toString("base64"),encrypt_type:1};
  const item=kind==="image"?{type:2,image_item:{media,mid_size:filesize}}:{type:4,file_item:{media,file_name:name,len:String(rawsize)}};
  current();sendAttempted=true;
  const result=await request("sendmessage",{msg:{from_user_id:"",to_user_id:actorId,client_id:clientId,message_type:2,message_state:2,context_token:contextToken,item_list:[item]},base_info:{channel_version:CHANNEL_VERSION}});
  current();validate(result,false);
  if(!object(result))throw issue("wechat_output_unconfirmed","微信未确认文件发送结果，请检查原平台；不会自动重复发送。","outcome-unknown");
  return {sent:true,messageId:text(result.message_id,256)&&! /[\/\\]/.test(result.message_id)?result.message_id:null};
 }catch(error){
  const stage=sendAttempted?"outcome-unknown":"not-sent";
  if(signal.aborted||!isCurrent())throw issue("wechat_canceled",sendAttempted?"微信连接已变化，文件发送结果尚未确认；不会自动重复发送。":"微信连接已变化，文件未发送。",stage);
  if(error?.code==="wechat_auth")throw issue("wechat_auth","微信授权凭据无效或已失效，请更新授权。",stage);
  if(error?.code==="wechat_context_expired")throw issue("wechat_context_expired","微信原消息上下文已失效，请在微信发送新消息后继续。",stage);
  if(safeErrors.has(error))throw error;
  throw issue(sendAttempted?"wechat_output_unconfirmed":"wechat_output_upload",sendAttempted?"微信文件发送结果尚未确认，请检查原平台；不会自动重复发送。":"微信文件上传或平台请求失败，文件未发送。",stage);
 }finally{
  content.fill(0);key?.fill(0);ciphertext?.fill(0);
  try{await response?.body?.cancel();}catch{}
 }
}
module.exports={sendWechatOutput};
