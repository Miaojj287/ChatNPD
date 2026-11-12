"use strict";
const {imageMime}=require("./rea-chat-modes-images.cjs");
const object=value=>value!=null&&typeof value==="object"&&!Array.isArray(value);
const id=value=>typeof value==="string"&&/^[A-Z0-9]{2,64}$/.test(value);
const fileId=value=>typeof value==="string"&&/^F[A-Z0-9]{1,63}$/.test(value);
const ts=value=>typeof value==="string"&&/^\d{1,16}\.\d{1,12}$/.test(value);
const invalid=message=>Object.assign(Error(message),{code:"slack_media_invalid",status:400});
const safeName=value=>typeof value==="string"&&value.trim().length>0&&value.length<=255&&!/[\x00-\x1f\x7f/\\]/.test(value);
function fileMetadata(file){
  if(!object(file)||!fileId(file.id)||!safeName(file.name)||!id(file.user)
    ||!Number.isSafeInteger(file.size)||file.size<1||typeof file.mimetype!=="string"||file.mimetype.length>256)
    throw invalid("Slack 附件标识、名称或大小不完整，请确认机器人具有 files:read 权限");
  if(file.mode!=="hosted"||file.is_external!==false||file.filetype==="remote"
    ||/^(audio|video)\//i.test(file.mimetype))
    throw invalid("Slack 远程文件、音视频、帖子或代码片段原件尚未接入，请发送图片或文件原件");
  const mime=file.mimetype.toLowerCase(),kind=/^image\/(png|jpeg|gif|webp)$/.test(mime)?"image":"file";
  if(mime.startsWith("image/")&&kind!=="image")throw invalid("Slack 图片原件格式尚未支持，请发送 PNG、JPEG、GIF 或 WebP");
  if(file.size>(kind==="image"?5:10)*1024*1024)throw invalid("Slack 附件超过桌面大小限制");
  return {kind,id:file.id,name:file.name,bytes:file.size,contentType:file.mimetype,sourceUserId:file.user};
}
function validateRows(rows){
  if(!Array.isArray(rows)||rows.length>8||rows.some(x=>!object(x)||!["image","file"].includes(x.kind)||!fileId(x.id)||!safeName(x.name)
    ||!Number.isSafeInteger(x.bytes)||x.bytes<1||x.bytes>(x.kind==="image"?5:10)*1024*1024
    ||typeof x.contentType!=="string"||x.contentType.length>256||!id(x.sourceUserId))
    ||rows.filter(x=>x.kind==="image").length>4||rows.filter(x=>x.kind==="file").length>4)
    throw invalid("每条 Slack 消息最多4张图片和4个文件");
  if(new Set(rows.map(x=>x.id)).size!==rows.length)throw invalid("Slack 原消息包含重复附件标识");
  const imageBytes=rows.filter(x=>x.kind==="image").reduce((n,x)=>n+x.bytes,0);
  const fileBytes=rows.filter(x=>x.kind==="file").reduce((n,x)=>n+x.bytes,0);
  if(imageBytes>10*1024*1024||fileBytes>20*1024*1024)throw invalid("Slack 附件超过桌面总大小限制");
  return rows;
}
function slackMedia(message,{teamId}){
  const files=message.files??[];
  if(!Array.isArray(files)||files.length>8)throw invalid("每条 Slack 消息最多4张图片和4个文件");
  if(!files.length)return [];
  if(!id(teamId)||!id(message.channel)||!id(message.user)||!ts(message.ts)||message.thread_ts&&!ts(message.thread_ts))
    throw invalid("Slack 附件原消息归属无效");
  return validateRows(files.map(file=>({...fileMetadata(file),teamId,channelId:message.channel,
    sourceMessageTs:message.ts,sourceActorId:message.user,sourceThreadTs:message.thread_ts||null,threadTs:message.thread_ts||message.ts})));
}
function checkedUrl(value,row){
  if(typeof value!=="string"||!value||value.length>16384)throw invalid("Slack 未返回有效附件原件地址");
  let url;try{url=new URL(value);}catch{throw invalid("Slack 附件下载地址无效");}
  const parts=url.pathname.split("/"),identity=row.teamId+"-"+row.id;
  // Official hosted originals only. Thumbnails, remote URLs and redirects never receive the Bot Token.
  if(url.protocol!=="https:"||url.hostname!=="files.slack.com"||url.username||url.password||url.port||url.hash
    ||parts[1]!=="files-pri"||parts[2]!==identity
    ||!(parts.length===4&&parts[3]||parts.length===5&&parts[3]==="download"&&parts[4]))
    throw invalid("Slack 附件下载地址与原工作区或文件不符");
  let name;try{name=decodeURIComponent(parts.at(-1));}catch{throw invalid("Slack 附件地址编码无效");}
  if(!safeName(name))throw invalid("Slack 附件地址名称无效");
  return url.href;
}
function sharedWithOriginal(file,row){
  if(file.source_team!=null&&file.source_team!==row.teamId)return false;
  for(const scope of ["public","private"]){
    const shares=file.shares?.[scope]?.[row.channelId];
    if(Array.isArray(shares)&&shares.some(share=>object(share)&&share.ts===row.sourceMessageTs
      &&(share.team_id==null||share.team_id===row.teamId)
      &&(share.thread_ts==null||share.thread_ts===row.threadTs)))return true;
  }
  return false;
}
async function readSlackMedia(event,{readFile,fetch,token,signal,isCurrent}){
  const current=()=>{if(signal.aborted||!isCurrent())throw invalid("Slack 连接已变化，附件未提交");};
  current();
  const rows=validateRows(event.media??[]),output=[];let imageBytes=0,fileBytes=0,imageCount=0,fileCount=0;
  if(!rows.length)return output;
  if(typeof token!=="string"||!/^xoxb-[A-Za-z0-9-]{8,8192}$/.test(token))throw invalid("Slack 附件缺少当前机器人授权");
  for(const row of rows){
    if(!id(row.teamId)||!id(row.channelId)||!id(row.sourceActorId)||!ts(row.sourceMessageTs)||!ts(row.threadTs)
      ||row.teamId!==event.teamId||row.channelId!==event.channelId||row.sourceActorId!==event.actorId
      ||row.sourceMessageTs!==event.replyTo||row.threadTs!==event.threadTs||row.sourceThreadTs!=null&&!ts(row.sourceThreadTs)
      ||event.messageId!==row.teamId+":"+row.channelId+":"+row.sourceMessageTs
      ||event.conversationId!==row.teamId+":"+row.channelId+(row.sourceThreadTs?":"+row.sourceThreadTs:""))
      throw invalid("Slack 附件不属于当前平台会话或原消息");
    let file;try{const response=await readFile(row.id);current();file=response?.file;}catch{current();throw invalid("Slack 原附件不可读取，请检查 files:read 权限和文件是否仍存在");}
    const metadata=fileMetadata(file);
    if(["kind","id","name","bytes","contentType","sourceUserId"].some(key=>metadata[key]!==row[key]))
      throw invalid("Slack 原附件已改变，消息未提交");
    if(!sharedWithOriginal(file,row))throw invalid("Slack 附件与原消息的分享归属未确认，消息未提交");
    const max=(row.kind==="image"?5:10)*1024*1024;let reader;
    try{
      const response=await fetch(checkedUrl(file.url_private_download||file.url_private,row),{
        method:"GET",headers:{authorization:"Bearer "+token},credentials:"omit",
        signal:AbortSignal.any([signal,AbortSignal.timeout(30000)]),redirect:"error"});current();
      if(!response.ok)throw invalid([401,403].includes(response.status)?"Slack 附件读取权限不足，请检查 files:read 授权":"Slack 附件原件下载失败，请在平台重新发送");
      const length=response.headers.get("content-length");
      if(length!=null&&(!/^\d+$/.test(length)||Number(length)>max||Number(length)!==row.bytes))throw invalid("Slack 附件原件大小未确认");
      reader=response.body?.getReader();if(!reader)throw invalid("Slack 附件内容为空");
      const chunks=[];let bytes=0;
      for(;;){const part=await reader.read();current();if(part.done)break;bytes+=part.value.length;if(bytes>max)throw invalid("Slack 附件超过大小限制");chunks.push(Buffer.from(part.value));}
      if(bytes!==row.bytes)throw invalid("Slack 附件原件大小未确认");
      const raw=Buffer.concat(chunks),mime=imageMime(raw);
      if(row.kind==="image"&&mime!==row.contentType.toLowerCase())throw invalid("Slack 图片格式与原件不符，消息未提交");
      if(mime){imageBytes+=bytes;imageCount++;if(bytes>5*1024*1024)throw invalid("Slack 图片超过桌面大小限制");}else{fileBytes+=bytes;fileCount++;}
      if(imageCount>4||fileCount>4||imageBytes>10*1024*1024||fileBytes>20*1024*1024)throw invalid("Slack 附件超过桌面数量或总大小限制");
      output.push({name:row.name,content:raw});
    }catch(error){current();if(error.code==="slack_media_invalid")throw error;throw invalid("Slack 附件读取失败，请检查网络后重新发送");}
    finally{try{await reader?.cancel();}catch{}try{reader?.releaseLock();}catch{}}
  }
  current();return output;
}
module.exports={slackMedia,readSlackMedia};
