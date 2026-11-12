"use strict";
const path = require("node:path"), fs=require("node:fs"), { execFileSync } = require("node:child_process");
const { createHash } = require("node:crypto");
const OFFICE_EDIT_BYTES = 10 * 1024 * 1024;
const OFFICE_EDIT_KINDS = new Set(["docx", "xlsx", "pptx"]);
const fail = message => { throw Object.assign(Error(message), { code: "DOCUMENT_EDIT_OFFICE" }); };
const sha = bytes => createHash("sha256").update(bytes).digest("hex");

function invokeOfficeEdit(bytes, kind, content) {
  if (!Buffer.isBuffer(bytes) || bytes.length < 1 || bytes.length > OFFICE_EDIT_BYTES || !OFFICE_EDIT_KINDS.has(kind)) fail("Office原件暂不支持编辑");
  const input = JSON.stringify({ operation: content === undefined ? "read" : "edit", kind,
    base64: bytes.toString("base64"), ...(content === undefined ? {} : { content }) });
  let output;
  try {
    // Electron reads the bundled ASAR member. An external Python process
    // cannot open an ASAR virtual path as a normal filesystem script.
    const script=fs.readFileSync(path.join(__dirname,"rea-chat-workbook-format.py"),"utf8")+"\n"+fs.readFileSync(path.join(__dirname,"rea-chat-office-edit.py"),"utf8");
    output = execFileSync("/usr/bin/python3", ["-I", "-c", script],
      { input, encoding: "utf8", timeout: 15000, maxBuffer: 24 * 1024 * 1024, windowsHide: true });
  } catch { fail("本机Office编辑处理器暂不可用，原件与已保存版本保持"); }
  let parsed;
  try { parsed = JSON.parse(output); } catch { fail("Office编辑结果无法核对，原件保持"); }
  if (!parsed.ok) fail(typeof parsed.error === "string" ? parsed.error : "Office文档暂无法编辑");
  const result = parsed.result, model = result?.model;
  if (!model || model.version !== 1 || model.kind !== kind || !Array.isArray(model.fields) || model.fields.length > 3000
    || typeof model.scope !== "string" || model.fields.some(field => typeof field.id !== "string" || typeof field.value !== "string"
      || typeof field.label !== "string" || typeof field.editable !== "boolean")) fail("Office文字字段无法核对");
  if (model.fields.some(field => field.type === "formula" && (typeof field.formula !== "string" || field.formula !== field.value
    || typeof field.cachedValue !== "string" || !["cached-from-file", "pending-recalculation"].includes(field.calculationStatus)))) fail("Office公式与原结果状态无法核对");
  if (model.fields.some(field => field.type === "formula-result" && (field.editable !== false || typeof field.cachedValue !== "string"
    || !["cached-from-file", "pending-recalculation"].includes(field.calculationStatus)))) fail("Office特殊公式结果状态无法核对");
  if (kind === "pptx") {
    const presentation = model.presentation, fields = new Map(model.fields.map(field => [field.id, field]));
    if (presentation?.version !== 1 || presentation.slideOrder !== "original-presentation-relationships"
      || presentation.structureEditing !== false || !Array.isArray(presentation.slides) || presentation.slides.length > 3000
      || new Set(presentation.slides.map(slide => slide.id)).size !== presentation.slides.length
      || presentation.slides.some((slide, index) => !/^ppt\/slides\/slide[1-9]\d*\.xml$/.test(slide.id ?? "")
        || slide.index !== index || typeof slide.label !== "string" || typeof slide.hidden !== "boolean"
        || !Array.isArray(slide.fieldIds) || new Set(slide.fieldIds).size !== slide.fieldIds.length
        || slide.fieldIds.some(id => fields.get(id)?.slidePart !== slide.id || fields.get(id)?.slideIndex !== index)
        || slide.editableCount !== slide.fieldIds.filter(id => fields.get(id)?.editable).length)
      || presentation.slides.flatMap(slide => slide.fieldIds).length !== model.fields.length
      || model.fields.some(field => field.part !== field.slidePart || !presentation.slides[field.slideIndex]?.fieldIds.includes(field.id)
        || !["shape", "table", "graphic", "group", "unknown"].includes(field.shapeKind)
        || [field.shapeId, field.shapeName].some(value => value !== null && (typeof value !== "string" || value.length > 180))
        || [field.paragraphIndex, field.runIndex].some(value => value !== null && (!Number.isSafeInteger(value) || value < 0))
        || field.tableCell !== null && (!Number.isSafeInteger(field.tableCell?.row) || field.tableCell.row < 0
          || !Number.isSafeInteger(field.tableCell?.column) || field.tableCell.column < 0))) fail("PPTX页面与原文字片段归属无法核对，原件保持");
  }
  const calculationState = kind === "xlsx" ? model.calculation : null;
  if (kind === "xlsx" && (!calculationState || calculationState.version !== 1 || calculationState.recalculated !== false || calculationState.engine !== "not-run"
    || !["pending-recalculation", "cached-from-file", "no-formulas"].includes(calculationState.status))) fail("Office计算状态无法核对");
  if (kind === "xlsx") {
    const formatting = model.workbookFormatting, ids = new Map(model.fields.map(field => [field.id, field]));
    const codes = new Map([[0,"General"],[1,"0"],[2,"0.00"],[3,"#,##0"],[4,"#,##0.00"],[9,"0%"],[10,"0.00%"]]);
    if (formatting?.version !== 1 || !["available", "unavailable"].includes(formatting.status) || typeof formatting.reason !== "string"
      || formatting.maxRangeCells !== 128 || formatting.maxEdits !== 16 || !Array.isArray(formatting.formats) || !Array.isArray(formatting.sheets)
      || formatting.formats.length > 7 || new Set(formatting.formats.map(format => format.id)).size !== formatting.formats.length
      || formatting.formats.some(format => !codes.has(format.id) || format.code !== codes.get(format.id) || typeof format.label !== "string")
      || formatting.sheets.some(sheet => typeof sheet.part !== "string" || typeof sheet.label !== "string" || !Array.isArray(sheet.fieldIds)
        || new Set(sheet.fieldIds).size !== sheet.fieldIds.length || sheet.fieldIds.some(id => ids.get(id)?.part !== sheet.part || ids.get(id)?.numberFormat?.available !== true))
      || model.fields.some(field => field.numberFormat != null && (typeof field.numberFormat.available !== "boolean"
        || !/^[A-Z]{1,3}[1-9]\d{0,6}$/.test(field.numberFormat.cell ?? "") || field.id !== field.part + ":cell:" + field.numberFormat.cell
        || !Number.isSafeInteger(field.numberFormat.styleIndex) || field.numberFormat.styleIndex < 0 || field.numberFormat.styleIndex >= 8192
        || !Number.isSafeInteger(field.numberFormat.numberFormatId) || field.numberFormat.numberFormatId < 0 || field.numberFormat.numberFormatId >= 65536
        || field.numberFormat.code !== null && (typeof field.numberFormat.code !== "string" || field.numberFormat.code.length > 2048)))) fail("工作簿数字格式与真实单元格归属无法核对");
  }
  const contentText = JSON.stringify({ version: 1, kind, fields: model.fields.filter(field => field.editable).map(({ id, value }) => ({ id, value })) });
  const readableText = model.fields.map(field => `${field.label}: ${field.value}${field.numberFormat?.code ? `（数字显示格式：${field.numberFormat.code}）` : ""}${field.note ? ` (${field.note})` : ""}`).join("\n");
  const artifact = result.base64 === undefined ? bytes : Buffer.from(result.base64, "base64");
  if (artifact.length < 1 || artifact.length > OFFICE_EDIT_BYTES || result.base64 !== undefined && artifact.toString("base64") !== result.base64) fail("Office编辑文件字节无法核对");
  return { bytes: artifact, sha256: sha(artifact), content: contentText, readableText, documentModel: model,
    changedParts: result.changedParts ?? [], removedParts: result.removedParts ?? [],
    ...(calculationState ? { calculationState } : {}),
    requiresRecalculation: result.requiresRecalculation === true || calculationState?.status === "pending-recalculation", unchanged: result.unchanged === true };
}
function parseOfficeEditContent(content, kind) {
  if (typeof content !== "string" || Buffer.byteLength(content) > 1024 * 1024) fail("Office保存文字超过本次大小限制");
  let value;
  try { value = JSON.parse(content); } catch { fail("Office保存字段不是完整记录，修改保持"); }
  if (value?.version !== 1 || value.kind !== kind || !Array.isArray(value.fields)) fail("Office保存字段格式无效");
  return value;
}
module.exports = { OFFICE_EDIT_BYTES, OFFICE_EDIT_KINDS, invokeOfficeEdit, parseOfficeEditContent };
