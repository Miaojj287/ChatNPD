import { XVt as reactRuntime, YNt as jsxRuntime, GSt as useLocation, qSt as useNavigate,
  T6 as Button, D6 as initializeButton, ZN as Switch, QN as initializeSwitch,
  NC as ListRow, zC as initializeListRow, hU as Chevron, cH as RefreshIcon,
  MN as Dialog, IN as initializeDialog, AN as initializeDialogBody, wN as DialogBody,
  EN as DialogHeader, FN as DialogTitle, TN as DialogFooter,
  GN as Menu, UN as Dropdown, XN as initializeMenu } from "./app-shared-2cae01273bae.js";
import { n as initializePluginRow, t as PluginRow } from "./plugin-settings-row-1532f8e8f714.js";
import { R2t as Input, B2t as Textarea, V2t as initializeInputs } from "./app-initial-feb30b196d11.js";
import { capabilityDestination } from "./rea-feature-navigation.js";
import { isRuntimeMcpAuthorizationTarget, mcpAuthorizationDestination } from "./rea-plugin-auth-target.js";

const changed = () => globalThis.dispatchEvent(new Event("chatnpd-plugins-changed"));
const label = kind => kind === "cli" ? "CLI 工具" : "MCP 服务";
const officialIcons = { lark: "feishu.ico", dingtalk: "dingtalk.png", wecom: "wecom.png" };
const image = name => new URL(officialIcons[name] ? `./rea-channel-icons/${officialIcons[name]}` : `./rea-plugin-icons/${["finance"].includes(name) ? name : "mcp"}.svg`, import.meta.url).href;
const runtimeGlyphs = { codex_app: "layout_grid-13fe9ca87312.svg", cua_repl: "monitor-70af01d21e9c.svg", chatnpd_research: "search-799c22aba3de.svg" };
const runtimeNames = { codex_app: "ChatNPD 应用工具", cua_repl: "电脑操控", chatnpd_research: "研究工具" };
const runtimeDescriptions = { codex_app: "管理聊天、项目、文件和应用功能。", cua_repl: "使用本机电脑操控提供的工具。", chatnpd_research: "搜索网页、读取资料、计算和查询行情。" };
const displayName = item => runtimeNames[item.name] ?? item.displayName ?? item.name;
const description = item => runtimeDescriptions[item.name] ?? item.description;
const connectionLabel = item => item.enabled === false ? "已停用" : item.runtimeStatus === "ready" ? `已就绪 · ${item.toolCount ?? 0} 个工具`
  : item.runtimeStatus === "failed" ? "工具连接加载失败" : item.runtimeStatus === "authentication-required" ? "需要授权"
  : item.runtimeStatus === "pending" ? "工具连接尚未就绪" : null;
function initialize() { initializeButton(); initializeSwitch(); initializeListRow(); initializeDialog(); initializeDialogBody(); initializePluginRow(); initializeMenu(); initializeInputs(); }

