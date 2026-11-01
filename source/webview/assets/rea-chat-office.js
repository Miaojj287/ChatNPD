export const OFFICE_MIME = { docx: "application/vnd.openxmlformats-officedocument.wordprocessingml.document", xlsx: "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet", pptx: "application/vnd.openxmlformats-officedocument.presentationml.presentation" };
export const OFFICE_ICONS = { docx: new URL("./file_document-c15c8075d55c.svg", import.meta.url).href, xlsx: new URL("./file_spreadsheet-88eaa777523b.svg", import.meta.url).href, pptx: new URL("./file_presentation-bb201ec30014.svg", import.meta.url).href };
let cache = null;
const boundaries = new WeakMap();
function previewBoundary(React) {
  if (!boundaries.has(React)) boundaries.set(React, class extends React.Component {
    state = { failed: false };
    static getDerivedStateFromError() { return { failed: true }; }
    render() { return this.state.failed ? this.props.jsx("p", { role: "alert", className: "rea-chat-modes-error", children: "原格式预览暂不可用，原文件和读取内容已保留。" }) : this.props.children; }
  });
  return boundaries.get(React);
}
export async function parseChatOffice(bytes, importKind, { signal } = {}) {
  if (!(bytes instanceof Uint8Array) || !OFFICE_MIME[importKind]) throw Error("Office 文件类型无效");
  const hashBytes = new Uint8Array(await crypto.subtle.digest("SHA-256", bytes));
  const sha256 = Array.from(hashBytes, byte => byte.toString(16).padStart(2, "0")).join("");
  signal?.throwIfAborted();
  if (cache?.sha256 === sha256 && cache.importKind === importKind) return { ...cache.result, sha256 };
  return await new Promise((resolve, reject) => {
    const worker = new Worker(new URL("./rea-chat-office.worker.js", import.meta.url), { type: "module", name: "chatnpd-office-attachment" });
    let settled = false;
    const finish = (error, result) => {
      if (settled) return; settled = true; clearTimeout(timer); signal?.removeEventListener("abort", abort); worker.terminate();
      if (error) reject(error); else { cache = { sha256, importKind, result }; resolve({ ...result, sha256 }); }
    };
    const abort = () => finish(new DOMException("Office 读取已取消", "AbortError"));
    const timer = setTimeout(() => finish(Error("Office 文件读取超时，请拆分文件后重试")), 30000);
    worker.onerror = () => finish(Error("Office 文件解析失败，请检查文件是否损坏或加密"));
    worker.onmessageerror = () => finish(Error("Office 解析结果无效"));
    worker.onmessage = ({ data }) => data?.error ? finish(Error(data.error)) : typeof data?.text === "string" && data.proto ? finish(null, data) : finish(Error("Office 解析结果无效"));
    signal?.addEventListener("abort", abort, { once: true });
    if (signal?.aborted) return abort();
    const input = bytes.slice(); worker.postMessage({ bytes: input, importKind }, [input.buffer]);
  });
}
async function originalPanel(kind) {
  if (kind === "docx") return (await import("./docx-preview-panel-1d7da95693dc.js")).DocxPreviewPanel;
  if (kind === "xlsx") return (await import("./workbook-panel-06e557841675.js")).WorkbookPanel;
  const panel = await import("./presentation-panel-5ef34c25901d.js"); panel.n(); return panel.t;
}
export function ChatOfficePreview({ React, jsx, jsxs, file, onClose }) {
  const [state, setState] = React.useState({ loading: true }), dialog = React.useRef(null), close = React.useRef(null), topLayer = React.useRef(null);
  React.useEffect(() => {
    const previous = document.activeElement, controller = new AbortController(); let active = true;
    topLayer.current?.showModal();
    close.current?.focus();
    const keydown = event => {
      if (event.key === "Escape") { event.preventDefault(); event.stopPropagation(); onClose(); }
      else if (event.key === "Tab") {
        const nodes = Array.from(dialog.current?.querySelectorAll('button:not([disabled]),a[href],input:not([disabled]),select:not([disabled]),[tabindex="0"]') ?? []).filter(node => node.getClientRects().length);
        if (nodes.length && (event.shiftKey && document.activeElement === nodes[0] || !event.shiftKey && document.activeElement === nodes.at(-1))) { event.preventDefault(); (event.shiftKey ? nodes.at(-1) : nodes[0]).focus(); }
      }
    };
    document.addEventListener("keydown", keydown, true);
    void (async () => {
      try {
        const prefix = `data:${OFFICE_MIME[file.kind]};base64,`;
        if (typeof file.dataUrl !== "string" || !file.dataUrl.startsWith(prefix) || file.dataUrl.length > Math.ceil(10 * 1024 * 1024 * 4 / 3) + 256) throw Error("Office 原件格式无效，请重新添加文件");
        const binary = atob(file.dataUrl.slice(prefix.length));
        if (!binary.length || binary.length > 10 * 1024 * 1024) throw Error("Office 原件大小无效，请重新添加文件");
        const bytes = Uint8Array.from(binary, char => char.charCodeAt(0));
        const [parsed, Panel] = await Promise.all([parseChatOffice(bytes, file.kind, { signal: controller.signal }), originalPanel(file.kind)]);
        if (file.sha256 && file.sha256 !== parsed.sha256) throw Error("Office 原件校验失败，请重新添加文件");
        if (active) setState({ Panel, proto: parsed.proto, bytes, loading: false });
      } catch (error) { if (active && error.name !== "AbortError") setState({ error: error.message, loading: false }); }
    })();
    return () => { active = false; controller.abort(); document.removeEventListener("keydown", keydown, true); topLayer.current?.close(); if (previous?.isConnected) previous.focus(); };
  }, [file.id]);
  const importError = React.useCallback(error => setState(current => ({ ...current, error: typeof error === "string" ? error : "无法显示原格式预览，原文件已保留" })), [file.id]);
  const common = { title: file.name, theme: "codex", isEditing: false, viewOnly: true, manualEditUiEnabled: false,
    annotationsEnabled: false, drawingAnnotationsEnabled: false, commentThreadsEnabled: false,
    onImportError: importError };
  const renderLayout = React.useCallback(({ header, content, panels }) => jsxs("div", { className: "rea-chat-office-docx-layout", children: [header, jsx("div", { className: "rea-chat-office-docx-content", children: content }), panels] }), []);
  const panelProps = { ...common, ...(file.kind === "docx" ? { bytes: state.bytes, path: file.name, hostId: "local", tabId: "chatnpd-office-" + file.id,
    disableAnnotations: true, disableFileActions: true, requestEditsEnabled: false, annotationBatchingEnabled: false,
    versionHistoryEnabled: false, headerPlacement: "inline", renderLayout }
    : file.kind === "xlsx" ? { initialWorkbookProto: state.proto } : { initialPresentationProto: state.proto }) };
  return jsx("dialog", { ref: topLayer, className: "rea-chat-office-overlay", "aria-label": `原格式预览 ${file.name}`, onCancel: event => { event.preventDefault(); onClose(); }, onMouseDown: event => { if (event.target === event.currentTarget) onClose(); }, children: jsxs("section", { ref: dialog, className: "rea-chat-office-dialog", children: [
    jsxs("header", { className: "rea-chat-office-header", children: [jsx("strong", { title: file.name, children: file.name }),
      jsx("a", { className: "rea-chat-modes-button", href: file.dataUrl, download: file.name, children: "保存原文件" }),
      jsx("button", { ref: close, className: "rea-chat-modes-button", type: "button", "aria-label": "关闭原格式预览", onClick: onClose, children: "关闭" })] }),
    jsx("div", { className: "rea-chat-office-body", children: state.error ? jsx("p", { role: "alert", className: "rea-chat-modes-error", children: state.error }) : state.loading ? jsx("p", { role: "status", children: "正在加载原格式预览…" })
      : jsx(previewBoundary(React), { jsx, children: jsx(React.Suspense, { fallback: jsx("p", { role: "status", children: "正在加载原格式预览…" }), children: jsx(state.Panel, panelProps) }) }) }),
  ] }) });
}
