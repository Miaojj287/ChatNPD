import { Bst as appScope, rCt as useOriginalScope, GSt as useLocation, qSt as useNavigate, ZN as OriginalSwitch, QN as initializeSwitch,
  T6 as OriginalButton, D6 as initializeButtons, UN as OriginalDropdown, GN as OriginalMenu, XN as initializeDropdown,
  tP as OriginalScroll, nP as initializeScroll, hU as OriginalChevron, cH as OriginalRefreshIcon } from "./app-shared-2cae01273bae.js";
import { QYt as initializeSkills, $Yt as useInstalledSkills, irr as originalSkillRpc,
  Gl as OriginalSkillTitle, Kl as initializeSkillContents } from "./app-initial-feb30b196d11.js";
import { m as OriginalDetailContent, h as initializeDetailContent } from "./src-409e8b274f16.js";
import { n as OriginalSkillMarkdown, r as initializeSkillMarkdown } from "./plugin-skill-preview-f01c9d7c1a88.js";
import { t as OriginalCardTile, n as initializeCardTile } from "./card-tile-3c6b21f39491.js";
import { t as OriginalSkillIcon, n as initializeSkillIcon } from "./skill-icon-2c9eefbc84de.js";

const UPDATE_EVENT = "chatnpd-skills-workbench-updated";
const BUSY_EVENT = "chatnpd-skills-workbench-busy";
function ensureStyles() {
  for (const name of ["src-9cc8b2b90a35.css", "rea-skills-workbench.css"]) {
    const href = new URL(`./${name}`, import.meta.url).href;
    if (!document.querySelector(`link[data-chatnpd-skill-style="${name}"]`)) {
      const link = document.createElement("link"); link.rel = "stylesheet"; link.href = href; link.dataset.chatnpdSkillStyle = name; document.head.appendChild(link);
    }
  }
}
function selection(location) {
  const query = new URLSearchParams(location?.search ?? "");
  return { category: query.get("category") ?? "", id: query.get("skill") ?? "", search: query.get("search") ?? "" };
}
function destination(location, values) {
  const query = new URLSearchParams(location?.search ?? "");
  // The old mixed discovery/manage/install sections are not part of this view.
  for (const key of ["section", "kind", "native", "category", "skill", "search"]) query.delete(key);
  for (const key of ["category", "skill", "search"]) if (values[key]) query.set(key, values[key]);
  query.set("mode", "skills");
  return { pathname: "/skills", search: `?${query}` };
}
const normalizedPath = value => typeof value === "string" ? value.replaceAll("\\", "/").replace(/\/$/, "") : null;
function nativeSkill(skill, skills) {
  const paths = new Set([skill.path, skill.sourcePath, ...(skill.pathAliases ?? [])].map(normalizedPath));
  return skills.find(item => paths.has(normalizedPath(item.path))) ?? null;
}

