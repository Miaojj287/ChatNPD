"use strict";
// Read stored public metadata only. This policy never reads files, requests a
// credential, starts an upload or substitutes a different original file.
const MAX_BYTES=10*1024*1024;
const blocked=reason=>({available:false,reason});
function outputMetadataPolicy(kind,file){
 if(!file||!["image","file"].includes(file.kind)||!Number.isSafeInteger(file.bytes)||file.bytes<1||file.bytes>MAX_BYTES||typeof file.name!=="string"||!file.name.trim()||file.name.length>255||/[\\/:\x00-\x1f\x7f]/.test(file.name)||[".",".."].includes(file.name)||typeof file.mimeType!=="string"||file.mimeType.length>200||!/^[a-z0-9!#$&^_.+-]+\/[a-z0-9!#$&^_.+-]+$/i.test(file.mimeType))return blocked("此原件信息不符合回传要求，可以先保存到本机。");
 if(["qq","discord","slack"].includes(kind)&&file.name.trim()!==file.name)return blocked("平台不支持此原件文件名，可以先保存到本机。");
 if(kind==="qq"){
  if(file.bytes>5000000)return blocked("QQ直接上传最多5 MB；此原件可保存到本机，较大文件分片回传尚未接入。");
  if(file.kind==="image"&&!["image/png","image/jpeg"].includes(file.mimeType))return blocked("QQ图片回传支持PNG和JPEG；此原件可保存到本机。");
 }
 if(kind==="wecom"){
  if(file.bytes<5)return blocked("企业微信上传文件至少5字节；此原件可保存到本机。");
  if(Buffer.byteLength(file.name,"utf8")>256)return blocked("企业微信文件名最多256字节；此原件可保存到本机。");
 }
 return {available:true,reason:null};
}
module.exports={outputMetadataPolicy};
