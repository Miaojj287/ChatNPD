"use strict";
const fs=require('node:fs'),path=require('node:path'),{createHash,randomUUID}=require('node:crypto');
const MAX_BYTES=16*1024*1024,sha=value=>createHash('sha256').update(value).digest('hex'),uuid=value=>typeof value==='string'&&/^[0-9a-f-]{36}$/i.test(value);
const identity=(settings,key)=>sha(JSON.stringify({baseUrl:settings.baseUrl,model:settings.model,wireApi:settings.wireApi,key:sha(key??'')}));
const clone=value=>JSON.parse(JSON.stringify(value)),digest=value=>sha(JSON.stringify(value));
const {keepRecentTurns,selectOlderCompletePrefix,validateWireCut}=require('./rea-chat-context-keep-recent.cjs');
function applyCompactedWindow(input,window){
 if(!window)return input;
 if(!Array.isArray(input)||!Number.isSafeInteger(window.sourceItemsCount)||window.sourceItemsCount<1||window.sourceItemsCount>input.length
  ||digest(input.slice(0,window.sourceItemsCount))!==window.sourceHash) return input;
 return[...clone(window.output),...input.slice(window.sourceItemsCount)];
}
function createChatCompaction({home,store,running,ipcMain,trusted,events,emit,hydrate,resolveModel,buildRequest,prepareThread=thread=>thread,hasPendingToolCall=()=>false,fetchImpl=fetch,anthropicLifecycle=null,anthropicCanonicalStore=null,resolveAnthropicCapability=null}){
 if(!anthropicLifecycle&&anthropicCanonicalStore)anthropicLifecycle=require('./rea-chat-anthropic-lifecycle.cjs').createAnthropicLifecycle({canonicalStore:anthropicCanonicalStore,buildRequest,resolveCapability:resolveAnthropicCapability,fetchImpl});
 const directory=path.join(home,'rea-chat-compaction-v1');
 function checkedEntry(file,kind){const s=fs.lstatSync(file);if(s.isSymbolicLink()||process.getuid?.()!=null&&s.uid!==process.getuid()||(s.mode&0o077)!==0||!(kind==='directory'?s.isDirectory():s.isFile()))throw Error('压缩上下文存储无法核对');return s;}
 function filename(id){if(!uuid(id))throw Error('压缩上下文标识无效');return path.join(directory,id+'.json');}
 function save(value){fs.mkdirSync(directory,{recursive:true,mode:0o700});checkedEntry(directory,'directory');const text=JSON.stringify(value);if(Buffer.byteLength(text)>MAX_BYTES)throw Error('压缩上下文超过保存限制');const file=filename(value.id),fd=fs.openSync(file,'wx',0o600);try{fs.writeFileSync(fd,text);fs.fsyncSync(fd);}finally{fs.closeSync(fd);}return file;}
 function readValue(id){checkedEntry(directory,'directory');const file=filename(id),stat=checkedEntry(file,'file');if(stat.size>MAX_BYTES)throw Error('压缩上下文超过读取限制');const fd=fs.openSync(file,fs.constants.O_RDONLY|fs.constants.O_NOFOLLOW);try{const opened=fs.fstatSync(fd);if(opened.dev!==stat.dev||opened.ino!==stat.ino||opened.size!==stat.size||!opened.isFile()||(opened.mode&0o077)!==0||process.getuid?.()!=null&&opened.uid!==process.getuid())throw Error('压缩上下文文件已变化');const raw=fs.readFileSync(fd,'utf8'),after=fs.fstatSync(fd);if(after.size!==opened.size||after.mtimeMs!==opened.mtimeMs||Buffer.byteLength(raw)!==opened.size)throw Error('压缩上下文读取期间已变化');return JSON.parse(raw);}finally{fs.closeSync(fd);}}
 function context(thread,settings,key){
  const row=(thread.contextCompactions??[]).findLast(r=>r.status==='complete'&&r.id===thread.activeCompactionId);if(!row||settings.wireApi!=='responses')return null;
  let value;try{value=readValue(row.id);}catch{return null;}if(value.version!==1||value.threadId!==thread.id||value.configIdentity!==identity(settings,key)||!validOutput(value.output)||value.outputHash!==digest(value.output)
   ||value.outputHash!==row.outputHash||value.sourceHash!==row.sourceHash||value.sourceItemsCount!==row.sourceItemsCount)return null;
  return{output:value.output,sourceHash:value.sourceHash,sourceItemsCount:value.sourceItemsCount};
 }
 function publicThread(thread){const task=running.get(thread.id),automatic=(thread.contextCompactions??[]).findLast(row=>row.source==='automatic'&&row.parentRequestId===task?.requestId&&['in_progress','stopping'].includes(row.status));return{...thread,contextCompacting:task?.kind==='compaction'?{id:task.compactionId,requestId:task.requestId,startedAt:task.startedAt,status:'in_progress'}:automatic?{id:automatic.id,requestId:task.requestId,startedAt:automatic.createdAt,status:automatic.status,source:'automatic'}:null};}
 function announce(sender,thread,operationId){emit(sender,{type:'context-compaction',threadId:thread.id,operationId,branchRevision:thread.replyVariants?.revision??0,thread:publicThread(thread)});}
 function checked(event,input){trusted(event);if(!input||Object.keys(input).some(k=>!['id','operationId','expectedRevision','lastMessageId','nativeContexts','keepRecentTurns'].includes(k))||!uuid(input.id)||!uuid(input.operationId)||!Number.isSafeInteger(input.expectedRevision)||typeof input.lastMessageId!=='string')throw Error('上下文压缩请求无效');
  const thread=store.read(input.id);if(thread.subAgent)throw Error('子任务历史只读，请返回父聊天压缩上下文');if(thread.archived||thread.messages.length<2||thread.messages.at(-1).id!==input.lastMessageId||(thread.replyVariants?.revision??0)!==input.expectedRevision)throw Error('聊天分支已变化，请重新打开后再压缩');
  if(running.has(thread.id)||hasPendingToolCall(thread.id))throw Error('请等待当前回复或插件操作结束后压缩');if(!events.isReader(event.sender,thread.id))throw Error('请先打开当前聊天');return thread;
 }
 ipcMain.handle('rea:chat:context-compaction',async(event,input)=>{
  const before=checked(event,input);if(before.draft?.trim()||before.draftImages?.length||before.draftFiles?.length||before.draftSelectedTextAttachments?.length||before.draftMcpAppSources?.length)throw Error('请先保存或清空输入框内容，再压缩上下文');
  if(before.messages.some(m=>m.status==='streaming')||before.messages.at(-1)?.proposedPlan?.status==='pending')throw Error('请先完成当前回复或计划确认');
  const thread=prepareThread(before,input);if((thread.contextCompactions??[]).some(r=>r.operationId===input.operationId))throw Error('这次压缩请求已经处理，请读取当前状态');
  const keep=keepRecentTurns(thread,input.keepRecentTurns??thread.contextKeepRecentTurns??0),kept=keep?selectOlderCompletePrefix(thread,{keep}):null;
  if(keep&&!kept)throw Error('没有可压缩的较早完整回合，最近回合和原历史保留；请在更多完整回合后再压缩');
  const sourceThread=kept?.prefixThread??thread,{settings,key}=resolveModel(thread);if(settings.wireApi==='anthropic-messages'&&anthropicLifecycle)return manualAnthropic(event,input,sourceThread,settings,key,kept,thread,keep);if(settings.wireApi!=='responses')throw Error('当前模型协议没有接入上下文压缩');
  const wholeRequest=buildRequest(thread,settings),wholeSourceHash=digest(wholeRequest.body.input),sourceRequest=buildRequest(sourceThread,settings),sourceInput=sourceRequest.body.input,sourceHash=digest(sourceInput),compactionId=randomUUID(),requestId=randomUUID(),controller=new AbortController(),startedAt=Date.now();
  const previousWindow=context(sourceThread,settings,key),inputWindow=applyCompactedWindow(sourceInput,previousWindow);
  if(kept)validateWireCut(wholeRequest.body,sourceInput,'responses');
  const fingerprint=identity(settings,key),task={kind:'compaction',compactionId,requestId,sender:event.sender,controller,startedAt,eventSeq:0};running.set(thread.id,task);
  const record={version:1,id:compactionId,operationId:input.operationId,requestId,status:'in_progress',source:'manual',createdAt:startedAt,throughMessageId:sourceThread.messages.at(-1).id,sourceItemsCount:sourceInput.length,sourceHash,model:settings.model,...(kept?{tailPolicy:kept.tailPolicy}:{} )};
  let saved;try{saved=store.update(thread.id,t=>{t.contextCompactions=[...(t.contextCompactions??[]),record].slice(-32);t.contextRevision=(t.contextRevision??0)+1;});}catch(error){running.delete(thread.id);throw error;}announce(event.sender,saved,input.operationId);
  const owns=()=>running.get(thread.id)===task&&store.read(thread.id).contextCompactions?.some(r=>r.id===compactionId&&r.requestId===requestId);
  const onAbort=()=>{try{if(task.cancellationRecorded||!owns())return;saved=store.update(thread.id,t=>{const row=t.contextCompactions.find(r=>r.id===compactionId&&r.requestId===requestId);
    if(row.status!=='in_progress')return;row.status='stopping';row.cancellationRequestedAt=Date.now();t.contextRevision=(t.contextRevision??0)+1;});task.cancellationRecorded=true;announce(event.sender,saved,input.operationId);}catch{task.persistenceFailed=true;}};
  task.flush=()=>{if(controller.signal.aborted)onAbort();};
  controller.signal.addEventListener('abort',onAbort,{once:true});
  const onDestroyed=()=>controller.abort(Error('聊天窗口已关闭'));event.sender.once('destroyed',onDestroyed);const timer=setTimeout(()=>controller.abort(Error('上下文压缩超时')),3*60*1000);timer.unref?.();
  try{
   const body={model:settings.model,input:inputWindow,instructions:sourceRequest.body.instructions},response=await fetchImpl(settings.baseUrl.replace(/\/+$/,'')+'/responses/compact',{
    method:'POST',redirect:'error',signal:controller.signal,headers:{'content-type':'application/json',accept:'application/json',...(key?{authorization:'Bearer '+key}:{})},body:JSON.stringify(body)});
   if(!response.ok)throw Error(await require('./rea-chat-model-errors.cjs').readModelError(response,{key,baseUrl:settings.baseUrl}));
   if(!response.headers.get('content-type')?.includes('json'))throw Error('模型服务没有返回压缩上下文数据');
   const raw=await require('./rea-chat-tools.cjs').responseText(response,MAX_BYTES),result=JSON.parse(raw);
   if(!validOutput(result.output))throw Error('模型服务尚未返回完整压缩上下文');
   if(controller.signal.aborted||running.get(thread.id)!==task)throw controller.signal.reason??Error('原压缩操作已结束');
   const current=store.read(thread.id),model=resolveModel(current);if(current.archived||(current.replyVariants?.revision??0)!==input.expectedRevision||current.messages.at(-1)?.id!==input.lastMessageId||identity(model.settings,model.key)!==fingerprint||digest(buildRequest(current,settings).body.input)!==wholeSourceHash)throw Error('模型配置或原上下文已变化，压缩结果未采用');
   const value={version:1,id:compactionId,threadId:thread.id,configIdentity:fingerprint,sourceHash,sourceItemsCount:sourceInput.length,outputHash:digest(result.output),output:result.output,createdAt:Date.now()};save(value);
   saved=store.update(thread.id,t=>{const r=t.contextCompactions.find(r=>r.id===compactionId&&r.requestId===requestId);if(!r||r.status!=='in_progress')throw Error('原压缩操作已取消');Object.assign(r,{status:'complete',completedAt:Date.now(),outputHash:value.outputHash,...(result.usage?{usage:require('./rea-chat-stream.cjs').usageSnapshot(result.usage)}:{})});t.activeCompactionId=compactionId;t.contextKeepRecentTurns=keep;t.contextRevision=(t.contextRevision??0)+1;});
  }catch(error){if(owns())saved=store.update(thread.id,t=>{const r=t.contextCompactions.find(r=>r.id===compactionId&&r.requestId===requestId);if(!['in_progress','stopping'].includes(r.status))return;Object.assign(r,{status:controller.signal.aborted?'interrupted':'error',completedAt:Date.now(),error:controller.signal.reason?.code==='USER_STOP'?'上下文压缩已停止':error.message??'上下文压缩失败'});t.contextRevision=(t.contextRevision??0)+1;});}
  finally{clearTimeout(timer);controller.signal.removeEventListener('abort',onAbort);event.sender.removeListener('destroyed',onDestroyed);if(running.get(thread.id)===task){running.delete(thread.id);saved=store.read(thread.id);announce(event.sender,saved,input.operationId);}}
  return hydrate(saved);
 });
 ipcMain.handle('rea:chat:context-restore',(event,input)=>{const thread=checked(event,input),saved=store.update(thread.id,t=>{delete t.activeCompactionId;t.contextRevision=(t.contextRevision??0)+1;});announce(event.sender,saved,input.operationId);return hydrate(saved);});
 // A usage witness binds the provider's last confirmed usage to the exact
 // saved prefix and model connection. It is never a tokenizer estimate.
 function captureUsageWitness(thread,settings,key){
  const message=thread.messages.at(-1),usage=message?.activity?.usage;
  if(message?.role!=='assistant'||message.status!=='complete'||settings.wireApi!=='responses'||!usage)return;
  const inputTokens=usage.input_tokens,outputTokens=usage.output_tokens;
  if(!Number.isSafeInteger(inputTokens)||!Number.isSafeInteger(outputTokens)||inputTokens<0||outputTokens<0)return;
  const sourceInput=buildRequest(thread,settings).body.input;
  message.contextUsageWitness={version:1,kind:'last-provider-round',messageId:message.id,requestId:message.requestId,
   configIdentity:identity(settings,key),sourceHash:digest(sourceInput),sourceItemsCount:sourceInput.length,
   inputTokens,outputTokens,observedTokens:inputTokens+outputTokens,observedAt:message.completedAt??Date.now()};
 }
 async function manualAnthropic(event,input,thread,settings,key,kept=null,whole=thread,keep=0){
  const lifecycle=anthropicLifecycle,witness=lifecycle.completedWitness(thread,settings,key),source=lifecycle.source(thread,settings),sourceHash=digest(source),wholeSource=lifecycle.source(whole,settings),wholeSourceHash=digest(wholeSource),fingerprint=lifecycle.configurationIdentity(settings,key);
  let olderCanonical=null,wholeCanonical=null;
  if(kept){if(typeof lifecycle.canonicalStore.saveKeptSignedCompaction!=='function')throw Error('最近完整回合的签名保留合同未接入');
   const wholeWitness=lifecycle.completedWitness(whole,settings,key);olderCanonical=lifecycle.canonicalStore.readForCompaction({witness,threadId:thread.id,settings,key,assertCurrent:()=>{}});wholeCanonical=lifecycle.canonicalStore.readForCompaction({witness:wholeWitness,threadId:thread.id,settings,key,assertCurrent:()=>{}});validateWireCut({messages:wholeCanonical.canonicalMessages},olderCanonical.canonicalMessages,'anthropic-messages');}
  lifecycle.capability(thread);const compactionId=randomUUID(),requestId=randomUUID(),controller=new AbortController(),startedAt=Date.now(),sender=event.sender;
  const task={kind:'compaction',compactionId,requestId,sender,controller,startedAt,eventSeq:0},record={version:1,id:compactionId,operationId:input.operationId,requestId,status:'in_progress',source:'manual',protocol:'anthropic-messages',createdAt:startedAt,throughMessageId:input.lastMessageId,sourceItemsCount:kept?wholeSource.length:source.length,sourceHash:kept?wholeSourceHash:sourceHash,model:settings.model,configIdentity:fingerprint,sourceWitnessId:witness.id,...(kept?{tailPolicy:kept.tailPolicy,compactedThroughMessageId:thread.messages.at(-1).id,compactedSourceHash:sourceHash,compactedSourceItemsCount:source.length}:{})};running.set(thread.id,task);
  let saved;try{saved=store.update(thread.id,t=>{t.contextCompactions=[...(t.contextCompactions??[]),record].slice(-32);t.contextRevision=(t.contextRevision??0)+1;});}catch(error){if(running.get(thread.id)===task)running.delete(thread.id);throw error;}announce(sender,saved,input.operationId);
  const owns=()=>running.get(thread.id)===task&&store.read(thread.id).contextCompactions?.some(row=>row.id===compactionId&&row.requestId===requestId);
  const assertCurrent=()=>{if(controller.signal.aborted||!owns()||sender.isDestroyed?.())throw controller.signal.reason??Error('原Anthropic压缩操作已结束');const current=store.read(thread.id),resolved=resolveModel(current),row=current.contextCompactions.find(value=>value.id===compactionId&&value.requestId===requestId);
   if(current.archived||current.subAgent||(current.replyVariants?.revision??0)!==input.expectedRevision||current.messages.at(-1)?.id!==input.lastMessageId||current.messages.at(-1)?.status!=='complete'||row?.status!=='in_progress'||lifecycle.configurationIdentity(resolved.settings,resolved.key)!==fingerprint||digest(lifecycle.source(current,settings))!==wholeSourceHash)throw Error('Anthropic模型、分支或原完整上下文已变化，压缩结果未采用');};
  const onAbort=()=>{if(!owns())return;try{saved=store.update(thread.id,t=>{const row=t.contextCompactions.find(value=>value.id===compactionId&&value.requestId===requestId);if(row?.status==='in_progress'){row.status='stopping';row.cancellationRequestedAt=Date.now();t.contextRevision=(t.contextRevision??0)+1;}});announce(sender,saved,input.operationId);}catch{task.persistenceFailed=true;}};
  task.flush=()=>{if(controller.signal.aborted)onAbort();};controller.signal.addEventListener('abort',onAbort,{once:true});const onDestroyed=()=>controller.abort(Error('聊天窗口已关闭'));sender.once?.('destroyed',onDestroyed);const timer=setTimeout(()=>controller.abort(Error('Anthropic上下文压缩超时')),180000);timer.unref?.();
  try{const result=await lifecycle.compact({thread,witness,owner:{threadId:thread.id,requestId,messageId:kept?thread.messages.at(-1).id:input.lastMessageId,branchRevision:input.expectedRevision},settings,key,signal:controller.signal,assertCurrent});assertCurrent();
   let descriptor=result.descriptor;if(kept){const compacted=lifecycle.canonicalStore.readForCompaction({witness:result.descriptor,threadId:thread.id,settings,key,assertCurrent});descriptor=lifecycle.canonicalStore.saveKeptSignedCompaction({original:wholeCanonical,older:olderCanonical,compacted,owner:{threadId:thread.id,requestId,messageId:input.lastMessageId,branchRevision:input.expectedRevision},tailPolicy:kept.tailPolicy,assertCurrent});}
   saved=store.update(thread.id,t=>{const row=t.contextCompactions.find(value=>value.id===compactionId&&value.requestId===requestId);if(row?.status!=='in_progress'||controller.signal.aborted)throw Error('原Anthropic压缩操作已取消');Object.assign(row,{status:'complete',completedAt:Date.now(),outputHash:descriptor.canonicalHash,anthropicDescriptor:descriptor,...(result.usage?{usage:result.usage}:{})});t.activeCompactionId=compactionId;t.contextKeepRecentTurns=keep;t.contextRevision=(t.contextRevision??0)+1;});
  }catch(error){if(owns())saved=store.update(thread.id,t=>{const row=t.contextCompactions.find(value=>value.id===compactionId&&value.requestId===requestId);if(!['in_progress','stopping'].includes(row?.status))return;Object.assign(row,{status:controller.signal.aborted?'interrupted':'error',completedAt:Date.now(),error:require('./rea-chat-model-errors.cjs').modelErrorMessage({message:controller.signal.reason?.code==='USER_STOP'?'上下文压缩已停止':error.message??'Anthropic签名压缩失败，原上下文保留'},{key,baseUrl:settings.baseUrl})});t.contextRevision=(t.contextRevision??0)+1;});}
  finally{clearTimeout(timer);controller.signal.removeEventListener('abort',onAbort);sender.removeListener?.('destroyed',onDestroyed);if(running.get(thread.id)===task){running.delete(thread.id);saved=store.read(thread.id);announce(sender,saved,input.operationId);}}
  return hydrate(saved);
 }
 async function autoAnthropicForReply({threadId,requestId,assistantId,sender,settings,key,signal}){
  const lifecycle=anthropicLifecycle,limit=settings.autoCompactTokenLimit;if(!Number.isSafeInteger(limit)||limit<1024||!Number.isSafeInteger(settings.contextWindow)||limit>=settings.contextWindow)return{attempted:false,reason:'not-enabled'};
  const task=running.get(threadId),thread=store.read(threadId),reply=thread.messages.find(message=>message.id===assistantId&&message.requestId===requestId);
  if(task?.requestId!==requestId||task.sender!==sender||task.controller?.signal!==signal||signal.aborted||thread.subAgent||thread.archived||reply?.role!=='assistant'||reply.status!=='streaming'||sender.isDestroyed?.())throw Error('Anthropic自动压缩的当前回复归属已变化');
  const fingerprint=lifecycle.configurationIdentity(settings,key),index=thread.messages.findLastIndex(message=>message.role==='assistant'&&message.status==='complete'&&message.anthropicCanonical?.configIdentity===fingerprint),prior=thread.messages[index];if(index<1)return{attempted:false,reason:'no-complete-canonical-witness'};
  const prefix={...thread,messages:thread.messages.slice(0,index+1)},witness=lifecycle.latestWitness(prefix,settings,key),usage=lifecycle.confirmedUsage(witness),source=lifecycle.source(prefix,settings),sourceHash=digest(source);
  if(!witness||witness.throughMessageId!==prior.id||witness.sourceItemsCount!==source.length||witness.sourceHash!==sourceHash||!usage||usage.observedTokens<limit)return{attempted:false,reason:'below-confirmed-canonical-threshold'};
  if((thread.contextCompactions??[]).some(row=>row.source==='automatic'&&row.protocol==='anthropic-messages'&&row.sourceHash===sourceHash&&row.configIdentity===fingerprint))return{attempted:false,reason:'already-attempted'};
  try{lifecycle.capability(prefix);}catch{return{attempted:false,reason:'capability-unavailable'};}
  const id=randomUUID(),operationId=randomUUID(),compactionRequestId=randomUUID(),startedAt=Date.now(),branchRevision=thread.replyVariants?.revision??0,record={version:1,id,operationId,requestId:compactionRequestId,parentRequestId:requestId,parentMessageId:assistantId,status:'in_progress',source:'automatic',protocol:'anthropic-messages',createdAt:startedAt,throughMessageId:prior.id,sourceItemsCount:source.length,sourceHash,model:settings.model,configIdentity:fingerprint,sourceWitnessId:witness.id,trigger:{kind:'last-provider-round-with-cache',observedTokens:usage.observedTokens,tokenLimit:limit,messageId:prior.id}};
  let saved=store.update(threadId,t=>{t.contextCompactions=[...(t.contextCompactions??[]),record].slice(-32);t.contextRevision=(t.contextRevision??0)+1;});announce(sender,saved,operationId);const controller=new AbortController();
  const owns=()=>running.get(threadId)===task&&task.requestId===requestId&&task.sender===sender&&task.controller?.signal===signal&&store.read(threadId).messages.some(message=>message.id===assistantId&&message.requestId===requestId&&message.role==='assistant'&&message.status==='streaming');
  const assertCurrent=()=>{if(controller.signal.aborted||signal.aborted||!owns()||sender.isDestroyed?.())throw controller.signal.reason??signal.reason??Error('原Anthropic自动压缩回合已结束');const current=store.read(threadId),resolved=resolveModel(current),currentIndex=current.messages.findIndex(message=>message.id===prior.id),row=current.contextCompactions.find(value=>value.id===id&&value.parentRequestId===requestId);
   if(current.archived||current.subAgent||(current.replyVariants?.revision??0)!==branchRevision||currentIndex!==index||row?.status!=='in_progress'||lifecycle.configurationIdentity(resolved.settings,resolved.key)!==fingerprint||digest(lifecycle.source({...current,messages:current.messages.slice(0,index+1)},settings))!==sourceHash)throw Error('Anthropic模型、分支或原上下文已变化，自动压缩结果未采用');};
  const abort=()=>{controller.abort(signal.reason??Error('Anthropic自动压缩已停止'));if(owns())try{saved=store.update(threadId,t=>{const row=t.contextCompactions.find(value=>value.id===id&&value.parentRequestId===requestId);if(row?.status==='in_progress'){row.status='stopping';row.cancellationRequestedAt=Date.now();t.contextRevision=(t.contextRevision??0)+1;}});announce(sender,saved,operationId);}catch{}};
  signal.addEventListener('abort',abort,{once:true});if(signal.aborted)abort();const timer=setTimeout(()=>controller.abort(Error('Anthropic自动上下文压缩超时')),180000);timer.unref?.();
  try{const result=await lifecycle.compact({thread:prefix,witness,owner:{threadId,requestId:compactionRequestId,messageId:assistantId,branchRevision},settings,key,signal:controller.signal,assertCurrent});assertCurrent();
   saved=store.update(threadId,t=>{const row=t.contextCompactions.find(value=>value.id===id&&value.parentRequestId===requestId);if(row?.status!=='in_progress'||signal.aborted||controller.signal.aborted)throw Error('Anthropic自动压缩已取消');Object.assign(row,{status:'complete',completedAt:Date.now(),outputHash:result.descriptor.canonicalHash,anthropicDescriptor:result.descriptor,...(result.usage?{usage:result.usage}:{})});t.activeCompactionId=id;t.contextRevision=(t.contextRevision??0)+1;});return{attempted:true,status:'complete',compactionId:id};
  }catch(error){if(owns())saved=store.update(threadId,t=>{const row=t.contextCompactions.find(value=>value.id===id&&value.parentRequestId===requestId);if(!['in_progress','stopping'].includes(row?.status))return;Object.assign(row,{status:signal.aborted?'interrupted':'error',completedAt:Date.now(),error:require('./rea-chat-model-errors.cjs').modelErrorMessage({message:signal.reason?.code==='USER_STOP'?'自动上下文压缩已停止':error.message??'Anthropic自动压缩失败，原上下文保留'},{key,baseUrl:settings.baseUrl})});t.contextRevision=(t.contextRevision??0)+1;});if(signal.aborted)throw signal.reason??error;return{attempted:true,status:'error',compactionId:id};}
  finally{clearTimeout(timer);signal.removeEventListener('abort',abort);if(owns())announce(sender,store.read(threadId),operationId);}
 }
 async function autoForReply({threadId,requestId,assistantId,sender,settings,key,signal}){
  // A configured kept tail uses the current-body counter and exact cut. Old
  // whole-prefix usage must not bypass that policy or compact the kept turns.
  if(keepRecentTurns(store.read(threadId))>0)return{attempted:false,reason:'keep-recent-current-body-only'};
  if(settings.wireApi==='anthropic-messages'&&anthropicLifecycle)return autoAnthropicForReply({threadId,requestId,assistantId,sender,settings,key,signal});
  const limit=settings.autoCompactTokenLimit;
  if(settings.wireApi!=='responses'||!Number.isSafeInteger(limit)||limit<1024||!Number.isSafeInteger(settings.contextWindow)||limit>=settings.contextWindow)return{attempted:false,reason:'not-enabled'};
  const task=running.get(threadId),thread=store.read(threadId),reply=thread.messages.find(m=>m.id===assistantId&&m.requestId===requestId);
  if(task?.requestId!==requestId||task.controller?.signal!==signal||signal.aborted||thread.subAgent||thread.archived||reply?.status!=='streaming')throw Error('自动压缩的当前回复归属已变化');
  const fingerprint=identity(settings,key),index=thread.messages.findLastIndex(m=>m.role==='assistant'&&m.status==='complete'&&m.contextUsageWitness?.configIdentity===fingerprint),prior=thread.messages[index],witness=prior?.contextUsageWitness;
  if(index<1||witness?.version!==1||witness.messageId!==prior.id||witness.requestId!==prior.requestId||witness.kind!=='last-provider-round'||!Number.isSafeInteger(witness.observedTokens)||witness.observedTokens<limit)return{attempted:false,reason:'below-observed-threshold'};
  const prefix={...thread,messages:thread.messages.slice(0,index+1)},sourceRequest=buildRequest(prefix,settings),sourceInput=sourceRequest.body.input,sourceHash=digest(sourceInput);
  if(sourceHash!==witness.sourceHash||sourceInput.length!==witness.sourceItemsCount)return{attempted:false,reason:'usage-prefix-changed'};
  // A failed or cancelled automatic attempt is not silently resubmitted. The
  // user can still invoke the existing manual operation explicitly.
  if((thread.contextCompactions??[]).some(r=>r.source==='automatic'&&r.sourceHash===sourceHash&&r.configIdentity===fingerprint))return{attempted:false,reason:'already-attempted'};
  const previousWindow=context(thread,settings,key),inputWindow=applyCompactedWindow(sourceInput,previousWindow),id=randomUUID(),operationId=randomUUID(),startedAt=Date.now(),branchRevision=thread.replyVariants?.revision??0;
  const record={version:1,id,operationId,requestId:randomUUID(),parentRequestId:requestId,parentMessageId:assistantId,status:'in_progress',source:'automatic',createdAt:startedAt,throughMessageId:prior.id,sourceItemsCount:sourceInput.length,sourceHash,model:settings.model,configIdentity:fingerprint,trigger:{kind:'last-provider-round',observedTokens:witness.observedTokens,tokenLimit:limit,messageId:prior.id}};
  let saved=store.update(threadId,t=>{t.contextCompactions=[...(t.contextCompactions??[]),record].slice(-32);t.contextRevision=(t.contextRevision??0)+1;});announce(sender,saved,operationId);
  const controller=new AbortController(),owns=()=>running.get(threadId)===task&&store.read(threadId).messages.some(m=>m.id===assistantId&&m.requestId===requestId&&m.status==='streaming');
  const abort=()=>{controller.abort(signal.reason??Error('自动压缩已停止'));if(owns())try{saved=store.update(threadId,t=>{const row=t.contextCompactions.find(r=>r.id===id&&r.parentRequestId===requestId);if(row?.status==='in_progress'){row.status='stopping';row.cancellationRequestedAt=Date.now();t.contextRevision=(t.contextRevision??0)+1;}});announce(sender,saved,operationId);}catch{}};
  signal.addEventListener('abort',abort,{once:true});if(signal.aborted)abort();const timer=setTimeout(()=>controller.abort(Error('自动上下文压缩超时')),180000);timer.unref?.();
  try{
   const response=await fetchImpl(settings.baseUrl.replace(/\/+$/,'')+'/responses/compact',{method:'POST',redirect:'error',signal:controller.signal,headers:{'content-type':'application/json',accept:'application/json',...(key?{authorization:'Bearer '+key}:{})},body:JSON.stringify({model:settings.model,input:inputWindow,instructions:sourceRequest.body.instructions})});
   if(!response.ok)throw Error(await require('./rea-chat-model-errors.cjs').readModelError(response,{key,baseUrl:settings.baseUrl}));
   if(!response.headers.get('content-type')?.includes('json'))throw Error('模型服务没有返回压缩上下文数据');
   const result=JSON.parse(await require('./rea-chat-tools.cjs').responseText(response,MAX_BYTES));if(!validOutput(result.output))throw Error('模型服务没有返回完整压缩上下文');
   if(controller.signal.aborted||signal.aborted||!owns())throw controller.signal.reason??signal.reason??Error('原自动压缩已结束');
   const current=store.read(threadId),model=resolveModel(current),currentIndex=current.messages.findIndex(m=>m.id===prior.id);
   if(current.archived||(current.replyVariants?.revision??0)!==branchRevision||identity(model.settings,model.key)!==fingerprint||currentIndex!==index||digest(buildRequest({...current,messages:current.messages.slice(0,index+1)},settings).body.input)!==sourceHash)throw Error('模型配置或原上下文已变化，自动压缩结果未采用');
   const value={version:1,id,threadId,configIdentity:fingerprint,sourceHash,sourceItemsCount:sourceInput.length,outputHash:digest(result.output),output:result.output,createdAt:Date.now()};save(value);
   saved=store.update(threadId,t=>{const row=t.contextCompactions.find(r=>r.id===id&&r.parentRequestId===requestId);if(!row||row.status!=='in_progress'||signal.aborted)throw Error('自动压缩已取消');Object.assign(row,{status:'complete',completedAt:Date.now(),outputHash:value.outputHash,...(result.usage?{usage:require('./rea-chat-stream.cjs').usageSnapshot(result.usage)}:{})});t.activeCompactionId=id;t.contextRevision=(t.contextRevision??0)+1;});
   return{attempted:true,status:'complete',compactionId:id};
  }catch(error){
   if(owns())saved=store.update(threadId,t=>{const row=t.contextCompactions.find(r=>r.id===id&&r.parentRequestId===requestId);if(!row||!['in_progress','stopping'].includes(row.status))return;Object.assign(row,{status:signal.aborted?'interrupted':'error',completedAt:Date.now(),error:require('./rea-chat-model-errors.cjs').modelErrorMessage({message:signal.reason?.code==='USER_STOP'?'自动上下文压缩已停止':error.message??'自动压缩失败，原上下文保留'},{key,baseUrl:settings.baseUrl})});t.contextRevision=(t.contextRevision??0)+1;});
   if(signal.aborted)throw signal.reason??error;return{attempted:true,status:'error',compactionId:id};
  }finally{clearTimeout(timer);signal.removeEventListener('abort',abort);if(owns())announce(sender,store.read(threadId),operationId);}
 }
 const currentInputCompaction=require('./rea-chat-context-compaction-round.cjs').createCurrentInputCompaction({store,running,resolveModel,buildRequest,fetchImpl,announce,
  responsesContext:context,applyWindow:applyCompactedWindow,saveResponsesWindow:save,validResponsesOutput:validOutput,anthropicLifecycle});
 return{context,publicThread,captureUsageWitness,autoForReply,currentInputForReply:currentInputCompaction.forReply,anthropicWitness:(thread,settings,key)=>anthropicLifecycle?.latestWitness(thread,settings,key)??null,
  fork(source,target){target.contextCompactions=clone(source.contextCompactions??[]).filter(row=>target.messages.some(m=>m.id===row.throughMessageId));
   for(const message of target.messages??[]){delete message.anthropicCanonical;delete message.anthropicCanonicalError;}
   for(const row of target.contextCompactions)if(row.protocol==='anthropic-messages'&&target.activeCompactionId===row.id)delete target.activeCompactionId;
   for(const row of target.contextCompactions){if(row.status!=='complete')continue;let value;try{value=readValue(row.id);}catch{continue;}if(value.threadId!==source.id||value.outputHash!==row.outputHash||digest(value.output)!==row.outputHash)continue;const id=randomUUID();value.id=id;value.threadId=target.id;save(value);if(row.id===source.activeCompactionId)target.activeCompactionId=id;row.id=id;}
  }
 };
}
function validOutput(output){return Array.isArray(output)&&output.length>0&&output.length<=2048&&output.every(item=>item&&typeof item==='object'&&!Array.isArray(item)&&typeof item.type==='string')&&output.some(item=>item.type==='compaction'&&typeof item.encrypted_content==='string'&&item.encrypted_content.length>0);}
module.exports={createChatCompaction,applyCompactedWindow};
