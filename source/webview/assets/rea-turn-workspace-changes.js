// 26.1103 turn-end "Edited files" card (module 34052 `tf`/`tx`/`tp`), rebuilt from the
// 26.1021 original resource-card primitives already shipped in app-initial. Clicking it opens
// the existing Changes (review) side-panel tab through the original runtime opener.
import { C2t as ResourceCard, w2t as ResourceCardButton, A2t as ResourceCardRow,
  O2t as ResourceCardIcon, k2t as ResourceCardChip, j2t as initializeResourceCard,
  CQn as RouteScope, AQn as initializeRouteScope } from "./app-initial-feb30b196d11.js";
import { oV as AssetIcon, sV as initializeAssetIcon, Hd as squarePlusMinusAsset,
  Vd as initializeSquarePlusMinusAsset, okt as FormattedMessage, dkt as useIntl,
  rCt as useScope, XVt as reactRuntime, YNt as jsxRuntime } from "./app-shared-2cae01273bae.js";

const WORKSPACE_FUNCTION_TOOLS = new Set(["exec", "exec_command", "shell", "shell_command", "apply_patch", "write_stdin"]);

function isWorkspaceFunctionTool(namespace, name) {
  return (namespace == null || namespace === "functions") && WORKSPACE_FUNCTION_TOOLS.has(name);
}

// Same predicate as the original `tx`: the turn ran a tool that can change workspace files.
export function isWorkspaceChangingItem(item) {
  switch (item?.type) {
    case "fileChange": return item.status !== "declined" && (item.changes?.length ?? 0) > 0;
    case "commandExecution":
      return item.status !== "declined" && (!Array.isArray(item.commandActions) || item.commandActions.length === 0 || item.commandActions.some((action) => action?.type === "unknown"));
    case "functionCallOutput": return isWorkspaceFunctionTool(item.namespace, item.name);
    case "dynamicToolCall": return isWorkspaceFunctionTool(item.namespace, item.tool);
    case "mcpToolCall": return item.readOnlyHint !== true && isWorkspaceFunctionTool(item.server, item.tool);
    default: return false;
  }
}

// Original `tp` gating for local threads: completed turn, transcript extras shown, a workspace
// tool ran, and Git review mode is "full" (ChatNPD has no reviewMode gate, so it is always full).
export function shouldShowTurnWorkspaceChanges({ items, isTurnInProgress, includeTranscriptTurnExtras = true, reviewMode = "full" }) {
  if (isTurnInProgress || !includeTranscriptTurnExtras || reviewMode !== "full") return false;
  return Array.isArray(items) && items.some(isWorkspaceChangingItem);
}

let initialized = false;
function initialize() {
  if (initialized) return;
  initializeResourceCard(); initializeRouteScope(); initializeAssetIcon(); initializeSquarePlusMinusAsset();
  initialized = true;
}

export function TurnWorkspaceChangesCard() {
  initialize();
  const React = reactRuntime(), J = jsxRuntime();
  const scope = useScope(RouteScope);
  const intl = useIntl();
  const label = intl.formatMessage({ id: "codex.turn.viewChanges", defaultMessage: "View changes", description: "Chip that opens the Changes tab for this Codex thread" });
  const onClick = React.useCallback(() => {
    void import("./runtime-c36c5ae0abe2.js").then(({ openThreadReviewSidePanelTab }) => openThreadReviewSidePanelTab(scope));
  }, [scope]);
  const icon = J.jsx(ResourceCardIcon, { children: J.jsx(AssetIcon, { asset: squarePlusMinusAsset, "aria-hidden": true }) });
  const title = J.jsx(FormattedMessage, { id: "codex.turn.workspaceChanges.title", defaultMessage: "Edited files", description: "Short title of a card beneath a Codex response that links to edits in the thread’s workspace files." });
  return J.jsx(ResourceCard, { className: "group/resource-card", children: J.jsx(ResourceCardButton, { "aria-label": label, onClick,
    children: J.jsx(ResourceCardRow, { icon, title, trailing: J.jsx(ResourceCardChip, { label }) }) }) });
}
