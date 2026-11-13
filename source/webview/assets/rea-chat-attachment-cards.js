import { zc as ImageAttachment, Bc as initializeImageAttachment,
  l2t as FileAttachment, u2t as initializeFileAttachment } from "./app-initial-feb30b196d11.js";
import { t as DialogShell, n as initializeDialogShell } from "./dialog-shell-54895648cec3.js";
import { T6 as Button, tkt as initializeButton, D6 as initializeButtonStyles,
  TN as DialogFooter, AN as initializeDialogBody } from "./app-shared-2cae01273bae.js";
import { OFFICE_MIME, ChatOfficePreview } from "./rea-chat-office.js";
import { XVt as reactRuntime, YNt as jsxRuntime } from "./app-shared-2cae01273bae.js";
import { ChatImageMarkup } from "./rea-chat-image-markup.js";
import { assertNoNativeEdits } from "./rea-chat-native-edit-state.js";

export function ChatImageCards({ jsx, images, onRemove, onMarkup, threadId, disabled = false }) {
  const React = reactRuntime(), J = jsxRuntime();
  const [markedImage, setMarkedImage] = React.useState(null);
  const current = React.useRef(null); current.current = { images, disabled, onMarkup };
  if (!images?.length) return null;
  initializeImageAttachment();
  const previewItems = images.filter(image => image.dataUrl).map(image => ({ src: image.dataUrl, alt: image.name,
    ...(onMarkup && !disabled ? { onOpenEditor: reason => {
      if (reason !== "edit_button") return false;
      try { assertNoNativeEdits(threadId); } catch { return false; }
      setMarkedImage(image); return true;
    } } : {}) }));
  return J.jsxs(React.Fragment, { children: [jsx("div", { className: onRemove ? "contents" : "flex flex-wrap justify-end gap-2",
    role: "group", "aria-label": onRemove ? "待发送图片" : "消息图片附件", children: images.map(image => jsx("span", {
      className: "contents", inert: onRemove && disabled || undefined, "data-chatnpd-image-attachment": image.id,
      children: image.error ? jsx("span", { className: "text-sm text-danger", role: "status", children: `${image.name} · ${image.error}` }) : jsx(ImageAttachment, { src: image.dataUrl ?? undefined, filename: image.name, alt: image.name,
        variant: onRemove ? "composer" : "default", previewEnabled: Boolean(image.dataUrl), imageLoading: "lazy",
        previewItems, previewIndex: Math.max(0, images.filter(item => item.dataUrl).findIndex(item => item.id === image.id)),
        onRemove: onRemove ? () => { if (!disabled) void onRemove(image.id); } : undefined }),
    }, image.id)) }),
    markedImage ? jsx(ChatImageMarkup, { React, jsx: J.jsx, jsxs: J.jsxs, image: markedImage, threadId,
      isCurrent: () => !current.current.disabled && current.current.images?.some(image => image.id === markedImage.id && image.dataUrl === markedImage.dataUrl),
      onCommit: (...args) => current.current.onMarkup?.(...args), onClose: () => setMarkedImage(null) }) : null,
  ] });
}

function fileDescription(file) {
  const size = file.bytes >= 1024 * 1024 ? `${(file.bytes / (1024 * 1024)).toFixed(1)} MiB` : `${(file.bytes / 1024).toFixed(1)} KiB`;
  const format = OFFICE_MIME[file.kind] ? file.kind.toUpperCase() : file.kind === "pdf" ? "PDF" : file.kind === "data" ? `${(/\.([A-Za-z0-9]{1,10})$/.exec(file.name)?.[1] ?? "").toUpperCase() || "数据"} 文件` : "文本文件";
  return `${format} · ${size}`;
}

export function FileDetails({ React, jsx, jsxs, file, onClose, onOpenOffice }) {
  initializeDialogShell(); initializeButton(); initializeButtonStyles(); initializeDialogBody();
  return jsx(DialogShell, { title: file.name, subtitle: fileDescription(file), size: "wide", onClose,
    footer: jsxs(DialogFooter, { expandSingleButton: false, children: [
      OFFICE_MIME[file.kind] && file.dataUrl ? jsx(Button, { color: "secondary", onClick: onOpenOffice, children: "原格式预览" }) : null,
      file.dataUrl ? jsx(Button, { as: "a", color: "secondary", href: file.dataUrl, download: file.name, children: "保存原文件" }) : null,
      jsx(Button, { color: "ghost", onClick: onClose, children: "关闭" }),
    ] }),
    children: jsxs("div", { className: "flex min-h-0 flex-col gap-3", "data-chatnpd-file-details": file.id, children: [
      jsx("p", { className: "text-sm text-secondary", children: file.kind === "pdf"
        ? `PDF 提取文本 · ${file.extraction?.pages ?? "?"} 页 · 不含页面图片或 OCR`
        : OFFICE_MIME[file.kind] ? "保留原格式；模型读取结构文本，嵌入图片可在原格式预览中查看。"
        : file.kind === "data" ? "数据文件：模型不直接读取内容，需要时由 Python 工具在本聊天的隔离目录 inputs/ 中读取原件副本。" : "完整文本文件" }),
      file.error ? jsx("p", { role: "status", className: "text-sm text-danger", children: file.error }) : null,
      file.text && file.kind !== "data" ? jsxs(React.Fragment, { children: [
        jsx("p", { className: "text-xs text-tertiary", children: `模型读取内容 · ${file.extraction?.chars?.toLocaleString() ?? file.text.length.toLocaleString()} 字符` }),
        jsx("pre", { className: "max-h-96 overflow-auto whitespace-pre-wrap break-words rounded-lg border border-default p-3 text-sm text-default select-text", children: file.text }),
      ] }) : file.kind === "data" ? null : jsx("p", { className: "text-sm text-secondary", children: "当前文件没有可显示的读取文本。" }),
    ] }),
  });
}

export function ChatFileCards({ React, jsx, jsxs, files, onRemove, disabled = false }) {
  const [preview, setPreview] = React.useState(null), [office, setOffice] = React.useState(false);
  React.useEffect(() => {
    setPreview(current => current && !files?.some(file => file.id === current.id) ? null : current);
  }, [files]);
  if (!files?.length) return null;
  initializeFileAttachment();
  const close = () => { setOffice(false); setPreview(null); };
  return jsxs(React.Fragment, { children: [
    jsx("div", { className: onRemove ? "contents" : "flex flex-wrap justify-end gap-2", role: "group",
      "aria-label": onRemove ? "待发送文件" : "消息文件附件", children: files.map(file => jsx("span", {
        className: "contents", inert: onRemove && disabled || undefined, "data-chatnpd-file-attachment": file.id,
        children: jsx(FileAttachment, { filename: file.name, resourcePath: file.name,
          layout: onRemove ? "tile" : "card", variant: onRemove ? "composer" : "thread",
          onClick: () => { setOffice(false); setPreview(file); },
          onRemove: onRemove ? () => { if (!disabled) void onRemove(file.id); } : undefined,
          onRemoveAriaLabel: `移除文件 ${file.name}` }),
      }, file.id)) }),
    preview && office ? jsx(ChatOfficePreview, { React, jsx, jsxs, file: preview, onClose: close })
      : preview ? jsx(FileDetails, { React, jsx, jsxs, file: preview, onClose: close, onOpenOffice: () => setOffice(true) }) : null,
  ] });
}
