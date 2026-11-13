// "Delete chat" (original chatgptConversations.sidebar.delete / deleteDialog):
// a confirm dialog with the original copy; the main process removes the chat
// and its read-only sub-agent transcripts permanently.
import { t as DialogShell, n as initializeDialogShell } from "./dialog-shell-54895648cec3.js";
import { T6 as Button, tkt as initializeButton, D6 as initializeButtonStyles, TN as DialogFooter, AN as initializeDialogBody,
  XVt as reactRuntime, YNt as jsxRuntime } from "./app-shared-2cae01273bae.js";

export function DeleteChatDialog({ thread, onClose, onDeleted }) {
  const React = reactRuntime(), J = jsxRuntime(), h = J.jsx, hs = J.jsxs;
  const [busy, setBusy] = React.useState(false), [error, setError] = React.useState("");
  initializeDialogShell(); initializeButton(); initializeButtonStyles(); initializeDialogBody();
  const confirm = async () => {
    if (busy) return; setBusy(true); setError("");
    try { await globalThis.electronBridge.reaChat.deleteChat({ id: thread.id, expectedTitle: thread.title }); await onDeleted?.(thread.id); onClose(); }
    catch (failure) { setError(failure?.message ? `未成功删除聊天：${failure.message.replace(/^Error invoking remote method '[^']+': (Error: )?/, "")}` : "未成功删除聊天"); setBusy(false); }
  };
  return h(DialogShell, { title: "删除聊天？", size: "compact", isDismissalDisabled: busy, onClose: () => { if (!busy) onClose(); },
    footer: hs(DialogFooter, { expandSingleButton: false, children: [
      h(Button, { color: "ghost", disabled: busy, onClick: onClose, children: "取消" }),
      h(Button, { color: "danger", loading: busy, disabled: busy, onClick: () => void confirm(), "data-chatnpd-delete-confirm": true, children: "删除" }),
    ] }),
    children: hs("div", { className: "flex flex-col gap-2", children: [
      h("p", { className: "text-sm text-secondary", children: `这将永久删除“${thread.title}”。此操作无法撤销。` }),
      error ? h("p", { role: "alert", className: "text-sm text-danger", children: error }) : null,
    ] }) });
}
