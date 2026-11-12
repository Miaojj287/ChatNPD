"use strict";
const {createTextPartReceipt}=require("./rea-channel-receipt-parts.cjs");
const { encode,decode }=require("./rea-message-channels-protobuf.cjs");
const crypto=require("node:crypto");
const {splitReplyText,sendReplyParts}=require("./rea-channel-reply-text.cjs");
const MAX=1024*1024;
async function jsonFetch(fetch,url,options={}) {
  const res=await fetch(url,{...options,headers:{accept:"application/json",...options.headers},redirect:"error",signal:options.signal??AbortSignal.timeout(15000)});
  if(!res.ok)throw Error("平台请求失败（HTTP "+res.status+"）");
  const reader=res.body?.getReader();let size=0,parts=[];
  if(!reader)throw Error("平台返回为空");
  try {for(;;){const {done,value}=await reader.read();if(done)break;size+=value.length;if(size>MAX)throw Error("平台响应过大");parts.push(Buffer.from(value));}}finally{reader.releaseLock();}
  return JSON.parse(Buffer.concat(parts).toString("utf8"));
}
function allowedSocket(value,platform) {
  const u=new URL(value);const suffix=platform==="feishu"?"feishu.cn":"dingtalk.com";
  if(u.protocol!=="wss:"||u.username||u.password||u.port&&u.port!=="443"||!(u.hostname===suffix||u.hostname.endsWith("."+suffix)))throw Error("平台返回了不受信任的长连接地址");return u;
}
function normalizeFeishu(value,botOpenId) { return require("./rea-channel-feishu-content.cjs").normalizeFeishuMessage(value,botOpenId); }
function normalizeDingTalk(value) {
  return require("./rea-channel-dingtalk-content.cjs").normalizeDingTalkMessage(value);
}
function createPlatform({kind,config,onMessage,onState,fetch=globalThis.fetch,WebSocket=globalThis.WebSocket}) {
  if(kind==="slack")return require("./rea-message-channels-slack.cjs").createSlackPlatform({config,fetch,WebSocket,onState,onMessage});
  if(["wechat","telegram","discord"].includes(kind))return require("./rea-message-channels-extra.cjs").createExtraPlatform({kind,config,fetch,WebSocket,onState,onMessage});
  if(kind==="wecom")return require("./rea-message-channels-wecom.cjs").createWecomPlatform({config,onMessage,onState,fetch,WebSocket});
  if(kind==="qq")return require("./rea-message-channels-qq.cjs").createQQPlatform({config,onMessage,onState,fetch,WebSocket});
  let closed=true,generation=0,ws=null,retry=null,ping=null,watchdog=null,pingMs=120000,token=null,tokenExpiry=0,connectionAbort=new AbortController();
  const request=async(url,options={})=>{const g=generation,owner=connectionAbort;if(closed||owner.signal.aborted)throw Error("频道已断开");const result=await jsonFetch(fetch,url,{...options,signal:AbortSignal.any([owner.signal,AbortSignal.timeout(15000)])});if(closed||generation!==g||connectionAbort!==owner)throw Error("频道连接已变化");return result;};
  const references=require("./rea-channel-feishu-reference.cjs").createFeishuReferenceReader({readMessage:async parentId=>{const access=await accessToken();return request("https://open.feishu.cn/open-apis/im/v1/messages/"+encodeURIComponent(parentId)+"?card_msg_content_type=user_card_content",{headers:{authorization:"Bearer "+access}});}});
  const fragments=new Map(),dingtalkContexts=new Map(),feishuOutputContexts=new Map();
  const dingtalkConfigStamp=()=>crypto.createHash("sha256").update(JSON.stringify(config)).digest("hex");
  const feishuOutputIdentity={appId:config.appId,appSecret:config.appSecret,baseUrl:config.baseUrl};
  const ownsSocket=(g,socket)=>!closed&&g===generation&&ws===socket;
  const liveSocket=(g,socket)=>ownsSocket(g,socket)&&socket.readyState===1;
  const state=(status,detail)=>onState({status,detail,changedAt:Date.now()});
  const stop=()=>{closed=true;generation++;connectionAbort.abort();clearTimeout(retry);clearTimeout(ping);clearTimeout(watchdog);retry=ping=watchdog=null;fragments.clear();dingtalkContexts.clear();feishuOutputContexts.clear();references.clear();if(ws){const old=ws;ws=null;try{old.close();}catch{}}token=null;tokenExpiry=0;state("disconnected","已断开连接");};
  function rememberFeishuOutput(event,g){
    const existing=feishuOutputContexts.get(event.messageId);
    if(existing){if(["actorId","conversationId","chatId","replyTo"].some(key=>existing.event[key]!==event[key])||existing.event.group!==(event.group===true))throw Object.assign(Error("飞书重复消息发送上下文冲突"),{status:409});return;}
    if(feishuOutputContexts.size>=1000)feishuOutputContexts.delete(feishuOutputContexts.keys().next().value);
    const original=Object.freeze({messageId:event.messageId,actorId:event.actorId,conversationId:event.conversationId,chatId:event.chatId,replyTo:event.replyTo,group:event.group===true,mentioned:event.mentioned===true});
    feishuOutputContexts.set(event.messageId,{event:original,generation:g,owner:connectionAbort,expiresAt:Date.now()+24*3600000});
  }
  function canSendOutput(event){
    if(kind==="dingtalk"){const context=dingtalkOutputContext(event);return !!context&&!context.outputPending;}
    const context=feishuOutputContexts.get(event?.messageId);
    return kind==="feishu"&&!closed&&!connectionAbort.signal.aborted&&ws?.readyState===1&&!!context&&context.generation===generation&&context.owner===connectionAbort&&context.expiresAt>Date.now()&&["appId","appSecret","baseUrl"].every(key=>config[key]===feishuOutputIdentity[key])&&["actorId","conversationId","chatId","replyTo"].every(key=>context.event[key]===event[key])&&context.event.group===(event.group===true)&&Array.isArray(config.allowFrom)&&config.allowFrom.includes(context.event.actorId)&&(!context.event.group||config.requireMention===false||context.event.mentioned);
  }
  async function sendOutput(event,file,receiptId){
    if(kind==="dingtalk")return sendDingtalkOutput(event,file,receiptId);
    const context=feishuOutputContexts.get(event?.messageId),owner=connectionAbort;
    if(!canSendOutput(event))throw Error("飞书原消息发送上下文已失效，请检查原连接或从平台发送新消息。");
    return require("./rea-channel-feishu-output.cjs").sendFeishuOutput({event:context.event,file,receiptId,fetch,signal:owner.signal,isCurrent:()=>connectionAbort===owner&&feishuOutputContexts.get(event.messageId)===context&&canSendOutput(event),accessToken});
  }
  function rememberDingtalkContext(event,value,media,g,socket){
    const existing=dingtalkContexts.get(event.messageId);
    const original=Object.freeze({messageId:event.messageId,actorId:event.actorId,conversationId:event.conversationId,
      group:event.group===true,mentioned:event.mentioned===true,webhook:event.webhook,webhookExpiresAt:event.webhookExpiresAt});
    const robotCode=value.robotCode,senderStaffId=value.senderStaffId;
    if(existing){
      if(existing.actorId!==event.actorId||existing.conversationId!==event.conversationId
        ||JSON.stringify(existing.media)!==JSON.stringify(media)||JSON.stringify(existing.event)!==JSON.stringify(original)
        ||existing.robotCode!==robotCode||existing.senderStaffId!==senderStaffId)
        throw Object.assign(Error("钉钉重复消息原件或发送上下文冲突"),{status:409});
      return;
    }
    if(dingtalkContexts.size>=1000)dingtalkContexts.delete(dingtalkContexts.keys().next().value);
    dingtalkContexts.set(event.messageId,{actorId:event.actorId,conversationId:event.conversationId,media,generation:g,
      event:original,robotCode,senderStaffId,owner:connectionAbort,socket,configStamp:dingtalkConfigStamp(),outputs:new Map(),outputPending:null});
  }
  function dingtalkOutputContext(event){
    const context=dingtalkContexts.get(event?.messageId),original=context?.event;
    if(!original||!liveSocket(context.generation,context.socket)||context.owner!==connectionAbort||connectionAbort.signal.aborted
      ||context.configStamp!==dingtalkConfigStamp()||typeof context.robotCode!=="string"||!context.robotCode||context.robotCode.length>256||context.robotCode.trim()!==context.robotCode||/[\x00-\x1f\x7f]/.test(context.robotCode)
      ||["messageId","actorId","conversationId","webhook","webhookExpiresAt"].some(key=>original[key]!==event[key])
      ||original.group!==(event.group===true)||!config.allowFrom?.includes(original.actorId)
      ||original.group&&config.requireMention!==false&&!original.mentioned
      ||!original.group&&(typeof context.senderStaffId!=="string"||!context.senderStaffId||context.senderStaffId!==original.actorId)
      ||!Number.isSafeInteger(Number(original.webhookExpiresAt))||Number(original.webhookExpiresAt)<=Date.now()
      ||!require("./rea-channel-dingtalk-output.cjs").validDingTalkWebhook(original.webhook))return null;
    return context;
  }
  function outputPolicy(event,file){
    const context=dingtalkOutputContext(event);
    if(!context)return {available:false,reason:"钉钉原消息或当前回复身份已失效，请在平台发送新消息后继续。"};
    if(context.outputPending)return {available:false,reason:"钉钉当前原消息正在回传文件，请稍后查看提交结果。"};
    return require("./rea-channel-dingtalk-output.cjs").dingtalkOutputPolicy(file);
  }
  async function sendDingtalkOutput(event,file,receiptId){
    const context=dingtalkOutputContext(event);
    if(!context)throw Error("钉钉原消息或当前回复身份已失效，请在平台发送新消息后继续。");
    if(typeof receiptId!=="string"||!receiptId||receiptId.length>512||/[\x00-\x1f\x7f]/.test(receiptId))throw Error("钉钉文件回传记录无效。");
    const signature=crypto.createHash("sha256").update(JSON.stringify([file?.kind,file?.name,file?.bytes,file?.sha256,file?.mimeType])).digest("hex");
    const existing=context.outputs.get(receiptId);
    if(existing){if(existing.signature!==signature)throw Error("钉钉文件回传记录与原件不一致。");return existing.promise;}
    const policy=outputPolicy(event,file);if(!policy.available)throw Error(policy.reason);
    const owner=connectionAbort;
    const pending=require("./rea-channel-dingtalk-output.cjs").sendDingTalkOutput({event:context.event,file,receiptId,
      robotCode:context.robotCode,senderStaffId:context.senderStaffId,fetch,signal:owner.signal,accessToken,
      isCurrent:()=>connectionAbort===owner&&dingtalkOutputContext(event)===context});
    const outputRow={signature,promise:pending,result:null};context.outputPending=pending;context.outputs.set(receiptId,outputRow);
    while(context.outputs.size>1000)context.outputs.delete(context.outputs.keys().next().value);
    try{const result=await pending;outputRow.result=result?.sent===true?Object.freeze({sent:true,messageId:result.messageId}):null;return result;}finally{if(context.outputPending===pending)context.outputPending=null;}
  }
  function dingtalkReceiptReadContext(event,input){
    const context=dingtalkContexts.get(event?.messageId),original=context?.event,output=context?.outputs.get(input?.receiptId);
    if(kind!=="dingtalk"||!original||original.group!==false||event?.group!==false||!liveSocket(context.generation,context.socket)
      ||context.owner!==connectionAbort||connectionAbort.signal.aborted||context.configStamp!==dingtalkConfigStamp()
      ||!["messageId","actorId","conversationId","webhook","webhookExpiresAt"].every(key=>original[key]===event[key])
      ||context.senderStaffId!==original.actorId||!config.allowFrom?.includes(original.actorId)||output?.result?.sent!==true
      ||output.result.messageId!==input?.processQueryKey)return null;
    return context;
  }
  function receiptQueryPolicy(event,input){
    const context=dingtalkReceiptReadContext(event,input);
    if(!context)return{available:false,reason:"原单聊文件发送上下文或连接不可证明，暂不能查询。"};
    return require("./rea-channel-dingtalk-receipt-query.cjs").dingtalkReceiptQueryPolicy({event:context.event,...input,robotCode:context.robotCode,recipientUserId:context.senderStaffId});
  }
  async function queryReceiptStatus(event,input,isCurrent){
    const context=dingtalkReceiptReadContext(event,input),owner=connectionAbort;
    if(!context||receiptQueryPolicy(event,input).available!==true)throw Error("钉钉原回执查询上下文不可用。");
    return require("./rea-channel-dingtalk-receipt-query.cjs").queryDingTalkReceiptStatus({event:context.event,...input,
      robotCode:context.robotCode,recipientUserId:context.senderStaffId,fetch,signal:owner.signal,accessToken,
      isCurrent:()=>connectionAbort===owner&&dingtalkReceiptReadContext(event,input)===context&&isCurrent()===true});
  }
  const sendFrame=(f,socket=ws)=>{if(socket&&socket===ws&&socket.readyState===1)socket.send(encode(f));};
  function heartbeat(service,g) {
    if(closed||g!==generation)return;
    sendFrame({SeqID:0,LogID:0,service,method:0,headers:[{key:"type",value:"ping"}]});
    clearTimeout(watchdog);watchdog=setTimeout(()=>{if(g===generation&&!closed){state("reconnecting","长连接心跳超时，正在重连");try{ws?.close();}catch{}}},30000);
    ping=setTimeout(()=>heartbeat(service,g),pingMs);ping.unref?.();watchdog.unref?.();
  }
  async function handleFeishu(data,g,socket) {
    if(!liveSocket(g,socket))return;
    const f=decode(data),h=Object.fromEntries(f.headers.map(x=>[x.key,x.value]));
    if(f.method===0&&h.type==="pong"){if(f.payload){const c=JSON.parse(f.payload.toString("utf8"));if(Number.isFinite(c.PingInterval))pingMs=Math.max(10000,Math.min(300000,c.PingInterval*1000));}return;}
    if(f.method!==1||h.type!=="event")return;
    if(f.payloadEncoding&&f.payloadEncoding!==""&&f.payloadEncoding!=="json")throw Error("暂不支持的平台消息编码");
    const sum=Number(h.sum??1),seq=Number(h.seq??0);
    if(!Number.isInteger(sum)||sum<1||sum>100||!Number.isInteger(seq)||seq<0||seq>=sum||!h.message_id||!f.payload)throw Error("无效的飞书消息分片");
    for(const [id,item]of fragments)if(item.at<Date.now()-60000)fragments.delete(id);
    let body=f.payload;
    if(sum>1){let item=fragments.get(h.message_id);if(!item){if(fragments.size>=100)throw Error("飞书消息分片过多");item={at:Date.now(),sum,parts:new Map(),size:0};fragments.set(h.message_id,item);}if(item.sum!==sum)throw Error("飞书分片数量冲突");if(!item.parts.has(seq)){item.parts.set(seq,f.payload);item.size+=f.payload.length;}if(item.size>MAX)throw Error("飞书消息过大");if(item.parts.size!==sum)return;body=Buffer.concat(Array.from({length:sum},(_,i)=>item.parts.get(i)));fragments.delete(h.message_id);}
    if(!liveSocket(g,socket))return;
    let code=200;
    try { const event=normalizeFeishu(JSON.parse(body.toString("utf8")),config.botOpenId);if(event){event.mentioned=event.mentionIds.includes(config.botOpenId);const allowed=Array.isArray(config.allowFrom)&&config.allowFrom.includes(event.actorId)&&(!event.group||config.requireMention===false||event.mentioned);const enriched=allowed?await references.enrich(event,()=>liveSocket(g,socket)):event;if(!liveSocket(g,socket))return;await onMessage(enriched);if(allowed&&liveSocket(g,socket))rememberFeishuOutput(enriched,g);} }
    catch(error) {if(!liveSocket(g,socket))return;code=require("./rea-channel-inbound-admission.cjs").isFinalAdmissionError(error)?200:500;state("connected",error.status===403?"已连接；一条消息因用户授权或群聊提及规则被拒绝":"已连接；一条消息未能接收，请查看消息记录");}
    if(!liveSocket(g,socket))return;
    sendFrame({...f,headers:[...f.headers,{key:"biz_rt",value:"0"}],payload:Buffer.from(JSON.stringify({code}))},socket);
  }
  async function handleDingTalk(data,g,socket) {
    if(!liveSocket(g,socket))return;
    const f=JSON.parse(Buffer.from(data).toString("utf8")),h=f.headers??{};
    const ack=(code,message,data)=>{if(liveSocket(g,socket))socket.send(JSON.stringify({code,headers:{contentType:"application/json",messageId:h.messageId},message,data:JSON.stringify(data??{})}));};
    if(f.type==="SYSTEM"){if(h.topic==="ping"||h.topic==="disconnect"){if(liveSocket(g,socket))socket.send(JSON.stringify({code:200,headers:h,message:"OK",data:f.data}));if(h.topic==="disconnect")socket.close();}return;}
    if(f.type!=="CALLBACK"||h.topic!=="/v1.0/im/bot/messages/get"||closed||g!==generation)return;
    try{const value=JSON.parse(f.data),event=normalizeDingTalk(value);if(event){const {dingtalkMedia,...incoming}=event;if(config.allowFrom?.includes(event.actorId)&&(!event.group||config.requireMention===false||event.mentioned))rememberDingtalkContext(event,value,dingtalkMedia??[],g,socket);await onMessage(incoming);}ack(200,"OK");}catch(error){const final=require("./rea-channel-inbound-admission.cjs").isFinalAdmissionError(error);ack(final?200:500,final?"Message ignored":"Message could not be admitted");if(liveSocket(g,socket))state("connected",final?"已连接；一条消息因内容、授权或群聊提及规则被忽略":"已连接；桌面暂时无法接收，等待平台重投");}
  }
  async function connect(g,attempt=0) {
    if(closed||g!==generation)return;
    state(attempt?"reconnecting":"connecting",attempt?"正在重新连接平台":"正在验证凭据并建立长连接");
    try{
      if(typeof WebSocket!=="function")throw Error("当前运行时不支持 WebSocket，无法连接频道");
      let url,service;
      if(kind==="feishu"){
        const access=await accessToken();if(closed||g!==generation)return;
        const bot=await request("https://open.feishu.cn/open-apis/bot/v3/info",{headers:{authorization:"Bearer "+access}});
        if(bot.code!==0||typeof bot.bot?.open_id!=="string")throw Error("飞书机器人身份验证失败（代码 "+bot.code+"）");config.botOpenId=bot.bot.open_id;
        if(closed||g!==generation)return;
        const r=await request("https://open.feishu.cn/callback/ws/endpoint",{method:"POST",headers:{"content-type":"application/json","locale":"zh"},body:JSON.stringify({AppID:config.appId,AppSecret:config.appSecret})});
        if(r.code!==0)throw Error("飞书长连接验证失败（代码 "+r.code+"）");
        const u=allowedSocket(r.data?.URL,"feishu");url=u.toString();service=Number(u.searchParams.get("service_id"));if(!Number.isSafeInteger(service)||service<0)throw Error("无效的飞书服务标识");
        pingMs=Math.max(10000,Math.min(300000,(r.data?.ClientConfig?.PingInterval||120)*1000));
      }else{
        const r=await request("https://api.dingtalk.com/v1.0/gateway/connections/open",{method:"POST",headers:{"content-type":"application/json"},body:JSON.stringify({clientId:config.appId,clientSecret:config.appSecret,subscriptions:[{type:"CALLBACK",topic:"/v1.0/im/bot/messages/get"}],ua:"ChatNPD/1.0"})});
        const u=allowedSocket(r.endpoint,"dingtalk");if(typeof r.ticket!=="string")throw Error("钉钉未返回长连接凭证");u.searchParams.set("ticket",r.ticket);url=u.toString();
      }
      if(closed||g!==generation)return;
      const socket=new WebSocket(url);ws=socket;socket.binaryType="arraybuffer";
      const timeout=setTimeout(()=>{if(socket.readyState!==1)try{socket.close();}catch{}},15000);timeout.unref?.();
      socket.addEventListener("open",()=>{clearTimeout(timeout);if(!ownsSocket(g,socket)){socket.close();return;}state("connected","已连接，等待平台消息");if(kind==="feishu")heartbeat(service,g);});
      socket.addEventListener("message",event=>{if(!liveSocket(g,socket))return;clearTimeout(watchdog);const data=typeof event.data==="string"?Buffer.from(event.data):Buffer.from(event.data);if(data.length>MAX){socket.close();return;}Promise.resolve(kind==="feishu"?handleFeishu(data,g,socket):handleDingTalk(data,g,socket)).catch(()=>{if(liveSocket(g,socket))state("connected","已连接；收到无法解析的消息");});});
      socket.addEventListener("error",()=>{if(ownsSocket(g,socket))state("reconnecting","长连接异常，等待重连");});
      socket.addEventListener("close",()=>{clearTimeout(timeout);if(!ownsSocket(g,socket))return;ws=null;clearTimeout(ping);clearTimeout(watchdog);state("reconnecting","长连接已断开，等待重连");retry=setTimeout(()=>connect(g,attempt+1),Math.min(60000,1000*2**Math.min(attempt,6)));retry.unref?.();});
    }catch(error){if(!closed&&g===generation){state("failed",error.message);retry=setTimeout(()=>connect(g,attempt+1),Math.min(60000,5000*2**Math.min(attempt,4)));retry.unref?.();}}
  }
  async function accessToken(){if(token&&tokenExpiry>Date.now()+60000)return token;if(kind==="dingtalk"){const r=await request("https://api.dingtalk.com/v1.0/oauth2/accessToken",{method:"POST",headers:{"content-type":"application/json"},body:JSON.stringify({appKey:config.appId,appSecret:config.appSecret})});if(typeof r.accessToken!=="string"||!r.accessToken||/[\r\n]/.test(r.accessToken)||!Number.isFinite(r.expireIn)||r.expireIn<=0)throw Error("钉钉附件访问授权未确认");token=r.accessToken;tokenExpiry=Date.now()+Math.min(r.expireIn,7200)*1000;return token;}const r=await request("https://open.feishu.cn/open-apis/auth/v3/tenant_access_token/internal",{method:"POST",headers:{"content-type":"application/json"},body:JSON.stringify({app_id:config.appId,app_secret:config.appSecret})});if(r.code!==0||typeof r.tenant_access_token!=="string")throw Error("飞书回复授权失败（代码 "+r.code+"）");token=r.tenant_access_token;tokenExpiry=Date.now()+(r.expire||3600)*1000;return token;}
  async function replyPart(event,text,receiptId){
    if(closed)throw Error("频道已断开，回复待发送");
    if(kind==="feishu"){
      const access=await accessToken();if(closed)throw Error("频道已断开，回复未发送");
      const r=await request("https://open.feishu.cn/open-apis/im/v1/messages/"+encodeURIComponent(event.replyTo)+"/reply",{method:"POST",headers:{"content-type":"application/json","authorization":"Bearer "+access},body:JSON.stringify({msg_type:"text",content:JSON.stringify({text}),reply_in_thread:event.group===true,uuid:crypto.createHash("sha256").update(receiptId).digest("hex").slice(0,32)})});
      if(r.code!==0)throw Error("飞书回复失败（代码 "+r.code+"）");return createTextPartReceipt({platform:"feishu",messageId:r.data?.message_id});
    }
    const u=new URL(event.webhook);if(u.protocol!=="https:"||u.hostname!=="oapi.dingtalk.com"||!["/robot/send","/robot/sendBySession"].includes(u.pathname)||u.username||u.password||u.port)throw Error("钉钉会话回复地址无效");
    if(Number(event.webhookExpiresAt)<=Date.now())throw Error("钉钉回复地址已过期，请在钉钉发送新消息");
    const r=await request(u.toString(),{method:"POST",headers:{"content-type":"application/json"},body:JSON.stringify({msgtype:"text",text:{content:text}})});if(r.errcode!==0)throw Error("钉钉回复失败（代码 "+r.errcode+"）");return createTextPartReceipt({platform:"dingtalk",statusAccepted:true});
  }
  async function reply(event,text,receiptId){
    const parts=splitReplyText(text,{maxBytes:kind==="feishu"?8000:1800});
    return sendReplyParts(parts,(part,index)=>replyPart(event,part,receiptId+":"+index),kind==="feishu"?"飞书":"钉钉");
  }
  return {start(){stop();closed=false;connectionAbort=new AbortController();const g=++generation;connect(g).catch(()=>{});},stop,reply,...kind==="feishu"?{sendOutput,canSendOutput,readAttachments:async event=>{const g=generation,owner=connectionAbort;return require("./rea-channel-feishu-media.cjs").readFeishuMedia(event,{fetch,accessToken,signal:owner.signal,isCurrent:()=>!closed&&g===generation&&connectionAbort===owner});}}:kind==="dingtalk"?{sendOutput,canSendOutput,outputPolicy,receiptQueryPolicy,queryReceiptStatus,readAttachments:async event=>{const context=dingtalkContexts.get(event.messageId),owner=connectionAbort,g=generation;if(!context||context.generation!==g||context.actorId!==event.actorId||context.conversationId!==event.conversationId)throw Error("钉钉附件原消息归属不可用");return require("./rea-channel-dingtalk-media.cjs").readDingTalkMedia(event,context.media,{fetch,signal:owner.signal,isCurrent:()=>!closed&&g===generation&&connectionAbort===owner,resolveDownload:async(downloadCode,robotCode)=>{const access=await accessToken();return request("https://api.dingtalk.com/v1.0/robot/messageFiles/download",{method:"POST",headers:{"content-type":"application/json","x-acs-dingtalk-access-token":access},body:JSON.stringify({downloadCode,robotCode})});}});}}:{}};
}
module.exports={createPlatform,normalizeFeishu,normalizeDingTalk,jsonFetch,allowedSocket};
