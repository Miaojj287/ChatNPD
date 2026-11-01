"use strict";
const invalid=message=>Object.assign(Error(message),{code:"telegram_media_invalid",status:400});
function telegramMedia(message){
  const media=[];
  if(message.photo!=null){
    if(!Array.isArray(message.photo)||message.photo.length>20)throw invalid("Telegram 图片信息无效");
    const photos=message.photo.filter(x=>x&&Number.isSafeInteger(x.width)&&x.width>0&&Number.isSafeInteger(x.height)&&x.height>0);
    const photo=photos.sort((a,b)=>a.width*a.height-b.width*b.height).at(-1);
    if(photo)media.push({kind:"image",fileId:photo.file_id,uniqueId:photo.file_unique_id,name:"telegram-photo.jpg",bytes:photo.file_size??null});
  }
  if(message.document){const doc=message.document;media.push({kind:"file",fileId:doc.file_id,uniqueId:doc.file_unique_id,name:doc.file_name||"telegram-file.bin",bytes:doc.file_size??null});}
  if(media.length>2)throw invalid("本条Telegram附件过多");
  for(const item of media){
    if(typeof item.fileId!=="string"||!item.fileId||item.fileId.length>512||/[\x00-\x1f\x7f]/.test(item.fileId)||typeof item.uniqueId!=="string"||!item.uniqueId||item.uniqueId.length>256||/[\x00-\x1f\x7f]/.test(item.uniqueId)
      ||typeof item.name!=="string"||!item.name.trim()||item.name.length>255||/[\r\n\0/\\]/.test(item.name)||item.bytes!=null&&(!Number.isSafeInteger(item.bytes)||item.bytes<1||item.bytes>(item.kind==="image"?5:10)*1024*1024))throw invalid("Telegram附件标识、名称或大小无效或超过上限");
  }
  return media;
}
async function readTelegramMedia(event,{getFile,fetch,token,signal,isCurrent}){
  const current=()=>{if(signal.aborted||!isCurrent())throw invalid("Telegram连接已变化，附件未提交");};
  current();const output=[];
  for(const file of event.media??[]){
    const result=await getFile(file.fileId);current();const data=result?.result;
    if(result?.ok!==true||!data||data.file_unique_id!==file.uniqueId||typeof data.file_path!=="string"||!data.file_path||data.file_path.length>1024
      ||/[\x00-\x20\\?#%]/.test(data.file_path)||data.file_path.startsWith("/")||data.file_path.split("/").some(part=>!part||part==="."||part==="..")||data.file_size!=null&&(!Number.isSafeInteger(data.file_size)||data.file_size<1||data.file_size>(file.kind==="image"?5:10)*1024*1024))throw invalid("Telegram未返回本条附件的有效下载信息");
    const url="https://api.telegram.org/file/bot"+token+"/"+data.file_path.split("/").map(encodeURIComponent).join("/");
    let response;try{response=await fetch(url,{signal:AbortSignal.any([signal,AbortSignal.timeout(30000)]),redirect:"error"});}catch{current();throw invalid("Telegram附件下载失败，请检查网络后重新发送");}
    current();if(!response.ok)throw invalid("Telegram附件下载未确认，请稍后重新发送");
    const max=(file.kind==="image"?5:10)*1024*1024,reader=response.body?.getReader();if(!reader)throw invalid("Telegram附件内容为空");
    const chunks=[];let bytes=0;
    try{for(;;){const part=await reader.read();current();if(part.done)break;bytes+=part.value.length;if(bytes>max){await reader.cancel();throw invalid("Telegram附件超过普通聊天大小限制");}chunks.push(Buffer.from(part.value));}}
    catch(error){if(error.code)throw error;throw invalid("Telegram附件读取失败，请在平台重新发送");}finally{reader.releaseLock();}
    current();if(!bytes||data.file_size!=null&&bytes!==data.file_size||file.bytes!=null&&bytes!==file.bytes)throw invalid("Telegram附件原件大小未确认");
    output.push({name:file.name,content:Buffer.concat(chunks)});
  }
  return output;
}
module.exports={telegramMedia,readTelegramMedia};
