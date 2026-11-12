"use strict";
const {createTextPartReceipt}=require("./rea-channel-receipt-parts.cjs");
const crypto=require("node:crypto");
const {ilinkBase,ilinkHeaders}=require("./rea-message-channels-qr.cjs");
const {splitReplyText,sendReplyParts}=require("./rea-channel-reply-text.cjs");
const {parseWechatJson}=require("./rea-wechat-json.cjs");
const {readWechatMessageText}=require("./rea-channel-wechat-content.cjs");
const {wechatMedia,readWechatMedia}=require("./rea-channel-wechat-media.cjs");
const {createAdmissionBatch,admitBatch}=require("./rea-channel-admission-batch.cjs");
const {normalizeTelegramMessage}=require("./rea-channel-telegram-content.cjs");
const {checkTelegramWebhook,telegramReceiveConflict,isTelegramReceiveConflict}=require("./rea-channel-telegram-connect.cjs");
// Basic text adapters; desktop Session admission, actor authorization and dedup remain in the existing service.
function createExtraPlatform({kind,config,fetch:fetchImpl=globalThis.fetch,WebSocket:Socket=globalThis.WebSocket,onState,onMessage}){
  if(kind==="discord")return require("./rea-message-channels-discord.cjs").createDiscordPlatform({config,fetch:fetchImpl,WebSocket:Socket,onState,onMessage});
  let controller=null,closed=true,timer=null,socket=null,bot=null,cursor="",seq=null,ack=true,wechatPending=null,telegramPending=null,wechatBatch=null,telegramBatch=null;const contexts=new Map();
  const state=(status,detail,extra={})=>{if(!closed)onState?.({status,detail,recoveryAction:null,...extra});};
  const active=current=>!closed&&controller===current&&!current?.signal.aborted;
  const wechatIssue=(code,message,retryable=true)=>Object.assign(Error(message),{code,retryable});
  function wechatApiError(data,field){
    if(field==="ret"&&data.ret===-2)return wechatIssue("wechat_context_expired","微信回复上下文已失效，请在微信发送新消息后继续（ret=-2）",false);
    const info=typeof(data.errmsg??data.err_msg??data.message)==="string"?String(data.errmsg??data.err_msg??data.message):"";
    const auth=field==="errcode"&&data.errcode===-14||/expired|invalid.{0,12}(token|credential)|unauthoriz|not.{0,8}login|登录失效|凭据无效/i.test(info);
    const permission=/permission|forbidden|denied|权限|拒绝/i.test(info),limited=/rate|too many|限流|频繁/i.test(info);
    const reason=auth?"微信授权凭据无效或已失效，请更新授权":permission?"微信平台拒绝此操作，请检查应用权限":limited?"微信平台要求降低请求频率，稍后自动重试":"微信平台未确认此请求，稍后自动重试";
    // Project a known reason and numeric status only; never expose raw platform text or identifiers.
    return wechatIssue(auth?"wechat_auth":"wechat_api",reason+"（"+field+"="+data[field]+"）",!auth&&!permission);
  }
  function validateWechat(data,polling){
    const invalid=()=>wechatIssue("wechat_protocol","微信返回格式无效，请稍后重试或检查平台服务");
    if(!data||typeof data!=="object"||Array.isArray(data))throw invalid();
    if(Object.hasOwn(data,"errcode")){if(!Number.isSafeInteger(data.errcode))throw invalid();if(data.errcode!==0)throw wechatApiError(data,"errcode");}
    const hasRet=Object.hasOwn(data,"ret");if(hasRet&&!Number.isSafeInteger(data.ret))throw invalid();
    if(polling){
      if(Object.hasOwn(data,"get_updates_buf")&&typeof data.get_updates_buf!=="string")throw invalid();
      if(Object.hasOwn(data,"msgs")&&(!Array.isArray(data.msgs)||data.msgs.some(m=>!m||typeof m!=="object"||Array.isArray(m)||Object.hasOwn(m,"item_list")&&(!Array.isArray(m.item_list)||m.item_list.some(item=>!item||typeof item!=="object"||Array.isArray(item)))||["from_user_id","context_token"].some(key=>Object.hasOwn(m,key)&&typeof m[key]!=="string"))))throw invalid();
      if(!hasRet&&!Object.hasOwn(data,"msgs")&&!Object.hasOwn(data,"get_updates_buf"))throw invalid();
      if(hasRet&&data.ret!==0&&data.ret!==-1)throw wechatApiError(data,"ret");
    }else{if(Object.hasOwn(data,"message_id")&&typeof data.message_id!=="string")throw invalid();if(hasRet&&data.ret!==0)throw wechatApiError(data,"ret");}
    return data;
  }
  async function request(url,{body,headers={},timeout=15000,method}={}){
    const current=controller,deadline=new AbortController(),abort=()=>deadline.abort();if(closed||current.signal.aborted)throw Error("频道已断开");current.signal.addEventListener("abort",abort,{once:true});const t=setTimeout(abort,timeout);t.unref?.();
    try{const response=await fetchImpl(url,{method:method??(body!=null?"POST":"GET"),body:body!=null?JSON.stringify(body):undefined,headers:{"content-type":"application/json",...headers},signal:deadline.signal,redirect:"error"});if(kind==="wechat"&&!response.ok)throw wechatIssue([401,403].includes(response.status)?"wechat_auth":"wechat_http",[401,403].includes(response.status)?"微信授权被平台拒绝，请检查授权凭据（HTTP "+response.status+"）":"微信平台请求失败（HTTP "+response.status+"），请检查平台服务，稍后自动重试",![401,403].includes(response.status));const text=await response.text();if(Buffer.byteLength(text)>1024*1024)throw kind==="wechat"?wechatIssue("wechat_protocol","微信返回内容超限，请检查平台服务"):Error("平台返回内容超限");let d;try{d=kind==="wechat"?parseWechatJson(text):JSON.parse(text);}catch{throw kind==="wechat"?wechatIssue("wechat_protocol","微信返回格式无效，请检查平台服务"):Error("平台返回格式无效");}if(!response.ok||d?.ok===false)throw kind==="wechat"?wechatIssue("wechat_api","微信平台未确认请求，请检查平台服务"):Object.assign(Error("平台请求失败（HTTP "+response.status+"）"),{httpStatus:response.status,platformCode:Number.isSafeInteger(d?.error_code)?d.error_code:null});if(closed||controller!==current)throw Error("频道连接已改变");return d;}
    catch(e){if(kind!=="wechat")throw e;if(!active(current))throw wechatIssue("wechat_canceled","微信频道连接已改变",false);if(deadline.signal.aborted)throw wechatIssue("wechat_timeout","微信消息等待超时，稍后自动重试");if((typeof e.code==="string"&&e.code.startsWith("wechat_")))throw e;throw wechatIssue("wechat_network","微信网络连接失败，请检查网络，稍后自动重试");}
    finally{clearTimeout(t);current.signal.removeEventListener("abort",abort);}
  }
  const telegram=async(method,body,current=controller)=>{if(!active(current))throw Error("Telegram 频道连接已改变");let result;try{result=await request("https://api.telegram.org/bot"+config.appSecret+"/"+method,{body,timeout:method==="getUpdates"?40000:15000});}catch(error){throw telegramReceiveConflict(method,error)??error;}if(!active(current))throw Error("Telegram 频道连接已改变");return result;};
  const wechat=(route,body,timeout=15000)=>request(ilinkBase(config.baseUrl)+"/ilink/bot/"+route,{body,headers:ilinkHeaders(config.appSecret),timeout});
  function remember(event){if(!contexts.has(event.messageId)){if(contexts.size>=1000)contexts.delete(contexts.keys().next().value);contexts.set(event.messageId,{event,expiresAt:Date.now()+24*3600000});}return onMessage(event);}
  function later(fn,ms){if(closed)return;clearTimeout(timer);timer=setTimeout(()=>Promise.resolve(fn()).catch(()=>{}),ms);timer.unref?.();}
  function reportWechatFailure(error,current,fallback){
    if(!active(current))return;
    const known=typeof error.code==="string"&&error.code.startsWith("wechat_");
    const retry=error.retryable!==false;
    state(retry?"reconnecting":"failed",known?error.message:fallback,{recoveryAction:error.code==="wechat_auth"?"reauthorize":retry?"retry":null});
    if(retry)later(()=>poll(undefined,current),5000);
    else{clearTimeout(timer);current.abort();}
  }
  async function poll(initial,expected=controller){
    const current=expected;if(["wechat","telegram"].includes(kind)?!active(current):closed)return;
    try{
      if(kind==="telegram"){
        if(!bot){await initializeTelegram(current);return;}
        const d=telegramPending??await telegram("getUpdates",{offset:cursor||0,timeout:30,allowed_updates:["message"]},current);if(!active(current))return;
        if(d?.ok!==true||!Array.isArray(d.result)||d.result.some(update=>!update||typeof update!=="object"||Array.isArray(update)||!Number.isSafeInteger(update.update_id)||update.update_id<0||update.update_id>=Number.MAX_SAFE_INTEGER))throw Error("Telegram 未返回有效消息列表");
        telegramPending=d;let nextOffset=Number.isSafeInteger(cursor)?cursor:0;
        telegramBatch??=createAdmissionBatch(d.result,update=>normalizeTelegramMessage(update.message,bot));
        await admitBatch(telegramBatch,remember,()=>active(current));
        for(const update of d.result)nextOffset=Math.max(nextOffset,update.update_id+1);
        if(!active(current))return;cursor=nextOffset;telegramPending=telegramBatch=null;
      }else{
        const d=initial??wechatPending??await wechat("getupdates",{get_updates_buf:cursor,base_info:{channel_version:"2.0.1"}},45000);if(!active(current))return;validateWechat(d,true);wechatPending=d;
        // Retain one bounded platform batch until admission is confirmed; accepted IDs dedup in the service.
        wechatBatch??=createAdmissionBatch(d.msgs??[],m=>{if(m.message_type!==1||!m.from_user_id||!m.context_token)return null;const text=readWechatMessageText(m)??"",media=wechatMedia(m);if(!text.trim()&&!media.length)return null;return {actorId:String(m.from_user_id),conversationId:"wechat:"+m.from_user_id,messageId:String(m.message_id??m.msg_id??crypto.createHash("sha256").update(media.length?JSON.stringify([m.from_user_id,m.context_token,text,media]):m.from_user_id+":"+m.context_token+":"+text).digest("hex")),text,...media.length?{media}:{},group:false,mentioned:true,contextToken:m.context_token};});
        await admitBatch(wechatBatch,remember,()=>active(current));
        if(!active(current))return;if(typeof d.get_updates_buf==="string")cursor=d.get_updates_buf;wechatPending=wechatBatch=null;
      }
      if(["wechat","telegram"].includes(kind)&&!active(current))return;state("connected",kind==="wechat"?"已连接，等待文字、图片与文件消息":"已连接，等待文本消息");later(()=>poll(undefined,current),kind==="telegram"?50:200);
    }catch(e){if(kind==="wechat"){if(active(current)){reportWechatFailure(e,current,"微信消息处理失败，稍后自动重试");}}else if(active(current)){if(isTelegramReceiveConflict(e)){clearTimeout(timer);state("failed",e.message);current.abort();return;}state(telegramPending?"connected":"failed",telegramPending?"已连接；桌面暂时无法接收，本批消息等待重试":"Telegram 消息读取失败，请检查机器人权限与网络");later(()=>poll(undefined,current),5000);}}
  }
  async function initializeTelegram(current){
    if(!active(current))return;
    try{const d=await telegram("getMe",{},current);if(!active(current))return;const nextBot=d?.result;if(d?.ok!==true||!nextBot||typeof nextBot!=="object"||Array.isArray(nextBot)||!Number.isSafeInteger(nextBot.id)||nextBot.id<=0||nextBot.is_bot!==true)throw Error("机器人身份无效");const webhook=await telegram("getWebhookInfo",{},current);if(!active(current))return;checkTelegramWebhook(webhook);bot=nextBot;state("connected","Telegram 已确认机器人与长轮询接收方式，等待文本消息");poll(undefined,current).catch(()=>{});}
    catch(error){if(active(current)){if(isTelegramReceiveConflict(error)){clearTimeout(timer);state("failed",error.message);current.abort();return;}state("failed",error.code==="telegram_webhook_unconfirmed"?error.message:"Telegram 机器人身份未确认，请检查凭据与网络");later(()=>initializeTelegram(current),5000);}}
  }
  function stop(){closed=true;controller?.abort();clearTimeout(timer);try{socket?.close();}catch{}socket=null;contexts.clear();bot=null;cursor="";wechatPending=telegramPending=wechatBatch=telegramBatch=null;}
  async function start(){stop();closed=false;controller=new AbortController();const current=controller;state("connecting","正在确认平台连接");
    try{if(kind==="telegram")await initializeTelegram(current);else if(kind==="wechat"){const first=await wechat("getupdates",{get_updates_buf:"",base_info:{channel_version:"2.0.1"}},45000);if(!active(current))return;validateWechat(first,true);state("connected","微信消息连接已就绪，等待文字、图片与文件消息");poll(first,current).catch(()=>{});}else throw Error("不支持的频道类型");}
    catch(e){if(kind==="wechat"){if(active(current)){reportWechatFailure(e,current,"微信平台连接未确认，稍后自动重试");}}else if(!closed)state("failed","平台机器人身份未确认，请检查凭据与网络");}
  }
  async function reply(event,text,receiptId){
    const current=controller,context=contexts.get(event.messageId);if(closed||!context||context.expiresAt<Date.now()||context.event.actorId!==event.actorId||context.event.conversationId!==event.conversationId)throw Error("平台回复上下文已失效，请发送新消息");
    const parts=splitReplyText(text,{maxBytes:kind==="wechat"?4000:kind==="telegram"?12000:6000,maxCodePoints:kind==="telegram"?4096:kind==="discord"?2000:undefined});
    return sendReplyParts(parts,async(part,index)=>{
      if(kind==="telegram"){const d=await telegram("sendMessage",{chat_id:context.event.chatId??context.event.conversationId,...context.event.messageThreadId==null?{}:{message_thread_id:context.event.messageThreadId},text:part,reply_parameters:{message_id:context.event.replyTo,allow_sending_without_reply:true}},current);if(d.ok!==true)throw Error("Telegram 未确认本段回复结果");return createTextPartReceipt({platform:"telegram",messageId:d.result?.message_id});}
      if(!active(current))throw wechatIssue("wechat_canceled","微信频道连接已改变",false);try{const d=await wechat("sendmessage",{msg:{from_user_id:"",to_user_id:event.actorId,client_id:crypto.createHash("sha256").update(receiptId+":"+index).digest("hex"),message_type:2,message_state:2,context_token:context.event.contextToken,item_list:[{type:1,text_item:{text:part}}]},base_info:{channel_version:"2.0.1"}});if(!active(current))throw wechatIssue("wechat_canceled","微信频道连接已改变",false);validateWechat(d,false);return createTextPartReceipt({platform:"wechat",messageId:d.message_id??null,statusAccepted:d.ret===0||d.errcode===0});}catch(error){if(error.code==="wechat_auth")reportWechatFailure(error,current,error.message);throw error;}
    },kind);
  }
  function canSendOutput(event){
    const context=contexts.get(event?.messageId);
    return ["wechat","telegram"].includes(kind)&&active(controller)&&!!context&&context.expiresAt>Date.now()&&context.event.actorId===event.actorId&&context.event.conversationId===event.conversationId;
  }
  async function sendOutput(event,file,receiptId){
    const current=controller,context=contexts.get(event?.messageId);
    if(!canSendOutput(event))throw Error("原消息平台发送上下文已失效，请从平台发送新消息后继续。");
    if(kind==="wechat"){
      try{return await require("./rea-channel-wechat-output.cjs").sendWechatOutput({event:context.event,file,receiptId,fetch:fetchImpl,signal:current.signal,isCurrent:()=>active(current)&&contexts.get(event.messageId)===context&&context.expiresAt>Date.now(),request:wechat,validate:validateWechat});}
      catch(error){if(error.code==="wechat_auth")reportWechatFailure(error,current,error.message);throw error;}
    }
    const form=new FormData();form.set("chat_id",context.event.chatId??context.event.conversationId);
    if(context.event.messageThreadId!=null)form.set("message_thread_id",String(context.event.messageThreadId));
    form.set("reply_parameters",JSON.stringify({message_id:context.event.replyTo,allow_sending_without_reply:true}));
    form.set("document",new Blob([file.content],{type:file.mimeType}),file.name);
    const response=await fetchImpl("https://api.telegram.org/bot"+config.appSecret+"/sendDocument",{method:"POST",body:form,signal:AbortSignal.any([current.signal,AbortSignal.timeout(45000)]),redirect:"error"});
    if(!active(current))throw Error("Telegram连接已变化，文件发送结果未确认");
    const body=await response.text();if(Buffer.byteLength(body)>1024*1024)throw Error("Telegram文件发送返回内容超限");
    const result=JSON.parse(body);if(!response.ok||result.ok!==true||!Number.isSafeInteger(result.result?.message_id))throw Error("Telegram未确认此文件的发送结果，请检查原平台");
    return {sent:true,messageId:result.result.message_id};
  }
  return {start,stop,reply,...["wechat","telegram"].includes(kind)?{sendOutput,canSendOutput}: {},...kind==="wechat"?{readAttachments:async event=>{const current=controller;return readWechatMedia(event,{fetch:fetchImpl,signal:current.signal,isCurrent:()=>active(current)});}}:kind==="telegram"?{readAttachments:async event=>{const current=controller;return require("./rea-channel-telegram-media.cjs").readTelegramMedia(event,{getFile:fileId=>telegram("getFile",{file_id:fileId},current),fetch:fetchImpl,token:config.appSecret,signal:current.signal,isCurrent:()=>active(current)});}}:{}};
}
module.exports={createExtraPlatform};
