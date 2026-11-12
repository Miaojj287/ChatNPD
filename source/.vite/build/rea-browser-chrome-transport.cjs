"use strict";

// Main-process only. Chrome's ASCIIZ remote-debugging pipe uses UTF-8 JSON
// followed by NUL; child descriptor 3 reads commands and 4 writes replies.
// No endpoint, stream, command body, or event body is persisted or logged.
const { TextDecoder } = require("node:util");
const { randomUUID } = require("node:crypto");
const DEFAULT_LIMITS = Object.freeze({
  maxMessageBytes: 16 * 1024 * 1024, maxQueuedBytes: 32 * 1024 * 1024,
  maxPendingRequests: 256, maxLateHandlers: 128, maxSessions: 1024,
  maxListeners: 256, maxFrameChunks: 8192, maxJsonItems: 200000,
  maxJsonDepth: 64, maxSessionDepth: 32, requestTimeoutMs: 30000,
  maxRequestTimeoutMs: 120000
});
const own = (value, key) => Object.prototype.hasOwnProperty.call(value, key);
const object = value => value != null && typeof value === "object" && !Array.isArray(value);
const token = value => typeof value === "string" && /^[A-Za-z0-9_.:-]{1,512}$/.test(value);
const methodName = value => typeof value === "string" && value.length <= 128 && /^[A-Za-z][A-Za-z0-9_]*\.[A-Za-z][A-Za-z0-9_]*$/.test(value);
function failure(code, message, dispatched = false) {
  return Object.assign(Error(message), { code, effectMayHaveOccurred: dispatched });
}
function limitsFor(input = {}) {
  const result = { ...DEFAULT_LIMITS };
  for (const key of Object.keys(input)) {
    if (!own(result, key) || !Number.isSafeInteger(input[key]) || input[key] < 1 || input[key] > DEFAULT_LIMITS[key])
      throw failure("chrome_pipe_limits_invalid", "浏览器连接容量配置无效");
    result[key] = input[key];
  }
  if (result.maxQueuedBytes < result.maxMessageBytes || result.requestTimeoutMs > result.maxRequestTimeoutMs)
    throw failure("chrome_pipe_limits_invalid", "浏览器连接容量配置无效");
  return Object.freeze(result);
}
function checkJson(value, limits, outbound) {
  const stack = [{ value, depth: 0 }], seen = new Set(); let items = 0;
  while (stack.length) {
    const item = stack.pop(), current = item.value;
    if (++items > limits.maxJsonItems || item.depth > limits.maxJsonDepth)
      throw failure("chrome_pipe_json_limit", "浏览器消息结构超过连接容量");
    if (current == null || typeof current === "string" || typeof current === "boolean") continue;
    if (typeof current === "number" && Number.isFinite(current)) continue;
    if (typeof current !== "object") throw failure("chrome_pipe_json_invalid", "浏览器消息必须是有效 JSON");
    if (seen.has(current)) throw failure("chrome_pipe_json_invalid", "浏览器消息包含循环或重复对象");
    seen.add(current);
    if (outbound && !Array.isArray(current) && ![Object.prototype, null].includes(Object.getPrototypeOf(current)))
      throw failure("chrome_pipe_json_invalid", "浏览器消息对象无效");
    const entries = Object.getOwnPropertyDescriptors(current);
    for (const key of Object.keys(entries)) {
      if (Array.isArray(current) && key === "length") continue;
      const entry = entries[key];
      if (!own(entry, "value") || typeof entry.value === "undefined")
        throw failure("chrome_pipe_json_invalid", "浏览器消息包含不支持的字段");
      stack.push({ value: entry.value, depth: item.depth + 1 });
    }
  }
}

