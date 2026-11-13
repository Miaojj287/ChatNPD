// Chat composer parity with the original ChatGPT composer (2026-11-12):
// - system hint chips "Web search" / "Create image" (original ini/cni + rPr icons)
// - "Add browser tabs": attach the visible text of open in-app browser pages
// - Chat slash commands registered through the original slash command hook
import { YNt as jsxRuntime, XVt as reactRuntime, T6 as Button, D6 as initializeButton,
  MN as Dialog, IN as initializeDialog, AN as initializeDialogBody, wN as DialogBody,
  EN as DialogHeader, FN as DialogTitle, TN as DialogFooter, ZN as Switch, QN as initializeSwitch } from "./app-shared-2cae01273bae.js";
import { reaOriginalSystemHintIcons as hintIcons, reaOriginalSystemHintIconsInit as initHintIcons,
  reaOriginalRegisterSlashCommand as registerSlashCommand, reaOriginalComposerControllerContext as ControllerContext,
  reaOriginalComposerControllerContextInit as initControllerContext } from "./app-initial-feb30b196d11.js";
import { reaOriginalSystemHintChips as OriginalHintChips, reaOriginalSystemHintChipsInit as initHintChips } from "./app-primary-7d7313419f84.js";
import { reaOriginalComposerSuggestions as OriginalSuggestions, reaOriginalComposerSuggestionsInit as initSuggestions } from "./composer-controls-956cbaf74bbc.js";

export const IMAGE_MODEL = /seedream|seededit|cogview|gpt-image|dall-?e|flux|wanx|wan2\.|qwen-image|kolors|imagen|hunyuan-image|jimeng/i;
const HINT_TITLES = { search: "网页搜索", picture_v2: "创建图片" };
let ready = false;
function initialize() {
  if (ready) return; ready = true;
  initializeButton(); initializeDialog(); initializeDialogBody(); initializeSwitch(); initHintIcons(); initHintChips(); initSuggestions(); initControllerContext();
}
export function systemHintCommand(hint) {
  initialize();
  return { kind: "system_hint", systemHint: hint, title: HINT_TITLES[hint], actionLabel: HINT_TITLES[hint], description: HINT_TITLES[hint], Icon: hintIcons[hint], searchAliases: [] };
}
export function imageGenerationAvailable(catalog, model) {
  return model?.supportsImageGeneration === true && model?.wireApi === "responses"
    || (catalog?.enabledModels ?? []).some(row => IMAGE_MODEL.test(String(row?.model ?? "")));
}

let HintBoundary = null;
function hintBoundary() {
  if (HintBoundary) return HintBoundary;
  HintBoundary = class extends reactRuntime().Component {
    constructor(props) { super(props); this.state = { failed: false }; }
    static getDerivedStateFromError() { return { failed: true }; }
    render() { return this.state.failed ? this.props.fallback : this.props.children; }
  };
  return HintBoundary;
}
// Original selected-tool chip after the "+" button; falls back to a plain
// ghost button with the same label if the shipped component cannot render.
export function ComposerSystemHints({ hint, onRemove }) {
  initialize(); const J = jsxRuntime(), h = J.jsx;
  if (!HINT_TITLES[hint]) return null;
  const fallback = h(Button, { color: "ghost", size: "composer", "aria-label": `移除${HINT_TITLES[hint]}`, onClick: onRemove, children: `${HINT_TITLES[hint]} ×` });
  return h(hintBoundary(), { fallback, children: h(OriginalHintChips, { commands: [systemHintCommand(hint)], canRemoveSystemHint: () => true, onRemove: () => onRemove() }) });
}

