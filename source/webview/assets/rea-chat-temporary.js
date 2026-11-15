// 临时聊天 (original chatgptConversations.temporaryChat, ⌘⇧N "新建临时聊天").
// A temporary chat is a local thread flagged temporary: kept out of history,
// search and the sidebar, dropped on the next app start, and answered without
// saved memories or custom instructions. "保存聊天" turns it into a regular chat.
import { oV as Icon, Fd as temporaryAsset, Ld as temporaryOffAsset, NB as Tooltip, T6 as Button, tkt as initializeButton, D6 as initializeButtonStyles,
  TN as DialogFooter, AN as initializeDialogBody, XVt as reactRuntime, YNt as jsxRuntime } from "./app-shared-2cae01273bae.js";
import { t as DialogShell, n as initializeDialogShell } from "./dialog-shell-54895648cec3.js";
import { bpn as useOriginalCommand } from "./app-initial-feb30b196d11.js";
import { openLocalChat, prepareLocalNewChat, currentMode, selectMode } from "./rea-chat-navigation.js";

export async function startTemporaryChat() {
  const api = globalThis.electronBridge?.reaChat; if (!api) return false;
  if (currentMode() !== "chat") await selectMode("chat");
  const thread = await api.create({ temporary: true });
  return openLocalChat(thread.id, undefined, { fresh: true });
}
// Original ⌘⇧N handler (command "temporaryChat").
export function useTemporaryChatCommand({ enabled, onError }) {
  useOriginalCommand("temporaryChat", () => { void startTemporaryChat().catch(error => onError?.(error?.message || "无法新建临时聊天")); }, { enabled });
}

// Header indicator (original Kdi isIndicator): icon + "临时聊天", tooltip
// "这不会出现在你的聊天历史记录中"; plus the save button.
export function TemporaryChatHeader({ thread, disabled, onSaved }) {
  const React = reactRuntime(), J = jsxRuntime(), h = J.jsx, hs = J.jsxs;
  const [saving, setSaving] = React.useState(false);
  if (thread?.temporary !== true) return null;
  initializeButton(); initializeButtonStyles();
  const indicator = h(Tooltip, { tooltipContent: hs("div", { className: "flex max-w-64 flex-col gap-1 text-start", children: [
      h("div", { children: "临时聊天" }), h("div", { className: "text-xs text-codex-description", children: "这不会出现在你的聊天历史记录中" })] }),
    children: hs("div", { className: "flex items-center gap-1.5 text-sm select-none", "data-chatnpd-temporary-indicator": true, children: [
      h(Icon, { className: "shrink-0", "aria-hidden": false, asset: temporaryAsset }), "临时聊天"] }) });
  return hs("div", { className: "flex items-center gap-2", children: [indicator,
    thread.messages?.length ? h(Button, { color: "secondary", size: "toolbar", disabled: disabled || saving, "data-chatnpd-temporary-save": true,
      onClick: () => setSaving(true), children: "保存聊天" }) : null,
    saving ? h(SaveTemporaryDialog, { thread, onClose: () => setSaving(false), onSaved }) : null] });
}
function SaveTemporaryDialog({ thread, onClose, onSaved }) {
  const React = reactRuntime(), J = jsxRuntime(), h = J.jsx, hs = J.jsxs;
  const [busy, setBusy] = React.useState(false), [error, setError] = React.useState("");
  initializeDialogShell(); initializeButton(); initializeButtonStyles(); initializeDialogBody();
  const confirm = async () => {
    if (busy) return; setBusy(true); setError("");
    try { const saved = await globalThis.electronBridge.reaChat.saveTemporary({ id: thread.id }); await onSaved?.(saved); onClose(); }
    catch { setError("无法保存此聊天。请重试。"); setBusy(false); }
  };
  return h(DialogShell, { title: "要保存聊天吗？", size: "compact", isDismissalDisabled: busy, onClose: () => { if (!busy) onClose(); }, onSubmit: () => void confirm(),
    footer: hs(DialogFooter, { expandSingleButton: false, children: [
      h(Button, { color: "ghost", type: "button", disabled: busy, onClick: onClose, children: "取消" }),
      h(Button, { type: "submit", loading: busy, disabled: busy, "data-chatnpd-temporary-save-confirm": true, children: "保存" })] }),
    children: hs("div", { className: "flex flex-col gap-2", children: [
      h("p", { className: "text-sm text-secondary", children: "此聊天现在会加入你的历史记录，并沿用常规聊天所使用的记忆和模型训练设置。" }),
      error ? h("p", { role: "alert", className: "text-sm text-danger", children: error }) : null] }) });
}
// Header toggle on a fresh Chat home (original Kdi, not indicator): turns
// temporary chat on (opens a new temporary chat) or off (back to a new chat).
export function TemporaryChatToggle({ temporary, disabled, onError }) {
  const J = jsxRuntime(), h = J.jsx;
  initializeButton(); initializeButtonStyles();
  const label = temporary ? "关闭临时聊天" : "临时聊天";
  return h(Tooltip, { closeOnTriggerClick: true, tooltipContent: label, children: h(Button, { "aria-label": label, color: "ghostActive", size: "toolbar", uniform: true, disabled,
    "data-chatnpd-temporary-toggle": temporary ? "on" : "off",
    onClick: () => void (temporary ? prepareLocalNewChat() : startTemporaryChat()).catch(error => onError?.(error?.message || "操作未完成")),
    children: h(Icon, { className: "shrink-0", "aria-hidden": false, asset: temporary ? temporaryOffAsset : temporaryAsset }) }) });
}
