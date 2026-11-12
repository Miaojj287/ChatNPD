import { s as OriginalActionShell, c as initializeActionShell } from "./mcp-plugin-logo-b90270979d33.js";
import { acquireChatMcpFormLock } from "./rea-chat-elicitation-lock.js";
import { n as draftKey } from "./request-input-draft-state-7d6f726a4421.js";

export function ChatUrlElicitation({ React, request, api, scope, isCurrent, disabled, onReply, error }) {
  initializeActionShell();
  const h = React.createElement, [opening, setOpening] = React.useState(false), [openError, setOpenError] = React.useState("");
  const sending = React.useRef(false), alive = React.useRef(true);
  React.useEffect(() => { alive.current = true; return () => { alive.current = false; }; }, []);
  const attempted = Boolean(request.openedAt) || request.interactionStatus === "open-outcome-unknown";
  async function open() {
    if (sending.current || disabled || !alive.current || !isCurrent() || attempted) return;
    const lock = acquireChatMcpFormLock(scope, request.id, "desktop-url", draftKey("local", request.threadId, request.id));
    if (!lock) return;
    sending.current = true; setOpening(true); setOpenError("");
    try {
      const decision = await api.elicitationOpenUrl({ id: request.threadId, inputId: request.id });
      if (decision?.opened !== true || decision.inputId !== request.id) {
        if (alive.current && isCurrent()) setOpenError("网页打开结果未确认，请检查浏览器；继续或取消由你明确决定。");
      }
    } catch {
      if (alive.current && isCurrent()) setOpenError("网页打开结果未确认，请检查浏览器；应用没有重复打开。");
    } finally { sending.current = false; if (alive.current) setOpening(false); lock.release(); }
  }
  async function submit() {
    if (disabled || opening || !isCurrent()) return false;
    return attempted ? onReply("accept") : open();
  }
  const description = h("div", { className: "flex min-w-0 flex-col gap-1" },
    h("div", { className: "wrap-anywhere" }, `请求来自 ${request.serverName}`),
    h("div", { className: "whitespace-pre-wrap" }, request.message),
    h("div", { className: "flex min-w-0 gap-2 text-size-chat-sm leading-5" }, h("span", { className: "shrink-0" }, "网站"),
      h("span", { className: "min-w-0 wrap-anywhere text-default" }, request.urlOrigin ?? request.urlHost)),
    h("div", { className: "text-xs text-tertiary" }, "网页中的登录或验证码由网站处理。继续会发送你同意操作的决定，完成状态等待插件通知。"));
  return h("div", { "data-chatnpd-mcp-url": request.id, className: "min-w-0" },
    h(OriginalActionShell, { title: "需要在网页完成操作", description,
      primaryActionLabel: attempted ? "继续" : "打开网页", secondaryActionLabel: "取消",
      isPrimaryActionLoading: opening || disabled, onDecline: () => !disabled && !opening && isCurrent() && onReply("cancel"),
      onPrimaryActionClick: event => { event?.preventDefault?.(); void submit(); }, onSubmit: submit }),
    error || openError ? h("p", { role: "alert", className: "px-4 pb-2 text-sm text-danger" }, error || openError) : null);
}
