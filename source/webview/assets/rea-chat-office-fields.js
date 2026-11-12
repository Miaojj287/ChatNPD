import { n as initializeMarkdownEditor, t as MarkdownEditor } from "./writing-block-markdown-editor-bebfb6d252e5.js";
import { T6 as Button, tkt as initializeButton, D6 as initializeButtonStyles,
  GN as Menu, UN as Dropdown, XN as initializeMenu } from "./app-shared-2cae01273bae.js";
import { ChatOfficePreview } from "./rea-chat-office.js";
import { JM as createOriginalEditor, QM as createOriginalPmu } from "./app-initial-feb30b196d11.js";
import { jwt as OriginalPlugin } from "./app-shared-2cae01273bae.js";
import { createWorkbookNumberFormatControls } from "./rea-chat-workbook-format.js";

// The fixed original editor accepts an explicit parser/serializer contract.
// Office scalar fields are literal text, not Markdown documents. Keep its
// view, history, keyboard behavior and theme while disabling Markdown rules.
function createOfficePlainEditor(options){
  const base=createOriginalPmu(),schema=base.schema();
  const plain={schema:()=>schema,nodeViews:()=>base.nodeViews(),keymapPlugin:()=>base.keymapPlugin(),inputRulesPlugin:()=>new OriginalPlugin({}),
    parse:value=>schema.node("doc",null,String(value??"").split("\n").map(line=>schema.node("paragraph",null,line?[schema.text(line)]:[]))),
    serialize:doc=>{const lines=[];doc.forEach(node=>lines.push(node.textBetween(0,node.content.size,"\n","\n")));return lines.join("\n");}};
  return createOriginalEditor({...options,pmu:plain,handleDOMEvents:{paste(view,event){
    const text=event.clipboardData?.getData("text/plain");if(typeof text!=="string")return false;
    event.preventDefault();view.dispatch(view.state.tr.insertText(text));return true;
  }}});
}

