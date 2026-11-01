"use strict";
const crypto=require("node:crypto"),{imageMime}=require("./rea-chat-modes-images.cjs");
const object=value=>value!=null&&typeof value==="object"&&!Array.isArray(value);
const fail=message=>Object.assign(Error(message),{code:"wecom_media_invalid",status:400});
const hash=value=>crypto.createHash("sha256").update(JSON.stringify(value)).digest("hex");
function text(value){if(value==null)return "";if(typeof value!=="string"||value.includes("\0")||value.length>24000)throw fail("企业微信消息文字无效或超过上限");return value.trim();}
function mediaUrl(value){
  if(typeof value!=="string"||!value||value.length>16384||/[\x00-\x20\x7f]/.test(value))throw fail("企业微信附件下载地址无效");
  let url;try{url=new URL(value);}catch{throw fail("企业微信附件下载地址无效");}
  if(url.protocol!=="https:"||url.username||url.password||url.port||url.hash||!["qq.com","weixin.qq.com","qpic.cn","qq.com.cn","gtimg.com"].some(host=>url.hostname===host||url.hostname.endsWith("."+host)))throw fail("企业微信附件下载地址不属于平台服务");
  return url.href;
}
function keyBytes(value){
  if(typeof value!=="string"||! /^[A-Za-z0-9+/]+={0,2}$/.test(value)||value.length>48)throw fail("企业微信附件解密信息无效");
  const key=Buffer.from(value,"base64");if(key.length!==32||key.toString("base64").replace(/=+$/,"")!==value.replace(/=+$/,""))throw fail("企业微信附件解密信息无效");return key;
}
function wecomMessageContent(body){
  const parts=[],rows=[];
  const visit=(item,source,depth=0)=>{
    if(!object(item)||depth>1)throw fail("企业微信消息结构无效");
    if(item.msgtype==="text"){const value=text(item.text?.content);if(value)parts.push(source==="quote"?"【企业微信直接引用原文】\n"+value+"\n【引用结束】":value);}
    else if(item.msgtype==="voice"){const value=text(item.voice?.content);parts.push(value?(source==="quote"?"【企业微信引用语音转写】\n":"【企业微信语音转写】\n")+value:"【企业微信语音未读取：没有平台转写文字】");}
    else if(item.msgtype==="mixed"){
      const items=item.mixed?.msg_item;if(!Array.isArray(items)||items.length>100)throw fail("企业微信图文消息结构无效");
      for(const child of items)visit(child,source,depth+1);
    }else if(["image","file"].includes(item.msgtype)){
      const value=item[item.msgtype];if(!object(value)||!value.url){parts.push(item.msgtype==="image"?"【企业微信图片未读取：缺少下载地址】":"【企业微信文件未读取：缺少下载地址】");return;}
      const kind=item.msgtype,url=mediaUrl(value.url),name=kind==="image"?"wecom-image.png":value.filename||"wecom-file.bin";
      if(typeof name!=="string"||!name.trim()||name.length>255||/[\r\n\0/\\]/.test(name))throw fail("企业微信附件名称无效");
      if(value.aeskey){const key=keyBytes(value.aeskey);key.fill(0);}
      const bytes=value.size??null;if(bytes!=null&&(!Number.isSafeInteger(bytes)||bytes<1||bytes>(kind==="image"?5:10)*1024*1024))throw fail("企业微信附件超过大小限制");
      rows.push({id:hash([source,rows.length,kind,name,bytes]),kind,name,bytes,source,url,aeskey:value.aeskey??null});
      if(source==="quote")parts.push(kind==="image"?"【附带企业微信引用图片】":"【附带企业微信引用文件】");
    }else parts.push(item.msgtype==="video"?"【企业微信视频内容尚未读取】":"【企业微信消息中的其它内容尚未读取】");
  };
  visit(body,"current");if(body.quote!=null)visit(body.quote,"quote");
  if(rows.filter(row=>row.kind==="image").length>4||rows.filter(row=>row.kind==="file").length>4)throw fail("每条企业微信消息与引用合计最多4张图片和4个文件");
  const value=parts.join("\n").trim();if(value.length>24000)throw fail("企业微信消息与引用合计超过文字上限");
  return {text:value,media:rows.map(({url,aeskey,...row})=>row),downloads:rows};
}
function filenameFromHeader(value){
  if(typeof value!=="string"||value.length>8192)return null;
  const encoded=value.match(/filename\*=UTF-8''([^;\s]+)/i),plain=value.match(/filename\s*=\s*(?:"([^"]+)"|([^;]+))/i);
  let name;try{name=encoded?decodeURIComponent(encoded[1]):plain?(plain[1]??plain[2]).trim():null;}catch{throw fail("企业微信附件文件名编码无效");}
  if(name!=null&&(!name.trim()||name.length>255||/[\r\n\0/\\]/.test(name)))throw fail("企业微信附件文件名无效");return name;
}
function decryptOriginal(encrypted,key){
  try{
    if(!encrypted.length||encrypted.length%16!==0)throw Error();
    const decipher=crypto.createDecipheriv("aes-256-cbc",key,key.subarray(0,16));decipher.setAutoPadding(false);
    const raw=Buffer.concat([decipher.update(encrypted),decipher.final()]),padding=raw.at(-1);
    if(padding<1||padding>32||padding>raw.length||raw.subarray(raw.length-padding).some(value=>value!==padding))throw Error();
    return raw.subarray(0,raw.length-padding);
  }catch{throw fail("企业微信附件解密失败，请重新发送原件");}
}
async function readWecomMedia(event,rows,{fetch,signal,isCurrent}){
  const current=()=>{if(signal.aborted||!isCurrent())throw fail("企业微信连接已变化，附件未提交");};
  current();if(!Array.isArray(event.media)||JSON.stringify(event.media)!==JSON.stringify(rows.map(({url,aeskey,...row})=>row)))throw fail("企业微信附件与原消息不一致");
  const files=[];let imageBytes=0,fileBytes=0;
  for(const row of rows){const max=(row.kind==="image"?5:10)*1024*1024;let reader,key;
    try{
      key=row.aeskey?keyBytes(row.aeskey):null;
      const response=await fetch(mediaUrl(row.url),{signal:AbortSignal.any([signal,AbortSignal.timeout(30000)]),redirect:"error"});current();
      if(!response.ok)throw fail("企业微信附件下载失败或地址已过期，请重新发送附件");
      const declared=response.headers.get("content-length");if(declared!=null&&(!/^\d+$/.test(declared)||Number(declared)>max+32))throw fail("企业微信附件超过大小限制");
      reader=response.body?.getReader();if(!reader)throw fail("企业微信附件内容为空");const chunks=[];let size=0;
      for(;;){const chunk=await reader.read();current();if(chunk.done)break;size+=chunk.value.length;if(size>max+32)throw fail("企业微信附件超过大小限制");chunks.push(Buffer.from(chunk.value));}
      if(!size||declared!=null&&size!==Number(declared))throw fail("企业微信附件传输大小未确认");
      const encoded=Buffer.concat(chunks),raw=key?decryptOriginal(encoded,key):encoded;current();
      if(!raw.length||raw.length>max||row.bytes!=null&&row.bytes!==raw.length)throw fail("企业微信附件原件大小未确认");
      const mime=imageMime(raw);if(row.kind==="image"&&!mime)throw fail("企业微信图片原件格式尚未支持");
      if(row.kind==="image")imageBytes+=raw.length;else fileBytes+=raw.length;
      if(imageBytes>10*1024*1024||fileBytes>20*1024*1024)throw fail("企业微信附件超过桌面总大小限制");
      const extension={"image/png":"png","image/jpeg":"jpg","image/webp":"webp","image/gif":"gif"}[mime],headerName=row.kind==="file"?filenameFromHeader(response.headers.get("content-disposition")):null;
      files.push({name:row.kind==="image"?(row.source==="quote"?"wecom-quoted-image.":"wecom-image.")+extension:row.name==="wecom-file.bin"&&headerName?headerName:row.name,content:raw});
    }catch(error){current();if(error.code==="wecom_media_invalid")throw error;throw fail("企业微信附件下载或读取失败，请检查网络后重新发送");}
    finally{key?.fill(0);try{await reader?.cancel();}catch{}try{reader?.releaseLock();}catch{}}
  }
  current();return files;
}
module.exports={wecomMessageContent,readWecomMedia};
