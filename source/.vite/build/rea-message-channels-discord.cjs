"use strict";
const {createTextPartReceipt}=require("./rea-channel-receipt-parts.cjs");
const crypto=require("node:crypto");
const {normalizeDiscordMessage,snowflake}=require("./rea-channel-discord-content.cjs");
const {admitBatch}=require("./rea-channel-admission-batch.cjs");
const {isFinalAdmissionError}=require("./rea-channel-inbound-admission.cjs");
const {splitReplyText,sendReplyParts}=require("./rea-channel-reply-text.cjs");
const {readDiscordMedia}=require("./rea-channel-discord-media.cjs");
const {sendDiscordOutput}=require("./rea-channel-discord-output.cjs");
const MAX_BYTES=1024*1024,MAX_PENDING=256;
const NO_RECONNECT=new Set([4004,4010,4011,4012,4013,4014]);
function gatewayURL(value){const u=new URL(value);if(u.protocol!=="wss:"||u.username||u.password||u.port&&u.port!=="443"||!/^gateway(?:-[a-z0-9-]+)?\.discord\.gg$/.test(u.hostname))throw Error("Discord 网关地址无效");u.searchParams.set("v","10");u.searchParams.set("encoding","json");return u.href;}
function createDiscordPlatform({config,fetch:fetchImpl=globalThis.fetch,WebSocket:Socket=globalThis.WebSocket,onState,onMessage}){
  let closed=true,controller=null,socket=null,connectTimer=null,heartbeatTimer=null,inboxTimer=null,connecting=false,draining=false;
  let sessionId=null,resumeURL=null,initialURL=null,seq=null,bot=null,ready=false,heartbeatAck=true,overloaded=false;
  let inbox={events:[],done:new Set()},inboxBytes=0;const contexts=new Map();
  const active=current=>!closed&&controller===current&&!current?.signal.aborted;
  const configStamp=()=>crypto.createHash("sha256").update(JSON.stringify(config)).digest("hex");
  const live=(current,ws)=>active(current)&&socket===ws&&ws.readyState===1;
  const state=(status,detail)=>{if(!closed)onState?.({status,detail});};
  const contentHash=event=>crypto.createHash("sha256").update(JSON.stringify([event.actorId,event.conversationId,event.text,event.replyTo,...event.media?.length?[event.media]:[]])).digest("hex");
  const reportReady=()=>state("connected",inbox.events.length?"已连接；桌面暂时无法接收，消息保留等待重试":"Discord 已连接，等待消息");
  async function request(route,body,current=controller){
    if(!active(current))throw Error("Discord 频道已断开");
    const response=await fetchImpl("https://discord.com/api/v10/"+route,{method:body==null?"GET":"POST",headers:{authorization:"Bot "+config.appSecret,"content-type":"application/json"},body:body==null?undefined:JSON.stringify(body),signal:AbortSignal.any([current.signal,AbortSignal.timeout(15000)]),redirect:"error"});
    if(!active(current))throw Error("Discord 频道连接已改变");
    if(!response.ok)throw Object.assign(Error([401,403].includes(response.status)?"Discord 凭据或权限被拒绝，请检查机器人配置":"Discord 平台请求失败，请检查网络与服务"),{permanent:[401,403].includes(response.status)});
    const reader=response.body?.getReader();if(!reader)throw Error("Discord 平台返回为空");let size=0;const chunks=[];
    try{for(;;){const part=await reader.read();if(part.done)break;size+=part.value.length;if(size>MAX_BYTES){await reader.cancel();throw Error("Discord 返回内容超限");}chunks.push(Buffer.from(part.value));}}finally{reader.releaseLock();}
    if(!active(current))throw Error("Discord 频道连接已改变");
    return JSON.parse(Buffer.concat(chunks).toString("utf8"));
  }
  function resetSession(){sessionId=resumeURL=seq=null;bot=null;ready=false;}
  function scheduleConnect(current,delay=5000){if(!active(current))return;clearTimeout(connectTimer);connectTimer=setTimeout(()=>connect(current).catch(()=>{}),delay);connectTimer.unref?.();}
  function scheduleDrain(current,delay=5000){if(!active(current))return;clearTimeout(inboxTimer);inboxTimer=setTimeout(()=>drain(current).catch(()=>{}),delay);inboxTimer.unref?.();}
  async function drain(current){
    if(!active(current)||draining||!bot)return;draining=true;const batch=inbox;let deferred=false;
    try{await admitBatch(batch,event=>{
      if(!active(current))throw Error("Discord 频道连接已改变");
      if(!contexts.has(event.messageId)){if(contexts.size>=1000)contexts.delete(contexts.keys().next().value);contexts.set(event.messageId,{event,at:Date.now(),outputConfig:configStamp(),outputTarget:{messageId:event.messageId,actorId:event.actorId,channelId:event.conversationId,replyTo:event.replyTo,botId:bot.id}});}
      return onMessage(event);
    },()=>active(current));}
    catch(error){deferred=true;}
    finally{
      if(active(current)&&inbox===batch){const remaining=batch.events.filter((_,i)=>!batch.done.has(i));inbox={events:remaining,done:new Set()};inboxBytes=remaining.reduce((n,e)=>n+Buffer.byteLength(JSON.stringify(e)),0);if(ready)reportReady();if(remaining.length)scheduleDrain(current,deferred?5000:0);if(overloaded&&remaining.length<MAX_PENDING&&inboxBytes<MAX_BYTES/2){overloaded=false;scheduleConnect(current,1000);}}
      if(controller===current)draining=false;
    }
  }
  function enqueue(event,current){
    const previous=inbox.events.find(e=>e.messageId===event.messageId);
    if(previous){if(contentHash(previous)!==contentHash(event))state("connected","已连接；重复消息内容冲突，保留首次内容，请在平台重新发送");return true;}
    const bytes=Buffer.byteLength(JSON.stringify(event));if(inbox.events.length>=MAX_PENDING||inboxBytes+bytes>MAX_BYTES)return false;
    inbox.events.push(event);inboxBytes+=bytes;drain(current).catch(()=>{});return true;
  }
  async function connect(current){
    if(!active(current)||connecting||socket||overloaded)return;connecting=true;
    state(sessionId?"reconnecting":"connecting",sessionId?"正在恢复 Discord 连接和遗漏消息":"正在确认 Discord 机器人连接");
    try{
      if(typeof Socket!=="function")throw Object.assign(Error("当前运行时不支持 Discord 长连接"),{permanent:true});
      if(!initialURL){const data=await request("gateway/bot",undefined,current);initialURL=gatewayURL(data.url);}
      if(!active(current))return;
      const ws=new Socket(sessionId&&resumeURL?resumeURL:initialURL);socket=ws;ready=false;heartbeatAck=true;let hello=false;
      const send=value=>{if(live(current,ws))ws.send(JSON.stringify(value));};
      const heartbeat=(checkAck=true)=>{if(!live(current,ws))return;if(checkAck&&!heartbeatAck){ws.close(4000);return;}heartbeatAck=false;send({op:1,d:seq});};
      const timeout=setTimeout(()=>{if(active(current)&&socket===ws&&!hello)ws.close(4000);},15000);timeout.unref?.();
      ws.addEventListener("message",event=>{
        if(!live(current,ws)||typeof event.data!=="string")return;
        if(Buffer.byteLength(event.data)>MAX_BYTES){ws.close(4000);return;}
        let payload;try{payload=JSON.parse(event.data);}catch{ws.close(4000);return;}
        if(payload.op===10){
          if(hello){ws.close(4000);return;}const interval=payload.d?.heartbeat_interval;if(!Number.isFinite(interval)||interval<1000||interval>120000){ws.close(4000);return;}hello=true;clearTimeout(timeout);clearTimeout(heartbeatTimer);
          const pulse=()=>{heartbeat();if(live(current,ws)){heartbeatTimer=setTimeout(pulse,interval);heartbeatTimer.unref?.();}};heartbeatTimer=setTimeout(pulse,Math.floor(Math.random()*interval));heartbeatTimer.unref?.();
          send(sessionId&&resumeURL&&Number.isSafeInteger(seq)?{op:6,d:{token:config.appSecret,session_id:sessionId,seq}}:{op:2,d:{token:config.appSecret,intents:1|512|4096|32768,properties:{os:process.platform,browser:"ChatNPD",device:"ChatNPD"}}});return;
        }
        if(payload.op===11){heartbeatAck=true;return;}if(payload.op===1){heartbeat(false);return;}
        if(payload.op===7){ws.close(4000);return;}
        if(payload.op===9){if(payload.d!==true)resetSession();ws.close(4000);return;}
        if(payload.op!==0)return;
        if(!Number.isSafeInteger(payload.s)||payload.s<0){ws.close(4000);return;}
        if(payload.t==="READY"){
          try{if(!snowflake(payload.d?.user?.id)||payload.d.user.bot!==true||typeof payload.d.session_id!=="string"||!payload.d.session_id||payload.d.session_id.length>256)throw Error();const url=gatewayURL(payload.d.resume_gateway_url);bot=payload.d.user;sessionId=payload.d.session_id;resumeURL=url;ready=true;seq=payload.s;reportReady();drain(current).catch(()=>{});}catch{resetSession();ws.close(4000);}return;
        }
        if(payload.t==="RESUMED"){if(!bot||!sessionId){ws.close(4000);return;}seq=payload.s;ready=true;reportReady();drain(current).catch(()=>{});return;}
        if(payload.t==="MESSAGE_CREATE"){
          try{const message=normalizeDiscordMessage(payload.d,bot);if(message?.unsupportedContent){seq=payload.s;if(config.allowFrom?.includes(message.actorId)&&(!message.group||config.requireMention===false||message.mentioned))state(ready?"connected":"reconnecting","此条 Discord 消息没有可读取文字或附件；卡片尚未接入，请检查消息内容权限");return;}if(message&&!enqueue(message,current)){overloaded=true;state("reconnecting","桌面消息队列繁忙，已保留待处理消息，正在等待恢复连接");ws.close(4000);return;}}
          catch(error){if(!isFinalAdmissionError(error)){ws.close(4000);return;}state("connected","已连接；一条消息或引用格式无效，未提交桌面");}
        }
        seq=payload.s;
      });
      ws.addEventListener("error",()=>{if(active(current)&&socket===ws)state("reconnecting","Discord 长连接异常，等待恢复");});
      ws.addEventListener("close",event=>{clearTimeout(timeout);if(!active(current)||socket!==ws)return;socket=null;ready=false;clearTimeout(heartbeatTimer);if(NO_RECONNECT.has(event.code)){resetSession();state("failed","Discord 凭据、权限或网关配置被拒绝，请检查配置后重新连接");return;}if([4007,4009,1000,1001].includes(event.code))resetSession();state("reconnecting",sessionId?"Discord 已断线，正在恢复遗漏消息":"Discord 已断线，正在重新确认连接；平台可能无法补发此前消息");if(!overloaded)scheduleConnect(current);});
    }catch(error){if(active(current)){state("failed",error.message||"Discord 连接失败，请检查配置");if(!error.permanent)scheduleConnect(current);}}
    finally{if(controller===current)connecting=false;}
  }
  function stop(){closed=true;controller?.abort();clearTimeout(connectTimer);clearTimeout(heartbeatTimer);clearTimeout(inboxTimer);connectTimer=heartbeatTimer=inboxTimer=null;const old=socket;socket=null;try{old?.close(1000);}catch{}resetSession();initialURL=null;contexts.clear();inbox={events:[],done:new Set()};inboxBytes=0;overloaded=connecting=draining=false;}
  function start(){stop();closed=false;controller=new AbortController();connect(controller).catch(()=>{});}
  async function reply(event,content,receiptId){
    const current=controller,context=contexts.get(event.messageId);if(!active(current)||!context||Date.now()-context.at>24*3600000||context.event.actorId!==event.actorId||context.event.conversationId!==event.conversationId)throw Error("Discord 回复上下文已失效，请在平台发送新消息");
    const parts=splitReplyText(content,{maxBytes:6000,maxCodePoints:2000});
    return sendReplyParts(parts,async(part,index)=>{if(!active(current))throw Error("Discord 频道已断开，回复未发送");const result=await request("channels/"+context.event.conversationId+"/messages",{content:part,allowed_mentions:{parse:[],replied_user:false},nonce:crypto.createHash("sha256").update(receiptId+":"+index).digest("hex").slice(0,20),enforce_nonce:true,message_reference:{message_id:context.event.replyTo,channel_id:context.event.conversationId,fail_if_not_exists:false}},current);if(!snowflake(result?.id))throw Error("Discord 未确认回复消息");return createTextPartReceipt({platform:"discord",messageId:result.id});},"Discord");
  }
  function outputContext(event,current=controller){
    const context=contexts.get(event?.messageId),target=context?.outputTarget;
    if(!active(current)||!ready||!context||!target||Date.now()-context.at>24*3600000
      ||context.outputConfig!==configStamp()||bot?.id!==target.botId
      ||!config.allowFrom?.includes(target.actorId)||target.messageId!==event.messageId
      ||target.actorId!==event.actorId||target.channelId!==event.conversationId||target.replyTo!==event.replyTo
      ||context.event.messageId!==target.messageId||context.event.actorId!==target.actorId
      ||context.event.conversationId!==target.channelId||context.event.replyTo!==target.replyTo)return null;
    return context;
  }
  function canSendOutput(event){return outputContext(event)!==null;}
  async function sendOutput(event,file,receiptId){
    const current=controller,context=outputContext(event,current);
    if(!context)throw Error("Discord 原消息、授权或发送上下文已失效，请在平台发送新消息后继续。");
    const target=context.outputTarget;
    return sendDiscordOutput({event:{messageId:target.messageId,actorId:target.actorId,conversationId:target.channelId,replyTo:target.replyTo},
      file,receiptId,token:config.appSecret,botId:target.botId,fetch:fetchImpl,signal:current.signal,
      isCurrent:()=>outputContext(event,current)===context});
  }
  return {start,stop,reply,sendOutput,canSendOutput,readAttachments:async event=>{const current=controller;return readDiscordMedia(event,{readMessage:(channelId,messageId)=>request("channels/"+channelId+"/messages/"+messageId,undefined,current),fetch:fetchImpl,signal:current.signal,isCurrent:()=>active(current)});}};
}
module.exports={createDiscordPlatform,gatewayURL};
