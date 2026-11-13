"use strict";
const {mapChannelReceipt,publicChannelReceipts,publicOutputDeliveryAttempts}=require("./rea-channel-receipts.cjs");
const {mapTextPartReceiptCollection,publicTextPartReceipts}=require("./rea-channel-receipt-parts.cjs");
const fs=require("node:fs"),path=require("node:path"),http=require("node:http"),os=require("node:os"),crypto=require("node:crypto");
const {createPlatform}=require("./rea-message-channels-platforms.cjs");
const {ownCleanup,isClosing}=require("./rea-native-lifetime.cjs");
const {namespacePaths,createLazySafeStorage}=require("./rea-storage-namespace.cjs");
const {createNativeSecretCodec,isNativeCiphertext}=require("./rea-channel-secret-codec.cjs");
const {MAX_REPLY_BYTES,checkReplyText,replyPage}=require("./rea-channel-reply-text.cjs");
const {createQrAuth}=require("./rea-message-channels-qr.cjs");
const {createChannelFailureNotices,publicFailureNotice}=require("./rea-channel-failure-notices.cjs");
const {createChannelStartup}=require("./rea-channel-startup.cjs");
const {outputMetadataPolicy}=require("./rea-channel-output-policy.cjs");
const IPC="chatnpd:message-channels",KINDS=new Set(["api","wechat","feishu","dingtalk","qq","wecom","telegram","discord","slack"]),MAX_BODY=42*1024*1024,MAX_RECEIPTS=3000;
let hostProvider=null,installed=null;
const originalCreationPermits=new Map();
const hash=v=>crypto.createHash("sha256").update(typeof v==="string"?v:JSON.stringify(v)).digest("hex");
function channelReplyText(reply,config){
  // Only explicitly classified public channel content can enter this policy.
  // Legacy desktop replies contain only final text; do not guess private reasoning from prose.
  if(!Array.isArray(reply.channelContent))return withBotPrefix(reply.text,config);
  if(reply.channelContent.length>64)throw fail("reply_too_large","频道公开内容超过保存范围");
  const values=[];for(const item of reply.channelContent){if(!item||typeof item.text!=="string"||!["final","tool","reasoning"].includes(item.type))throw fail("reply_invalid","频道公开内容格式无效");if(item.type==="tool"&&config.filterTools!==false||item.type==="reasoning"&&config.filterThinking!==false)continue;values.push(item.text);}return withBotPrefix(values.join("\n\n"),config);
}
function withBotPrefix(text,config){const prefix=typeof config?.botPrefix==="string"?config.botPrefix.trim():"";return prefix&&typeof text==="string"&&text.trim()?prefix+" "+text:text;}
function fail(code,message,status=400){return Object.assign(new Error(message),{code,status});}
function boundedAsync(operation,{timeoutMs=2500,signal}={}){
  return new Promise((resolve,reject)=>{
    let done=false,timer;
    const finish=(error,value)=>{if(done)return;done=true;clearTimeout(timer);signal?.removeEventListener("abort",abort);error?reject(error):resolve(value);};
    const abort=()=>finish(fail("closing","频道服务已关闭，操作未提交",503));
    if(signal?.aborted)return abort();signal?.addEventListener("abort",abort,{once:true});
    timer=setTimeout(()=>finish(fail("secret_timeout","系统异步加密响应超时，请稍后重试；原配置保持不变",503)),Math.max(1,Math.min(10000,timeoutMs)));
    Promise.resolve().then(()=>{if(done||signal?.aborted)throw fail("closing","频道服务已关闭，操作未提交",503);return operation();}).then(value=>finish(null,value),error=>finish(error));
  });
}
function createSecretCodec(electron,storagePaths,{timeoutMs=2500,waitMs=500}={}){
  const storage=createLazySafeStorage(electron,{expectedSessionData:storagePaths.sessionData,waitMs}),lifetime=new AbortController();
  const native=createNativeSecretCodec(electron,storagePaths,{timeoutMs});
  const ready=async()=>{if(!await storage.isAsyncEncryptionAvailable())throw fail("secret_storage_unavailable","系统异步加密服务尚未就绪，请稍后重试；原配置保持不变",503);lifetime.signal.throwIfAborted();};
  const wrap=operation=>boundedAsync(operation,{timeoutMs,signal:lifetime.signal});
  return {
    async encode(value){return wrap(async()=>{lifetime.signal.throwIfAborted();const result=await native.encode(value);lifetime.signal.throwIfAborted();return result;});},
    async decode(value){return wrap(async()=>{if(isNativeCiphertext(value)){const result=await native.decode(value);lifetime.signal.throwIfAborted();return result;}await ready();const result=await storage.decryptStringAsync(Buffer.from(value,"base64"));lifetime.signal.throwIfAborted();if(typeof result?.result!=="string")throw fail("secret_unavailable","频道凭据无法解密，请重新填写",503);return result.result;});},
    diagnostics(){return {...storage.diagnostics(),native:native.diagnostics()};},
    dispose(){lifetime.abort();storage.dispose();native.dispose();}
  };
}
function id(value,label="标识"){if(typeof value!=="string"||!value.trim()||value.length>256||/[\x00-\x1f\x7f]/.test(value))throw fail("invalid_id",label+"无效");return value.trim();}
function titlePart(value,max){const part=value.slice(0,max);return /[\uD800-\uDBFF]$/.test(part)?part.slice(0,-1):part;}
function channelSessionTitle(name,actorId){const suffix=" · "+titlePart(actorId,40);return titlePart(name,160-suffix.length)+suffix;}
function localFrame(event){try{const f=event.senderFrame,u=new URL(f?.url);return f===event.sender?.mainFrame&&u.protocol==="app:"&&u.host==="-"&&u.pathname==="/index.html";}catch{return false;}}
function secureDir(directory){fs.mkdirSync(directory,{recursive:true,mode:0o700});const st=fs.lstatSync(directory);if(!st.isDirectory()||st.isSymbolicLink()||st.uid!==process.getuid?.()&&(process.getuid?.()!=null))throw fail("unsafe_storage","频道存储目录不安全");fs.chmodSync(directory,0o700);}
function atomicWrite(filename,data){const temp=filename+"."+crypto.randomUUID()+".tmp";fs.writeFileSync(temp,JSON.stringify(data),{mode:0o600,flag:"wx"});try{fs.renameSync(temp,filename);}catch(e){fs.rmSync(temp,{force:true});throw e;}}
function readState(filename){try{const st=fs.lstatSync(filename);if(!st.isFile()||st.isSymbolicLink()||st.size>16*1024*1024)throw fail("unsafe_storage","频道状态文件不安全");return JSON.parse(fs.readFileSync(filename,"utf8"));}catch(e){if(e.code==="ENOENT")return null;throw e;}}
function setDesktopHostProvider(provider){hostProvider=typeof provider==="function"?provider:null;}
function currentDesktopHost(){const h=hostProvider?.();if(typeof h?.dispatchChannelAction!=="function"||h.signal?.aborted)throw fail("desktop_unavailable","ChatNPD 桌面会话服务尚未就绪",503);h.assertCurrent?.();return h;}
const CHANNEL_ACTION_TYPE="chatnpd.channels.desktop_action";
const CHANNEL_ACTION_FIELDS={create:["cwd","title","mode"],list:[],verify:["sessionId"],resume:["sessionId","cwd"],send:["sessionId","text","clientMessageId","createdAt","attachmentTicket"],status:["sessionId","turnId"],stop:["sessionId","turnId"],outputs:["sessionId","turnId","clientMessageId"],approvals:["sessionId","turnId","clientMessageId"],approve:["sessionId","turnId","clientMessageId","approvalId","approved"],inputs:["sessionId","turnId","clientMessageId"],"input-draft":["sessionId","turnId","clientMessageId","inputId","draft","expectedDraftToken"],"input-answer":["sessionId","turnId","clientMessageId","inputId","draft","expectedDraftToken"],"form-read":["sessionId","turnId","clientMessageId","inputId","formToken","schema","createdAt","expiresAt"],"form-draft":["sessionId","turnId","clientMessageId","inputId","formToken","schema","createdAt","expiresAt","fieldName","value","expectedDraftToken"],"form-answer":["sessionId","turnId","clientMessageId","inputId","formToken","schema","createdAt","expiresAt","action","expectedDraftToken","expectedContent","scopeReplyPermit"]};
function channelWorkInputDraft(value){
  const record=value=>value!=null&&typeof value==="object"&&!Array.isArray(value);
  if(!record(value)||Object.keys(value).some(key=>!["questionIndex","answers"].includes(key))||!Array.isArray(value.answers)||value.answers.length<1||value.answers.length>16||!Number.isInteger(value.questionIndex)||value.questionIndex<0||value.questionIndex>=value.answers.length)throw fail("channel_user_input_unavailable","工作会话回答草稿无效",409);
  const answers=value.answers.map(answer=>{
    if(!record(answer)||Object.keys(answer).some(key=>!["selectedOptionId","freeformText"].includes(key))||answer.selectedOptionId!=null&&(typeof answer.selectedOptionId!=="string"||!answer.selectedOptionId.trim()||answer.selectedOptionId.length>500||answer.selectedOptionId.includes("\0"))||answer.freeformText!=null&&(typeof answer.freeformText!=="string"||answer.freeformText.length>4000||answer.freeformText.includes("\0")))throw fail("channel_user_input_unavailable","工作会话回答须为一个选项或允许的文字",409);
    return {selectedOptionId:answer.selectedOptionId??null,freeformText:answer.freeformText??null};
  });
  return {questionIndex:value.questionIndex,answers};
}
function channelActionPayload(request){
  const operation=request?.operation,fields=Object.hasOwn(CHANNEL_ACTION_FIELDS,operation)?CHANNEL_ACTION_FIELDS[operation]:null;
  if(!fields)throw fail("invalid_operation","未知桌面频道操作");
  const allowed=new Set(["operation","type","actionPermit","creationPermit",...fields]);
  if(Object.keys(request).some(key=>!allowed.has(key)))throw fail("invalid_operation","桌面频道参数无效");
  const payload={operation};for(const key of fields)if(request[key]!==undefined)payload[key]=request[key];
  if(operation!=="list"&&operation!=="create")id(payload.sessionId,"桌面 Session ID");
  if (["form-read","form-draft","form-answer"].includes(operation)) {
    if (!payload.sessionId.startsWith("chat:") || !/^[0-9a-f-]{36}$/i.test(payload.sessionId.slice(5))
        || !/^[0-9a-f-]{36}$/i.test(payload.turnId??"") || !/^[0-9a-f-]{36}$/i.test(payload.inputId??"")
        || !/^channel:[0-9a-f-]{36}$/i.test(payload.clientMessageId??"") || !/^[a-f0-9]{64}$/.test(payload.formToken??"")
        || !payload.schema || typeof payload.schema!=="object" || Array.isArray(payload.schema) || payload.schema.type!=="object"
        || Buffer.byteLength(JSON.stringify(payload.schema))>65536 || !Number.isSafeInteger(payload.createdAt)
        || !Number.isSafeInteger(payload.expiresAt) || payload.createdAt<0 || payload.expiresAt<=payload.createdAt)
      throw fail("channel_form_unavailable","插件表单来源参数无效",409);
    if(operation!=="form-read"&&!/^[a-f0-9]{64}$/.test(payload.expectedDraftToken??""))throw fail("channel_form_unavailable","插件草稿版本无效",409);
    if(operation==="form-draft"&&(typeof payload.fieldName!=="string"||!payload.fieldName||payload.fieldName.length>200||payload.fieldName.includes("\0")
        || payload.value===undefined || Buffer.byteLength(JSON.stringify(payload.value))>65536))throw fail("channel_form_unavailable","插件字段参数无效",409);
    if(operation==="form-answer"&&(!["accept","decline","cancel"].includes(payload.action)||!/^[0-9a-f-]{36}$/i.test(payload.scopeReplyPermit??"")
        || payload.action!=="accept"&&payload.expectedContent!==undefined||payload.action==="accept"&&(!payload.expectedContent||typeof payload.expectedContent!=="object"||Array.isArray(payload.expectedContent)
        ||Buffer.byteLength(JSON.stringify(payload.expectedContent))>65536)))throw fail("channel_form_unavailable","插件表单决定参数无效",409);
  }
  if(["status","stop","outputs","approvals","approve","inputs","input-draft","input-answer"].includes(operation))id(payload.turnId,"桌面回合 ID");
  if(["outputs","approvals","approve","inputs","input-draft","input-answer"].includes(operation))id(payload.clientMessageId,"频道原消息 ID");
  if(["input-draft","input-answer"].includes(operation)){
    if(!/^[a-f0-9]{8}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{12}$/i.test(payload.inputId??"")||typeof payload.expectedDraftToken!=="string"||!/^[a-f0-9]{64}$/.test(payload.expectedDraftToken))throw fail("channel_user_input_unavailable","工作会话回答标识已失效",409);
    payload.draft=channelWorkInputDraft(payload.draft);
  }
  if(operation==="approve"){id(payload.approvalId,"审批请求 ID");if(typeof payload.approved!=="boolean")throw fail("invalid_approval","审批决定无效");}
  if(operation==="create"||payload.cwd!==undefined){if(typeof payload.cwd!=="string"||!path.isAbsolute(payload.cwd)||payload.cwd.length>4096||/[\0\r\n]/.test(payload.cwd))throw fail("invalid_workspace","频道工作目录无效");}
  if(operation==="create"&&payload.mode!==undefined&&!["chat","work"].includes(payload.mode))throw fail("invalid_session_mode","请选择聊天或工作会话");
  if(operation==="create"&&(typeof payload.title!=="string"||!payload.title.trim()||payload.title.length>160))throw fail("invalid_title","频道会话名称无效");
  if(operation==="send"&&(typeof payload.text!=="string"||!payload.text.trim()&&!payload.attachmentTicket||payload.text.length>24000||!Number.isSafeInteger(payload.createdAt)||payload.createdAt<0))throw fail("invalid_text","频道消息无效");
  if(operation==="send"){id(payload.clientMessageId,"频道消息 ID");if(payload.attachmentTicket!==undefined&&(!/^[a-f0-9-]{36}$/.test(payload.attachmentTicket)))throw fail("invalid_attachments","频道附件归属无效");}
  return payload;
}
async function withOriginalChannelActionPermit(ownerId,request,invoke){
  if(!Number.isInteger(ownerId)||ownerId<=0)throw fail("desktop_unavailable","ChatNPD 主窗口尚未就绪",503);
  const payload=channelActionPayload(request),permit=crypto.randomBytes(32).toString("base64url");
  if(payload.attachmentTicket)require("./rea-channel-attachments.cjs").bindChannelAttachments(payload.attachmentTicket,ownerId,payload);
  originalCreationPermits.set(permit,{ownerId,digest:hash(payload),expiresAt:Date.now()+15000});
  try{return await invoke({...payload,type:CHANNEL_ACTION_TYPE,actionPermit:permit});}
  finally{originalCreationPermits.delete(permit);}
}
function claimOriginalChannelAction(ownerId,request){
  const payload=channelActionPayload(request),entry=originalCreationPermits.get(request?.actionPermit);
  if(!entry||entry.ownerId!==ownerId||entry.expiresAt<Date.now()||entry.digest!==hash(payload))throw fail("operation_owner_invalid","此请求没有本机消息频道授权",403);
  originalCreationPermits.delete(request.actionPermit);return true;
}
async function withOriginalCreationPermit(ownerId,request,invoke){
  return withOriginalChannelActionPermit(ownerId,{operation:"create",cwd:request.cwd,title:request.title},action=>invoke({...action,type:"chatnpd.channels.create_session",creationPermit:action.actionPermit}));
}
function claimOriginalCreation(ownerId,request){return claimOriginalChannelAction(ownerId,{operation:"create",cwd:request?.cwd,title:request?.title,actionPermit:request?.creationPermit});}
function createDesktopAdapter(getHost=currentDesktopHost){
  const check=h=>{h.assertCurrent?.();if(h.signal?.aborted)throw fail("desktop_changed","桌面会话服务已变化",503);};
  const annotate=(error,result)=>Object.assign(error,{sessionId:result?.sessionId,turnId:result?.turnId,firstTurnStatus:result?.firstTurnStatus,firstTurnMessage:result?.firstTurnMessage,operationRejected:result?.status==="error"});
  const dispatch=async(h,payload)=>{check(h);const result=await h.dispatchChannelAction(channelActionPayload(payload));try{check(h);}catch(error){throw annotate(error,result);}if(result?.status==="error"){const missingRollout=payload.operation==="resume"&&typeof result.message==="string"&&result.message.trim().endsWith("no rollout found for thread id "+payload.sessionId);throw annotate(fail(missingRollout?"session_unavailable":result.code??"desktop_operation_failed",missingRollout?"该桌面聊天没有可恢复的本地记录，绑定未保存。请在桌面选择已有历史的聊天后重新绑定。":result.message??"桌面操作失败",missingRollout?404:503),result);}return result;};
  const verify=async sessionId=>{const h=getHost(),result=await dispatch(h,{operation:"verify",sessionId});if(result?.status!=="ready"||result.sessionId!==sessionId||result.available!==true)throw fail("session_unavailable","请选择已在本机加载的桌面聊天",404);return true;};
  return {
    ready(){try{const h=getHost();check(h);return typeof h.dispatchChannelAction==="function";}catch{return false;}},
    async list(){const h=getHost(),result=await dispatch(h,{operation:"list"});if(result?.status!=="ready"||!Array.isArray(result.sessions))throw fail("desktop_changed","桌面聊天列表未确认",503);return result.sessions;},
    verify,
    async resume({sessionId,cwd}){const h=getHost(),result=await dispatch(h,{operation:"resume",sessionId,...cwd===undefined?{}:{cwd}});if(result?.status!=="ready"||result.sessionId!==sessionId||result.available!==true)throw fail("session_unavailable","桌面聊天尚未恢复，请稍后重试",503);return sessionId;},
    async create({cwd,title,signal,mode="work"}){
      const h=getHost();check(h);signal?.throwIfAborted();let result;
      try{result=await dispatch(h,{operation:"create",cwd,title,mode});}
      catch(error){if(error.operationRejected)throw error;throw annotate(fail("creation_unconfirmed","同一桌面会话的创建结果未确认，请在桌面检查",503),error);}
      if(signal?.aborted)throw annotate(fail("creation_unconfirmed","已停止等待；桌面会话的创建结果需要确认",503),result);
      const details=result?.firstTurnMessage?"："+result.firstTurnMessage:"";
      if(result?.status!=="created"||typeof result.sessionId!=="string"||!["not-requested","accepted"].includes(result.firstTurnStatus))throw annotate(fail("creation_unconfirmed","同一桌面会话的创建结果未确认，请在桌面检查"+details,503),result);
      try{const loaded=await dispatch(h,{operation:"verify",sessionId:result.sessionId});if(loaded?.status!=="ready"||loaded.sessionId!==result.sessionId||loaded.available!==true)throw fail("creation_unconfirmed","新建桌面聊天尚未加载",503);}
      catch(error){throw annotate(fail("creation_unconfirmed",error.message,503),result);}
      return result.sessionId;
    },
    async send({sessionId,text,clientMessageId,onProgress,signal,attachmentTicket}){
      const h=getHost();check(h);signal?.throwIfAborted();let accepted;
      try{accepted=await dispatch(h,{operation:"send",sessionId,text,clientMessageId,createdAt:Date.now(),...(attachmentTicket?{attachmentTicket}:{})});}
      catch(error){if(error.turnId)await onProgress?.({turnId:error.turnId,status:"running"});if(error.operationRejected)throw error;throw annotate(fail("send_unconfirmed","桌面未确认消息执行结果，请在对应聊天检查",503),error);}
      const turnId=accepted?.turnId;if(typeof turnId==="string")await onProgress?.({turnId,status:"running"});
      if(accepted?.status!=="accepted"||accepted.sessionId!==sessionId||typeof turnId!=="string")throw annotate(fail("send_unconfirmed",accepted?.message??"消息的桌面执行结果未确认，请在桌面检查",503),accepted);
      // The renderer RPC ends at admission. Native performs bounded, sequential reads.
      return await new Promise((resolve,reject)=>{
        let timer,deadline,settled=false;
        const finish=(error,value)=>{if(settled)return;settled=true;clearTimeout(timer);clearTimeout(deadline);signal?.removeEventListener("abort",abort);error?reject(error):resolve(value);};
        const abort=()=>finish(annotate(fail("execution_unconfirmed","已停止等待；桌面回合可能仍在执行，请在桌面检查",503),{sessionId,turnId}));
        const inspect=async()=>{if(settled)return;try{
          const result=await dispatch(h,{operation:"status",sessionId,turnId});if(settled)return;
          if(result?.sessionId!==sessionId||result.turnId!==turnId)throw fail("execution_unconfirmed","桌面回合状态未确认",503);
          if(["running","pending"].includes(result.status)){const approvals=await this.approvals({sessionId,turnId,clientMessageId});if(settled)return;const inputStatus=await this.inputStatus({sessionId,turnId,clientMessageId});if(settled)return;await onProgress?.({turnId,status:"running",approvals,inputs:inputStatus.inputs,forms:inputStatus.forms??[],formSettlements:inputStatus.formSettlements??[],desktopOnlyNotice:inputStatus.desktopOnlyNotice});if(settled)return;}
          if(result.status==="completed")return finish(null,{turnId,text:typeof result.text==="string"?result.text:"",status:"completed",...(Array.isArray(result.channelContent)?{channelContent:result.channelContent}:{}),...result.replyError?{replyError:result.replyError}:{}});
          if(result.status==="failed")return finish(annotate(fail(result.code??"turn_failed",result.message??"桌面回合失败",503),{sessionId,turnId}));
          if(!["running","pending"].includes(result.status))throw fail("execution_unconfirmed","桌面回合状态未确认",503);
          timer=setTimeout(inspect,400);timer.unref?.();
        }catch(error){finish(annotate(fail("execution_unconfirmed",error.message??"桌面回合状态未确认",503),{sessionId,turnId}));}};
        deadline=setTimeout(()=>finish(annotate(fail("execution_unconfirmed","等待回复超时；桌面回合可能仍在执行，请在桌面检查",503),{sessionId,turnId})),10*60*1000);deadline.unref?.();signal?.addEventListener("abort",abort,{once:true});if(signal?.aborted)abort();else inspect();
      });
    },
    async inputStatus(reference){
      if(reference.sessionId.startsWith("chat:")){try{
        const status=require("./rea-channel-chat-user-input.cjs").channelChatUserInputs().status(reference);
        if(!status.desktopOnlyNotice)return {...status,forms:[]};
        try{const formStatus=await require("./rea-channel-chat-elicitation-registry.cjs").channelChatElicitationService().read(reference);
          if(formStatus?.forms?.length)return {inputs:[],forms:formStatus.forms,formSettlements:formStatus.settledFormIds??[]};
          return {inputs:[],forms:[],formSettlements:formStatus?.settledFormIds??[],desktopOnlyNotice:formStatus?.desktopOnlyNotice??status.desktopOnlyNotice};
        }catch{return {inputs:[],forms:[],desktopOnlyNotice:status.desktopOnlyNotice};}
      }catch(error){if(error.code==="channel_user_input_unavailable")return {inputs:[],forms:[]};throw error;}}
      const result=await dispatch(getHost(),{operation:"inputs",...reference});
      if(result?.status!=="ready"||result.sessionId!==reference.sessionId||result.turnId!==reference.turnId||!Array.isArray(result.inputs)||result.inputs.length>16)throw fail("channel_user_input_unavailable","工作会话待答问题未确认，请在桌面查看",409);
      if(result.desktopOnlyNotice!==undefined&&(typeof result.desktopOnlyNotice!=="string"||!result.desktopOnlyNotice.trim()||result.desktopOnlyNotice.length>300||result.desktopOnlyNotice.includes("\0")||result.inputs.length))throw fail("channel_user_input_unavailable","工作会话桌面回答状态未确认",409);
      return {inputs:result.inputs,...result.desktopOnlyNotice?{desktopOnlyNotice:result.desktopOnlyNotice}:{}};
    },
    async formDraftRequest(input){return dispatch(getHost(),input);},
    async inputs(reference){return (await this.inputStatus(reference)).inputs;},
    async draftInput(input){
      if(input.sessionId.startsWith("chat:"))return require("./rea-channel-chat-user-input.cjs").channelChatUserInputs().draft(input);
      const result=await dispatch(getHost(),{operation:"input-draft",...input});
      if(result?.handled!==true||result.sessionId!==input.sessionId||result.turnId!==input.turnId||result.inputId!==input.inputId||typeof result.draftToken!=="string"||!/^[a-f0-9]{64}$/.test(result.draftToken))throw fail("channel_user_input_unavailable","工作会话回答草稿保存结果未确认",409);
      return {...result,draft:channelWorkInputDraft(result.draft)};
    },
    async answerInput(input){
      if(input.sessionId.startsWith("chat:"))return require("./rea-channel-chat-user-input.cjs").channelChatUserInputs().answer(input);
      const result=await dispatch(getHost(),{operation:"input-answer",...input});
      if(result?.handled!==true||result.sessionId!==input.sessionId||result.turnId!==input.turnId||result.inputId!==input.inputId)throw fail("channel_user_input_unavailable","工作会话回答结果未确认，请在桌面检查；不会重复提交",409);
      return result;
    },
    async outputs({sessionId,turnId,clientMessageId}){
      if(sessionId.startsWith("chat:"))return require("./rea-channel-result-files.cjs").readChannelChatOutputs({sessionId,turnId,clientMessageId});
      const h=getHost(),result=await dispatch(h,{operation:"outputs",sessionId,turnId,clientMessageId});
      if(result?.status!=="ready"||result.sessionId!==sessionId||result.turnId!==turnId||!Array.isArray(result.outputs))throw fail("channel_result_file","原工作回合的输出文件尚未确认",409);return result;
    },
    async approvals({sessionId,turnId,clientMessageId}){
      if(sessionId.startsWith("chat:")){
        try{return require("./rea-channel-chat-approvals.cjs").channelChatApprovals().pending({sessionId,turnId,clientMessageId});}
        catch(error){if(error.code==="channel_approval_unavailable")return [];throw error;}
      }
      const h=getHost(),result=await dispatch(h,{operation:"approvals",sessionId,turnId,clientMessageId});
      if(result?.status!=="ready"||result.sessionId!==sessionId||result.turnId!==turnId||!Array.isArray(result.approvals))throw fail("channel_approval_unavailable","桌面审批状态未确认",409);return result.approvals;
    },
    async approve({sessionId,turnId,clientMessageId,approvalId,approved}){
      if(sessionId.startsWith("chat:"))return require("./rea-channel-chat-approvals.cjs").channelChatApprovals().decide({sessionId,turnId,clientMessageId,approvalId,approved});
      const h=getHost(),result=await dispatch(h,{operation:"approve",sessionId,turnId,clientMessageId,approvalId,approved});
      if(result?.status!=="approval-handled"||result.sessionId!==sessionId||result.turnId!==turnId||result.approved!==approved)throw fail("channel_approval_unavailable","桌面审批结果未确认，请打开原聊天检查",409);return {handled:true,approved,approvalId,turnId};
    },
    async stop({sessionId,turnId}){const h=getHost(),result=await dispatch(h,{operation:"stop",sessionId,turnId});if(result?.status!=="stop-requested"||result.sessionId!==sessionId||result.turnId!==turnId)throw fail("execution_unconfirmed","停止请求未确认，请在桌面检查",503);return result;}
  };
}
function createService({directory,desktop,secretCodec,fetch,WebSocket,cryptoTimeoutMs=3000}){
  secureDir(directory);const filename=path.join(directory,"channels.json"),stored=readState(filename);
  const replyDirectory=path.join(directory,"replies");
  const messageRecords=require("./rea-channel-message-records.cjs").createMessageRecords(directory);
  const resultFiles=require("./rea-channel-result-files.cjs").createResultFiles(directory),deliveryContexts=new Map();
  const removeMessageRecord=r=>{if(r.replyStored)try{fs.rmSync(replyFile(r),{force:true});}catch{}try{messageRecords.remove(r);}catch{}try{resultFiles.remove(r);}catch{}deliveryContexts.delete(r.id);};
  const replyFile=r=>{if(typeof r.id!=="string"||!/^[0-9a-f-]{36}$/.test(r.id))throw fail("reply_storage","频道回复记录标识无效",503);return path.join(replyDirectory,r.id+".txt");};
  function storeReply(r,text){
    checkReplyText(text);secureDir(replyDirectory);const file=replyFile(r),temp=file+"."+crypto.randomUUID()+".tmp";
    try{fs.writeFileSync(temp,text,{mode:0o600,flag:"wx"});fs.renameSync(temp,file);}finally{fs.rmSync(temp,{force:true});}
    delete r.reply;r.replyStored=true;r.replyBytes=Buffer.byteLength(text,"utf8");r.replyCharacters=text.length;
  }
  function readReply(r){
    if(!r.replyStored)return typeof r.reply==="string"?r.reply:"";
    const root=fs.lstatSync(replyDirectory);if(!root.isDirectory()||root.isSymbolicLink()||process.getuid?.()!=null&&root.uid!==process.getuid())throw fail("reply_storage","频道完整回复目录不可用，请在桌面聊天查看",503);
    const file=replyFile(r),before=fs.lstatSync(file);
    if(!before.isFile()||before.isSymbolicLink()||before.size>MAX_REPLY_BYTES||process.getuid?.()!=null&&before.uid!==process.getuid())throw fail("reply_storage","频道完整回复存储不可用，请在桌面聊天查看",503);
    const bytes=fs.readFileSync(file),after=fs.lstatSync(file);
    if(before.ino!==after.ino||before.dev!==after.dev||before.mtimeMs!==after.mtimeMs||bytes.length!==after.size||after.isSymbolicLink())throw fail("reply_storage","频道完整回复在读取期间变化，请重试",503);
    return new TextDecoder("utf-8",{fatal:true}).decode(bytes);
  }
  let state=stored?.version===1?stored:{version:1,channels:[],bindings:[],receipts:[]};
  const savedStartupChannels=state.channels.filter(channel=>channel.enabled===true);
  for(const r of state.receipts??[]){delete r.waitingForApproval;delete r.waitingForInput;if(r.noticeDeliveryStatus==="pending"){r.noticeDeliveryStatus="unconfirmed";r.noticeDeliveryError="上次失败提醒送达结果未确认，请在桌面查看；不会自动重发提醒。";}if(["queued","running"].includes(r.status)){r.status="unconfirmed";r.error="上次桌面执行结果未确认，请检查对应聊天";}if(r.stopStatus==="requesting"){r.stopStatus="unconfirmed";r.stopError="上次停止请求结果未确认，请在桌面检查对应回合。";}if(r.status==="unconfirmed"&&!r.sessionId&&!r.turnId)r.creationAttempted=true;}
  const runtimes=new Map(),queues=new Map(),threadQueues=new Map(),jobs=new Map(),stops=new Map(),epochs=new Map(),lifetime=new AbortController();let closed=false;
  let restoringSaved=null,savedRestorationStarted=false;
  const assertOpen=()=>{if(closed)throw fail("closing","频道服务已关闭，操作未提交",503);};
  const crypt=operation=>boundedAsync(operation,{timeoutMs:cryptoTimeoutMs,signal:lifetime.signal});
  const epoch=id=>{const value=(epochs.get(id)??0)+1;epochs.set(id,value);return value;};
  const persist=()=>{if(closed)return;const removed=state.receipts.slice(0,Math.max(0,state.receipts.length-MAX_RECEIPTS)),retained=state.receipts.slice(-MAX_RECEIPTS);atomicWrite(filename,{...state,receipts:retained});state.receipts=retained;for(const r of removed)removeMessageRecord(r);};
  const commitChannels=channels=>{assertOpen();const next={...state,channels,receipts:state.receipts.slice(-MAX_RECEIPTS)};atomicWrite(filename,next);state=next;};
  const qrAuth=createQrAuth({fetch,encode:value=>crypt(()=>secretCodec.encode(value))});
  const channel=channelId=>{const c=state.channels.find(c=>c.id===channelId);if(!c)throw fail("channel_not_found","频道不存在",404);return c;};
  const credentials=async c=>{const next={...c};if(c.kind==="api")next.apiKey=c.key?await crypt(()=>secretCodec.decode(c.key)):"";else next.appSecret=c.secret?await crypt(()=>secretCodec.decode(c.secret)):"";assertOpen();if(state.channels.find(item=>item.id===c.id)!==c)throw fail("channel_changed","频道配置已变化，请重试",409);return next;};
  const outputAvailable=(receiptId,channelId)=>{
    const context=deliveryContexts.get(receiptId),runtime=runtimes.get(channelId);
    return !!context&&context.runtime===runtime&&runtime?.status==="connected"&&!runtime?.abort?.signal.aborted&&typeof runtime?.adapter?.sendOutput==="function"&&(typeof runtime.adapter.canSendOutput!=="function"||runtime.adapter.canSendOutput(context.event)===true);
  };
  function outputPolicy(receiptId,channelId,file){
    const c=state.channels.find(c=>c.id===channelId);if(!c)return {available:false,reason:"原频道已移除，文件回传不可用。"};
    const metadata=outputMetadataPolicy(c.kind,file);if(!metadata.available)return metadata;
    if(!outputAvailable(receiptId,channelId))return {available:false,reason:"原平台消息或连接已失效，原件仍可保存到本机。"};
    const context=deliveryContexts.get(receiptId);
    if(typeof context.runtime.adapter.outputPolicy==="function"){
      const policy=context.runtime.adapter.outputPolicy(context.event,file);
      if(policy?.available!==true)return {available:false,reason:typeof policy?.reason==="string"&&policy.reason.length<=1000?policy.reason:"此原件暂时不能发回原平台，可以先保存到本机。"};
    }
    return {available:true,reason:null};
  }
  const outputReceiptQueries=require("./rea-channel-output-receipt-query.cjs").createOutputReceiptQueries({getState:()=>state,getContext:id=>deliveryContexts.get(id),getRuntime:id=>runtimes.get(id),getChannel:channel,authorize,assertOpen,persist});
  const publicOutputFiles=(receiptId,channelId,files)=>(files??[]).map(file=>{const receipt=state.receipts.find(row=>row.id===receiptId),attempt=receipt?.outputDeliveries?.[file.id];return{...file,outputAvailability:outputPolicy(receiptId,channelId,file),
    ...(receipt&&state.channels.find(row=>row.id===channelId)?.kind==="dingtalk"&&attempt?.status==="sent"?{receiptStatusQuery:outputReceiptQueries.project(receipt,file.id)}:{})};});
  const publicReceipt=({id,channelId,actorId,conversationId,messageId,platformReceipt,textPartReceipts,sessionId,turnId,firstTurnStatus,firstTurnMessage,status,deliveryStatus,error,deliveryError,deliveryParts,replyError,replyBytes,replyCharacters,stopStatus,stopError,stopRequestedAt,stopUpdatedAt,inputPreview,inputCharacters,inputStored,inputAttachments,outputFiles,outputFileWarnings,outputDeliveries,waitingForApproval,controlCommand,canceledQueuedMessages,noticeText,noticeDeliveryStatus,noticeDeliveryError,createdAt,updatedAt})=>({id,channelId,actorId,conversationId,sessionId,turnId,firstTurnStatus,firstTurnMessage,status,deliveryStatus,error,deliveryError,deliveryParts,replyError,replyBytes,replyCharacters,stopStatus,stopError,stopRequestedAt,stopUpdatedAt,inputPreview,inputCharacters,inputStored,inputAttachments,outputFiles:publicOutputFiles(id,channelId,outputFiles),outputFileWarnings,outputDeliveries:publicOutputDeliveryAttempts({outputDeliveries}),platformReceipts:{...publicChannelReceipts({id,channelId,actorId,conversationId,messageId,deliveryStatus,platformReceipt,outputDeliveries},state.channels.find(c=>c.id===channelId)?.kind),textParts:publicTextPartReceipts({id,channelId,actorId,conversationId,messageId,deliveryStatus,textPartReceipts},state.channels.find(c=>c.id===channelId)?.kind)},canSendOutput:outputAvailable(id,channelId),waitingForApproval,approvals:approvalControl.publicRequests(id),...userInputSummary(id),controlCommand,canceledQueuedMessages,...noticeText?{notice:{text:noticeText,deliveryStatus:noticeDeliveryStatus,error:noticeDeliveryError}}:{},canStop:!controlCommand&&status==="running"&&!!sessionId&&!!turnId&&jobs.has(id)&&!stopStatus,createdAt,updatedAt});
  const history=input=>{assertOpen();const page=require("./rea-channel-history.cjs").channelHistoryPage(state,input,{retainedLimit:MAX_RECEIPTS});return {...page,receipts:page.receipts.map(publicReceipt)};};
  const snapshot=()=>({desktopReady:desktop.ready(),channels:state.channels.map(c=>({id:c.id,kind:c.kind,name:c.name,appId:c.appId,baseUrl:c.baseUrl,filterTools:c.filterTools!==false,filterThinking:c.filterThinking!==false,botPrefix:c.botPrefix??"",hasSecret:!!c.secret,hasApiKey:!!c.key,allowFrom:c.allowFrom,cwd:c.cwd,allowNewSessions:c.allowNewSessions,sessionMode:c.sessionMode??"work",requireMention:c.requireMention,enabled:c.enabled,status:runtimes.get(c.id)?.status??"disconnected",detail:runtimes.get(c.id)?.detail??"未连接",recoveryAction:runtimes.get(c.id)?.recoveryAction??null,endpoint:runtimes.get(c.id)?.endpoint??null})),accessRequests:accessRequests.publicRequests(state.channels),bindings:state.bindings.map(b=>({...b})),receipts:state.receipts.slice(-40).reverse().map(publicReceipt)});
  function config(input){
    if(!KINDS.has(input.kind))throw fail("invalid_kind","请选择支持的频道类型");
    const sessionMode=input.sessionMode===undefined?"work":input.sessionMode;if(!["chat","work"].includes(sessionMode))throw fail("invalid_session_mode","请选择聊天或工作会话");
    const name=id(input.name??({api:"通用 API",wechat:"微信",feishu:"飞书",dingtalk:"钉钉",qq:"QQ",wecom:"企业微信",telegram:"Telegram",discord:"Discord",slack:"Slack"}[input.kind]),"频道名称");
    const allowFrom=Array.isArray(input.allowFrom)?[...new Set(input.allowFrom.map(x=>id(x,"用户标识")))]:[];if(allowFrom.length>100)throw fail("allowlist_too_large","允许名单最多 100 人");
    let cwd=sessionMode==="chat"?os.homedir():input.cwd?.trim()||os.homedir();if(sessionMode==="work"&&(!path.isAbsolute(cwd)||!fs.statSync(cwd).isDirectory()))throw fail("invalid_workspace","工作目录必须为本机已存在的绝对目录");
    return {name,kind:input.kind,sessionMode,appId:typeof input.appId==="string"?input.appId.trim().slice(0,256):"",allowFrom,cwd,allowNewSessions:input.allowNewSessions!==false,requireMention:input.requireMention!==false,filterTools:input.filterTools!==false,filterThinking:input.filterThinking!==false,botPrefix:typeof input.botPrefix==="string"?input.botPrefix.trim().slice(0,64):"",baseUrl:input.kind==="wechat"?require("./rea-message-channels-qr.cjs").ilinkBase(input.baseUrl):undefined,enabled:input.enabled===true};
  }
  async function stopRuntime(channelId){const r=runtimes.get(channelId);if(r){r.apiKey=null;r.adapter?.stop();r.abort?.abort();if(r.server)await new Promise(resolve=>{r.server.close(()=>resolve());r.server.closeAllConnections?.();});if(runtimes.get(channelId)===r)runtimes.delete(channelId);}return snapshot();}
  async function disconnect(channelId){epoch(channelId);return stopRuntime(channelId);}
  async function save(input,owner){assertOpen();const v=config(input),old=input.id?channel(input.id):null;const grant=input.qrSessionId?qrAuth.consume(input.qrSessionId,owner,{kind:v.kind,channelId:old?.id??null,revision:old?hash(old):null}):null;if(grant){v.appId=grant.appId;if(grant.baseUrl)v.baseUrl=grant.baseUrl;if(!old&&!v.allowFrom.length&&grant.allowActor)v.allowFrom=[id(grant.allowActor,"扫码用户标识")];}if(old&&old.kind!==v.kind)throw fail("kind_immutable","已创建频道不能修改平台类型");const c={...old,...v,id:old?.id??crypto.randomUUID(),...(grant?{secret:grant.secret}:{})};if(!grant&&v.kind!=="api"&&typeof input.appSecret==="string"&&input.appSecret.trim()){if(v.kind==="slack")require("./rea-message-channels-slack.cjs").credentials(input.appSecret.trim());c.secret=await crypt(()=>secretCodec.encode(input.appSecret.trim()));}if(!old&&v.kind==="api")c.key=await crypt(()=>secretCodec.encode(crypto.randomBytes(32).toString("base64url")));assertOpen();if(old&&channel(old.id)!==old)throw fail("channel_changed","频道配置已变化，请重试",409);if(old)await disconnect(old.id);assertOpen();if(old&&channel(old.id)!==old)throw fail("channel_changed","频道配置已变化，请重试",409);commitChannels(old?state.channels.map(item=>item===old?c:item):[...state.channels,c]);if(grant)qrAuth.markSaved(input.qrSessionId,owner);return snapshot();}
  const bindingKey=(channelId,actorId,conversationId)=>hash([channelId,actorId,conversationId]);
  function authorize(c,event){if(!c.enabled)throw fail("channel_disabled","频道未启用",403);if(!c.allowFrom.includes(event.actorId))throw fail("actor_forbidden","该用户未获频道授权",403);if(event.group&&c.requireMention&&!event.mentioned)throw fail("mention_required","群消息需要提及机器人",403);}
  async function bind({channelId,actorId,conversationId,sessionId}){
    assertOpen();const c=channel(channelId);actorId=id(actorId,"用户标识");conversationId=id(conversationId,"平台会话标识");sessionId=id(sessionId,"桌面 Session ID");
    if(!c.allowFrom.includes(actorId))throw fail("actor_forbidden","请先将该用户添加到允许名单",403);
    const key=bindingKey(channelId,actorId,conversationId);if(queues.has(key))throw fail("binding_busy","此平台会话正在处理消息，请稍后再绑定",409);
    let verified;
    try{verified=await desktop.verify(sessionId);}catch(error){if(error.code!=="session_unavailable"||error.status!==404||typeof desktop.resume!=="function")throw error;verified=false;}
    if(verified===false&&typeof desktop.resume==="function"){await desktop.resume({sessionId});verified=await desktop.verify(sessionId);}
    if(verified!==true)throw fail("session_unavailable","桌面聊天尚未恢复，请稍后再绑定",404);
    assertOpen();if(channel(channelId)!==c)throw fail("channel_changed","频道配置已变化，请重试",409);
    if(queues.has(key))throw fail("binding_busy","此平台会话正在处理消息，请稍后再绑定",409);
    state.bindings=state.bindings.filter(b=>b.key!==key);state.bindings.push({key,channelId,actorId,conversationId,sessionId,createdAt:Date.now()});persist();return snapshot();
  }

  function authorizedReceipt(channelId,actorId,messageId,pageOptions){const r=state.receipts.find(r=>r.channelId===channelId&&r.actorId===actorId&&r.messageId===messageId);if(!r)throw fail("receipt_not_found","消息记录不存在",404);let reply={};if(r.status==="completed"){if(r.replyError)reply={text:"",replyError:r.replyError};else try{reply=replyPage(readReply(r),pageOptions);}catch(cause){if(cause.code==="reply_page_invalid")throw fail(cause.code,cause.message);reply={text:"",replyError:{code:"reply_storage",message:"频道完整回复暂时无法读取，请在桌面聊天查看"}};}}return {receiptId:r.id,messageId:r.messageId,sessionId:r.sessionId,turnId:r.turnId,status:r.status,deliveryStatus:r.deliveryStatus,outputFiles:publicOutputFiles(r.id,channelId,r.outputFiles),outputFileWarnings:r.outputFileWarnings??[],outputDeliveries:publicOutputDeliveryAttempts(r),platformReceipts:{...publicChannelReceipts(r,channel(channelId).kind),textParts:publicTextPartReceipts(r,channel(channelId).kind)},waitingForApproval:r.waitingForApproval===true,approvals:approvalControl.publicRequests(r.id),...userInputSummary(r.id),...reply,...publicFailureNotice(r)?{notice:publicFailureNotice(r)}:{},error:r.error,deliveryError:r.deliveryError,deliveryParts:r.deliveryParts,firstTurnStatus:r.firstTurnStatus,firstTurnMessage:r.firstTurnMessage,stopStatus:r.stopStatus,stopError:r.stopError,stopRequestedAt:r.stopRequestedAt,stopUpdatedAt:r.stopUpdatedAt};}
  async function stopReceipt({channelId,receiptId,actorId}){
    assertOpen();const c=channel(id(channelId,"频道标识"));receiptId=id(receiptId,"消息记录标识");
    if(actorId!==undefined){actorId=id(actorId,"用户标识");authorize(c,{actorId});}
    const r=state.receipts.find(item=>item.id===receiptId&&item.channelId===channelId&&(actorId===undefined||item.actorId===actorId));
    if(!r)throw fail("receipt_not_found","消息记录不存在",404);
    const result=()=>authorizedReceipt(channelId,r.actorId,r.messageId);
    if(["completed","failed","stopped","canceled"].includes(r.status))return {status:"not-running",receipt:result()};
    if(stops.has(r.id))return stops.get(r.id);
    if(r.stopStatus==="requested")return {status:"stop-requested",receipt:result(),duplicate:true};
    if(r.stopStatus==="unconfirmed")throw fail("stop_unconfirmed","停止结果尚未确认，请在桌面检查对应回合；不会重复发送停止请求。",409);
    if(r.status!=="running"||!r.sessionId||!r.turnId||!jobs.has(r.id))throw fail("turn_not_ready","此消息尚未开始执行或回合状态待确认，请在桌面检查后再停止。",409);
    if(typeof desktop.stop!=="function"||!desktop.ready())throw fail("desktop_unavailable","桌面停止服务尚未就绪，请在对应聊天停止。",503);
    const sessionId=r.sessionId,turnId=r.turnId;
    r.stopStatus="requesting";r.stopRequestedAt=Date.now();r.stopUpdatedAt=r.stopRequestedAt;persist();
    const pending=Promise.resolve().then(async()=>{let deadline;
      try{
        const stopped=await Promise.race([Promise.resolve().then(()=>desktop.stop({sessionId,turnId})),new Promise((_,reject)=>{deadline=setTimeout(()=>reject(fail("execution_unconfirmed","停止请求响应超时，请在桌面检查对应回合。",503)),15000);deadline.unref?.();})]);assertOpen();
        if(stopped?.status!=="stop-requested"||stopped.sessionId!==sessionId||stopped.turnId!==turnId)throw fail("execution_unconfirmed","停止请求结果未确认，请在桌面检查对应回合。",503);
        if(r.stopStatus==="requesting")r.stopStatus="requested";
        r.stopUpdatedAt=Date.now();persist();return {status:["completed","failed"].includes(r.status)?"not-running":"stop-requested",receipt:result()};
      }catch(error){
        if(r.status==="stopped")return {status:"stop-requested",receipt:result()};
        if(["completed","failed"].includes(r.status))return {status:"not-running",receipt:result()};
        if(r.stopStatus==="requesting"){r.stopStatus="unconfirmed";r.stopError="停止结果尚未确认，请在桌面检查对应回合；不会自动重复请求。";r.stopUpdatedAt=Date.now();persist();}
        throw fail("stop_unconfirmed",r.stopError??"该回合状态已变化，请在桌面检查停止结果。",503);
      }finally{clearTimeout(deadline);stops.delete(r.id);}
    });stops.set(r.id,pending);return pending;
  }
  const approvalControl=require("./rea-channel-approvals.cjs").createChannelApprovals({getState:()=>state,getRuntime:channelId=>runtimes.get(channelId),authorize,desktop,persist,storeReply,readReceipt:authorizedReceipt,jobs});
  const userInputControl=require("./rea-channel-user-input.cjs").createChannelUserInput({getState:()=>state,getRuntime:channelId=>runtimes.get(channelId),authorize,desktop,persist,storeReply,storeInput:messageRecords.save,removeInput:messageRecords.remove,readReceipt:authorizedReceipt,jobs});
  const mcpFormInput=require("./rea-channel-mcp-form-input.cjs").createChannelMcpFormInput({getState:()=>state,getRuntime:channelId=>runtimes.get(channelId),authorize,forms:{read:reference=>require("./rea-channel-chat-elicitation-registry.cjs").channelChatElicitationService().read(reference),save:(reference,input)=>require("./rea-channel-chat-elicitation-registry.cjs").channelChatElicitationService().save(reference,input),answer:(reference,input)=>require("./rea-channel-chat-elicitation-registry.cjs").channelChatElicitationService().answer(reference,input)},persist,storeReply,storeInput:messageRecords.save,removeInput:messageRecords.remove,readReceipt:authorizedReceipt,jobs});
  function userInputSummary(receiptId){const userInputRequests=userInputControl.publicRequests(receiptId),desktopInputNotice=userInputControl.publicDesktopNotice(receiptId),mcpForms=mcpFormInput.publicForms(receiptId);return {waitingForInput:userInputRequests.length>0||!!desktopInputNotice||mcpForms.length>0,userInputRequests,mcpForms,...desktopInputNotice?{desktopInputNotice}:{}};}
  const accessRequests=require("./rea-channel-access-requests.cjs").createChannelAccessRequests({getState:()=>state,persist});
  async function decideAccessRequest({channelId,requestId,approved}){assertOpen();if(typeof approved!=="boolean")throw fail("invalid_access_decision","访问申请处理参数无效");const c=channel(channelId);const row=accessRequests.take(requestId);if(row.channelId!==channelId){state.accessRequests.push(row);throw fail("access_request_not_found","该访问申请不属于此频道",404);}
    if(approved&&!c.allowFrom.includes(row.actorId)){if(c.allowFrom.length>=100){state.accessRequests.push(row);throw fail("allowlist_too_large","允许名单最多 100 人");}commitChannels(state.channels.map(item=>item===c?{...c,allowFrom:[...c.allowFrom,row.actorId]}:item));}else persist();return snapshot();}
  const failureNotices=createChannelFailureNotices({getChannel:channel,getRuntime:channelId=>runtimes.get(channelId),isClosed:()=>closed,persist});
  async function admit(channelId,event){
    const c=channel(channelId);event={...event,actorId:id(event.actorId,"发送者"),conversationId:id(event.conversationId,"平台会话"),messageId:id(event.messageId,"消息 ID")};authorize(c,event);
    if(event.attachments!=null&&c.kind!=="api")throw fail("invalid_attachments","此平台附件应由原消息服务读取");
    const apiAttachments=require("./rea-channel-attachments.cjs").readApiChannelAttachments(event.attachments);
    if(typeof event.text!=="string"||!event.text.trim()&&!event.media?.length&&!apiAttachments.files.length||event.text.length>24000)throw fail("invalid_text","请输入 1–24000 字的文本消息");event.text=event.text.trim();
    const digest=hash([event.actorId,event.conversationId,event.text,event.sessionId??null,...event.media?.length?[event.media]:[],...apiAttachments.manifest.length?[apiAttachments.manifest]:[]]),old=state.receipts.find(r=>r.channelId===channelId&&r.messageId===event.messageId);
    if(old?.controlCommand==="mcp-form")return mcpFormInput.handleMessage(c,event,runtimes.get(channelId));
    if(old?.controlCommand==="user-input")return userInputControl.handleMessage(c,event,runtimes.get(channelId));
    if(old){if(old.actorId!==event.actorId||old.digest!==digest)throw fail("message_conflict","该消息 ID 已用于另一条消息",409);return {...authorizedReceipt(channelId,event.actorId,event.messageId),duplicate:true};}
    const key=bindingKey(channelId,event.actorId,event.conversationId),binding=state.bindings.find(b=>b.key===key);
    if(event.sessionId&&event.sessionId!==binding?.sessionId)throw fail("session_forbidden","需要在 ChatNPD 桌面绑定该平台用户与会话",403);
    if(!binding&&!c.allowNewSessions)throw fail("binding_required","请在桌面绑定聊天后重试",403);
    const unresolvedCreation=!binding&&state.receipts.find(item=>item.channelId===channelId&&item.actorId===event.actorId&&item.conversationId===event.conversationId&&item.creationAttempted&&item.status==="unconfirmed");
    if(unresolvedCreation)throw fail("binding_required",unresolvedCreation.sessionId?"已有桌面 Session "+unresolvedCreation.sessionId+"，请在桌面恢复并绑定后再发送":"此前的桌面会话创建结果未确认，请在桌面检查后再绑定",409);
    if(!desktop.ready())throw fail("desktop_unavailable","ChatNPD 桌面会话服务尚未就绪",503);
    const inputRuntime=runtimes.get(channelId);if(inputRuntime){const formAnswer=await mcpFormInput.handleMessage(c,event,inputRuntime);if(formAnswer)return formAnswer;const answered=await userInputControl.handleMessage(c,event,inputRuntime);if(answered)return answered;}
    if(state.receipts.filter(r=>r.channelId===channelId&&["queued","running"].includes(r.status)).length>=50)throw fail("queue_full","该频道等待处理的消息过多，请稍后重试",429);
    const r={id:crypto.randomUUID(),channelId,actorId:event.actorId,conversationId:event.conversationId,messageId:event.messageId,digest,status:"queued",deliveryStatus:"pending",createdAt:Date.now(),updatedAt:Date.now(),inputAttachments:(event.media?.length??0)+apiAttachments.files.length};messageRecords.save(r,event.text);state.receipts.push(r);try{persist();}catch(error){state.receipts=state.receipts.filter(value=>value!==r);messageRecords.remove(r);throw error;}
    const previous=queues.get(key)??Promise.resolve();const run=previous.catch(()=>{}).then(async()=>{
      if(r.status==="canceled"){jobs.delete(r.id);return;}
      const runtime=runtimes.get(channelId);if(!runtime||closed){r.status="failed";r.error="频道已断开，消息未发送";persist();return;}
      let attachmentTicket;
      try{
        authorize(channel(channelId),event);let b=state.bindings.find(b=>b.key===key);
        let attachmentFiles=apiAttachments.files;if(event.media?.length||attachmentFiles.length){if(event.media?.length){if(typeof runtime.adapter?.readAttachments!=="function")throw fail("attachments_not_supported","此频道的附件读取尚未接入",400);attachmentFiles=await runtime.adapter.readAttachments(event);}runtime.abort.signal.throwIfAborted();authorize(channel(channelId),event);if(r.status==="canceled")return;require("./rea-channel-attachments.cjs").validateRawChannelAttachments(attachmentFiles,b?b.sessionId.startsWith("chat:")?"chat":"work":c.sessionMode??"work");}
        if(!b){const unresolved=state.receipts.find(item=>item!==r&&item.channelId===channelId&&item.actorId===event.actorId&&item.conversationId===event.conversationId&&item.creationAttempted&&item.status==="unconfirmed");if(unresolved)throw fail("binding_required","此前的桌面会话创建结果未确认，请恢复并绑定后再发送",409);runtime.abort.signal.throwIfAborted();r.creationAttempted=true;r.updatedAt=Date.now();persist();const sessionId=await desktop.create({cwd:c.cwd,title:channelSessionTitle(c.name,event.actorId),signal:runtime.abort.signal,mode:c.sessionMode??"work"});b={key,channelId,actorId:event.actorId,conversationId:event.conversationId,sessionId,createdAt:Date.now()};state.bindings.push(b);persist();}
        r.sessionId=b.sessionId;r.updatedAt=Date.now();persist();
        if(attachmentFiles?.length)attachmentTicket=require("./rea-channel-attachments.cjs").stageChannelAttachments({sessionId:b.sessionId,clientMessageId:"channel:"+r.id,files:attachmentFiles,directory,isCurrent:()=>!closed&&r.status!=="canceled"&&runtimes.get(channelId)===runtime&&!runtime.abort.signal.aborted&&channel(channelId)===c});
        // Different platform users may be explicitly bound to one desktop Session.
        // Serializing by its native ID prevents simultaneous turn starts from those bindings.
        const prior=threadQueues.get(b.sessionId)??Promise.resolve();
        const task=prior.catch(()=>{}).then(async()=>{if(r.status==="canceled")throw fail("turn_canceled","尚未开始的频道消息已取消");runtime.abort.signal.throwIfAborted();authorize(channel(channelId),event);r.status="running";r.updatedAt=Date.now();persist();return desktop.send({sessionId:b.sessionId,text:event.text,clientMessageId:"channel:"+r.id,...(attachmentTicket?{attachmentTicket}:{}),signal:runtime.abort.signal,onProgress:async progress=>{r.turnId=progress.turnId;r.updatedAt=Date.now();persist();if(Array.isArray(progress.approvals))await approvalControl.sync(r,event,runtime,progress.approvals);if(Array.isArray(progress.forms))await mcpFormInput.sync(r,event,runtime,progress.forms,progress.formSettlements??[]);if(Array.isArray(progress.inputs))await userInputControl.sync(r,event,runtime,progress.inputs,progress.desktopOnlyNotice??null);}});});
        threadQueues.set(b.sessionId,task);let reply;try{reply=await task;}finally{if(threadQueues.get(b.sessionId)===task)threadQueues.delete(b.sessionId);}
        r.status="completed";r.turnId=reply.turnId;if(r.stopStatus){r.stopStatus="completed";delete r.stopError;r.stopUpdatedAt=Date.now();}r.updatedAt=Date.now();
        try{reply={...reply,text:channelReplyText(reply,c)};if(reply.replyError)throw fail("reply_too_large","完整回复超过频道 1 MiB 文字上限，请在桌面聊天查看；不会截断或重复执行回合",413);storeReply(r,reply.text);}catch(cause){const known=["reply_too_large","reply_invalid"].includes(cause.code);r.replyError={code:known?cause.code:"reply_storage",message:known?cause.message:"频道完整回复暂时无法保存，请在桌面聊天查看"};r.deliveryStatus="failed";r.deliveryError=r.replyError.message;}
        try{if(typeof desktop.outputs==="function"){
          const files=await desktop.outputs({sessionId:r.sessionId,turnId:r.turnId,clientMessageId:"channel:"+r.id});
          assertOpen();if(!state.receipts.includes(r)||state.channels.find(item=>item.id===channelId)!==c||runtimes.get(channelId)!==runtime||runtime.abort.signal.aborted)throw fail("channel_changed","频道在读取输出期间变化，文件未保存");
          resultFiles.save(r,files);if(r.outputFiles.length)deliveryContexts.set(r.id,{event,runtime});
        }}catch{r.outputFileWarnings=["此回合输出文件暂时无法读取，请在对应桌面聊天查看。"];}
        persist();
        if(!r.replyError&&c.kind==="api")r.deliveryStatus="available";
        else if(!r.replyError){try{const delivery=await runtime.adapter.reply(event,reply.text||"该回合已完成，没有文本回复。",r.id);if(state.receipts.includes(r)){const collection=mapTextPartReceiptCollection({platform:c.kind,receipt:r,event,delivery});if(collection)r.textPartReceipts=collection;}
          assertOpen();if(!state.receipts.includes(r)||state.channels.find(item=>item.id===channelId)!==c||runtimes.get(channelId)!==runtime||runtime.abort.signal.aborted||!c.enabled||!c.allowFrom.includes(event.actorId))throw fail("channel_changed","原频道连接或消息已变化，回复交付结果未确认；不会自动重发。");
          const platformReceipt=mapChannelReceipt({platform:c.kind,receipt:r,event,delivery,kind:"text"});if(!platformReceipt)throw fail("delivery_unconfirmed","平台回复结果未确认，请检查原会话；不会自动重发。");r.platformReceipt=platformReceipt;r.deliveryStatus="sent";if(Number.isSafeInteger(delivery?.sentParts)&&Number.isSafeInteger(delivery?.totalParts))r.deliveryParts={sentParts:delivery.sentParts,totalParts:delivery.totalParts};}catch(error){if(state.receipts.includes(r)&&error.delivery){const collection=mapTextPartReceiptCollection({platform:c.kind,receipt:r,event,delivery:error.delivery});if(collection)r.textPartReceipts=collection;}r.deliveryStatus="failed";r.deliveryError=error.message;if(error.delivery)r.deliveryParts=error.delivery;}}
      }catch(error){if(r.status==="canceled")return;if(r.status==="completed"){r.deliveryStatus="failed";r.deliveryError=error.code?error.message:"完整回复交付未确认，请在桌面聊天查看；回合已完成。";}else{if(typeof error.sessionId==="string")r.sessionId=error.sessionId;if(typeof error.turnId==="string")r.turnId=error.turnId;if(error.firstTurnStatus!=null)r.firstTurnStatus=error.firstTurnStatus;if(error.firstTurnMessage!=null)r.firstTurnMessage=error.firstTurnMessage;const stopped=["turn_interrupted","turn_canceled"].includes(error.code);r.status=stopped?"stopped":["execution_unconfirmed","send_unconfirmed","creation_unconfirmed","desktop_changed"].includes(error.code)?"unconfirmed":"failed";r.error=stopped?undefined:error.message;r.deliveryStatus=stopped?"canceled":"failed";if(stopped){r.stopStatus="stopped";delete r.stopError;r.stopUpdatedAt=Date.now();}}
        if(["failed","unconfirmed"].includes(r.status))await failureNotices.notify(r,event,runtime);
      }
      finally{approvalControl.clear(r);userInputControl.clear(r);mcpFormInput.clear(r);if(attachmentTicket)require("./rea-channel-attachments.cjs").releaseChannelAttachments(attachmentTicket);r.updatedAt=Date.now();persist();jobs.delete(r.id);}
    });queues.set(key,run);jobs.set(r.id,run);run.finally(()=>{if(queues.get(key)===run)queues.delete(key);}).catch(()=>{});
    return authorizedReceipt(channelId,event.actorId,event.messageId);
  }
  function authenticate(req,c,port,apiKey){const host=req.headers.host;if(!["127.0.0.1:"+port,"localhost:"+port].includes(host)||req.headers.origin)throw fail("request_forbidden","此 API 仅接受本机服务请求",403);if(typeof apiKey!=="string"||!apiKey)throw fail("channel_disconnected","频道已断开",403);const provided=req.headers.authorization,expected="Bearer "+apiKey;if(typeof provided!=="string"||Buffer.byteLength(provided)!==Buffer.byteLength(expected)||!crypto.timingSafeEqual(Buffer.from(provided),Buffer.from(expected)))throw fail("unauthorized","API 密钥无效",401);const actorId=id(req.headers["x-chatnpd-actor"],"X-ChatNPD-Actor");authorize(c,{actorId});return actorId;}
  async function body(req){let size=0,parts=[];for await(const p of req){size+=p.length;if(size>MAX_BODY)throw fail("body_too_large","消息过大",413);parts.push(p);}try{return JSON.parse(Buffer.concat(parts).toString("utf8"));}catch{throw fail("invalid_json","请求必须为 JSON");}}
  const stopCommands=require("./rea-channel-stop-command.cjs").createChannelStopCommands({getState:()=>state,getRuntime:channelId=>runtimes.get(channelId),authorize:(c,e)=>authorize(channel(c.id),e),stopReceipt,persist,storeReply,readReceipt:authorizedReceipt,jobs});
  const newCommands=require("./rea-channel-new-command.cjs").createChannelNewCommands({getState:()=>state,getChannel:channel,getRuntime:channelId=>runtimes.get(channelId),authorize,desktop,persist,storeReply,readReceipt:authorizedReceipt,jobs,queues,threadQueues,bindingKey,titleFor:(c,e)=>channelSessionTitle(c.name,e.actorId),assertOpen});
  async function receivePlatformEvent(channelId,event,runtime){
    assertOpen();if(runtimes.get(channelId)!==runtime||runtime.abort.signal.aborted)throw fail("channel_changed","频道连接已变化",409);
    const c=channel(channelId),e={...event,actorId:id(event.actorId,"发送者"),conversationId:id(event.conversationId,"平台会话"),messageId:id(event.messageId,"消息 ID")};try{authorize(c,e);}catch(cause){if(cause.code==="actor_forbidden"){try{accessRequests.record(c,e);}catch{}}throw cause;}
    if(require("./rea-channel-approvals.cjs").isApprovalCommand(e))return approvalControl.handleCommand(c,e,runtime);
    if(!require("./rea-channel-stop-command.cjs").isStopCommand(e)){
      const canceled=state.receipts.find(item=>item.channelId===channelId&&item.actorId===e.actorId&&item.conversationId===e.conversationId&&item.controlCommand==="stop"&&item.canceledBufferedMessageIds?.includes(e.messageId));
      if(canceled)return {status:"canceled",messageId:e.messageId,canceledByReceiptId:canceled.id,duplicate:true};
      if(require("./rea-channel-new-command.cjs").isNewCommand(e))return newCommands.handle(c,e,runtime);
      return admit(channelId,e);
    }
    return stopCommands.handle(c,e,runtime);
  }
  function pageOptions(url){const keys=[...url.searchParams.keys()];if(keys.some(key=>!["cursor","page_bytes"].includes(key))||new Set(keys).size!==keys.length)throw fail("reply_page_invalid","回复分页参数无效");const values={};for(const [key,target]of [["cursor","cursor"],["page_bytes","pageBytes"]])if(url.searchParams.has(key)){const value=url.searchParams.get(key);if(!/^\d{1,7}$/.test(value))throw fail("reply_page_invalid","回复分页参数须为非负整数");values[target]=Number(value);}return values;}
  async function connect(channelId){
    assertOpen();const c=channel(channelId);if(!c.enabled)throw fail("channel_disabled","请先启用频道",403);if(!c.allowFrom.length)throw fail("allowlist_required","请先填写获准使用频道的用户标识",403);if(!desktop.ready())throw fail("desktop_unavailable","ChatNPD 桌面会话服务尚未就绪",503);const version=epoch(channelId),cfg=await credentials(c);if(epochs.get(channelId)!==version)throw fail("channel_changed","频道连接操作已取消",409);await stopRuntime(channelId);assertOpen();if(epochs.get(channelId)!==version||channel(channelId)!==c)throw fail("channel_changed","频道配置已变化，请重试",409);
    const exclusiveBotId=c.kind==="wecom"?cfg.appId:null;
    if(exclusiveBotId&&[...runtimes].some(([otherId,runtime])=>otherId!==channelId&&runtime.exclusiveBotId===exclusiveBotId))throw fail("bot_already_connected","此企业微信 Bot ID 已由另一频道配置连接，请先断开该配置。",409);
    const r={status:"connecting",detail:"正在连接",abort:new AbortController(),...(exclusiveBotId?{exclusiveBotId}:{})};runtimes.set(channelId,r);
    try{if(c.kind==="api"){
      if(!cfg.apiKey)throw fail("credentials_required","频道缺少已保存的 API 密钥，请重新生成",403);r.apiKey=cfg.apiKey;cfg.apiKey=null;
      const server=http.createServer(async(req,res)=>{const answer=(status,data)=>{res.writeHead(status,{"content-type":"application/json; charset=utf-8","cache-control":"no-store","x-content-type-options":"nosniff"});res.end(JSON.stringify(data));};try{const actorId=authenticate(req,channel(channelId),server.address()?.port,r.apiKey),u=new URL(req.url,"http://127.0.0.1");if(req.method==="POST"&&u.pathname==="/v1/messages"){const value=await body(req);if(value.actorId&&value.actorId!==actorId)throw fail("actor_conflict","发送者与授权请求头不一致",403);return answer(202,await admit(channelId,{...value,actorId}));}const outputPath=u.pathname.match(/^\/v1\/messages\/([^/]+)\/files\/([0-9a-f-]{36})(\/send)?$/i);if(outputPath){const target=authorizedReceipt(channelId,actorId,id(decodeURIComponent(outputPath[1]),"消息 ID")),input={channelId,receiptId:target.receiptId,outputId:outputPath[2]};if(req.method==="GET"&&!outputPath[3]){const file=readOutput(input);res.writeHead(200,{"content-type":file.mimeType,"content-disposition":"attachment; filename*=UTF-8''"+encodeURIComponent(file.name),"content-length":file.content.length,"cache-control":"no-store","x-content-type-options":"nosniff"});res.end(file.content);return;}if(req.method==="POST"&&outputPath[3]){const confirm=await body(req);if(!confirm||Object.keys(confirm).some(key=>key!=="confirmed"))throw fail("channel_result_file","请明确确认文件回传");return answer(200,await sendOutput({...input,confirmed:confirm.confirmed,actorId}));}}const approvalPath=req.method==="POST"?u.pathname.match(/^\/v1\/messages\/([^/]+)\/approve$/):null;if(approvalPath){const target=authorizedReceipt(channelId,actorId,id(decodeURIComponent(approvalPath[1]),"消息 ID")),input=await body(req);if(!input||typeof input!=="object"||Array.isArray(input)||Object.keys(input).some(key=>!["approvalId","approved"].includes(key)))throw fail("invalid_approval","审批参数无效");return answer(200,await approvalControl.decide({channelId,actorId,receiptId:target.receiptId,approvalId:input.approvalId,approved:input.approved}));}const stopPath=req.method==="POST"?u.pathname.match(/^\/v1\/messages\/([^/]+)\/stop$/):null;if(stopPath){if(req.headers["transfer-encoding"]||req.headers["content-length"]&&req.headers["content-length"]!=="0")throw fail("invalid_stop_request","停止接口无需提交聊天或回合参数");const receipt=authorizedReceipt(channelId,actorId,id(decodeURIComponent(stopPath[1]),"消息 ID"));return answer(202,await stopReceipt({channelId,actorId,receiptId:receipt.receiptId}));}if(req.method==="GET"&&u.pathname.startsWith("/v1/messages/")){return answer(200,authorizedReceipt(channelId,actorId,decodeURIComponent(u.pathname.slice(13)),pageOptions(u)));}if(req.method==="GET"&&u.pathname==="/v1/status")return answer(200,{connected:true,desktopReady:desktop.ready()});throw fail("not_found","接口不存在",404);}catch(error){answer(error.status??500,{error:{code:error.code??"internal_error",message:error.code?error.message:"频道请求失败"}});}});
      r.server=server;server.requestTimeout=15000;server.headersTimeout=10000;server.on("error",()=>{r.status="failed";r.detail="本机 API 监听失败";});await new Promise((resolve,reject)=>{server.once("error",reject);server.once("close",()=>reject(fail("channel_changed","频道连接操作已取消",409)));server.listen(0,"127.0.0.1",resolve);});assertOpen();if(epochs.get(channelId)!==version||runtimes.get(channelId)!==r){r.apiKey=null;server.close();server.closeAllConnections?.();throw fail("channel_changed","频道连接操作已取消",409);}r.endpoint="http://127.0.0.1:"+server.address().port;r.status="connected";r.detail="本机 API 已连接";
    }else{
      if(!cfg.appSecret||!["telegram","discord","slack"].includes(c.kind)&&!cfg.appId)throw fail("credentials_required","请填写或扫码取得平台接入凭据",403);
      r.adapter=createPlatform({kind:c.kind,config:cfg,fetch,WebSocket,onState:s=>{if(runtimes.get(channelId)===r)Object.assign(r,s);},onMessage:e=>receivePlatformEvent(channelId,e,r)});r.adapter.start();
    }}catch(error){r.status="failed";r.detail=error.message;throw error;}return snapshot();
  }
  async function setEnabled(channelId,enabled){assertOpen();if(typeof enabled!=="boolean")throw fail("invalid_enabled","频道启停状态无效");const old=channel(channelId),next={...old,enabled};if(!enabled)await disconnect(channelId);assertOpen();if(channel(channelId)!==old)throw fail("channel_changed","频道配置已变化，请重试",409);commitChannels(state.channels.map(c=>c===old?next:c));if(enabled)try{await connect(channelId);}catch(e){const r=runtimes.get(channelId);if(r){r.status="failed";r.detail=e.message;}else runtimes.set(channelId,{status:"failed",detail:e.message});}return snapshot();}
  async function restoreSavedConnections(){
    assertOpen();if(restoringSaved)return restoringSaved;if(savedRestorationStarted)return snapshot();
    if(!desktop.ready())throw fail("desktop_unavailable","ChatNPD 桌面会话服务尚未就绪",503);
    savedRestorationStarted=true;
    restoringSaved=(async()=>{
      for(const saved of savedStartupChannels){
        if(closed)break;
        if(state.channels.find(item=>item.id===saved.id)!==saved||saved.enabled!==true||epochs.has(saved.id)||runtimes.has(saved.id))continue;
        let attemptEpoch;
        try{const pending=connect(saved.id);attemptEpoch=epochs.get(saved.id);await pending;}
        catch(error){
          if(closed||state.channels.find(item=>item.id===saved.id)!==saved||saved.enabled!==true||epochs.get(saved.id)!==attemptEpoch||runtimes.has(saved.id))continue;
          runtimes.set(saved.id,{status:"failed",detail:error.code?error.message:"频道自动连接失败，请检查配置后重新连接"});
        }
      }
      return snapshot();
    })();
    try{return await restoringSaved;}finally{restoringSaved=null;}
  }
  async function qrStart(input,owner){assertOpen();const old=input.channelId?channel(input.channelId):null;if(old&&old.kind!==input.kind)throw fail("kind_immutable","扫码平台与频道不一致");return qrAuth.start({kind:input.kind,channelId:old?.id??null,revision:old?hash(old):null},owner);}
  const qrStatus=(sessionId,owner)=>{assertOpen();return qrAuth.status(sessionId,owner);};
  const qrCancel=(sessionId,owner)=>qrAuth.cancel(sessionId,owner);
  function readOutput(input){
    assertOpen();if(!input||Object.keys(input).some(key=>!["type","channelId","receiptId","outputId"].includes(key)))throw fail("channel_result_file","输出文件参数无效");
    const receipt=require("./rea-channel-message-records.cjs").selectMessageReceipt(state,{type:input.type,channelId:input.channelId,receiptId:input.receiptId});
    if(receipt.status!=="completed")throw fail("channel_result_file","原回合尚未完成");return resultFiles.read(receipt,input.outputId);
  }
  function prepareOutput(input){
    const file=readOutput(input),receipt=require("./rea-channel-message-records.cjs").selectMessageReceipt(state,{type:input.type,channelId:input.channelId,receiptId:input.receiptId});
    const previous=receipt.outputDeliveries?.[file.id];
    const policy=previous?{available:false,reason:previous.status==="sent"?"文件已发送，无需重复发送。":"文件发送结果待确认，请检查原平台；不会重复上传。"}:outputPolicy(receipt.id,receipt.channelId,file);
    return {...policy,name:file.name,bytes:file.bytes,mimeType:file.mimeType};
  }
  async function sendOutput(input){
    assertOpen();if(!input||Object.keys(input).some(key=>!["type","channelId","receiptId","outputId","confirmed","actorId"].includes(key))||input.confirmed!==true)throw fail("channel_result_file","请先确认把此文件发送到原消息平台");
    const receipt=require("./rea-channel-message-records.cjs").selectMessageReceipt(state,{type:input.type,channelId:input.channelId,receiptId:input.receiptId}),context=deliveryContexts.get(receipt.id),c=channel(input.channelId);
    if(input.actorId!=null&&input.actorId!==receipt.actorId)throw fail("channel_result_file","发送者与原消息不一致");authorize(c,{actorId:receipt.actorId});
    const file=resultFiles.read(receipt,input.outputId),previous=receipt.outputDeliveries?.[file.id];if(previous){if(previous.status==="sent")return {sent:true,duplicate:true,platformAccepted:previous.platformAccepted===true};throw fail("channel_result_file","此文件的发送结果尚未确认，请检查原平台；不会重复上传。");}
    const current=()=>{assertOpen();if(receipt.status!=="completed"||!context||runtimes.get(c.id)!==context.runtime||context.runtime.abort.signal.aborted||channel(c.id)!==c)throw fail("channel_result_file","原频道连接或消息已变化，请重新检查");authorize(c,{actorId:receipt.actorId});};current();
    const policy=outputPolicy(receipt.id,c.id,file);if(!policy.available)throw fail("channel_result_file",policy.reason);
    receipt.outputDeliveries??={};
    const attempt={status:"sending",requestedAt:Date.now()};receipt.outputDeliveries[file.id]=attempt;receipt.updatedAt=Date.now();try{persist();}catch(error){delete receipt.outputDeliveries[file.id];throw error;}
    try{current();const delivery=await context.runtime.adapter.sendOutput(context.event,file,receipt.id+":"+file.id);current();if(delivery?.sent!==true)throw fail("channel_result_file","平台未确认文件发送结果");const platformReceipt=mapChannelReceipt({platform:c.kind,receipt,event:context.event,delivery,kind:"output",outputId:file.id});if(!platformReceipt)throw fail("channel_result_file","原消息的文件提交结果未确认；不会重复上传。");attempt.platformReceipt=platformReceipt;attempt.status="sent";attempt.platformAccepted=delivery.platformAccepted===true;attempt.completedAt=Date.now();receipt.updatedAt=Date.now();persist();return {sent:true,duplicate:false,platformAccepted:attempt.platformAccepted};}
    catch(error){attempt.status="unconfirmed";attempt.message="文件发送结果未确认，请检查原平台；不会自动重复上传。";receipt.updatedAt=Date.now();persist();throw fail("channel_result_file",attempt.message);}
  }
  function readMessage(input){
    assertOpen();const r=require("./rea-channel-message-records.cjs").selectMessageReceipt(state,input);
    let original;try{original=messageRecords.read(r);}catch{original={available:false,text:"",message:"频道消息原文暂时无法读取，请打开对应桌面聊天查看。"};}
    const result=authorizedReceipt(r.channelId,r.actorId,r.messageId,{cursor:input.cursor??0});
    return {...result,input:original};
  }
  async function remove(channelId){await disconnect(channelId);const removed=state.receipts.filter(r=>r.channelId===channelId);state.channels=state.channels.filter(c=>c.id!==channelId);state.bindings=state.bindings.filter(b=>b.channelId!==channelId);state.receipts=state.receipts.filter(r=>r.channelId!==channelId);accessRequests.dropChannel(channelId);persist();for(const r of removed)removeMessageRecord(r);return snapshot();}
  async function unbind(key){if(queues.has(key))throw fail("binding_busy","此平台会话正在处理消息，请稍后解除",409);state.bindings=state.bindings.filter(b=>b.key!==key);persist();return snapshot();}
  async function rotateKey(channelId){assertOpen();const c=channel(channelId);if(c.kind!=="api")throw fail("invalid_kind","仅通用 API 支持密钥");const key=crypto.randomBytes(32).toString("base64url"),encoded=await crypt(()=>secretCodec.encode(key));assertOpen();if(channel(channelId)!==c)throw fail("channel_changed","频道配置已变化，请重试",409);await disconnect(channelId);assertOpen();if(channel(channelId)!==c)throw fail("channel_changed","频道配置已变化，请重试",409);commitChannels(state.channels.map(item=>item===c?{...c,key:encoded}:item));return {apiKey:key,state:snapshot()};}
  function close(){closed=true;qrAuth.close();lifetime.abort();for(const [id,r]of runtimes){r.apiKey=null;r.abort?.abort();r.adapter?.stop();r.server?.close();r.server?.closeAllConnections?.();}runtimes.clear();}
  return {prepareOpen:input=>{assertOpen();return require("./rea-channel-desktop-target.cjs").resolveChannelDesktopTarget(state,input);},snapshot,history,readMessage,readOutput,prepareOutput,sendOutput,queryOutputReceipt:outputReceiptQueries.query,approve:input=>approvalControl.decide(input),decideAccessRequest,save,setEnabled,restoreSavedConnections,qrStart,qrStatus,qrCancel,cancelQrOwner:owner=>qrAuth.cancelOwner(owner),connect,disconnect,remove,bind,unbind,rotateKey,admit,stopReceipt,authorizedReceipt,close,listSessions:()=>desktop.list(),waitForReceipt:receiptId=>jobs.get(receiptId)??Promise.resolve(),_state:()=>state};
}
function install(electron,providerHome){
  if(installed)return installed;const {app,ipcMain}=electron;
  const home=providerHome||path.join(path.dirname(app.getPath("userData")),"codex-home"),storagePaths=namespacePaths({dataRoot:path.dirname(home),codexHome:home}),secretCodec=createSecretCodec(electron,storagePaths);
  const qrOwners=new WeakSet(),qrEpochs=new Map();const invalidateQrOwner=owner=>qrEpochs.set(owner,(qrEpochs.get(owner)||0)+1);let service=null,chain=Promise.resolve();const get=()=>service??=createService({directory:path.join(home,"message-channels"),desktop:createDesktopAdapter(),secretCodec});
  const startup=createChannelStartup({initialize:get,ready:()=>!isClosing()&&createDesktopAdapter().ready(),restore:()=>{
    const next=chain.catch(()=>{}).then(()=>get().restoreSavedConnections());chain=next.catch(()=>{});return next;
  },onError:()=>{console.warn("[chatnpd-channels] saved channel startup unavailable; inspect channel status");}});
  app.whenReady().then(()=>startup.start()).catch(()=>{});
  ipcMain.handle(IPC,(event,request)=>{if(!localFrame(event)||isClosing())throw fail("invalid_owner","无效的桌面频道请求",403);if(request?.type==="read-work-attachments")return require("./rea-channel-attachments.cjs").readWorkChannelAttachments(request.ticket,event.sender.id);if(request?.type==="verify-work-attachments")return require("./rea-channel-attachments.cjs").verifyWorkChannelAttachments(request.ticket,event.sender.id);if(request?.type==="read-attachments")return require("./rea-channel-attachments.cjs").readChannelAttachments(request.ticket,event.sender.id);if(request?.type==="claim-original-creation")return claimOriginalCreation(event.sender.id,request);if(request?.type==="claim-original-action")return claimOriginalChannelAction(event.sender.id,request);if(request?.type==="debug-storage"){if(!app.commandLine.hasSwitch("remote-debugging-port"))throw fail("invalid_operation","未知频道操作");return {pid:process.pid,electronVersion:process.versions.electron,...secretCodec.diagnostics()};}const qrOwner=event.sender.id,qrStartEpoch=qrEpochs.get(qrOwner)||0;if(request?.type==="qr-start"&&!qrOwners.has(event.sender)){qrOwners.add(event.sender);event.sender.once("destroyed",()=>{invalidateQrOwner(qrOwner);service?.cancelQrOwner(qrOwner);});}const run=async()=>{const s=get();switch(request?.type){case"status":return s.snapshot();case"history":return s.history(request);case"read-message":return s.readMessage(request);case"save-output":{const original=s.readOutput({...request,type:"read-output"});const {dialog,BrowserWindow}=electron;const choice=await dialog.showSaveDialog(BrowserWindow.fromWebContents(event.sender),{title:"保存频道结果文件",defaultPath:path.join(app.getPath("downloads"),original.name)});if(choice.canceled||!choice.filePath)return {saved:false,canceled:true};const file=s.readOutput({...request,type:"read-output"});fs.writeFileSync(choice.filePath,file.content);return {saved:true};}case"query-output-receipt":return s.queryOutputReceipt(request);case"send-output":{const original=s.prepareOutput({...request,type:"read-output"});if(!original.available)throw fail("channel_result_file",original.reason);const {dialog,BrowserWindow}=electron;const confirm=await dialog.showMessageBox(BrowserWindow.fromWebContents(event.sender),{type:"question",message:"将此文件发送到原消息平台？",detail:original.name+"，发送后平台会收到文件原件。",buttons:["取消","发送文件"],defaultId:0,cancelId:0});if(confirm.response!==1)return {sent:false,canceled:true};return s.sendOutput({...request,confirmed:true});}case"approve":{if(Object.keys(request).some(key=>!["type","channelId","receiptId","approvalId","approved"].includes(key)))throw fail("invalid_approval","审批参数无效");return s.approve(request);}case"sessions":return s.listSessions();case"prepare-open":return s.prepareOpen(request);case"save":return s.save(request.channel,event.sender.id);case"set-enabled":return s.setEnabled(request.channelId,request.enabled);case"access-decision":{if(Object.keys(request).some(key=>!["type","channelId","requestId","approved"].includes(key)))throw fail("invalid_access_decision","访问申请处理参数无效");return s.decideAccessRequest(request);}case"qr-start":{if(isClosing()||event.sender.isDestroyed()||(qrEpochs.get(qrOwner)||0)!==qrStartEpoch)throw fail("qr_canceled","扫码已取消");return s.qrStart(request,qrOwner);}case"qr-status":return s.qrStatus(request.sessionId,event.sender.id);case"qr-cancel":return s.qrCancel(request.sessionId,event.sender.id);case"qr-cancel-current":invalidateQrOwner(qrOwner);s.cancelQrOwner(qrOwner);return {status:"canceled"};case"connect":return s.connect(request.channelId);case"disconnect":return s.disconnect(request.channelId);case"remove":return s.remove(request.channelId);case"bind":return s.bind(request.binding);case"unbind":return s.unbind(request.key);case"rotate-key":return s.rotateKey(request.channelId);case"stop":{if(Object.keys(request).some(key=>!["type","channelId","receiptId"].includes(key)))throw fail("invalid_operation","停止参数无效");const result=await s.stopReceipt({channelId:request.channelId,receiptId:request.receiptId});return {...result,state:s.snapshot()};}default:throw fail("invalid_operation","未知频道操作");}};if(["status","history","read-message","query-output-receipt","approve","sessions","prepare-open","stop","qr-status","qr-cancel","qr-cancel-current"].includes(request?.type))return run();const next=chain.catch(()=>{}).then(run);chain=next.catch(()=>{});return next;});
  ownCleanup(()=>{startup.close();qrEpochs.clear();service?.close();secretCodec.dispose();ipcMain.removeHandler(IPC);hostProvider=null;originalCreationPermits.clear();});installed={get};return installed;
}
module.exports={install,setDesktopHostProvider,createDesktopAdapter,createService,localFrame,withOriginalCreationPermit,claimOriginalCreation,withOriginalChannelActionPermit,claimOriginalChannelAction,channelActionPayload,createSecretCodec,channelReplyText};
