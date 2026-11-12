import { n as initializeMarkdownEditor, t as MarkdownEditor } from "./writing-block-markdown-editor-bebfb6d252e5.js";
import { n as initializeDialogShell, t as DialogShell } from "./dialog-shell-54895648cec3.js";
import { T6 as Button, tkt as initializeButton, D6 as initializeButtonStyles, TN as DialogFooter, AN as initializeDialogBody,
  GN as Menu, UN as Dropdown, XN as initializeMenu } from "./app-shared-2cae01273bae.js";
import { $c as OriginalMarkdown, el as initializeMarkdown, reaOriginalBlobDownload, reaOriginalImageDataBlob } from "./app-initial-feb30b196d11.js";
import { saveChatBeforeNavigation } from "./rea-chat-navigation.js";
import { OFFICE_MIME } from "./rea-chat-office.js";
import { createOfficeDocumentFields } from "./rea-chat-office-fields.js";
import { ChatPresentationNativeAction } from "./rea-chat-presentation-native.js";

const MAX_EDIT_BYTES = 512 * 1024;
export function isEditableOutputDocument(file) {
  if (OFFICE_MIME[file?.kind]) return typeof file.name === "string" && file.name.toLowerCase().endsWith(`.${file.kind}`)
    && file.mime === OFFICE_MIME[file.kind] && Number.isSafeInteger(file.bytes) && file.bytes >= 1 && file.bytes <= 10 * 1024 * 1024;
  return file?.kind === "text" && typeof file.name === "string" && /\.(?:txt|md|markdown)$/i.test(file.name)
    && Number.isSafeInteger(file.bytes) && file.bytes >= 1 && file.bytes <= MAX_EDIT_BYTES;
}
export function outputDocumentRequest(threadId, message, file, branchRevision) {
  return { id: threadId, messageId: message.id, requestId: message.requestId, fileId: file.id,
    sourceSha256: file.sha256, expectedBranchRevision: branchRevision };
}
export function outputDocumentUpdateFromResult(result) {
  return { type: "output-document-updated", threadId: result.threadId, messageId: result.messageId, requestId: result.requestId,
    operationId: result.operationId, branchRevision: result.branchRevision, outputDocumentRevision: result.outputDocumentRevision,
    outputDocumentEdits: result.outputDocumentEdits };
}
export function applyOutputDocumentUpdate(thread, event) {
  if (!thread || event?.type !== "output-document-updated" || event.threadId !== thread.id || event.branchRevision !== (thread.replyVariants?.revision ?? 0)
    || typeof event.operationId !== "string" || !Array.isArray(event.outputDocumentEdits) || !Number.isSafeInteger(event.outputDocumentRevision)) return thread;
  const message = thread.messages.find(message => message.id === event.messageId && message.requestId === event.requestId && message.role === "assistant");
  if (!message || message.status === "streaming" || event.outputDocumentRevision <= (message.outputDocumentRevision ?? 0)
    || event.outputDocumentEdits.some(row => row.threadId !== thread.id || row.localMessageId !== message.id || row.requestId !== message.requestId
      || !message.outputFiles?.some(file => file.id === row.originalFileId && file.sha256 === row.originalSha256))) return thread;
  return { ...thread, updatedAt: Math.max(thread.updatedAt ?? 0, event.updatedAt ?? 0), messages: thread.messages.map(row => row.id === message.id
    ? { ...row, outputDocumentRevision: event.outputDocumentRevision, outputDocumentEdits: event.outputDocumentEdits } : row) };
}

export function ChatOutputDocumentAction({ React, threadId, message, file, api, isCurrent, branchRevision = 0, onSaved, disabled = false }) {
  const h = React.createElement, [open, setOpen] = React.useState(false);
  if (!isEditableOutputDocument(file)) return null;
  initializeButton(); initializeButtonStyles();
  const count = (message.outputDocumentEdits ?? []).filter(row => row.originalFileId === file.id).length;
  return h(React.Fragment, null,
    h(Button, { color: "secondary", disabled: disabled || message.status === "streaming", "aria-label": `编辑文档 ${file.name}`,
      onClick: () => { if (isCurrent?.(file)) setOpen(true); }, children: count ? "编辑版本" : "编辑" }),
    open ? h(ChatOutputDocumentEditor, { React, threadId, message, file, api, isCurrent, branchRevision, onSaved,
      onClose: () => setOpen(false) }, `${threadId}:${message.id}:${file.id}`) : null);
}

