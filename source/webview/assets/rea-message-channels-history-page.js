import { YNt as jsxRuntime, XVt as reactRuntime } from "./app-shared-2cae01273bae.js";
const messageOf = error => String(error?.message || "消息记录暂时无法读取，请稍后重试。").replace(/^Error invoking remote method '[^']+': (?:Error: )?/, "").slice(0, 2000);
const compare = (left, right) => left.createdAt === right.createdAt ? left.id === right.id ? 0 : left.id < right.id ? 1 : -1 : left.createdAt < right.createdAt ? 1 : -1;
export function mergeChannelHistoryRows(rows, incoming, channelId) {
  const merged = new Map();
  for (const row of [...rows, ...incoming]) if (row?.channelId === channelId && typeof row.id === "string") merged.set(row.id, row);
  return [...merged.values()].sort(compare);
}
function checkedPage(result, channelId, cursor) {
  const page = result?.pagination;
  if (result?.channelId !== channelId || !Array.isArray(result.receipts) || result.receipts.length > 100
      || result.receipts.some(row => row?.channelId !== channelId || typeof row.id !== "string")
      || new Set(result.receipts.map(row => row.id)).size !== result.receipts.length
      || page?.cursor !== cursor || typeof page.hasMore !== "boolean"
      || page.nextCursor != null && typeof page.nextCursor !== "string"
      || page.hasMore !== (page.nextCursor != null) || !Number.isSafeInteger(page.totalCount) || page.totalCount < 0)
    throw Error("消息记录返回与当前频道不匹配，请刷新列表。");
  return result;
}
export function useChannelHistory({ channelId, enabled, recentReceipts, request }) {
  const R = reactRuntime(), requestRef = R.useRef(request), epoch = R.useRef(0), pending = R.useRef(false);
  requestRef.current = request;
  const [refreshVersion, setRefreshVersion] = R.useState(0);
  const [data, setData] = R.useState({ channelId: null, rows: [], pagination: null, loading: false, error: "" });
  R.useEffect(() => {
    const version = ++epoch.current;
    pending.current = false;
    if (!enabled || !channelId) { setData({ channelId, rows: [], pagination: null, loading: false, error: "" }); return; }
    pending.current = true;
    setData(current => ({ channelId, rows: current.channelId === channelId ? current.rows : [], pagination: current.channelId === channelId ? current.pagination : null, loading: true, error: "" }));
    Promise.resolve().then(() => requestRef.current({ type: "history", channelId, limit: 40 })).then(result => {
      if (epoch.current !== version) return;
      checkedPage(result, channelId, null);
      setData({ channelId, rows: result.receipts, pagination: result.pagination, loading: false, error: "" });
    }).catch(error => { if (epoch.current === version) setData(current => ({ ...current, loading: false, error: messageOf(error) })); })
      .finally(() => { if (epoch.current === version) pending.current = false; });
    return () => { epoch.current++; };
  }, [channelId, enabled, refreshVersion]);
  const more = async () => {
    const cursor = data.pagination?.nextCursor;
    if (!enabled || pending.current || data.channelId !== channelId || cursor == null) return;
    const version = epoch.current; pending.current = true;
    setData(current => ({ ...current, loading: true, error: "" }));
    try {
      const result = await requestRef.current({ type: "history", channelId, cursor, limit: 40 });
      if (epoch.current !== version) return;
      checkedPage(result, channelId, cursor);
      setData(current => current.channelId === channelId && current.pagination?.nextCursor === cursor
        ? { channelId, rows: mergeChannelHistoryRows(current.rows, result.receipts, channelId), pagination: result.pagination, loading: false, error: "" } : current);
    } catch (error) { if (epoch.current === version) setData(current => ({ ...current, loading: false, error: messageOf(error) })); }
    finally { if (epoch.current === version) pending.current = false; }
  };
  const rows = R.useMemo(() => {
    if (data.channelId !== channelId || !data.pagination) return [];
    const known = new Set(data.rows.map(row => row.id)), newest = data.pagination.newest;
    const updates = (recentReceipts ?? []).filter(row => row.channelId === channelId && (known.has(row.id) || newest == null || compare(row, newest) < 0));
    return mergeChannelHistoryRows(data.rows, updates, channelId);
  }, [channelId, data, recentReceipts]);
  return { receipts: rows, loading: data.loading, error: data.error, pagination: data.pagination, more,
    refresh: () => { if (!pending.current) setRefreshVersion(value => value + 1); } };
}
export function ChannelHistoryControls({ history, button, busy }) {
  const J = jsxRuntime(), h = J.jsx, hs = J.jsxs;
  return hs("div", { className: "rea-message-channels-record-content", children: [
    history.error ? h("p", { role: "alert", className: "rea-message-channels-feedback text-danger", children: history.error }) : null,
    history.loading ? h("p", { role: "status", className: "rea-message-channels-hint", children: "正在读取消息记录…" }) : null,
    hs("div", { className: "rea-message-channels-inline-actions", children: [
      history.pagination?.hasMore ? button("加载更早的消息", history.more, { color: "secondary", disabled: busy || history.loading, loading: history.loading }) : null,
      button("刷新消息记录", history.refresh, { color: "ghost", disabled: busy || history.loading }),
    ] }),
    history.pagination ? h("p", { className: "rea-message-channels-hint", children: `已显示 ${history.receipts.length} 条已保存消息。${history.pagination.hasMore ? "可继续加载更早的记录。" : "已加载当前可读取的全部记录。"}本机各频道合计保留最近 ${history.pagination.retainedLimit} 条；已清理的旧记录不会恢复。` }) : null,
  ] });
}