export function createSkillsWorkbench({ React }) {
  const h = React.createElement;
  const operations = new Map();
  function beginOperation(hostId, kind) {
    if (operations.has(hostId)) return null;
    const operation = { kind }; operations.set(hostId, operation);
    window.dispatchEvent(new CustomEvent(BUSY_EVENT, { detail: { hostId } }));
    return operation;
  }
  function endOperation(hostId, operation) {
    if (operations.get(hostId) !== operation) return;
    operations.delete(hostId); window.dispatchEvent(new CustomEvent(BUSY_EVENT, { detail: { hostId } }));
  }
  function useWorkbenchBusy(hostId) {
    const [busy, setBusy] = React.useState(() => operations.get(hostId)?.kind ?? null);
    React.useEffect(() => {
      const update = event => { if (event?.detail?.hostId == null || event.detail.hostId === hostId) setBusy(operations.get(hostId)?.kind ?? null); };
      update(); window.addEventListener(BUSY_EVENT, update);
      return () => window.removeEventListener(BUSY_EVENT, update);
    }, [hostId]);
    return busy;
  }
  function initialize() {
    ensureStyles();
    initializeSkills(); initializeButtons(); initializeSwitch(); initializeDropdown(); initializeScroll();
    initializeSkillContents(); initializeDetailContent(); initializeSkillMarkdown(); initializeCardTile(); initializeSkillIcon();
  }
  function useInventory(hostId) {
    const api = globalThis.electronBridge?.reaSkills;
    const [state, setState] = React.useState({ data: null, error: "" });
    const mounted = React.useRef(false), reads = React.useRef(0);
    const refresh = React.useCallback(async () => {
      const ticket = ++reads.current;
      try {
        if (!api?.list) throw Error("技能工作台尚未加载");
        const data = await api.list({ hostId }); if (mounted.current && reads.current === ticket) setState({ data, error: "" }); return data;
      } catch (error) { if (mounted.current && reads.current === ticket) setState(previous => ({ ...previous, error: error.message ?? "无法读取技能" })); return null; }
    }, [api, hostId]);
    React.useEffect(() => {
      mounted.current = true; void refresh();
      const update = event => {
        const detail = event?.detail;
        if (detail?.hostId != null && detail.hostId !== hostId) return;
        if (detail?.inventory) { reads.current++; setState({ data: detail.inventory, error: "" }); }
        else if (detail?.error) { reads.current++; setState(previous => ({ ...previous, error: detail.error })); }
        else void refresh();
      };
      window.addEventListener(UPDATE_EVENT, update);
      return () => { mounted.current = false; reads.current++; window.removeEventListener(UPDATE_EVENT, update); };
    }, [refresh]);
    return { ...state, api, refresh };
  }
  function Page({ hostId = "local", location: suppliedLocation, navigate: suppliedNavigate, onUseSkill }) {
    initialize();
    const currentLocation = useLocation(), currentNavigate = useNavigate(), location = suppliedLocation ?? currentLocation, navigate = suppliedNavigate ?? currentNavigate;
    const scope = useOriginalScope(appScope), installed = useInstalledSkills(void 0, hostId, { enabled: hostId === "local" });
    const inventory = useInventory(hostId), selected = selection(location);
    const [detail, setDetail] = React.useState(null), [detailError, setDetailError] = React.useState(""), [busy, setBusy] = React.useState(null), [error, setError] = React.useState("");
    const [actualSnapshot, setActualSnapshot] = React.useState(null), [readNonce, setReadNonce] = React.useState(0);
    const sharedBusy = useWorkbenchBusy(hostId), controlsBusy = busy != null || sharedBusy != null;
    const activeRead = React.useRef(0);
    React.useEffect(() => { setActualSnapshot(null); }, [installed.skills]);
    React.useEffect(() => {
      const update = event => {
        if (event?.detail?.hostId !== hostId || event.detail.reason !== "refresh" || !Array.isArray(event.detail.skills)) return;
        setActualSnapshot(event.detail.skills); setReadNonce(value => value + 1);
      };
      window.addEventListener(UPDATE_EVENT, update);
      return () => window.removeEventListener(UPDATE_EVENT, update);
    }, [hostId]);
    const skills = inventory.data?.skills ?? [], actualSkills = actualSnapshot ?? installed.skills ?? [];
    const visible = skills.filter(skill => (!selected.category || skill.category === selected.category)
      && `${skill.displayName} ${skill.name} ${skill.description}`.toLowerCase().includes(selected.search.toLowerCase()));
    const current = skills.find(skill => skill.id === selected.id) ?? null;
    const native = current ? nativeSkill(current, actualSkills) : null;
    const enabled = native?.enabled === true;
    const nativeReady = hostId === "local" && !installed.isLoading && !installed.isError;
    const go = values => navigate(destination(location, values), { state: { ...location.state, chatnpdOriginalDirectory: false, initialHostId: hostId } });
    React.useEffect(() => {
      const token = ++activeRead.current;
      setDetail(null); setDetailError("");
      if (!selected.id || !inventory.api?.read) return;
      void inventory.api.read({ id: selected.id, hostId }).then(value => { if (activeRead.current === token) setDetail(value); })
        .catch(failure => { if (activeRead.current === token) setDetailError(failure.message ?? "技能说明无法读取"); });
      return () => { activeRead.current++; };
    }, [selected.id, current?.revision, inventory.api, hostId, readNonce]);
    async function toggle(skill, value) {
      if (busy || !nativeReady) return;
      const operation = beginOperation(hostId, "toggle"); if (!operation) return;
      setBusy(skill.id); setError("");
      try {
        const prepared = await inventory.api.prepareToggle({ id: skill.id, enabled: value, hostId });
        const rpc = originalSkillRpc(scope, hostId);
        let before = actualSkills;
        if (prepared.needsReload) { const fresh = await rpc.sendRequest("skills/list", { forceReload: true }); before = fresh.data.flatMap(entry => entry.skills ?? []); }
        const found = before.find(item => normalizedPath(item.path) === normalizedPath(prepared.path));
        const request = found?.name?.includes(":") ? { name: found.name, enabled: value } : { path: prepared.path, enabled: value };
        await rpc.sendRequest("skills/config/write", request);
        const response = await rpc.sendRequest("skills/list", { forceReload: true });
        const after = response.data.flatMap(entry => entry.skills ?? []);
        const actual = after.find(item => normalizedPath(item.path) === normalizedPath(prepared.path) || request.name && item.name === request.name);
        if (!actual || actual.enabled !== value) throw Error("Agent 技能状态尚未确认，请刷新后查看");
        setActualSnapshot(after);
        // The original hook owns its query client and refresh scope. The
        // confirmed response above supplies this page's immediate true state.
        if (typeof installed.forceReload === "function") Promise.resolve(installed.forceReload()).catch(() => {});
        await inventory.refresh(); window.dispatchEvent(new CustomEvent(UPDATE_EVENT));
      } catch (failure) { setError(String(failure?.message ?? "").replace(/^Error invoking remote method '[^']+': (?:\w*Error: )?/, "") || "技能状态保存失败"); }
      finally { setBusy(null); endOperation(hostId, operation); }
    }
    async function changeCategory(category) {
      if (!current || busy) return;
      const operation = beginOperation(hostId, "category"); if (!operation) return;
      setBusy(current.id); setError("");
      try { await inventory.api.setCategory({ id: current.id, category, hostId }); await inventory.refresh(); window.dispatchEvent(new CustomEvent(UPDATE_EVENT)); go({ skill: current.id, category, search: selected.search }); }
      catch (failure) { setError(String(failure?.message ?? "").replace(/^Error invoking remote method '[^']+': (?:\w*Error: )?/, "") || "分类保存失败"); }
      finally { setBusy(null); endOperation(hostId, operation); }
    }
    const categoryMenu = current ? h(OriginalDropdown, { align: "end", contentWidth: "icon", triggerButton: h(OriginalButton, { color: "ghost", size: "toolbar", children: current.categoryName }) },
      (inventory.data?.categories ?? []).map(category => h(OriginalMenu.Item, { key: category.id, disabled: controlsBusy, onSelect: () => void changeCategory(category.id) }, category.name))) : null;
    const detailBody = current ? h("div", { className: "rea-skills-workbench-detail bg-surface-elevated-secondary rounded-3xl" },
      h("div", { className: "rea-skills-workbench-detail-actions" }, categoryMenu,
        h(OriginalSwitch, { checked: enabled, disabled: !nativeReady || controlsBusy, ariaLabel: enabled ? "停用技能" : "启用技能", onChange: value => void toggle(current, value) })),
      h(OriginalDetailContent, { icon: h(OriginalSkillIcon, { skill: native ?? current }), title: h(OriginalSkillTitle, { kind: "Skill", title: current.displayName }), description: current.description,
        footer: h("div", { className: "flex items-center justify-between gap-3 text-sm text-secondary" },
          h("span", { role: "status" }, nativeReady ? enabled ? "已启用，Agent 可按任务调用" : "未启用" : "Agent 技能目录尚未就绪"),
          onUseSkill && enabled ? h(OriginalButton, { color: "secondary", size: "compact", onClick: () => onUseSkill(current), children: "立即试用" }) : null),
        children: h(React.Fragment, null,
          current.dependency ? h("p", { className: "mb-4 text-sm text-secondary" }, current.dependency) : null,
          error ? h("p", { role: "alert", className: "mb-4 text-sm text-danger" }, error) : null,
          h(OriginalSkillMarkdown, { markdown: detail?.markdown, isError: Boolean(detailError), isFetching: !detail && !detailError, refetch: () => setReadNonce(value => value + 1), shouldBlockExternalEgress: false, omitTitle: true })) }))
      : selected.category || selected.search ? h("div", { className: "rea-skills-workbench-list" },
        h("h1", { className: "heading-lg" }, inventory.data?.categories.find(category => category.id === selected.category)?.name ?? "搜索技能"),
        error ? h("p", { role: "alert", className: "text-sm text-danger" }, error) : null,
        h(OriginalScroll, { className: "relative min-h-0 flex-1 overflow-hidden", scrollClassName: "h-full min-h-0 overflow-y-auto", fade: "mask" },
          h("div", { className: "flex flex-col gap-2" }, visible.map(skill => {
            const matching = nativeSkill(skill, actualSkills);
            return h(OriginalCardTile, { key: skill.id, icon: h(OriginalSkillIcon, { skill: matching ?? skill }), title: skill.displayName, description: skill.description,
              descriptionClassName: "line-clamp-2", presentation: "directory-row", className: "bg-surface-secondary", actionsPlacement: "center",
              actions: h(OriginalSwitch, { checked: matching?.enabled === true, disabled: !nativeReady || controlsBusy, ariaLabel: `启用 ${skill.displayName}`, onClick: event => event.stopPropagation(), onChange: value => void toggle(skill, value) }),
              onClick: () => go({ category: selected.category || skill.category, skill: skill.id, search: selected.search }) });
          }), inventory.data && !visible.length ? h("p", { role: "status", className: "text-secondary" }, "没有匹配的技能") : null)))
      : h("div", { className: "rea-skills-workbench-empty" }, h("h1", { className: "heading-lg" }, "选择一个技能"), h("p", { className: "text-secondary" }, "从左侧选择分类，或展开分类查看技能与使用说明。"));
    return h("section", { className: "rea-skills-workbench", "aria-label": "技能工作台" },
      inventory.error ? h("p", { role: "alert", className: "text-danger" }, inventory.error) : null,
      selected.id && !current && inventory.data ? h("p", { role: "status", className: "text-secondary" }, "这个技能已移动或无法读取，请重新选择。") : detailBody);
  }

  function Sidebar({ hostId = "local", sidebarTriggerState = "app-shell", layout, icons, location: suppliedLocation, navigate: suppliedNavigate }) {
    initialize();
    const currentLocation = useLocation(), currentNavigate = useNavigate(), location = suppliedLocation ?? currentLocation, navigate = suppliedNavigate ?? currentNavigate;
    const { Shell, Header, Title, HeaderControls, HeaderButton, Section, Row, Body, SidebarToggle, Search, Icon } = layout;
    const inventory = useInventory(hostId), selected = selection(location), [expanded, setExpanded] = React.useState(() => new Set(selected.category ? [selected.category] : []));
    const installed = useInstalledSkills(void 0, hostId, { enabled: hostId === "local" }), busy = useWorkbenchBusy(hostId);
    const [searchOpen, setSearchOpen] = React.useState(Boolean(selected.search));
    async function refreshSkills() {
      if (hostId !== "local") return;
      const operation = beginOperation(hostId, "refresh"); if (!operation) return;
      try {
        if (!inventory.api?.list || typeof installed.forceReload !== "function") throw Error("技能刷新入口尚未加载");
        const data = await inventory.api.list({ hostId });
        if (!Array.isArray(data?.skills) || !Array.isArray(data?.categories)) throw Error("本机技能目录尚未完整返回，请重试刷新");
        // The original forceReload reads skills/list and commits its exact
        // response into the existing query client, then returns the skills.
        const skills = await installed.forceReload();
        if (!Array.isArray(skills)) throw Error("Agent 技能目录尚未完整返回，请重试刷新");
        window.dispatchEvent(new CustomEvent(UPDATE_EVENT, { detail: { hostId, reason: "refresh", inventory: data, skills } }));
      } catch (failure) {
        window.dispatchEvent(new CustomEvent(UPDATE_EVENT, { detail: { hostId, error: failure.message ?? "技能刷新失败，请重试" } }));
      } finally { endOperation(hostId, operation); }
    }
    const go = (values, options = {}) => navigate(destination(location, values), { ...options, state: { ...location.state, initialHostId: hostId, chatnpdOriginalDirectory: false } });
    const row = (id, label, values, active, extra = {}) => h(Row, { key: id, label, iconAssetSource: icons.skills, isActive: active,
      to: destination(location, values), state: { ...location.state, initialHostId: hostId, chatnpdOriginalDirectory: false }, ...extra });
    const header = h(React.Fragment, null, h(Header, null, h(Title, null, "技能"), h(HeaderControls, null,
      h(HeaderButton, { uniform: true, disabled: busy != null || hostId !== "local" || installed.isLoading, "aria-label": "刷新技能", "aria-busy": busy === "refresh", title: busy === "refresh" ? "正在刷新技能…" : "刷新技能", onClick: () => void refreshSkills() }, h(OriginalRefreshIcon, { className: "icon-sm text-secondary" })),
      h(HeaderButton, { uniform: true, active: searchOpen, "aria-label": "搜索技能", onClick: () => setSearchOpen(value => !value) }, h(Icon, { icon: icons.search.assets })),
      h(SidebarToggle, { sidebarTriggerState }))), searchOpen ? h(Search, { label: "搜索技能", placeholder: "搜索技能", searchQuery: selected.search, variant: "sidebar-header",
        onSearchQueryChange: search => go({ category: selected.category, skill: selected.id, search }, { replace: true }) }) : null);
    return h("div", { className: "flex min-h-0 flex-1 flex-col select-none", "data-chatnpd-skills-workbench-sidebar": true }, h(Shell, { className: "mb-(--sidebar-footer-height)", header },
      h(Body, null, h(Section, null, (inventory.data?.categories ?? []).filter(category => category.count > 0).map(category => {
        const open = expanded.has(category.id), skills = inventory.data.skills.filter(skill => skill.category === category.id
          && `${skill.displayName} ${skill.description}`.toLowerCase().includes(selected.search.toLowerCase()));
        return h(React.Fragment, { key: category.id }, row(category.id, `${category.name} · ${category.count}`, { category: category.id, search: selected.search }, selected.category === category.id && !selected.id,
          { interactiveTrailing: h(HeaderButton, { uniform: true, "aria-label": `${open ? "收起" : "展开"}${category.name}`, "aria-expanded": open,
              onClick: event => { event.preventDefault(); event.stopPropagation(); setExpanded(value => { const next = new Set(value); next.has(category.id) ? next.delete(category.id) : next.add(category.id); return next; }); } }, h(OriginalChevron, { className: open ? "icon-sm rotate-90 text-tertiary" : "icon-sm text-tertiary" })) }),
          open ? h("div", { className: "ps-5" }, skills.map(skill => row(skill.id, skill.displayName, { category: category.id, skill: skill.id, search: selected.search }, selected.id === skill.id))) : null);
      })), inventory.error ? h(Row, { label: inventory.error, interactive: false }) : inventory.data == null ? h(Row, { label: "正在读取技能…", interactive: false }) : null)));
  }
  return { Page, Sidebar };
}
