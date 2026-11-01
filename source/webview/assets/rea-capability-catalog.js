import { XVt as reaReact, YNt as reaJsx } from "./app-shared-2cae01273bae.js";

const React = reaReact();
const { jsx, jsxs } = reaJsx();

export function CapabilityCatalog({ mode = "skills", filter, searchQuery, onSearchQueryChange, hideNativeLinks = false, notice, onUsePrompt, onConfigureMcp, onInstalled, onOpenPlugins, onOpenSkills, onOpenMcps } = {}) {
  const api = globalThis.electronBridge?.reaCapabilities;
  const [data, setData] = React.useState(null), [tab, setTab] = React.useState("all");
  const [query, setQuery] = React.useState(""), [busy, setBusy] = React.useState(null), [error, setError] = React.useState("");
  const [details, setDetails] = React.useState(null), [cli, setCli] = React.useState(null);
  const refresh = React.useCallback(async () => { if (!api) throw Error("能力目录服务尚未加载"); setData(await api.list()); }, [api]);
  React.useEffect(() => { let active = true; if (!api) { setError("能力目录服务尚未加载，请重新打开应用"); return; } api.list().then(value => { if (active) setData(value); }).catch(() => { if (active) setError("无法读取能力目录"); }); return () => { active = false; }; }, [api]);
  async function action(id, run) { setBusy(id); setError(""); try { await run(); } catch (failure) { setError(failure.message ?? "操作失败，请重试"); } finally { setBusy(null); } }
  async function install(item) { await api.install(item.id); await onInstalled?.(); await refresh(); }
  async function use(item, action = "use") { const plan = await api.plan({ id: item.id, action }); if (!onUsePrompt) throw Error("当前入口没有可用的 Work 工具调用路径"); await onUsePrompt(plan.prompt); }
  const skillsMode = mode === "skills", title = skillsMode ? filter?.category || "发现技能" : filter?.kind === "cli" ? "CLI 工具" : filter?.kind === "mcp" ? "MCP 服务" : "插件";
  const activeQuery = searchQuery ?? query, activeKind = filter?.kind ?? tab;
  const items = data ? skillsMode ? data.skills : [...data.plugins, ...data.connectors, ...(filter?.kind === "mcp" ? data.configuredMcps || [] : [])].filter((item, index, rows) => rows.findIndex(row => row.id === item.id) === index) : [];
  const filtered = items.filter(item => (skillsMode || activeKind === "all" || item.kind === activeKind) && (!skillsMode || !filter?.category || item.group === filter.category) && (filter?.section !== "installed" || item.installed === true) && `${item.name} ${item.description} ${item.group ?? ""}`.toLowerCase().includes(activeQuery.trim().toLowerCase()));
  function status(item) {
    if (item.kind === "skill" && item.installedResources && !item.installedResources.complete) return "已安装 · 本地资源缺失";
    if (item.kind === "skill") return item.installed ? "已安装" : item.serviceDependent ? "可安装 · 需要连接" : "可安装 · 本地";
    if (item.kind === "plugin") return "本机插件资源";
    if (item.kind === "cli") return item.installed ? "CLI 已检测到 · 授权未检查" : "CLI 未安装";
    return item.configured ? "已配置 · 连接待检查" : "未连接";
  }
  const button = (label, run, disabled = false) => jsx("button", { type: "button", className: "rea-capability-button", disabled: disabled || busy != null, onClick: run, children: label });
  return jsxs("section", { className: "rea-capability-catalog", "aria-label": title, children: [
    jsxs("header", { className: "rea-capability-header", children: [jsx("h1", { children: title }), jsx("p", { children: skillsMode ? "技能提供任务方法、操作说明与保留的模板。部分技能需要相应平台工具与授权。" : filter?.kind === "cli" ? "CLI 工具使用本机命令连接服务；安装检测与业务授权分别确认。" : filter?.kind === "mcp" ? "MCP 服务连接外部工具；配置、启停与连接检查使用 MCP 设置。" : "插件提供工具接口，连接和授权状态由实际服务决定。" }),
      !hideNativeLinks && jsxs("div", { className: "rea-capability-native-links", children: [skillsMode && onOpenSkills && button("已安装技能", onOpenSkills), !skillsMode && onOpenPlugins && button("管理插件", onOpenPlugins), !skillsMode && onOpenMcps && button("MCP 设置", onOpenMcps)] }),
    ] }),
    jsxs("div", { className: "rea-capability-controls", children: [jsx("input", { type: "search", placeholder: skillsMode ? "搜索技能与模板" : filter?.kind === "cli" ? "搜索 CLI 工具" : filter?.kind === "mcp" ? "搜索 MCP 服务" : "搜索插件、CLI 或 MCP", "aria-label": skillsMode ? "搜索技能" : "搜索插件", value: activeQuery, onChange: event => onSearchQueryChange ? onSearchQueryChange(event.target.value) : setQuery(event.target.value) }),
      !skillsMode && !filter && jsx("div", { className: "rea-capability-tabs", role: "tablist", "aria-label": "插件类型", children: [["all","全部"],["plugin","插件"],["cli","CLI"],["mcp","MCP"]].map(([id,label]) => jsx("button", { type: "button", role: "tab", "aria-selected": tab === id, onClick: () => setTab(id), children: label }, id)) }),
    ] }),
    error ? jsx("p", { role: "alert", className: "rea-capability-error", children: error }) : null,
    notice ? jsx("p", { role: "status", children: notice }) : null,
    cli ? jsx("p", { role: "status", children: cli.installed ? `${cli.version}；没有读取身份或凭据。` : "飞书 CLI 未检测到或版本命令未通过。" }) : null,
    data && filtered.length === 0 ? jsx("p", { role: "status", children: skillsMode ? "没有匹配的技能，请调整搜索或分类。" : "没有匹配的工具，请调整搜索。" }) : null,
    !data ? jsx("p", { role: "status", children: "正在读取本机能力…" }) : jsx("div", { className: "rea-capability-grid", children: filtered.map(item => jsxs("article", { className: "rea-capability-card", children: [
      jsxs("div", { className: "rea-capability-card-top", children: [jsx("span", { className: "rea-capability-kind", children: { skill: "技能", plugin: "插件", cli: "CLI", mcp: "MCP" }[item.kind] }), jsx("span", { className: "rea-capability-status", children: status(item) })] }),
      jsx("h2", { children: item.name }), jsx("p", { className: "rea-capability-description", children: item.description }),
      item.group ? jsx("span", { className: "rea-capability-group", children: item.group }) : null,
      item.dependency ? jsx("p", { className: "rea-capability-dependency", children: item.dependency }) : null,
      item.omittedResources?.length ? jsx("p", { className: "rea-capability-dependency", children: "原技能引用部分工具或执行辅助文件；本包提供说明与静态资源，所需工具仍需连接。" }) : null,
      jsxs("div", { className: "rea-capability-actions", children: item.kind === "skill" ? [
        !item.installed && button(busy === item.id ? "安装中…" : "安装技能", () => void action(item.id, () => install(item))),
        button("查看说明", () => void action(item.id, async () => setDetails({ title: item.name, text: await api.read(item.id) }))),
        item.installed && button("在 Work 中使用", () => void action(item.id, () => use(item)), !onUsePrompt),
      ] : item.kind === "cli" ? [
        button("检测 CLI", () => void action(item.id, async () => { setCli(await api.detectCli()); await refresh(); })),
        button(item.installed ? "在 Work 中使用" : "通过 Work 安装", () => void action(item.id, () => use(item, item.installed ? "use" : "install")), !onUsePrompt),
      ] : item.kind === "plugin" ? [button("管理插件", onOpenPlugins, !onOpenPlugins)] : [
        ["dingtalk","wecom"].includes(item.id) && button("配置 MCP", () => void action(item.id, async () => { const spec = await api.mcpSpec(item.id); if (!onConfigureMcp) { setDetails({ title: `${item.name} MCP 配置`, text: JSON.stringify(spec, null, 2) }); return; } await onConfigureMcp(spec); })),
        onOpenMcps && button("检查连接", onOpenMcps), item.configured && button("在 Work 中使用", () => void action(item.id, () => use(item)), !onUsePrompt),
      ] }),
    ] }, item.id)) }),
    details ? jsxs("div", { className: "rea-capability-details", role: "dialog", "aria-modal": "true", "aria-label": details.title, children: [jsxs("div", { className: "rea-capability-details-head", children: [jsx("h2", { children: details.title }), button("关闭", () => setDetails(null))] }), jsx("pre", { children: details.text }), details.title.endsWith("MCP 配置") && onOpenMcps && button("打开原 MCP 设置", onOpenMcps)] }) : null,
  ] });
}
