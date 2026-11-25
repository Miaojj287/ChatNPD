import { activeLocalChatId, currentMode, openLocalChat, prepareLocalNewChat, subscribeChatNavigation, subscribeLocalChatSelection } from "./rea-chat-navigation.js";
import { DeleteChatDialog } from "./rea-chat-delete.js";
import { chatMarkdown } from "./rea-chat-commands.js";
import { k6 as Spinner } from "./app-shared-2cae01273bae.js";

// Read state for the original sidebar unread dot: the reply time last seen per
// chat (or a manual "标记为未读"). Kept locally in this window profile.
const seenKey = "chatnpd-chat-seen-v1";
function seenMap() { try { return JSON.parse(localStorage.getItem(seenKey) ?? "{}") ?? {}; } catch { return {}; } }
export function markChatSeen(id, at = Date.now()) { if (!id) return; const map = seenMap(); if (map[id] === at) return; map[id] = at; write(seenKey, JSON.stringify(map)); }
export function markChatUnread(id) { const map = seenMap(); map[id] = -1; write(seenKey, JSON.stringify(map)); }
export function chatUnread(thread) {
  if (!thread?.id || thread.lastReplyStatus === "streaming" || !Number.isFinite(thread.lastReplyAt)) return seenMap()[thread?.id] === -1;
  const seen = seenMap()[thread.id];
  return seen === -1 || seen == null ? seen === -1 : seen < thread.lastReplyAt;
}

