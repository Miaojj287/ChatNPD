import { T6 as Button, tkt as initializeButton, D6 as initializeButtonStyles, TN as DialogFooter, AN as initializeDialogBody,
  MN as OriginalDialog, IN as initializeOriginalDialog, wN as OriginalDialogBody, EN as OriginalDialogHeader,
  FN as OriginalDialogTitle, PN as OriginalDialogDescription,
  yIt as initializeOriginalPreload, vIt as preloadOriginalAssets } from "./app-shared-2cae01273bae.js";
import { saveChatBeforeNavigation } from "./rea-chat-navigation.js";
import { Bd as OriginalPresentationHeader, Ud as initializeOriginalPresentationHeader } from "./app-initial-feb30b196d11.js";

const MAX_FILE = 10 * 1024 * 1024, MAX_MODEL = 8 * 1024 * 1024;
// Exact CSS subset of the fixed original lazy-presentation-panel Vite map.
// The original preloader appends normal links after the index layer order and
// waits for stylesheet load; no React precedence or layout compensation.
const ORIGINAL_PRESENTATION_CSS = [
  "./app-shared-bd3e4e649b69.css", "./app-initial-56db6e0bcb8b.css", "./app-primary-5fa64a4ee99d.css",
  "./PopcornAnnotationButtonContent-e6bc25eed019.css", "./artifact-source-bootstrap-c4c481274826.css",
  "./ensure-fonts-loaded-cc781733d401.css", "./artifact-annotation-batch-controls-bd5e58c305cb.css",
  "./annotation-mode-icon-443b825e9772.css", "./selection-toolbar-position-d2349d135581.css",
  "./image-loading-state-c2379cf7f3da.css", "./presentation-panel-f3cc657ffd71.css",
];
const hash = async bytes => Array.from(new Uint8Array(await crypto.subtle.digest("SHA-256", bytes)), byte => byte.toString(16).padStart(2, "0")).join("");
const encoded = bytes => { let text = ""; for (let at = 0; at < bytes.length; at += 16384) text += String.fromCharCode(...bytes.subarray(at, at + 16384)); return btoa(text); };
const request = (threadId, message, file, branchRevision) => ({ id: threadId, messageId: message.id, requestId: message.requestId,
  fileId: file.id, sourceSha256: file.sha256, expectedBranchRevision: branchRevision });
