import { assertNoNativeEdits } from "./rea-chat-native-edit-state.js";
const surfaces = new Map();
export function registerPhoneSurface(id, prepare, navigationReady) {
  const owner = { prepare, navigationReady }; surfaces.set(id, owner);
  return () => { if (surfaces.get(id) === owner) surfaces.delete(id); };
}
export function assertPhoneNavigationReady(id) {
  const surface = surfaces.get(id);
  if (surface?.navigationReady) surface.navigationReady();
}
export async function preparePhoneSend(id) {
  if (typeof id !== "string" || !/^[0-9a-f-]{36}$/i.test(id)) throw Error("手机聊天标识无效");
  assertNoNativeEdits(id);
  const surface = surfaces.get(id);
  if (!surface) return { id, nativeContexts: { version: 1, threadId: id, messages: [] } };
  const result = await surface.prepare();
  if (surfaces.get(id) !== surface) throw Error("桌面聊天已切换，手机消息未发送");
  return { id, nativeContexts: result };
}
