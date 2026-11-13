// Original Escape-to-stop (116432 ss / 554172 KeyboardStopDialog): Escape in
// the composer stops the running reply; after 10 s of generation it first asks
// "要停止生成这条回复吗？" with 继续思考 / 停止.
import { t as DialogShell, n as initializeDialogShell } from "./dialog-shell-54895648cec3.js";
import { T6 as Button, tkt as initializeButton, D6 as initializeButtonStyles, TN as DialogFooter, AN as initializeDialogBody,
  XVt as reactRuntime, YNt as jsxRuntime } from "./app-shared-2cae01273bae.js";

const CONFIRM_AFTER_MS = 10000;
export function useChatKeyboardStop({ composerController, enabled, startedAtMs, onStop }) {
  const React = reactRuntime();
  const [asking, setAsking] = React.useState(false);
  const live = React.useRef(null); live.current = { enabled, startedAtMs, onStop };
  React.useEffect(() => { if (!enabled) setAsking(false); }, [enabled]);
  React.useEffect(() => {
    const dom = composerController?.view?.dom;
    if (!dom) return;
    const onKey = event => {
      const state = live.current, view = composerController.view;
      if (event.key !== "Escape" || !state.enabled || event.defaultPrevented || event.isComposing || view?.composing) return;
      if (dom.querySelector("[data-composer-suggestions], [role=listbox]")) return;
      event.preventDefault(); event.stopPropagation();
      if (event.repeat) return;
      const elapsed = Number.isFinite(state.startedAtMs) ? Date.now() - state.startedAtMs : null;
      if (elapsed != null && elapsed >= CONFIRM_AFTER_MS) setAsking(true); else state.onStop();
    };
    dom.addEventListener("keydown", onKey, true);
    return () => dom.removeEventListener("keydown", onKey, true);
  }, [composerController]);
  const close = () => { setAsking(false); requestAnimationFrame(() => composerController?.focus?.()); };
  return asking && enabled ? KeyboardStopDialog({ onClose: close, onStop: () => { setAsking(false); live.current.onStop(); } }) : null;
}
function KeyboardStopDialog({ onClose, onStop }) {
  const J = jsxRuntime(), h = J.jsx, hs = J.jsxs;
  initializeDialogShell(); initializeButton(); initializeButtonStyles(); initializeDialogBody();
  return h(DialogShell, { title: "要停止生成这条回复吗？", subtitle: "你可以随时再次提问或发送后续消息", size: "compact", onClose,
    onSubmit: onStop,
    footer: hs(DialogFooter, { expandSingleButton: false, children: [
      h(Button, { autoFocus: true, color: "secondary", type: "button", onClick: onClose, children: "继续思考" }),
      h(Button, { type: "submit", "data-chatnpd-keyboard-stop": true, children: "停止" }),
    ] }) });
}
