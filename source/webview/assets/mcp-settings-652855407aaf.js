import { n as lazyInitialize } from "./rolldown-runtime-2d059c5e81f4.js";
import { YNt as jsxRuntime, XVt as reactRuntime, okt as Message,
  GSt as useLocation, qSt as useNavigate, tkt as initializeRouter } from "./app-shared-2cae01273bae.js";
import { r as initializeLayout, t as SettingsContentLayout } from "./settings-content-layout-5b11fcf439d5.js";
import { i as initializeSettings, r as SettingsTitle } from "./settings-shared-6738dbf8b0ed.js";
import { n as initializePlugins,
  initializeReaMcpSection, ReaMcpSection } from "./plugins-settings-762b0cdf70d3.js";
import { FL as useMcpHost } from "./app-primary-7d7313419f84.js";

const names = { dingtalk: "钉钉", wecom: "企业微信" };

function McpSettings() {
  const React = reactRuntime(), jsx = jsxRuntime(), location = useLocation(), navigate = useNavigate();
  const params = new URLSearchParams(location.search);
  const candidate = params.get("preset");
  const preset = Object.hasOwn(names, candidate) ? candidate : null;
  const server = params.get("server");
  const selectedKey = !preset && typeof server === "string" && server.length > 0 && server.length <= 200 && !/[\0\r\n]/.test(server) ? server : null;
  const auth = params.get("auth");
  const authorizationName = !preset && !selectedKey && typeof auth === "string" && auth.length > 0 && auth.length <= 200 && !/[\0\r\n]/.test(auth) ? auth : null;
  const { selectedHostId } = useMcpHost();
  const hostId = selectedHostId ?? "local";
  const fromPlugins = location.state?.chatnpdMcpFromPlugins === true;
  const [prepared, setPrepared] = React.useState(null), [error, setError] = React.useState("");
  React.useEffect(() => {
    let active = true;
    setPrepared(null); setError("");
    if (preset) (async () => {
      try {
        const api = globalThis.electronBridge?.reaCapabilities;
        if (typeof api?.mcpSpec !== "function") throw Error("MCP 预设尚未加载，请稍后重试。");
        const spec = await api.mcpSpec(preset);
        if (!active) return;
        if (spec?.id !== `chatnpd-${preset}` || typeof spec.command !== "string" || !spec.command.startsWith("/") || !Array.isArray(spec.args) || !spec.env)
          throw Error("MCP 预设资源无效，已有连接保持。");
        // Only the original transport record is saved, never catalogue/status metadata.
        setPrepared({ preset, label: spec.id, config: { command: spec.command, args: spec.args, env: spec.env, enabled: false } });
      } catch (failure) { if (active) setError(String(failure.message || "无法准备 MCP 配置。").replace(/^Error invoking remote method '[^']+': (?:Error: )?/, "")); }
    })();
    return () => { active = false; };
  }, [preset]);
  const close = React.useCallback(() => {
    globalThis.dispatchEvent(new Event("chatnpd-plugins-changed"));
    navigate(fromPlugins ? "/plugins?section=mcp" : "/settings/mcp-settings", { replace: true });
  }, [fromPlugins, navigate]);
  const creation = React.useMemo(() => selectedKey ? { isAdding: false, selectedKey, onClose: close } : preset && prepared?.preset === preset ? {
    isAdding: true, initialConfig: prepared.config, initialName: prepared.label, onClose: close,
  } : undefined, [preset, prepared, selectedKey, close]);
  return jsx.jsx(SettingsContentLayout, {
    title: jsx.jsx(SettingsTitle, { slug: "mcp-settings" }),
    subtitle: jsx.jsx(Message, { id: "settings.section.mcp-settings.subtitle", defaultMessage: "Connect external tools and data sources", description: "Subtitle for MCP settings section" }),
    children: preset ? error ? jsx.jsx("p", { role: "alert", className: "text-sm text-danger", children: error })
      : !creation ? jsx.jsx("p", { role: "status", className: "text-sm text-secondary", children: "正在准备连接配置…" })
      : jsx.jsxs(React.Fragment, { children: [
        jsx.jsx("p", { className: "mb-4 text-sm text-secondary", children: `${names[preset]}企业应用连接默认停用。填写应用凭据与 Agent ID 后保存，再在插件页开启；可用权限由平台授权决定。` }),
        jsx.jsx(ReaMcpSection, { creation, hostId: "local", cwd: null, searchQuery: "", useActiveWorkspaceRoot: false }, preset),
      ] }) : jsx.jsx(ReaMcpSection, { creation, hostId: selectedKey || authorizationName ? "local" : hostId, cwd: null, searchQuery: authorizationName ?? "", useActiveWorkspaceRoot: !selectedKey && !authorizationName && hostId === "local" }, selectedKey ?? authorizationName ?? hostId),
  });
}
const initialize = lazyInitialize(() => { initializeRouter(); initializeLayout(); initializeSettings(); initializePlugins(); initializeReaMcpSection(); });
initialize();
export { McpSettings };
