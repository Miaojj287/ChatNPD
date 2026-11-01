"use strict";
const crypto=require("node:crypto");
const {imageMime}=require("./rea-chat-modes-images.cjs");
const CHUNK_BYTES=512*1024,MAX_FILE_BYTES=10*1024*1024;
const validId=v=>typeof v==="string"&&v.length>0&&v.length<=256&&!/[\x00-\x20\x7f]/.test(v);
const safeErrors=new WeakSet();
function issue(code,message,stage="not-sent"){const e=Object.assign(Error(message),{code,retryable:false,delivery:{stage}});safeErrors.add(e);return e;}
async function sendWecomOutput({file,receiptId,reqId,requestAck,signal,isCurrent}){
 if(!validId(receiptId)||!validId(reqId)||typeof requestAck!=="function"||typeof isCurrent!=="function"||typeof signal?.addEventListener!=="function")throw issue("wecom_output_invalid","企业微信原消息发送入口尚未就绪。");
 if(!file||!["image","file"].includes(file.kind)||!Buffer.isBuffer(file.content)||!Number.isSafeInteger(file.bytes)||file.bytes<5||file.bytes>MAX_FILE_BYTES||file.content.length!==file.bytes||typeof file.name!=="string"||!file.name.trim()||Buffer.byteLength(file.name)>256||/[\\/:\x00-\x1f\x7f]/.test(file.name)||[".",".."].includes(file.name)||typeof file.mimeType!=="string"||!/^[a-z0-9!#$&^_.+-]+\/[a-z0-9!#$&^_.+-]+$/i.test(file.mimeType)||file.mimeType.length>200||typeof file.sha256!=="string"||!/^[a-f0-9]{64}$/.test(file.sha256))throw issue("wecom_output_invalid","企业微信原件信息无效、文件名过长或超过本地十MiB限制；文件保留在桌面。");
 if(crypto.createHash("sha256").update(file.content).digest("hex")!==file.sha256||file.kind==="image"&&imageMime(file.content)!==file.mimeType)throw issue("wecom_output_invalid","企业微信原件摘要或图片格式不符，文件未上传。");
 // The platform accepts PNG/JPEG/GIF image media; other original formats keep
 // their bytes and filename and are uploaded as a file.
 const type=file.kind==="image"&&["image/png","image/jpeg","image/gif"].includes(file.mimeType)?"image":"file",bytes=Buffer.from(file.content),totalChunks=Math.ceil(bytes.length/CHUNK_BYTES);
 let attempted=false,replyAttempted=false;
 const current=()=>{if(signal.aborted||!isCurrent())throw issue("wecom_output_canceled",attempted?"企业微信原连接或消息已变化，上传或发送结果未确认；不会自动重复发送。":"企业微信原连接或消息已变化，文件未发送。",attempted?"outcome-unknown":"not-sent");};
 async function command(cmd,body,label,keys=[]){current();attempted=true;const result=await requestAck(cmd,"chatnpd_media_"+crypto.randomUUID(),body,label,keys);current();return result;}
 try{
  current();const initialized=await command("aibot_upload_media_init",{type,filename:file.name,total_size:bytes.length,total_chunks:totalChunks,md5:crypto.createHash("md5").update(bytes).digest("hex")},"素材初始化",["upload_id"]);
  const uploadId=initialized.body?.upload_id;if(!validId(uploadId))throw issue("wecom_output_upload","企业微信未确认本次上传标识；原件保留在桌面。","outcome-unknown");
  for(let index=0;index<totalChunks;index++)await command("aibot_upload_media_chunk",{upload_id:uploadId,chunk_index:index,base64_data:bytes.subarray(index*CHUNK_BYTES,Math.min((index+1)*CHUNK_BYTES,bytes.length)).toString("base64")},"素材分片");
  const completed=await command("aibot_upload_media_finish",{upload_id:uploadId},"素材完成",["media_id","type"]),mediaId=completed.body?.media_id;
  if(!validId(mediaId)||completed.body?.type!=null&&completed.body.type!==type)throw issue("wecom_output_upload","企业微信没有确认本次素材及类型；原件保留在桌面。","outcome-unknown");
  current();replyAttempted=true;await requestAck("aibot_respond_msg",reqId,{msgtype:type,[type]:{media_id:mediaId}},"结果文件回复");current();
  return {sent:true,mediaType:type};
 }catch(error){
  if(safeErrors.has(error))throw error;
  throw issue("wecom_output_unconfirmed",replyAttempted?"企业微信文件发送结果未确认，请检查原消息；不会自动重复上传。":attempted?"企业微信素材上传结果未确认，原件保留在桌面；不会自动重复上传。":"企业微信文件尚未发送，请检查连接。",attempted?"outcome-unknown":"not-sent");
 }finally{bytes.fill(0);}
}
module.exports={sendWecomOutput,CHUNK_BYTES,MAX_FILE_BYTES};