function createPipeTransport({ readPipe, writePipe, child = null, limits: inputLimits, ownsPipes = true } = {}) {
  if (!readPipe || typeof readPipe.on !== "function" || typeof readPipe.removeListener !== "function" ||
      !writePipe || typeof writePipe.write !== "function" || typeof writePipe.on !== "function" || typeof writePipe.removeListener !== "function")
    throw failure("chrome_pipe_streams_missing", "浏览器专用连接尚未建立");
  const limits = limitsFor(inputLimits), decoder = new TextDecoder("utf-8", { fatal: true });
  const pending = new Map(), late = new Map(), sessions = new Map(), listeners = new Set(), closeListeners = new Set();
  // Only actual decoded pipe event objects carry this private provenance.
  const eventLineages = new WeakMap();
  let closed = false, closedError = null, nextId = 0, queue = [], queuedBytes = 0, writing = null;
  let parts = [], partialBytes = 0;
  const counters = { commands: 0, replies: 0, events: 0, unknownReplies: 0, canceled: 0, timeouts: 0, listenerErrors: 0 };

  function notify(set, value) {
    for (const callback of [...set]) {
      try {
        const result = callback(value);
        // The transport never accumulates asynchronous consumer work.
        // Consumers own their queues; attach a rejection sink to their result.
        if (result && typeof result.then === "function") Promise.resolve(result).catch(() => { counters.listenerErrors++; });
      } catch { counters.listenerErrors++; }
    }
  }
  function releaseBytes(item) {
    if (item.accounted) { item.accounted = false; queuedBytes -= item.bytes.length; }
    item.bytes = Buffer.alloc(0);
  }
  function cleanupRequest(item) {
    if (item.timer) clearTimeout(item.timer);
    if (item.signal && item.abort) item.signal.removeEventListener("abort", item.abort);
    item.timer = item.abort = null;
  }
  function settle(item, error, value) {
    if (item.settled) return;
    item.settled = true; pending.delete(item.id); cleanupRequest(item);
    error ? item.reject(error) : item.resolve(value);
  }
  function close(reason = failure("chrome_pipe_closed", "浏览器连接已关闭")) {
    if (closed) return { closed: true, code: closedError.code };
    closed = true;
    closedError = typeof reason?.code === "string" && reason.code.startsWith("chrome_") ? reason : failure("chrome_pipe_closed", "浏览器连接已关闭");
    readPipe.removeListener("data", onData); readPipe.removeListener("end", onEnd); readPipe.removeListener("close", onReadClose);
    writePipe.removeListener("close", onWriteClose);
    // Keep error sinks until stream teardown has completed.
    if (child) { child.removeListener("exit", onChildExit); child.removeListener("error", onChildError); }
    for (const item of pending.values()) settle(item, failure(closedError.code, closedError.message, item.dispatched));
    for (const item of queue) releaseBytes(item);
    queue = []; if (writing) releaseBytes(writing);
    parts = []; partialBytes = 0; late.clear(); sessions.clear(); listeners.clear();
    if (ownsPipes) { try { readPipe.destroy(); } catch {} try { writePipe.destroy(); } catch {} }
    notify(closeListeners, Object.freeze({ code: closedError.code })); closeListeners.clear();
    return { closed: true, code: closedError.code };
  }
  function rejectSessionTree(id) {
    const ids = new Set([id]); let changed = true;
    while (changed) { changed = false; for (const [key, row] of sessions) if (ids.has(row.parentSessionId) && !ids.has(key)) { ids.add(key); changed = true; } }
    for (const key of ids) sessions.delete(key);
    for (const item of pending.values()) if (ids.has(item.sessionId)) settle(item, failure("chrome_target_detached", "浏览器页面连接已解除", item.dispatched));
  }
  function registerSession(id, targetId, parentSessionId = "", targetInfo = null) {
    if (!token(id) || !token(targetId) || parentSessionId && !token(parentSessionId))
      throw failure("chrome_pipe_session_invalid", "浏览器页面连接身份无效");
    const previous = sessions.get(id);
    if (previous && (previous.targetId !== targetId || previous.parentSessionId !== parentSessionId))
      throw failure("chrome_pipe_session_conflict", "浏览器页面连接归属发生变化");
    if (!previous && sessions.size >= limits.maxSessions) throw failure("chrome_pipe_session_limit", "浏览器页面连接超过容量");
    let parent = parentSessionId, depth = 0;
    const visited = new Set([id]);
    while (parent) {
      if (visited.has(parent) || ++depth > limits.maxSessionDepth) throw failure("chrome_pipe_session_invalid", "浏览器页面连接层级无效");
      visited.add(parent); parent = sessions.get(parent)?.parentSessionId ?? "";
    }
    const metadata={};
    if(object(targetInfo)&&targetInfo.targetId===targetId)for(const key of ["targetId","type","url","title","attached","openerId","browserContextId"])
      if(["string","boolean"].includes(typeof targetInfo[key]))metadata[key]=targetInfo[key];
    sessions.set(id,Object.freeze({sessionId:id,targetId,parentSessionId,targetInfo:Object.keys(metadata).length?Object.freeze(metadata):previous?.targetInfo??null}));
  }
  function sessionLineage(sessionId) {
    const chain=[],seen=new Set(); let id=sessionId;
    while(id && chain.length<=limits.maxSessionDepth) {
      if(seen.has(id))throw failure("chrome_pipe_session_invalid","浏览器连接层级出现循环");
      const row=sessions.get(id); if(!row)break;
      seen.add(id);chain.push(row);id=row.parentSessionId;
    }
    return Object.freeze(chain);
  }
  function snapshotEventLineage(method,params,parentSessionId) {
    const affected=[];
    if(method==="Target.attachedToTarget" || method==="Target.detachedFromTarget") {
      if(token(params.sessionId))affected.push(sessionLineage(params.sessionId));
    } else if(method==="Target.targetDestroyed") {
      for(const row of sessions.values())if(row.targetId===params.targetId)affected.push(sessionLineage(row.sessionId));
    }
    return Object.freeze({source:sessionLineage(parentSessionId),affected:Object.freeze(affected)});
  }
  function relatedSessions(rootSessionId) {
    if(!token(rootSessionId)||!sessions.has(rootSessionId))throw failure("chrome_target_detached","浏览器页面连接已解除");
    return Object.freeze([...sessions.values()].filter(row=>isDescendantOf(row.sessionId,rootSessionId)));
  }
  function dispatch(message) {
    if (!object(message)) throw failure("chrome_pipe_reply_invalid", "浏览器消息格式无效");
    checkJson(message, limits, false);
    if (own(message, "id")) {
      if (!Number.isSafeInteger(message.id) || message.id <= 0) throw failure("chrome_pipe_reply_invalid", "浏览器回复标识无效");
      const item = pending.get(message.id), abandoned = late.get(message.id);
      if (!item) {
        counters.unknownReplies++;
        if (abandoned) {
          if((message.sessionId??"")!==abandoned.sessionId || own(message,"error")===own(message,"result"))
            throw failure("chrome_pipe_reply_invalid","迟到浏览器回复的归属或状态无效");
          late.delete(message.id);
          if(own(message,"error")) {
            if(!object(message.error)||!Number.isInteger(message.error.code))throw failure("chrome_pipe_reply_invalid","迟到浏览器错误回复无效");
            if(abandoned.onError)notify(new Set([abandoned.onError]),Object.freeze({protocolCode:message.error.code}));
          } else if(abandoned.onResult)notify(new Set([abandoned.onResult]),message.result??{});
        }
        return;
      }
      if ((message.sessionId ?? "") !== item.sessionId || own(message, "error") === own(message, "result"))
        throw failure("chrome_pipe_reply_invalid", "浏览器回复归属或状态无效");
      counters.replies++;
      if (own(message, "error")) {
        if (!object(message.error) || !Number.isInteger(message.error.code)) throw failure("chrome_pipe_reply_invalid", "浏览器错误回复无效");
        const error = failure("chrome_cdp_command_failed", "浏览器未接受该页面操作", item.dispatched);
        error.method = item.method; error.protocolCode = message.error.code;
        // Internal CDP callers may inspect this; renderers must get a projection.
        error.protocolError = Object.freeze({ ...message.error }); settle(item, error);
      } else settle(item, null, message.result);
      return;
    }
    if (!methodName(message.method) || own(message, "params") && !object(message.params) || own(message, "sessionId") && !token(message.sessionId))
      throw failure("chrome_pipe_event_invalid", "浏览器事件格式无效");
    const params = message.params ?? {}, parentSessionId = message.sessionId ?? "";
    if (message.method === "Target.attachedToTarget") registerSession(params.sessionId, params.targetInfo?.targetId, parentSessionId,params.targetInfo);
    // Capture real source/affected ancestors before a detach removes its tree.
    const lineage=snapshotEventLineage(message.method,params,parentSessionId);
    if (message.method === "Target.detachedFromTarget") { if (!token(params.sessionId)) throw failure("chrome_pipe_event_invalid", "浏览器解除连接事件无效"); rejectSessionTree(params.sessionId); }
    if (message.method === "Target.targetDestroyed") for (const [id, row] of sessions) if (row.targetId === params.targetId) rejectSessionTree(id);
    counters.events++;
    const event = Object.freeze({ method: message.method, params, sessionId: parentSessionId });
    eventLineages.set(event,lineage);
    for (const row of [...listeners]) if ((!row.hasSession || row.sessionId === parentSessionId) && (!row.method || row.method === message.method)) notify(new Set([row.callback]), event);
  }
  function append(part) {
    if (!part.length) return;
    if (partialBytes + part.length > limits.maxMessageBytes || parts.length >= limits.maxFrameChunks)
      throw failure("chrome_pipe_message_limit", "浏览器页面消息超过连接容量");
    parts.push(part); partialBytes += part.length;
  }
  function onData(value) {
    if (closed) return;
    try {
      if (!Buffer.isBuffer(value) && !(value instanceof Uint8Array)) throw failure("chrome_pipe_encoding_invalid", "浏览器连接必须传输原始字节");
      const chunk = Buffer.isBuffer(value) ? value : Buffer.from(value);
      let at = 0;
      while (at < chunk.length && !closed) {
        const end = chunk.indexOf(0, at);
        if (end < 0) { append(chunk.subarray(at)); break; }
        append(chunk.subarray(at, end));
        if (partialBytes) {
          const bytes = parts.length === 1 ? parts[0] : Buffer.concat(parts, partialBytes);
          parts = []; partialBytes = 0;
          dispatch(JSON.parse(decoder.decode(bytes)));
        }
        at = end + 1;
      }
    } catch (error) { close(typeof error?.code === "string" && error.code.startsWith("chrome_") ? error : failure("chrome_pipe_reply_invalid", "浏览器连接消息无法解析")); }
  }
  function onEnd() { close(failure(partialBytes ? "chrome_pipe_frame_incomplete" : "chrome_pipe_ended", partialBytes ? "浏览器消息未完整接收" : "浏览器连接已结束")); }
  function onReadClose() { close(failure("chrome_pipe_closed", "浏览器连接已关闭")); }
  function onWriteClose() { close(failure("chrome_pipe_closed", "浏览器连接已关闭")); }
  function onStreamError() { close(failure("chrome_pipe_io_failed", "浏览器连接暂时不可用")); }
  function onChildExit() { close(failure("chrome_process_exited", "对应浏览器环境已退出")); }
  function onChildError() { close(failure("chrome_process_unavailable", "对应浏览器环境无法运行")); }
  readPipe.on("data", onData); readPipe.on("end", onEnd); readPipe.on("close", onReadClose); readPipe.on("error", onStreamError);
  writePipe.on("close", onWriteClose); writePipe.on("error", onStreamError);
  if (child) { child.on("exit", onChildExit); child.on("error", onChildError); }

  function pump() {
    if (closed || writing) return;
    let item;
    while (queue.length) {
      item = queue.shift();
      if (!item.settled) break;
      releaseBytes(item); item = null;
    }
    if (!item) return;
    writing = item;
    try {
      if(item.onDispatched)item.onDispatched(Object.freeze({requestId:item.id,method:item.method,sessionId:item.sessionId}));
      item.dispatched = true; counters.commands++;
      writePipe.write(item.bytes, error => {
        releaseBytes(item); writing = null;
        if (error) onStreamError(); else pump();
      });
    } catch { releaseBytes(item); writing = null; onStreamError(); }
  }
  function send(method, params = {}, options = {}) {
    return new Promise((resolve, reject) => {
      let item;
      try {
        if (closed) throw failure(closedError.code, closedError.message);
        if (!methodName(method) || !object(params) || !object(options)) throw failure("chrome_cdp_request_invalid", "浏览器操作参数无效");
        const sessionId = options.sessionId ?? "", timeoutMs = options.timeoutMs ?? limits.requestTimeoutMs, signal = options.signal;
        if (sessionId && (!token(sessionId) || !sessions.has(sessionId))) throw failure("chrome_target_detached", "浏览器页面连接已失效");
        if (!Number.isSafeInteger(timeoutMs) || timeoutMs < 1 || timeoutMs > limits.maxRequestTimeoutMs ||
            signal != null && (typeof signal.aborted !== "boolean" || typeof signal.addEventListener !== "function" || typeof signal.removeEventListener !== "function") ||
            [options.onLateResult,options.onLateError,options.onDispatched].some(callback=>callback!=null&&typeof callback!=="function")) throw failure("chrome_cdp_request_invalid", "浏览器操作期限或取消参数无效");
        if (signal?.aborted) throw failure("chrome_command_canceled", "浏览器操作已取消");
        if (pending.size >= limits.maxPendingRequests || nextId >= Number.MAX_SAFE_INTEGER) throw failure("chrome_pipe_request_limit", "浏览器连接正忙，请稍后重试");
        checkJson(params, limits, true);
        const id = ++nextId, message = { id, method, params, ...(sessionId ? { sessionId } : {}) }, json = JSON.stringify(message);
        const byteLength = Buffer.byteLength(json);
        if (byteLength > limits.maxMessageBytes || queuedBytes + byteLength + 1 > limits.maxQueuedBytes) throw failure("chrome_pipe_queue_limit", "浏览器操作超过连接容量");
        item = { id, method, sessionId, resolve, reject, signal, bytes: Buffer.from(json + "\0"), accounted: true, dispatched: false, settled: false, timer: null, abort: null, onDispatched:options.onDispatched };
        const cancel = timedOut => {
          if (item.settled) return;
          timedOut ? counters.timeouts++ : counters.canceled++;
          if (item.dispatched && (options.onLateResult || options.onLateError)) {
            if (late.size >= limits.maxLateHandlers) { close(failure("chrome_pipe_late_limit", "浏览器取消操作仍在等待清理")); return; }
            late.set(item.id, {sessionId:item.sessionId,onResult:options.onLateResult,onError:options.onLateError});
          }
          settle(item, failure(timedOut ? "chrome_command_timeout" : "chrome_command_canceled", timedOut ? "浏览器操作等待超时" : "浏览器操作已取消", item.dispatched));
          pump();
        };
        item.abort = () => cancel(false);
        pending.set(id, item); queuedBytes += item.bytes.length; queue.push(item);
        item.timer = setTimeout(() => cancel(true), timeoutMs); item.timer.unref?.();
        if (signal) { signal.addEventListener("abort", item.abort, { once: true }); if (signal.aborted) item.abort(); }
        pump();
      } catch (error) {
        if (item) { settle(item, error); pump(); } else reject(error);
      }
    });
  }
  function onEvent(callback, options = {}) {
    if (closed) throw failure(closedError.code, closedError.message);
    if (typeof callback !== "function" || !object(options) || listeners.size + closeListeners.size >= limits.maxListeners ||
        options.sessionId != null && options.sessionId !== "" && !token(options.sessionId) || options.method != null && !methodName(options.method))
      throw failure("chrome_pipe_listener_invalid", "浏览器事件订阅无效或超过容量");
    const row = { callback, hasSession: own(options, "sessionId"), sessionId: options.sessionId ?? "", method: options.method ?? null };
    listeners.add(row); let removed = false;
    return () => { if (!removed) { removed = true; listeners.delete(row); } };
  }
  function onClose(callback) {
    if (typeof callback !== "function" || listeners.size + closeListeners.size >= limits.maxListeners) throw failure("chrome_pipe_listener_invalid", "浏览器事件订阅无效或超过容量");
    if (closed) { notify(new Set([callback]), Object.freeze({ code: closedError.code })); return () => {}; }
    closeListeners.add(callback); return () => closeListeners.delete(callback);
  }
  async function attachToTarget(targetId, options = {}) {
    if (!token(targetId)) throw failure("chrome_target_invalid", "浏览器页面标识无效");
    const parentSessionId = options.sessionId ?? "",requestToken=options.requestToken??randomUUID();
    if(!token(requestToken)||[options.onAttachmentDispatched,options.onLateAttachment,options.onLateAttachmentReleased,options.onLateAttachmentFailed].some(callback=>callback!=null&&typeof callback!=="function"))
      throw failure("chrome_pipe_listener_invalid","浏览器连接归属回调无效");
    const context=Object.freeze({requestToken,targetId,parentSessionId});
    const lateFailed=()=>{try{options.onLateAttachmentFailed?.(context);}catch{}};
    const lateCleanup=result=>{
      if(!token(result?.sessionId))return; // An invalid success cannot prove no attachment.
      const attachment=Object.freeze({...context,sessionId:result.sessionId});
      try {registerSession(result.sessionId,targetId,parentSessionId);}catch {return;}
      try {options.onLateAttachment?.(attachment);}catch {}
      let released=false;
      const confirmed=()=>{
        if(released)return;released=true;rejectSessionTree(result.sessionId);
        try {options.onLateAttachmentReleased?.(attachment);}catch {}
      };
      if(!closed)send("Target.detachFromTarget",{sessionId:result.sessionId},{sessionId:parentSessionId,timeoutMs:5000,onLateResult:confirmed}).then(confirmed).catch(()=>{
        // The exact request token/session remains owned until confirmed detach or engine exit.
      });
    };
    const result = await send("Target.attachToTarget", { targetId, flatten: true }, {...options,
      onDispatched:()=>options.onAttachmentDispatched?.(context),onLateResult:lateCleanup,onLateError:lateFailed});
    if (options.signal?.aborted) { lateCleanup(result); throw failure("chrome_command_canceled", "浏览器操作已取消", true); }
    registerSession(result?.sessionId, targetId, parentSessionId);
    return Object.freeze({...context,sessionId:result.sessionId});
  }
  async function detachSession(sessionId, options = {}) {
    if(closed)throw failure(closedError.code,closedError.message);
    const row = sessions.get(sessionId); if (!row) return { detached: true, alreadyDetached: true };
    let confirmed=false;
    const done=()=>{
      if(confirmed)return;confirmed=true;rejectSessionTree(sessionId);
      try{options.onDetached?.(Object.freeze({sessionId,targetId:row.targetId,parentSessionId:row.parentSessionId}));}catch{}
    };
    await send("Target.detachFromTarget", { sessionId }, { ...options, sessionId: row.parentSessionId,onLateResult:done });
    done(); return { detached: true };
  }
  function isDescendantOf(sessionId, ancestorSessionId) {
    let current = sessionId, depth = 0;
    while (current && depth++ <= limits.maxSessionDepth) { if (current === ancestorSessionId) return sessions.has(current); current = sessions.get(current)?.parentSessionId ?? ""; }
    return false;
  }
  return Object.freeze({ send, onEvent, onClose, attachToTarget, detachSession, isDescendantOf, close,
    sessionInfo: sessionId => sessions.get(sessionId) ?? null, relatedSessions,
    eventLineage:event=>eventLineages.get(event)??null,
    snapshot: () => Object.freeze({ closed, code: closedError?.code ?? null, pendingRequests: pending.size,
      queuedBytes, retainedLateHandlers: late.size, sessions: sessions.size, ...counters }), limits });
}

module.exports = { createPipeTransport, DEFAULT_LIMITS };
