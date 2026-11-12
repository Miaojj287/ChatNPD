"use strict";
// Finite text sampling compatibility; this module performs no I/O.
const {createHash}=require("node:crypto");
const MAX_INPUT_BYTES=12000,MAX_OUTPUT_BYTES=16000,MAX_MESSAGES=16,MAX_EFFECTIVE_TOKENS=2048;
const object=v=>v!==null&&typeof v==="object"&&!Array.isArray(v);
const error=(code,message)=>Object.assign(Error(message),{code,definitelyNotSubmitted:true,samplingDefinitelyNotSubmitted:true});
function plain(value,maxBytes){
 let nodes=0;
 const copy=(v,depth)=>{
  if(++nodes>1024||depth>12)throw error("MCP_SAMPLING_LIMIT","采样内容超过本次文本处理范围");
  if(v===null||typeof v==="boolean"||typeof v==="string")return v;
  if(typeof v==="number"&&Number.isFinite(v)&&!Object.is(v,-0))return v;
  if(!v||typeof v!=="object"||!Array.isArray(v)&&![Object.prototype,null].includes(Object.getPrototypeOf(v)))throw error("MCP_SAMPLING_UNSUPPORTED","采样内容必须是普通JSON");
  if(Array.isArray(v)){if(v.length>1024)throw error("MCP_SAMPLING_LIMIT","采样数组超过本次范围");for(let i=0;i<v.length;i++){const d=Object.getOwnPropertyDescriptor(v,String(i));if(!d||!Object.hasOwn(d,"value"))throw error("MCP_SAMPLING_UNSUPPORTED","采样数组不能含空项或可执行属性");}if(Object.keys(v).some(k=>!/^0$|^[1-9][0-9]*$/.test(k)||Number(k)>=v.length))throw error("MCP_SAMPLING_UNSUPPORTED","采样数组不能包含扩展字段");}
  const out=Array.isArray(v)?[]:Object.create(null);
  for(const key of Object.keys(v)){const d=Object.getOwnPropertyDescriptor(v,key);if(!d||!Object.hasOwn(d,"value"))throw error("MCP_SAMPLING_UNSUPPORTED","采样内容不能含可执行属性");out[key]=copy(d.value,depth+1)}
  if(Array.isArray(v)&&out.length!==v.length)throw error("MCP_SAMPLING_UNSUPPORTED","采样数组包含空项");return out;
 };
 const out=copy(value,0);if(Buffer.byteLength(JSON.stringify(out))>maxBytes)throw error("MCP_SAMPLING_LIMIT","采样内容超过可完整审阅的大小范围");return out;
}
const validText=v=>typeof v==="string"&&!v.includes("\0")&&(typeof v.isWellFormed!=="function"||v.isWellFormed());
function textBlock(v){if(!object(v)||Object.keys(v).some(k=>!["type","text"].includes(k))||v.type!=="text"||!validText(v.text))throw error("MCP_SAMPLING_UNSUPPORTED","当前采样仅支持完整纯文本，不执行工具或媒体");return v;}
function validateSamplingRequest(raw){
 const p=plain(raw,MAX_INPUT_BYTES);if(!object(p)||Object.keys(p).some(k=>!["messages","maxTokens","systemPrompt","modelPreferences","includeContext","temperature","stopSequences","metadata","_meta"].includes(k)))throw error("MCP_SAMPLING_UNSUPPORTED","采样包含本机尚未支持的字段");
 if(!Array.isArray(p.messages)||!p.messages.length||p.messages.length>MAX_MESSAGES||!Number.isSafeInteger(p.maxTokens)||p.maxTokens<1)throw error("MCP_SAMPLING_UNSUPPORTED","采样消息或输出限额无效");
 for(const m of p.messages){if(!object(m)||Object.keys(m).some(k=>!["role","content"].includes(k))||!["user","assistant"].includes(m.role))throw error("MCP_SAMPLING_UNSUPPORTED","采样消息角色不受支持");if(Array.isArray(m.content)){if(!m.content.length||m.content.length>8)throw error("MCP_SAMPLING_UNSUPPORTED","采样文本块数量无效");m.content.forEach(textBlock)}else textBlock(m.content)}
 if(p.systemPrompt!==undefined&&!validText(p.systemPrompt))throw error("MCP_SAMPLING_UNSUPPORTED","采样系统文字无效");
 if(p.includeContext!==undefined&&p.includeContext!=="none")throw error("MCP_SAMPLING_UNSUPPORTED","采样不继承聊天、文件或其它插件上下文");
 for(const k of ["metadata","_meta"]){if(p[k]!==undefined&&(!object(p[k])||Object.keys(p[k]).length))throw error("MCP_SAMPLING_UNSUPPORTED","采样扩展元数据尚未有实际处理合同");}
 if(p.temperature!==undefined||p.stopSequences!==undefined)throw error("MCP_SAMPLING_UNSUPPORTED","当前有限采样尚未接入温度或停止序列参数");
 if(p.modelPreferences!==undefined){const prefs=p.modelPreferences;if(!object(prefs)||Object.keys(prefs).some(k=>!["hints","costPriority","speedPriority","intelligencePriority"].includes(k)))throw error("MCP_SAMPLING_UNSUPPORTED","采样模型偏好格式无效");for(const k of ["costPriority","speedPriority","intelligencePriority"])if(prefs[k]!==undefined&&(typeof prefs[k]!=="number"||prefs[k]<0||prefs[k]>1))throw error("MCP_SAMPLING_UNSUPPORTED","采样偏好值无效");if(prefs.hints!==undefined&&(!Array.isArray(prefs.hints)||prefs.hints.length>16||prefs.hints.some(h=>!object(h)||Object.keys(h).some(k=>k!=="name")||h.name!==undefined&&(!validText(h.name)||h.name.length>120))))throw error("MCP_SAMPLING_UNSUPPORTED","采样模型提示无效");}
 return p;
}
function validateSamplingResult(raw){const r=plain(raw,MAX_OUTPUT_BYTES);if(!object(r)||Object.keys(r).some(k=>!["role","content","model","stopReason"].includes(k))||r.role!=="assistant"||!validText(r.model)||!r.model||r.model.length>200||!["endTurn","maxTokens","stopSequence"].includes(r.stopReason))throw error("MCP_SAMPLING_UNSUPPORTED","采样结果没有明确的模型与完成状态");textBlock(r.content);if(!r.content.text.length)throw error("MCP_SAMPLING_UNSUPPORTED","采样没有可审阅的文本结果");return r;}
const samplingDigest=v=>createHash("sha256").update(JSON.stringify(v)).digest("hex");
module.exports={validateSamplingRequest,validateSamplingResult,samplingDigest,MAX_INPUT_BYTES,MAX_OUTPUT_BYTES,MAX_MESSAGES,MAX_EFFECTIVE_TOKENS};
