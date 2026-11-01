import { activeChatRouteIdentity, activeLocalChatId, currentMode, openLocalChat, saveRegisteredChatDrafts } from "./rea-chat-navigation.js";
import { assertNoNativeEdits } from "./rea-chat-native-edit-state.js";
import { assertPhoneNavigationReady } from "./rea-chat-phone-control.js";

function route() {
  return { entryId: activeChatRouteIdentity(), sourceId: currentMode() === "chat" ? activeLocalChatId() : null, mode: currentMode() };
}
function check(expected) {
  const current = route();
  if (!current.entryId || current.entryId !== expected.entryId || current.mode !== expected.mode) throw Error("桌面会话已变化，请重新新建聊天");
  if (current.mode === "chat") {
    assertNoNativeEdits(current.sourceId);
    assertPhoneNavigationReady(current.sourceId);
  }
  return current;
}
export async function preparePhoneNewChat() {
  const expected = route();
  check(expected);
  await saveRegisteredChatDrafts();
  // Saving a previously empty page can assign its Chat ID while preserving
  // this route entry. Include that assigned source when confirming the open.
  return check(expected);
}
export async function openPhoneNewChat({ id, prepared }) {
  check(prepared);
  await saveRegisteredChatDrafts();
  check(prepared);
  if (!(await openLocalChat(id, undefined, { fresh: true }))) return { id, opened: false };
  const deadline = Date.now() + 1500;
  while (Date.now() < deadline) {
    if (currentMode() === "chat" && activeLocalChatId() === id && activeChatRouteIdentity() !== prepared.entryId) return { id, opened: true };
    if (activeChatRouteIdentity() !== prepared.entryId && activeLocalChatId() !== id) break;
    await new Promise(resolve => setTimeout(resolve, 30));
  }
  return { id, opened: false };
}
export async function preparePhoneHistoryChange(id) {
  assertNoNativeEdits(id);
  const before = route();
  if (before.mode === "chat" && before.sourceId === id) {
    assertPhoneNavigationReady(id);
    await saveRegisteredChatDrafts();
    const after = check(before);
    if (after.sourceId !== id) throw Error("当前桌面聊天已改变，请刷新后重试");
  }
  return { id };
}
