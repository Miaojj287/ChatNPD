"use strict";
const {createTextPartReceipt}=require("./rea-channel-receipt-parts.cjs");

const crypto = require("node:crypto");
const { splitReplyText, sendReplyParts } = require("./rea-channel-reply-text.cjs");
const {wecomMessageContent,readWecomMedia}=require("./rea-channel-wecom-media.cjs");
const {sendWecomOutput}=require("./rea-channel-wecom-output.cjs");
const SOCKET_URL = "wss://openws.work.weixin.qq.com";
const MAX_FRAME_BYTES = 1024 * 1024, MAX_CONTEXTS = 1000, MAX_PENDING = 64, MAX_CALLBACK_QUEUE = 128;
const REPLY_TTL = 24 * 60 * 60 * 1000, MAX_REPLY_BYTES = 20480, ACK_TIMEOUT = 15000;
const HEARTBEAT_INTERVAL = 30000;
const validId = value => typeof value === "string" && value.length > 0 && value.length <= 256 && !/[\x00-\x20\x7f]/.test(value);
const digest = values => crypto.createHash("sha256").update(JSON.stringify(values)).digest("hex");

function normalizeWecom(frame, botId) {
  const body = frame?.body;
  if (frame?.cmd !== "aibot_msg_callback" || !validId(frame.headers?.req_id) || !body ||
      body.aibotid !== botId || body.compat_info != null || !["text","image","file","mixed","voice","video"].includes(body.msgtype) ||
      !["single", "group"].includes(body.chattype) || !validId(body.msgid) ||
      !validId(body.from?.userid)) return null;
  const group = body.chattype === "group", target = group ? body.chatid : body.from.userid;
  if (!validId(target)) return null;
  const parsed=wecomMessageContent(body),text=parsed.text;
  if (!text&&!parsed.media.length || text.length > 24000 || text.includes("\0")) return null;
  return { actorId: body.from.userid, conversationId: (group ? "group:" : "single:") + target,
    messageId: "wecom:" + digest([botId, body.msgid]), text,...parsed.media.length?{media:parsed.media,wecomMedia:parsed.downloads}:{}, group, mentioned: group,
    wecomReply: { reqId: frame.headers.req_id, msgId: body.msgid, target, chatType: body.chattype } };
}