function checkPrepared(next, context) {
  if (!next || next.threadId !== context.threadId || next.messageId !== context.message.id || next.requestId !== context.message.requestId
    || next.original?.id !== context.file.id || next.original.sha256 !== context.file.sha256 || next.branchRevision !== context.branchRevision
    || next.editable !== true || next.file?.kind !== "pptx" || next.file.mime !== "application/vnd.openxmlformats-officedocument.presentationml.presentation"
    || typeof next.file.dataUrl !== "string" || next.selectedVersionId !== next.latestVersionId || !next.nativeGrant
    || next.nativeGrant.threadId !== next.threadId || next.nativeGrant.messageId !== next.messageId || next.nativeGrant.requestId !== next.requestId
    || next.nativeGrant.baseVersionId !== next.latestVersionId || next.nativeGrant.baseSha256 !== next.file.sha256) throw Error("幻灯片已离开当前回复或基础版本，当前内容保持");
  return next;
}
export function ChatPresentationNativeAction({ React, threadId, message, file, api, isCurrent, branchRevision = 0, onSaved, disabled = false }) {
  const h = React.createElement, [open, setOpen] = React.useState(false);
  initializeButton(); initializeButtonStyles();
  if (file?.kind !== "pptx" || typeof api?.presentationNativePrepare !== "function" || typeof api?.presentationNativeRevoke !== "function") return null;
  return h(React.Fragment, null,
    h(Button, { color: "secondary", disabled: disabled || message.status === "streaming", "aria-label": `编辑幻灯片结构 ${file.name}`,
      onClick: () => { if (isCurrent?.(file) === true) setOpen(true); }, children: "编辑幻灯片结构" }),
    open ? h(ChatPresentationNativeEditor, { React, threadId, message, file, api, isCurrent, branchRevision, onSaved,
      onClose: () => setOpen(false) }, `${threadId}:${message.id}:${file.id}`) : null);
}
export function ChatPresentationNativeEditor({ React, threadId, message, file, api, isCurrent, branchRevision, onSaved, onClose }) {
  initializeOriginalDialog(); initializeButton(); initializeButtonStyles(); initializeDialogBody();
  initializeOriginalPresentationHeader();
  const h = React.createElement, [source, setSource] = React.useState(null), [Panel, setPanel] = React.useState(null), [ready, setReady] = React.useState(false),
    [loading, setLoading] = React.useState(true), [saving, setSaving] = React.useState(false), [dirty, setDirty] = React.useState(false),
    [unknown, setUnknown] = React.useState(false), [error, setError] = React.useState("");
  const alive = React.useRef(false), controller = React.useRef(null), loaded = React.useRef(null), dirtyRef = React.useRef(false), pending = React.useRef(null),
    generation = React.useRef(0), current = React.useRef(null), imported = React.useRef(false), attempt = React.useRef(null);
  current.current = { isCurrent, onSaved, onClose, branchRevision };
  const active = () => alive.current && current.current.branchRevision === branchRevision && current.current.isCurrent?.(file) === true;
  const context = () => ({ threadId, message, file, branchRevision });
  const common = () => request(threadId, message, file, branchRevision);
  const revoke = grant => { if (grant?.id) void api.presentationNativeRevoke({ id: threadId, grantId: grant.id }).catch(() => {}); };
  React.useEffect(() => {
    alive.current = true; const token = ++generation.current; setLoading(true);
    void (async () => {
      const prepared = checkPrepared(await api.presentationNativePrepare(common()), context());
      if (!active() || token !== generation.current) { revoke(prepared.nativeGrant); return; }
      loaded.current = prepared;
      const prefix = `data:${prepared.file.mime};base64,`;
      if (!prepared.file.dataUrl.startsWith(prefix)) throw Error("原PPTX文件内容无法读取");
      const binary = atob(prepared.file.dataUrl.slice(prefix.length)), bytes = Uint8Array.from(binary, char => char.charCodeAt(0));
      if (!bytes.length || bytes.length > MAX_FILE || bytes.length !== prepared.file.bytes || await hash(bytes) !== prepared.file.sha256) throw Error("PPTX基础版本摘要无法核对");
      initializeOriginalPreload();
      const original = await preloadOriginalAssets(() => import("./presentation-panel-5ef34c25901d.js"), ORIGINAL_PRESENTATION_CSS, import.meta.url); original.n();
      if (!active() || token !== generation.current) { revoke(prepared.nativeGrant); return; }
      loaded.current = prepared; setSource(bytes); setPanel(() => original.t); setLoading(false);
    })().catch(failure => { revoke(loaded.current?.nativeGrant); if (active() && token === generation.current) { setError(failure.message ?? "原生幻灯片编辑暂不可用，原件保持"); setLoading(false); } });
    return () => { alive.current = false; generation.current++; controller.current = null; revoke(loaded.current?.nativeGrant); };
  }, [threadId, message.id, file.id]);
  React.useLayoutEffect(() => saveChatBeforeNavigation(async () => {
    if (pending.current) await pending.current;
    if (dirtyRef.current) throw Error("幻灯片结构修改尚未保存，请先保存新版本或放弃修改");
  }), [threadId, message.id, file.id]);
  const onControllerReady = React.useCallback(value => {
    if (!active()) return;
    controller.current = value; imported.current = true; setReady(true);
    return () => { if (controller.current === value) { controller.current = null; imported.current = false; if (alive.current) setReady(false); } };
  }, [threadId, message.id, file.id]);
  const changed = React.useCallback(() => {
    if (!active() || !imported.current || !controller.current || pending.current) return;
    dirtyRef.current = true; setDirty(true);
  }, [threadId, message.id, file.id]);
  const failed = React.useCallback(value => {
    if (active()) setError(typeof value === "string" ? value : "原生幻灯片线程或资源未完成，当前修改与原件保持");
  }, [threadId, message.id, file.id]);
  const renderHeader = React.useCallback(controls => h(OriginalPresentationHeader, {
    // Original gEs renders comments from controls.commentsControl even when
    // lh marks the button disabled. This local editor has no comment author,
    // submit service or comment sidebar; use its supported null contract.
    title: file.name, controls: { ...controls, annotationControl: null, commentsControl: null },
  }), [React, file.name]);
  async function save() {
    if (!active() || pending.current || attempt.current?.submitted || !dirtyRef.current || !controller.current || !loaded.current) return;
    const previous = loaded.current, ownedController = controller.current, operationId = crypto.randomUUID();
    setSaving(true); setError("");
    const promise = Promise.resolve().then(async () => {
      // A fresh grant checks the still-current base without re-importing or
      // resetting the user's edited native scene.
      const prepared = checkPrepared(await api.presentationNativePrepare(common()), context());
      if (!active() || controller.current !== ownedController || prepared.file.sha256 !== previous.file.sha256
        || prepared.latestVersionId !== previous.latestVersionId || prepared.latestRevision !== previous.latestRevision) { revoke(prepared.nativeGrant); throw Error("基础版本已变化，未覆盖当前幻灯片修改"); }
      revoke(previous.nativeGrant); loaded.current = { ...previous, nativeGrant: prepared.nativeGrant };
      // Exact original controller contract waits for source/hydration and
      // clears pending text before returning real PPTX bytes.
      const fileBytes = await ownedController.exportFile({ format: "pptx" });
      if (!(fileBytes instanceof Uint8Array) || !fileBytes.length || fileBytes.length > MAX_FILE) throw Error("原格式PPTX导出尚未就绪");
      const proto = await ownedController.exportPresentationProto(), { E: model } = await import("./presentation-3f1696af1234.js");
      const modelBytes = model.Presentation.encode(proto).finish();
      if (!(modelBytes instanceof Uint8Array) || !modelBytes.length || modelBytes.length > MAX_MODEL) throw Error("当前幻灯片模型超过本次保存范围");
      if (!active() || controller.current !== ownedController) throw Error("原编辑窗口已变化，当前导出未提交");
      const content = JSON.stringify({ version: 2, kind: "pptx", operation: "original-presentation-model-export", grantId: prepared.nativeGrant.id,
        presentationBase64: encoded(modelBytes), modelSha256: await hash(modelBytes), modelBytes: modelBytes.length,
        clientExportSha256: await hash(fileBytes), clientExportBytes: fileBytes.length });
      const input = { ...common(), operationId, expectedRevision: previous.latestRevision,
        baseVersionId: previous.latestVersionId, baseSha256: previous.file.sha256, content };
      attempt.current = { operationId, input, submitted: true };
      const next = await api.outputDocumentSave(input);
      if (!active()) return;
      if (!next?.saved || next.original?.id !== file.id || next.original.sha256 !== file.sha256 || next.branchRevision !== branchRevision
        || next.messageId !== message.id || next.requestId !== message.requestId || next.file?.kind !== "pptx"
        || next.file.nativePresentation?.rawPptxUploadUsed !== false || next.file.nativePresentation?.editor !== "original-presentation-controller") throw Error("幻灯片新版本回执无法核对，当前修改保持");
      attempt.current = null; setUnknown(false); loaded.current = next; dirtyRef.current = false; setDirty(false); current.current.onSaved?.(next);
    }).catch(failure => { if (active()) { setUnknown(attempt.current?.submitted === true); setError(failure.message ?? "幻灯片保存未完成，当前修改保持"); } throw failure; });
    pending.current = promise;
    try { await promise; } catch {}
    finally { if (pending.current === promise) pending.current = null; if (active()) setSaving(false); }
  }
  async function recoverSave() {
    if (!active() || pending.current || !attempt.current?.submitted) return;
    const ownedAttempt = attempt.current; setSaving(true); setError("");
    const promise = Promise.resolve().then(async () => {
      const latest = await api.outputDocumentRead(common());
      if (!active() || attempt.current !== ownedAttempt) return;
      const row = latest.versions?.find(row => row.operationId === ownedAttempt.operationId);
      const payload = JSON.parse(ownedAttempt.input.content);
      if (!row) { setError("尚未取得这次保存的版本回执，当前修改继续保留。核对不会重新提交文档。"); return; }
      if (row.previousSha256 !== ownedAttempt.input.baseSha256 || row.previousVersionId !== (ownedAttempt.input.baseVersionId === "original" ? null : ownedAttempt.input.baseVersionId)
        || row.nativePresentation?.modelSha256 !== payload.modelSha256 || row.nativePresentation?.clientExportSha256 !== payload.clientExportSha256) throw Error("保存回执与当前幻灯片操作不一致，未覆盖修改");
      const confirmed = row.id === latest.selectedVersionId ? latest : await api.outputDocumentRead({ ...common(), versionId: row.id });
      if (!active() || attempt.current !== ownedAttempt || confirmed.file?.sha256 !== row.sha256
        || confirmed.original?.id !== file.id || confirmed.original.sha256 !== file.sha256 || confirmed.branchRevision !== branchRevision
        || confirmed.messageId !== message.id || confirmed.requestId !== message.requestId) throw Error("原窗口或文档回执已经变化，未覆盖修改");
      attempt.current = null; setUnknown(false); dirtyRef.current = false; setDirty(false); setReady(false);
      loaded.current = confirmed; current.current.onSaved?.({ ...confirmed, saved: true, operationId: ownedAttempt.operationId, recovered: true });
      current.current.onClose();
    }).catch(failure => { if (active()) setError(failure.message ?? "暂未取得这次保存回执，修改保持"); });
    pending.current = promise;
    try { await promise; } finally { if (pending.current === promise) pending.current = null; if (active()) setSaving(false); }
  }
  function close(discard = false) {
    if (pending.current || dirtyRef.current && !discard) return;
    if (discard) dirtyRef.current = false;
    current.current.onClose();
  }
  const footer = h(DialogFooter, { key: "footer", expandSingleButton: false, children: [
    h(Button, { key: "save", color: "primary", disabled: loading || saving || unknown || !ready || !dirty, onClick: () => void save(), children: saving ? "正在导出并保存…" : "保存幻灯片新版本" }),
    unknown ? h(Button, { key: "recover", color: "secondary", disabled: saving, onClick: () => void recoverSave(), children: "核对保存结果" }) : null,
    dirty ? h(Button, { key: "discard", color: "secondary", disabled: saving, onClick: () => close(true), children: "放弃结构修改" }) : null,
    h(Button, { key: "close", color: "ghost", disabled: saving || dirty, onClick: () => close(), children: "关闭" }),
  ] });
  const heading = h("div", { key: "heading", className: "mb-2 flex shrink-0 items-center gap-2 pe-8", children: h(OriginalDialogHeader, {
    className: "min-w-0 flex-1", title: h(OriginalDialogTitle, { className: "contents", children: file.name }), titleClassName: "truncate",
    subtitle: h(OriginalDialogDescription, { className: "contents", children: "原生幻灯片编辑 · 工具原件保留" }),
  }) });
  // The original editor Dialog preset supplies the containing block's size.
  // Original DialogBody(full) and the native artifact flex layout propagate
  // that height without arbitrary generated utilities or measured offsets.
  return h(OriginalDialog, { open: true, size: "xxxwideTall", variant: "opaque", contentOverflow: "hidden",
    showDialogClose: !saving && !dirty, shouldIgnoreClickOutside: saving || dirty, onOpenChange: open => { if (!open) close(); },
    children: h(OriginalDialogBody, { size: "full", children: [heading,
      h("div", { key: "presentation", className: "flex min-h-0 min-w-0 flex-1 flex-col gap-3",
      "data-chatnpd-presentation-native-editor": file.id, "data-presentation-native-ready": ready ? "true" : "false",
      "data-presentation-native-dirty": dirty ? "true" : "false", "data-presentation-native-base-version": loaded.current?.latestVersionId },
      error ? h("p", { role: "alert", className: "text-sm text-danger" }, error) : null,
      loading ? h("p", { role: "status", className: "text-sm text-tertiary" }, "正在读取当前PPTX版本与原生编辑器…")
        : Panel && source ? h("div", { className: "relative min-h-0 min-w-0 flex-1 overflow-hidden", "data-chatnpd-presentation-native-canvas": file.id },
          h(Panel, { key: `${file.id}:native`, title: file.name, theme: "codex", initialSourceBytes: source, initialSourceFormat: "pptx",
            isEditing: !saving, viewOnly: false, alignComposer: false, annotationsEnabled: false, drawingAnnotationsEnabled: false, commentThreadsEnabled: false,
            renderHeader,
            onControllerReady, onPresentationEdit: changed, onImportError: failed, onWorkerFailure: failed,
            onHyperlinkClick: () => {}, pendingImageGenerations: [] })) : null,
      h("p", { className: "shrink-0 text-xs text-tertiary", role: "status" }, dirty
        ? "结构修改尚未保存。保存新版本后，可在原文档版本菜单下载真实PPTX；工具原件保持。"
        : "本机原生模型支持的结构会导出为新PPTX版本；未知原格式元数据不保证逐字节保留。云协作未连接。")), footer] }) });
}
