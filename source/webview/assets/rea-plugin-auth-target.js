import { $xt as initializeBundledRegistry, eSt as isHiddenMcpServer } from "./app-shared-2cae01273bae.js";

// These records come from the local runtime catalogue. Authorization stays in
// the original MCP section; this adapter only selects its existing service row.
const validName = value => typeof value === "string" && value.length > 0 && value.length <= 200 && !/[\0\r\n]/.test(value);

export function isRuntimeMcpAuthorizationTarget(item) {
  if (!item || item.kind !== "mcp" || item.source !== "runtime" || item.readOnly !== true || item.configured !== false
      || item.canEdit !== false || item.canToggle !== false || !/^runtime-mcp:[a-f0-9]{32}$/.test(item.id)
      || !validName(item.name) || item.serverName !== item.name || item.authenticationRequired !== true
      || item.runtimeStatus !== "authentication-required") return false;
  initializeBundledRegistry();
  return !isHiddenMcpServer(item.name);
}

export function mcpAuthorizationDestination(current, expected = current) {
  if (!current || current.id !== expected?.id || current.name !== expected?.name || current.serverName !== expected?.serverName)
    throw Error("工具连接已变化。请刷新工具目录后重新打开。");
  if (!isRuntimeMcpAuthorizationTarget(current)) return null;
  return { to: `/settings/mcp-settings?auth=${encodeURIComponent(current.serverName)}`,
    state: { chatnpdMcpFromPlugins: true, initialHostId: "local" } };
}
