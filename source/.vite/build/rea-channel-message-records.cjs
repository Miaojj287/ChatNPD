"use strict";
const fs=require("node:fs"),path=require("node:path"),crypto=require("node:crypto");
const UUID=/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const fail=message=>Object.assign(Error(message),{code:"channel_message_storage",status:503});
// Input text is retained only after admission. Platform tokens and signed media
// URLs remain in adapter memory; history stores no download credentials.
function createMessageRecords(directory){
 const root=path.join(directory,"inputs-v1");
 function file(receipt){if(!UUID.test(receipt?.id??""))throw fail("频道消息记录标识无效");return path.join(root,receipt.id+".txt");}
 function rootIdentity(){const s=fs.lstatSync(root);if(!s.isDirectory()||s.isSymbolicLink()||process.getuid?.()!=null&&s.uid!==process.getuid())throw fail("频道消息存储不可用");return s;}
 function save(receipt,text){
  if(typeof text!=="string"||text.length>24000||text.includes("\0"))throw fail("频道消息文字无效");
  fs.mkdirSync(root,{recursive:true,mode:0o700});rootIdentity();fs.chmodSync(root,0o700);
  const destination=file(receipt),temp=destination+"."+crypto.randomUUID()+".tmp";
  try{fs.writeFileSync(temp,text,{mode:0o600,flag:"wx"});fs.renameSync(temp,destination);}finally{fs.rmSync(temp,{force:true});}
  receipt.inputStored=true;receipt.inputPreview=Array.from(text).slice(0,240).join("");receipt.inputCharacters=text.length;
 }
 function read(receipt){
  if(receipt.inputStored!==true)return {available:false,text:"",message:receipt.controlCommand?"此记录为频道控制指令。":"这条旧记录未保存提问原文，可打开对应桌面聊天查看。"};
  rootIdentity();const name=file(receipt),before=fs.lstatSync(name);
  if(!before.isFile()||before.isSymbolicLink()||before.size>96000||process.getuid?.()!=null&&before.uid!==process.getuid())throw fail("频道消息原文暂时无法读取，请打开桌面聊天查看");
  const bytes=fs.readFileSync(name),after=fs.lstatSync(name);if(before.ino!==after.ino||before.dev!==after.dev||before.mtimeMs!==after.mtimeMs||bytes.length!==after.size||after.isSymbolicLink())throw fail("频道消息原文在读取期间变化，请重试");
  const text=new TextDecoder("utf-8",{fatal:true}).decode(bytes);if(text.length>24000)throw fail("频道消息原文超过保存范围");return {available:true,text,characters:text.length};
 }
 function remove(receipt){if(receipt.inputStored===true){rootIdentity();fs.rmSync(file(receipt),{force:true});}}
 return {save,read,remove};
}
function selectMessageReceipt(state,input){
 if(!input||typeof input!=="object"||Array.isArray(input)||Object.keys(input).some(k=>!["type","channelId","receiptId","cursor"].includes(k))||!UUID.test(input.channelId??"")||!UUID.test(input.receiptId??"")||input.cursor!=null&&(!Number.isSafeInteger(input.cursor)||input.cursor<0))throw Object.assign(Error("请选择频道中的消息记录"),{code:"channel_message_invalid",status:400});
 if(!state.channels.some(c=>c.id===input.channelId))throw Object.assign(Error("频道不存在"),{code:"channel_not_found",status:404});
 const receipt=state.receipts.find(r=>r.channelId===input.channelId&&r.id===input.receiptId);if(!receipt)throw Object.assign(Error("消息记录不存在"),{code:"receipt_not_found",status:404});return receipt;
}
module.exports={createMessageRecords,selectMessageReceipt};
