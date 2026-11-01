"use strict";
const fs=require("node:fs"),path=require("node:path"),crypto=require("node:crypto");
const {imageMime}=require("./rea-chat-modes-images.cjs");
const UUID=/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const MAX_BYTES=10*1024*1024,MAX_TOTAL=20*1024*1024,MAX_FILES=8;
const hash=bytes=>crypto.createHash("sha256").update(bytes).digest("hex");
const fail=message=>Object.assign(Error(message),{code:"channel_result_file",status:409});
const object=value=>value!=null&&typeof value==="object"&&!Array.isArray(value);
const mime=value=>typeof value==="string"&&/^[a-zA-Z0-9!#$&^_.+-]+\/[a-zA-Z0-9!#$&^_.+-]+$/.test(value)&&value.length<200?value:"application/octet-stream";
function nameOf(value,fallback){
 const name=typeof value==="string"?value.trim():"";return name&&name.length<=255&&!/[\\/:\x00-\x1f\x7f]/.test(name)&&![".",".."].includes(name)?name:fallback;
}
function uriName(uri){try{const u=new URL(uri);return decodeURIComponent(u.pathname.split('/').at(-1)||u.hostname);}catch{return null;}}
function collectResultContent(content,source){
 const outputs=[],warnings=[];
 if(!Array.isArray(content)||content.length>128)return {outputs,warnings};
 for(const [index,part]of content.entries()){
  if(!object(part))continue;const origin={...source,contentIndex:index};
  if(part.type==="image"&&typeof part.data==="string")outputs.push({kind:"image",source:origin,mimeType:part.mimeType,base64:part.data,name:part.name});
  else if(part.type==="resource"&&object(part.resource)&&!part.resource.uri?.startsWith("ui://")){
   const resource=part.resource;if(typeof resource.blob==="string"||typeof resource.text==="string")outputs.push({kind:typeof resource.mimeType==="string"&&resource.mimeType.startsWith("image/")?"image":"file",source:origin,mimeType:resource.mimeType??(typeof resource.text==='string'?'text/plain':undefined),...typeof resource.blob==="string"?{base64:resource.blob}:{text:resource.text},name:resource.name??uriName(resource.uri)});
  }else if(part.type==="resource_link")warnings.push("工具提供了文件链接，原件尚未随结果返回；请在对应桌面聊天或插件中下载。");
 }
 return {outputs,warnings};
}
let chatReader=null;
function registerChannelChatOutputs({store}){
 chatReader=({sessionId,turnId,clientMessageId})=>{
  if(typeof sessionId!=="string"||!sessionId.startsWith("chat:")||!UUID.test(sessionId.slice(5))||!UUID.test(turnId??""))throw fail("频道结果的聊天归属无效");
  const thread=store.read(sessionId.slice(5));if(thread.archived)throw fail("请先恢复对应桌面聊天再读取结果");
  const users=thread.messages.map((message,index)=>({message,index})).filter(({message})=>message.role==="user"&&message.channelClientMessageId===clientMessageId);
  const reply=users.length===1?thread.messages[users[0].index+1]:null;
  if(reply?.role!=="assistant"||reply.requestId!==turnId||reply.status!=="complete")throw fail("此频道原回合尚未完整结束，结果未导出");
  const outputs=[],warnings=[];
  for(const row of reply.research??[]){
   const result=row?.result;if(result?.ok!==true||result.status!=="complete"||result.result?.isError===true||typeof result.connection!=="string"||typeof result.tool!=="string")continue;
   const data=collectResultContent(result.result?.content,{mode:"chat",sessionId,turnId,clientMessageId,server:result.connection,tool:result.tool});outputs.push(...data.outputs);warnings.push(...data.warnings);
  }
  return {outputs,warnings};
 };return chatReader;
}
function readChannelChatOutputs(input){if(!chatReader)throw fail("频道聊天结果读取尚未就绪");return chatReader(input);}
function createResultFiles(directory){
 const root=path.join(directory,"outputs-v1");
 function folder(id){if(!UUID.test(id??""))throw fail("频道消息标识无效");return path.join(root,id);}
 function checkDirectory(dir){const s=fs.lstatSync(dir);if(!s.isDirectory()||s.isSymbolicLink()||process.getuid?.()!=null&&s.uid!==process.getuid())throw fail("频道结果存储不可用");}
 function bytesOf(output){
  let bytes;
  if(typeof output.base64==="string"){
   if(output.base64.length>Math.ceil(MAX_BYTES*4/3)+4||!/^(?:[A-Za-z0-9+/]{4})*(?:[A-Za-z0-9+/]{2}==|[A-Za-z0-9+/]{3}=)?$/.test(output.base64))throw fail("输出文件编码或大小无效");bytes=Buffer.from(output.base64,"base64");if(bytes.toString('base64')!==output.base64)throw fail("输出文件编码无效");
  }else if(typeof output.text==="string")bytes=Buffer.from(output.text,"utf8");
  else if(output.kind==="image"&&typeof output.absolutePath==="string"&&path.isAbsolute(output.absolutePath)&&!/[\x00-\x1f\x7f]/.test(output.absolutePath)){
   // This path came from the exact native imageGeneration item in the completed
   // source turn; no prose paths, input attachments or generic MCP links enter.
   if(output.source?.mode!=="work"||output.source?.itemType!=="imageGeneration")throw fail("生成图片路径没有原回合来源");
   const before=fs.lstatSync(output.absolutePath);if(!before.isFile()||before.isSymbolicLink()||before.size>MAX_BYTES||process.getuid?.()!=null&&before.uid!==process.getuid())throw fail("原回合生成图片暂时不可读取");
   bytes=fs.readFileSync(output.absolutePath);const after=fs.lstatSync(output.absolutePath);if(before.ino!==after.ino||before.dev!==after.dev||before.mtimeMs!==after.mtimeMs||after.size!==bytes.length||after.isSymbolicLink())throw fail("生成图片在读取期间变化");
  }else throw fail("此结果仅有远端引用，原件尚未返回");
  if(!bytes.length||bytes.length>MAX_BYTES)throw fail("单个输出文件须在10 MiB以内");return bytes;
 }
 function save(receipt,result){
  if(!object(result)||!Array.isArray(result.outputs)||result.outputs.length>128)throw fail("频道输出文件清单无效");
  const warnings=Array.isArray(result.warnings)?result.warnings.filter(x=>typeof x==="string").slice(0,16):[],records=[],writes=[],seen=new Set();let total=0;
  const dir=folder(receipt.id);
  try{
   for(const output of result.outputs){
    try{
     if(!object(output)||!['image','file'].includes(output.kind)||output.source?.sessionId!==receipt.sessionId||output.source?.turnId!==receipt.turnId||output.source?.clientMessageId!=="channel:"+receipt.id)throw fail("输出文件不属于此频道原回合");
     const bytes=bytesOf(output),image=imageMime(bytes),mimeType=output.kind==='image'&&output.source?.mode==='work'&&output.source?.itemType==='imageGeneration'&&output.mimeType==null?image:mime(output.mimeType);
     if(output.kind==='image'&&(!image||mimeType!==image))throw fail("生成图片内容与格式不符");
     const sha256=hash(bytes);if(seen.has(sha256))continue;if(records.length>=MAX_FILES||total+bytes.length>MAX_TOTAL)throw fail("输出原件超过8个或20 MiB总量，完整结果请在桌面查看");
     if(!records.length){fs.mkdirSync(root,{recursive:true,mode:0o700});checkDirectory(root);fs.chmodSync(root,0o700);fs.mkdirSync(dir,{mode:0o700,recursive:true});checkDirectory(dir);receipt.outputDirectoryStored=true;}
     const id=crypto.randomUUID(),extension=image?.split('/')[1]??'bin',name=nameOf(output.name??uriName(output.source.resourceUri),"result-"+(records.length+1)+'.'+extension),filename=path.join(dir,id+'.bin');
     writes.push(filename);fs.writeFileSync(filename,bytes,{flag:'wx',mode:0o600});records.push({id,name,kind:output.kind,mimeType,bytes:bytes.length,sha256,source:{mode:output.source.mode,server:output.source.server??null,tool:output.source.tool??null}});seen.add(sha256);total+=bytes.length;
    }catch(error){warnings.push(error.code==='channel_result_file'?error.message:"输出原件暂时无法保存，请在桌面查看。");}
   }
   for(const file of writes)if(!records.some(record=>file.endsWith(record.id+".bin")))try{fs.rmSync(file,{force:true});}catch{warnings.push("临时输出文件清理尚未确认，已保留本次记录以供后续清理。");}
   if(!records.length&&writes.length)try{fs.rmdirSync(dir);receipt.outputDirectoryStored=false;}catch{}
   receipt.outputFiles=records;receipt.outputFileWarnings=[...new Set(warnings)].slice(0,16);return records;
  }catch(error){for(const file of writes)try{fs.rmSync(file,{force:true});}catch{}throw error;}
 }
 function read(receipt,id){
  const record=receipt.outputFiles?.find(row=>row.id===id);if(!record||!UUID.test(id??""))throw fail("请选择此消息已保存的输出文件");checkDirectory(root);const dir=folder(receipt.id);checkDirectory(dir);const file=path.join(dir,id+'.bin'),before=fs.lstatSync(file);
  if(!before.isFile()||before.isSymbolicLink()||before.size>MAX_BYTES||process.getuid?.()!=null&&before.uid!==process.getuid())throw fail("频道结果原件不可读取");const bytes=fs.readFileSync(file),after=fs.lstatSync(file);if(before.ino!==after.ino||before.dev!==after.dev||before.mtimeMs!==after.mtimeMs||after.size!==bytes.length||bytes.length!==record.bytes||hash(bytes)!==record.sha256)throw fail("频道结果原件校验失败");return {...record,content:bytes};
 }
 function remove(receipt){if(!receipt.outputFiles?.length&&receipt.outputDirectoryStored!==true)return;checkDirectory(root);checkDirectory(folder(receipt.id));fs.rmSync(folder(receipt.id),{recursive:true,force:true});}
 return {save,read,remove};
}
module.exports={collectResultContent,registerChannelChatOutputs,readChannelChatOutputs,createResultFiles,nameOf};
