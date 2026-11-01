import {AHn as originalMessageInput,NHn as initializeMessageInput} from "./app-initial-feb30b196d11.js";

export async function prepareWorkChannelMessage(request,context,current){
  const original={prompt:request.text,addedFiles:[],ideContext:null,imageAttachments:[],fileAttachments:[],workspaceRoots:context.cwd?[context.cwd]:[],collaborationMode:context.latestCollaborationMode,commentAttachments:[]};
  if(!request.attachmentTicket)return {messageContext:original,input:[{type:"text",text:request.text,text_elements:[]}],attachments:[],responseItems:[]};
  current();const result=await window.electronBridge.reaMessageChannels.request({type:"read-work-attachments",ticket:request.attachmentTicket});current();
  if(result.sessionId!==request.sessionId||result.clientMessageId!==request.clientMessageId||!Array.isArray(result.rows)||!result.rows.length||result.rows.length>8)throw Error("工作会话频道附件归属无效");
  original.imageAttachments=result.rows.filter(row=>row.kind==="image").map(row=>({id:"channel:"+row.id,src:row.src,localPath:row.path,filename:row.name}));
  original.fileAttachments=result.rows.filter(row=>row.kind!=="image").map(row=>({label:row.name,path:row.path,fsPath:row.fsPath}));
  initializeMessageInput();const prepared=originalMessageInput({context:original,isRemoteHost:false});
  return {...prepared,messageContext:original};
}
export async function verifyWorkChannelMessage(request,current){
  current();if(request.attachmentTicket){const result=await window.electronBridge.reaMessageChannels.request({type:"verify-work-attachments",ticket:request.attachmentTicket});current();if(result!==true)throw Error("工作会话附件原件已变化，消息未提交");}
}