export function createPluginsWorkbench({ React = reactRuntime() } = {}) {
  const h = React.createElement;
  function GlyphRow({ logoUrl, logoDarkUrl, glyph = "terminal-46e2c288a804.svg", ...props }) {
    const asset = new URL("./" + glyph, import.meta.url).href;
    return h(ListRow, { ...props, edgeRounding: "surface", actionsPlacement: "before-trailing", trailing: h(Chevron, { className: "text-tertiary" }),
      icon: h("span", { className: "flex size-9 shrink-0 items-center justify-center rounded-lg border border-default bg-surface" },
        h("span", { className: "size-6", "aria-hidden": true, style: { maskImage: `url("${asset}")`, maskSize: "contain", maskRepeat: "no-repeat", backgroundColor: "currentColor" } })) });
  }
  function useList() {
    const api = globalThis.electronBridge?.reaPlugins;
    const [data, setData] = React.useState(null), [error, setError] = React.useState("");
    const refresh = React.useCallback(async (force = false) => { try { if (!api?.list) throw Error("插件服务尚未加载"); const next = await api.list(force ? { force: true } : undefined); setData(next); setError(""); return next; } catch (error) { setError(String(error?.message ?? "").replace(/^Error invoking remote method '[^']+': (?:\w*Error: )?/, "") || "无法读取插件"); } }, [api]);
    React.useEffect(() => { void refresh(); const update = () => void refresh(); globalThis.addEventListener("chatnpd-plugins-changed", update); return () => globalThis.removeEventListener("chatnpd-plugins-changed", update); }, [refresh]);
    return { api, data, error, refresh, setError };
  }
  function Detail({ item, api, revision, onClose, onSaved, onOpenMcps, onOpenMcpAuthorization }) {
    const [detail, setDetail] = React.useState(null), [error, setError] = React.useState(""), [busy, setBusy] = React.useState(false), [version, setVersion] = React.useState(null);
    const [confirmRemove, setConfirmRemove] = React.useState(false);
    const authorizationAttempt = React.useRef(null);
    React.useEffect(() => () => { authorizationAttempt.current = null; }, [item?.id]);
    const [name, setName] = React.useState(item ? displayName(item) : ""), [command, setCommand] = React.useState(""), [cwd, setCwd] = React.useState(""), [args, setArgs] = React.useState("[]"), [enabled, setEnabled] = React.useState(false);
    const isCli = item?.kind === "cli" || !item, isNew = !item;
    const needsAuthorization = isRuntimeMcpAuthorizationTarget(detail ?? item);
    React.useEffect(() => { let active = true; if (!item) return; api.read({ id: item.id }).then(value => { if (active) { setDetail(value); setName(value.displayName ?? value.name); setCommand(value.command ?? ""); setCwd(value.cwd ?? ""); setArgs(JSON.stringify(value.args ?? [], null, 2)); setEnabled(value.enabled); } }).catch(error => { if (active) setError(error.message); }); return () => { active = false; }; }, [api, item?.id]);
    const run = async action => { setBusy(true); setError(""); try { await action(); } catch (error) { setError(String(error?.message ?? "").replace(/^Error invoking remote method '[^']+': (?:\w*Error: )?/, "") || "操作失败"); } finally { setBusy(false); } };
    const authorize = async () => {
      if (busy || authorizationAttempt.current) return;
      const attempt = {}; authorizationAttempt.current = attempt; setBusy(true); setError("");
      try {
        if (typeof api?.read !== "function" || typeof onOpenMcpAuthorization !== "function") throw Error("授权入口尚未就绪，请稍后重试。")
        const current = await api.read({ id: item.id });
        if (authorizationAttempt.current !== attempt) return;
        const target = mcpAuthorizationDestination(current, item);
        setDetail(current);
        if (!target) throw Error("连接状态已变化。请刷新工具目录后查看当前状态。")
        onOpenMcpAuthorization(target);
      } catch (failure) {
        if (authorizationAttempt.current === attempt) setError(String(failure?.message ?? "").replace(/^Error invoking remote method '[^']+': (?:\w*Error: )?/, "") || "无法打开授权设置，请稍后重试。");
      } finally {
        if (authorizationAttempt.current === attempt) { authorizationAttempt.current = null; setBusy(false); }
      }
    };
    const save = () => run(async () => { const parsed = JSON.parse(args); const next = await api.save({ ...(item ? { id: item.id } : {}), name, command, cwd, args: parsed, enabled, expectedRevision: detail?.revision ?? revision }); onSaved(next); onClose(); });
    const remove = () => run(async () => {
      if (!item || !detail?.owned || typeof api.remove !== "function") throw Error("这个 CLI 配置不能在此删除");
      const next = await api.remove({ id: item.id, expectedRevision: detail.revision });
      onSaved(next); onClose();
    });
    const input = (title, value, set, multiline = false, props = {}) => h("label", { className: "rea-plugin-field" }, h("span", { className: "text-sm text-secondary" }, title), h(multiline ? Textarea : Input, { value, variant: multiline ? "settings" : "outlined", disabled: busy || detail?.editable === false, onChange: event => set(event.target.value), rows: multiline ? 4 : undefined, autoComplete: "off", spellCheck: false, ...props }));
    if (confirmRemove) return h(Dialog, { open: true, onOpenChange: value => { if (!value && !busy) setConfirmRemove(false); } },
      h(DialogBody, { className: "gap-4" },
        h(DialogHeader, { title: h(DialogTitle, null, "删除 CLI 配置？"), subtitle: name }),
        h("p", { className: "text-sm text-secondary" }, "移除此工具在 ChatNPD 中的连接与配置。电脑上的程序和聊天记录保留。"),
        error ? h("p", { role: "alert", className: "text-sm text-danger" }, error) : null,
        h(DialogFooter, { className: "gap-2" },
          h(Button, { color: "secondary", disabled: busy, onClick: () => { setError(""); setConfirmRemove(false); } }, "取消"),
          h(Button, { color: "dangerSolid", disabled: busy, onClick: remove }, busy ? "删除中…" : "删除配置"))));
    return h(Dialog, { open: true, size: "wide", onOpenChange: value => { if (!value && !busy) onClose(); } }, h(DialogBody, { className: "gap-4 rea-plugin-detail" },
      h(DialogHeader, { title: h(DialogTitle, null, isNew ? "添加 CLI 工具" : displayName(item)), subtitle: isCli ? "连接本机程序，并管理它提供给 Agent 的工具。" : item.readOnly ? "查看应用功能提供的工具及当前连接状态。" : "连接外部服务，并管理可调用的工具。" }),
      h("div", { className: "rea-plugin-detail-scroll" },
        !isNew && !detail && !error ? h("p", { className: "text-sm text-tertiary" }, "正在读取配置…") : null,
        isCli ? h(React.Fragment, null, input("名称", name, setName), input("程序路径", command, setCommand), input("工作目录", cwd, setCwd, false, { placeholder: "完整目录路径；留空使用用户主目录" }), input("固定参数（JSON 数组）", args, setArgs, true),
          h("p", { className: "text-sm text-tertiary" }, "使用完整程序路径和工作目录。留空从用户主目录运行；固定参数和任务参数逐项传入。每次业务调用都先确认，不自动登录。"),
          detail?.editable === false ? h(React.Fragment, null, h("p", { className: "text-sm text-tertiary" }, "这个已有连接由MCP设置管理，此处保留它的原始配置。"), h(Button, { color: "secondary", onClick: onOpenMcps }, "编辑原连接")) : h("div", { className: "flex items-center justify-between py-3" }, h("span", { className: "text-sm" }, "启用工具"), h(Switch, { checked: enabled, disabled: busy, ariaLabel: "启用 CLI 工具", onChange: setEnabled })),
          item ? h(Button, { color: "secondary", disabled: busy || !detail, onClick: () => run(async () => setVersion(await api.detect({ id: item.id }))) }, "检测程序") : null,
          version ? h("p", { role: "status", className: "text-sm text-secondary" }, version.installed ? `${version.version ?? "程序可运行"} · 授权未检查` : "程序无法运行，请检查路径") : null) : h(React.Fragment, null,
          h("p", { className: "text-sm text-secondary" }, description(detail ?? item)),
          h("div", { className: "rea-plugin-detail-info text-sm text-secondary" }, h("span", null, "来源"), h("span", null, item.readOnly ? "应用功能" : "已配置连接"),
            h("span", null, "连接方式"), h("span", null, item.transport === "stdio" ? "本机服务" : item.transport === "http" ? "远端服务" : "应用提供"),
            h("span", null, "连接状态"), h("span", { role: "status" }, connectionLabel(detail ?? item) ?? "尚未读取"),
            !item.readOnly ? h(React.Fragment, null, h("span", null, "当前开关"), h("span", null, detail?.enabled ? "已启用" : "已停用")) : null,
            h("span", null, "业务授权"), h("span", null, "以实际工具调用为准")),
          h("p", { className: "text-sm text-tertiary" }, needsAuthorization ? "这个工具连接需要服务授权。在授权设置中选择对应服务，完成连接后刷新工具目录。" : item.readOnly ? "由应用功能提供，可用性取决于对应功能和权限设置。这里查看服务提供的工具。" : "工具范围、服务地址及凭据在 MCP 设置中编辑。凭据不会显示在此介绍页。"),
          needsAuthorization ? h(Button, { color: "secondary", disabled: busy || !detail, onClick: authorize }, busy ? "正在读取连接状态…" : "管理授权") : null,
          !item.readOnly ? h(Button, { color: "secondary", disabled: busy, onClick: onOpenMcps }, "编辑连接配置") : null),
        detail?.tools ? h("section", { "aria-label": "服务工具", className: "mt-5" },
          h("h3", { className: "mb-2 text-base font-semibold text-default" }, `工具（${detail.toolCount ?? detail.tools.length}）`),
          detail.tools.length ? h("div", { "data-plugin-tools": true }, detail.tools.map(tool => h(ListRow, {
            key: tool.name, size: "large", className: "border-b border-default", label: h("span", { className: "font-medium text-default" }, tool.title || tool.name),
            description: h("span", { className: "whitespace-pre-wrap break-words text-secondary" }, tool.description || tool.name),
          }))) : h("p", { className: "text-sm text-secondary" }, "尚未读取到可用工具。请检查连接状态。")) : null,
        error ? h("p", { role: "alert", className: "text-sm text-danger" }, error) : null),
      h(DialogFooter, { className: "gap-2" },
        isCli && item && detail?.owned === true ? h(Button, { color: "ghost", className: "text-danger", disabled: busy, onClick: () => { setError(""); setConfirmRemove(true); } }, "删除配置") : null,
        h(Button, { color: "secondary", disabled: busy, onClick: onClose }, "关闭"), isCli && detail?.editable !== false ? h(Button, { disabled: busy || !name.trim() || !command.trim(), onClick: save }, busy ? "保存中…" : "保存") : null)));
  }
  function Page({ hostId = "local", location: suppliedLocation, navigate: suppliedNavigate, onOpenMcps }) {
    initialize(); const routerLocation = useLocation(), routerNavigate = useNavigate(), location = suppliedLocation ?? routerLocation, navigate = suppliedNavigate ?? routerNavigate;
    const { api, data, error, refresh, setError } = useList();
    const params = new URLSearchParams(location.search), kind = params.get("section") === "cli" ? "cli" : "mcp", query = params.get("search") ?? "";
    const [busy, setBusy] = React.useState(null), [selected, setSelected] = React.useState(undefined), [applied, setApplied] = React.useState(null);
    const openMcp = onOpenMcps ?? (() => navigate("/settings/mcp-settings"));
    const addMcp = h(Dropdown, { align: "end", contentWidth: "menuBounded", disabled: busy != null,
      triggerButton: h(Button, { color: "secondary", disabled: busy != null, children: "添加连接" }) },
      [ ["dingtalk", "钉钉"], ["wecom", "企业微信"] ].map(([provider, name]) => h(Menu.Item, { key: provider,
        leftIcon: h("img", { src: image(provider), alt: "", className: "size-5 object-contain", "aria-hidden": true }),
        onSelect: () => navigate(`/settings/mcp-settings?preset=${provider}`, { state: { chatnpdMcpFromPlugins: true } }) }, name)),
      h(Menu.Separator), h(Menu.Item, { onSelect: openMcp }, "自定义 MCP…"));
    const items = (data?.items ?? []).filter(item => item.kind === kind && `${displayName(item)} ${item.name} ${description(item)} ${item.group} ${(item.tools ?? []).map(tool => `${tool.name} ${tool.title ?? ""}`).join(" ")}`.toLowerCase().includes(query.trim().toLowerCase()));
    const application = data?.applyStatus?.state === "applied" ? data.applyStatus : applied;
    const applicationMessage = application ? application.authRequiredCount > 0 ? `配置已应用，${application.authRequiredCount} 个工具连接需要授权。`
      : application.failedCount > 0 ? `配置已应用，${application.failedCount} 个工具连接加载失败。请检查对应配置。`
      : application.pendingCount > 0 ? `配置已应用，${application.pendingCount} 个工具连接尚未就绪。`
      : "工具连接配置已应用。" : null;
    const search = value => { const target = capabilityDestination(location, { mode: "plugins", section: kind, search: value }); navigate(target.to, { replace: true, state: target.state }); };
    const toggle = async (item, enabled) => { setBusy(item.id); setError(""); try { await api.toggle({ id: item.id, enabled, expectedRevision: item.revision }); changed(); await refresh(); } catch (error) { setError(String(error?.message ?? "").replace(/^Error invoking remote method '[^']+': (?:\w*Error: )?/, "") || "开关未能保存，请重试"); } finally { setBusy(null); } };
    const apply = async () => {
      if (busy != null || !data?.needsApply) return;
      setBusy("apply"); setError(""); setApplied(null);
      try {
        if (typeof api?.apply !== "function") throw Error("工作工具连接尚未就绪，请稍后重试");
        const next = await api.apply({ expectedRevision: data.revision });
        setApplied(next.application); changed(); await refresh();
      } catch (error) { setError(String(error?.message ?? "").replace(/^Error invoking remote method '[^']+': (?:\w*Error: )?/, "") || "工具配置未能应用，请重试"); }
      finally { setBusy(null); }
    };
    return h("section", { className: "rea-plugins-workbench", "data-chatnpd-plugin-workbench": kind, "aria-label": label(kind) },
      h("div", { className: "rea-plugin-heading" }, h("div", null, h("h1", { className: "text-2xl font-semibold text-default" }, label(kind)), h("p", { className: "text-sm text-secondary" }, kind === "cli" ? "连接本机程序，使用它提供的工具。" : "连接外部服务，管理可调用的工具。"),
        data?.needsApply ? h("p", { role: "status", className: "mt-2 text-sm text-secondary" }, "配置已保存，应用更改后更新工作会话的工具连接。") : applicationMessage ? h("p", { role: "status", className: "mt-2 text-sm text-secondary" }, applicationMessage) : null),
        h("div", { className: "flex shrink-0 items-center gap-2" }, data?.needsApply ? h(Button, { color: "secondary", disabled: busy != null, onClick: apply }, busy === "apply" ? "应用中…" : "应用更改") : null,
          h(Button, { color: "ghost", size: "compact", uniform: true, disabled: busy != null, "aria-label": "刷新工具目录", onClick: async () => { const next = await refresh(true); if (next) changed(); } }, h(RefreshIcon, { className: "text-secondary" })),
          kind === "cli" ? h(Button, { color: "secondary", disabled: busy != null || !data, onClick: () => setSelected(null) }, "添加 CLI") : addMcp)),
      h("div", { className: "rea-plugin-search" }, h("input", { type: "search", value: query, onChange: event => search(event.target.value), placeholder: `搜索${label(kind)}`, "aria-label": `搜索${label(kind)}`, className: "rounded-xl border border-default bg-surface px-3 py-2 text-sm text-default" })),
      error ? h("p", { role: "alert", className: "text-sm text-danger" }, error) : null,
      data?.runtimeCatalogState === "unavailable" ? h("p", { className: "mb-4 text-sm text-secondary", role: "status" }, "应用工具目录暂不可用，已保存的连接仍可管理。稍后可刷新目录。") : null,
      !data ? h("p", { className: "text-sm text-tertiary", role: "status" }, "正在读取工具…") : !items.length ? h("div", { className: "rea-plugin-empty text-secondary" }, h("p", null, query ? "没有匹配的工具" : "还没有连接工具"), h("p", { className: "text-sm text-tertiary" }, query ? "试试其它名称。" : kind === "cli" ? "添加本机 CLI 后，可在聊天中启用并使用它。" : "在 MCP 设置中添加已有服务地址或本机服务。")) :
      h("div", { className: "rea-plugin-list" }, items.map(item => h("div", { key: item.id, className: "rea-plugin-surface rounded-2xl border border-default bg-surface", "data-plugin-id": item.id }, h(runtimeGlyphs[item.name] || item.kind === "cli" && !["lark", "dingtalk", "wecom", "finance"].includes(item.icon) ? GlyphRow : PluginRow, {
        ...(runtimeGlyphs[item.name] ? { glyph: runtimeGlyphs[item.name] } : {}),
        label: h("span", { className: "font-medium text-default" }, displayName(item)),
        description: h("span", { className: "text-secondary" }, `${description(item)} ${connectionLabel(item) ?? (item.kind === "cli" && !item.installed ? "尚未检测到程序。" : item.enabled ? "已启用" : "已停用")}`),
        logoUrl: image(item.icon), logoDarkUrl: image(item.icon), onClick: () => setSelected(item),
        ariaLabel: `${item.readOnly ? "查看" : "编辑"} ${displayName(item)}`, actions: item.canToggle === false ? h("span", { className: "text-sm text-secondary" }, "查看工具") : h(Switch, { checked: item.enabled === true, disabled: busy != null || item.kind === "cli" && !item.installed && !item.enabled,
          ariaLabel: `启用 ${displayName(item)}`, onChange: value => void toggle(item, value) }), size: "large" })))),
      selected !== undefined ? h(Detail, { item: selected, api, revision: data?.revision, onClose: () => setSelected(undefined), onSaved: () => { changed(); void refresh(); },
        onOpenMcps: selected?.kind === "mcp" && !selected.readOnly ? () => navigate(`/settings/mcp-settings?server=${encodeURIComponent(selected.name)}`, { state: { chatnpdMcpFromPlugins: true } }) : openMcp,
        onOpenMcpAuthorization: target => navigate(target.to, { state: target.state }) }) : null);
  }
  function Sidebar({ hostId = "local", layout, icons, location: suppliedLocation, navigate: suppliedNavigate }) {
    initialize(); const routerLocation = useLocation(), routerNavigate = useNavigate(), location = suppliedLocation ?? routerLocation, navigate = suppliedNavigate ?? routerNavigate;
    const { data, error } = useList(), params = new URLSearchParams(location.search), selected = params.get("section") === "cli" ? "cli" : "mcp";
    const { Shell, Header, Title, HeaderControls, SidebarToggle, Section, Row, Body } = layout;
    return h("div", { className: "flex min-h-0 flex-1 flex-col select-none", "data-chatnpd-plugin-sidebar": true }, h(Shell, {
      header: h(Header, null, h(Title, null, "插件"), h(HeaderControls, null, SidebarToggle ? h(SidebarToggle, { sidebarTriggerState: "app-shell" }) : null)),
      children: h(Body, null, h(Section, null, ["cli", "mcp"].map(kind => { const target = capabilityDestination(location, { mode: "plugins", section: kind }); target.state.initialHostId = hostId; const count = data?.groups?.find(group => group.id === kind)?.count; return h(Row, { key: kind, label: label(kind), iconAssetSource: icons.plugins, isActive: kind === selected, to: target.to, state: target.state, trailing: count == null ? undefined : h("span", { className: "text-xs text-tertiary" }, count) }); })), error ? h(Row, { label: "无法读取插件列表", interactive: false }) : null)
    }));
  }
  return { Page, Sidebar };
}
