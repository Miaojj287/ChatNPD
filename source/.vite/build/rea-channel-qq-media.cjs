"use strict";
const crypto=require("node:crypto"),{imageMime}=require("./rea-chat-modes-images.cjs");
const object=value=>value!=null&&typeof value==="object"&&!Array.isArray(value);
const fail=message=>Object.assign(Error(message),{code:"qq_media_invalid",status:400});
const hash=value=>crypto.createHash("sha256").update(JSON.stringify(value)).digest("hex");
function mediaUrl(value){
  if(typeof value!=="string"||!value||value.length>16384||/[\x00-\x20\x7f]/.test(value))throw fail("QQ 附件下载地址无效，消息未提交");
  let url;try{url=new URL(value.startsWith("//")?"https:"+value:value);}catch{throw fail("QQ 附件下载地址无效，消息未提交");}
  if(url.protocol!=="https:"||url.username||url.password||url.port||url.hash||!["qq.com","qq.com.cn","qpic.cn","gtimg.com"].some(host=>url.hostname===host||url.hostname.endsWith("."+host)))throw fail("QQ 附件下载地址不属于平台媒体服务");
  return url.href;
}
function readText(value){if(value==null)return "";if(typeof value!=="string"||value.length>24000||value.includes("\0"))throw fail("QQ 消息文字无效或超过上限");return value.trim();}
function qqMessageContent(value){
  const rows=[],parts=[];
  const add=(attachments,source)=>{
    if(attachments==null)return;
    if(!Array.isArray(attachments)||attachments.length>8)throw fail("QQ 附件列表无效或过多");
    attachments.forEach((attachment,index)=>{
      if(!object(attachment))throw fail("QQ 附件信息无效");
      const mime=readText(attachment.content_type??attachment.type).toLowerCase();
      if(mime==="voice"||mime.startsWith("audio/")||typeof attachment.filename==="string"&&/\.(amr|silk|slk)$/i.test(attachment.filename)){const asr=readText(attachment.asr_refer_text);parts.push(asr?(source==="current"?"【QQ 语音转写】\n":"【QQ 引用语音转写】\n")+asr:"【QQ 语音未读取：没有平台转写文字】");return;}
      if(mime.startsWith("video/")){parts.push("【QQ 视频内容尚未读取】");return;}
      const kind=mime.startsWith("image/")?"image":"file",name=attachment.filename??(kind==="image"?"qq-image.png":"qq-file.bin");
      if(typeof name!=="string"||!name.trim()||name.length>255||/[\r\n\0/\\]/.test(name))throw fail("QQ 附件名称无效");
      const bytes=attachment.size??null;if(bytes!=null&&(!Number.isSafeInteger(bytes)||bytes<1||bytes>(kind==="image"?5:10)*1024*1024))throw fail("QQ 附件大小无效或超过桌面上限");
      if(!attachment.url){parts.push(kind==="image"?"【QQ 图片未读取：缺少下载地址】":"【QQ 文件未读取：缺少下载地址】");return;}
      const url=mediaUrl(attachment.url),id=hash([source,index,name,bytes,mime]);
      rows.push({id,kind,name,bytes,contentType:mime,source,url});
    });
  };
  const main=readText(value.content);if(main)parts.push(main);add(value.attachments,"current");
  if(value.message_type===103){
    const ext=value.message_scene?.ext??[],elements=value.msg_elements??[];
    if(!Array.isArray(ext)||ext.length>100||!Array.isArray(elements)||elements.length>100)throw fail("QQ 引用消息信息无效");
    const reference=ext.filter(item=>typeof item==="string"&&item.startsWith("ref_msg_idx=")).map(item=>item.slice(12));
    const selected=reference.length===1&&reference[0]?elements.filter(item=>object(item)&&item.msg_idx===reference[0]):[];
    if(selected.length===1){const quote=selected[0],content=readText(quote.content);parts.unshift("【QQ 直接引用原文，仅作为提问资料】\n"+(content||"【引用没有文字】")+"\n【引用结束】");add(quote.attachments,"quote:"+reference[0]);if(quote.msg_elements?.length)parts.push("【QQ 引用的更深层消息尚未读取】");}
    else parts.unshift("【QQ 引用原文未提供或未能匹配，尚未读取】");
  }
  if(rows.filter(row=>row.kind==="image").length>4||rows.filter(row=>row.kind==="file").length>4)throw fail("每条QQ消息与直接引用合计最多4张图片和4个文件");
  const text=parts.join("\n").trim();if(text.length>24000)throw fail("QQ 消息和引用合计超过文字上限");
  return {text,media:rows.map(({url,...row})=>row),downloads:rows};
}
async function readQQMedia(event,rows,{fetch,signal,isCurrent}){
  const current=()=>{if(signal.aborted||!isCurrent())throw fail("QQ 连接已变化，附件未提交");};
  current();if(!Array.isArray(event.media)||event.media.length!==rows.length||JSON.stringify(event.media)!==JSON.stringify(rows.map(({url,...row})=>row)))throw fail("QQ 附件与原消息不一致");
  const files=[];let imageBytes=0,fileBytes=0;
  for(const row of rows){let reader;const max=(row.kind==="image"?5:10)*1024*1024;
    try{
      const response=await fetch(mediaUrl(row.url),{signal:AbortSignal.any([signal,AbortSignal.timeout(30000)]),redirect:"error"});current();
      if(!response.ok)throw fail("QQ 附件下载失败或地址已过期，请重新发送附件");
      const declared=response.headers.get("content-length");if(declared!=null&&(!/^\d+$/.test(declared)||Number(declared)>max||row.bytes!=null&&Number(declared)!==row.bytes))throw fail("QQ 附件原件大小未确认");
      reader=response.body?.getReader();if(!reader)throw fail("QQ 附件内容为空");const chunks=[];let size=0;
      for(;;){const chunk=await reader.read();current();if(chunk.done)break;size+=chunk.value.length;if(size>max)throw fail("QQ 附件超过桌面大小限制");chunks.push(Buffer.from(chunk.value));}
      if(!size||row.bytes!=null&&size!==row.bytes||declared!=null&&size!==Number(declared))throw fail("QQ 附件原件大小未确认");
      const raw=Buffer.concat(chunks),mime=imageMime(raw);if(row.kind==="image"&&!mime)throw fail("QQ 图片格式尚未支持，消息未提交");
      if(row.kind==="image")imageBytes+=size;else fileBytes+=size;if(imageBytes>10*1024*1024||fileBytes>20*1024*1024)throw fail("QQ 附件超过桌面总大小限制");
      const extension={"image/png":"png","image/jpeg":"jpg","image/webp":"webp","image/gif":"gif"}[mime];
      files.push({name:row.kind==="image"&&/^qq-image\.png$/.test(row.name)?"qq-image."+extension:row.name,content:raw});
    }catch(error){current();if(error.code==="qq_media_invalid")throw error;throw fail("QQ 附件读取失败，请检查网络后重新发送");}
    finally{try{await reader?.cancel();}catch{}try{reader?.releaseLock();}catch{}}
  }
  current();return files;
}
module.exports={qqMessageContent,readQQMedia};
