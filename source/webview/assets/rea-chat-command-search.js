import { activeLocalChatId, activeChatRouteIdentity, currentMode, openLocalChat, saveRegisteredChatDrafts } from './rea-chat-navigation.js';
import { assertNoNativeEdits } from './rea-chat-native-edit-state.js';
import { flushNativeContexts, readNativeContexts } from './rea-chat-native-state.js';

const validId = value => typeof value === 'string' && /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(value);
export function commandChatResult(item) {
  if (!item || !validId(item.id) || typeof item.title !== 'string') return null;
  return { kind: 'chatnpd', chatId: item.id, threadKey: `chatnpd:chat:${item.id}`, title: item.title,
    searchTitle: item.title, updatedAt: item.updatedAt ?? 0, pinned: item.pinned === true,
    pinnedAt: item.pinnedAt ?? 0, archived: item.archived === true, inactiveBranch: item.inactiveBranch === true,
    messageId: item.messageId ?? null, branchRevision: item.branchRevision ?? 0,
    searchPreview: item.snippet ? { kind: 'contentMatch', snippet: item.snippet } : null };
}
export function mergeCommandChatResults(native, local) { return local.length ? [...native, ...local] : native; }
export async function loadCommandChatResults(api, search) {
  if (!api) return { results: [], total: 0, truncated: false };
  const query = search.trim();
  if (!query) {
    const threads = await api.list();
    const rows = threads.filter(item => !item.archived && (item.messageCount > 0 || item.draft?.length || item.draftImageCount || item.draftFileCount));
    return { results: rows.map(commandChatResult).filter(Boolean), total: rows.length, truncated: false };
  }
  const replies = await Promise.all([api.search({ query, archived: false, limit: 50 }), api.search({ query, archived: true, limit: 50 })]);
  const seen = new Set(), results = replies.flatMap(reply => reply.items ?? []).map(commandChatResult).filter(row => {
    if (!row || seen.has(row.threadKey)) return false;
    seen.add(row.threadKey); return true;
  });
  return { results, total: replies.reduce((sum, reply) => sum + (reply.total ?? 0), 0), truncated: replies.some(reply => reply.truncated === true) };
}
export function useCommandChatSearch(React, { search, allowLocal = true }) {
  const api = globalThis.electronBridge?.reaChat;
  const [state, setState] = React.useState({ search: null, results: [], loading: false, error: '', total: 0, truncated: false });
  React.useEffect(() => {
    if (!allowLocal || !api) return;
    let disposed = false, version = 0;
    async function refresh() {
      const token = ++version;
      setState(previous => ({ ...previous, search, results: previous.search === search ? previous.results : [], loading: true, error: '' }));
      try {
        const value = await loadCommandChatResults(api, search);
        if (!disposed && version === token) setState({ ...value, search, loading: false, error: '' });
      } catch (error) {
        if (!disposed && version === token) setState({ search, results: [], loading: false, error: error.message || '聊天历史暂时无法读取，请重试。', total: 0, truncated: false });
      }
    }
    const timer = setTimeout(refresh, search.trim() ? 150 : 0);
    const unsubscribe = api.onEvent(event => { if (['history', 'start', 'done'].includes(event.type)) void refresh(); });
    return () => { disposed = true; version++; clearTimeout(timer); unsubscribe(); };
  }, [api, search, allowLocal]);
  if (!allowLocal || !api) return { results: [], loading: false, error: '', total: 0, truncated: false };
  return state.search === search ? state : { results: [], loading: true, error: '', total: 0, truncated: false };
}
export async function openCommandChatResult(result, navigate, api = globalThis.electronBridge?.reaChat) {
  if (result?.kind !== 'chatnpd' || !validId(result.chatId) || !api || typeof navigate !== 'function') throw Error('聊天搜索结果无法打开，请重新搜索。');
  const route = activeChatRouteIdentity();
  await saveRegisteredChatDrafts();
  if (route !== activeChatRouteIdentity()) throw Error('当前页面已改变，请重新选择搜索结果。');
  let nativeContexts;
  if (currentMode() === 'chat' && activeLocalChatId() === result.chatId) {
    assertNoNativeEdits(result.chatId);
    const thread = await api.read(result.chatId);
    await flushNativeContexts({ threadId: thread.id, messages: thread.messages });
    if (route !== activeChatRouteIdentity()) throw Error('当前页面已改变，聊天版本未切换。');
    nativeContexts = readNativeContexts({ threadId: thread.id, messages: thread.messages });
  }
  const messageId = result.messageId;
  if (messageId) {
    const opened = await api.openSearchResult({ id: result.chatId, messageId, expectedRevision: result.branchRevision, ...(nativeContexts ? { nativeContexts } : {}) });
    if (route !== activeChatRouteIdentity()) throw Error('结果已保存在原聊天，当前页面已改变，请重新打开。');
    return openLocalChat(result.chatId, navigate, { focusMessageId: opened.messageId, ...(opened.preview ? { previewRevision: opened.thread.replyVariants?.revision ?? 0 } : {}) });
  }
  const thread = await api.read(result.chatId);
  if (route !== activeChatRouteIdentity()) throw Error('当前页面已改变，请重新选择搜索结果。');
  if (thread.archived && thread.messages.length) {
    const opened = await api.openSearchResult({ id: thread.id, messageId: thread.messages.at(-1).id, expectedRevision: result.branchRevision });
    if (route !== activeChatRouteIdentity()) throw Error('当前页面已改变，请重新选择搜索结果。');
    return openLocalChat(thread.id, navigate, { focusMessageId: opened.messageId, previewRevision: opened.thread.replyVariants?.revision ?? 0 });
  }
  return openLocalChat(result.chatId, navigate);
}
