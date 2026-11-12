"use strict";
const {createHash}=require("node:crypto");
const {configurationIdentity}=require("./rea-chat-anthropic-canonical.cjs");
const clone=value=>JSON.parse(JSON.stringify(value));
const digest=value=>createHash("sha256").update(JSON.stringify(value)).digest("hex");

// This adapter binds the private protocol log to the same running reply and
// public history prefix. Private content never enters the renderer DTO.
function createAnthropicTurn({canonicalStore,store,running,threadId,requestId,assistantId,sender,settings,key,signal,buildRequest,resolveModel,witness}){
 const task=running.get(threadId),initial=store.read(threadId),branchRevision=initial.replyVariants?.revision??0;
 const publicPrefix=thread=>{const end=thread.messages.findIndex(m=>m.id===assistantId&&m.requestId===requestId);if(end<0)throw Error("Anthropic原回复已离开当前分支");return buildRequest({...thread,messages:thread.messages.slice(0,end)},settings).body.messages;};
 const sourceHash=digest(publicPrefix(initial)),fingerprint=configurationIdentity(settings,key),selectedModel=digest(initial.messages.find(m=>m.id===assistantId)?.modelSelection??initial.modelSelection??null);
 let turn=null,requiredBeta=null;
 function assertCurrent(){
  if(signal.aborted)throw signal.reason??Error("Anthropic回复已停止");
  const current=store.read(threadId),reply=current.messages.find(m=>m.id===assistantId&&m.requestId===requestId);
  if(running.get(threadId)!==task||task?.controller?.signal!==signal||task?.sender!==sender||sender.isDestroyed?.()||current.archived||current.subAgent||(current.replyVariants?.revision??0)!==branchRevision||reply?.role!=="assistant"||reply.status!=="streaming"||digest(publicPrefix(current))!==sourceHash)throw Error("Anthropic当前回合或原上下文归属已变化");
  if(digest(reply.modelSelection??current.modelSelection??null)!==selectedModel)throw Error("Anthropic原回复的模型选择已变化");
  const model=resolveModel({...current,modelSelection:reply.modelSelection??current.modelSelection});
  if(configurationIdentity(model.settings,model.key)!==fingerprint)throw Error("Anthropic模型连接或配置已变化");
 }
 return Object.freeze({
  prepare({body}){
   assertCurrent();if(turn)throw Error("Anthropic完整上下文已准备");
   const sourceMessages=clone(body.messages),next=clone(body);let contextNote=null;
   if(witness?.kind==="canonical"){
    const original=canonicalStore.readForCompaction({witness,threadId,settings,key,assertCurrent});
    if(digest(next.tools??[])!==digest(original.tools??[]))throw Error("Anthropic完整上下文的工具声明已变化，请在原工具配置下压缩后再调整，或新建聊天");
    if(digest(next.system??null)!==digest(original.system)){
     contextNote=next.system??"";if(original.system===null)delete next.system;else next.system=clone(original.system);
    }
   }
   const prepared=canonicalStore.prepare({threadId,settings,key,body:next,sourceMessages,witness,assertCurrent});
   turn=canonicalStore.begin({prepared,owner:{threadId,requestId,messageId:assistantId,branchRevision},assertCurrent});requiredBeta=prepared.requiredBeta;
   const result=clone(prepared.body);
   if(contextNote)result.messages.push({role:"user",content:[{type:"text",text:"Current application request context follows. It applies to this new request; the signed earlier message prefix remains unchanged.\n\n"+contextNote}]});
   return{body:result,requiredBeta};
  },
  rebaseCompaction({body,roundIndex,originalWitness,compactionWitness,ownerCompactionRequestId}){
   assertCurrent();if(!turn)throw Error("Anthropic完整上下文尚未准备");
   const original=canonicalStore.readForCompaction({witness:originalWitness,threadId,settings,key,assertCurrent});
   const compacted=canonicalStore.readForCompaction({witness:compactionWitness,threadId,settings,key,assertCurrent});
   return turn.rebaseCompaction({body,roundIndex,original,compacted,ownerCompactionRequestId});
  },
  beforeRound({body,roundIndex}){assertCurrent();if(!turn)throw Error("Anthropic完整上下文尚未准备");return turn.beforeRound({body,roundIndex});},
  recordRound({body,round,roundIndex}){assertCurrent();turn.recordRound({body,round,roundIndex});},
  complete(thread){assertCurrent();if(!turn)return null;return turn.complete({sourceMessages:buildRequest(thread,settings).body.messages,throughMessageId:assistantId});},
  discard(){turn?.discard();},
 });
}
module.exports={createAnthropicTurn};
