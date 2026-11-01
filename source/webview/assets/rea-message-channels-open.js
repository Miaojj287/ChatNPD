import { vbt as localThreadPath } from "./app-shared-2cae01273bae.js";
import { openLocalChat } from "./rea-chat-navigation.js";

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
export async function openChannelDesktopChat({ request, channelId, reference, navigate }) {
  const target = await request({ type: "prepare-open", channelId, ...reference });
  if (!target || typeof target.sessionId !== "string" || !["chat", "work"].includes(target.mode)) throw Error("频道聊天目标尚未确认，请刷新后重试");
  if (target.mode === "chat") {
    const id = target.sessionId.startsWith("chat:") ? target.sessionId.slice(5) : "";
    if (!UUID.test(id)) throw Error("普通聊天标识无效");
    const api = globalThis.electronBridge?.reaChat;
    if (typeof api?.read !== "function") throw Error("普通聊天服务尚未就绪");
    const thread = await api.read(id);
    if (thread?.id !== id || !Array.isArray(thread.messages)) throw Error("这条普通聊天记录已不可用");
    const reply = target.turnId ? thread.messages.find(item => item.role === "assistant" && item.requestId === target.turnId) : null;
    const opened = await openLocalChat(id, navigate, reply?.id ? { focusMessageId: reply.id } : {});
    if (opened === false) throw Error("当前页面有未完成的编辑，请先保存后再打开频道聊天");
    return;
  }
  if (!UUID.test(target.sessionId) || typeof navigate !== "function") throw Error("工作聊天导航尚未就绪");
  await navigate(localThreadPath(target.sessionId));
}
