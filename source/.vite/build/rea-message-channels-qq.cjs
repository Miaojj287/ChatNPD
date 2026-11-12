"use strict";
const {createTextPartReceipt}=require("./rea-channel-receipt-parts.cjs");

// QQ's current gateway and OpenAPI. Tokens and resume state are per adapter.
const crypto = require("node:crypto");
const { splitReplyText, sendReplyParts } = require("./rea-channel-reply-text.cjs");
const {qqMessageContent,readQQMedia}=require("./rea-channel-qq-media.cjs");
const {sendQQOutput}=require("./rea-channel-qq-output.cjs");
const API = "https://api.bot.qq.com";
const MAX_BYTES = 1024 * 1024, MAX_CONTEXTS = 1000, REPLY_TTL = 5 * 60 * 1000;
const INTENTS = 1 << 25;
const safeId = value => typeof value === "string" && value.length > 0 && value.length <= 256 && !/[\x00-\x20\x7f]/.test(value);
const hash = values => crypto.createHash("sha256").update(JSON.stringify(values)).digest("hex");

function allowedQQSocket(value) {
  const url = new URL(value);
  if (url.protocol !== "wss:" || url.hostname !== "api.bot.qq.com" || url.username || url.password ||
      url.hash || url.port && url.port !== "443") throw Error("QQ 返回了不受信任的长连接地址");
  return url.toString();
}

function normalizeQQ(frame, botId) {
  const type = frame?.t, value = frame?.d;
  if (frame?.op !== 0 || !["C2C_MESSAGE_CREATE", "GROUP_AT_MESSAGE_CREATE"].includes(type) ||
      !value || value.author?.bot === true || value.content!=null&&typeof value.content !== "string" ||
      value.message_type != null && ![0,103].includes(value.message_type)) return null;
  const group = type === "GROUP_AT_MESSAGE_CREATE";
  const actorId = group ? value.author?.member_openid : value.author?.user_openid;
  const targetId = group ? value.group_openid : actorId;
  if (!safeId(actorId) || !safeId(targetId) || !safeId(value.id)) return null;
  const parsed=qqMessageContent(value);let text=parsed.text;
  if (safeId(botId)) text = text.replaceAll("<@" + botId + ">", "").replaceAll("<@!" + botId + ">", "");
  text = text.trim();
  if (!text&&!parsed.media.length || text.length > 24000 || text.includes("\0")) return null;
  const ext = Array.isArray(value.message_scene?.ext) ? value.message_scene.ext : [];
  const index = ext.find(item => typeof item === "string" && item.startsWith("msg_idx="))?.slice(8);
  const messageId = "qq:" + hash([type, targetId, value.id, index ?? null, value.msg_seq ?? null]);
  return { actorId, conversationId: (group ? "group:" : "c2c:") + targetId, messageId, text,...parsed.media.length?{media:parsed.media,qqMedia:parsed.downloads}:{},
    group, mentioned: group, qqReply: { kind: group ? "group" : "c2c", targetId, messageId: value.id } };
}

