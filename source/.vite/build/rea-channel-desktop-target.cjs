"use strict";
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const fail = (message, status = 400) => Object.assign(Error(message), { code: "channel_target_unavailable", status });

// Only resolve a saved reference from the requesting channel. A renderer
// cannot supply an arbitrary desktop session or turn as the target.
function resolveChannelDesktopTarget(state, input) {
  if (!input || typeof input !== "object" || Array.isArray(input)
      || Object.keys(input).some(key => !["type", "channelId", "bindingKey", "receiptId"].includes(key))
      || typeof input.channelId !== "string" || !UUID.test(input.channelId)
      || (input.bindingKey != null) === (input.receiptId != null)) throw fail("请选择频道中的一条聊天绑定或消息记录");
  if (!state.channels.some(channel => channel.id === input.channelId)) throw fail("频道已删除，请刷新频道列表", 404);
  let target;
  if (input.bindingKey != null) {
    if (typeof input.bindingKey !== "string" || !/^[a-f0-9]{64}$/.test(input.bindingKey)) throw fail("聊天绑定标识无效");
    target = state.bindings.find(item => item.channelId === input.channelId && item.key === input.bindingKey);
  } else {
    if (typeof input.receiptId !== "string" || !UUID.test(input.receiptId)) throw fail("消息记录标识无效");
    target = state.receipts.find(item => item.channelId === input.channelId && item.id === input.receiptId);
  }
  const sessionId = target?.sessionId;
  if (typeof sessionId !== "string" || !UUID.test(sessionId.startsWith("chat:") ? sessionId.slice(5) : sessionId)) {
    throw fail("这条记录尚无可打开的桌面聊天，请先在频道中绑定", 404);
  }
  return { sessionId, mode: sessionId.startsWith("chat:") ? "chat" : "work",
    ...(input.receiptId != null && UUID.test(target.turnId ?? "") ? { turnId: target.turnId } : {}) };
}
module.exports = { resolveChannelDesktopTarget };