export function ChatOutputDocumentEditor({ React, threadId, message, file, api, isCurrent, branchRevision, onSaved, onClose }) {
  initializeMarkdownEditor(); initializeDialogShell(); initializeButton(); initializeButtonStyles(); initializeDialogBody(); initializeMenu(); initializeMarkdown();
  const h = React.createElement, [value, setValue] = React.useState(null), [editing, setEditing] = React.useState(false),
    [loading, setLoading] = React.useState(true), [saving, setSaving] = React.useState(false), [error, setError] = React.useState(""),
    [dirty, setDirty] = React.useState(false), [menuOpen, setMenuOpen] = React.useState(false);
  const OfficeFields = React.useMemo(() => createOfficeDocumentFields({ React }), [React]);
  const office = Boolean(OFFICE_MIME[file.kind]);
  const editor = React.useRef(null), content = React.useRef(null), loaded = React.useRef(null), alive = React.useRef(false),
    generation = React.useRef(0), pending = React.useRef(null), dirtyRef = React.useRef(false), current = React.useRef(null);
  current.current = { isCurrent, onSaved, onClose, branchRevision };
  const active = () => alive.current && current.current.branchRevision === branchRevision && current.current.isCurrent?.(file) === true;
  const common = () => outputDocumentRequest(threadId, message, file, branchRevision);
  function noteContent(text) { content.current = text; dirtyRef.current = loaded.current?.file.content !== text; setDirty(dirtyRef.current); }
  function checkResponse(next) {
    if (!next || next.version !== 1 || next.threadId !== threadId || next.messageId !== message.id || next.requestId !== message.requestId
      || next.original?.id !== file.id || next.original.sha256 !== file.sha256 || next.branchRevision !== branchRevision
      || typeof next.file?.content !== "string" || typeof next.file.dataUrl !== "string") throw Error("文档已离开当前回复，内容未打开");
    return next;
  }
  async function read(versionId) {
    if (!active() || pending.current || dirtyRef.current) return;
    const token = ++generation.current; setLoading(true); setError("");
    try {
      const next = checkResponse(await api.outputDocumentRead({ ...common(), ...(versionId ? { versionId } : {}) }));
      if (!active() || token !== generation.current) return;
      loaded.current = next; content.current = next.file.content; dirtyRef.current = false;
      setValue(next); setDirty(false); setEditing(false);
    } catch (failure) { if (active() && token === generation.current) setError(failure.message ?? "文档暂时无法读取，原件保持"); }
    finally { if (active() && token === generation.current) setLoading(false); }
  }
  React.useEffect(() => { alive.current = true; void read(); return () => { alive.current = false; generation.current++; }; }, [threadId, message.id, file.id]);
  React.useLayoutEffect(() => saveChatBeforeNavigation(async () => {
    if (pending.current) await pending.current;
    if (dirtyRef.current) throw Error("文档修改尚未保存，请先保存新版本或放弃修改，再切换聊天");
  }), [threadId, message.id, file.id]);
  async function save() {
    if (!active() || pending.current || !editing || !loaded.current?.editable) return;
    const previous = loaded.current, text = editor.current?.getMarkdown() ?? content.current;
    noteContent(text);
    if (!dirtyRef.current) { setEditing(false); return; }
    if (new TextEncoder().encode(text).byteLength > (office ? 1024 * 1024 : MAX_EDIT_BYTES)) { setError("可编辑内容超出本次大小限制，未保存文字保持"); return; }
    setSaving(true); setError("");
    const operationId = crypto.randomUUID();
    const promise = Promise.resolve().then(async () => {
      const next = checkResponse(await api.outputDocumentSave({ ...common(), operationId, expectedRevision: previous.latestRevision,
        baseVersionId: previous.latestVersionId, baseSha256: previous.file.sha256, content: text }));
      if (!active()) return;
      loaded.current = next; content.current = next.file.content; dirtyRef.current = false;
      setValue(next); setDirty(false); setEditing(false); current.current.onSaved?.(next);
    }).catch(failure => { if (active()) setError(failure.message ?? "文档未保存，修改文字保持"); throw failure; });
    pending.current = promise;
    try { await promise; } catch {}
    finally { if (pending.current === promise) pending.current = null; if (active()) setSaving(false); }
  }
  function discard() {
    if (pending.current || !loaded.current) return;
    content.current = loaded.current.file.content; dirtyRef.current = false; setDirty(false); setEditing(false); setError("");
  }
  function close() { if (!pending.current && !dirtyRef.current) current.current.onClose(); }
  async function beginEdit() {
    if (pending.current || loading || !active()) return;
    if (loaded.current.selectedVersionId !== loaded.current.latestVersionId) {
      await read();
      if (!active() || !loaded.current || loaded.current.selectedVersionId !== loaded.current.latestVersionId) return;
    }
    if (!loaded.current.editable) { setError("当前文档为只读，请回复结束并恢复聊天后再编辑"); return; }
    setEditing(true);
  }
  const locked = loading || saving, selectedLabel = value?.selectedVersionId === "original" ? "工具原件" : `编辑版本 ${value?.file.revision ?? ""}`;
  const versions = value ? [{ id: "original", label: "工具原件" }, ...value.versions.map(row => ({ id: row.id, label: `编辑版本 ${row.revision}` }))] : [];
  const footer = h(DialogFooter, { expandSingleButton: false, children: [
    !editing && office && file.kind === "pptx" ? h(ChatPresentationNativeAction, { key: "native-presentation", React, threadId, message, file, api, isCurrent, branchRevision,
      disabled: locked || !value?.editable, onSaved: next => {
        const checked = checkResponse(next); loaded.current = checked; content.current = checked.file.content; dirtyRef.current = false;
        setValue(checked); setDirty(false); setEditing(false); current.current.onSaved?.(checked);
      } }) : null,
    editing ? h(Button, { key: "save", color: "primary", disabled: locked || !value?.editable, onClick: () => void save(), children: saving ? "正在保存…" : "保存新版本" })
      : h(Button, { key: "edit", color: "secondary", disabled: locked || !value?.editable || file.kind === "pptx" && !value?.file.documentModel?.fields.some(field => field.editable), onClick: () => void beginEdit(), children: "编辑最新版本" }),
    editing ? h(Button, { key: "discard", color: "secondary", disabled: saving, onClick: discard, children: "放弃修改" })
      : h(Button, { key: "download", color: "secondary", disabled: locked || !value, onClick: () => {
        if (active() && loaded.current) reaOriginalBlobDownload(reaOriginalImageDataBlob(loaded.current.file.dataUrl), loaded.current.file.name);
      }, children: value?.selectedVersionId === "original" ? "保存原件" : "保存此版本" }),
    h(Button, { key: "close", color: "ghost", disabled: saving || dirty, onClick: close, children: "关闭" }),
  ] });
  return h(DialogShell, { title: file.name, subtitle: `${selectedLabel} · 原件保留`, size: "wide", onClose: close,
    isDismissalDisabled: saving || dirty, footer,
    headerActions: value ? h(Dropdown, { open: menuOpen, onOpenChange: setMenuOpen, disabled: locked || dirty || editing,
      triggerButton: h(Button, { color: "secondary", disabled: locked || dirty || editing, "aria-label": "选择文档版本", children: selectedLabel }),
      contentWidth: "menuBounded", children: h(Menu.RadioGroup, { value: value.selectedVersionId,
        children: versions.map(row => h(Menu.RadioItem, { key: row.id, value: row.id, onSelect: () => { setMenuOpen(false); void read(row.id); }, children: row.label })) }) }) : null,
    children: h("div", { className: "flex min-h-0 min-w-0 flex-col gap-3", "data-chatnpd-output-document-editor": file.id,
      "data-document-version-id": value?.selectedVersionId, "data-document-dirty": dirty ? "true" : "false" },
      error ? h("p", { role: "alert", className: "text-sm text-danger" }, error) : null,
      loading ? h("p", { role: "status", className: "text-sm text-tertiary" }, "正在读取文档…")
        : office && value ? h(OfficeFields, { key: `${file.id}:${value.selectedVersionId}:${editing ? "edit" : "view"}`, file: value.file,
            content: content.current, editing, disabled: saving, onChange: noteContent, editorRef: editor })
        : editing && value ? h("div", { className: "max-h-[55vh] min-h-48 overflow-y-auto" }, h(MarkdownEditor, { ref: editor, editorKey: `${file.id}:${value.latestVersionId}`,
          markdown: content.current, ariaLabel: `编辑文档 ${file.name}`, editable: !saving, className: "min-h-48", editorClassName: "text-size-chat",
          placeholder: "编辑文档内容", onChange: noteContent }))
          : value ? h("div", { className: "max-h-[55vh] min-h-16 overflow-y-auto select-text", "data-chatnpd-output-document-preview": value.selectedVersionId },
            /\.(?:md|markdown)$/i.test(file.name) ? h(OriginalMarkdown, { children: value.file.content, hostId: "local", conversationId: threadId })
              : h("pre", { className: "whitespace-pre-wrap break-words text-size-chat text-default" }, value.file.content || "空文档")) : null,
      dirty ? h("p", { className: "text-xs text-tertiary", role: "status" }, "修改尚未保存。保存新版本后再下载；工具原件保持。")
        : value && value.selectedVersionId !== "original" ? h("p", { className: "text-xs text-tertiary" }, office
          ? file.kind === "pptx" ? value.file.nativePresentation
            ? "此PPTX版本由本机幻灯片模型重新导出，工具原件保持；未知原格式元数据不保证逐字节保留。"
            : "此版本仍为可编辑PPTX文件，工具原件保持；本次只修改所选已有文字片段，其余原结构保留。"
            : "此版本仍为实际Office文件，工具原件保持。公式在支持重算的Office应用打开后更新。"
          : "此版本以 UTF-8 保存，工具原件的编码与内容保持。") : null)});
}
