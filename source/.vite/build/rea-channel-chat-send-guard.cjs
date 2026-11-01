"use strict";

// Channel admission adds ownership checks to the existing Chat send path.
// The normal desktop composer keeps its existing inputs and behavior.
function channelChatState(thread) {
  return {
    updatedAt: thread.updatedAt ?? null,
    messages: thread.messages.map(message => [message.id, message.requestId ?? null, message.status ?? null]),
    modelSelection: thread.modelSelection ?? null,
    reasoningSelection: thread.reasoningSelection ?? null,
    toolConnections: thread.toolConnections ?? null,
  };
}
function assertChannelChatSend(thread, input,ownerId) {
  if (input.channelClientMessageId === undefined && input.expectedChannelState === undefined) return null;
  const clientId = input.channelClientMessageId;
  if (typeof clientId !== "string" || !clientId.trim() || clientId.length > 256 || /[\x00-\x1f\x7f]/.test(clientId))
    throw Error("频道消息标识无效");
  if (thread.archived) throw Error("请先恢复这个归档聊天，再接收频道消息");
  if (thread.draft?.length || thread.draftImages?.length || thread.draftFiles?.length
      || thread.draftSelectedTextAttachments?.length || thread.draftMcpAppSources?.length)
    throw Error("这个聊天有未发送内容，请先在桌面处理草稿，再接收频道消息");
  if (thread.messages.some(message => message.channelClientMessageId === clientId))
    throw Error("这条频道消息已经提交，请查看原回合结果，不要重复发送");
  if (JSON.stringify(input.expectedChannelState) !== JSON.stringify(channelChatState(thread)))
    throw Error("聊天内容、模型或工具已变化，频道消息未提交，请重新核对");
  require("./rea-channel-attachments.cjs").assertChannelAttachments(input,ownerId);
  return clientId;
}
module.exports = { channelChatState, assertChannelChatSend };
