"use strict";
const crypto=require("node:crypto"),{imageMime}=require("./rea-chat-modes-images.cjs");
const object=value=>value!=null&&typeof value==="object"&&!Array.isArray(value);
const fail=message=>Object.assign(Error(message),{code:"dingtalk_media_invalid",status:400});
function identifier(value){return typeof value==="string"&&value.length>0&&value.length<=8192&&!/[\x00-\x1f\x7f]/.test(value);}
function collectDingTalkMedia(type,content,robotCode,source="current"){
  const rows=[];let unread=false;
  const add=(kind,value)=>{
    const code=value.downloadCode??value.download_code??value.pictureDownloadCode??value.picture_download_code;
    if(!code||!robotCode){unread=true;return;}
    if(!identifier(code)||!identifier(robotCode)||robotCode.length>256)throw fail("钉钉附件下载信息无效");
    const name=value.fileName??value.file_name??value.filename??value.name??(kind==="image"?"dingtalk-image.png":"dingtalk-file.bin");
    if(typeof name!=="string"||!name.trim()||name.length>255||/[\r\n\0/\\]/.test(name))throw fail("钉钉附件名称无效");
    const bytes=value.fileSize??value.file_size??value.size??null;if(bytes!=null&&(!Number.isSafeInteger(bytes)||bytes<1||bytes>(kind==="image"?5:10)*1024*1024))throw fail("钉钉附件大小无效或超过桌面上限");
    const id=crypto.createHash("sha256").update(JSON.stringify([source,rows.length,kind,name,bytes,robotCode,code])).digest("hex");rows.push({id,kind,name,bytes,source,downloadCode:code,robotCode});
  };
  if(["picture","image","file"].includes(type)){if(!object(content))throw fail("钉钉附件内容结构无效");add(type==="file"?"file":"image",content);}
  else if(type==="richtext"){
    const items=content?.richText??content?.rich_text;if(!Array.isArray(items)||items.length>1000)throw fail("钉钉富文本附件结构无效");
    for(const item of items){if(!object(item))throw fail("钉钉富文本附件结构无效");const kind=String(item.type??item.msgType??"").toLowerCase();if(["picture","image","file"].includes(kind)||item.pictureDownloadCode||item.picture_download_code)add(kind==="file"?"file":"image",item);else if(item.downloadCode||item.download_code)unread=true;}
  }
  return {media:rows.map(({downloadCode,robotCode,...row})=>row),downloads:rows,unread};
}
function downloadUrl(value){
  if(typeof value!=="string"||!value||value.length>16384||/[\x00-\x20\x7f]/.test(value))throw fail("钉钉未返回有效附件地址");
  let url;try{url=new URL(value);}catch{throw fail("钉钉附件下载地址无效");}
  if(url.protocol!=="https:"||url.username||url.password||url.port||url.hash||!["dingtalk.com","dingtalk.net","aliyuncs.com","alicdn.com","alioss.com"].some(host=>url.hostname===host||url.hostname.endsWith("."+host)))throw fail("钉钉附件下载地址不属于平台服务");return url.href;
}
function headerFilename(value){
  if(typeof value!=="string"||value.length>8192)return null;
  const encoded=value.match(/filename\*=UTF-8''([^;\s]+)/i),plain=value.match(/filename\s*=\s*(?:"([^"]+)"|([^;]+))/i);
  let name;try{name=encoded?decodeURIComponent(encoded[1]):plain?(plain[1]??plain[2]).trim():null;}catch{throw fail("钉钉附件文件名编码无效");}
  if(name!=null&&(!name.trim()||name.length>255||/[\r\n\0/\\]/.test(name)))throw fail("钉钉附件文件名无效");return name;
}
function fallbackFilename(response,raw){
  const mime=(response.headers.get("content-type")??"").split(";")[0].trim().toLowerCase();
  const extensions={"text/plain":"txt","text/markdown":"md","text/csv":"csv","application/json":"json","application/pdf":"pdf","application/vnd.openxmlformats-officedocument.wordprocessingml.document":"docx","application/vnd.openxmlformats-officedocument.spreadsheetml.sheet":"xlsx","application/vnd.openxmlformats-officedocument.presentationml.presentation":"pptx"};
  const extension=/^%PDF-\d\.\d/.test(raw.subarray(0,8).toString("latin1"))?"pdf":extensions[mime];
  return "dingtalk-file."+(extension??"bin");
}
async function readDingTalkMedia(event,rows,{resolveDownload,fetch,signal,isCurrent}){
  const current=()=>{if(signal.aborted||!isCurrent())throw fail("钉钉连接已变化，附件未提交");};
  current();if(JSON.stringify(event.media)!==JSON.stringify(rows.map(({downloadCode,robotCode,...row})=>row)))throw fail("钉钉附件与原消息不一致");
  const files=[];let imageBytes=0,fileBytes=0;
  for(const row of rows){let reader;const max=(row.kind==="image"?5:10)*1024*1024;
    try{
      const resolved=await resolveDownload(row.downloadCode,row.robotCode);current();
      const response=await fetch(downloadUrl(resolved?.downloadUrl),{signal:AbortSignal.any([signal,AbortSignal.timeout(30000)]),redirect:"error"});current();
      if(!response.ok)throw fail("钉钉附件下载失败或地址已过期，请重新发送");
      const declared=response.headers.get("content-length");if(declared!=null&&(!/^\d+$/.test(declared)||Number(declared)>max||row.bytes!=null&&Number(declared)!==row.bytes))throw fail("钉钉附件原件大小未确认");
      reader=response.body?.getReader();if(!reader)throw fail("钉钉附件内容为空");const chunks=[];let size=0;
      for(;;){const chunk=await reader.read();current();if(chunk.done)break;size+=chunk.value.length;if(size>max)throw fail("钉钉附件超过桌面大小限制");chunks.push(Buffer.from(chunk.value));}
      if(!size||row.bytes!=null&&size!==row.bytes||declared!=null&&size!==Number(declared))throw fail("钉钉附件原件大小未确认");
      const raw=Buffer.concat(chunks),mime=imageMime(raw);if(row.kind==="image"&&!mime)throw fail("钉钉图片原件格式尚未支持");
      if(row.kind==="image")imageBytes+=size;else fileBytes+=size;if(imageBytes>10*1024*1024||fileBytes>20*1024*1024)throw fail("钉钉附件超过桌面总大小限制");
      const extension={"image/png":"png","image/jpeg":"jpg","image/webp":"webp","image/gif":"gif"}[mime],name=row.kind==="file"?headerFilename(response.headers.get("content-disposition")):null;
      files.push({name:row.kind==="image"?(row.source==="quote"?"dingtalk-quoted-image.":"dingtalk-image.")+extension:row.name==="dingtalk-file.bin"?(name??fallbackFilename(response,raw)):row.name,content:raw});
    }catch(error){current();if(error.code==="dingtalk_media_invalid")throw error;throw fail("钉钉附件下载或权限确认失败，请检查机器人资源权限后重新发送");}
    finally{try{await reader?.cancel();}catch{}try{reader?.releaseLock();}catch{}}
  }
  current();return files;
}
module.exports={collectDingTalkMedia,readDingTalkMedia};
