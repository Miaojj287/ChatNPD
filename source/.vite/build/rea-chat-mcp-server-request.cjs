"use strict";
const validId=id=>typeof id==='string'&&id.length<=512&&!id.includes('\0')||Number.isSafeInteger(id);
async function serverRequestResponse(message,context,onRequest,protocolVersion,{samplingSupported=false}={}){
 const id=validId(message?.id)?message.id:null;
 if(id===null)return{jsonrpc:'2.0',id:null,error:{code:-32600,message:'Invalid server request'}};
 if(message.method==='sampling/createMessage'){
  if(message.jsonrpc!=='2.0'||samplingSupported!==true||protocolVersion!=='2025-11-25'||typeof onRequest!=='function'||!context?.budget||context.allowMcpSampling!==true)
   return{jsonrpc:'2.0',id,error:{code:-32601,message:'Sampling is not available in this operation'}};
  try{
   const budget=context.budget,assertSamplingCurrent=()=>{if(context.assertCurrent()===false||context.budget!==budget||context.allowMcpSampling!==true)throw Error('Sampling permission changed');};
   assertSamplingCurrent();const schema=require('./rea-chat-mcp-sampling-schema.cjs');
   const params=schema.validateSamplingRequest(message.params);assertSamplingCurrent();
   const result=await onRequest({...message,params},{...context,assertCurrent:assertSamplingCurrent});assertSamplingCurrent();
   return{jsonrpc:'2.0',id,result:schema.validateSamplingResult(result)};
  }catch(cause){const declined=cause?.code==='MCP_SAMPLING_DECLINED',canceled=cause?.code==='MCP_SAMPLING_CANCELED';
   return{jsonrpc:'2.0',id,error:{code:declined||canceled?-32000:-32602,message:declined?'Sampling was declined':canceled?'Sampling was canceled':'Sampling is unavailable or not supported'}};
  }
 }
 if(message.method!=='elicitation/create'||typeof onRequest!=='function'||!context?.budget||!['2025-06-18','2025-11-25'].includes(protocolVersion))
  return{jsonrpc:'2.0',id,error:{code:-32601,message:'This client cannot answer this server request in the current operation'}};
 if(message.params?.mode==='url'&&protocolVersion!=='2025-11-25')return{jsonrpc:'2.0',id,error:{code:-32601,message:'URL elicitation is not available in this negotiated protocol'}};
 try{
  context.assertCurrent();const result=await onRequest(message,context);context.assertCurrent();
  if(!['accept','decline','cancel'].includes(result?.action))throw Error('Invalid elicitation response');
  return{jsonrpc:'2.0',id,result:{action:result.action,...(result.action==='accept'?{content:result.content}:{})}};
 }catch{return{jsonrpc:'2.0',id,error:{code:-32602,message:'The input request is unavailable or not supported'}};}
}
module.exports={validId,serverRequestResponse};
