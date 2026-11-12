"use strict";
const { randomUUID } = require("node:crypto");
const record = value => value !== null && typeof value === "object" && !Array.isArray(value);
const safeText = (value, limit) => typeof value === "string" && value.length > 0 && value.length <= limit && !value.includes("\0");
function urlRequest(params) {
  if (!record(params) || params.mode !== "url" || !safeText(params.message, 8000)
    || !params.message.trim() || !safeText(params.elicitationId, 512) || !safeText(params.url, 16384)
    || Object.keys(params).some(key => !["mode", "message", "url", "elicitationId", "_meta"].includes(key))) {
    throw Error("插件网页请求格式不受支持");
  }
  let url; try { url = new URL(params.url); } catch { throw Error("插件网页地址无效"); }
  if (!["https:", "http:"].includes(url.protocol) || url.username || url.password || !url.hostname) {
    throw Error("插件网页地址不受支持");
  }
  return { url: url.href, host: url.host, origin: url.origin, elicitationId: params.elicitationId };
}

/** The full navigation URL lives only in this process. History keeps its origin,
 * consent and server-reported completion; no passwords or out-of-band answers. */
function createChatUrlElicitation({ ipcMain, trusted, store, running, events, emit, openUrl, hasOtherPending = () => false }) {
  const pending = new Map(), known = new Map();
  function saved(row) {
    const thread = store.read(row.threadId);
    const message = thread.messages.find(value => value.id === row.assistantId && value.role === "assistant" && value.requestId === row.turnRequestId);
    const item = message?.mcpElicitations?.find(value => value.id === row.id && value.kind === "urlAction" && value.toolCallId === row.toolCallId);
    if (thread.archived || !item || item.threadId !== row.threadId || item.localMessageId !== row.assistantId || item.requestId !== row.turnRequestId) {
      throw Error("插件网页请求已离开原回复");
    }
    return { thread, message, item };
  }
  function active(row, sender = row.sender) {
    row.assertCurrent();
    const task = running.get(row.threadId), value = saved(row);
    if (pending.get(row.id) !== row || sender !== row.sender || task !== row.task || task.requestId !== row.turnRequestId
      || task.sender !== row.sender || sender.isDestroyed() || row.signal.aborted || row.expiresAt <= Date.now()
      || !events.isReader(sender, row.threadId) || value.message.status !== "streaming" || value.item.status !== "pending") {
      throw Error("原插件网页请求已结束或属于另一窗口");
    }
    return value;
  }
  function change(row, patch) {
    saved(row);
    const thread = store.update(row.threadId, thread => {
      const message = thread.messages.find(value => value.id === row.assistantId && value.requestId === row.turnRequestId);
      const item = message?.mcpElicitations?.find(value => value.id === row.id && value.kind === "urlAction" && value.toolCallId === row.toolCallId);
      if (!item) throw Error("原插件网页请求已变化");
      Object.assign(item, patch); item.stateRevision = (item.stateRevision ?? 0) + 1;
    });
    const item = thread.messages.find(value => value.id === row.assistantId).mcpElicitations.find(value => value.id === row.id);
    if (!row.sender.isDestroyed()) emit(row.sender, { type: "elicitation-state", threadId: row.threadId, requestId: row.turnRequestId,
      messageId: row.assistantId, inputId: row.id, row: item, revision: item.stateRevision, branchRevision: thread.replyVariants?.revision ?? 0,
      updatedAt: thread.updatedAt });
  }
  ipcMain.handle("rea:chat:elicitation:open-url", async (event, input) => {
    trusted(event);
    if (!record(input) || Object.keys(input).some(key => !["id", "inputId"].includes(key))) throw Error("插件网页请求无效");
    const row = pending.get(input.inputId);
    if (!row || input.id !== row.threadId) throw Error("原插件网页请求已结束");
    active(row, event.sender);
    // Opening can have happened even if the OS callback fails; never retry it
    // automatically or treat a navigation acknowledgement as authorization.
    if (row.opening || row.openAttemptedAt) return { opened: false, inputId: row.id, status: "outcome-unknown" };
    row.opening = true; row.openAttemptedAt = Date.now();
    try {
      await openUrl(row.url);
      active(row, event.sender); row.openedAt = Date.now();
      change(row, { openedAt: row.openedAt, interactionStatus: "opened" });
      return { opened: true, inputId: row.id, status: "opened" };
    } catch {
      try { change(row, { interactionStatus: "open-outcome-unknown" }); } catch {}
      return { opened: false, inputId: row.id, status: "outcome-unknown" };
    } finally { row.opening = false; }
  });
  function answer(event, input) {
    let dispatched = false;
    const row = known.get(input?.inputId);
    try {
      trusted(event);
      if (!row || !record(input) || input.id !== row.threadId || !["accept", "decline", "cancel"].includes(input.action)
        || Object.keys(input).some(key => !["id", "inputId", "action"].includes(key))) throw Error("插件网页回答无效");
      active(row, event.sender);
      if (input.action === "accept" && !row.openAttemptedAt) throw Error("请先明确打开请求的网站");
      dispatched = true;
      if (row.finish(input.action, { action: input.action })?.handled !== true) throw Error("插件网页决定未确认");
      return { handled: true, inputId: row.id };
    } catch {
      return { handled: false, inputId: row?.id ?? null, status: dispatched ? "outcome-unknown" : "rejected",
        definitelyNotSubmitted: !dispatched, submitted: dispatched,
        message: dispatched ? "原插件网页决定尚未确认，不会重复提交。" : "插件网页决定没有提交，请检查当前请求。" };
    }
  }
  function notify(notification, owner) {
    if (notification?.method !== "notifications/elicitation/complete" || !record(notification.params)
      || !safeText(notification.params.elicitationId, 512) || !owner?.notificationOwner) return false;
    const rows = [...known.values()].filter(row => row.notificationOwner === owner.notificationOwner
      && row.elicitationId === notification.params.elicitationId && row.serverName === owner.serverName && row.threadId === owner.threadId);
    if (rows.length !== 1) return false;
    const row = rows[0];
    try {
      const value = saved(row);
      if (value.item.interactionStatus === "completed" || row.earlyServerCompletedAt || row.sender.isDestroyed()) return false;
      if (value.item.status === "pending") {
        active(row); row.earlyServerCompletedAt = Date.now(); return true;
      }
      if (value.item.status !== "accept") return false;
      change(row, { interactionStatus: "completed", serverCompletedAt: Date.now() }); return true;
    } catch { return false; }
  }
  function replyDelivery(message, owner, status) {
    if (!["acknowledged", "sent", "unknown"].includes(status) || !owner?.notificationOwner) return;
    for (const row of known.values()) if (row.notificationOwner === owner.notificationOwner && row.serverRequestId === message.id) {
      try { const value = saved(row); if (!["accept", "decline", "cancel"].includes(value.item.status)) continue;
        change(row, { deliveryStatus: status, replySentAt: Date.now() }); } catch {}
    }
  }
  return { owns: id => known.has(id), hasPending: threadId => [...pending.values()].some(row => row.threadId === threadId), answer, notify, replyDelivery,
    async request(message, context) {
      const input = urlRequest(message.params);
      if (message.method !== "elicitation/create" || !context?.budget || typeof context.assertCurrent !== "function") throw Error("当前工具不能接收插件网页请求");
      context.assertCurrent();
      const thread = store.read(context.chatId), task = running.get(context.chatId);
      const assistant = thread.messages.find(value => value.id === context.assistantId && value.requestId === context.turnRequestId);
      if (!task || task.requestId !== context.turnRequestId || !assistant || assistant.status !== "streaming" || task.sender.isDestroyed()
        || thread.archived || hasOtherPending(context.chatId) || [...pending.values()].some(row => row.threadId === context.chatId)
        || (assistant.mcpElicitations ?? []).length >= 16 || known.size >= 128
        || [...known.values()].some(row => row.notificationOwner === context.notificationOwner && row.elicitationId === input.elicitationId)) {
        throw Error("插件网页请求没有当前工具回合的唯一归属");
      }
      return context.budget.userWait(signal => new Promise((resolve, reject) => {
        const row = { id: randomUUID(), threadId: context.chatId, assistantId: context.assistantId, turnRequestId: context.turnRequestId,
          toolCallId: context.toolCallId, task, sender: task.sender, signal, assertCurrent: context.assertCurrent, serverName: context.serverName,
          notificationOwner: context.notificationOwner, serverRequestId: message.id, ...input, createdAt: Date.now() };
        row.expiresAt = row.createdAt + context.budget.remainingWaitMs();
        const abort = () => finish(signal.reason?.code === "USER_STOP" ? "stopped" : "interrupted");
        const finish = (status, value) => {
          if (pending.get(row.id) !== row) return { handled: false };
          pending.delete(row.id); signal.removeEventListener("abort", abort); row.sender.removeListener("destroyed", abort);
          try { change(row, { status, completedAt: Date.now(), ...(status === "accept" ? { interactionStatus: row.earlyServerCompletedAt ? "completed" : "awaiting-server", ...(row.earlyServerCompletedAt ? { serverCompletedAt: row.earlyServerCompletedAt } : {}) } : {}) }); }
          catch (error) { reject(error); return { handled: false }; }
          if (value) { resolve(value); return { handled: true }; }
          reject(signal.reason ?? Error("插件网页等待已结束")); return { handled: false };
        };
        row.finish = finish; pending.set(row.id, row); known.set(row.id, row);
        const cleanup = setTimeout(() => { known.delete(row.id); row.url = ""; }, Math.max(600000, row.expiresAt - Date.now())); cleanup.unref();
        signal.addEventListener("abort", abort, { once: true }); row.sender.once("destroyed", abort);
        try {
          // The server may repeat its out-of-band URL inside the prompt.
          // Known navigation URL bytes cannot leak into the saved prompt.
          let privatePrompt = message.params.message;
          for (const secretUrl of new Set([message.params.url, row.url])) privatePrompt = privatePrompt.split(secretUrl).join(row.origin);
          const text = context.sanitize({ message: privatePrompt }).message;
          const updated = store.update(row.threadId, thread => {
            const message = thread.messages.find(value => value.id === row.assistantId && value.requestId === row.turnRequestId);
            if (!message) throw Error("插件网页请求已离开原回复");
            message.mcpElicitations = [...(message.mcpElicitations ?? []), { id: row.id, kind: "urlAction", mode: "url", threadId: row.threadId,
              localMessageId: row.assistantId, requestId: row.turnRequestId, toolCallId: row.toolCallId, serverName: row.serverName, message: text,
              urlHost: row.host, urlOrigin: row.origin, status: "pending", interactionStatus: "not-opened", deliveryStatus: "not-sent",
              createdAt: row.createdAt, expiresAt: row.expiresAt }];
          });
          emit(row.sender, { type: "elicitation", threadId: row.threadId, requestId: row.turnRequestId, assistantId: row.assistantId,
            mcpElicitations: updated.messages.find(value => value.id === row.assistantId).mcpElicitations });
        } catch (error) { pending.delete(row.id); known.delete(row.id); clearTimeout(cleanup); signal.removeEventListener("abort", abort); row.sender.removeListener("destroyed", abort); reject(error); }
        if (signal.aborted) abort();
      }));
    } };
}
module.exports = { urlRequest, createChatUrlElicitation };