export function createOfficeDocumentFields({ React }) {
  const h = React.createElement;
  return function OfficeDocumentFields({ file, content, editing, disabled, onChange, editorRef }) {
    initializeMarkdownEditor(); initializeButton(); initializeButtonStyles(); initializeMenu();
    const model = file.documentModel;
    const NumberFormatControls = React.useMemo(() => createWorkbookNumberFormatControls({ React }), [React]);
    const [selected, setSelected] = React.useState(() => model.fields.find(field => field.editable)?.id ?? model.fields[0]?.id),
      [menuOpen, setMenuOpen] = React.useState(false), [preview, setPreview] = React.useState(false), [revision, setRevision] = React.useState(0);
    const slides = model.kind === "pptx" ? model.presentation?.slides ?? [] : null;
    const [slideId, setSlideId] = React.useState(() => model.fields.find(field => field.id === selected)?.slidePart ?? slides?.[0]?.id),
      [slideMenuOpen, setSlideMenuOpen] = React.useState(false);
    const values = React.useRef(null), originalEditor = React.useRef(null), current = React.useRef(null), numberFormats = React.useRef(null);
    if (!values.current) values.current = new Map(JSON.parse(content).fields.map(row => [row.id, row.value]));
    if (!numberFormats.current) numberFormats.current = JSON.parse(content).numberFormats ?? [];
    current.current = { selected, editing, disabled, onChange };
    const field = model.fields.find(field => field.id === selected), value = values.current.get(selected) ?? field?.value ?? "";
    const slide = slides?.find(slide => slide.id === slideId), visibleFields = slides ? model.fields.filter(field => field.slidePart === slideId) : model.fields;
    const serialize = () => JSON.stringify({ version: 1, kind: model.kind,
      fields: model.fields.filter(field => field.editable).map(field => ({ id: field.id, value: values.current.get(field.id) ?? field.value })),
      ...(numberFormats.current.length ? { numberFormats: numberFormats.current } : {}) });
    function note(text, fieldId = selected) {
      const next = current.current;
      if (!next.editing || next.disabled || fieldId !== next.selected || !model.fields.find(field => field.id === fieldId)?.editable) return;
      values.current.set(next.selected, text); setRevision(value => value + 1); next.onChange(serialize());
    }
    function flush() {
      if (current.current.editing && field?.editable) note(originalEditor.current?.getMarkdown() ?? values.current.get(current.current.selected) ?? "");
      return serialize();
    }
    React.useLayoutEffect(() => {
      const api = { getMarkdown: flush };
      editorRef.current = api;
      return () => { if (editorRef.current === api) editorRef.current = null; };
    }, [selected, editing]);
    function select(id) {
      if (disabled) return;
      flush(); setSelected(id); setMenuOpen(false);
    }
    function selectSlide(id) {
      if (disabled || !slides?.some(slide => slide.id === id)) return;
      flush(); setSlideId(id); setSlideMenuOpen(false);
      setSelected(model.fields.find(field => field.slidePart === id && field.editable)?.id ?? model.fields.find(field => field.slidePart === id)?.id);
      setMenuOpen(false);
    }
    return h("div", { className: "flex min-h-0 min-w-0 flex-col gap-3", "data-chatnpd-office-field-editor": file.kind,
      "data-office-field-id": selected, "data-office-field-revision": revision,
      ...(slides ? { "data-office-slide-part": slideId, "data-office-slide-index": slide?.index, "data-office-shape-id": field?.shapeId } : {}) },
      h("p", { className: "text-xs text-tertiary" }, model.scope),
      model.calculation ? h("p", { className: "text-xs text-tertiary", role: "status", "data-office-calculation-status": model.calculation.status },
        model.calculation.status === "pending-recalculation"
          ? model.calculation.mode === "manual" ? "计算结果待更新：原手动计算模式保持，请在支持重算的 Office 应用中手动重算。" : "计算结果待更新：请在支持重算的 Office 应用中重算；本机尚未执行公式计算。"
          : model.calculation.status === "cached-from-file" ? "这里只显示原文件缓存结果，本机尚未执行公式计算。" : "这份工作簿没有公式。") : null,
      h("div", { className: "flex items-center gap-2" },
        slides ? h(Dropdown, { open: slideMenuOpen, onOpenChange: setSlideMenuOpen, disabled, contentWidth: "menuBounded",
          triggerButton: h(Button, { color: "secondary", disabled, "aria-label": "选择幻灯片", children: slide?.label ?? "选择幻灯片" }),
          children: h(Menu.RadioGroup, { value: slideId, children: slides.map(slide => h(Menu.RadioItem, {
            key: slide.id, value: slide.id, onSelect: () => selectSlide(slide.id), children: `${slide.label}${slide.fieldIds.length ? "" : " · 没有已有文字"}` })) }) }) : null,
        h(Dropdown, { open: menuOpen, onOpenChange: setMenuOpen, disabled: disabled || !visibleFields.length, contentWidth: "menuBounded",
          triggerButton: h(Button, { color: "secondary", disabled: disabled || !visibleFields.length, "aria-label": "选择Office文字或单元格", children: field?.label ?? "选择内容" }),
          children: h(Menu.RadioGroup, { value: selected, children: visibleFields.map(field => h(Menu.RadioItem, {
            key: field.id, value: field.id, onSelect: () => select(field.id), children: `${field.label}${field.editable ? "" : " · 只读"}` })) }) }),
        !editing ? h(Button, { color: "secondary", disabled, onClick: () => setPreview(true), children: "原格式预览" }) : null),
      field?.note ? h("p", { className: "text-xs text-tertiary", role: "status" }, field.note) : null,
      model.kind === "xlsx" && field ? h(NumberFormatControls, { key: `${file.id}:${file.sha256}:${field.part}`, model, selectedField: field, editing, disabled,
        pendingCount: numberFormats.current.length, onPrepare: edit => {
          if (!current.current.editing || current.current.disabled || numberFormats.current.length >= 16) return;
          flush(); numberFormats.current = [...numberFormats.current, edit]; setRevision(value => value + 1); current.current.onChange(serialize());
        }, onClear: () => {
          if (!current.current.editing || current.current.disabled) return;
          flush(); numberFormats.current = []; setRevision(value => value + 1); current.current.onChange(serialize());
        } }) : null,
      editing && field?.editable ? h("div", { className: "max-h-[45vh] min-h-32 overflow-y-auto" },
        h(MarkdownEditor, { ref: originalEditor, editorKey: `${file.id}:${file.sha256}:${selected}`,
          createEditor:createOfficePlainEditor,
          markdown: value, editable: !disabled, ariaLabel: `编辑 ${field.label}`, placeholder: "编辑已有内容", className: "min-h-32",
          editorClassName: "text-size-chat", onChange: text => note(text, selected) }))
        : h("pre", { className: "max-h-[45vh] min-h-16 overflow-y-auto whitespace-pre-wrap break-words text-size-chat select-text" }, value || "空内容"),
      editing && field?.type === "number" ? h("p", { className: "text-xs text-tertiary" }, "数值单元格保留原类型，填写数字。") : null,
      field?.type === "formula" ? h("p", { className: "text-xs text-tertiary", role: "status" },
        "公式以 = 开头；" + (field.calculationStatus === "pending-recalculation" ? "结果待重算。" : "本机未重算。")
        + (field.cachedValue !== "" ? "原文件缓存：" + field.cachedValue + "。" : "没有可用缓存结果。")) : null,
      field?.type === "formula-result" ? h("p", { className: "text-xs text-tertiary", role: "status" },
        field.calculationStatus === "pending-recalculation" ? "特殊公式结构保持只读，结果待重算。" : "特殊公式结构保持只读，这只是原文件缓存结果。") : null,
      editing && field?.type === "boolean" ? h("p", { className: "text-xs text-tertiary" }, "布尔单元格保留原类型，填写 0 或 1。") : null,
      editing && field?.type === "date" ? h("p", { className: "text-xs text-tertiary" }, "日期单元格保留原 ISO 日期格式。") : null,
      preview ? h(ChatOfficePreview, { React, jsx: h, jsxs: h, file, onClose: () => setPreview(false) }) : null);
  };
}
