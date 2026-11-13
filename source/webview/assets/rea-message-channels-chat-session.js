import { chatChannelContent } from "./rea-channel-public-content.js";
import {readChannelMessageAttachments,savedChannelAttachmentsMatch} from "./rea-message-channels-attachments.js";
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/;
const OPERATIONS = new Set(["create", "list", "verify", "resume", "send", "status", "stop"]);
const DRAFT_ARRAYS = ["draftImages", "draftFiles", "draftSelectedTextAttachments", "draftMcpAppSources"];
const ADMISSION_WAIT_MS = 8000;
const MAX_ADMISSIONS = 256;
const REPLY_MAX_BYTES = 1024 * 1024;
const error = (code, message) => Object.assign(new Error(message), { code });
const sessionIdFor = id => `chat:${id}`;
function chatId(value) {
  if (typeof value !== "string" || !value.startsWith("chat:") || !UUID.test(value.slice(5))) throw error("invalid_session", "普通 Chat 会话标识无效");
  return value.slice(5);
}
function messageId(value) {
  if (typeof value !== "string" || !value || value.length > 256 || /[\x00-\x1f\x7f]/.test(value)) throw error("invalid_message", "频道消息标识无效");
  return value;
}
function messageText(value,hasAttachments=false) {
  if (typeof value !== "string" || !value.trim()&&!hasAttachments || value.length > 24000 || value.includes("\0")) throw error("invalid_text", "频道消息文字无效");
  return value.trim();
}
function requireThread(thread, id) {
  if (!thread || thread.id !== id || !Array.isArray(thread.messages)) throw error("session_unavailable", "普通 Chat 记录尚未加载");
  if (thread.archived) throw error("session_archived", "请先在桌面恢复这个归档 Chat，再从频道继续");
  return thread;
}
function requireEmptyDraft(thread) {
  if (thread.draft != null && (typeof thread.draft !== "string" || thread.draft.length)) throw error("session_has_draft", "这个 Chat 有未发送内容，请先在桌面保存或处理草稿");
  for (const field of DRAFT_ARRAYS) {
    if (thread[field] != null && (!Array.isArray(thread[field]) || thread[field].length)) throw error("session_has_draft", "这个 Chat 有未发送附件或页面资料，请先在桌面处理草稿");
  }
  if (thread.messages.some(item => item?.role === "assistant" && item.status === "streaming")) throw error("session_busy", "这个 Chat 正在回复，请稍后再发送频道消息");
}
// This must match the public send guard's projection, including field order.
function channelState(thread) {
  return JSON.parse(JSON.stringify({
    updatedAt: thread.updatedAt ?? null,
    messages: thread.messages.map(item => [item.id, item.requestId ?? null, item.status ?? null]),
    modelSelection: thread.modelSelection ?? null,
    reasoningSelection: thread.reasoningSelection ?? null,
    toolConnections: thread.toolConnections ?? null,
  }));
}
function taggedReply(thread, clientMessageId, text) {
  const users = thread.messages.map((item, index) => ({ item, index }))
    .filter(({ item }) => item?.role === "user" && item.channelClientMessageId === clientMessageId);
  if (!users.length) return null;
  if (users.length !== 1 || users[0].item.text !== text) throw error("duplicate_message", "同一个频道消息标识已经用于其它内容，本次没有重发");
  const { item: user, index } = users[0], assistant = thread.messages[index + 1];
  if (!UUID.test(user.id ?? "") || assistant?.role !== "assistant" || !UUID.test(assistant.id ?? "") || !UUID.test(assistant.requestId ?? "")) {
    return { userId: user.id, requestId: null, assistantId: null };
  }
  return { userId: user.id, requestId: assistant.requestId, assistantId: assistant.id };
}
function originalPrefix(thread, expected) {
  if (thread.messages.length !== expected.messages.length + 2) return false;
  return expected.messages.every((row, index) => {
    const item = thread.messages[index];
    return item?.id === row[0] && (item.requestId ?? null) === row[1] && (item.status ?? null) === row[2];
  });
}
function turnReply(thread, turnId) {
  const matches = thread.messages.filter(item => item?.role === "assistant" && item.requestId === turnId);
  return matches.length === 1 && UUID.test(matches[0].id ?? "") ? matches[0] : null;
}