const visibleKey = "chatnpd-chat-sidebar-visible-v1", orderKey = "chatnpd-recents-order-v1", pinnedOrderKey = "chatnpd-pinned-order-v1";
const listeners = new Set(), wrappers = new WeakMap(), pendingDrops = new Set();
const read = (key, fallback = "") => { try { return localStorage.getItem(key) ?? fallback; } catch { return fallback; } };
function write(key, value) { localStorage.setItem(key, value); for (const listener of listeners) listener(); }
const message = (id, defaultMessage) => ({ id: `chatnpd.chatHistory.${id}`, defaultMessage, description: defaultMessage });
export const localChatRecentKey = id => `chatnpd:chat:${id}`;
export const isLocalChatRecentKey = key => typeof key === "string" && key.startsWith("chatnpd:chat:");
export function chatSidebarSnapshot() { return [read(visibleKey, "true"), read(orderKey, "[]"), read(pinnedOrderKey, "[]"), activeLocalChatId(), currentMode(), read("chatnpd-chat-seen-v1", "{}")].join("|"); }
export function subscribeChatSidebar(listener) {
  listeners.add(listener);
  const selection = subscribeLocalChatSelection(listener), navigation = subscribeChatNavigation(listener);
  const storage = event => { if ([visibleKey, orderKey, pinnedOrderKey, "chatnpd-chat-active-v1", "chatnpd-home-mode-v1"].includes(event.key)) listener(); };
  globalThis.addEventListener?.("storage", storage);
  return () => { listeners.delete(listener); selection(); navigation(); globalThis.removeEventListener?.("storage", storage); };
}
export function chatSidebarMenuItems(items) {
  if (!globalThis.electronBridge?.reaChat) return items;
  const result = [...items];
  if (!result.some(item => item.id === "recents-show")) result.push({ id: "recents-show-separator", type: "separator" }, { id: "recents-show", type: "label", message: { id: "sidebar.recents.show", defaultMessage: "显示", description: "侧栏显示项" } });
  result.push({ id: "chatnpd-show-chats", type: "checkbox", checked: read(visibleKey, "true") !== "false", message: message("show", "聊天"), onSelect: () => write(visibleKey, read(visibleKey, "true") === "false" ? "true" : "false") });
  return result;
}
function storedOrder(key = orderKey) { try { const value = JSON.parse(read(key, "[]")); return Array.isArray(value) ? value.filter(value => typeof value === "string") : []; } catch { return []; } }
export function rememberChatRecentOrder(keys) {
  const next = [...new Set(keys)], previous = storedOrder(), visible = new Set(next);
  const pending = next.filter(key => previous.includes(key));
  const preserved = previous.map(key => visible.has(key) ? pending.shift() : key);
  write(orderKey, JSON.stringify([...next.filter(key => !previous.includes(key)), ...preserved]));
}
export async function rememberChatPinnedOrder(nextKeys, previousKeys, saveNative) {
  const next = [...new Set(nextKeys)], nativeNext = next.filter(key => !isLocalChatRecentKey(key)), nativePrevious = previousKeys.filter(key => !isLocalChatRecentKey(key));
  if (typeof saveNative === "function" && JSON.stringify(nativeNext) !== JSON.stringify(nativePrevious)) {
    if (await saveNative(nativeNext, nativePrevious) === false) return false;
  }
  const visible = new Set(previousKeys), hidden = storedOrder(pinnedOrderKey).filter(key => !visible.has(key));
  write(pinnedOrderKey, JSON.stringify([...next, ...hidden]));
  return true;
}
// The last chat list is kept locally so the sidebar shows Chat recents in the
// first frame at launch instead of reflowing once the list IPC returns.
const recentCacheKey = "chatnpd-chat-recents-cache-v1";
let recentCache = null;
function cachedRecents() {
  if (recentCache) return recentCache;
  try { const value = JSON.parse(localStorage.getItem(recentCacheKey) ?? "null"); if (Array.isArray(value)) recentCache = value; } catch {}
  return recentCache ?? [];
}
function rememberRecents(value) {
  recentCache = value;
  try { localStorage.setItem(recentCacheKey, JSON.stringify(value.map(thread => typeof thread?.draft === "string" && thread.draft.length > 200 ? { ...thread, draft: thread.draft.slice(0, 200) } : thread))); } catch {}
}
export function cachedChatMessageCount(id) {
  const row = cachedRecents().find(thread => thread?.id === id);
  return Number.isFinite(row?.messageCount) ? row.messageCount : null;
}
export function useChatRecentHistory(React, enabled = true) {
  React.useSyncExternalStore(subscribeChatSidebar, chatSidebarSnapshot, chatSidebarSnapshot);
  const api = globalThis.electronBridge?.reaChat;
  const [threads, setThreads] = React.useState(cachedRecents), [error, setError] = React.useState("");
  React.useEffect(() => {
    if (!api || !enabled) return;
    let disposed = false, request = 0;
    async function refresh() {
      const version = ++request;
      try { const value = await api.list(); if (!disposed && version === request) { rememberRecents(value); setThreads(value); setError(""); } }
      catch { if (!disposed && version === request) setError("聊天历史暂时无法读取，请重试。"); }
    }
    void refresh();
    const unsubscribe = api.onEvent(event => { if (["history", "start", "done"].includes(event.type)) void refresh(); });
    const focus = () => { if (document.visibilityState !== "hidden") void refresh(); };
    globalThis.addEventListener("focus", focus); document.addEventListener("visibilitychange", focus);
    return () => { disposed = true; request++; unsubscribe(); globalThis.removeEventListener("focus", focus); document.removeEventListener("visibilitychange", focus); };
  }, [api, enabled]);
  return { threads: enabled ? threads : [], error: enabled ? error : "", showChats: read(visibleKey, "true") !== "false" };
}
export function mergeChatRecents({ keys, pinnedKeys = [], entries, conversationByKey, history, sortMode, pinnedSortMode = "updated_at", pathname, unreadsOnly = false }) {
  const metadata = new Map(entries.map(entry => [entry.key, entry])), conversations = new Map(conversationByKey);
  const nativeKeys = keys.filter(key => history.showChats || metadata.get(key)?.kind !== "conversation" || metadata.get(key)?.projectKey != null);
  const local = history.showChats ? history.threads.filter(thread => !thread.archived && (thread.messageCount > 0 || thread.draft?.length || thread.draftImageCount || thread.draftFileCount)
    && (!unreadsOnly || chatUnread(thread))) : [];
  const recentLocal = local.filter(thread => thread.pinned !== true), pinnedLocal = local.filter(thread => thread.pinned === true);
  const activeKey = pathname === "/" && currentMode() === "chat" && activeLocalChatId() ? localChatRecentKey(activeLocalChatId()) : null;
  for (const thread of local) {
    const key = localChatRecentKey(thread.id);
    metadata.set(key, { key, recencyAt: thread.updatedAt, pinnedAt: thread.pinnedAt });
    conversations.set(key, { source: "chatnpd", thread, isActive: key === activeKey, sortMode, recentKeys: null });
  }
  const timestamp = key => Number(metadata.get(key)?.recencyAt) || 0;
  let mixed;
  if (sortMode === "manual") {
    // Preserve the native manual sequence, inserting new Chat rows by recency.
    mixed = [...nativeKeys];
    for (const thread of [...recentLocal].sort((a, b) => b.updatedAt - a.updatedAt)) {
      const key = localChatRecentKey(thread.id), index = mixed.findIndex(item => timestamp(item) < timestamp(key));
      mixed.splice(index < 0 ? mixed.length : index, 0, key);
    }
    const order = storedOrder(), rank = new Map(order.map((key, index) => [key, index])), unsaved = mixed.filter(key => !rank.has(key));
    mixed = [...unsaved, ...mixed.filter(key => rank.has(key)).sort((a, b) => rank.get(a) - rank.get(b))];
  } else {
    mixed = [...nativeKeys, ...recentLocal.map(thread => localChatRecentKey(thread.id))];
    const rank = new Map(mixed.map((key, index) => [key, index]));
    mixed.sort((a, b) => timestamp(b) - timestamp(a) || rank.get(a) - rank.get(b));
  }
  let pinned = [...pinnedKeys.filter(key => !isLocalChatRecentKey(key)), ...pinnedLocal.map(thread => localChatRecentKey(thread.id))];
  if (pinnedSortMode === "manual") {
    const order = storedOrder(pinnedOrderKey), rank = new Map(order.map((key, index) => [key, index]));
    pinned = [...pinned.filter(key => !rank.has(key)).sort((a, b) => Number(metadata.get(b)?.pinnedAt ?? 0) - Number(metadata.get(a)?.pinnedAt ?? 0)),
      ...pinned.filter(key => rank.has(key)).sort((a, b) => rank.get(a) - rank.get(b))];
  } else {
    const rank = new Map(pinned.map((key, index) => [key, index]));
    pinned.sort((a, b) => timestamp(b) - timestamp(a) || rank.get(a) - rank.get(b));
  }
  for (const thread of local) {
    const row = conversations.get(localChatRecentKey(thread.id));
    row.recentKeys = thread.pinned ? pinned : mixed; row.sortMode = thread.pinned ? pinnedSortMode : sortMode;
  }
  return { keys: mixed, pinnedKeys: pinned, conversationByKey: conversations, activeKey: mixed.includes(activeKey) || pinned.includes(activeKey) ? activeKey : null };
}
export async function openChatRecent(id, navigate) {
  const thread = await globalThis.electronBridge.reaChat.read(id);
  if (thread.archived) throw Error("请先恢复归档聊天。");
  await openLocalChat(id, navigate);
}
export function chatRecentItemWrapper(Original, jsx, LocalOriginal) {
  if (!Original && !LocalOriginal) return undefined;
  const owner = LocalOriginal ?? Original;
  let variants = wrappers.get(owner);
  if (!variants) { variants = new Map(); wrappers.set(owner, variants); }
  let localVariants = variants.get(Original);
  if (!localVariants) { localVariants = new Map(); variants.set(Original, localVariants); }
  let Wrapper = localVariants.get(LocalOriginal);
  if (!Wrapper) {
    Wrapper = props => {
      const Component = isLocalChatRecentKey(props.item) ? LocalOriginal : Original;
      return Component ? jsx(Component, props) : props.children;
    };
    localVariants.set(LocalOriginal, Wrapper);
  }
  return Wrapper;
}
export function createChatSidebarDropHandler({ threads, recentKeys, pinnedKeys, sortMode, pinnedSortMode, onRecentOrderChange, onPinnedOrderChange, onError }) {
  return async (key, targetContainerId, beforeItemId, targetItemIds) => {
    if (!isLocalChatRecentKey(key) || !["chats", "pinned"].includes(targetContainerId) || pendingDrops.has(key)) return false;
    const thread = threads.find(thread => localChatRecentKey(thread.id) === key);
    if (!thread || thread.archived) return false;
    pendingDrops.add(key);
    let pinSaved = false;
    try {
      await globalThis.electronBridge.reaChat.setPinned({ id: thread.id, pinned: targetContainerId === "pinned", expectedPinRevision: thread.pinRevision ?? 0 });
      pinSaved = true;
      // Native drop targets may expose only the currently visible rows.
      const previous = targetContainerId === "pinned" ? pinnedKeys : recentKeys;
      const visible = Array.isArray(targetItemIds) ? targetItemIds.filter(item => previous.includes(item)) : previous;
      const next = [...new Set(visible)].filter(item => item !== key);
      const index = beforeItemId == null ? -1 : next.indexOf(beforeItemId);
      next.splice(index < 0 ? next.length : index, 0, key);
      if (targetContainerId === "pinned" && pinnedSortMode === "manual") {
        if (await onPinnedOrderChange(next, visible) === false) throw Error("聊天已置顶，所选顺序未保存，请重试。");
      } else if (targetContainerId === "chats" && sortMode === "manual") {
        await onRecentOrderChange(next);
      }
      return true;
    } catch (failure) {
      onError?.(failure.message ?? (pinSaved ? "聊天位置已保存，排序未保存，请重试。" : "聊天位置未保存，请重试。"));
      return false;
    } finally { pendingDrops.delete(key); }
  };
}
export function renderChatRecentRow(props) { return props.jsx(ChatRecentRow, props); }
function ChatRecentRow({ React, jsx, jsxs, Row, Menu, Button, MoreIcon, PinControl, initializePinControl, containerId, onOrderChange, navigate, conversation }) {
  const { thread: item, isActive, sortMode, recentKeys } = conversation, api = globalThis.electronBridge.reaChat;
  const [editing, setEditing] = React.useState(false), [title, setTitle] = React.useState(item.title), [saving, setSaving] = React.useState(false), [error, setError] = React.useState("");
  const opening = React.useRef(false), [deleting, setDeleting] = React.useState(false);
  const pinning = React.useRef(false);
  function action(run) { void Promise.resolve().then(run).catch(failure => setError(failure.message ?? "操作失败，请重试。")); }
  async function open() {
    if (opening.current) return; opening.current = true; setError("");
    try { await openChatRecent(item.id, navigate); } finally { opening.current = false; }
  }
  async function archive() {
    await api.archive({ id: item.id, archived: true });
    if (currentMode() === "chat" && activeLocalChatId() === item.id) { await prepareLocalNewChat(); }
  }
  async function rename(event) {
    event.preventDefault(); if (saving || !title.trim()) return; setSaving(true); setError("");
    try { await api.rename({ id: item.id, title: title.trim(), expectedTitle: item.title }); setEditing(false); }
    catch (failure) { setError(failure.message ?? "聊天名称保存失败。"); }
    finally { setSaving(false); }
  }
  async function setPinned(pinned) {
    if (pinning.current) return;
    pinning.current = true; setSaving(true); setError("");
    try { await api.setPinned({ id: item.id, pinned, expectedPinRevision: item.pinRevision ?? 0 }); }
    catch (failure) { setError(failure.message ?? "置顶状态未保存，请重试。"); }
    finally { pinning.current = false; setSaving(false); }
  }
  const button = (label, onClick, extra = {}) => jsx(Button, { color: "secondary", variant: "transparent", size: "actionSm", onClick, disabled: saving, ...extra, children: label });
  const key = localChatRecentKey(item.id), index = recentKeys.indexOf(key);
  function move(delta) { const target = index + delta; if (target < 0 || target >= recentKeys.length) return; const keys = [...recentKeys]; [keys[index], keys[target]] = [keys[target], keys[index]]; if (containerId === "pinned") action(() => onOrderChange?.(keys)); else rememberChatRecentOrder(keys); }
  const running = item.lastReplyStatus === "streaming";
  React.useEffect(() => { if (isActive && Number.isFinite(item.lastReplyAt)) markChatSeen(item.id, item.lastReplyAt); }, [isActive, item.id, item.lastReplyAt]);
  const unread = !isActive && !running && chatUnread(item);
  const items = [
    { id: "open", message: message("open", "打开聊天"), onSelect: () => action(open) },
    { id: "rename", message: message("rename", "重命名"), onSelect: () => { setEditing(true); setTitle(item.title); setError(""); } },
    { id: "pin", message: message(item.pinned ? "unpin" : "pin", item.pinned ? "取消置顶" : "置顶聊天"), onSelect: () => void setPinned(item.pinned !== true) },
    { id: "archive", message: message("archiveChat", "归档"), onSelect: () => action(archive) },
    { id: "unread", message: message("markUnread", "标记为未读"), disabled: unread || running || !Number.isFinite(item.lastReplyAt), onSelect: () => markChatUnread(item.id) },
    { id: "markdown", message: message("copyMarkdown", "复制为 Markdown"), onSelect: () => action(async () => navigator.clipboard.writeText(chatMarkdown(await api.read(item.id)))) },
    { id: "delete", message: message("deleteChat", "删除"), onSelect: () => setDeleting(true) },
    ...(sortMode === "manual" ? [{ id: "up", message: message("up", "上移"), disabled: index === 0, onSelect: () => move(-1) }, { id: "down", message: message("down", "下移"), disabled: index === recentKeys.length - 1, onSelect: () => move(1) }] : []),
  ];
  initializePinControl?.();
  const row = editing ? jsxs("form", { onSubmit: rename, className: "flex min-w-0 flex-wrap gap-1 px-1 py-1", children: [jsx("input", { "aria-label": "聊天名称", value: title, maxLength: 200, autoFocus: true, disabled: saving, className: "w-full min-w-0 rounded-md border border-border bg-transparent px-2 py-1 text-sm", onChange: event => setTitle(event.target.value), onKeyDown: event => { if (event.key === "Escape" && !saving) setEditing(false); } }), button("保存", undefined, { type: "submit", disabled: saving || !title.trim() }), button("取消", () => setEditing(false))] }) : jsx(Row, {
    label: item.title, title: item.title, "data-chatnpd-history-id": item.id, isActive, unread,
    ...(running ? { icon: jsx("span", { className: "inline-flex", role: "status", "aria-label": "正在回复", children: jsx(Spinner, { className: "icon-xs text-secondary" }) }) } : {}),
    onClick: () => action(open),
    trailing: item.draft?.length || item.draftImageCount || item.draftFileCount ? jsx("span", { className: "text-xs text-tertiary", children: "草稿" }) : null,
    interactiveTrailing: jsxs("div", { className: "flex items-center gap-1", children: [jsx(Menu, { align: "start", trigger: "click", items, children: button(jsx(MoreIcon, {}), undefined, { uniform: true, pill: false, "aria-label": `聊天操作 ${item.title}` }) }),
      PinControl ? jsx("span", { inert: saving || undefined, children: jsx(PinControl, { isPinned: item.pinned === true, ariaLabel: `${item.pinned ? "取消置顶" : "置顶聊天"} ${item.title}`, onPin: () => void setPinned(true), onUnpin: () => void setPinned(false) }) }) : null] }),
  });
  const dialog = deleting ? jsx(DeleteChatDialog, { thread: item, onClose: () => setDeleting(false), onDeleted: async id => {
    if (currentMode() === "chat" && activeLocalChatId() === id) await prepareLocalNewChat(); } }) : null;
  return error || dialog ? jsxs(React.Fragment, { children: [row, dialog, error ? jsx("p", { role: "alert", className: "px-2 py-1 text-sm text-danger", children: error }) : null] }) : row;
}