// Original composer suggestion overlay (slash command popup above the composer).
export function ChatComposerSuggestions({ composerController, commands = [], disabled = false }) {
  initialize(); const h = jsxRuntime().jsx;
  if (!composerController) return null;
  // The overlay reads the controller from the original ComposerControllerScope context.
  return h(hintBoundary(), { fallback: null, children: h(ControllerContext.Provider, { value: composerController,
    children: h(OriginalSuggestions, { disabled, attachButton: null, pluginHostId: null, triggerAnchor: null, reaSlashCommands: commands }) }) });
}
// Original slash command registration (Uys). A fixed list keeps hook order stable.
export function useChatSlashCommands(commands) {
  initialize();
  for (const command of commands) registerSlashCommand(command);
}
export function chatSlashCommand({ id, title, description, hint = null, enabled = true, onSelect, dependencies = [], requiresEmptyComposer = true }) {
  initialize();
  return { id, title, description, requiresEmptyComposer, enabled, Icon: hint ? hintIcons[hint]?.secondary ?? hintIcons[hint] : hintIcons.reason, onSelect: async () => onSelect(), dependencies };
}

// "Add browser tabs": open in-app browser pages, attached as text files.
export function ChatBrowserTabs({ open, api, disabled, onClose, onAttach }) {
  initialize(); const R = reactRuntime(), J = jsxRuntime(), h = J.jsx, hs = J.jsxs;
  const [rows, setRows] = R.useState([]), [picked, setPicked] = R.useState([]), [busy, setBusy] = R.useState(false), [error, setError] = R.useState("");
  R.useEffect(() => {
    if (!open) return; let active = true; setPicked([]); setBusy(true); setError("");
    api.browserTabs().then(list => { if (active) setRows(list ?? []); }).catch(e => { if (active) setError(e.message ?? "无法读取浏览器标签页"); }).finally(() => { if (active) setBusy(false); });
    return () => { active = false; };
  }, [open, api]);
  if (!open) return null;
  const locked = busy || disabled;
  const attach = async () => {
    setBusy(true); setError("");
    try {
      const files = [];
      for (const id of picked) {
        const page = await api.browserTabRead({ id });
        const title = (page.title || new URL(page.url).hostname).replace(/[\\/:*?"<>|\n\r]+/g, " ").trim().slice(0, 80) || "网页";
        files.push(new File([`来源：${page.url}\n标题：${page.title}\n\n${page.text}`], `网页 - ${title}.txt`, { type: "text/plain" }));
      }
      if (files.length) await onAttach(files);
      onClose();
    } catch (e) { setError(e.message ?? "无法读取所选网页"); } finally { setBusy(false); }
  };
  return h(Dialog, { open: true, onOpenChange: value => { if (!value && !locked) onClose(); }, size: "wide", children: hs(DialogBody, { className: "gap-4", children: [
    h(DialogHeader, { title: h(DialogTitle, { children: "添加浏览器标签页" }), subtitle: "选择内置浏览器中打开的网页，把页面上可见的文字作为文件附加到这条消息。" }),
    h("div", { className: "flex max-h-80 flex-col gap-3 overflow-auto", children: rows.map(row => hs("div", { className: "flex items-center justify-between gap-4 rounded-lg border border-default p-3", children: [
      hs("div", { className: "min-w-0", children: [h("div", { className: "truncate font-medium text-default", children: row.title || row.url }), h("p", { className: "truncate text-sm text-secondary", children: row.url })] }),
      h(Switch, { checked: picked.includes(row.id), disabled: locked || !picked.includes(row.id) && picked.length >= 5, ariaLabel: `添加 ${row.title || row.url}`,
        onChange: value => setPicked(current => value ? [...new Set([...current, row.id])] : current.filter(item => item !== row.id)) }),
    ] }, row.id)) }),
    !rows.length && !busy ? h("p", { className: "text-sm text-secondary", children: "没有找到浏览器标签页。先在内置浏览器中打开网页，再回到这里添加。" }) : null,
    error ? h("p", { role: "alert", className: "text-sm text-danger", children: error }) : null,
    hs(DialogFooter, { className: "gap-2", children: [h("div", { className: "flex-1" }),
      h(Button, { color: "secondary", disabled: locked, onClick: onClose, children: "取消" }),
      h(Button, { color: "primary", disabled: locked || !picked.length, onClick: () => void attach(), children: picked.length ? `添加 ${picked.length} 个网页` : "添加" })] }),
  ] }) });
}
