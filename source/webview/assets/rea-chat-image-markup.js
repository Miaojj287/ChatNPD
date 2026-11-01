import { WC as ImageLightbox, GC as initializeImageLightbox, $C as originalImageFile } from "./app-initial-feb30b196d11.js";
import { t as ImageEditViewer, n as initializeImageEditViewer } from "./image-edit-viewer-8227cd9a5cf0.js";
import { exportImageMarkup } from "./export-672476e48572.js";
import { T6 as Button, tkt as initializeButton, D6 as initializeButtonStyles, qNt as reactDomRuntime } from "./app-shared-2cae01273bae.js";
import { registerNativeEditGuard } from "./rea-chat-native-edit-state.js";

const subscribeNothing = () => () => {};
const emptySnapshot = () => null;

/** The original canvas owns tools, objects, comments, undo and discard UI.
 * Only the destination of its flattened PNG and comments is local Chat. */
export function ChatImageMarkup({ React, jsx, jsxs, image, threadId, isCurrent, onCommit, onClose }) {
  initializeImageLightbox(); initializeImageEditViewer(); initializeButton(); initializeButtonStyles();
  const ref = React.useRef(null), mounted = React.useRef(true), guard = React.useRef(null);
  const [editor, setEditor] = React.useState(null), [saving, setSaving] = React.useState(false), [error, setError] = React.useState("");
  const [toolbar, setToolbar] = React.useState(null);
  const current = React.useRef(null); current.current = { isCurrent, onCommit, saving };
  const snapshot = React.useSyncExternalStore(editor?.subscribe ?? subscribeNothing, editor?.getSnapshot ?? emptySnapshot, emptySnapshot);
  const attach = React.useCallback(value => { ref.current = value; setEditor(value?.editor ?? null); }, []);
  React.useEffect(() => () => { mounted.current = false; }, []);
  React.useEffect(() => {
    if (!threadId) return;
    const registered = registerNativeEditGuard({ threadId, messageId: `image:${image.id}`, referenceId: `markup:${image.id}` },
      () => ({ dirty: ref.current?.hasContent === true, pending: current.current.saving }));
    guard.current = registered;
    return () => { registered.dispose(); guard.current = null; };
  }, [threadId, image.id]);
  React.useEffect(() => { guard.current?.changed(); }, [snapshot, saving]);
  const requestClose = () => {
    if (saving) return;
    ref.current?.requestClose ? ref.current.requestClose() : onClose();
  };
  const commit = async () => {
    const handle = ref.current;
    if (!handle || saving || !current.current.isCurrent()) return;
    handle.commitComment(); handle.editor.commitPendingTextEdit();
    const state = handle.editor.getSnapshot();
    if (state.hasActiveGesture || !handle.hasContent) return;
    setSaving(true); setError("");
    let bitmap;
    try {
      if (!image.dataUrl?.startsWith("data:image/")) throw Error("当前原图片不可读取，标注已保留");
      // Decode with the shipped data-URL helper. Fetching data: URLs is blocked
      // by the original page's connect-src policy.
      bitmap = await createImageBitmap(originalImageFile(image.dataUrl, image.name ?? "image.png").file);
      const result = await exportImageMarkup(state.effectiveDocument, bitmap, "", (context, size) => context.drawImage(bitmap, 0, 0, size.width, size.height));
      if (!result || !mounted.current || !current.current.isCurrent()) throw Error("当前聊天或图片已改变，标注未加入草稿");
      const stem = (image.name ?? "image").replace(/\.[^.]+$/, "").slice(0,220);
      await current.current.onCommit(new File([result.overlay], `${stem}-标注.png`, { type: "image/png" }), result.promptText, image);
      if (mounted.current) onClose();
    } catch (failure) { if (mounted.current) setError(failure.message || "标注未加入草稿，请重试"); }
    finally { bitmap?.close(); if (mounted.current) setSaving(false); }
  };
  const hasContent = snapshot?.effectiveDocument.objects.some(object => object.kind !== "eraser") === true || ref.current?.hasContent === true;
  const content = jsxs("div", { className: "flex h-full min-h-0 w-full flex-col", "data-chatnpd-image-markup": image.id, children: [
    jsx(ImageEditViewer, { mode: "markup", src: image.dataUrl, alt: image.name, imageId: `chat:${threadId}:${image.id}`,
      markupEditorRef: attach, previewOverlay: true, showCommentTool: true, toolbarVariant: "imageTools",
      // Match the shipped image editor's external toolbar portal. The in-image
      // toolbar is intentionally hidden on small image viewports.
      renderToolbar: controls => toolbar ? reactDomRuntime().createPortal(controls, toolbar) : null,
      zoomControlContainer: null, isSubmitting: saving, onCancel: onClose }),
    jsxs("div", { className: "flex shrink-0 flex-col gap-2 pt-4", children: [
      jsx("div", { ref: setToolbar, className: "flex min-w-0 justify-center", "data-chatnpd-markup-toolbar": true }),
      jsxs("div", { className: "flex items-center justify-end gap-2", children: [
        jsx(Button, { color: "ghost", disabled: saving, onClick: requestClose, children: "取消" }),
        jsx(Button, { color: "accent", disabled: saving || !hasContent || snapshot?.hasActiveGesture === true,
          loading: saving, onClick: () => void commit(), children: saving ? "正在加入…" : "加入聊天草稿" }),
      ] }),
      error ? jsx("p", { role: "alert", className: "text-sm text-danger", children: error }) : null,
    ] }),
  ] });
  return jsx(ImageLightbox, { src: image.dataUrl, alt: image.name, caption: image.name,
    downloadFileName: image.name, open: true, showZoomControls: false, previewContent: content,
    onOpenChange: open => { if (!open) requestClose(); }, onCloseAutoFocus: event => event.preventDefault() });
}
