export function ChatHistory({ React, jsx, jsxs, api, threads, activeId, disabled, onOpen, onArchive, onRenamed }) {
  const [archived, setArchived] = React.useState(false), [query, setQuery] = React.useState("");
  const [results, setResults] = React.useState(null), [loading, setLoading] = React.useState(false), [error, setError] = React.useState("");
  const [editing, setEditing] = React.useState(null), [title, setTitle] = React.useState(""), [saving, setSaving] = React.useState(false);
  const generation = React.useRef(0), input = React.useRef(null);
  React.useEffect(() => {
    const version = ++generation.current;
    setLoading(true); setError("");
    const timer = setTimeout(() => {
      api.search({ query, archived, limit: 50 }).then(value => { if (generation.current === version) setResults(value); }).catch(() => { if (generation.current === version) { setResults(null); setError("无法搜索 Chat 历史，请重试。"); } }).finally(() => { if (generation.current === version) setLoading(false); });
    }, query ? 200 : 0);
    return () => { clearTimeout(timer); if (generation.current === version) generation.current++; };
  }, [api, query, archived, threads]);
  React.useEffect(() => { if (editing) { input.current?.focus(); input.current?.select(); } }, [editing?.id]);
  async function rename(event) {
    event.preventDefault(); if (!editing || saving || disabled || !title.trim()) return;
    setSaving(true); setError("");
    try {
      const value = await api.rename({ id: editing.id, title: title.trim(), expectedTitle: editing.title });
      await onRenamed(value); setEditing(null);
    } catch (failure) { setError(failure.message ?? "无法重命名聊天，原名称保留。"); }
    finally { setSaving(false); }
  }
  const blocked = disabled || saving;
  const button = (label, onClick, props = {}) => jsx("button", { type: "button", className: "rea-chat-modes-button", disabled: blocked, onClick, ...props, children: label });
  const rows = results?.items ?? [];
  return jsxs("section", { className: "rea-chat-modes-history", "aria-label": "Chat 历史", children: [
    jsxs("header", { className: "rea-chat-modes-history-heading", children: [jsx("strong", { children: archived ? "已归档聊天" : "Chat 历史" }), button(archived ? "返回历史" : "查看归档", () => { setArchived(!archived); setEditing(null); })] }),
    jsx("input", { type: "search", className: "rea-chat-history-search", "aria-label": "搜索 Chat 历史", placeholder: "搜索标题、消息或附件名称", value: query, maxLength: 256, disabled: blocked, onChange: event => setQuery(event.target.value) }),
    loading ? jsx("p", { role: "status", className: "text-tertiary", children: "正在搜索…" }) : null,
    !loading && !rows.length && !error ? jsx("p", { className: "text-tertiary", children: query.trim() ? "没有匹配的聊天" : "暂无聊天" }) : null,
    ...rows.map(item => jsxs("div", { className: "rea-chat-history-result", "data-chat-history-id": item.id, children: [
      editing?.id === item.id ? jsxs("form", { className: "rea-chat-history-rename", onSubmit: rename, children: [jsx("input", { ref: input, "aria-label": "聊天名称", value: title, maxLength: 200, disabled: blocked, onChange: event => setTitle(event.target.value), onKeyDown: event => { if (event.key === "Escape" && !saving) { event.preventDefault(); setEditing(null); } } }), jsx("button", { type: "submit", className: "rea-chat-modes-button", disabled: blocked || !title.trim(), children: saving ? "保存中…" : "保存名称" }), button("取消", () => setEditing(null))] }) : jsxs("div", { className: "rea-chat-modes-history-row", children: [button(item.title, () => onOpen(item.id, item), { className: "rea-chat-modes-history-title", "aria-current": item.id === activeId ? "page" : undefined }), button("重命名", () => { setEditing(item); setTitle(item.title); setError(""); }, { "aria-label": `重命名 ${item.title}` }), button(item.archived ? "恢复" : "归档", () => onArchive(item))] }),
      item.snippet ? jsx("p", { className: "rea-chat-history-snippet", children: `${item.inactiveBranch ? "已保存的其他版本 · " : ""}${item.snippet}` }) : null,
    ] }, item.id)),
    results?.truncated ? jsx("p", { role: "status", className: "text-tertiary", children: `显示前 50 条，共 ${results.total} 条；可缩小搜索范围。` }) : null,
    error ? jsx("p", { role: "alert", className: "rea-chat-modes-error", children: error }) : null,
  ] });
}
