"use strict";
const {imageMime}=require("./rea-chat-modes-images.cjs");
const object=value=>value!=null&&typeof value==="object"&&!Array.isArray(value);
const snowflake=value=>typeof value==="string"&&/^[1-9]\d{0,19}$/.test(value);
const invalid=message=>Object.assign(Error(message),{code:"discord_media_invalid",status:400});
function discordMedia(message,quoted=false){
  const attachments=message.attachments??[];
  if(!Array.isArray(attachments)||attachments.length>8)throw invalid("每条 Discord 消息最多4张图片和4个文件");
  const rows=attachments.map(item=>{
    if(!object(item)||!snowflake(item.id)||!snowflake(message.id)||!snowflake(message.channel_id)||!snowflake(message.author?.id)
      ||typeof item.filename!=="string"||!item.filename.trim()||item.filename.length>255||/[\r\n\0/\\]/.test(item.filename)
      ||!Number.isSafeInteger(item.size)||item.size<1||item.content_type!=null&&(typeof item.content_type!=="string"||item.content_type.length>256))throw invalid("Discord 附件标识、名称或大小无效");
    const mime=(item.content_type??"").toLowerCase(),kind=/^image\/(png|jpeg|gif|webp)$/.test(mime)||!mime&&/\.(png|jpe?g|gif|webp)$/i.test(item.filename)?"image":"file";
    if(item.size>(kind==="image"?5:10)*1024*1024)throw invalid("Discord 附件超过桌面大小限制");
    return {kind,id:item.id,name:item.filename,bytes:item.size,contentType:item.content_type??null,sourceMessageId:message.id,sourceAuthorId:message.author.id,channelId:message.channel_id,quoted};
  });
  if(rows.filter(x=>x.kind==="image").length>4||rows.filter(x=>x.kind==="file").length>4)throw invalid("每条 Discord 消息最多4张图片和4个文件");
  return rows;
}
function checkedUrl(value,row){
  if(typeof value!=="string"||!value||value.length>16384)throw invalid("Discord 未返回有效附件下载地址");
  let u;try{u=new URL(value);}catch{throw invalid("Discord 附件下载地址无效");}
  const parts=u.pathname.split("/");
  if(u.protocol!=="https:"||!["cdn.discordapp.com","media.discordapp.net"].includes(u.hostname)||u.username||u.password||u.port||u.hash
    ||parts.length!==5||!["attachments","ephemeral-attachments"].includes(parts[1])||parts[2]!==row.channelId||parts[3]!==row.id||!parts[4])throw invalid("Discord 附件下载地址与原消息不符");
  let filename;try{filename=decodeURIComponent(parts[4]);}catch{throw invalid("Discord 附件地址编码无效");}
  if(/[\x00-\x1f\x7f/\\]/.test(filename))throw invalid("Discord 附件地址无效");
  return u.href;
}
async function readDiscordMedia(event,{readMessage,fetch,signal,isCurrent}){
  const current=()=>{if(signal.aborted||!isCurrent())throw invalid("Discord 连接已变化，附件未提交");};
  current();const output=[],sources=new Map();let imageBytes=0,fileBytes=0;
  for(const row of event.media??[]){
    if(row.channelId!==event.conversationId)throw invalid("Discord 附件不属于当前平台会话");
    if(!sources.has(row.sourceMessageId)){
      let source;try{source=await readMessage(row.channelId,row.sourceMessageId);}catch{current();throw invalid("Discord 原消息或附件已不可读取，请检查机器人权限");}
      current();if(!object(source)||source.id!==row.sourceMessageId||source.channel_id!==row.channelId||source.author?.id!==row.sourceAuthorId||!Array.isArray(source.attachments))throw invalid("Discord 附件原消息归属未确认");
      sources.set(row.sourceMessageId,source);
    }
    const source=sources.get(row.sourceMessageId),attachment=source.attachments.find(x=>x?.id===row.id);
    if(!attachment||attachment.filename!==row.name||attachment.size!==row.bytes)throw invalid("Discord 原附件已改变，消息未提交");
    const max=(row.kind==="image"?5:10)*1024*1024;let reader;
    try{
      const response=await fetch(checkedUrl(attachment.url,row),{signal:AbortSignal.any([signal,AbortSignal.timeout(30000)]),redirect:"error"});current();
      if(!response.ok)throw invalid("Discord 附件下载失败，请在平台重新发送");
      const length=response.headers.get("content-length");if(length!=null&&(!/^\d+$/.test(length)||Number(length)>max||Number(length)!==row.bytes))throw invalid("Discord 附件原件大小未确认");
      reader=response.body?.getReader();if(!reader)throw invalid("Discord 附件内容为空");const chunks=[];let bytes=0;
      for(;;){const part=await reader.read();current();if(part.done)break;bytes+=part.value.length;if(bytes>max)throw invalid("Discord 附件超过大小限制");chunks.push(Buffer.from(part.value));}
      const raw=Buffer.concat(chunks);if(bytes!==row.bytes)throw invalid("Discord 附件原件大小未确认");
      if(row.kind==="image"&&!imageMime(raw))throw invalid("Discord 图片格式与原件不符，消息未提交");
      if(row.kind==="image")imageBytes+=bytes;else fileBytes+=bytes;
      if(imageBytes>10*1024*1024||fileBytes>20*1024*1024)throw invalid("Discord 附件超过桌面总大小限制");
      output.push({name:row.name,content:raw});
    }catch(error){current();if(error.code==="discord_media_invalid")throw error;throw invalid("Discord 附件读取失败，请检查网络后重新发送");}
    finally{try{await reader?.cancel();}catch{}try{reader?.releaseLock();}catch{}}
  }
  current();return output;
}
module.exports={discordMedia,readDiscordMedia};
