// Read the original Walnut protobuf model. The Office bytes and all visual
// formatting remain available to the original preview panels separately.
const values = value => Array.isArray(value) ? value : value && typeof value === "object" ? Object.values(value) : [];
const scalar = value => value == null ? "" : typeof value === "object" ? JSON.stringify(value) : String(value);
function paragraphText(paragraph) {
  const inline = paragraph?.inlineNodes ?? [];
  if (inline.some(node => node.textRun?.text != null || node.math)) return inline.map(node =>
    node.textRun?.text ?? (node.math ? `[数学公式 ${scalar(node.math)}]` : "")).join("");
  return (paragraph?.runs ?? []).map(run => run.text ?? "").join("");
}
function elementText(elements, depth = 0) {
  if (depth > 64) throw Error("Office 文档嵌套层级过深，请简化文档后添加");
  const output = [];
  for (const element of elements ?? []) {
    for (const paragraph of element.paragraphs ?? []) {
      const text = paragraphText(paragraph);
      if (text) output.push((paragraph.bulletCharacter ? paragraph.bulletCharacter + " " : "") + text);
    }
    if (element.table) {
      output.push("[表格]");
      for (const row of element.table.rows ?? []) output.push((row.cells ?? []).map(cell => {
        const text = cell.elements?.length ? elementText(cell.elements, depth + 1)
          : cell.paragraphs?.length ? cell.paragraphs.map(paragraphText).join("\n") : cell.text ?? "";
        return text.replace(/\r?\n/g, " / ");
      }).join("\t"));
      output.push("[表格结束]");
    }
    if (element.codeBlock) output.push(`[代码]\n${element.codeBlock.code ?? element.codeBlock.text ?? ""}`);
    if (element.image || element.imageReference) output.push("[嵌入图片：保留在原文件与原格式预览中，未作为模型图像输入]");
    if (element.children?.length) output.push(elementText(element.children, depth + 1));
  }
  return output.join("\n");
}
export function officeModelText(importKind, proto, maxChars = 200000) {
  const blocks = []; let length = 0;
  function append(text) {
    if (!text) return;
    length += text.length + (blocks.length ? 2 : 0);
    if (length > maxChars) throw Error("单个 Office 文件的可读内容不能超过 200,000 字符，请拆分后添加");
    blocks.push(text);
  }
  let sections = 0, sheets = 0, slides = 0;
  if (importKind === "docx") {
    const source = proto.sections?.length ? proto.sections : [{ elements: proto.elements }];
    sections = source.length;
    source.forEach((section, index) => {
      append(`--- 文档节 ${index + 1} ---`);
      for (const [key, label] of [["header", "页眉"], ["firstHeader", "首页页眉"]]) {
        const text = elementText(section[key]?.elements); if (text) append(`[${label}]\n${text}`);
      }
      append(elementText(section.elements));
      for (const [key, label] of [["footer", "页脚"], ["firstFooter", "首页页脚"]]) {
        const text = elementText(section[key]?.elements); if (text) append(`[${label}]\n${text}`);
      }
    });
    for (const [key, label] of [["footnotes", "脚注"], ["endnotes", "尾注"], ["comments", "批注"]]) {
      for (const note of values(proto[key])) {
        const text = elementText(note.elements) || note.paragraphs?.map(paragraphText).join("\n") || note.text || note.message;
        if (text) append(`[${label} ${note.id ?? ""}]\n${text}`);
      }
    }
  } else if (importKind === "pptx") {
    slides = proto.slides?.length ?? 0;
    for (const [index, slide] of (proto.slides ?? []).entries()) {
      append(`--- 幻灯片 ${index + 1} ---`);
      append(elementText(slide.elements));
      const notes = elementText(slide.notesSlide?.elements);
      if (notes) append(`[演讲者备注]\n${notes}`);
    }
  } else if (importKind === "xlsx") {
    sheets = proto.sheets?.length ?? 0;
    for (const [index, sheet] of (proto.sheets ?? []).entries()) {
      append(`--- 工作表 ${index + 1}：${sheet.name ?? ""} ---`);
      for (const row of sheet.rows ?? []) for (const cell of row.cells ?? []) {
        const rich = cell.paragraphs?.map(paragraphText).join("\n");
        const content = rich || scalar(cell.value);
        if (content || cell.formula) append(`${cell.address ?? "?"}\t${content}${cell.formula ? `\t公式 =${cell.formula}` : ""}`);
      }
      for (const merge of sheet.mergedCells ?? []) append(`[合并单元格 ${scalar(merge)}]`);
      if (sheet.drawings?.length) append("[工作表绘图：保留在原文件与原格式预览中，未作为模型图像输入]");
    }
  } else throw Error("不支持的 Office 文件类型");
  for (const chart of values(proto.charts)) append(`[图表数据]\n${scalar(chart)}`);
  const text = blocks.join("\n\n");
  if (!text.trim() || !((importKind === "docx" && sections) || (importKind === "xlsx" && sheets) || (importKind === "pptx" && slides))) throw Error("Office 文件没有可读取的内容");
  return { text, extraction: { method: "walnut-structure-v1", importKind, sections, sheets, slides, chars: text.length, textOnly: true } };
}
