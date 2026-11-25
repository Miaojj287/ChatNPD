"use strict";
const fs=require("node:fs"),path=require("node:path"),{createHash,randomUUID}=require("node:crypto");
const {OFFICE_MIME,TEXT_EXTENSIONS,fileKind}=require("./rea-chat-modes-files.cjs");
const MAX_FILES=8,MAX_BYTES=10*1024*1024,MAX_TOTAL=20*1024*1024;
const sha=bytes=>createHash("sha256").update(bytes).digest("hex");
const object=value=>value!=null&&typeof value==="object"&&!Array.isArray(value);
const uuid=value=>typeof value==="string"&&/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(value);
const validLabel=value=>typeof value==="string"&&value.length>0&&value.length<=512&&!/[\0\r\n]/.test(value);
function fileName(resource,index){
  let name=resource.name;
  if(!name&&typeof resource.uri==="string")try{name=decodeURIComponent(new URL(resource.uri).pathname.split("/").at(-1));}catch{}
  if(typeof name!=="string"||!name.trim()||name.length>255||/[\x00-\x1f\x7f/\\]/.test(name)||[".",".."].includes(name)){
    const ext=Object.keys(OFFICE_MIME).find(ext=>OFFICE_MIME[ext]===resource.mimeType)??(resource.mimeType==="application/pdf"?"pdf":typeof resource.text==="string"?"txt":"bin");
    return `结果 ${index+1}.${ext}`;
  }
  return name.trim();
}
function resultResources(value){
  const result=value?.result;
  if(value?.isError===true||result?.ok!==true||result.status!=="complete"||result.result?.isError===true
    ||!validLabel(result.connection)||!validLabel(result.tool)||!Array.isArray(result.result?.content))return{files:[],warnings:[]};
  const files=[],warnings=[];
  for(const [contentIndex,part] of result.result.content.slice(0,128).entries()){
    if(part?.type==="resource_link") { warnings.push("工具只返回了文件链接，原件尚未返回；请在对应插件中读取或下载。");continue; }
    if(part?.type!=="resource"||!object(part.resource)||part.resource.uri?.startsWith("ui://")
      ||part.resource.mimeType?.startsWith("image/"))continue;
    const resource=part.resource;
    if(typeof resource.blob!=="string"&&typeof resource.text!=="string")continue;
    try{
      let bytes;
      if(typeof resource.blob==="string"){
        const raw=resource.blob;
        if(raw.length>Math.ceil(MAX_BYTES*4/3)+4||!/^(?:[A-Za-z0-9+/]{4})*(?:[A-Za-z0-9+/]{2}==|[A-Za-z0-9+/]{3}=)?$/.test(raw))throw Error("工具文件的原件编码或大小无效");
        bytes=Buffer.from(raw,"base64");if(bytes.toString("base64")!==raw)throw Error("工具文件的原件编码无效");
      }else bytes=Buffer.from(resource.text,"utf8");
      if(!bytes.length||bytes.length>MAX_BYTES)throw Error("工具单个文件原件须在10 MiB以内");
      const name=fileName(resource,contentIndex),extension=name.toLowerCase().split(".").at(-1);
      const mime=typeof resource.mimeType==="string"&&resource.mimeType.length<=200&&/^[a-zA-Z0-9!#$&^_.+-]+\/[a-zA-Z0-9!#$&^_.+-]+$/.test(resource.mimeType)?resource.mimeType:typeof resource.text==="string"?"text/plain":"application/octet-stream";
      let kind="file";
      if(OFFICE_MIME[extension]||extension==="pdf"||TEXT_EXTENSIONS.has(extension))kind=fileKind(name,bytes);
      const requiredMime=OFFICE_MIME[kind]??(kind==="pdf"?"application/pdf":null);
      if(requiredMime&&mime!==requiredMime)throw Error("工具文件名称与声明格式不一致，原结果保留");
      files.push({name,mime,kind,bytes,source:{connection:result.connection,tool:result.tool,callId:value.callId,contentIndex}});
    }catch(error){warnings.push(error.message);}
  }
  return{files,warnings:[...new Set(warnings)].slice(0,16)};
}
function createOutputFileStore(home){
  const directory=path.join(home,"rea-chat-output-files-v1");
  function privateDirectory(create=false){
    if(create)fs.mkdirSync(directory,{recursive:true,mode:0o700});
    const s=fs.lstatSync(directory);if(!s.isDirectory()||s.isSymbolicLink()||process.getuid?.()!=null&&s.uid!==process.getuid()||(s.mode&0o077)!==0)throw Error("回复文件存储暂不可用");
  }
  function save(value,{threadId,messageId,requestId,previous=[]}){
    if(![threadId,messageId,requestId].every(uuid)||!validLabel(value?.callId))throw Error("回复文件没有当前回合归属");
    const {files,warnings}=resultResources(value),records=[...previous];let total=records.reduce((n,r)=>n+r.bytes,0);
    for(const file of files){
      const sha256=sha(file.bytes);
      const old=records.find(r=>r.source?.callId===file.source.callId&&r.source.contentIndex===file.source.contentIndex);
      if(old){if(old.sha256!==sha256)warnings.push("同一工具文件结果已变化，保留此前收到的原件。");continue;}
      if(records.length>=MAX_FILES||total+file.bytes.length>MAX_TOTAL){warnings.push("回复文件原件超过8个或20 MiB总量，部分结果未保存。");continue;}
      privateDirectory(true);const id=randomUUID(),filename=path.join(directory,id+".original");
      fs.writeFileSync(filename,file.bytes,{mode:0o600,flag:"wx"});
      records.push({id,name:file.name,mime:file.mime,kind:file.kind,bytes:file.bytes.length,sha256,
        threadId,localMessageId:messageId,requestId,source:file.source,receivedAt:Date.now()});total+=file.bytes.length;
    }
    return{records,warnings:[...new Set(warnings)].slice(0,16)};
  }
  function read(file,{threadId,messageId,requestId}){
    if(!uuid(file?.id)||file.threadId!==threadId||file.localMessageId!==messageId||file.requestId!==requestId
      ||!Number.isSafeInteger(file.bytes)||file.bytes<1||file.bytes>MAX_BYTES)throw Error("文件原件不属于当前回复");
    privateDirectory();const filename=path.join(directory,file.id+".original"),fd=fs.openSync(filename,fs.constants.O_RDONLY|fs.constants.O_NOFOLLOW);
    try{
      const before=fs.fstatSync(fd);if(!before.isFile()||before.size!==file.bytes||process.getuid?.()!=null&&before.uid!==process.getuid()||(before.mode&0o077)!==0)throw Error("回复原件不可读取");
      const bytes=fs.readFileSync(fd),after=fs.fstatSync(fd);
      if(before.ino!==after.ino||before.dev!==after.dev||before.mtimeMs!==after.mtimeMs||bytes.length!==file.bytes||sha(bytes)!==file.sha256)throw Error("回复文件原件校验失败");
      return{...file,dataUrl:`data:${file.mime};base64,${bytes.toString("base64")}`};
    }finally{fs.closeSync(fd);}
  }
  // Original markdown media (oes) needs a real path with the file's own name
  // and extension. Hard-link the verified original under media/<id>/<name>.
  function mediaPath(file,owner){
    read(file,owner);
    const name=fileName({name:file.name},0),folder=path.join(directory,"media",file.id),target=path.join(folder,name);
    fs.mkdirSync(folder,{recursive:true,mode:0o700});
    const existing=fs.lstatSync(target,{throwIfNoEntry:false});
    if(existing&&(!existing.isFile()||existing.isSymbolicLink()||existing.size!==file.bytes))fs.rmSync(target,{force:true});
    if(!fs.existsSync(target)){try{fs.linkSync(path.join(directory,file.id+".original"),target);}catch{fs.copyFileSync(path.join(directory,file.id+".original"),target);fs.chmodSync(target,0o600);}}
    return target;
  }
  // An image downloaded from a URL that read_webpage actually returned (see
  // rea-chat-reply-images.cjs). Same private store, verification and media path.
  function saveWebImage({bytes,mime,url},{threadId,messageId,requestId,previous=[]}){
    if(![threadId,messageId,requestId].every(uuid))throw Error("回复文件没有当前回合归属");
    if(!Buffer.isBuffer(bytes)||!bytes.length||bytes.length>MAX_BYTES)throw Error("网页图片原件大小无效");
    const ext={"image/png":"png","image/jpeg":"jpg","image/webp":"webp","image/gif":"gif"}[mime];
    if(!ext||typeof url!=="string"||!/^https?:\/\//.test(url)||url.length>2048)throw Error("网页图片格式或来源无效");
    const sha256=sha(bytes),existing=previous.find(r=>r.sha256===sha256&&r.source?.kind==="web-image");
    if(existing)return existing;
    let base="";try{base=decodeURIComponent(new URL(url).pathname.split("/").filter(Boolean).at(-1)??"").replace(/\.[A-Za-z0-9]+$/,"");}catch{}
    base=base.replace(/[\x00-\x1f\x7f/\\"'()\[\]<>]/g,"").trim().slice(0,80)||"image";
    const used=new Set(previous.map(r=>r.name));let name=base+"."+ext;for(let n=2;used.has(name);n++)name=base+"-"+n+"."+ext;
    privateDirectory(true);const id=randomUUID();
    fs.writeFileSync(path.join(directory,id+".original"),bytes,{mode:0o600,flag:"wx"});
    return{id,name,mime,kind:"image",bytes:bytes.length,sha256,threadId,localMessageId:messageId,requestId,source:{kind:"web-image",url,tool:"read_webpage"},receivedAt:Date.now()};
  }
  return{save,read,mediaPath,saveWebImage};
}
function validateOutputFileSource(file,message,threadId){
  if(!uuid(file?.id)||file.threadId!==threadId||file.localMessageId!==message?.id||file.requestId!==message.requestId)throw Error("原回复文件归属无法核对");
  if(file.source?.kind==="web-image"){
    const read=(message.research??[]).some(row=>row?.tool==="read_webpage"&&row.isError!==true&&(row.result?.images??[]).some(image=>image?.url===file.source.url));
    if(!read)throw Error("原回复图片没有对应的网页读取记录，新分支未创建");
    return;
  }
  const matched=(message.research??[]).some(row=>{
    const result=row.result;
    if(result?.connection!==file.source?.connection||result.tool!==file.source.tool)return false;
    const resources=resultResources({callId:file.source.callId,result});
    const raw=resources.files.find(item=>item.source.contentIndex===file.source.contentIndex);
    return raw&&sha(raw.bytes)===file.sha256&&raw.bytes.length===file.bytes&&raw.mime===file.mime&&raw.name===file.name;
  });
  if(!matched)throw Error("原回复文件没有对应工具原件，新分支未创建");
}
module.exports={MAX_FILES,MAX_BYTES,MAX_TOTAL,resultResources,createOutputFileStore,validateOutputFileSource};
