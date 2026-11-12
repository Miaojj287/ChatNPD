"use strict";
const {createTextPartReceipt}=require("./rea-channel-receipt-parts.cjs");
const crypto=require("node:crypto");
const {normalizeSlackMessage,validId,validTs}=require("./rea-channel-slack-content.cjs");
const {isFinalAdmissionError}=require("./rea-channel-inbound-admission.cjs");
const {splitReplyText,sendReplyParts}=require("./rea-channel-reply-text.cjs");
const PERMANENT=new Set(["account_inactive","invalid_auth","token_revoked","token_expired","not_authed",
  "org_login_required","team_access_not_granted","missing_scope","cannot_find_service","invalid_token","not_allowed_token_type","invalid_arguments"]);
const REAUTHORIZE=new Set(["invalid_auth","token_revoked","token_expired","not_authed","invalid_token","not_allowed_token_type"]);
const MAX=1024*1024,MAX_PENDING=256;
function credentials(value){
  let tokens;try{tokens=JSON.parse(value);}catch{throw Error("请填写 Slack Bot Token 与 App Token");}
  if(!tokens||typeof tokens!=="object"||Array.isArray(tokens)||Object.keys(tokens).some(k=>!['botToken','appToken'].includes(k))
    ||typeof tokens.botToken!=="string"||!/^xoxb-[A-Za-z0-9-]{8,8192}$/.test(tokens.botToken)
    ||typeof tokens.appToken!=="string"||!/^xapp-[A-Za-z0-9-]{8,8192}$/.test(tokens.appToken))
    throw Error("Slack 需要有效的 Bot Token（xoxb）与 App Token（xapp）；两个令牌一起加密保存");
  return tokens;
}
function socketUrl(value){
  const url=new URL(value);
  if(url.protocol!=="wss:"||url.username||url.password||url.port&&url.port!=="443"
    ||!(url.hostname==="slack.com"||url.hostname.endsWith(".slack.com"))||url.href.length>16384)
    throw Error("Slack 返回的长连接地址无效");
  return url.href;
}
function createSlackPlatform({config,fetch:fetchImpl=globalThis.fetch,WebSocket:Socket=globalThis.WebSocket,onState,onMessage}){
  const tokens=credentials(config.appSecret);
  let closed=true,controller=null,socket=null,retry=null,inboxTimer=null,connecting=false,draining=false,botId=null,teamId=null,ready=false,authorizationFailed=false;
  let inbox=[];const contexts=new Map();
  const active=owner=>!closed&&!authorizationFailed&&controller===owner&&!owner.signal.aborted;
  const live=(owner,ws)=>active(owner)&&socket===ws&&ws.readyState===1;
  const state=(status,detail,recoveryAction=null)=>{if(!closed)onState?.({status,detail,recoveryAction});};
  const allowed=event=>config.allowFrom?.includes(event.actorId)&&(!event.group||config.requireMention===false||event.mentioned);
  const reportReady=()=>state("connected",inbox.length?"Slack 已连接；桌面暂时无法接收，消息等待重试":"Slack 已连接，等待文字消息");
  function failApi(error,owner){
    if(error.reauthorize&&active(owner)){
      state("failed",error.message,"reauthorize");authorizationFailed=true;ready=false;
      clearTimeout(retry);clearTimeout(inboxTimer);const old=socket;socket=null;try{old?.close();}catch{}
    }
    return error;
  }
  async function api(method,body,owner,appLevel=false){
    if(!active(owner))throw Error("Slack 频道已断开");
    const response=await fetchImpl("https://slack.com/api/"+method,{method:"POST",headers:{authorization:"Bearer "+(appLevel?tokens.appToken:tokens.botToken),"content-type":"application/json; charset=utf-8"},body:JSON.stringify(body??{}),signal:AbortSignal.any([owner.signal,AbortSignal.timeout(15000)]),redirect:"error"});
    if(!active(owner))throw Error("Slack 频道连接已变化");
    if(!response.ok)throw failApi(Object.assign(Error([401,403].includes(response.status)?"Slack 令牌或权限被拒绝，请检查配置":"Slack 平台暂不可用（HTTP "+response.status+"）"),{permanent:[401,403].includes(response.status),reauthorize:response.status===401}),owner);
    const reader=response.body?.getReader();if(!reader)throw Error("Slack 返回为空");let bytes=0;const chunks=[];
    try{for(;;){const part=await reader.read();if(part.done)break;bytes+=part.value.length;if(bytes>MAX){await reader.cancel();throw Error("Slack 返回内容过大");}chunks.push(Buffer.from(part.value));}}finally{reader.releaseLock();}
    let result;try{result=JSON.parse(Buffer.concat(chunks).toString("utf8"));}catch{throw Error("Slack 返回格式无效");}
    if(!active(owner))throw Error("Slack 频道连接已变化");
    if(result?.ok!==true){const code=typeof result?.error==="string"&&/^[a-z][a-z0-9_]{0,80}$/.test(result.error)?result.error:"unknown_error";throw failApi(Object.assign(Error("Slack 未确认操作（"+code+"）"),{permanent:PERMANENT.has(code),reauthorize:REAUTHORIZE.has(code)}),owner);}
    return result;
  }
  function reconnect(owner,delay=5000){if(!active(owner))return;clearTimeout(retry);retry=setTimeout(()=>connect(owner).catch(()=>{}),delay);retry.unref?.();}
  function queueDrain(owner){if(!active(owner))return;clearTimeout(inboxTimer);inboxTimer=setTimeout(()=>drain(owner).catch(()=>{}),5000);inboxTimer.unref?.();}
  async function drain(owner){
    if(!active(owner)||draining||!botId)return;draining=true;
    try{
      while(active(owner)&&inbox.length){
        const item=inbox[0];
        try{await onMessage(item.event);}
        catch(error){if(!isFinalAdmissionError(error)){queueDrain(owner);break;}}
        if(!active(owner)||inbox[0]!==item)return;
        inbox.shift();if(contexts.get(item.event.messageId)===item.context)item.context.admitted=true;
      }
    }finally{if(controller===owner){draining=false;if(ready)reportReady();}}
  }
  function enqueue(event,owner){
    const hash=crypto.createHash("sha256").update(JSON.stringify([event.actorId,event.conversationId,event.text,...event.media?.length?[event.media]:[]])).digest("hex");
    const old=contexts.get(event.messageId);
    if(old){if(old.hash!==hash)state("connected","Slack 重复消息内容冲突，保留首次内容");return true;}
    const bytes=Buffer.byteLength(JSON.stringify(event));
    if(inbox.length>=MAX_PENDING||inbox.reduce((n,item)=>n+item.bytes,0)+bytes>MAX)return false;
    if(contexts.size>=1000){const first=[...contexts].find(([,v])=>v.admitted);if(first)contexts.delete(first[0]);else return false;}
    const context={event,hash,admitted:false,at:Date.now(),owner,botId,teamId,outputConfig:crypto.createHash("sha256").update(JSON.stringify(config)).digest("hex"),outputs:new Map(),outputPending:false};contexts.set(event.messageId,context);
    inbox.push({event,context,bytes});drain(owner).catch(()=>{});return true;
  }
  async function connect(owner){
    if(!active(owner)||connecting||socket)return;connecting=true;state(botId?"reconnecting":"connecting","正在确认 Slack 机器人和长连接");
    try{
      if(typeof Socket!=="function")throw Object.assign(Error("当前运行时不支持 Slack 长连接"),{permanent:true});
      const auth=await api("auth.test",{},owner);
      if(!validId(auth.user_id)||!validId(auth.team_id)||!validId(auth.bot_id))throw Object.assign(Error("Slack Bot Token 未确认机器人身份"),{permanent:true});
      if(teamId&&teamId!==auth.team_id)throw Object.assign(Error("Slack 工作区已变化，请重新连接"),{permanent:true});
      botId=auth.user_id;teamId=auth.team_id;
      const opened=await api("apps.connections.open",{},owner,true),url=socketUrl(opened.url);
      if(!active(owner))return;
      const ws=new Socket(url);socket=ws;ready=false;
      const timeout=setTimeout(()=>{if(active(owner)&&socket===ws&&!ready)ws.close();},15000);timeout.unref?.();
      ws.addEventListener("message",received=>{
        if(!live(owner,ws)||typeof received.data!=="string")return;
        if(Buffer.byteLength(received.data)>MAX){ws.close();return;}
        let packet;try{packet=JSON.parse(received.data);}catch{ws.close();return;}
        if(packet.type==="hello"){ready=true;clearTimeout(timeout);reportReady();drain(owner).catch(()=>{});return;}
        if(packet.type==="disconnect"){
          if(packet.reason==="link_disabled"){clearTimeout(timeout);ready=false;state("failed","Slack Socket Mode 已停用，请在平台启用后重新连接");socket=null;ws.close();return;}
          ws.close();return;
        }
        if(packet.type!=="events_api"||!ready)return;
        if(typeof packet.envelope_id!=="string"||!packet.envelope_id||packet.envelope_id.length>256){ws.close();return;}
        let accepted=true;
        try{
          if(packet.payload?.type==="event_callback"){
            const event=normalizeSlackMessage(packet.payload,{botId,teamId});
            if(event&&allowed(event)){
              if(event.unsupportedContent)state("connected","此条 Slack 内容未支持读取，请发送文字、图片或文件原件");
              else accepted=enqueue(event,owner);
            }
          }
        }catch(error){if(!isFinalAdmissionError(error))accepted=false;else state("connected",error.code==="slack_media_invalid"?error.message:"Slack 一条消息格式无效，未交给桌面");}
        if(!accepted){state("reconnecting","Slack 消息队列繁忙，等待平台重试与桌面恢复");ws.close();return;}
        // Retain accepted messages before acknowledging their Socket envelope.
        if(live(owner,ws))ws.send(JSON.stringify({envelope_id:packet.envelope_id}));
      });
      ws.addEventListener("error",()=>{if(active(owner)&&socket===ws){state("reconnecting","Slack 长连接异常，等待重连");try{ws.close();}catch{}}});
      ws.addEventListener("close",()=>{clearTimeout(timeout);if(!active(owner)||socket!==ws)return;socket=null;ready=false;state("reconnecting","Slack 长连接已断开，正在恢复");reconnect(owner);});
    }catch(error){if(active(owner)){state(error.permanent?"failed":"reconnecting",error.message||"Slack 连接未确认",error.reauthorize?"reauthorize":null);if(!error.permanent)reconnect(owner);}}
    finally{if(controller===owner)connecting=false;}
  }
  function stop(){closed=true;controller?.abort();clearTimeout(retry);clearTimeout(inboxTimer);retry=inboxTimer=null;const ws=socket;socket=null;try{ws?.close();}catch{}inbox=[];contexts.clear();botId=teamId=null;ready=connecting=draining=authorizationFailed=false;}
  function start(){stop();closed=false;controller=new AbortController();connect(controller).catch(()=>{});}
  async function reply(event,text,receiptId){
    const owner=controller,context=contexts.get(event?.messageId);
    if(!active(owner)||!context||context.owner!==owner||Date.now()-context.at>24*3600000
      ||context.event.actorId!==event.actorId||context.event.conversationId!==event.conversationId||!allowed(context.event))
      throw Error("Slack 回复上下文已失效，请在平台发送新消息");
    const parts=splitReplyText(text,{maxBytes:12000,maxCodePoints:3500});
    return sendReplyParts(parts,async(part,index)=>{
      if(!active(owner))throw Error("Slack 频道已断开，回复未发送");
      const result=await api("chat.postMessage",{channel:context.event.channelId,thread_ts:context.event.threadTs,text:part,mrkdwn:false,unfurl_links:false,unfurl_media:false},owner);
      if(result.channel!==context.event.channelId||!validTs(result.ts))throw Error("Slack 未确认原会话的回复");return createTextPartReceipt({platform:"slack",messageId:result.ts});
    },"Slack");
  }
  function outputContext(event,owner=controller){
    const context=contexts.get(event?.messageId),original=context?.event;
    if(!active(owner)||!ready||!context||context.owner!==owner||Date.now()-context.at>24*3600000
      ||context.outputConfig!==crypto.createHash("sha256").update(JSON.stringify(config)).digest("hex")
      ||!allowed(original)||original.teamId!==teamId||context.botId!==botId||context.teamId!==teamId
      ||["messageId","actorId","conversationId","channelId","threadTs","replyTo","teamId"].some(key=>original[key]!==event[key]))return null;
    return context;
  }
  function canSendOutput(event){const context=outputContext(event);return !!context&&!context.outputPending;}
  async function sendOutput(event,file,receiptId){
    const owner=controller,context=outputContext(event,owner);
    if(!context)throw Error("Slack 原消息或连接已失效，请在平台发送新消息后继续");
    if(context.outputs.has(receiptId))return context.outputs.get(receiptId);
    if(context.outputPending||context.outputs.size>=32)throw Error("Slack 当前消息仍有文件上传等待确认");
    context.outputPending=true;
    const pending=require("./rea-channel-slack-output.cjs").sendSlackOutput({event:context.event,file,receiptId,
      token:tokens.botToken,botId,fetch:fetchImpl,signal:owner.signal,isCurrent:()=>outputContext(event,owner)===context})
      .catch(error=>{throw failApi(error,owner);}).finally(()=>{context.outputPending=false;});
    context.outputs.set(receiptId,pending);return pending;
  }
  async function readAttachments(event){
    const owner=controller,context=outputContext(event,owner);
    if(!context)throw Error("Slack 附件原消息或连接已失效");
    return require("./rea-channel-slack-media.cjs").readSlackMedia(context.event,{readFile:id=>api("files.info",{file:id},owner),
      fetch:fetchImpl,token:tokens.botToken,signal:owner.signal,isCurrent:()=>outputContext(event,owner)===context});
  }
  return {start,stop,reply,canSendOutput,sendOutput,readAttachments};
}
module.exports={createSlackPlatform,credentials,socketUrl};
