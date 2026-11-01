"use strict";
const {imageMime}=require("./rea-chat-modes-images.cjs");
const fail=message=>Object.assign(Error(message),{code:"feishu_media_invalid",status:400});
const id=value=>typeof value==="string"&&value.length>0&&value.length<=256&&!/[\x00-\x1f\x7f]/.test(value);
function feishuMedia({messageId,chatId,key,kind,name}){
  if(!id(messageId)||!id(chatId)||!id(key)||!["image","file"].includes(kind))throw fail("飞书附件或原消息标识无效");
  name??=kind==="image"?"feishu-image.png":"feishu-file.bin";
  if(typeof name!=="string"||!name.trim()||name.length>255||/[\r\n\0/\\]/.test(name))throw fail("飞书附件名称无效");
  return {sourceMessageId:messageId,chatId,key,kind,name};
}
function validateFeishuMedia(rows){
  if(rows.filter(x=>x.kind==="image").length>4||rows.filter(x=>x.kind==="file").length>4)throw fail("每条飞书消息和引用合计最多4张图片与4个文件");
  return rows;
}
async function readFeishuMedia(event,{fetch,accessToken,signal,isCurrent}){
  const current=()=>{if(signal.aborted||!isCurrent())throw fail("飞书连接已变化，附件未提交");};
  current();const files=[];let imageBytes=0,fileBytes=0;
  for(const row of validateFeishuMedia(event.media??[])){
    if(row.chatId!==event.chatId)throw fail("飞书附件不属于当前平台会话");
    feishuMedia({messageId:row.sourceMessageId,chatId:row.chatId,key:row.key,kind:row.kind,name:row.name});
    const token=await accessToken();current();const max=(row.kind==="image"?5:10)*1024*1024;let reader;
    try{
      const url="https://open.feishu.cn/open-apis/im/v1/messages/"+encodeURIComponent(row.sourceMessageId)+"/resources/"+encodeURIComponent(row.key)+"?type="+row.kind;
      const response=await fetch(url,{headers:{authorization:"Bearer "+token},signal:AbortSignal.any([signal,AbortSignal.timeout(30000)]),redirect:"error"});current();
      if(!response.ok)throw fail([401,403].includes(response.status)?"飞书附件读取权限不足，请检查机器人消息资源权限":"飞书附件下载失败，请确认原消息仍可读取");
      const declared=response.headers.get("content-length");if(declared!=null&&(!/^\d+$/.test(declared)||Number(declared)>max||Number(declared)<1))throw fail("飞书附件超过桌面大小限制或内容为空");
      reader=response.body?.getReader();if(!reader)throw fail("飞书附件内容为空");const chunks=[];let bytes=0;
      for(;;){const part=await reader.read();current();if(part.done)break;bytes+=part.value.length;if(bytes>max)throw fail("飞书附件超过桌面大小限制");chunks.push(Buffer.from(part.value));}
      if(!bytes||declared!=null&&bytes!==Number(declared))throw fail("飞书附件原件大小未确认");
      const raw=Buffer.concat(chunks),mime=imageMime(raw);if(row.kind==="image"&&!mime)throw fail("飞书图片原件格式尚未支持");
      if(row.kind==="image")imageBytes+=bytes;else fileBytes+=bytes;
      if(imageBytes>10*1024*1024||fileBytes>20*1024*1024)throw fail("飞书附件超过桌面总大小限制");
      const extension={"image/png":"png","image/jpeg":"jpg","image/webp":"webp","image/gif":"gif"}[mime];
      files.push({name:row.kind==="image"?(row.quoted?"feishu-quoted-image.":"feishu-image.")+extension:row.name,content:raw});
    }catch(error){current();if(error.code==="feishu_media_invalid")throw error;throw fail("飞书附件下载或读取失败，请检查网络后重新发送");}
    finally{try{await reader?.cancel();}catch{}try{reader?.releaseLock();}catch{}}
  }
  current();return files;
}
module.exports={feishuMedia,validateFeishuMedia,readFeishuMedia};
