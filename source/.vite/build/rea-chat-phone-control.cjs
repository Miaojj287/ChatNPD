"use strict";
const { createHash } = require("node:crypto");
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
function stateToken(thread) {
  return createHash("sha256").update(JSON.stringify({
    ...require("./rea-channel-chat-send-guard.cjs").channelChatState(thread), archived: thread.archived === true,
    draft: thread.draft ?? "", images: thread.draftImages ?? [], files: thread.draftFiles ?? [],
    quotes: thread.draftSelectedTextAttachments ?? [], appSources: thread.draftMcpAppSources ?? [],
  })).digest("hex");
}
function phoneMessages(thread) {
  return [...new Map([...thread.messages, ...(thread.replyVariants?.nodes ?? []).map(node => node.message).filter(Boolean)]
    .map(message => [message.id, message])).values()];
}
function assertPhoneSend(thread, input) {
  if (input.phoneClientMessageId === undefined && input.expectedPhoneState === undefined) return null;
  if (!UUID.test(input.phoneClientMessageId ?? "") || !/^[a-f0-9]{64}$/.test(input.expectedPhoneState ?? "")) throw Error("手机消息标识或聊天状态无效");
  if (thread.archived) throw Error("请先在桌面恢复这个归档聊天");
  if (thread.draft?.length || thread.draftImages?.length || thread.draftFiles?.length
    || thread.draftSelectedTextAttachments?.length || thread.draftMcpAppSources?.length) throw Error("桌面聊天有未发送内容，请先处理草稿再从手机发送");
  if (phoneMessages(thread).some(message => message.phoneClientMessageId === input.phoneClientMessageId)) throw Error("这条手机消息已经提交，请查看原回合");
  if (input.expectedPhoneState !== stateToken(thread)) throw Error("聊天内容、模型、工具或草稿已变化，手机消息未提交，请刷新后重试");
  return input.phoneClientMessageId;
}
function createPhoneControl({ home, store, running, trusted, runReply, hasPendingToolCall, toolApproval, modelSupportsImages }) {
  const submissions = new Map();
  const attachments = require("./rea-chat-phone-attachments.cjs").createPhoneAttachments({ home, store });
  function existing(thread, submissionId, text, attachmentIds) {
    const messages = phoneMessages(thread), user = messages.find(m => m.role === "user" && m.phoneClientMessageId === submissionId);
    if (!user) return null;
    if (user.text !== text || JSON.stringify(user.phoneAttachmentIds ?? []) !== JSON.stringify(attachmentIds)) throw Error("同一手机消息标识已用于不同内容或附件，本次没有重发");
    const reply = messages.find(m => m.role === "assistant" && m.phoneClientMessageId === submissionId);
    return reply?.requestId ? { status: "accepted", duplicate: true, submissionId, turnId: reply.requestId, assistantId: reply.id }
      : { status: "unknown", submissionId, message: "原消息已保存但回复回合未确认，请在桌面查看" };
  }
  async function control(input) {
    if (!UUID.test(input.id ?? "")) throw Error("手机聊天标识无效");
    const thread = store.read(input.id);
    if (input.method === "upload-begin") return attachments.begin(input);
    if (input.method === "upload-chunk") return attachments.chunk(input);
    if (input.method === "upload-finish") return attachments.finish(input);
    if (input.method === "approve") {
      if (thread.archived || !UUID.test(input.turnId ?? "") || !UUID.test(input.approvalId ?? "") || typeof input.approved !== "boolean") throw Error("手机审批请求无效");
      const task = running.get(input.id);
      if (!task || task.requestId !== input.turnId || task.controller.signal.aborted) throw Error("这条审批的回复已结束或停止，请查看桌面聊天");
      return toolApproval.phoneDecide({ threadId: input.id, requestId: input.turnId, approvalId: input.approvalId, approved: input.approved });
    }
    if (input.method === "stop") {
      if (!UUID.test(input.turnId ?? "")) throw Error("手机回复回合标识无效");
      const task = running.get(input.id);
      if (!task || task.requestId !== input.turnId) return { status: "not-running", interruptedTurnId: null };
      task.flush?.(); task.controller.abort();
      return { status: "stop-requested", interruptedTurnId: task.requestId };
    }
    if (input.method !== "send" || !UUID.test(input.submissionId ?? "") || typeof input.text !== "string"
      || input.text.length > 24000 || input.text.includes("\0")) throw Error("手机消息内容无效");
    const attachmentIds = input.attachmentIds ?? [];
    if (!Array.isArray(attachmentIds) || attachmentIds.length > 8 || new Set(attachmentIds).size !== attachmentIds.length
      || attachmentIds.some(id => !UUID.test(id)) || !input.text.trim() && !attachmentIds.length) throw Error("手机消息或附件内容无效");
    const text = input.text.trim(), key = input.submissionId;
    const prior = existing(thread, key, text, attachmentIds); if (prior) return prior;
    const admission = submissions.get(key);
    if (admission) {
      if (admission.id !== input.id || admission.text !== text || JSON.stringify(admission.attachmentIds) !== JSON.stringify(attachmentIds)) throw Error("手机消息标识已经用于其它聊天或内容");
      return admission.result ?? { status: "unknown", submissionId: key, message: "发送结果尚未确认，请查看原聊天" };
    }
    if (running.has(input.id) || hasPendingToolCall(input.id)) throw Error("这个聊天正在回复或执行插件操作，请稍后发送");
    const sendInput = { id: input.id, text, phoneClientMessageId: key, phoneAttachmentIds: attachmentIds, expectedPhoneState: input.stateToken };
    assertPhoneSend(thread, sendInput);
    const window = require("./rea-provider-window-owner.cjs").existingMainPrimary();
    const sender = window?.webContents;
    if (!sender || sender.isDestroyed()) throw Error("桌面主窗口尚未就绪，手机消息未发送");
    const frame = sender.mainFrame, event = { sender, senderFrame: frame };
    trusted(event);
    const prepared = await sender.executeJavaScript(`import('./assets/rea-chat-phone-control.js').then(m=>m.preparePhoneSend(${JSON.stringify(input.id)}))`);
    if (sender.isDestroyed() || sender.mainFrame !== frame) throw Error("桌面窗口已变化，手机消息未发送");
    trusted(event);
    if (prepared?.id !== input.id || prepared.nativeContexts?.version !== 1
      || prepared.nativeContexts.threadId !== input.id || !Array.isArray(prepared.nativeContexts.messages)) throw Error("手机发送的桌面上下文未确认");
    sendInput.nativeContexts = prepared.nativeContexts;
    const supportsImages = modelSupportsImages?.(input.id) === true;
    const parsed = await attachments.prepare(sender, input.id, attachmentIds, supportsImages);
    Object.assign(sendInput, parsed);
    if (sender.isDestroyed() || sender.mainFrame !== frame) throw Error("桌面窗口已变化，手机附件未发送");
    if (attachmentIds.length) {
      const latest = await sender.executeJavaScript(`import('./assets/rea-chat-phone-control.js').then(m=>m.preparePhoneSend(${JSON.stringify(input.id)}))`);
      if (latest?.id !== input.id || latest.nativeContexts?.version !== 1 || latest.nativeContexts.threadId !== input.id) throw Error("桌面附件或草稿已变化，手机消息未发送");
      sendInput.nativeContexts = latest.nativeContexts;
    }
    assertPhoneSend(store.read(input.id), sendInput);
    if (submissions.size >= 256) {
      for (const [id, row] of submissions) if (row.result?.turnId && !running.has(row.id)) submissions.delete(id);
      if (submissions.size >= 256) throw Error("尚未确认的手机操作较多，请先在桌面检查");
    }
    const row = { id: input.id, text, attachmentIds, result: null }; submissions.set(key, row);
    const pending = runReply(event, sendInput);
    const started = existing(store.read(input.id), key, text, attachmentIds);
    if (started?.turnId) {
      row.result = { ...started, duplicate: false };
      void pending.catch(() => {});
      try { attachments.release(input.id, attachmentIds); } catch {}
      return row.result;
    }
    try {
      await pending;
      row.result = existing(store.read(input.id), key, text, attachmentIds) ?? { status: "unknown", submissionId: key };
      return row.result;
    } catch (error) { submissions.delete(key); throw error; }
  }
  return { control };
}
module.exports = { createPhoneControl, assertPhoneSend, stateToken };
