import { readChatImages } from "./rea-chat-modes-images.js";
import { readChatFiles } from "./rea-chat-modes-files.js";
import { OFFICE_MIME } from "./rea-chat-office.js";

const IMAGE_BYTES=5*1024*1024, IMAGE_TOTAL_BYTES=10*1024*1024;
const FILE_BYTES=10*1024*1024, FILE_TOTAL_BYTES=20*1024*1024, TEXT_BYTES=1024*1024;
const imageExtensions={"image/png":"png","image/jpeg":"jpg","image/webp":"webp","image/gif":"gif"};
const textMimes=new Set(["application/json","application/ld+json","application/xml","application/javascript","application/x-javascript","application/yaml","application/x-yaml","application/toml"]);
const encoder=new TextEncoder();
const record=value=>value!==null&&typeof value==="object"&&!Array.isArray(value);
function checkedFilename(name) {
  if(typeof name!=="string"||!name.trim()||name.length>255||/[\r\n\0/\\]/.test(name))throw Error("插件附件名称无效，请提供有效文件名");
  return name;
}
function attachmentTitle(item) {
  const title=item._meta?.["openai/title"];
  return typeof title==="string"&&title.trim()?checkedFilename(title.trim()):null;
}
function mime(value,optional=false) {
  if(optional&&value==null)return "";
  if(typeof value!=="string"||!value.trim()||/[\x00-\x1f\x7f]/.test(value))throw Error("插件内容的 MIME 类型无效");
  const type=value.split(";",1)[0].trim().toLowerCase();
  if(!/^[a-z0-9!#$&^_.+-]+\/[a-z0-9!#$&^_.+-]+$/.test(type))throw Error("插件内容的 MIME 类型无效");
  return type;
}
const isTextMime=type=>type.startsWith("text/")||textMimes.has(type);
function uri(value) {
  if(typeof value!=="string"||!value||/[\x00-\x1f\x7f]/.test(value))throw Error("插件资源标识无效");
  return value;
}
function filename(resource,preferredName,type) {
  const explicit=preferredName??resource._meta?.filename;
  let name;
  if(explicit!=null){
    if(typeof explicit!=="string"||!explicit.trim())throw Error("插件附件名称无效");
    name=explicit;
  }else{
    try{name=decodeURIComponent(new URL(resource.uri).pathname.split("/").at(-1)??"");}catch{name="";}
    if(!name&&isTextMime(type))name="plugin-content.txt";
  }
  if(!name)throw Error("插件资源没有有效文件名，请让插件提供带扩展名的附件名称");
  return checkedFilename(name);
}
function base64(value,maximum) {
  if(typeof value!=="string"||!value.length||value.length>4*Math.ceil(maximum/3)||!/^(?:[A-Za-z0-9+/]{4})*(?:[A-Za-z0-9+/]{2}==|[A-Za-z0-9+/]{3}=)?$/.test(value))throw Error("插件附件的 Base64 数据无效或超过附件大小上限");
  let binary;
  try{binary=atob(value);}catch{throw Error("插件附件的 Base64 数据无效");}
  if(!binary.length||binary.length>maximum||btoa(binary)!==value)throw Error("插件附件的 Base64 数据不规范或超过附件大小上限");
  return Uint8Array.from(binary,char=>char.charCodeAt(0));
}
function matchFileMime(type,file) {
  if(!type||type==="application/octet-stream")return;
  if(isTextMime(type)&&file.kind==="text")return;
  if(type==="application/pdf"&&file.kind==="pdf")return;
  if(OFFICE_MIME[file.kind]===type)return;
  throw Error("插件附件的 MIME 类型与实际文件内容不一致或尚未支持");
}

/** Resolve all contents through this source's client before the caller asks to send. */
export async function prepareMcpAppMessage({content,sourceName,readResource,signal,assertActive}) {
  if(!Array.isArray(content)||!content.length)throw Error("插件消息没有可发送的内容");
  if(assertActive!=null&&typeof assertActive!=="function")throw Error("插件消息的会话检查无效");
  const check=async()=>{
    signal?.throwIfAborted();
    if(signal?.aborted)throw signal.reason??new DOMException("插件内容读取已取消","AbortError");
    if(await assertActive?.()===false)throw Error("插件所属聊天已变化，请返回原聊天后重试");
    signal?.throwIfAborted();
  };
  const texts=[],images=[],files=[],attachmentNames=[];
  let textBytes=0;
  const addImage=async(bytes,name,type)=>{
    await check();checkedFilename(name);
    if(!imageExtensions[type])throw Error("Chat 支持 PNG、JPEG、WebP 和 GIF 图片");
    if(images.length>=4)throw Error("每条 Chat 消息最多添加 4 张图片");
    if(!bytes.length||bytes.length>IMAGE_BYTES)throw Error("单张图片不能为空或超过 5 MiB");
    if(images.reduce((sum,image)=>sum+image.bytes,0)+bytes.length>IMAGE_TOTAL_BYTES)throw Error("每条消息的图片总大小不能超过 10 MiB");
    const next=await readChatImages([new File([bytes],name,{type})],images);
    await check();
    const image=next.at(-1);
    if(image.mime!==type)throw Error("插件图片的 MIME 类型与实际图片内容不一致");
    images.push(image);attachmentNames.push(image.name);
  };
  const addFile=async(bytes,name,type)=>{
    await check();
    checkedFilename(name);
    if(files.length>=4)throw Error("每条 Chat 消息最多添加 4 个文件");
    if(!bytes.length||bytes.length>FILE_BYTES)throw Error("单个插件文件不能为空或超过 10 MiB");
    if(files.reduce((sum,file)=>sum+file.bytes,0)+bytes.length>FILE_TOTAL_BYTES)throw Error("每条消息的文件总大小不能超过 20 MiB");
    const next=await readChatFiles([new File([bytes],name,{type})],files);
    await check();
    const file=next.at(-1);matchFileMime(type,file);
    files.push(file);attachmentNames.push(file.name);
  };
  const addResource=async(resource,preferredName)=>{
    await check();
    if(!record(resource))throw Error("插件资源内容无效");
    uri(resource.uri);
    const hasText=typeof resource.text==="string",hasBlob=typeof resource.blob==="string";
    if(hasText===hasBlob)throw Error("插件资源须包含文本或 Base64 文件内容，不能仅提供链接");
    const type=mime(resource.mimeType, true)||(hasText?"text/plain":"");
    const name=filename(resource,preferredName,type);
    if(imageExtensions[type]){
      if(hasText)throw Error("插件图片资源须提供 Base64 图片内容，不能以文本冒充图片");
      await addImage(base64(resource.blob,IMAGE_BYTES),name,type);
      return;
    }
    if(hasText&&resource.text.length>FILE_BYTES)throw Error("单个插件文件不能超过 10 MiB");
    const bytes=hasText?encoder.encode(resource.text):base64(resource.blob,FILE_BYTES);
    await addFile(bytes,name,type);
  };
  for(const item of content){
    await check();
    if(!record(item)||typeof item.type!=="string")throw Error("插件消息内容无效");
    if(item.type==="text"){
      if(typeof item.text!=="string"||item.text.includes("\0"))throw Error("插件消息文本无效");
      const title=attachmentTitle(item);
      if(title){
        if(item.text.length>FILE_BYTES)throw Error("单个插件文件不能超过 10 MiB");
        const name=title.lastIndexOf(".")>0?title:`${title}.txt`;
        await addFile(encoder.encode(item.text),name,"text/plain");
      }else{
        if(item.text.length>TEXT_BYTES)throw Error("插件消息文本不能超过 1 MiB");
        textBytes+=encoder.encode(item.text).length+(texts.length?2:0);
        if(textBytes>TEXT_BYTES)throw Error("插件消息文本不能超过 1 MiB");
        texts.push(item.text);
      }
    }else if(item.type==="image"){
      const type=mime(item.mimeType);
      if(!imageExtensions[type])throw Error("Chat 支持 PNG、JPEG、WebP 和 GIF 图片");
      const bytes=base64(item.data,IMAGE_BYTES);
      const name=attachmentTitle(item)??`plugin-image-${images.length+1}.${imageExtensions[type]}`;
      await addImage(bytes,name,type);
    }else if(item.type==="resource"){
      await addResource(item.resource,item._meta?.filename);
    }else if(item.type==="resource_link"){
      const resourceUri=uri(item.uri);
      if(typeof readResource!=="function")throw Error("此插件连接尚未提供资源读取，不能仅凭链接发送附件");
      const result=await readResource(resourceUri,signal);
      await check();
      if(!record(result)||!Array.isArray(result.contents))throw Error("插件未返回可读取的资源内容");
      const matches=result.contents.filter(value=>record(value)&&value.uri===resourceUri);
      if(matches.length!==1)throw Error("插件未返回唯一匹配的资源内容，附件尚未读取");
      const resource=matches[0];
      const linkType=mime(item.mimeType,true),resourceType=mime(resource.mimeType,true);
      if(linkType&&resourceType&&linkType!=="application/octet-stream"&&resourceType!=="application/octet-stream"&&linkType!==resourceType)throw Error("插件资源链接与读取结果的 MIME 类型不一致");
      const title=typeof item.title==="string"&&item.title.trim()||typeof item.name==="string"&&item.name.trim()||null;
      await addResource({...resource,mimeType:resourceType||linkType||undefined},title??item._meta?.filename);
    }else if(item.type==="audio")throw Error("插件语音消息尚未支持，请使用文本、图片或文件");
    else throw Error("插件消息含有尚未支持的内容类型："+item.type);
  }
  await check();
  let prompt=texts.join("\n\n");
  if(!prompt.trim()){
    if(!images.length&&!files.length)throw Error("插件消息没有可发送的内容");
    const name=typeof sourceName==="string"&&sourceName.trim()?sourceName.trim():"插件";
    if(name.includes("\0")||encoder.encode(name).length>TEXT_BYTES-32)throw Error("插件来源名称无效");
    prompt=`来自 ${name} 的内容`;
  }
  return {prompt,images,files,imageUrls:images.map(image=>image.dataUrl),attachmentNames};
}
