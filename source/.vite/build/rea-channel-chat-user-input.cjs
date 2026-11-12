"use strict";
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const object = value => value != null && typeof value === "object" && !Array.isArray(value);
const fail = message => Object.assign(Error(message), { code: "channel_user_input_unavailable", status: 409 });
let current = null;

// Main-process callbacks address the actual live broker. Platform identity and
// the original receipt are checked by the channel controller before entry here.
function registerChannelChatUserInputs({ store, running, readPending, draftOwned, answerOwned }) {
  function owned(input, fields) {
    if (!object(input) || Object.keys(input).some(key => !fields.includes(key))
        || typeof input.sessionId !== "string" || !input.sessionId.startsWith("chat:")
        || !UUID.test(input.sessionId.slice(5)) || typeof input.turnId !== "string" || !UUID.test(input.turnId)
        || typeof input.clientMessageId !== "string" || !input.clientMessageId.trim()
        || input.clientMessageId.length > 256 || /[\x00-\x1f\x7f]/.test(input.clientMessageId))
      throw fail("频道聊天提问归属无效");
    const threadId = input.sessionId.slice(5), thread = store.read(threadId), task = running.get(threadId);
    if (thread.archived || !task || task.requestId !== input.turnId || !task.controller?.signal
        || task.controller.signal.aborted || !task.sender || typeof task.sender.isDestroyed !== "function" || task.sender.isDestroyed())
      throw fail("此频道回复已结束或停止，回答未提交");
    const matches = thread.messages.map((message, index) => ({ message, index }))
      .filter(({ message }) => message.role === "user" && message.channelClientMessageId === input.clientMessageId);
    const assistant = matches.length === 1 ? thread.messages[matches[0].index + 1] : null;
    if (!assistant || assistant.role !== "assistant" || assistant.requestId !== input.turnId || assistant.status !== "streaming")
      throw fail("这份提问不属于原频道消息");
    return { threadId, requestId: input.turnId, messageId: assistant.id, sender: task.sender, task };
  }
  function invoke(operation) {
    try { return operation(); }
    catch (error) { if (error?.code === "channel_user_input_unavailable") throw error; throw fail(error?.message ?? "频道聊天提问尚未就绪"); }
  }
  const referenceFields = ["sessionId", "turnId", "clientMessageId"];
  const answerFields = [...referenceFields, "inputId", "draft", "expectedDraftToken"];
  const desktopNotice = proof => require("./rea-channel-chat-desktop-input.cjs")
    .chatDesktopInputNotice(store.read(proof.threadId), proof);
  const rejectDesktopForm = proof => { if (desktopNotice(proof)) throw fail("请在桌面处理插件表单；频道回答没有保存或提交。"); };
  current = {
    pending(input) { return invoke(() => readPending(owned(input, referenceFields))); },
    status(input) { return invoke(() => {
      const proof = owned(input, referenceFields), notice = desktopNotice(proof);
      return notice ? { inputs: [], desktopOnlyNotice: notice } : { inputs: readPending(proof) };
    }); },
    draft(input) { return invoke(() => {
      const proof = owned(input, answerFields);
      rejectDesktopForm(proof);
      if (typeof input.inputId !== "string" || !UUID.test(input.inputId) || typeof input.expectedDraftToken !== "string" || !/^[a-f0-9]{64}$/.test(input.expectedDraftToken)) throw fail("频道提问草稿标识无效");
      return draftOwned(proof, input);
    }); },
    answer(input) { return invoke(() => {
      const proof = owned(input, answerFields);
      rejectDesktopForm(proof);
      if (typeof input.inputId !== "string" || !UUID.test(input.inputId) || typeof input.expectedDraftToken !== "string" || !/^[a-f0-9]{64}$/.test(input.expectedDraftToken)) throw fail("频道提问回答标识无效");
      return answerOwned(proof, input);
    }); },
  };
  return current;
}
function channelChatUserInputs() { if (!current) throw fail("频道聊天提问服务尚未就绪"); return current; }
module.exports = { registerChannelChatUserInputs, channelChatUserInputs, channelChatUserInput: channelChatUserInputs };
