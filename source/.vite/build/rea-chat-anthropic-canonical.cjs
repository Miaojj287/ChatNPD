"use strict";
const fs=require("node:fs"),path=require("node:path"),{createHash,randomUUID}=require("node:crypto");
const MAX_BYTES=32*1024*1024,MAX_MESSAGES=4096,BETA="compact-2026-09-04";
const object=value=>value!=null&&typeof value==="object"&&!Array.isArray(value),clone=value=>JSON.parse(JSON.stringify(value));
const hash=value=>createHash("sha256").update(typeof value==="string"?value:JSON.stringify(value)).digest("hex");
const uuid=value=>typeof value==="string"&&/^[0-9a-f-]{36}$/i.test(value);
const fail=(code,message)=>{throw Object.assign(Error(message),{code});};
function configurationIdentity(settings,key){
 if(settings?.wireApi!=="anthropic-messages"||typeof settings.model!=="string"||!settings.model||typeof settings.baseUrl!=="string"||!settings.baseUrl||typeof key!=="string"||/[\r\n\0]/.test(key))fail("ANTHROPIC_CANONICAL_CONFIG","Anthropic上下文连接无法核对");
 return hash({protocol:"anthropic-messages",model:settings.model,baseUrl:settings.baseUrl,keyHash:hash(key),configurationRevision:settings.configurationRevision??settings.providerRevision??null});
}
function bounded(value){const raw=JSON.stringify(value);if(typeof raw!=="string"||Buffer.byteLength(raw)>MAX_BYTES)fail("ANTHROPIC_CANONICAL_LIMIT","Anthropic完整上下文超过私有保存限制");return JSON.parse(raw);}
function messages(value){
 if(!Array.isArray(value)||!value.length||value.length>MAX_MESSAGES)fail("ANTHROPIC_CANONICAL_MESSAGES","Anthropic完整消息上下文无效");
 for(const message of value){if(!object(message)||!["user","assistant","system"].includes(message.role)||typeof message.content!=="string"&&!Array.isArray(message.content))fail("ANTHROPIC_CANONICAL_MESSAGES","Anthropic消息角色或完整内容无效");
  if(Array.isArray(message.content))for(const block of message.content){if(!object(block)||typeof block.type!=="string"||!block.type)fail("ANTHROPIC_CANONICAL_MESSAGES","Anthropic完整内容块无效");
   if(block.type==="thinking"&&(typeof block.thinking!=="string"||typeof block.signature!=="string"||!block.signature))fail("ANTHROPIC_CANONICAL_THINKING","Anthropic思考块没有完整签名，不能保存为可恢复上下文");
   if(block.type==="redacted_thinking"&&(typeof block.data!=="string"||!block.data))fail("ANTHROPIC_CANONICAL_THINKING","Anthropic私有思考块不完整");}}
 return bounded(value);
}
function systemTools(body){return{system:body.system??null,tools:body.tools??[]};}
function usageWitness(value){const fields=["input_tokens","output_tokens","cache_read_input_tokens","cache_creation_input_tokens"];if(!object(value)||fields.some(field=>!Number.isSafeInteger(value[field])||value[field]<0))return null;const observedTokens=fields.reduce((sum,field)=>sum+value[field],0);return Number.isSafeInteger(observedTokens)?{kind:"last-provider-round-with-cache",...Object.fromEntries(fields.map(field=>[field,value[field]])),observedTokens}:null;}
function owner(value){if(!object(value)||Object.keys(value).some(key=>!["threadId","requestId","messageId","branchRevision"].includes(key))||!uuid(value.threadId)||!uuid(value.requestId)||!uuid(value.messageId)||!Number.isSafeInteger(value.branchRevision)||value.branchRevision<0)fail("ANTHROPIC_CANONICAL_OWNER","Anthropic上下文回合归属无效");return clone(value);}
function createAnthropicCanonicalStore({home}){
 const directory=path.join(home,"rea-chat-anthropic-canonical-v1"),preparedStates=new WeakMap(),turnStates=new WeakMap();
 function check(file,kind){const stat=fs.lstatSync(file);if(stat.isSymbolicLink()||(stat.mode&0o077)!==0||process.getuid?.()!=null&&stat.uid!==process.getuid()||!(kind==="directory"?stat.isDirectory():stat.isFile()))fail("ANTHROPIC_CANONICAL_STORAGE","Anthropic私有上下文存储无法核对");return stat;}
 function filename(id){if(!uuid(id))fail("ANTHROPIC_CANONICAL_ID","Anthropic上下文标识无效");return path.join(directory,id+".json");}
 function descriptor(value){return{version:1,id:value.id,kind:value.kind,protocol:"anthropic-messages",threadId:value.owner.threadId,requestId:value.owner.requestId,messageId:value.owner.messageId,branchRevision:value.owner.branchRevision,configIdentity:value.configIdentity,sourceHash:value.sourceHash,sourceItemsCount:value.sourceItemsCount,throughMessageId:value.throughMessageId,canonicalHash:value.canonicalHash,systemToolsHash:value.systemToolsHash,completedAt:value.completedAt,...(value.requiredBeta?{requiredBeta:value.requiredBeta}:{}),...(value.usageWitness?{usageWitness:clone(value.usageWitness)}:{}),source:"actual-anthropic-rounds"};}
 function save(value){const data=bounded(value),raw=JSON.stringify(data);fs.mkdirSync(directory,{recursive:true,mode:0o700});check(directory,"directory");const file=filename(data.id),fd=fs.openSync(file,"wx",0o600);try{fs.writeFileSync(fd,raw);fs.fsyncSync(fd);}finally{fs.closeSync(fd);}return descriptor(data);}
 function read(witness,threadId,settings,key){
  if(!object(witness)||witness.version!==1||witness.protocol!=="anthropic-messages"||witness.source!=="actual-anthropic-rounds"||witness.threadId!==threadId)fail("ANTHROPIC_CANONICAL_MISSING","此历史没有可核对的Anthropic完整上下文见证，请在新的成功回合后再压缩");
  check(directory,"directory");const file=filename(witness.id),stat=check(file,"file");if(stat.size>MAX_BYTES)fail("ANTHROPIC_CANONICAL_LIMIT","Anthropic私有上下文超过读取限制");
  const fd=fs.openSync(file,fs.constants.O_RDONLY|fs.constants.O_NOFOLLOW);let value;
  try{const opened=fs.fstatSync(fd);if(opened.dev!==stat.dev||opened.ino!==stat.ino||opened.size!==stat.size||!opened.isFile()||(opened.mode&0o077)!==0||process.getuid?.()!=null&&opened.uid!==process.getuid())fail("ANTHROPIC_CANONICAL_STORAGE","Anthropic上下文文件已变化");const raw=fs.readFileSync(fd,"utf8"),after=fs.fstatSync(fd);if(after.size!==opened.size||after.mtimeMs!==opened.mtimeMs||Buffer.byteLength(raw)!==opened.size)fail("ANTHROPIC_CANONICAL_STORAGE","Anthropic上下文读取期间已变化");try{value=JSON.parse(raw);}catch{fail("ANTHROPIC_CANONICAL_STORAGE","Anthropic私有上下文文件无法解析，原消息保留");}}finally{fs.closeSync(fd);}
  if(value.version!==1||!["canonical","signed-compaction"].includes(value.kind)||value.owner?.threadId!==threadId||value.configIdentity!==configurationIdentity(settings,key)||hash(value.canonicalMessages)!==value.canonicalHash||hash({system:value.system,tools:value.tools})!==value.systemToolsHash||JSON.stringify(descriptor(value))!==JSON.stringify(witness))fail("ANTHROPIC_CANONICAL_CHANGED","Anthropic模型、凭据或完整上下文见证已变化，旧上下文未采用");
  messages(value.canonicalMessages);if(value.kind==="signed-compaction"&&value.requiredBeta!==BETA)fail("ANTHROPIC_CANONICAL_CHANGED","Anthropic压缩协议身份无法核对");return value;
 }
 function prepare({threadId,settings,key,body,sourceMessages=body?.messages,witness=null,assertCurrent}){
  if(!uuid(threadId)||typeof assertCurrent!=="function")fail("ANTHROPIC_CANONICAL_OWNER","Anthropic上下文缺少当前回合归属核验");assertCurrent();const configIdentity=configurationIdentity(settings,key),source=messages(sourceMessages),next=bounded(body);
  if(next.model!==settings.model||!Array.isArray(next.messages)||hash(next.messages)!==hash(source))fail("ANTHROPIC_CANONICAL_REQUEST","Anthropic原请求消息与见证候选不一致");
  let record=null;if(witness){record=read(witness,threadId,settings,key);if(record.sourceItemsCount>source.length||hash(source.slice(0,record.sourceItemsCount))!==record.sourceHash||record.kind!=="signed-compaction"&&hash(systemTools(next))!==record.systemToolsHash)fail("ANTHROPIC_CANONICAL_PREFIX","Anthropic原消息、系统指令或工具前缀已变化，完整上下文未采用");next.messages=[...clone(record.canonicalMessages),...source.slice(record.sourceItemsCount)];}
  if(!record&&next.messages.some(message=>Array.isArray(message.content)&&message.content.some(block=>block.type==="compaction")))fail("ANTHROPIC_CANONICAL_MISSING","压缩块没有本机完整上下文见证，不能采用");
  assertCurrent();const result=Object.freeze({body:bounded(next),requiredBeta:record?.requiredBeta??null,canonicalApplied:record!=null,canCompact:record!=null});preparedStates.set(result,{threadId,configIdentity,source,body:bounded(next),record,settings:clone({model:settings.model,wireApi:settings.wireApi}),requiredBeta:record?.requiredBeta??null});return result;
 }
 function begin({prepared,owner:ownerInput,assertCurrent}){
  const initial=preparedStates.get(prepared),owned=owner(ownerInput);if(!initial||owned.threadId!==initial.threadId||typeof assertCurrent!=="function")fail("ANTHROPIC_CANONICAL_OWNER","Anthropic完整上下文准备归属无效");assertCurrent();const state={...initial,owner:owned,assertCurrent,rounds:[],pending:null,closed:false,rebases:[]};
  const turn=Object.freeze({beforeRound:input=>beforeRound(turn,input),recordRound:input=>recordRound(turn,input),rebaseCompaction:input=>rebaseCompaction(turn,input),complete:input=>complete(turn,input),discard:()=>{state.closed=true;state.pending=null;}});turnStates.set(turn,state);return turn;
 }
 function current(turn){const state=turnStates.get(turn);if(!state||state.closed)fail("ANTHROPIC_CANONICAL_CLOSED","Anthropic原回合已结束");state.assertCurrent();return state;}
 function beforeRound(turn,{body,roundIndex}){
  const state=current(turn),next=bounded(body);if(!Number.isSafeInteger(roundIndex)||roundIndex<0||roundIndex>=12||roundIndex!==state.rounds.length||state.pending||next.model!==state.settings.model||next.stream!==true||hash(systemTools(next))!==hash(systemTools(state.body)))fail("ANTHROPIC_CANONICAL_ROUND","Anthropic模型请求前缀或回合顺序已变化");messages(next.messages);
  const prior=state.rounds.at(-1),prefix=require("./rea-chat-context-usage.cjs").projectRebasedPrefix(prior?[...prior.body.messages,prior.output]:state.body.messages,state.rebases);if(next.messages.length<prefix.length||hash(next.messages.slice(0,prefix.length))!==hash(prefix))fail("ANTHROPIC_CANONICAL_PREFIX","Anthropic原服务消息前缀发生改写，当前内容保留");
  if(prior?.calls.length){const result=next.messages[prefix.length];if(result?.role!=="user"||!Array.isArray(result.content))fail("ANTHROPIC_CANONICAL_TOOLS","Anthropic工具结果没有紧随原助手回合");const ids=result.content.filter(block=>block.type==="tool_result").map(block=>block.tool_use_id);if(ids.length!==prior.calls.length||new Set(ids).size!==ids.length||ids.some(id=>!prior.calls.includes(id)))fail("ANTHROPIC_CANONICAL_TOOLS","Anthropic工具结果不属于原完整回合");}
  state.pending={roundIndex,hash:hash(next),body:next};state.assertCurrent();return bounded(next);
 }
 function rebaseCompaction(turn,{body,roundIndex,original,compacted,ownerCompactionRequestId}){
  const state=current(turn),prior=state.rounds.at(-1);if(state.rebases.length>=12)fail("ANTHROPIC_COMPACTION_REBASE","此回合压缩前缀变更达到上限");
  const expectedPrefix=require("./rea-chat-context-usage.cjs").projectRebasedPrefix(prior?[...prior.body.messages,prior.output]:state.body.messages,state.rebases);
  const result=require("./rea-chat-context-usage.cjs").checkedCanonicalRebase({body,expectedPrefix,roundIndex,completedRounds:state.rounds.length,pending:state.pending,original,compacted,owner:state.owner,compactionRequestId:ownerCompactionRequestId,model:state.settings.model,configIdentity:state.configIdentity,systemToolsHash:hash(systemTools(state.body)),expectedCalls:prior?.calls??[]});
  state.assertCurrent();state.rebases.push(result.rebase);state.requiredBeta=result.requiredBeta;return{body:bounded(result.body),requiredBeta:result.requiredBeta};
 }
 function recordRound(turn,{body,round,roundIndex}){
  const state=current(turn),pending=state.pending;if(!pending||pending.roundIndex!==roundIndex||pending.hash!==hash(body)||round?.complete!==true||round.continuation?.wireApi!=="anthropic-messages"||round.continuation.output?.role!=="assistant")fail("ANTHROPIC_CANONICAL_INCOMPLETE","Anthropic回合没有确认完整终态，不能保存可恢复上下文");
  const output=messages([round.continuation.output])[0];if(output.content.some?.(block=>block?.type==="compaction"))fail("ANTHROPIC_COMPACTION_PROTOCOL","当前未启用Anthropic请求内阈值压缩协议");
  const calls=(round.toolCalls??[]).map(call=>call.id);if(calls.some(id=>typeof id!=="string"||!id)||new Set(calls).size!==calls.length)fail("ANTHROPIC_CANONICAL_TOOLS","Anthropic工具调用标识无法核对");
  state.rounds.push({body:pending.body,output,calls,paused:round.paused===true,responseId:round.responseId??null,finishReason:round.finishReason??null,usageWitness:usageWitness(round.usage)});state.pending=null;state.assertCurrent();
 }
 function complete(turn,{sourceMessages,throughMessageId}){
  const state=current(turn),last=state.rounds.at(-1),source=messages(sourceMessages);if(!last||state.pending||last.calls.length||last.paused||throughMessageId!==state.owner.messageId||source.length<=state.source.length||hash(source.slice(0,state.source.length))!==hash(state.source))fail("ANTHROPIC_CANONICAL_INCOMPLETE","Anthropic完整回合或原历史前缀尚未确认");
  const canonicalMessages=messages([...last.body.messages,last.output]),parts=systemTools(state.body);state.assertCurrent();const value={version:1,id:randomUUID(),kind:"canonical",owner:state.owner,configIdentity:state.configIdentity,sourceHash:hash(source),sourceItemsCount:source.length,throughMessageId,canonicalMessages,canonicalHash:hash(canonicalMessages),system:parts.system,tools:parts.tools,systemToolsHash:hash(parts),completedAt:Date.now(),requiredBeta:state.requiredBeta,usageWitness:last.usageWitness,rounds:state.rounds.map(row=>({responseId:row.responseId,finishReason:row.finishReason,requestHash:hash(row.body),outputHash:hash(row.output)}))};const result=save(value);state.closed=true;state.pending=null;return result;
 }
 function readForCompaction({witness,threadId,settings,key,assertCurrent}){if(typeof assertCurrent!=="function")fail("ANTHROPIC_CANONICAL_OWNER","Anthropic压缩缺少原回合核验");assertCurrent();const value=read(witness,threadId,settings,key);assertCurrent();return bounded(value);}
 function saveSignedCompaction({original,owner:ownerInput,output,assertCurrent}){
  const owned=owner(ownerInput);if(typeof assertCurrent!=="function"||original.owner?.threadId!==owned.threadId)fail("ANTHROPIC_CANONICAL_OWNER","Anthropic压缩结果归属无效");assertCurrent();const canonicalMessages=messages([output]);const value={...bounded(original),id:randomUUID(),kind:"signed-compaction",owner:owned,canonicalMessages,canonicalHash:hash(canonicalMessages),completedAt:Date.now(),requiredBeta:BETA,compactedFromId:original.id,usageWitness:null};const result=save(value);assertCurrent();return result;
 }
 function saveKeptSignedCompaction({original,older,compacted,owner:ownerInput,tailPolicy,assertCurrent}){
  const owned=owner(ownerInput);if(typeof assertCurrent!=="function"||original.owner?.threadId!==owned.threadId||older.owner?.threadId!==owned.threadId||compacted.owner?.threadId!==owned.threadId||compacted.owner.requestId!==owned.requestId||compacted.owner.branchRevision!==owned.branchRevision||compacted.compactedFromId!==older.id||compacted.kind!=="signed-compaction"||compacted.requiredBeta!==BETA||compacted.sourceHash!==older.sourceHash||compacted.sourceItemsCount!==older.sourceItemsCount||original.configIdentity!==older.configIdentity||original.configIdentity!==compacted.configIdentity||original.systemToolsHash!==older.systemToolsHash||original.systemToolsHash!==compacted.systemToolsHash||tailPolicy?.kind!=="keep-recent-complete-turns")fail("ANTHROPIC_COMPACTION_KEEP_OWNER","保留最近回合的签名摘要与原完整上下文归属不一致");
  assertCurrent();const cut=require("./rea-chat-context-keep-recent.cjs").validateWireCut({messages:original.canonicalMessages},older.canonicalMessages,"anthropic-messages"),tail=original.canonicalMessages.slice(older.canonicalMessages.length);
  if(compacted.canonicalMessages.length!==1||compacted.canonicalMessages[0]?.role!=="assistant"||compacted.canonicalMessages[0].content?.length!==1||compacted.canonicalMessages[0].content[0]?.type!=="compaction")fail("ANTHROPIC_COMPACTION_KEEP_OUTPUT","较早历史没有完整签名摘要，未替换最近回合");
  const canonicalMessages=messages([...clone(compacted.canonicalMessages),...clone(tail)]);
  if(hash(canonicalMessages.slice(compacted.canonicalMessages.length))!==cut.tailHash)fail("ANTHROPIC_COMPACTION_KEEP_TAIL","原最近回合未完整保留，签名结果未采用");
  const value={...bounded(original),id:randomUUID(),kind:"signed-compaction",owner:owned,canonicalMessages,canonicalHash:hash(canonicalMessages),completedAt:Date.now(),requiredBeta:BETA,compactedFromId:original.id,prefixCompactionId:compacted.id,prefixSourceHash:older.sourceHash,prefixSourceItemsCount:older.sourceItemsCount,retainedTailHash:cut.tailHash,tailPolicy:bounded(tailPolicy),usageWitness:null};const result=save(value);assertCurrent();return result;
 }
 return Object.freeze({prepare,begin,readForCompaction,saveSignedCompaction,saveKeptSignedCompaction,configurationIdentity});
}
module.exports={createAnthropicCanonicalStore,configurationIdentity,ANTHROPIC_COMPACTION_BETA:BETA};
