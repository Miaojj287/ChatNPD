"use strict";
const fs=require("node:fs"),path=require("node:path"),{randomUUID,createHash}=require("node:crypto");
const MAX_CONTENT=128*1024,sha=value=>createHash("sha256").update(value).digest("hex");
const uuid=value=>typeof value==="string"&&/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(value);
const object=value=>value!=null&&typeof value==="object"&&!Array.isArray(value);
function contentOf(value){if(typeof value!=="string"||!value.trim()||value.includes("\0")||Buffer.byteLength(value)>MAX_CONTENT)throw Error("计划须包含有效 Markdown，且在128 KiB以内");return value;}
const definition={name:"propose_plan",label:"提交待实施方案",description:"当用户要求先规划、查看或修改方案再实施时，提交完整 Markdown 方案。保存后本回合结束，应用用原版计划卡片提供查看与编辑，并由用户明确选择实施或反馈后发起下一回合。不能用它代替 update_plan 进度，不执行计划、不授予工具权限。只在实际需要待实施方案时调用一次。",parameters:{type:"object",properties:{content:{type:"string",maxLength:MAX_CONTENT}},required:["content"],additionalProperties:false}};
function validatePlan(plan,message,threadId){
 if(!object(plan)||plan.version!==1||!uuid(plan.id)||plan.threadId!==threadId||plan.localMessageId!==message?.id||plan.requestId!==message.requestId
  ||!Number.isSafeInteger(plan.revision)||plan.revision<1||!Number.isSafeInteger(plan.originalBytes)||typeof plan.source?.toolCallId!=="string"
  ||!['drafting','pending','implemented','feedback','dismissed','superseded','interrupted'].includes(plan.status))throw Error("计划不属于当前回复");
 contentOf(plan.content);if(sha(plan.content)!==plan.sha256)throw Error("计划保存内容无法核对");
 return plan;
}
function finishPlan(message,status){
 const plan=message.proposedPlan;if(plan?.status!=="drafting")return;
 plan.status=status==="complete"?"pending":"interrupted";plan.revision++;plan.updatedAt=Date.now();
}
function createProposedPlans({home,store,running,events,emit,ipcMain,trusted,runReply,hydrate}){
 const directory=path.join(home,"rea-chat-plans-v1");
 function privateDirectory(filename,create=false){
  if(create)fs.mkdirSync(filename,{recursive:true,mode:0o700});
  const stat=fs.lstatSync(filename);if(!stat.isDirectory()||stat.isSymbolicLink()||process.getuid?.()!=null&&stat.uid!==process.getuid()||(stat.mode&0o077)!==0)throw Error("计划存储暂不可用");
 }
 function fileOf(threadId,planId,create=false){
  if(!uuid(threadId)||!uuid(planId))throw Error("计划标识无效");privateDirectory(directory,create);
  const threadDirectory=path.join(directory,threadId),planDirectory=path.join(threadDirectory,planId);
  privateDirectory(threadDirectory,create);privateDirectory(planDirectory,create);return path.join(planDirectory,"PLAN.md");
 }
 function writeNew(plan){const filename=fileOf(plan.threadId,plan.id,true);fs.writeFileSync(filename,plan.content,{mode:0o600,flag:"wx"});}
 function readFile(plan){
  const filename=fileOf(plan.threadId,plan.id),fd=fs.openSync(filename,fs.constants.O_RDONLY|fs.constants.O_NOFOLLOW);
  try{const stat=fs.fstatSync(fd);if(!stat.isFile()||stat.size>MAX_CONTENT||(stat.mode&0o077)!==0||process.getuid?.()!=null&&stat.uid!==process.getuid())throw Error("计划文件无法读取");
   const bytes=fs.readFileSync(fd),content=new TextDecoder("utf-8",{fatal:true}).decode(bytes);contentOf(content);
   if(sha(content)!==plan.sha256)throw Error("计划文件已变化，请重新查看后再试");return content;
  }finally{fs.closeSync(fd);}
 }
 function checked(event,input,{editable=false}={}){
  trusted(event);if(!object(input)||![input.id,input.messageId,input.planId].every(uuid)||!Number.isSafeInteger(input.expectedRevision))throw Error("计划请求标识无效");
  if(event.sender.isDestroyed()||!events.isReader(event.sender,input.id))throw Error("请返回当前聊天后再操作计划");
  const thread=store.read(input.id),message=thread.messages.find(message=>message.id===input.messageId),plan=validatePlan(message?.proposedPlan,message,input.id);
  if(plan.id!==input.planId||plan.revision!==input.expectedRevision)throw Error("计划版本已变化，请重新打开后再试");
  if(editable&&(thread.archived||thread.messages.at(-1)?.id!==message.id||message.status!=="complete"||plan.status!=="pending"||running.has(thread.id)))throw Error("当前计划不能编辑或再次实施");
  return{thread,message,plan};
 }
 function announce(sender,thread,message){emit(sender,{type:"plan-updated",threadId:thread.id,messageId:message.id,requestId:message.requestId,plan:message.proposedPlan,operationId:randomUUID(),updatedAt:thread.updatedAt});}
 ipcMain.handle("rea:chat:plan:read",(event,input)=>{if(Object.keys(input??{}).some(key=>!["id","messageId","planId","expectedRevision"].includes(key)))throw Error("计划读取参数无效");const {plan}=checked(event,input);return{...plan,content:readFile(plan)};});
 ipcMain.handle("rea:chat:plan:draft",(event,input)=>{
  if(Object.keys(input??{}).some(key=>!["id","messageId","planId","expectedRevision","draft"].includes(key)))throw Error("计划回答草稿参数无效");
  const {thread,message}=checked(event,input,{editable:true});
  const questions=[{id:"implement-plan",options:[{label:"implement-plan"}],isOther:true,isMultiSelect:false}];
  const draft=require("./rea-chat-user-input.cjs").checkedDraft(questions,input.draft);
  const saved=store.update(thread.id,t=>{const plan=t.messages.find(m=>m.id===message.id).proposedPlan;plan.answerDraft=draft;plan.draftRevision=(plan.draftRevision??0)+1;plan.updatedAt=Date.now();});
  const result=saved.messages.find(m=>m.id===message.id);announce(event.sender,saved,result);return result.proposedPlan;
 });
 ipcMain.handle("rea:chat:plan:save",(event,input)=>{
  if(Object.keys(input??{}).some(key=>!["id","messageId","planId","expectedRevision","content"].includes(key)))throw Error("计划保存参数无效");
  const {thread,message,plan}=checked(event,input,{editable:true}),content=contentOf(input.content),previous=readFile(plan);if(content===previous)return plan;
  const filename=fileOf(thread.id,plan.id),temporary=filename+"."+randomUUID()+".tmp",digest=sha(content);let renamed=false;
  try{fs.writeFileSync(temporary,content,{mode:0o600,flag:"wx"});const fd=fs.openSync(temporary,"r");try{fs.fsyncSync(fd);}finally{fs.closeSync(fd);}
   fs.renameSync(temporary,filename);renamed=true;
   const saved=store.update(thread.id,t=>{const m=t.messages.find(m=>m.id===message.id),p=validatePlan(m.proposedPlan,m,t.id);if(p.revision!==plan.revision||p.status!=="pending")throw Error("计划版本已变化，未保存");p.content=content;p.sha256=digest;p.revision++;p.updatedAt=Date.now();});
   const result=saved.messages.find(m=>m.id===message.id);announce(event.sender,saved,result);return result.proposedPlan;
  }catch(error){if(renamed)try{if(sha(fs.readFileSync(filename))===digest)fs.writeFileSync(filename,previous,{mode:0o600});}catch{}throw error;}
  finally{try{fs.unlinkSync(temporary);}catch(e){if(e.code!=="ENOENT")throw e;}}
 });
 ipcMain.handle("rea:chat:plan:decision",(event,input)=>{
  if(Object.keys(input??{}).some(key=>!["id","messageId","planId","expectedRevision","action","feedback","nativeContexts"].includes(key))||!['implement','feedback','dismiss'].includes(input?.action))throw Error("计划决定无效");
  const {thread,message,plan}=checked(event,input,{editable:true});
  if(input.action==="dismiss"){
   const saved=store.update(thread.id,t=>{const m=t.messages.find(m=>m.id===message.id);m.proposedPlan.status="dismissed";m.proposedPlan.revision++;m.proposedPlan.updatedAt=Date.now();t.collaborationMode="default";});
   announce(event.sender,saved,saved.messages.find(m=>m.id===message.id));return hydrate(saved);
  }
  const content=readFile(plan),feedback=input.action==="feedback"?contentOf(input.feedback).trim():null;
  const decision={planId:plan.id,messageId:message.id,requestId:message.requestId,revision:plan.revision,sha256:plan.sha256,
   branchRevision:thread.replyVariants?.revision??0,messageCount:thread.messages.length,action:input.action,content,
   text:input.action==="implement"?`PLEASE IMPLEMENT THIS PLAN:\n${content}`:feedback};
  return runReply(event,{id:thread.id,text:decision.text,nativeContexts:input.nativeContexts},false,false,null,null,decision);
 });
 return{definition,finish:finishPlan,
  propose(input,{threadId,requestId,assistantId,toolCallId,signal}){
   if(!object(input)||Object.keys(input).some(key=>key!=="content"))throw Error("方案参数无效");const content=contentOf(input.content),task=running.get(threadId);
   if(!task||task.requestId!==requestId||signal?.aborted||typeof toolCallId!=="string"||!toolCallId||toolCallId.length>512)throw Error("方案已不属于正在进行的回复");
   const plan={version:1,id:randomUUID(),threadId,localMessageId:assistantId,requestId,status:"drafting",content,sha256:sha(content),originalSha256:sha(content),originalBytes:Buffer.byteLength(content),revision:1,createdAt:Date.now(),updatedAt:Date.now(),source:{toolCallId,tool:"propose_plan"}};
   const current=store.read(threadId),message=current.messages.find(m=>m.id===assistantId&&m.requestId===requestId);
   if(!message||message.status!=="streaming"||message.proposedPlan)throw Error("本回复已有待实施方案");writeNew(plan);
   store.update(threadId,t=>{const m=t.messages.find(m=>m.id===assistantId&&m.requestId===requestId);if(!m||m.proposedPlan)throw Error("本回复方案已变化");m.proposedPlan=plan;});
   emit(task.sender,{type:"proposed-plan",threadId,requestId,assistantId,proposedPlan:plan});
   return{status:"complete",source:"proposed-plan",planId:plan.id,assistantId,toolCallId,awaitingNextRound:true,content};
  },
  commit(thread,decision,user,assistant){
   const message=thread.messages.at(-1),plan=validatePlan(message?.proposedPlan,message,thread.id);
   if(message.id!==decision.messageId||message.requestId!==decision.requestId||thread.messages.length!==decision.messageCount||(thread.replyVariants?.revision??0)!==decision.branchRevision
    ||plan.id!==decision.planId||plan.revision!==decision.revision||plan.status!=="pending"||plan.sha256!==decision.sha256||readFile(plan)!==decision.content)throw Error("计划已离开当前分支，未开启新回合");
   plan.status=decision.action==="implement"?"implemented":"feedback";plan.revision++;plan.updatedAt=Date.now();
   plan.followUp={userMessageId:user.id,assistantId:assistant.id,requestId:assistant.requestId,contentSha256:decision.sha256,source:decision.action==="implement"?"plan_implementation":"plan_feedback"};
   if(decision.action==="implement")thread.collaborationMode="default";
   user.submissionSource=plan.followUp.source;user.planSource={messageId:message.id,planId:plan.id,sha256:decision.sha256};
  },
  supersede(thread){for(const message of thread.messages){const plan=message.proposedPlan;if(plan?.status==="pending"){plan.status="superseded";plan.revision++;plan.updatedAt=Date.now();}}},
  fork(source,target){const ids=new Map();for(const message of target.messages){const plan=message.proposedPlan;if(!plan)continue;validatePlan(plan,message,source.id);const observed=(message.research??[]).find(row=>row.tool==="propose_plan"&&row.result?.toolCallId===plan.source.toolCallId&&row.result?.planId===plan.id);
   if(!observed||sha(observed.result.content)!==plan.originalSha256)throw Error("原方案的工具来源无法核对，未创建新分支");
   const content=readFile(plan),oldId=plan.id;plan.threadId=target.id;plan.id=randomUUID();ids.set(oldId,plan.id);observed.result.planId=plan.id;plan.content=content;plan.sha256=sha(content);if(plan.status==="drafting")plan.status="interrupted";writeNew(plan);}
   for(const message of target.messages)if(ids.has(message.planSource?.planId))message.planSource.planId=ids.get(message.planSource.planId);
  }
 };
}
module.exports={definition,contentOf,validatePlan,finishPlan,createProposedPlans};
