"use strict";
const crypto=require("node:crypto");
const {imageMime}=require("./rea-chat-modes-images.cjs");
const CDN="https://novac2c.cdn.weixin.qq.com/c2c/download";
const object=value=>value!=null&&typeof value==="object"&&!Array.isArray(value);
const invalid=message=>Object.assign(Error(message),{code:"wechat_media_invalid",status:400});
function aesKey(value){
  if(typeof value!=="string"||!value||value.length>128)throw invalid("微信附件解密信息无效，消息未提交");
  if(/^[a-fA-F0-9]{32}$/.test(value))return Buffer.from(value,"hex");
  if(!/^[A-Za-z0-9+/]+={0,2}$/.test(value)||value.length%4===1)throw invalid("微信附件解密信息无效，消息未提交");
  const decoded=Buffer.from(value,"base64");
  if(decoded.toString("base64").replace(/=+$/,"")!==value.replace(/=+$/,""))throw invalid("微信附件解密信息无效，消息未提交");
  if(decoded.length===16)return decoded;
  if(decoded.length===32&&/^[a-fA-F0-9]{32}$/.test(decoded.toString("latin1")))return Buffer.from(decoded.toString("latin1"),"hex");
  throw invalid("微信附件解密信息无效，消息未提交");
}
function downloadUrl(media){
  if(typeof media.encrypt_query_param==="string"&&media.encrypt_query_param.length>0&&media.encrypt_query_param.length<=8192&&!/[\x00-\x1f\x7f]/.test(media.encrypt_query_param))return CDN+"?encrypted_query_param="+encodeURIComponent(media.encrypt_query_param);
  if(typeof media.full_url!=="string"||media.full_url.length>16384)throw invalid("微信附件缺少有效下载地址，消息未提交");
  let url;try{url=new URL(media.full_url);}catch{throw invalid("微信附件下载地址无效，消息未提交");}
  if(url.origin!==new URL(CDN).origin||url.pathname!=="/c2c/download"||url.username||url.password||url.hash)throw invalid("微信附件下载地址无效，消息未提交");
  return url.href;
}
function wechatMedia(message){
  if(!object(message)||message.message_type!==1||message.group_id!=null&&message.group_id!=="")return [];
  if(!Array.isArray(message.item_list)||message.item_list.length>100)throw invalid("微信附件列表无效");
  const files=[];
  const add=(item,quoted=false)=>{
    if(!object(item)||![2,4].includes(item.type))return;
    const value=item.type===2?item.image_item:item.file_item;
    if(!object(value)||!object(value.media))return;
    const media=value.media,key=item.type===2&&value.aeskey?value.aeskey:media.aes_key;
    if(!key||!media.encrypt_query_param&&!media.full_url)return;
    const keyBytes=aesKey(key);keyBytes.fill(0);downloadUrl(media);
    if(media.encrypt_type!=null&&![0,1].includes(media.encrypt_type))throw invalid("微信附件加密类型尚未支持");
    const kind=item.type===2?"image":"file",name=item.type===2?(quoted?"wechat-quoted-image.png":"wechat-image.png"):value.file_name||"wechat-file.bin";
    if(typeof name!=="string"||!name.trim()||name.length>255||/[\r\n\0/\\]/.test(name))throw invalid("微信附件名称无效");
    let bytes=null;if(kind==="file"&&value.len!=null){if(typeof value.len!=="string"||!/^\d{1,10}$/.test(value.len))throw invalid("微信附件大小无效");bytes=Number(value.len);if(!Number.isSafeInteger(bytes)||bytes<1||bytes>10*1024*1024)throw invalid("微信附件超过10 MiB上限");}
    let md5=null;if(kind==="file"&&value.md5!=null&&value.md5!==""){if(typeof value.md5!=="string"||! /^[a-fA-F0-9]{32}$/.test(value.md5))throw invalid("微信附件摘要无效");md5=value.md5.toLowerCase();}
    files.push({kind,name,bytes,md5,key,media:{encrypt_query_param:media.encrypt_query_param??null,full_url:media.full_url??null,encrypt_type:media.encrypt_type??null},quoted});
  };
  for(const item of message.item_list){if(!object(item))throw invalid("微信消息条目无效");add(item);if(object(item.ref_msg))add(item.ref_msg.message_item,true);}
  const images=files.filter(x=>x.kind==="image"),documents=files.filter(x=>x.kind==="file");
  if(images.length>4||documents.length>4)throw invalid("每条微信消息最多4张图片和4个文件");
  return files;
}
async function readWechatMedia(event,{fetch,signal,isCurrent}){
  const current=()=>{if(signal.aborted||!isCurrent())throw invalid("微信连接已变化，附件未提交");};
  const files=[];let imageBytes=0,fileBytes=0;current();
  for(const row of event.media??[]){
    const max=(row.kind==="image"?5:10)*1024*1024,key=aesKey(row.key),deadline=AbortSignal.any([signal,AbortSignal.timeout(30000)]);
    let reader;
    try{
      const response=await fetch(downloadUrl(row.media),{signal:deadline,redirect:"error"});current();
      if(!response.ok)throw invalid("微信附件下载失败，请检查平台服务后重新发送");
      const declared=response.headers.get("content-length");if(declared!=null&&(!/^\d+$/.test(declared)||Number(declared)>max+16))throw invalid("微信附件超过大小限制");
      reader=response.body?.getReader();if(!reader)throw invalid("微信附件内容为空");
      const chunks=[];let size=0;
      for(;;){const part=await reader.read();current();if(part.done)break;size+=part.value.length;if(size>max+16)throw invalid("微信附件超过大小限制");chunks.push(Buffer.from(part.value));}
      if(!size||size%16!==0)throw invalid("微信附件密文无效，消息未提交");
      let raw;try{const decipher=crypto.createDecipheriv("aes-128-ecb",key,null);raw=Buffer.concat([decipher.update(Buffer.concat(chunks)),decipher.final()]);}catch{throw invalid("微信附件解密失败，消息未提交；请重新发送附件");}
      current();if(!raw.length||raw.length>max||row.bytes!=null&&raw.length!==row.bytes||row.md5&&crypto.createHash("md5").update(raw).digest("hex")!==row.md5)throw invalid("微信附件原件大小或摘要不符，消息未提交");
      const mime=imageMime(raw);if(row.kind==="image"&&!mime)throw invalid("微信图片格式尚未支持，消息未提交");
      if(row.kind==="image")imageBytes+=raw.length;else fileBytes+=raw.length;
      if(imageBytes>10*1024*1024||fileBytes>20*1024*1024)throw invalid("微信附件超过总大小限制");
      const extension={"image/png":"png","image/jpeg":"jpg","image/webp":"webp","image/gif":"gif"}[mime];
      files.push({name:row.kind==="image"?(row.quoted?"wechat-quoted-image.":"wechat-image.")+extension:row.name,content:raw});
    }catch(error){current();if(error.code==="wechat_media_invalid")throw error;throw invalid("微信附件下载或读取失败，请检查网络后重新发送");}
    finally{key.fill(0);try{await reader?.cancel();}catch{}try{reader?.releaseLock();}catch{}}
  }
  current();return files;
}
module.exports={wechatMedia,readWechatMedia};
