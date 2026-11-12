"use strict";
const {createHash}=require("node:crypto"),{configurationIdentity,ANTHROPIC_COMPACTION_BETA:BETA}=require("./rea-chat-anthropic-canonical.cjs");
const object=value=>value!=null&&typeof value==="object"&&!Array.isArray(value),clone=value=>JSON.parse(JSON.stringify(value));
const sha=value=>createHash("sha256").update(JSON.stringify(value)).digest("hex"),digest=value=>typeof value==="string"&&/^[0-9a-f]{64}$/.test(value);
const fail=(code,message)=>{throw Object.assign(Error(message),{code});};
function compactionCapability({entry,settings,key,responseHash,observedAt,sourceBinding}){
 if(!object(entry)||entry.id!==settings?.model||entry.capabilities?.compaction?.supported!==true||entry.capabilities.compaction.summarize?.supported!==true||!digest(responseHash)||!Number.isSafeInteger(observedAt)||observedAt<1||observedAt>Date.now()||sourceBinding?.wireApi!=="anthropic-messages"||sourceBinding.baseUrl!==settings.baseUrl||sourceBinding.beta!==BETA)fail("ANTHROPIC_COMPACTION_CAPABILITY","模型目录没有确认当前服务及模型的按需压缩能力");
 return{version:1,kind:"models-api",protocol:"anthropic-on-demand",beta:BETA,model:entry.id,configIdentity:configurationIdentity(settings,key),responseHash,observedAt,supported:true,summarizeSupported:true};
}
function checkCapability(value,settings,key){if(!object(value)||value.version!==1||value.kind!=="models-api"||value.protocol!=="anthropic-on-demand"||value.beta!==BETA||value.model!==settings.model||value.configIdentity!==configurationIdentity(settings,key)||value.supported!==true||value.summarizeSupported!==true||!digest(value.responseHash)||!Number.isSafeInteger(value.observedAt)||value.observedAt<1||value.observedAt>Date.now())fail("ANTHROPIC_COMPACTION_CAPABILITY","当前模型没有已核对的Anthropic按需压缩目录见证");return clone(value);}
function signedOutput(response,settings){
 if(!object(response)||response.role!=="assistant"||response.model!==settings.model||response.stop_reason!=="compaction"||!Array.isArray(response.content)||response.content.length!==1)fail("ANTHROPIC_COMPACTION_INCOMPLETE","Anthropic没有确认完整的签名压缩终态，原上下文保留");
 const block=response.content[0];if(!object(block)||block.type!=="compaction"||typeof block.content!=="string"||!block.content.trim()||typeof block.signature!=="string"||!block.signature||block.content.includes("\0")||block.signature.includes("\0")||Buffer.byteLength(JSON.stringify(block))>16*1024*1024)fail("ANTHROPIC_COMPACTION_INCOMPLETE","Anthropic签名压缩内容不完整，原上下文保留");
 return{role:"assistant",content:clone(response.content)};
}
function compactionUsage(value){if(!object(value)||!Array.isArray(value.iterations))return null;const iterations=value.iterations.slice(0,64).filter(row=>object(row)&&["compaction","message"].includes(row.type)).map(row=>{const item={type:row.type};for(const field of["input_tokens","output_tokens","cache_read_input_tokens","cache_creation_input_tokens"])if(Number.isSafeInteger(row[field])&&row[field]>=0)item[field]=row[field];return item;});return iterations.length?{iterations,representationComplete:iterations.length===value.iterations.length}:null;}
function createSignedAnthropicCompaction({canonicalStore,fetchImpl=fetch}){
 if(typeof canonicalStore?.readForCompaction!=="function"||typeof canonicalStore.saveSignedCompaction!=="function")fail("ANTHROPIC_COMPACTION_STORE","Anthropic完整上下文保存尚未接入");
 const attempts=new Map();
 async function compact({witness,owner,settings,key,assertCurrent,assertCapability,signal,maxTokens=4096}){
  if(typeof assertCurrent!=="function"||typeof assertCapability!=="function"||!signal||typeof signal.addEventListener!=="function"||!Number.isSafeInteger(maxTokens)||maxTokens<1024||maxTokens>32768)fail("ANTHROPIC_COMPACTION_OWNER","Anthropic压缩缺少当前回合、能力或停止合同");
  const check=()=>{if(signal.aborted)throw signal.reason??Error("Anthropic压缩已停止");assertCurrent();return checkCapability(assertCapability(),settings,key);};
  const capability=check(),original=canonicalStore.readForCompaction({witness,threadId:owner?.threadId,settings,key,assertCurrent:()=>{check();}}),attemptKey=sha({id:original.id,owner,configIdentity:original.configIdentity});
  if(attempts.has(attemptKey))fail("ANTHROPIC_COMPACTION_DUPLICATE","这次Anthropic压缩已经提交，请读取同一操作状态");
  const attempt={status:"in_progress",startedAt:Date.now()};attempts.set(attemptKey,attempt);
  const controller=new AbortController(),abort=()=>controller.abort(signal.reason??Error("Anthropic压缩已停止"));signal.addEventListener("abort",abort,{once:true});if(signal.aborted)abort();const timer=setTimeout(()=>controller.abort(Error("Anthropic签名压缩超时")),180000);timer.unref?.();
  try{
   check();const body={model:settings.model,max_tokens:maxTokens,messages:clone(original.canonicalMessages),...(original.system!==null?{system:clone(original.system)}:{}),...(original.tools?.length?{tools:clone(original.tools)}:{}),compaction:{type:"summarize"}};
   const response=await fetchImpl(settings.baseUrl.replace(/\/+$/,"" )+"/messages",{method:"POST",redirect:"error",signal:controller.signal,headers:{"content-type":"application/json",accept:"application/json","anthropic-version":"2023-06-01","anthropic-beta":BETA,...(key?{"x-api-key":key}:{})},body:JSON.stringify(body)});
   if(!response.ok)fail("ANTHROPIC_COMPACTION_HTTP",await require("./rea-chat-model-errors.cjs").readModelError(response,{key,baseUrl:settings.baseUrl}));
   if(!response.headers.get("content-type")?.toLowerCase().includes("json"))fail("ANTHROPIC_COMPACTION_RESPONSE","Anthropic压缩服务没有返回完整JSON");
   const raw=await require("./rea-chat-tools.cjs").responseText(response,16*1024*1024);let result;try{result=JSON.parse(raw);}catch{fail("ANTHROPIC_COMPACTION_RESPONSE","Anthropic压缩服务没有返回可解析的完整结果，原上下文保留");}const output=signedOutput(result,settings);if(controller.signal.aborted)throw controller.signal.reason;
   const nowCapability=check();if(JSON.stringify(nowCapability)!==JSON.stringify(capability))fail("ANTHROPIC_COMPACTION_CAPABILITY","压缩期间模型能力目录已变化，原上下文保留");
   const current=canonicalStore.readForCompaction({witness,threadId:owner.threadId,settings,key,assertCurrent:()=>{check();}});if(current.canonicalHash!==original.canonicalHash||current.sourceHash!==original.sourceHash||current.systemToolsHash!==original.systemToolsHash)fail("ANTHROPIC_COMPACTION_PREFIX","压缩期间原上下文见证已变化，结果未采用");
   const descriptor=canonicalStore.saveSignedCompaction({original,owner,output,assertCurrent:()=>{check();if(controller.signal.aborted)throw controller.signal.reason;}});attempt.status="complete";attempt.completedAt=Date.now();return{version:1,status:"complete",descriptor,usage:compactionUsage(result.usage),capability:{beta:BETA,model:capability.model,observedAt:capability.observedAt,responseHash:capability.responseHash},requestedModel:settings.model,resolvedModel:result.model};
  }catch(error){attempt.status=signal.aborted||controller.signal.aborted?"interrupted":"error";attempt.completedAt=Date.now();throw error;}finally{clearTimeout(timer);signal.removeEventListener("abort",abort);controller.abort();key="";}
 }
 return Object.freeze({compact});
}
module.exports={createSignedAnthropicCompaction,compactionCapability,ANTHROPIC_COMPACTION_BETA:BETA};
