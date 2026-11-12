"use strict";
const { createChannelChatElicitation } = require("./rea-channel-chat-elicitation.cjs");
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const fail = message => Object.assign(Error(message), { code: "channel_form_unavailable", status: 409 });
let current = null;

function channelChatElicitationService() {
  if (!current) throw fail("频道插件表单服务尚未就绪，请在桌面处理。");
  return current.service;
}

function installChannelChatElicitation({ store, running, broker, ipcMain, trusted }) {
  if (current || typeof broker?.readChannelOwned !== "function" || typeof broker?.answerChannelOwned !== "function")
    throw fail("频道插件表单原请求桥尚未就绪。");
  const desktop = require("./rea-message-channels.cjs").createDesktopAdapter();
  const request = (proof, descriptor, operation, fields = {}) => desktop.formDraftRequest({ operation,
    sessionId: "chat:" + proof.threadId, turnId: proof.requestId, clientMessageId: proof.clientMessageId,
    inputId: descriptor.id, formToken: descriptor.formToken, schema: descriptor.schema,
    createdAt: descriptor.createdAt, expiresAt: descriptor.expiresAt, ...fields });
  const service = createChannelChatElicitation({ store, running,
    readChannelOwned: (proof, inputId) => broker.readChannelOwned(proof, inputId),
    readDraftOwned: (proof, descriptor) => request(proof, descriptor, "form-read"),
    saveDraftOwned: (proof, descriptor, input) => request(proof, descriptor, "form-draft", input),
    answerDraftOwned: (proof, descriptor, input) => request(proof, descriptor, "form-answer", input) });
  function ownedReadProof(sender, input) {
    if (!input || typeof input !== "object" || Array.isArray(input)
        || Object.keys(input).some(key => !["id", "inputId", "turnId", "clientMessageId"].includes(key))
        || !UUID.test(input.id ?? "") || !UUID.test(input.inputId ?? "") || !UUID.test(input.turnId ?? "")
        || typeof input.clientMessageId !== "string" || !input.clientMessageId.startsWith("channel:") || !UUID.test(input.clientMessageId.slice(8)))
      throw fail("频道插件表单原请求标识无效。");
    const task = running.get(input.id), thread = store.read(input.id);
    if (!task || task.requestId !== input.turnId || task.sender !== sender || sender.isDestroyed()
        || !task.controller?.signal || task.controller.signal.aborted || thread.archived || !Array.isArray(thread.messages))
      throw fail("原频道插件任务已经结束。");
    const users = thread.messages.map((message, index) => ({ message, index }))
      .filter(({ message }) => message.role === "user" && message.channelClientMessageId === input.clientMessageId);
    const assistant = users.length === 1 ? thread.messages[users[0].index + 1] : null;
    if (!assistant || assistant.role !== "assistant" || assistant.requestId !== input.turnId || assistant.status !== "streaming")
      throw fail("插件表单不属于原频道消息。");
    return { threadId: input.id, requestId: input.turnId, messageId: assistant.id, clientMessageId: input.clientMessageId, sender, task };
  }
  ipcMain.handle("rea:chat:elicitation:owned-read", (event, input) => {
    trusted(event);
    const proof = ownedReadProof(event.sender, input), row = broker.readChannelOwned(proof, input.inputId);
    if (!row || !row.standardChannelEligible) throw fail("这份插件表单请在桌面处理。");
    return { id: row.id, threadId: row.threadId, assistantId: row.assistantId, turnRequestId: row.turnRequestId,
      toolCallId: row.toolCallId, schema: row.schema, createdAt: row.createdAt, expiresAt: row.expiresAt,
      standardChannelEligible: row.standardChannelEligible };
  });
  ipcMain.handle("rea:chat:elicitation:owned-answer", (event, input) => {
    trusted(event);
    // Only a private commit permit produced by the main form adapter may
    // enter the original broker. Platform-provided identity is insufficient.
    const claimed = service.claimReply(event.sender, input);
    return broker.answerChannelOwned(claimed.proof, claimed.answer);
  });
  const instance = { service }; current = instance;
  require("./rea-native-lifetime.cjs").ownCleanup(() => {
    if (current === instance) current = null;
    ipcMain.removeHandler("rea:chat:elicitation:owned-read");
    ipcMain.removeHandler("rea:chat:elicitation:owned-answer");
  });
  return service;
}

module.exports = { installChannelChatElicitation, channelChatElicitationService };