/** Public Chat API adapter. The channel host claims each action before run(). */
export function createChannelChatSessions({ api, getApi = api, isCurrent = () => true, signal,readAttachments=readChannelMessageAttachments } = {}) {
  const readApi = typeof getApi === "function" ? getApi : () => globalThis.electronBridge?.reaChat;
  const admissions = new Map(), pendingThreads = new Map();
  let closed = false;
  const available = (methods, current) => {
    current(); const value = readApi();
    if (!value || methods.some(method => typeof value[method] !== "function")) throw error("chat_api_unavailable", "普通 Chat 的消息频道入口尚未就绪");
    return value;
  };
  const replyIdentity = entry => ({ sessionId: sessionIdFor(entry.id), turnId: entry.requestId, ...(entry.assistantId ? { assistantId: entry.assistantId } : {}) });
  const uncertain = (entry, message = "消息执行结果尚未确认，请在对应桌面 Chat 检查；本次没有重发") => ({
    status: "outcome-unknown", ...replyIdentity(entry), code: "send_unconfirmed", message,
  });
  function finishAdmission(entry, result) {
    entry.result = result;
    if (entry.resolve) { const resolve = entry.resolve; entry.resolve = null; clearTimeout(entry.timer); entry.timer = null; resolve(result); }
  }
  function release(entry) {
    clearTimeout(entry.timer); entry.timer = null;
    try { entry.unsubscribe?.(); } catch {}
    entry.unsubscribe = null;
    if (pendingThreads.get(entry.id) === entry) pendingThreads.delete(entry.id);
  }
  function prune() {
    for (const [key, entry] of admissions) {
      if (admissions.size < MAX_ADMISSIONS) return;
      if (entry.sendSettled && !pendingThreads.has(entry.id)) admissions.delete(key);
    }
    if (admissions.size >= MAX_ADMISSIONS) throw error("admission_limit", "未确认的频道发送较多，请先在桌面处理原消息");
  }
  function confirm(entry, thread, requestId = null, firstStart = false) {
    requireThread(thread, entry.id);
    const pair = taggedReply(thread, entry.clientMessageId, entry.text);
    const user=thread.messages.find(item=>item?.role==="user"&&item.channelClientMessageId===entry.clientMessageId);
    if(user&&!savedChannelAttachmentsMatch(user,entry.attachments.records))return false;
    if (!pair?.requestId || requestId != null && pair.requestId !== requestId) return false;
    if (entry.requestId && (entry.requestId !== pair.requestId || entry.assistantId !== pair.assistantId)) return false;
    if ((firstStart || !entry.requestId) && (!originalPrefix(thread, entry.expected) || entry.expected.messages.some(row => row[1] === pair.requestId))) return false;
    entry.requestId = pair.requestId; entry.assistantId = pair.assistantId;
    finishAdmission(entry, { status: "accepted", ...replyIdentity(entry) });
    return true;
  }
  function close() {
    if (closed) return;
    closed = true;
    for (const entry of admissions.values()) { finishAdmission(entry, uncertain(entry, "频道页面已关闭，桌面发送结果请在原 Chat 检查")); release(entry); }
    signal?.removeEventListener("abort", close);
  }
  if (signal?.aborted) closed = true;
  else signal?.addEventListener("abort", close, { once: true });

  async function run(request, requestIsCurrent = isCurrent) {
    let accepted = null, writeDispatched = false, entry = null;
    const current = () => {
      if (closed || signal?.aborted || typeof requestIsCurrent !== "function" || !requestIsCurrent() || !isCurrent()) throw error("desktop_changed", "消息频道的桌面上下文已变化，请检查原操作结果");
    };
    try {
      current();
      if (!OPERATIONS.has(request?.operation)) throw error("invalid_operation", "未知普通 Chat 频道操作");
      if (request.operation === "list") {
        const client = available(["list"], current), rows = await client.list(); current();
        if (!Array.isArray(rows)) throw error("chat_api_invalid", "普通 Chat 清单格式无效");
        return { status: "ready", sessions: rows.filter(row => row && !row.archived && UUID.test(row.id ?? "")).map(row => ({
          sessionId: sessionIdFor(row.id), title: typeof row.title === "string" ? row.title.slice(0, 200) : "未命名聊天",
          mode: "chat", cwd: null, loaded: true, active: null,
        })) };
      }
      if (request.operation === "create") {
        if (typeof request.title !== "string" || !request.title.trim() || request.title.length > 160 || /[\x00-\x1f\x7f]/.test(request.title)) throw error("invalid_title", "频道聊天名称无效");
        const client = available(["create", "rename"], current); writeDispatched = true;
        const created = await client.create();
        if (!UUID.test(created?.id ?? "")) throw error("creation_unconfirmed", "普通 Chat 创建结果尚未确认");
        accepted = { sessionId: sessionIdFor(created.id), firstTurnStatus: "not-requested" }; current();
        requireThread(created, created.id);
        const named = await client.rename({ id: created.id, title: request.title.trim(), expectedTitle: created.title }); current();
        requireThread(named, created.id);
        if (named.title !== request.title.trim()) throw error("creation_unconfirmed", "普通 Chat 名称保存结果尚未确认");
        return { status: "created", ...accepted, mode: "chat", cwd: null, loaded: true };
      }
      const id = chatId(request.sessionId), client = available(["read"], current);
      const thread = requireThread(await client.read(id), id); current();
      if (request.operation === "verify" || request.operation === "resume") return { status: "ready", sessionId: request.sessionId, available: true, loaded: true, mode: "chat", cwd: null };
      if (request.operation === "send") {
        const text = messageText(request.text,Boolean(request.attachmentTicket)), clientMessageId = messageId(request.clientMessageId);
        entry = admissions.get(clientMessageId);
        if (entry && (entry.id !== id || entry.text !== text || entry.attachmentTicket!==request.attachmentTicket)) throw error("duplicate_message", "同一个频道消息标识已经用于其它聊天或内容，本次没有重发");
        const already = taggedReply(thread, clientMessageId, text);
        if (already) {
          if (!already.requestId) return { status: "outcome-unknown", sessionId: request.sessionId, turnId: null, code: "send_unconfirmed", message: "原频道消息已保存，但对应回复回合尚未确认；本次没有重发" };
          if (entry?.requestId) {
            const known = turnReply(thread, entry.requestId);
            return known?.id === entry.assistantId ? { status: "accepted", ...replyIdentity(entry) } : uncertain(entry);
          }
          // A selected regenerated version may follow the same tagged user.
          // Without the original request identity, do not adopt that version.
          if (thread.replyVariants != null) return { status: "outcome-unknown", sessionId: request.sessionId, turnId: null, code: "send_unconfirmed", message: "原频道消息已保存，但聊天回复版本已有变化；本次没有重发或选择另一回复" };
          if (entry && !confirm(entry, thread, already.requestId)) return uncertain(entry);
          return { status: "accepted", sessionId: request.sessionId, turnId: already.requestId, assistantId: already.assistantId };
        }
        if (entry) return entry.result ?? uncertain(entry);
        requireEmptyDraft(thread);
        if (pendingThreads.has(id)) throw error("session_busy", "这个 Chat 有尚未确认的频道发送，请先检查原消息");
        available(["send", "onEvent"], current); prune();
        const expected=channelState(thread),attachments=await readAttachments(request,current);
        const latest=requireThread(await client.read(id),id);current();requireEmptyDraft(latest);
        if(JSON.stringify(expected)!==JSON.stringify(channelState(latest)))throw error("session_changed","附件读取期间聊天、模型或工具已变化，消息未提交");
        entry = { id, text, clientMessageId, expected, attachments,attachmentTicket:request.attachmentTicket, requestId: null, assistantId: null, result: null, sendSettled: false, resolve: null, timer: null, unsubscribe: null };
        const owned = entry, admission = new Promise(resolve => { owned.resolve = resolve; });
        admissions.set(clientMessageId, owned); pendingThreads.set(id, owned);
        owned.unsubscribe = client.onEvent(event => {
          if (event?.threadId !== id || !owned.dispatched) return;
          try {
            current();
            if (event.type === "start" && !event.branchMutation && UUID.test(event.requestId ?? "") && event.thread?.id === id) {
              confirm(owned, event.thread, event.requestId, true);
            } else if (event.type === "done" && owned.requestId && event.requestId === owned.requestId && event.thread?.id === id) {
              if (confirm(owned, event.thread, event.requestId)) release(owned);
            }
          } catch { finishAdmission(owned, uncertain(owned)); release(owned); }
        });
        owned.timer = setTimeout(() => {
          try { current(); finishAdmission(owned, uncertain(owned)); }
          catch { finishAdmission(owned, uncertain(owned)); release(owned); }
        }, ADMISSION_WAIT_MS);
        current(); writeDispatched = true; owned.dispatched = true;
        // The existing public send entry atomically rechecks this empty-draft
        // state and stores the client identity on the new user message.
        Promise.resolve(client.send({ id, text, channelClientMessageId: clientMessageId, expectedChannelState: owned.expected,...owned.attachmentTicket?{images:owned.attachments.images,files:owned.attachments.files,channelAttachmentTicket:owned.attachmentTicket}:{} })).then(value => {
          owned.sendSettled = true;
          try { current(); if (!confirm(owned, value)) finishAdmission(owned, uncertain(owned)); }
          catch { finishAdmission(owned, uncertain(owned)); }
          finally { release(owned); }
        }, () => {
          owned.sendSettled = true;
          finishAdmission(owned, owned.requestId ? uncertain(owned) : { status: "error", sessionId: request.sessionId, turnId: null,
            code: "chat_send_rejected", message: "普通 Chat 未接受这次消息，请检查草稿、模型连接和聊天状态后重试" });
          release(owned);
        });
        return await admission;
      }
      if (!UUID.test(request.turnId ?? "")) throw error("invalid_turn", "普通 Chat 回复回合标识无效");
      const reply = turnReply(thread, request.turnId);
      if (!reply) return { status: "pending", sessionId: request.sessionId, turnId: request.turnId, code: "reply_unconfirmed", message: "尚未找到这条消息对应的原回复，未选择其它回复代替" };
      if (request.operation === "stop") {
        if (reply.status !== "streaming") return { status: "stop-unconfirmed", sessionId: request.sessionId, turnId: request.turnId, interruptedTurnId: null };
        available(["stop"], current);
        accepted = { sessionId: request.sessionId, turnId: request.turnId, interruptedTurnId: null }; writeDispatched = true;
        const stopped = await client.stop({ id, requestId: request.turnId });
        if (stopped === true) accepted.interruptedTurnId = request.turnId;
        current();
        return { status: stopped === true ? "stop-requested" : "stop-unconfirmed", sessionId: request.sessionId, turnId: request.turnId, interruptedTurnId: stopped === true ? request.turnId : null };
      }
      const identity = { sessionId: request.sessionId, turnId: request.turnId };
      if (reply.status === "streaming") return { status: "running", ...identity };
      if (["stopped", "interrupted", "canceled", "cancelled"].includes(reply.status)) return { status: "failed", ...identity, code: reply.status === "canceled" || reply.status === "cancelled" ? "turn_canceled" : "turn_interrupted", message: "桌面 Chat 的这条回复已停止" };
      if (["error", "failed"].includes(reply.status)) return { status: "failed", ...identity, code: "turn_failed", message: "桌面 Chat 的这条回复失败，请在原聊天查看问题" };
      if (reply.status !== "complete") return { status: "pending", ...identity };
      if (typeof reply.text !== "string" || reply.responsePhase != null && reply.responsePhase !== "final_answer") return { status: "completed", ...identity, text: "", replyError: { code: "reply_final_text_unavailable", message: "完整回复文字尚未确认，请在桌面 Chat 查看" } };
      if (new TextEncoder().encode(reply.text).byteLength > REPLY_MAX_BYTES) return { status: "completed", ...identity, text: "", replyError: { code: "reply_too_large", message: "完整回复超过频道 1 MiB 文字上限，请在桌面 Chat 查看；本次没有截断或重发" } };
      return { status: "completed", ...identity, text: reply.text, channelContent: chatChannelContent(reply, reply.text) };
    } catch (cause) {
      if (entry && !entry.dispatched) { finishAdmission(entry, { status: "error", sessionId: request?.sessionId ?? null, code: cause?.code ?? "chat_api_unavailable", message: cause instanceof Error ? cause.message : "普通 Chat 频道入口失败" }); release(entry); admissions.delete(entry.clientMessageId); }
      let contextChanged = closed;
      try { contextChanged ||= typeof requestIsCurrent !== "function" || !requestIsCurrent() || !isCurrent(); } catch { contextChanged = true; }
      return { status: writeDispatched ? "outcome-unknown" : "error", ...(entry ? replyIdentity(entry) : accepted ?? { sessionId: request?.sessionId ?? null }),
        code: writeDispatched ? request?.operation === "create" ? "creation_unconfirmed" : request?.operation === "stop" ? "execution_unconfirmed" : "send_unconfirmed" : cause?.code ?? "chat_operation_failed",
        message: cause instanceof Error ? cause.message.slice(0, 500) : "普通 Chat 频道操作未确认", contextChanged };
    }
  }
  return { run, close, dispose: close };
}
