"use strict";
const {configurationIdentity}=require("./rea-chat-anthropic-canonical.cjs"),{createSignedAnthropicCompaction}=require("./rea-chat-anthropic-compaction.cjs"),{createHash}=require("node:crypto");
const clone=value=>JSON.parse(JSON.stringify(value)),hash=value=>createHash("sha256").update(JSON.stringify(value)).digest("hex");
const fail=(code,message)=>{throw Object.assign(Error(message),{code});};
function createAnthropicLifecycle({canonicalStore,buildRequest,resolveCapability,fetchImpl}){
 if(typeof canonicalStore?.readForCompaction!=="function"||typeof buildRequest!=="function"||typeof resolveCapability!=="function")fail("ANTHROPIC_LIFECYCLE_MISSING","Anthropic完整上下文与能力目录尚未接入");
 const signed=createSignedAnthropicCompaction({canonicalStore,...(fetchImpl?{fetchImpl}:{})});
 function source(thread,settings){const messages=buildRequest(thread,settings).body.messages;if(!Array.isArray(messages))fail("ANTHROPIC_LIFECYCLE_SOURCE","Anthropic原请求消息无法核对");return messages;}
 function checkedWitness(thread,settings,key,witness){
  if(!witness||witness.threadId!==thread.id||witness.configIdentity!==configurationIdentity(settings,key))fail("ANTHROPIC_CANONICAL_MISSING","当前模型没有可核对的完整Anthropic上下文见证");
  const messages=source(thread,settings);if(!Number.isSafeInteger(witness.sourceItemsCount)||witness.sourceItemsCount<1||witness.sourceItemsCount>messages.length||hash(messages.slice(0,witness.sourceItemsCount))!==witness.sourceHash)fail("ANTHROPIC_CANONICAL_PREFIX","Anthropic原消息前缀已变化，压缩上下文未采用");
  canonicalStore.readForCompaction({witness,threadId:thread.id,settings,key,assertCurrent:()=>{}});return clone(witness);
 }
 function latestWitness(thread,settings,key){
  if(settings.wireApi!=="anthropic-messages")return null;const fingerprint=configurationIdentity(settings,key),candidates=[];
  for(const message of thread.messages??[]){const witness=message.anthropicCanonical;if(message.role!=="assistant"||message.status!=="complete"||witness?.kind!=="canonical"||witness.configIdentity!==fingerprint||witness.threadId!==thread.id||witness.messageId!==message.id||witness.requestId!==message.requestId||witness.throughMessageId!==message.id)continue;candidates.push(witness);}
  const active=(thread.contextCompactions??[]).findLast(row=>row.id===thread.activeCompactionId&&row.protocol==="anthropic-messages"&&row.status==="complete"),witness=active?.anthropicDescriptor;
  if(active?.version===1&&witness?.kind==="signed-compaction"&&witness.threadId===thread.id&&witness.requestId===active.requestId
   &&witness.messageId===(active.source==='automatic'?active.parentMessageId:active.throughMessageId)&&witness.configIdentity===fingerprint&&active.configIdentity===fingerprint
   &&witness.sourceHash===active.sourceHash&&witness.sourceItemsCount===active.sourceItemsCount&&witness.throughMessageId===active.throughMessageId
   &&witness.canonicalHash===active.outputHash&&thread.messages.some(message=>message.id===witness.throughMessageId&&message.role==='assistant'&&message.status==='complete'))candidates.push(witness);
  const selected=candidates.sort((a,b)=>a.sourceItemsCount-b.sourceItemsCount).at(-1);return selected?checkedWitness(thread,settings,key,selected):null;
 }
 function completedWitness(thread,settings,key){
  const last=thread.messages.at(-1);if(last?.role!=="assistant"||last.status!=="complete")fail("ANTHROPIC_CANONICAL_INCOMPLETE","请先完成当前Anthropic回复，再压缩完整上下文");const witness=latestWitness(thread,settings,key),messages=source(thread,settings);if(!witness||witness.throughMessageId!==last.id||witness.sourceItemsCount!==messages.length)fail("ANTHROPIC_CANONICAL_MISSING","最后成功回复没有完整Anthropic上下文见证，请在新的成功回合后再压缩");return witness;
 }
 function capability(thread){const value=resolveCapability(thread);if(!value)fail("ANTHROPIC_COMPACTION_CAPABILITY","当前服务模型目录尚未确认按需签名压缩能力，请先读取模型列表");return value;}
 function compact({thread,witness,owner,settings,key,signal,assertCurrent}){return signed.compact({witness,owner,settings,key,signal,assertCurrent,assertCapability:()=>capability(thread)});}
 function confirmedUsage(witness){const value=witness?.usageWitness,fields=["input_tokens","output_tokens","cache_read_input_tokens","cache_creation_input_tokens"];if(value?.kind!=="last-provider-round-with-cache"||fields.some(field=>!Number.isSafeInteger(value[field])||value[field]<0))return null;const observedTokens=fields.reduce((sum,field)=>sum+value[field],0);if(!Number.isSafeInteger(observedTokens)||observedTokens!==value.observedTokens)return null;return{...clone(value),observedTokens};}
 return Object.freeze({canonicalStore,configurationIdentity,source,checkedWitness,latestWitness,completedWitness,capability,compact,confirmedUsage});
}
module.exports={createAnthropicLifecycle};
