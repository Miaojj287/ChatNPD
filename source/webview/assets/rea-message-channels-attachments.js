export async function readChannelMessageAttachments(request,current){
  if(!request.attachmentTicket)return {images:[],files:[],records:[]};
  current();const result=await window.electronBridge.reaMessageChannels.request({type:"read-attachments",ticket:request.attachmentTicket});current();
  if(result.sessionId!==request.sessionId||result.clientMessageId!==request.clientMessageId||!Array.isArray(result.rows)||result.rows.length>8)throw Error("频道附件消息归属无效");
  const originals=[];
  for(const row of result.rows){
    const bytes=Uint8Array.from(atob(row.data),char=>char.charCodeAt(0));
    const digest=[...new Uint8Array(await crypto.subtle.digest("SHA-256",bytes))].map(x=>x.toString(16).padStart(2,"0")).join("");current();
    if(bytes.length!==row.bytes||digest!==row.sha256)throw Error("频道附件原件校验失败");
    originals.push({row,file:new File([bytes],row.name,{type:row.kind==="image"?row.mime:"application/octet-stream"})});
  }
  const images=originals.filter(item=>item.row.kind==="image"),files=originals.filter(item=>item.row.kind!=="image");
  const {readChatImages}=await import("./rea-chat-modes-images.js"),{readChatFiles}=await import("./rea-chat-modes-files.js");current();
  const parsedImages=await readChatImages(images.map(item=>item.file));current();
  const parsedFiles=await readChatFiles(files.map(item=>item.file));current();
  return {images:parsedImages.map((value,index)=>({...value,id:images[index].row.id})),files:parsedFiles.map((value,index)=>({...value,id:files[index].row.id})),
    records:result.rows.map(({id,name,sha256,bytes})=>({id,name,sha256,bytes}))};
}
export function savedChannelAttachmentsMatch(user,records){
  const saved=[...(user.images??[]),...(user.files??[])];
  return saved.length===records.length&&records.every(row=>saved.some(file=>file.id===row.id&&file.sha256===row.sha256&&file.name===row.name&&file.bytes===row.bytes));
}
