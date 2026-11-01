"use strict";
const crypto=require("node:crypto");
const {imageMime,validateImages}=require("./rea-chat-modes-images.cjs");
const {fileKind,validateFiles}=require("./rea-chat-modes-files.cjs");
const UUID=/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/;
const tickets=new Map(),MAX_BYTES=32*1024*1024;
const fail=message=>Object.assign(Error(message),{code:"channel_attachments_invalid",status:400});
const hash=bytes=>crypto.createHash("sha256").update(bytes).digest("hex");
function readApiChannelAttachments(input){
  if(input==null)return {files:[],manifest:[]};
  if(!Array.isArray(input)||input.length>8)throw fail("每条API消息最多4张图片和4个文件");
  const files=input.map(row=>{if(typeof row?.name!=="string"||!row.name.trim()||row.name.length>255||/[\r\n\0/\\]/.test(row.name)||typeof row.data!=="string"||row.data.length>14*1024*1024||!/^[A-Za-z0-9+/]+={0,2}$/.test(row.data))throw fail("API附件名称或原件格式无效");const content=Buffer.from(row.data,"base64");if(!content.length||content.length>10*1024*1024||content.toString("base64")!==row.data)throw fail("API附件原件大小或编码无效");return {name:row.name,content};});
  return {files,manifest:files.map(row=>({name:row.name,bytes:row.content.length,sha256:hash(row.content)}))};
}
function get(ticket){const row=tickets.get(ticket);if(!row||row.expiresAt!=null&&row.expiresAt<Date.now()||!row.isCurrent()){tickets.delete(ticket);throw fail("频道附件已过期或连接已变化，请在平台重新发送");}return row;}
function validateRawChannelAttachments(files,mode="chat"){
  if(!Array.isArray(files)||!files.length||files.length>8)throw fail("频道附件数量无效");
  let imageCount=0,fileCount=0,imageSize=0,fileSize=0;
  for(const file of files){
    if(typeof file?.name!=="string"||!file.name.trim()||file.name.length>255||/[\r\n\0/\\]/.test(file.name)||!Buffer.isBuffer(file.content)||!file.content.length||file.content.length>10*1024*1024)throw fail("频道附件名称或大小无效");
    if(imageMime(file.content)){imageCount++;imageSize+=file.content.length;if(file.content.length>5*1024*1024)throw fail("单张频道图片不能超过5 MiB");}
    else{if(mode==="chat")fileKind(file.name,file.content);fileCount++;fileSize+=file.content.length;}
  }
  if(imageCount>4||fileCount>4||imageSize>10*1024*1024||fileSize>20*1024*1024)throw fail("频道附件超过普通聊天的数量或总大小限制");
}
function stageChannelAttachments({sessionId,clientMessageId,files,isCurrent,directory}){
  const mode=sessionId?.startsWith("chat:")?"chat":"work";
  if(!UUID.test(mode==="chat"?sessionId.slice(5):sessionId)||mode==="work"&&typeof directory!=="string"||typeof clientMessageId!=="string"||!Array.isArray(files)||!files.length||files.length>8||typeof isCurrent!=="function"||!isCurrent())throw fail("频道附件尚未准备好");
  validateRawChannelAttachments(files,mode);
  let size=0,imageSize=0,fileSize=0,imageCount=0,fileCount=0;
  const rows=files.map(file=>{
    if(typeof file?.name!=="string"||!file.name.trim()||file.name.length>255||/[\r\n\0/\\]/.test(file.name)||!Buffer.isBuffer(file.content)||!file.content.length||file.content.length>10*1024*1024)throw fail("频道附件名称或大小无效");
    const content=Buffer.from(file.content),mime=imageMime(content),kind=mime?"image":mode==="chat"?fileKind(file.name,content):"file";
    if(mime){imageCount++;imageSize+=content.length;if(content.length>5*1024*1024)throw fail("单张频道图片不能超过5 MiB");}
    else{fileCount++;fileSize+=content.length;}
    size+=content.length;return {id:crypto.randomUUID(),name:file.name,kind,mime:mime??"application/octet-stream",bytes:content.length,sha256:hash(content),content};
  });
  if(imageCount>4||fileCount>4||imageSize>10*1024*1024||fileSize>20*1024*1024)throw fail("频道附件超过普通聊天的数量或总大小限制");
  for(const [id,row]of tickets)if(row.expiresAt!=null&&row.expiresAt<Date.now()||!row.isCurrent())tickets.delete(id);
  if(tickets.size>=32||[...tickets.values()].reduce((n,row)=>n+row.size,0)+size>MAX_BYTES)throw fail("频道待处理附件较多，请稍后重试");
  const ticket=crypto.randomUUID();tickets.set(ticket,{sessionId,clientMessageId,rows,size,isCurrent,directory,mode,ownerId:null,expiresAt:null});return ticket;
}
function bindChannelAttachments(ticket,ownerId,request){const row=get(ticket);if(row.sessionId!==request.sessionId||row.clientMessageId!==request.clientMessageId||!Number.isInteger(ownerId)||ownerId<=0||row.ownerId!=null&&row.ownerId!==ownerId)throw fail("频道附件窗口或消息归属无效");row.ownerId=ownerId;row.expiresAt??=Date.now()+2*60*1000;}
function readChannelAttachments(ticket,ownerId){const row=get(ticket);if(row.ownerId!==ownerId)throw fail("频道附件不属于当前窗口");return {sessionId:row.sessionId,clientMessageId:row.clientMessageId,rows:row.rows.map(({content,...value})=>({...value,data:content.toString("base64")}))};}
function readWorkChannelAttachments(ticket,ownerId){const row=get(ticket);if(row.mode!=="work"||row.ownerId!==ownerId)throw fail("工作会话频道附件不属于当前窗口");row.originals??=require("./rea-channel-work-attachments.cjs").materializeWorkChannelOriginals({...row,ticket});require("./rea-channel-work-attachments.cjs").verifyWorkChannelOriginals(row.originals);return {sessionId:row.sessionId,clientMessageId:row.clientMessageId,rows:row.originals};}
function verifyWorkChannelAttachments(ticket,ownerId){const row=get(ticket);if(row.mode!=="work"||row.ownerId!==ownerId||!row.originals)throw fail("工作会话频道附件归属无效");return require("./rea-channel-work-attachments.cjs").verifyWorkChannelOriginals(row.originals);}
function assertChannelAttachments(input,ownerId){
  if(!input.channelAttachmentTicket){if(input.images?.length||input.files?.length)throw fail("频道附件缺少原消息归属");return;}
  const row=get(input.channelAttachmentTicket);
  if(row.ownerId!==ownerId||row.sessionId!=="chat:"+input.id||row.clientMessageId!==input.channelClientMessageId)throw fail("频道附件与当前窗口或消息不一致");
  const parsed=[...validateImages(input.images??[]),...validateFiles(input.files??[])];
  if(parsed.length!==row.rows.length||parsed.some(value=>!row.rows.some(original=>original.id===value.id&&original.name===value.name&&original.sha256===value.sha256&&original.bytes===value.bytes)))throw fail("频道附件解析与原件不一致，消息未提交");
}
const releaseChannelAttachments=ticket=>{tickets.delete(ticket);};
module.exports={stageChannelAttachments,bindChannelAttachments,readChannelAttachments,readWorkChannelAttachments,verifyWorkChannelAttachments,assertChannelAttachments,releaseChannelAttachments,readApiChannelAttachments,validateRawChannelAttachments};
