import { OFFICE_MIME, parseChatOffice } from "./rea-chat-office.js";
import { ChatFileCards } from "./rea-chat-attachment-cards.js";
const MAX_FILES = 4, MAX_FILE_BYTES = 10 * 1024 * 1024, MAX_TOTAL_FILE_BYTES = 20 * 1024 * 1024;
const MAX_FILE_TEXT = 200000, MAX_TOTAL_FILE_TEXT = 600000, MAX_PDF_PAGES = 100;
const TEXT_EXTENSIONS = new Set("txt md markdown csv tsv json jsonl yaml yml xml html htm css scss js mjs cjs ts tsx jsx py c cpp cc h hpp java go rs sh bash zsh sql toml ini log r rb vue svelte swift kt kts dart tex".split(" "));
export const CHAT_FILE_ACCEPT = ".docx,.xlsx,.pptx,.pdf," + [...TEXT_EXTENSIONS].map(extension => `.${extension}`).join(",");
function checkedText(text) {
  if (text.length > MAX_FILE_TEXT) throw Error("单个文件可供 Chat 读取的文本不能超过 200,000 字符，请拆分后添加");
  if (!text.trim()) throw Error("文件没有可供 Chat 读取的文本；扫描 PDF 请先进行 OCR 或添加页面图片");
  if (text.includes("\0") || /[\x01-\x08\x0b\x0e-\x1f]/.test(text)) throw Error("这个文件包含二进制内容，请导出为 PDF 或纯文本");
  return text;
}
function decodeText(bytes) {
  let encoding = "utf-8", offset = 0;
  if (bytes[0] === 255 && bytes[1] === 254) { encoding = "utf-16le"; offset = 2; }
  else if (bytes[0] === 254 && bytes[1] === 255) { encoding = "utf-16be"; offset = 2; }
  else if (bytes[0] === 239 && bytes[1] === 187 && bytes[2] === 191) offset = 3;
  let text;
  try { text = new TextDecoder(encoding, { fatal: true }).decode(bytes.subarray(offset)); }
  catch { throw Error("无法读取文件编码，请另存为 UTF-8 或带 BOM 的 UTF-16 文本"); }
  return { text: checkedText(text), extraction: { method: "text-decode-v1", encoding, chars: text.length } };
}
export async function extractChatPdf(bytes) {
  let task, timer;
  try {
    const pdfjs = await import("./pdf-bdee6a2dd2ae.js");
    pdfjs.GlobalWorkerOptions.workerSrc = new URL("./pdf.worker.min-46513d3652c6.mjs", import.meta.url).href;
    task = pdfjs.getDocument({ data: bytes.slice(), isEvalSupported: false, disableAutoFetch: true, disableStream: true, useSystemFonts: false, stopAtErrors: true, enableXfa: false, verbosity: 0 });
    const deadline = new Promise((_, reject) => { timer = setTimeout(() => { void task.destroy().catch(() => {}); reject(Error("PDF 文本提取超时，请拆分文件后重试")); }, 30000); });
    return await Promise.race([(async () => {
      const document = await task.promise;
      if (!Number.isSafeInteger(document.numPages) || document.numPages < 1 || document.numPages > MAX_PDF_PAGES) throw Error("Chat 每个 PDF 最多读取 100 页，请拆分文件后添加");
      const pages = []; let chars = 0, readable = false;
      for (let index = 1; index <= document.numPages; index += 1) {
        const page = await document.getPage(index);
        const content = await page.getTextContent({ disableNormalization: false, includeMarkedContent: false });
        let text = "";
        for (const item of content.items) if (typeof item.str === "string") text += item.str + (item.hasEOL ? "\n" : " ");
        page.cleanup(); text = text.trim(); if (text) readable = true;
        const block = `--- 第 ${index} 页 ---\n${text || "[本页没有可提取的文本]"}`;
        chars += block.length + (pages.length ? 2 : 0);
        if (chars > MAX_FILE_TEXT) throw Error("单个 PDF 的提取文本不能超过 200,000 字符，请拆分后添加");
        pages.push(block);
      }
      if (!readable) throw Error("PDF 没有可提取的文本，可能是扫描文件；请先进行 OCR 或添加页面图片");
      const text = checkedText(pages.join("\n\n"));
      return { text, extraction: { method: "pdfjs-text-v1", pages: document.numPages, chars: text.length, textOnly: true } };
    })(), deadline]);
  } catch (error) {
    if (error?.name === "PasswordException") throw Error("这个 PDF 需要密码，请先导出无密码的副本后添加");
    if (/PDF|文件|文本|二进制/.test(error?.message ?? "") && !/Invalid PDF|format|fetch|request|worker|UnknownError/i.test(error.message)) throw error;
    throw Error("无法提取这个 PDF 的文本，请检查文件是否损坏或导出为普通 PDF 后重试");
  } finally { clearTimeout(timer); if (task) await task.destroy().catch(() => {}); }
}
export async function readChatFiles(files, existing = []) {
  if (existing.length + files.length > MAX_FILES) throw Error("每条 Chat 消息最多添加 4 个文件");
  let total = existing.reduce((sum, file) => sum + file.bytes, 0), chars = existing.reduce((sum, file) => sum + (file.extraction?.chars ?? 0), 0);
  const output = [];
  for (const file of files) {
    if (!file.size || file.size > MAX_FILE_BYTES) throw Error("单个文件不能为空或超过 10 MiB");
    if (!file.name?.trim() || file.name.length > 255 || /[\r\n\0/\\]/.test(file.name)) throw Error("文件附件名称无效");
    total += file.size; if (total > MAX_TOTAL_FILE_BYTES) throw Error("每条消息的文件总大小不能超过 20 MiB");
    const bytes = new Uint8Array(await file.arrayBuffer()), extension = file.name.toLowerCase().split(".").at(-1);
    const isPdf = /^%PDF-\d\.\d/.test(String.fromCharCode(...bytes.subarray(0, 8)));
    if (extension === "pdf" && !isPdf) throw Error("PDF 内容与文件类型不一致");
    if (extension !== "pdf" && !OFFICE_MIME[extension] && (isPdf || !TEXT_EXTENSIONS.has(extension))) throw Error("Chat 支持 DOCX、XLSX、PPTX、PDF、TXT、Markdown、代码和常见纯文本文件");
    if (OFFICE_MIME[extension] && (bytes.length < 4 || bytes[0] !== 80 || bytes[1] !== 75 || bytes[2] !== 3 || bytes[3] !== 4)) throw Error("Office 内容与文件类型不一致，请使用标准无密码的 DOCX、XLSX 或 PPTX 文件");
    const kind = OFFICE_MIME[extension] ? extension : extension === "pdf" ? "pdf" : "text", mime = OFFICE_MIME[kind] ?? (kind === "pdf" ? "application/pdf" : "text/plain");
    const parsed = OFFICE_MIME[kind] ? await parseChatOffice(bytes, kind) : kind === "pdf" ? await extractChatPdf(bytes) : decodeText(bytes);
    const extracted = { text: parsed.text, extraction: parsed.extraction };
    chars += extracted.text.length; if (chars > MAX_TOTAL_FILE_TEXT) throw Error("每条消息的文件文本总量不能超过 600,000 字符，请减少附件");
    const dataUrl = await new Promise((resolve, reject) => { const reader = new FileReader(); reader.onload = () => resolve(reader.result); reader.onerror = () => reject(Error("无法读取文件")); reader.readAsDataURL(new Blob([bytes], { type: mime })); });
    output.push({ id: crypto.randomUUID(), name: file.name, kind, mime, bytes: bytes.length, dataUrl, ...extracted });
  }
  return [...existing, ...output];
}
export function useChatFileDraft({ React, api, getThread, getText, onThreadCreated, onError }) {
  const [files, setFiles] = React.useState([]), [loading, setLoading] = React.useState(false), ref = React.useRef([]), picker = React.useRef(null), generation = React.useRef(0);
  React.useEffect(() => () => { generation.current += 1; }, []);
  function adopt(thread) { generation.current += 1; const next = thread?.draftFiles ?? []; ref.current = next; setFiles(next); setLoading(false); }
  function restore(next) { ref.current = next; setFiles(next); }
  async function persist(next, current) {
    let thread = getThread();
    if (!thread) { thread = await api.create(); if (generation.current !== current) return; onThreadCreated(thread); }
    await api.draft({ id: thread.id, text: getText(), files: next });
    if (generation.current === current) { ref.current = next; setFiles(next); }
  }
  async function add(selected) {
    if (!selected.length || loading) return;
    const current = ++generation.current; setLoading(true); onError("");
    try { const next = await readChatFiles(selected, ref.current); if (generation.current === current) await persist(next, current); }
    catch (error) { if (generation.current === current) onError(error.message ?? "无法添加文件"); }
    finally { if (generation.current === current) setLoading(false); if (picker.current) picker.current.value = ""; }
  }
  async function remove(id) {
    const current = ++generation.current; setLoading(true);
    try { await persist(ref.current.filter(file => file.id !== id), current); }
    catch (error) { if (generation.current === current) onError(error.message ?? "无法移除文件"); }
    finally { if (generation.current === current) setLoading(false); }
  }
  return { files, loading, picker, adopt, restore, clear: () => restore([]), add, remove };
}
export function ChatFilePicker({ jsx, jsxs, control, disabled }) {
  return jsxs("div", { className: "rea-chat-files-picker", children: [
    jsx("input", { ref: control.picker, type: "file", accept: CHAT_FILE_ACCEPT, multiple: true, disabled: disabled || control.loading, className: "rea-chat-files-file-input", tabIndex: -1, onChange: event => { void control.add(Array.from(event.target.files ?? [])); } }),
    jsx("button", { type: "button", className: "rea-chat-modes-button", disabled: disabled || control.loading, title: "DOCX、XLSX、PPTX、PDF、TXT、Markdown和代码；最多 4 个，单个 10 MiB，总计 20 MiB；Office 保留原格式预览，模型读取结构文本", "aria-label": "添加文件", onClick: () => control.picker.current?.click(), children: control.loading ? "读取文件内容…" : "添加文件" }),
  ] });
}
export function ChatFilePreviews({ React, jsx, jsxs, files, onRemove, disabled }) {
  return jsx(ChatFileCards, { React, jsx, jsxs, files, onRemove, disabled });
}
