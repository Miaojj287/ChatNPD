/** CSV/TSV materialization for the existing workbook and ArtifactDocument controller. */
import { c as parseSheetAddress, n as formatRange, o as parseRange, r as initializeAddressUtils } from "./address-utils-7bbbc06d8767.js";
initializeAddressUtils();

export function editableWorkbookSourceFormat(format) {
  return format === "xlsx" || format === "csv" || format === "tsv";
}

export function workbookFileSourceFormat(path) {
  return /\.csv$/i.test(path) ? "csv" : /\.tsv$/i.test(path) ? "tsv" : "xlsx";
}

export function isDelimitedWorkbookSource(format) {
  return format === "csv" || format === "tsv";
}

function sourceTextStyle(bytes) {
  const source = new Uint8Array(bytes);
  const bom = source[0] === 239 && source[1] === 187 && source[2] === 191;
  const text = new TextDecoder("utf-8", { fatal: true }).decode(source);
  let quoted = false, newline;
  for (let i = 0; i < text.length; i++) {
    if (text[i] === '"') {
      if (quoted && text[i + 1] === '"') { i++; continue; }
      quoted = !quoted;
    } else if (!quoted && (text[i] === "\r" || text[i] === "\n")) {
      newline = text[i] === "\r" && text[i + 1] === "\n" ? "\r\n" : text[i];
      break;
    }
  }
  return { bom, newline: newline ?? "\n", trailingNewline: /(?:\r\n|\r|\n)$/.test(text) };
}

function cellText(value, formula) {
  if (typeof formula === "string" && formula.length > 0) return formula.startsWith("=") ? formula : `=${formula}`;
  if (value == null) return "";
  if (typeof value === "string" || typeof value === "number" && Number.isFinite(value)) return String(value);
  if (typeof value === "boolean") return value ? "TRUE" : "FALSE";
  throw Error("This cell value cannot be saved in a delimited workbook file.");
}

export function encodeDelimitedWorkbookSource(workbook, { format, sourceBytes }) {
  if (!isDelimitedWorkbookSource(format)) throw Error("Delimited workbook format is unavailable.");
  const sheets = workbook.worksheets.items;
  if (sheets.length !== 1) throw Error("CSV and TSV files can store one worksheet. Export XLSX to keep all worksheets.");
  const style = sourceTextStyle(sourceBytes), sheet = sheets[0], used = sheet.getUsedRange();
  let text = "";
  if (used != null) {
    const parsed = parseRange(parseSheetAddress(used.address).ref);
    if (parsed == null) throw Error("The workbook used range is unavailable.");
    const { endRow, endCol } = parsed.bounds;
    if ((endRow + 1) * (endCol + 1) > 1_000_000) throw Error("This range is too large to save as CSV or TSV. Export XLSX instead.");
    const range = sheet.getRange(formatRange({ startRow: 0, startCol: 0, endRow, endCol }));
    const values = range.values, formulas = range.formulas, separator = format === "tsv" ? "\t" : ",";
    const quote = value => value.includes(separator) || /["\r\n]/.test(value) ? `"${value.replaceAll('"', '""')}"` : value;
    text = values.map((row, r) => row.map((value, c) => quote(cellText(value, formulas[r]?.[c]))).join(separator)).join(style.newline);
    if (style.trailingNewline) text += style.newline;
  }
  const bytes = new TextEncoder().encode(`${style.bom ? "\uFEFF" : ""}${text}`);
  if (bytes.byteLength > 40 * 1024 * 1024) throw Error("This CSV or TSV file is too large to save.");
  return bytes;
}

export function workbookSourceSaveProblem(format, language = "en") {
  const name = format.toUpperCase();
  return language.toLowerCase().startsWith("zh")
    ? `更改可能尚未写入 ${name} 文件。请保留此工作表并重试；多工作表或不支持的单元格值可导出为 XLSX。`
    : `Changes may not be written to the ${name} file. Keep this workbook open and try again; export XLSX for multiple worksheets or unsupported cell values.`;
}

/** Offer the original Artifact opener explicitly when text and table viewers both apply. */
export function workbookFileOpenMenuItems({ available, hostId = "local", path, threadId, workspaceRoot,
  openMode, isDirectory = false, isAttachmentPreview = false, isHistoricalVersion = false, language = "en", onOpen }) {
  if (!available || hostId !== "local" || openMode === "workspace" || isDirectory || isAttachmentPreview || isHistoricalVersion ||
      typeof threadId !== "string" || !/^[a-f0-9]{8}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{12}$/i.test(threadId) ||
      typeof workspaceRoot !== "string" || workspaceRoot.trim().length === 0 || typeof path !== "string" ||
      !isDelimitedWorkbookSource(workbookFileSourceFormat(path)) || typeof onOpen !== "function") return [];
  return [{ id: "workspace-file-open-as-workbook",
    message: { id: "workspaceFile.openAsWorkbook",
      defaultMessage: language.toLowerCase().startsWith("zh") ? "作为工作表打开" : "Open as worksheet",
      description: "Open a local CSV or TSV in the existing editable workbook Artifact viewer" },
    onSelect: () => onOpen() }];
}
