/** Render and edit legal Page DIL with the shipped rich text view, templates
 * and inline atoms. Saving is a guarded local Chat mutation. */
import { lCt as OriginalScopeProvider, T6 as OriginalButton, D6 as initializeButton } from "./app-shared-2cae01273bae.js";
import * as original from "./snapshot-5a776e2a87e6.js";
import { inspectNativeSourcePresentation } from "./rea-chat-native-source.js";
import { inspectNativeSource } from "./rea-chat-native-edit-core.js";
import { createNativeEditDraftModel } from "./rea-chat-native-edit-model.js";
import { nativeMetadataFingerprint } from "./rea-chat-native-state.js";
import { registerNativeEditGuard, readNativeEditDraft, storeNativeEditDraft, discardNativeEditDraft } from "./rea-chat-native-edit-state.js";

export function createChatNativeSourceRenderer({ React }) {
  const Context = React.createContext(null);
  const h = React.createElement;
  function Renderer({ DefaultNativeRenderer, nativeProgram, reference, ...props }) {
    const context = React.useContext(Context);
    const source = context?.source, metadata = context?.metadata;
    const current = React.useRef(context); current.current = context;
    const model = React.useRef(null), dirty = React.useRef(false), pending = React.useRef(null), guard = React.useRef(null);
    const [editing, setEditing] = React.useState(null), [saving, setSaving] = React.useState(false), [notice, setNotice] = React.useState("");
    const threadId = context?.threadId, messageId = context?.messageId, referenceId = reference?.id;
    const api = globalThis.electronBridge?.reaChatNativeEdits;
    const identity = threadId && messageId && referenceId ? { threadId, messageId, referenceId } : null;
    const fingerprint = React.useMemo(() => nativeMetadataFingerprint(metadata), [metadata]);
    const restored = identity ? readNativeEditDraft(threadId, messageId, referenceId) : null;
    React.useEffect(() => {
      if (!identity) return;
      const registered = registerNativeEditGuard(identity, () => ({ dirty: dirty.current || Boolean(readNativeEditDraft(threadId, messageId, referenceId)), pending: pending.current != null }));
      guard.current = registered;
      return () => { registered.dispose(); guard.current = null; model.current?.dispose(); model.current = null;
        if (pending.current) void api?.cancel?.({ id: threadId, messageId, operationId: pending.current }).catch(() => {}); };
    }, [threadId, messageId, referenceId, api]);
    const conflict = Boolean(editing && !saving && (editing.baselineSource !== source || editing.baselineFingerprint !== fingerprint));
    React.useEffect(() => { if (conflict) model.current?.setEditable(false); }, [conflict]);
    const activeSource = editing && !conflict ? editing.source : source;
    const activeMetadata = editing && !conflict ? editing.metadata : metadata;
    const presentation = React.useMemo(() => reference?.index === -1 && typeof source === "string"
      && (typeof nativeProgram?.compiledSource === "string" || metadata?.source_format === "dil" && nativeProgram?.sourceMap)
      ? inspectNativeSourcePresentation(activeSource, activeMetadata) : null,
      [reference?.index, source, activeSource, activeMetadata, nativeProgram?.compiledSource, nativeProgram?.sourceMap]);
    const components = React.useMemo(() => ({ ...props.components, "page-editable-text": original.reaOriginalPageDilText,
      "page-editable-prose": original.reaOriginalPageDilProse }), [props.components]);
    const createProseView = React.useCallback((...args) => model.current?.createProseView(...args), []);
    const textContext = React.useMemo(() => presentation?.available ? { source: presentation.source, editable: Boolean(editing && !saving && !conflict),
      collaborative: false, prose: presentation.projection, ...(editing && !conflict ? { createProseView, proseGeneration: editing.generation } : {}) } : null,
      [presentation, editing, saving, conflict, createProseView]);
    function closeEditor() { model.current?.dispose(); model.current = null; dirty.current = false; pending.current = null;
      if (identity) discardNativeEditDraft(threadId, messageId, referenceId); setEditing(null); setSaving(false); guard.current?.changed(); }
    function beginEdit() {
      try {
        if (!identity || !api || current.current?.isCurrent?.() !== true) throw Error("当前动态回复不可编辑");
        const old = readNativeEditDraft(threadId, messageId, referenceId);
        if (old && (old.baselineSource !== source || old.baselineFingerprint !== fingerprint)) throw Error("回复已变化，旧编辑草稿仍保留，请取消旧编辑后继续");
        const generation = crypto.randomUUID(), baselineSource = source, baselineFingerprint = fingerprint;
        const changed = value => {
          dirty.current = true;
          const next = { ...value, generation, baselineSource, baselineFingerprint };
          setEditing(next); guard.current?.changed();
          try { storeNativeEditDraft(threadId, messageId, referenceId, next); setNotice(""); }
          catch (error) { setNotice(error.message || "编辑草稿暂存失败，请保持当前窗口并保存修改"); }
        };
        const created = createNativeEditDraftModel({ source: old?.source ?? source, metadata: old?.metadata ?? metadata, onChange: changed,
          isCurrent: () => current.current?.isCurrent?.() === true && !pending.current });
        model.current = created; dirty.current = Boolean(old);
        setEditing({ source: created.source, metadata: created.metadata, generation, baselineSource, baselineFingerprint });
        setNotice(""); guard.current?.changed();
      } catch (error) { setNotice(error.message || "无法开始编辑"); }
    }
    async function saveEdit() {
      if (!model.current || !editing || saving || conflict || !dirty.current) return;
      const operationId = crypto.randomUUID(); pending.current = operationId; setSaving(true); model.current.setEditable(false); guard.current?.changed();
      try {
        const baseline = inspectNativeSource(editing.baselineSource, metadata);
        const previous = new Map(baseline.regions.map(region => [region.id, JSON.stringify(region.document)]));
        const regions = model.current.documents().filter(region => previous.get(region.id) !== JSON.stringify(region.document));
        if (!regions.length) { closeEditor(); return; }
        await api.save({ id: threadId, messageId, referenceIndex: -1, operationId, expectedText: editing.baselineSource,
          metadataFingerprint: editing.baselineFingerprint, regions });
        if (pending.current === operationId) { closeEditor(); setNotice("已保存"); }
      } catch (error) {
        if (pending.current !== operationId) return;
        pending.current = null; setSaving(false); model.current?.setEditable(true); guard.current?.changed();
        setNotice(error.message || "编辑未保存，草稿已保留");
      }
    }
    async function cancelEdit() {
      const operationId = pending.current;
      if (operationId) { try { await api?.cancel?.({ id: threadId, messageId, operationId }); } catch (error) { setNotice(error.message || "取消保存失败"); return; } }
      closeEditor(); setNotice("");
    }
    if (!presentation?.available) {
      initializeButton();
      return h(React.Fragment, {}, presentation ? h("div", { className: "text-text/60 text-sm", role: "status" },
        "已编辑动态内容暂时无法显示，源数据已保留") : h(DefaultNativeRenderer, props),
      identity && (editing || restored) ? h("div", { className: "mt-2 flex items-center gap-2" },
        h("span", { className: "text-text/60 text-sm", role: "status" }, "未保存编辑已保留"),
        h(OriginalButton, { type: "button", color: "ghost", onClick: cancelEdit, children: "取消未保存编辑" })) : null);
    }
    // er initializes the context component; Pn initializes original rich text
    // renderers. Their lazy loaders are preserved, and Tt/CDN is not invoked.
    original.n(); original.i();
    initializeButton();
    const controls = identity && api && presentation.available ? h("div", { className: "mt-2 flex items-center gap-2" },
      editing ? h(React.Fragment, {}, h(OriginalButton, { type: "button", color: "secondary", disabled: saving || conflict || !dirty.current,
        onClick: saveEdit, children: saving ? "正在保存…" : "保存" }), h(OriginalButton, { type: "button", color: "ghost", onClick: cancelEdit, children: "取消" }))
        : h(OriginalButton, { type: "button", color: "ghost", onClick: beginEdit, children: restored ? "继续编辑文本" : "编辑文本" }),
      !editing && restored ? h(OriginalButton, { type: "button", color: "ghost", onClick: cancelEdit, children: "取消未保存编辑" }) : null,
      h("span", { className: "text-text/60 text-sm", role: "status" }, conflict ? "回复已变化，未保存草稿仍保留" : notice || (dirty.current ? "未保存" : editing ? "编辑草稿" : ""))) : null;
    return h(OriginalScopeProvider, { scope: original.reaOriginalPageDilScope,
      value: { id: reference.id, payload: nativeProgram } },
      h(original.reaOriginalPageDilContext, { value: textContext }),
      h(DefaultNativeRenderer, { ...props, dil: presentation.projection.code, constants: presentation.program.constants, components }), controls);
  }
  return { Context, Renderer };
}