function createWecomPlatform({ config, onMessage, onState, fetch=globalThis.fetch,WebSocket = globalThis.WebSocket }) {
  let closed = true, generation = 0, socket = null, authenticated = false, retired = false, attempt = 0;
  let retry = null, heartbeat = null, handshake = null, callbacks = Promise.resolve(), queuedCallbacks = 0;
  const pending = new Map(), contexts = new Map(), seen = new Map();
  const outputConfig=digest([config.appId,config.appSecret,config.baseUrl]);
  let connectionAbort=new AbortController();
  const current = (g, ws) => !closed && !retired && g === generation && (!ws || socket === ws);
  const state = (status, detail) => onState({ status, detail, changedAt: Date.now() });
  const trim = map => { while (map.size > MAX_CONTEXTS) map.delete(map.keys().next().value); };
  const clearTimers = () => { clearTimeout(retry); clearTimeout(heartbeat); clearTimeout(handshake); retry = heartbeat = handshake = null; };
  function rejectPending(ws, message) {
    for (const [id, entry] of pending) if (!ws || entry.socket === ws) {
      pending.delete(id); clearTimeout(entry.timer); entry.reject(Error(message));
    }
  }
  function detach(message) {
    clearTimers(); authenticated = false;connectionAbort.abort();
    const old = socket; socket = null;
    rejectPending(old, message); contexts.clear();
    if (old) try { old.close(); } catch {}
  }
  function retire(g, ws, detail) {
    if (!current(g, ws)) return;
    retired = true; detach("企业微信连接已结束，已发送回复的结果未确认，不会自动重发");
    state("failed", detail);
  }
  function reconnect(g, ws, detail) {
    if (!current(g, ws)) return;
    detach("企业微信连接已变化，回复结果未确认，完整回复保留在桌面聊天");
    state("reconnecting", detail);
    retry = setTimeout(() => { retry = null; if (current(g)) connect(g); }, Math.min(60000, 1000 * 2 ** Math.min(attempt++, 6)));
    retry.unref?.();
  }
  function requestAck(g, ws, cmd, reqId, body, label, responseKeys=[]) {
    if (!current(g, ws) || ws.readyState !== 1) return Promise.reject(Error("企业微信长连接尚未就绪，消息未发送"));
    if (pending.has(reqId)) return Promise.reject(Error("企业微信对应回复正在等待确认，不会重复发送"));
    if (pending.size >= MAX_PENDING) return Promise.reject(Error("企业微信等待确认的消息过多，请稍后检查结果"));
    return new Promise((resolve, reject) => {
      const entry = { socket: ws, generation: g, resolve, reject, label, responseKeys, timer: null };
      entry.timer = setTimeout(() => {
        if (pending.get(reqId) !== entry) return;
        pending.delete(reqId); reject(Error("企业微信" + label + "响应超时，结果未确认，不会自动重发"));
      }, ACK_TIMEOUT); entry.timer.unref?.(); pending.set(reqId, entry);
      try { ws.send(JSON.stringify({ cmd, headers: { req_id: reqId }, ...(body === undefined ? {} : { body }) })); }
      catch { pending.delete(reqId); clearTimeout(entry.timer); reject(Error("企业微信" + label + "发送结果未确认，不会自动重发")); }
    });
  }
  function beat(g, ws) {
    if (!current(g, ws) || !authenticated) return;
    const id = "chatnpd_ping_" + crypto.randomUUID();
    requestAck(g, ws, "ping", id, undefined, "心跳").then(() => {
      if (current(g, ws)) { heartbeat = setTimeout(() => beat(g, ws), HEARTBEAT_INTERVAL); heartbeat.unref?.(); }
    }).catch(() => { if (current(g, ws)) reconnect(g, ws, "企业微信心跳未确认，正在重新连接"); });
  }
  async function admit(event, g, ws) {
    if (!current(g, ws) || !authenticated) return;
    const contentDigest = digest([event.actorId, event.conversationId, event.text,...event.media?.length?[event.media]:[]]);
    const previous = seen.get(event.messageId);
    if (previous) {
      if (previous !== contentDigest) state("connected", "企业微信已连接；一条重复消息的内容冲突，未再次提交");
      return;
    }
    for (const [id, context] of contexts) if (context.receivedAt < Date.now() - REPLY_TTL) contexts.delete(id);
    const { wecomReply,wecomMedia, ...incoming } = event;
    const context = { ...wecomReply, actorId: event.actorId, conversationId: event.conversationId,
      receivedAt: Date.now(), generation: g, socket: ws, receiptId: null, replyPromise: null,media:wecomMedia??[] };
    contexts.set(event.messageId, context); trim(contexts);
    try {
      await onMessage(incoming);
      if (!current(g, ws) || contexts.get(event.messageId) !== context) return;
      seen.set(event.messageId, contentDigest); trim(seen);
    }
    catch (error) {
      if (!current(g, ws) || contexts.get(event.messageId) !== context) return;
      contexts.delete(event.messageId);
      if (require("./rea-channel-inbound-admission.cjs").isFinalAdmissionError(error)) { seen.set(event.messageId, contentDigest); trim(seen); }
      if (current(g, ws)) state("connected", error?.status === 403
        ? "企业微信已连接；一条消息因允许名单或提及规则被忽略"
        : "企业微信已连接；一条消息未能接收，请检查桌面消息记录");
    }
  }
  function receive(data, g, ws) {
    if (!current(g, ws)) return;
    let bytes, frame;
    try { bytes = Buffer.from(data); if (bytes.length > MAX_FRAME_BYTES) throw Error("too-large"); frame = JSON.parse(bytes.toString("utf8")); }
    catch { reconnect(g, ws, "企业微信消息格式无效或过大，正在重新连接"); return; }
    if (!frame || typeof frame !== "object" || Array.isArray(frame)) return;
    if (frame.cmd === "aibot_event_callback") {
      if (authenticated && frame.body?.aibotid === config.appId && frame.body?.event?.eventtype === "disconnected_event") {
        retire(g, ws, "此企业微信机器人已由另一连接接管，请先结束该连接，再手动连接；不会自动争抢连接");
      }
      return;
    }
    if (frame.cmd === "aibot_msg_callback") {
      if (!authenticated) return;
      let event;try{event=normalizeWecom(frame,config.appId);}catch(error){if(require("./rea-channel-inbound-admission.cjs").isFinalAdmissionError(error)){state("connected","企业微信已连接；一条附件或引用格式无效，未提交桌面");return;}throw error;}
      if (!event) return;
      if (queuedCallbacks >= MAX_CALLBACK_QUEUE) { state("connected", "企业微信接收队列已满，一条消息未能接收，请稍后再发送"); return; }
      queuedCallbacks++;
      callbacks = callbacks.catch(() => {}).then(() => admit(event, g, ws)).finally(() => { queuedCallbacks--; });
      void callbacks.catch(() => { if (current(g, ws)) state("connected", "企业微信消息处理未确认，请检查桌面消息记录"); });
      return;
    }
    if (frame.cmd != null && frame.cmd !== "") return;
    const id = frame.headers?.req_id, entry = pending.get(id);
    if (!entry || entry.socket !== ws || entry.generation !== g || !Number.isSafeInteger(frame.errcode)) return;
    pending.delete(id); clearTimeout(entry.timer);
    if (frame.errcode === 0) entry.resolve({ headers: { req_id: id }, errcode: 0,...entry.responseKeys.length&&frame.body&&typeof frame.body==="object"&&!Array.isArray(frame.body)?{body:Object.fromEntries(entry.responseKeys.filter(key=>Object.hasOwn(frame.body,key)).map(key=>[key,frame.body[key]]))}:{} });
    else entry.reject(Error("企业微信" + entry.label + "失败（代码 " + frame.errcode + "），请检查机器人权限与配置"));
  }
  function connect(g) {
    if (!current(g)) return;
    state(attempt ? "reconnecting" : "connecting", "正在建立企业微信智能机器人长连接");
    if (typeof WebSocket !== "function" || !validId(config.appId) || typeof config.appSecret !== "string" || !config.appSecret) {
      retired = true; state("failed", "请填写企业微信智能机器人的 BotID 和长连接 Secret，并确认运行时支持 WebSocket"); return;
    }
    let ws;
    try { ws = new WebSocket(SOCKET_URL); }
    catch { reconnect(g, null, "企业微信长连接建立失败，正在重新连接"); return; }
    connectionAbort=new AbortController();socket = ws; ws.binaryType = "arraybuffer";
    handshake = setTimeout(() => { if (current(g, ws)) reconnect(g, ws, "企业微信连接尚未确认，正在重新连接"); }, ACK_TIMEOUT); handshake.unref?.();
    ws.addEventListener("open", () => {
      if (!current(g, ws)) { try { ws.close(); } catch {} return; }
      clearTimeout(handshake); handshake = null;
      requestAck(g, ws, "aibot_subscribe", "chatnpd_subscribe_" + crypto.randomUUID(),
        { bot_id: config.appId, secret: config.appSecret }, "订阅").then(() => {
        if (!current(g, ws)) return;
        authenticated = true; attempt = 0; state("connected", "企业微信已连接，等待私聊或群聊 @消息");
        heartbeat = setTimeout(() => beat(g, ws), HEARTBEAT_INTERVAL); heartbeat.unref?.();
      }).catch(() => { if (current(g, ws)) retire(g, ws, "企业微信订阅未确认，请检查 BotID、Secret 与长连接模式后手动连接"); });
    });
    ws.addEventListener("message", event => receive(event.data, g, ws));
    ws.addEventListener("error", () => { if (current(g, ws)) reconnect(g, ws, "企业微信长连接异常，正在重新连接"); });
    ws.addEventListener("close", () => { if (current(g, ws)) reconnect(g, ws, "企业微信长连接已断开，正在重新连接"); });
  }
  async function notify(event,text,noticeId){
    const context=contexts.get(event?.messageId);
    if(!context||!current(context.generation,context.socket)||!authenticated||context.actorId!==event.actorId||context.conversationId!==event.conversationId||context.receivedAt<Date.now()-REPLY_TTL)throw Error("企业微信审批通知上下文已失效");
    if(context.replyPromise||typeof text!=="string"||!text||text.includes("\0")||Buffer.byteLength(text)>MAX_REPLY_BYTES)throw Error("企业微信通知已结束或内容超过平台范围，请在桌面处理");
    context.notices??=new Map();if(context.notices.has(noticeId))return context.notices.get(noticeId);
    context.streamId??="chatnpd_stream_"+crypto.randomUUID();
    const previous=context.notificationPending??Promise.resolve();
    const task=previous.catch(()=>{}).then(()=>{
      if(!current(context.generation,context.socket)||!authenticated||context.receivedAt<Date.now()-REPLY_TTL)throw Error("企业微信审批通知已取消或过期");
      return requestAck(context.generation,context.socket,"aibot_respond_msg",context.reqId,{msgtype:"stream",stream:{id:context.streamId,finish:false,content:text}},"审批通知");
    });context.notificationPending=task;context.notices.set(noticeId,task);return task;
  }
  async function reply(event, text, receiptId) {
    const context = contexts.get(event?.messageId);
    if (!context || !current(context.generation, context.socket) || !authenticated) throw Error("企业微信回复上下文已失效，完整回复保留在桌面聊天，请在平台发送新消息");
    if (context.actorId !== event.actorId || context.conversationId !== event.conversationId) throw Error("企业微信回复目标与接收消息不一致");
    if (!validId(receiptId) || typeof text !== "string" || !text || text.includes("\0")) throw Error("企业微信回复内容无效");
    if (context.replyPromise) {
      if (context.receiptId !== receiptId) throw Error("企业微信此回调已有回复，不会重复发送");
      return context.replyPromise;
    }
    if (context.receivedAt < Date.now() - REPLY_TTL) throw Error("企业微信回复窗口已过期，完整回复保留在桌面聊天，不会自动改为主动推送");
    const parts = splitReplyText(text, { maxBytes: MAX_REPLY_BYTES });
    context.receiptId = receiptId;
    const pendingReply = (async()=>{await context.notificationPending?.catch(()=>{});return sendReplyParts(parts, async (part,index) => {
      if (!current(context.generation, context.socket) || !authenticated || context.receivedAt < Date.now() - REPLY_TTL) throw Error("企业微信回复已取消或过期");
      await requestAck(context.generation, context.socket, "aibot_respond_msg", context.reqId,
        { msgtype: "stream", stream: { id: index===0&&context.streamId?context.streamId:"chatnpd_stream_" + crypto.randomUUID(), finish: true, content: part } }, "回复");
      return createTextPartReceipt({platform:"wecom",statusAccepted:true});
    }, "企业微信");})();
    context.replyPromise = pendingReply;
    return pendingReply;
  }
  function outputContext(event){
    const context=contexts.get(event?.messageId);
    if(!context||!current(context.generation,context.socket)||!authenticated||connectionAbort.signal.aborted||context.receivedAt<Date.now()-REPLY_TTL||context.actorId!==event.actorId||context.conversationId!==event.conversationId||!validId(context.reqId)||!config.allowFrom?.includes(context.actorId)||outputConfig!==digest([config.appId,config.appSecret,config.baseUrl]))return null;
    return context;
  }
  function canSendOutput(event){return outputContext(event)!==null;}
  async function sendOutput(event,file,receiptId){
    const context=outputContext(event),owner=connectionAbort;
    if(!context)throw Error("企业微信原消息或连接已失效，请在原平台发送新消息后继续。");
    context.outputs??=new Map();const key=digest([receiptId,file?.sha256,file?.name]);
    if(context.outputs.has(key))return context.outputs.get(key);
    if(context.outputPending)throw Error("企业微信此消息正在发送文件，请等待发送结果。");
    const task=(async()=>{
      await context.replyPromise?.catch(()=>{});await context.notificationPending?.catch(()=>{});
      return sendWecomOutput({file,receiptId,reqId:context.reqId,signal:owner.signal,isCurrent:()=>connectionAbort===owner&&outputContext(event)===context,
        requestAck:(cmd,id,body,label,keys)=>requestAck(context.generation,context.socket,cmd,id,body,label,keys)});
    })();
    context.outputPending=task;context.outputs.set(key,task);
    try{return await task;}finally{if(context.outputPending===task)context.outputPending=null;}
  }
  function stop() {
    closed = true; generation++; retired = false;
    detach("企业微信频道已断开，已发送回复的结果未确认，不会自动重发"); seen.clear(); callbacks = Promise.resolve();
    state("disconnected", "企业微信已断开连接");
  }
  return { start() { stop(); closed = false; retired = false; attempt = 0; const g = ++generation; connect(g); }, stop, reply, notify, sendOutput, canSendOutput,
    readAttachments:async event=>{const context=contexts.get(event.messageId),owner=connectionAbort;if(!context||context.actorId!==event.actorId||context.conversationId!==event.conversationId||Date.now()-context.receivedAt>5*60*1000)throw Error("企业微信附件原消息上下文不可用或已过期，请重新发送");return readWecomMedia(event,context.media,{fetch,signal:owner.signal,isCurrent:()=>current(context.generation,context.socket)&&authenticated&&connectionAbort===owner});} };
}

module.exports = { createWecomPlatform, normalizeWecom, SOCKET_URL, REPLY_TTL, MAX_REPLY_BYTES, ACK_TIMEOUT, HEARTBEAT_INTERVAL };