function createQQPlatform({ config, onMessage, onState, fetch = globalThis.fetch, WebSocket = globalThis.WebSocket }) {
  let closed = true, generation = 0, socket = null, retry = null, heartbeat = null, ackDeadline = null, handshake = null;
  let lifetime = new AbortController(), token = null, tokenExpiry = 0, tokenPromise = null;
  let sessionId = null, botId = null, lastSeq = null, heartbeatMs = 45000, attempt = 0, connected = false;
  let dispatchChain = Promise.resolve();
  const contexts = new Map(), seen = new Map(), sequences = new Map();
  const configStamp=()=>hash(config);
  const state = (status, detail) => onState({ status, detail, changedAt: Date.now() });
  const current = (g, ws) => !closed && g === generation && (!ws || socket === ws);
  const clearSocketTimers = () => { clearTimeout(heartbeat); clearTimeout(ackDeadline); clearTimeout(handshake); heartbeat = ackDeadline = handshake = null; };
  const trim = map => { while (map.size > MAX_CONTEXTS) map.delete(map.keys().next().value); };
  const resetSession = () => { sessionId = botId = lastSeq = null; };
  async function request(suffix, options = {}) {
    const response = await fetch(API + suffix, { ...options, redirect: "error",
      headers: { accept: "application/json", ...options.headers },
      signal: AbortSignal.any([lifetime.signal, AbortSignal.timeout(15000)]) });
    if (!response.ok) throw Error("QQ 平台请求失败（HTTP " + response.status + "）");
    const reader = response.body?.getReader();
    if (!reader) throw Error("QQ 平台返回为空");
    const parts = []; let size = 0;
    try { for (;;) { const { done, value } = await reader.read(); if (done) break;
      size += value.length; if (size > MAX_BYTES) { await reader.cancel(); throw Error("QQ 平台响应过大"); } parts.push(Buffer.from(value));
    } } finally { reader.releaseLock(); }
    let result; try { result = JSON.parse(Buffer.concat(parts).toString("utf8")); } catch { throw Error("QQ 平台返回了无效 JSON"); }
    if (result?.code != null && result.code !== 0) throw Error("QQ 平台返回错误（代码 " + (Number.isSafeInteger(result.code) ? result.code : "未知") + "）");
    return result;
  }
  async function accessToken() {
    if (token && tokenExpiry > Date.now() + 60000) return token;
    if (tokenPromise) return tokenPromise;
    const g = generation;
    const pending = (async () => {
      const result = await request("/app/getAppAccessToken", { method: "POST", headers: { "content-type": "application/json" },
        body: JSON.stringify({ appId: config.appId, clientSecret: config.appSecret }) });
      const seconds = Number(result.expires_in);
      if (typeof result.access_token !== "string" || !result.access_token || result.access_token.length > 8192 || /[\r\n]/.test(result.access_token) ||
          !Number.isFinite(seconds) || seconds <= 0) throw Error("QQ 没有返回有效访问凭证");
      if (!current(g)) throw Error("QQ 频道已断开");
      token = result.access_token; tokenExpiry = Date.now() + Math.min(seconds, 7200) * 1000; return token;
    })();
    tokenPromise = pending;
    try { return await pending; } finally { if (tokenPromise === pending) tokenPromise = null; }
  }
  function send(ws, value) { if (ws.readyState === 1) ws.send(JSON.stringify(value)); }
  function reconnect(g, detail, refresh = false, sessionReset = false, wait) {
    if (!current(g)) return;
    clearSocketTimers(); connected = false;
    if (refresh) { token = null; tokenExpiry = 0; }
    if (sessionReset) resetSession();
    const previous = socket; socket = null; if (previous) try { previous.close(); } catch {}
    clearTimeout(retry); state("reconnecting", detail);
    retry = setTimeout(() => { retry = null; if (current(g)) void connect(g); }, wait ?? Math.min(60000, 1000 * 2 ** Math.min(attempt++, 6)));
    retry.unref?.();
  }
  function beat(g, ws) {
    if (!current(g, ws) || ws.readyState !== 1) return;
    if (ackDeadline) return reconnect(g, "QQ 长连接心跳未确认，正在重新连接");
    send(ws, { op: 1, d: lastSeq });
    ackDeadline = setTimeout(() => reconnect(g, "QQ 长连接心跳超时，正在重新连接"), Math.max(5000, Math.min(30000, heartbeatMs)));
    ackDeadline.unref?.();
    heartbeat = setTimeout(() => beat(g, ws), heartbeatMs); heartbeat.unref?.();
  }
  async function dispatch(frame, g, ws) {
    if (!current(g, ws)) return;
    if (!Number.isSafeInteger(frame.s) || frame.s < 0) throw Error("QQ 消息序号无效");
    if (lastSeq != null && frame.s <= lastSeq && !["READY", "RESUMED"].includes(frame.t)) return;
    if (frame.t === "READY") {
      if (!safeId(frame.d?.session_id) || !safeId(frame.d?.user?.id) || frame.d.user.bot !== true) throw Error("QQ 机器人身份未确认");
      sessionId = frame.d.session_id; botId = frame.d.user.id; lastSeq = frame.s;
      attempt = 0; connected = true; clearTimeout(handshake); handshake = null; state("connected", "QQ 已连接，等待单聊或群聊 @消息"); return;
    }
    if (frame.t === "RESUMED") {
      if (!sessionId || !botId) throw Error("QQ 恢复身份未确认");
      lastSeq = frame.s; attempt = 0; connected = true; clearTimeout(handshake); handshake = null;
      state("connected", "QQ 长连接已恢复"); return;
    }
    if (!sessionId || !botId) throw Error("QQ 消息在身份验证前到达");
    let event;try{event=normalizeQQ(frame,botId);}catch(error){if(!require("./rea-channel-inbound-admission.cjs").isFinalAdmissionError(error))throw error;state("connected","QQ 已连接；一条消息的附件或引用格式无效，未提交桌面");if(current(g,ws))lastSeq=frame.s;return;}
    if (event) {
      for (const [id, entry] of contexts) if (entry.receivedAt < Date.now() - REPLY_TTL) contexts.delete(id);
      if (!seen.has(event.messageId)) {
        const context = { ...event.qqReply, actorId: event.actorId, conversationId: event.conversationId,
          receivedAt: Date.now(), replyPending: null, replies: new Map(),media:event.qqMedia??[],
          outputGeneration:g,outputOwner:lifetime,outputBotId:botId,outputConfig:configStamp(),outputs:new Map() };
        contexts.set(event.messageId, context); trim(contexts);
        const { qqReply,qqMedia, ...incoming } = event;
        try { await onMessage(incoming); }
        catch (error) {
          if (!require("./rea-channel-inbound-admission.cjs").isFinalAdmissionError(error)) { contexts.delete(event.messageId); throw Error("QQ 消息未能提交，请查看消息记录"); }
          state("connected", "QQ 已连接；一条消息因允许名单或提及规则被忽略");
        }
        seen.set(event.messageId, true); trim(seen);
      }
    }
    if (current(g, ws)) lastSeq = frame.s;
  }
  function receive(data, g, ws, access) {
    if (!current(g, ws)) return;
    let bytes; try { bytes = Buffer.from(data); } catch { return reconnect(g, "QQ 长连接消息格式无效，正在重新连接"); }
    if (bytes.length > MAX_BYTES) return reconnect(g, "QQ 消息过大，正在重新连接");
    let frame; try { frame = JSON.parse(bytes.toString("utf8")); } catch { return reconnect(g, "QQ 长连接消息无效，正在重新连接"); }
    if (frame.op === 11) { clearTimeout(ackDeadline); ackDeadline = null; return; }
    if (frame.op === 1) { if (connected) beat(g, ws); return; }
    if (frame.op === 7) return reconnect(g, "QQ 平台要求重新连接");
    if (frame.op === 9) return reconnect(g, "QQ 会话凭证失效，正在重新连接", frame.d !== true, frame.d !== true, 3000);
    if (frame.op === 10) {
      const interval = Number(frame.d?.heartbeat_interval);
      if (!Number.isFinite(interval) || interval < 1000 || interval > 300000) return reconnect(g, "QQ 心跳参数无效，正在重新连接");
      heartbeatMs = interval;
      const canResume = sessionId && botId && lastSeq != null;
      send(ws, canResume ? { op: 6, d: { token: "QQBot " + access, session_id: sessionId, seq: lastSeq } }
        : { op: 2, d: { token: "QQBot " + access, intents: INTENTS, shard: [0, 1] } });
      clearTimeout(heartbeat); heartbeat = setTimeout(() => beat(g, ws), heartbeatMs); heartbeat.unref?.(); return;
    }
    if (frame.op === 0) {
      dispatchChain = dispatchChain.catch(() => {}).then(() => dispatch(frame, g, ws));
      void dispatchChain.catch(() => { if (current(g, ws)) reconnect(g, "QQ 消息处理未确认，正在恢复长连接"); });
    }
  }
  async function connect(g) {
    if (!current(g)) return;
    state(attempt ? "reconnecting" : "connecting", "正在验证 QQ 机器人凭据并建立长连接");
    try {
      if (typeof WebSocket !== "function") throw Error("当前运行时不支持 QQ WebSocket");
      if (!safeId(config.appId) || typeof config.appSecret !== "string" || !config.appSecret) throw Error("请填写 QQ App ID 和 App Secret");
      const access = await accessToken(); if (!current(g)) return;
      const gateway = await request("/gateway", { headers: { authorization: "QQBot " + access } });
      const url = allowedQQSocket(gateway.url); if (!current(g)) return;
      const ws = new WebSocket(url); socket = ws; ws.binaryType = "arraybuffer";
      handshake = setTimeout(() => reconnect(g, "QQ 连接或身份确认超时，正在重连"), 15000); handshake.unref?.();
      ws.addEventListener("message", event => receive(event.data, g, ws, access));
      ws.addEventListener("error", () => { if (current(g, ws)) state("reconnecting", "QQ 长连接异常，等待重连"); });
      ws.addEventListener("close", event => {
        if (!current(g, ws)) return;
        if ([4914, 4915].includes(event.code)) { clearSocketTimers(); socket = null; connected = false;
          state("failed", "QQ 机器人尚未获准接收单聊或群聊消息，请检查开放平台权限"); return; }
        reconnect(g, "QQ 长连接已断开，正在重新连接", event.code === 4004,
          [4004, 4006, 4007, 4009].includes(event.code), event.code === 4008 ? 60000 : undefined);
      });
    } catch (error) { if (current(g)) { state("failed", error.message.startsWith("QQ") || error.message.startsWith("请填写") || error.message.startsWith("当前") ? error.message : "QQ 连接失败，请检查凭据、网络与开放平台权限");
      clearTimeout(retry); retry = setTimeout(() => { retry = null; if (current(g)) { attempt++; void connect(g); } }, Math.min(60000, 5000 * 2 ** Math.min(attempt, 4))); retry.unref?.(); } }
  }
  async function reply(event, text, receiptId, notification=false) {
    const context = contexts.get(event?.messageId);
    if (closed || !connected || !context) throw Error("QQ 回复上下文不可用，请在 QQ 发送新消息");
    if (context.actorId !== event.actorId || context.conversationId !== event.conversationId) throw Error("QQ 回复目标与接收消息不一致");
    if (typeof text !== "string" || !text || typeof receiptId !== "string" || !receiptId) throw Error("QQ 回复内容无效");
    if (context.replies.has(receiptId)) return context.replies.get(receiptId);
    // QQ's documented group callback permits at most five replies. Keep the
    // existing conservative four-reply boundary for C2C until confirmed there.
    const maxReplies = context.kind === "group" ? 5 : 4;
    const parts = splitReplyText(text, { maxBytes: 7200, maxCodePoints: 1800, maxParts: maxReplies });
    const key = hash([context.kind, context.targetId, context.messageId]);
    const nextSeq = sequences.get(key) ?? 0;
    if (nextSeq + parts.length > maxReplies-(notification?1:0)) throw Error("QQ 此消息最多可发送 " + maxReplies + " 段被动回复，完整回复保留在桌面聊天和频道 API；不会自动改为主动消息");
    const g = generation;
    const sendReply = async () => {
      if (!current(g) || !connected || context.receivedAt < Date.now() - REPLY_TTL) throw Error("QQ 回复窗口已过期，请在 QQ 发送新消息");
      const access = await accessToken(); let lastId = null;
      const delivery = await sendReplyParts(parts, async part => {
        if (!current(g) || !connected || context.receivedAt < Date.now() - REPLY_TTL) throw Error("QQ 回复已取消或过期，完整回复保留在桌面聊天");
        const seq = (sequences.get(key) ?? 0) + 1; sequences.set(key, seq); trim(sequences);
        const value = await request("/v2/" + (context.kind === "c2c" ? "users" : "groups") + "/" + encodeURIComponent(context.targetId) + "/messages",
          { method: "POST", headers: { "content-type": "application/json", authorization: "QQBot " + access },
            body: JSON.stringify({ msg_type: 0, content: part, msg_id: context.messageId, msg_seq: seq }) });
        if (!safeId(value.id)) throw Error("QQ 未确认回复发送结果，请检查平台消息；不会自动重发");
        lastId = value.id; return createTextPartReceipt({platform:"qq",messageId:value.id});
      }, "QQ");
      return { ...delivery, messageId: lastId };
    };
    if (context.replyPending) throw Error("QQ 当前消息正在发送回复，请稍后检查结果");
    const pending = sendReply(); context.replyPending = pending; context.replies.set(receiptId, pending);
    try { return await pending; } finally { context.replyPending = null; }
  }
  function outputContext(event){
    const context=contexts.get(event?.messageId);
    if(!context||closed||!connected||lifetime.signal.aborted||context.outputGeneration!==generation
      ||context.outputOwner!==lifetime||context.outputBotId!==botId||context.outputConfig!==configStamp()
      ||context.receivedAt<Date.now()-REPLY_TTL||context.actorId!==event.actorId||context.conversationId!==event.conversationId
      ||!config.allowFrom?.includes(context.actorId)||!["c2c","group"].includes(context.kind)
      ||!safeId(context.targetId)||!safeId(context.messageId))return null;
    return context;
  }
  const outputQuota=context=>{const key=hash([context.kind,context.targetId,context.messageId]);return (sequences.get(key)??0)<(context.kind==="group"?5:4);};
  function canSendOutput(event){const context=outputContext(event);return !!context&&!context.replyPending&&outputQuota(context);}
  async function sendOutput(event,file,receiptId){
    const context=outputContext(event);
    if(!context)throw Error("QQ 原消息、授权或发送上下文已失效，请在平台发送新消息后继续。");
    if(typeof receiptId!=="string"||!receiptId||receiptId.length>512||/[\x00-\x1f\x7f]/.test(receiptId))throw Error("QQ 文件回传记录无效。");
    const signature=hash([file?.kind,file?.name,file?.bytes,file?.sha256,file?.mimeType]),existing=context.outputs.get(receiptId);
    if(existing){if(existing.signature!==signature)throw Error("QQ 文件回传记录与原件不一致。");return existing.promise;}
    if(context.replyPending)throw Error("QQ 当前消息正在发送回复，请稍后检查结果。");
    if(!outputQuota(context))throw Error("QQ 此消息的被动回复次数已用完，原件保留在桌面结果中；请在QQ发送新消息。");
    const owner=lifetime,g=generation;
    const pending=(async()=>{const access=await accessToken();
      return sendQQOutput({file,receiptId,kind:context.kind,targetId:context.targetId,messageId:context.messageId,
        token:access,fetch,signal:owner.signal,isCurrent:()=>current(g)&&lifetime===owner&&outputContext(event)===context,
        reserveSequence:()=>{if(outputContext(event)!==context||!outputQuota(context))throw Error("QQ 原消息已过期或被动回复次数已用完。");
          const key=hash([context.kind,context.targetId,context.messageId]),seq=(sequences.get(key)??0)+1;
          sequences.set(key,seq);trim(sequences);return seq;}});
    })();
    context.replyPending=pending;context.outputs.set(receiptId,{signature,promise:pending});trim(context.outputs);
    try{return await pending;}finally{if(context.replyPending===pending)context.replyPending=null;}
  }
  function stop() { closed = true; generation++; lifetime.abort(); clearTimeout(retry); retry = null; clearSocketTimers();
    const old = socket; socket = null; if (old) try { old.close(); } catch {}
    connected = false; token = tokenPromise = null; tokenExpiry = 0; resetSession(); contexts.clear(); seen.clear(); sequences.clear();
    dispatchChain = Promise.resolve(); state("disconnected", "QQ 已断开连接"); }
  return { start() { stop(); closed = false; lifetime = new AbortController(); attempt = 0; const g = ++generation; void connect(g); }, stop, reply, sendOutput, canSendOutput, notify:(event,text,id)=>reply(event,text,id,true),
    readAttachments:async event=>{const g=generation,owner=lifetime,context=contexts.get(event.messageId);if(!context||context.actorId!==event.actorId||context.conversationId!==event.conversationId)throw Error("QQ 附件原消息归属不可用");return readQQMedia(event,context.media,{fetch,signal:owner.signal,isCurrent:()=>current(g)&&lifetime===owner});} };
}

module.exports = { createQQPlatform, normalizeQQ, allowedQQSocket, INTENTS, REPLY_TTL };
