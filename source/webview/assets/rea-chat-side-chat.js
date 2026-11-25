// 侧边聊天 for ordinary Chat. The original answer-selection overlay offers
// "在侧边聊天中提问" (selectedTextOverlay.askInSideChat) and opens the side
// chat as a full local conversation in the right panel. Ordinary Chat has no
// account backend, so the side chat is a temporary local chat linked to its
// parent (sideChatParentId): it starts with the parent's model and reasoning,
// stays out of history, search and the sidebar, is deleted when closed, and is
// dropped on the next app start (original empty state: "侧边聊天是临时聊天，
// 关闭应用后会消失。").
//
// The panel body is the same ChatSurface as the main Chat (Surface prop, side
// mode): message rendering, inline visualizations, content references, files,
// images, tools, slash commands, model menu, stop, regenerate and copy are the
// main Chat's own. The backend sends the parent history as reference context
// (rea-chat-side-chat.cjs). This module only owns the panel, creation and close.
import { T6 as Button, tkt as initializeButton, D6 as initializeButtonStyles, TN as DialogFooter } from "./app-shared-2cae01273bae.js";
import { t as DialogShell, n as initializeDialogShell } from "./dialog-shell-54895648cec3.js";

const sleep = ms => new Promise(resolve => setTimeout(resolve, ms));
const streaming = thread => thread?.messages?.findLast?.(message => message.role === "assistant" && message.status === "streaming") ?? null;

export function ChatSideChat({ React, jsx, jsxs, ui, Surface, navigate, parentId, incoming, onClosed }) {
  const api = globalThis.electronBridge?.reaChat;
  const [threadId, setThreadId] = React.useState(null);
  const [error, setError] = React.useState("");
  const [confirming, setConfirming] = React.useState(false);
  const [closing, setClosing] = React.useState(false);
  const creating = React.useRef(null), discarded = React.useRef(false);
  // Stop a running reply, wait until it settles, then delete the side chat.
  const discard = async () => {
    if (discarded.current) return; discarded.current = true;
    const created = await creating.current?.catch(() => null); if (!created) return;
    for (let attempt = 0; attempt < 40; attempt++) {
      const current = await api.read(created.id).catch(() => null);
      if (!current) return;
      const running = streaming(current);
      if (!running) { try { await api.deleteChat({ id: created.id }); return; } catch {} }
      else if (running.requestId) await api.stop({ id: created.id, requestId: running.requestId }).catch(() => {});
      await sleep(250);
    }
  };
  React.useEffect(() => {
    let mounted = true;
    creating.current ??= api.create({ temporary: true, sideChatParentId: parentId });
    creating.current.then(value => { if (mounted) setThreadId(value.id); }, cause => { if (mounted) setError(cause?.message || "未成功发起新的侧边聊天"); });
    // Leaving the parent chat closes its side chat like the original tab.
    return () => { mounted = false; void discard(); };
  }, []);
  const close = async confirmed => {
    if (closing) return;
    if (!confirmed && threadId) {
      const current = await api.read(threadId).catch(() => null);
      if (current?.messages?.length) { setConfirming(true); return; }
    }
    setConfirming(false); setClosing(true);
    await discard();
    onClosed?.();
  };
  initializeButton(); initializeButtonStyles(); initializeDialogShell();
  const session = React.useMemo(() => threadId ? { version: 1, kind: "chat", id: threadId, entryId: `side:${threadId}` } : null, [threadId]);
  const body = session ? jsx(Surface, { React, jsx, jsxs, toggle: null, navigate, session, side: { threadId, incoming } }, threadId)
    : error ? jsx("p", { role: "alert", className: "rea-chat-modes-error px-4", children: error })
    : jsx("p", { role: "status", className: "px-4 py-3 text-sm text-secondary", children: "正在发起侧边聊天…" });
  return [
    jsx(ui.SourcesPanelHost, { key: "panel", open: true, title: "侧边聊天", closeLabel: "关闭侧边聊天", width: 560, onClose: () => void close(false), children: body }),
    confirming ? jsx(DialogShell, { key: "confirm", title: "关闭侧边聊天？", size: "compact", isDismissalDisabled: closing,
      onClose: () => { if (!closing) setConfirming(false); }, onSubmit: () => void close(true),
      footer: jsx(DialogFooter, { expandSingleButton: false, children: [
        jsx(Button, { key: "cancel", color: "ghost", type: "button", disabled: closing, onClick: () => setConfirming(false), children: "取消" }),
        jsx(Button, { key: "ok", type: "submit", loading: closing, disabled: closing, "data-chatnpd-side-chat-close-confirm": true, children: "关闭侧边聊天" }),
      ] }),
      children: jsx("p", { className: "text-sm text-secondary", children: "这个侧边聊天将被删除，且无法恢复。你确定吗？" }) }) : null,
  ];
}
