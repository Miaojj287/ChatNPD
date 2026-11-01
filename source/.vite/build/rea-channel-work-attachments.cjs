"use strict";
const fs=require("node:fs"),path=require("node:path"),crypto=require("node:crypto");
const {pathToFileURL}=require("node:url");
const uuid=value=>typeof value==="string"&&/^[a-f0-9]{8}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{12}$/.test(value);
const hash=value=>crypto.createHash("sha256").update(value).digest("hex");
const invalid=()=>Object.assign(Error("工作会话的频道附件原件不可用，消息未提交"),{code:"work_attachment_invalid",status:400});
function secureDirectory(directory){
  fs.mkdirSync(directory,{mode:0o700});const stat=fs.lstatSync(directory);
  if(!stat.isDirectory()||stat.isSymbolicLink()||stat.uid!==process.getuid()||stat.mode&0o077)throw invalid();
}
function ensureDirectory(directory){try{secureDirectory(directory);}catch(error){if(error.code!=="EEXIST")throw error;const stat=fs.lstatSync(directory);if(!stat.isDirectory()||stat.isSymbolicLink()||stat.uid!==process.getuid()||stat.mode&0o077)throw invalid();}}
function verifyWorkChannelOriginals(rows){
  for(const row of rows){const fd=fs.openSync(row.path,fs.constants.O_RDONLY|fs.constants.O_NOFOLLOW);try{const stat=fs.fstatSync(fd);if(!stat.isFile()||stat.uid!==process.getuid()||stat.mode&0o077||stat.size!==row.bytes||hash(fs.readFileSync(fd))!==row.sha256)throw invalid();}finally{fs.closeSync(fd);}}
  return true;
}
function materializeWorkChannelOriginals({directory,sessionId,ticket,rows}){
  if(!path.isAbsolute(directory)||!uuid(sessionId)||!uuid(ticket)||!rows.length||rows.length>8)throw invalid();
  const root=path.join(directory,"work-originals-v1");ensureDirectory(root);const threadRoot=path.join(root,sessionId);ensureDirectory(threadRoot);
  const target=path.join(threadRoot,ticket);secureDirectory(target);const originals=[],createdPaths=[];
  try{
    for(const row of rows){if(!uuid(row.id)||typeof row.name!=="string"||/[\r\n\0/\\]/.test(row.name)||!Buffer.isBuffer(row.content)||row.content.length!==row.bytes||hash(row.content)!==row.sha256)throw invalid();
      const filename=path.join(target,row.id+path.extname(row.name).slice(0,16));createdPaths.push(filename);fs.writeFileSync(filename,row.content,{flag:"wx",mode:0o600});originals.push({id:row.id,name:row.name,path:filename,fsPath:filename,kind:row.kind,mime:row.mime,bytes:row.bytes,sha256:row.sha256,...row.kind==="image"?{src:pathToFileURL(filename).href}: {}});
    }
    verifyWorkChannelOriginals(originals);const manifest=path.join(target,"originals.json");createdPaths.push(manifest);fs.writeFileSync(manifest,JSON.stringify({version:1,sessionId,ticket,originals}),{flag:"wx",mode:0o600});return originals;
  }catch(error){for(const filename of createdPaths)try{fs.unlinkSync(filename);}catch{}try{fs.rmdirSync(target);}catch{}throw error;}
}
module.exports={materializeWorkChannelOriginals,verifyWorkChannelOriginals};
