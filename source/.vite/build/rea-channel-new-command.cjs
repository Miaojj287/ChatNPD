"use strict";
const crypto = require("node:crypto");
const digest = value => crypto.createHash("sha256").update(JSON.stringify(value)).digest("hex");
const fail = (code, message, status = 409) => Object.assign(Error(message), { code, status });

// Content inside quotations, attachments or prose is input for the agent.
// Addressed commands are admitted only after the Telegram adapter matches its
// getMe-confirmed bot identity and the platform's bot_command entity.
function isNewCommand(event) {
  return typeof event?.text === "string" && (event.text.trim() === "/new"
      || event.controlCommand === "new" && /^\/new@[a-z0-9_]+$/i.test(event.text.trim()))
    && !event.media?.length && !event.attachments?.length && !event.quote && !event.quoted
    && !(typeof event.quotedText === "string" && event.quotedText.trim())
    && !(typeof event.quoteText === "string" && event.quoteText.trim());
}
function bindingRevision(binding) {
  return binding == null ? null : digest([binding.key, binding.sessionId, binding.createdAt]);
}
function createChannelNewCommands({ getState, getChannel, getRuntime, authorize, desktop, persist, storeReply, readReceipt, jobs, queues, threadQueues, bindingKey, titleFor, assertOpen }) {
  async function handle(channel, event, runtime) {
    event = { ...event, text: event.text.trim() };
    const state = getState(), fingerprint = digest([event.actorId, event.conversationId, event.text, event.sessionId ?? null]);
    const previousReceipt = state.receipts.find(item => item.channelId === channel.id && item.messageId === event.messageId);
    if (previousReceipt) {
      if (previousReceipt.actorId !== event.actorId || previousReceipt.digest !== fingerprint)
        throw fail("message_conflict", "该消息 ID 已用于另一条消息");
      return { ...readReceipt(channel.id, event.actorId, event.messageId), duplicate: true,
        ...(previousReceipt.controlCommand ? { controlCommand: previousReceipt.controlCommand } : {}) };
    }
    const key = bindingKey(channel.id, event.actorId, event.conversationId);
    const oldBinding = state.bindings.find(binding => binding.key === key) ?? null;
    const previous = queues.get(key) ?? Promise.resolve();
    const busy = queues.has(key) || state.receipts.some(item => item.channelId === channel.id
      && item.actorId === event.actorId && item.conversationId === event.conversationId
      && ["queued", "running"].includes(item.status))
      || oldBinding != null && threadQueues.has(oldBinding.sessionId);
    if (state.receipts.filter(item => item.channelId === channel.id && ["queued", "running"].includes(item.status)).length >= 50)
      throw fail("queue_full", "该频道等待处理的消息过多，请稍后重试", 429);
    const receipt = { id: crypto.randomUUID(), channelId: channel.id, actorId: event.actorId,
      conversationId: event.conversationId, messageId: event.messageId, digest: fingerprint,
      controlCommand: "new", status: "queued", deliveryStatus: "pending", createdAt: Date.now(), updatedAt: Date.now(),
      sourceBindingRevision: bindingRevision(oldBinding) };
    state.receipts.push(receipt);
    try { persist(); } catch (error) { state.receipts = state.receipts.filter(item => item !== receipt); throw error; }
    const current = () => {
      assertOpen();
      if (getChannel(channel.id) !== channel || getRuntime(channel.id) !== runtime || runtime.abort.signal.aborted
          || !getState().receipts.includes(receipt)) throw fail("channel_changed", "频道连接或配置已变化，新会话绑定未提交");
      authorize(channel, event);
      if ((getState().bindings.find(binding => binding.key === key) ?? null) !== oldBinding)
        throw fail("binding_changed", "这条平台会话的绑定已变化，新会话绑定未提交");
    };
    // Only a new-session operation owns the ordinary message tail. A busy
    // refusal must immediately explain how to stop the old task, including
    // when that task is awaiting approval, and must not replace its queue.
    const run = (busy ? Promise.resolve() : previous.catch(() => {})).then(async () => {
      let text, creationAbort, deadline;
      try {
        current();
        if (channel.allowNewSessions === false) throw fail("binding_required", "此频道未允许新建会话，请在桌面开启“允许新建会话”后重试。", 403);
        if (busy || oldBinding != null && threadQueues.has(oldBinding.sessionId))
          throw fail("binding_busy", "这条平台会话有正在运行或排队的消息。请先使用 /stop 或在桌面处理，结束后再发送 /new。");
        if (event.sessionId && event.sessionId !== oldBinding?.sessionId)
          throw fail("session_forbidden", "当前平台用户与会话的绑定不匹配，请在桌面检查。", 403);
        const unresolved = getState().receipts.find(item => item !== receipt && item.controlCommand === "new"
          && item.channelId === channel.id && item.actorId === event.actorId && item.conversationId === event.conversationId
          && item.creationAttempted && item.status === "unconfirmed"
          && item.sourceBindingRevision === bindingRevision(oldBinding));
        if (unresolved) throw fail("creation_unconfirmed", "此前的新会话创建结果尚未确认，请在桌面检查并重新绑定后继续；不会重复创建。");
        if (!desktop.ready()) throw fail("desktop_unavailable", "ChatNPD 桌面会话服务尚未就绪，请稍后重试。", 503);
        receipt.status = "running"; receipt.creationAttempted = true; receipt.updatedAt = Date.now(); persist();
        creationAbort = new AbortController();
        const signal = AbortSignal.any([runtime.abort.signal, creationAbort.signal]);
        const sessionId = await Promise.race([
          Promise.resolve().then(() => { current(); return desktop.create({ cwd: channel.cwd, title: titleFor(channel, event), mode: channel.sessionMode ?? "work", signal }); }),
          new Promise((_, reject) => { deadline = setTimeout(() => {
            creationAbort.abort(); reject(fail("creation_unconfirmed", "新会话创建结果尚未确认，请在桌面检查；不会自动重复创建。", 503));
          }, 45000); deadline.unref?.(); }),
        ]);
        clearTimeout(deadline);
        if (typeof sessionId !== "string" || !sessionId || sessionId.length > 256 || /[\x00-\x1f\x7f]/.test(sessionId) || sessionId === oldBinding?.sessionId)
          throw fail("creation_unconfirmed", "新会话标识未确认，请在桌面检查；原绑定保持。", 503);
        receipt.sessionId = sessionId;
        current();
        if (oldBinding != null && threadQueues.has(oldBinding.sessionId)) throw fail("binding_busy", "原桌面会话已开始执行消息，新绑定未提交，请在桌面检查。");
        const latest = getState(), beforeBindings = latest.bindings;
        const binding = { key, channelId: channel.id, actorId: event.actorId, conversationId: event.conversationId, sessionId, createdAt: Date.now() };
        const nextBindings = [...beforeBindings.filter(item => item.key !== key), binding];
        latest.bindings = nextBindings;
        try { persist(); } catch (error) {
          // There is no await between assignment and persistence. Restore only
          // the exact in-memory list this operation just assigned.
          if (getState() === latest && latest.bindings === nextBindings) latest.bindings = beforeBindings;
          throw error;
        }
        receipt.status = "completed";
        text = `已开始新的${channel.sessionMode === "chat" ? "聊天" : "工作"}会话。下一条消息将在新会话中处理，原聊天记录已保留。`;
      } catch (error) {
        const uncertain = receipt.creationAttempted && error.operationRejected !== true;
        receipt.status = uncertain ? "unconfirmed" : "failed";
        if (!receipt.sessionId && typeof error.sessionId === "string" && error.sessionId.length <= 256) receipt.sessionId = error.sessionId;
        receipt.error = uncertain
          ? "新会话创建或绑定结果尚未确认，请在桌面检查；不会自动重复创建。原聊天记录保留。"
          : error.code ? error.message : "新会话未能创建，请检查桌面服务后重试；原绑定保持。";
        text = receipt.error;
      } finally { clearTimeout(deadline); }
      // Removal and shutdown own their cleanup. A late creation must not
      // recreate a deleted channel's private result file or history record.
      if (!getState().receipts.includes(receipt)) return;
      try { assertOpen(); } catch { return; }
      try { storeReply(receipt, text); } catch { receipt.deliveryStatus = "failed"; receipt.deliveryError = "新会话操作结果无法保存，请在桌面查看。"; }
      receipt.updatedAt = Date.now(); if (getState().receipts.includes(receipt)) persist();
      if (!receipt.deliveryError) {
        try {
          assertOpen();
          if (getRuntime(channel.id) !== runtime || getChannel(channel.id) !== channel || runtime.abort.signal.aborted) throw Error("changed");
          authorize(channel, event);
          const delivery = await runtime.adapter.reply(event, text, receipt.id);
          if (delivery?.complete !== true || getRuntime(channel.id) !== runtime || getChannel(channel.id) !== channel
              || runtime.abort.signal.aborted || !getState().receipts.includes(receipt)) throw Error("unconfirmed");
          receipt.deliveryStatus = "sent";
        } catch { receipt.deliveryStatus = "failed"; receipt.deliveryError = "新会话操作结果未获平台送达确认，请在频道记录和桌面查看；不会自动重发。"; }
        receipt.updatedAt = Date.now(); if (getState().receipts.includes(receipt)) persist();
      }
    }).finally(() => { jobs.delete(receipt.id); if (queues.get(key) === run) queues.delete(key); });
    if (!busy) queues.set(key, run);
    jobs.set(receipt.id, run); run.catch(() => {});
    return { receiptId: receipt.id, messageId: event.messageId, status: receipt.status, controlCommand: "new" };
  }
  return { handle };
}
module.exports = { isNewCommand, createChannelNewCommands };
