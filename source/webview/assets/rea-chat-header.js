import { LT as ThreadTitle, RT as initializeTitle, d3 as AppShell, f3 as initializeAppShell } from "./app-primary-7d7313419f84.js";
import { t as ConversationToolbar, r as initializeToolbar } from "./header-145c8ba08c03.js";
import { GN as Menu, UN as Dropdown, XN as initializeMenu,
  T6 as Button, tkt as initializeButton, D6 as initializeButtonStyles } from "./app-shared-2cae01273bae.js";
import MoreIcon from "./more-horizontal-CbAsBQAd-b8a8c4acc9fa.js";
import { chatMarkdown } from "./rea-chat-commands.js";

export function ChatHeader({ React, jsx, jsxs, thread, disabled, onRename, onPin, onArchive, onRestore, onFind, onDelete, onError, isCurrent }) {
  const [open, setOpen] = React.useState(false), [saving, setSaving] = React.useState(false);
  const pending = React.useRef(false), titleRef = React.useRef(null), afterClose = React.useRef(null);
  React.useEffect(() => { if (disabled) setOpen(false); }, [disabled]);
  if (!thread?.messages?.length) return null;
  initializeTitle(); initializeToolbar(); initializeMenu(); initializeButton(); initializeButtonStyles(); initializeAppShell();
  const locked = disabled || saving;
  const invoke = async callback => {
    if (locked || pending.current || !isCurrent()) return;
    pending.current = true; setSaving(true);
    try { await callback(); }
    catch (error) { if (isCurrent()) onError(error.message || "聊天操作未完成，原记录保留"); }
    finally { pending.current = false; setSaving(false); }
  };
  const beginRename = () => {
    if (!locked && isCurrent()) titleRef.current?.querySelector("button")?.click();
  };
  const item = (key, label, callback, saves = true) => jsx(Menu.Item, { disabled: locked, onSelect: () => {
    if (!callback || locked || pending.current || !isCurrent()) return;
    if (!saves) afterClose.current = callback;
    setOpen(false);
    if (saves) void invoke(callback);
  }, children: label }, key);
  const menu = jsx(Dropdown, { open, onOpenChange: next => { if (!locked) setOpen(next); }, side: "bottom", align: "end",
    onCloseAutoFocus: event => {
      const callback = afterClose.current; afterClose.current = null;
      if (!callback) return;
      event.preventDefault();
      requestAnimationFrame(() => { if (!locked && isCurrent()) callback(); });
    },
    triggerButton: jsx(Button, { color: "ghost", size: "icon", disabled: locked, "aria-label": "当前聊天操作", children: jsx(MoreIcon, {}) }),
    children: [
      !thread.archived ? item("rename", "重命名", beginRename, false) : null,
      !thread.archived && thread.temporary !== true ? item("pin", thread.pinned ? "取消置顶" : "置顶聊天", () => onPin(!thread.pinned)) : null,
      item("find", "在聊天中查找", onFind, false),
      item("markdown", "复制为 Markdown", () => navigator.clipboard.writeText(chatMarkdown(thread))),
      jsx(Menu.Separator, {}, "archive-separator"),
      thread.archived ? item("restore", "恢复聊天", onRestore) : thread.temporary === true ? null : item("archive", "归档", onArchive),
      onDelete ? jsx(Menu.Item, { disabled: locked, className: "text-danger", onSelect: () => { if (locked || !isCurrent()) return; afterClose.current = onDelete; setOpen(false); }, children: "删除" }, "delete") : null,
    ] });
  // Match the original conversation page: the toolbar belongs to the shell's
  // titlebar slot, not an extra row above the transcript.
  return jsx(AppShell.Header, { desktopPlacement: "titlebar", divider: false,
    children: jsx("div", { className: "min-w-0 w-full", "data-chatnpd-conversation-header": true,
    children: jsx(ConversationToolbar, { isTemporaryChat: false, isCloudTask: false,
      start: jsx("span", { ref: titleRef, className: "flex min-w-0 items-center gap-1", inert: saving || undefined,
        children: jsx(ThreadTitle, { key: thread.id, className: "max-w-[320px]", title: thread.title,
          titleValue: thread.title, onRename: thread.archived || locked ? undefined : title => void invoke(() => onRename(title)) }) }),
      trailing: menu,
    }) }) });
}
