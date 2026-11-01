/** Output references from the exact original Work turn; no file or URL reads. */
const MAX_OUTPUTS=32,MAX_REFERENCES=32,MAX_PAYLOAD_BYTES=24*1024*1024,MAX_SINGLE_BYTES=16*1024*1024;
const record=value=>value!==null&&typeof value==="object"&&!Array.isArray(value);
const identifier=value=>typeof value==="string"&&value.length>0&&value.length<=256&&!/[\x00-\x1f\x7f]/.test(value);
const shortText=value=>typeof value==="string"&&value.trim()&&value.length<=500?value:undefined;
const mime=value=>typeof value==="string"&&value.length<=200&&/^[a-z0-9!#$&^_.+-]+\/[a-z0-9!#$&^_.+-]+$/i.test(value)?value:undefined;
const absolutePath=value=>typeof value==="string"&&value.startsWith("/")&&!value.startsWith("//")&&value.length<=4096&&!/[\x00-\x1f\x7f]/.test(value)?value:null;
const error=(code,message)=>Object.assign(Error(message),{code});
const base64Bytes=value=>typeof value==="string"&&value.length>0&&value.length<=Math.ceil(MAX_SINGLE_BYTES/3)*4&&value.length%4===0&&/^[A-Za-z0-9+/]+={0,2}$/.test(value)?value.length/4*3-(value.endsWith("==")?2:value.endsWith("=")?1:0):null;

function sourceFor(request,item,extra={}){
 return {mode:"work",sessionId:request.sessionId,turnId:request.turnId,clientMessageId:request.clientMessageId,itemId:item.id,...extra};
}
function imageValue(value){
 if(typeof value!=="string")return null;
 const src=value.trim(),path=absolutePath(src);
 if(path)return {absolutePath:path};
 const match=/^data:(image\/[a-z0-9!#$&^_.+-]+);base64,([A-Za-z0-9+/=]+)$/i.exec(src);
 if(match)return {base64:match[2],mimeType:match[1]};
 const sediment=/^sediment:\/\/([^\s/?#]+)$/.exec(src);
 if(sediment&&identifier(sediment[1]))return {reference:{kind:"sediment",fileId:sediment[1]}};
 // Original Pen/Len treats the imageGeneration.result base64 form as PNG.
 if(base64Bytes(src)!==null)return {base64:src,mimeType:"image/png"};
 return null;
}
function artifactReference(item,source){
 if(item.server!=="artifact_session"||item.tool!=="js")return null;
 const result=item.result?._meta?.["codex/artifactSession"],artifact=result?.artifact;
 if(!record(result)||result.schema!=="openai.artifact-session.result/v1"||result.ok!==true||!record(artifact)||!["presentation","spreadsheet","whiteboard"].includes(artifact.kind)||typeof artifact.ref!=="string"||!artifact.ref||artifact.ref.length>4096||/[\x00-\x1f\x7f]/.test(artifact.ref)||!Number.isSafeInteger(artifact.stateVersion)||artifact.stateVersion<0)return null;
 const external=artifact.externalTarget?.uri;
 if(artifact.kind==="whiteboard"&&(typeof external!=="string"||!external||external.length>4096))return null;
 return {kind:"artifact-session",source,artifactRef:artifact.ref,artifactKind:artifact.kind,stateVersion:artifact.stateVersion,...shortText(artifact.title)?{title:artifact.title}:{},...typeof external==="string"&&external&&external.length<=4096?{externalTarget:{uri:external}}:{}};
}

export function collectWorkTurnOutputs(turn,request){
 if(!identifier(request?.sessionId)||!identifier(request?.turnId)||!identifier(request?.clientMessageId))throw error("work_output_owner_missing","工作输出缺少对应频道消息标识。");
 if(!record(turn)||turn.turnId!==request.turnId||turn.params?.threadId!==request.sessionId||turn.params.clientUserMessageId!==request.clientMessageId)throw error("work_output_owner_mismatch","工作输出与对应频道消息、聊天或回合不一致。");
 if(turn.status!=="completed"||!Array.isArray(turn.items))throw error("work_output_not_complete","工作回合尚未完成，输出暂不能保存。");
 if(turn.itemsPagination?.hasLoadedOldest===false)throw error("work_output_history_incomplete","工作回合的完整结果尚未加载。");
 const mixedInput=turn.items.some(item=>item?.type==="steeringUserMessage"&&item.status!=="pending"&&(item.serverClientUserMessageId??item.clientUserMessageId??item.restoreMessage?.id)!==request.clientMessageId);
 if(mixedInput)throw error("work_output_input_changed","该工作回合收到其它追加消息，请在桌面查看输出。");
 const outputs=[],references=[],warnings=[];let usedBytes=0;
 const warn=(code,source)=>{if(warnings.length<32)warnings.push({code,source});};
 const add=value=>{
  if(outputs.length>=MAX_OUTPUTS){warn("work_output_count_limit",value.source);return;}
  let bytes;
  if(typeof value.base64==="string")bytes=base64Bytes(value.base64);
  else if(typeof value.text==="string")bytes=new TextEncoder().encode(value.text).byteLength;
  else if(value.absolutePath)bytes=0;
  if(bytes===null||bytes===undefined){warn("work_output_invalid_payload",value.source);return;}
  if(bytes>MAX_SINGLE_BYTES||usedBytes+bytes>MAX_PAYLOAD_BYTES){warn("work_output_size_limit",value.source);return;}
  outputs.push(value);usedBytes+=bytes;
 };
 const refer=value=>{if(references.length<MAX_REFERENCES)references.push(value);else warn("work_output_reference_limit",value.source);};
 for(const item of turn.items){
  if(!record(item)||!identifier(item.id))continue;
  if(item.type==="imageGeneration"){
   const source=sourceFor(request,item,{itemType:"imageGeneration"});
   if(item.status!=="completed"||item.failure!=null)continue;
   const saved=absolutePath(item.savedPath),raw=typeof item.fileId==="string"?`sediment://${item.fileId}`:item.result;
   const value=saved?{absolutePath:saved}:imageValue(raw);
   if(!value){warn("work_image_reference_unavailable",source);continue;}
   if(value.reference)refer({kind:"image",source,...value});
   else add({kind:"image",source,...value});
   continue;
  }
  if(item.type!=="mcpToolCall"||item.status!=="completed"||item.error!=null||!record(item.result)||item.result.isError===true)continue;
  const server=shortText(item.server),tool=shortText(item.tool);
  if(!server||!tool)continue;
  const source=sourceFor(request,item,{itemType:"mcpToolCall",server,tool});
  const artifact=artifactReference(item,source);if(artifact)refer(artifact);
  if(!Array.isArray(item.result.content))continue;
  for(let index=0;index<item.result.content.length;index++){
   const content=item.result.content[index];if(!record(content))continue;
   const contentSource={...source,contentIndex:index};
   if(content.type==="image"){
    const type=mime(content.mimeType);
    if(!type?.startsWith("image/")||typeof content.data!=="string"){warn("work_output_invalid_image",contentSource);continue;}
    add({kind:"image",source:contentSource,mimeType:type,base64:content.data});
   }else if(content.type==="resource"||content.type==="embedded_resource"){
    const resource=content.resource;if(!record(resource)||resource.uri?.startsWith("ui://"))continue;
    const type=mime(resource.mimeType),name=shortText(resource.name)??shortText(resource.title),uri=shortText(resource.uri);
    const fields={kind:type?.startsWith("image/")?"image":"file",source:{...contentSource,...uri?{resourceUri:uri}:{}},...type?{mimeType:type}:{},...name?{name}:{}};
    if(typeof resource.blob==="string")add({...fields,base64:resource.blob});
    else if(typeof resource.text==="string")add({...fields,kind:"file",text:resource.text,...type?{}:{mimeType:"text/plain"}});
   }else if(content.type==="resource_link"){
    // The URI is a reference; this module grants no network or filesystem read.
    const uri=typeof content.uri==="string"&&content.uri.length>0&&content.uri.length<=4096?content.uri:null;
    if(uri)refer({kind:"resource-link",source:contentSource,uri,...mime(content.mimeType)?{mimeType:content.mimeType}:{},...shortText(content.name)?{name:content.name}:{}});
    else warn("work_output_invalid_resource_link",contentSource);
   }
  }
 }
 return {outputs,references,warnings};
}

export async function readWorkChannelOutputs({manager,request,current=()=>{}}){
 current();
 if(typeof manager?.getTurnById!=="function")throw error("work_output_reader_unavailable","工作回合读取入口尚未就绪。");
 const turn=await manager.getTurnById(request.sessionId,request.turnId);current();
 return collectWorkTurnOutputs(turn,request);
}
