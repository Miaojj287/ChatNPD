"use strict";
const fs = require("node:fs");
const path = require("node:path");
const { createHash } = require("node:crypto");
const MAX_FILES = 10;
const MAX_FILE_BYTES = 20 * 1024 * 1024;
const MAX_TOTAL_FILE_BYTES = 50 * 1024 * 1024;
const MAX_FILE_TEXT = 200000;
const MAX_TOTAL_FILE_TEXT = 600000;
const MAX_PDF_PAGES = 100;
const OFFICE_MIME = { docx: "application/vnd.openxmlformats-officedocument.wordprocessingml.document", xlsx: "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet", pptx: "application/vnd.openxmlformats-officedocument.presentationml.presentation" };
const TEXT_EXTENSIONS = new Set("txt md markdown csv tsv json jsonl yaml yml xml html htm css scss js mjs cjs ts tsx jsx py c cpp cc h hpp java go rs sh bash zsh sql toml ini log r rb vue svelte swift kt kts dart tex".split(" "));
const hash = value => createHash("sha256").update(value).digest("hex");
const validId = value => typeof value === "string" && /^[0-9a-f-]{36}$/.test(value);
function fileKind(name, bytes) {
  if (typeof name !== "string" || !name.trim() || name.length > 255 || /[\r\n\0/\\]/.test(name)) throw Error("文件附件名称无效");
  const extension = name.toLowerCase().split(".").at(-1);
  if (OFFICE_MIME[extension]) {
    if (bytes.length < 4 || bytes.readUInt32LE(0) !== 0x04034b50) throw Error("Office 内容与文件类型不一致，请使用标准无密码的 DOCX、XLSX 或 PPTX 文件");
    return extension;
  }
  const pdf = /^%PDF-\d\.\d/.test(bytes.subarray(0, 8).toString("ascii"));
  if (extension === "pdf") { if (!pdf) throw Error("PDF 内容与文件类型不一致"); return "pdf"; }
  // Like the original composer (any file type; files it cannot read as documents
  // go to code interpreter): readable UTF-8/UTF-16 text is sent as text, every
  // other file is kept as a data file the python tool reads from ./inputs/.
  if (!pdf && readableText(bytes)) return "text";
  return "data";
}
function readableText(bytes) {
  try { const { text } = decodeText(bytes); return text.trim().length > 0 && text.length <= MAX_FILE_TEXT; } catch { return false; }
}
const DATA_MIME = "application/octet-stream";
const dataText = (name, bytes) => `数据文件 ${name.trim()}，${bytes} 字节；模型不直接读取内容，可用 python 工具读取 ./inputs/${name.trim()}`;
function decodeText(bytes) {
  let encoding = "utf-8", offset = 0;
  if (bytes[0] === 255 && bytes[1] === 254) { encoding = "utf-16le"; offset = 2; }
  else if (bytes[0] === 254 && bytes[1] === 255) { encoding = "utf-16be"; offset = 2; }
  else if (bytes[0] === 239 && bytes[1] === 187 && bytes[2] === 191) offset = 3;
  let text;
  try { text = new TextDecoder(encoding, { fatal: true }).decode(bytes.subarray(offset)); }
  catch { throw Error("无法读取文件编码，请另存为 UTF-8 或带 BOM 的 UTF-16 文本"); }
  if (text.includes("\0") || /[\x01-\x08\x0b\x0e-\x1f]/.test(text)) throw Error("这个文件包含二进制内容，请导出为 PDF 或纯文本");
  return { text, encoding };
}
function checkedText(text) {
  if (typeof text !== "string" || text.includes("\0") || text.length > MAX_FILE_TEXT) throw Error("单个文件可供 Chat 读取的文本不能超过 200,000 字符，请拆分后添加");
  if (!text.trim()) throw Error("文件没有可供 Chat 读取的文本；扫描 PDF 请先进行 OCR 或添加页面图片");
  return text;
}
function validateFiles(input = []) {
  if (!Array.isArray(input) || input.length > MAX_FILES) throw Error("每条消息最多可附加 10 个文件");
  const ids = new Set(); let total = 0, totalText = 0;
  return input.map(file => {
    if (!file || !validId(file.id) || ids.has(file.id)) throw Error("文件附件标识无效"); ids.add(file.id);
    if (typeof file.dataUrl !== "string" || file.dataUrl.length > Math.ceil(MAX_FILE_BYTES * 4 / 3) + 256) throw Error("最多可附加 20 MB 的文件");
    const match = /^data:([^;,]+);base64,([A-Za-z0-9+/]+={0,2})$/.exec(file.dataUrl);
    if (!match) throw Error("文件附件格式无效");
    const content = Buffer.from(match[2], "base64");
    if (!content.length || content.length > MAX_FILE_BYTES || content.toString("base64") !== match[2]) throw Error("文件附件大小或内容无效");
    total += content.length; if (total > MAX_TOTAL_FILE_BYTES) throw Error("每条消息的文件总大小不能超过 50 MB");
    const kind = fileKind(file.name, content), mime = OFFICE_MIME[kind] ?? (kind === "pdf" ? "application/pdf" : kind === "data" ? DATA_MIME : "text/plain");
    if (match[1] !== mime) throw Error("文件内容与格式不一致");
    let text, extraction;
    if (kind === "data") {
      text = dataText(file.name, content.length); extraction = { method: "data-file-v1", chars: text.length };
    } else if (kind === "text") {
      const decoded = decodeText(content); text = checkedText(decoded.text);
      extraction = { method: "text-decode-v1", encoding: decoded.encoding, chars: text.length };
    } else if (kind === "pdf") {
      text = checkedText(file.text);
      if (file.extraction?.method !== "pdfjs-text-v1" || !Number.isSafeInteger(file.extraction.pages) || file.extraction.pages < 1 || file.extraction.pages > MAX_PDF_PAGES) throw Error("PDF 文本提取信息无效，请重新添加文件");
      extraction = { method: "pdfjs-text-v1", pages: file.extraction.pages, chars: text.length, textOnly: true };
    } else {
      text = checkedText(file.text);
      if (file.extraction?.method !== "walnut-structure-v1" || file.extraction.importKind !== kind || ["sections", "sheets", "slides"].some(key => !Number.isSafeInteger(file.extraction[key]) || file.extraction[key] < 0 || file.extraction[key] > 10000)) throw Error("Office 解析信息无效，请重新添加文件");
      const count = file.extraction[kind === "docx" ? "sections" : kind === "xlsx" ? "sheets" : "slides"];
      if (!count) throw Error("Office 文件没有可读取的内容");
      extraction = { method: "walnut-structure-v1", importKind: kind, sections: file.extraction.sections, sheets: file.extraction.sheets, slides: file.extraction.slides, chars: text.length, textOnly: true };
    }
    totalText += text.length; if (totalText > MAX_TOTAL_FILE_TEXT) throw Error("每条消息的文件文本总量不能超过 600,000 字符，请减少附件");
    return { id: file.id, name: file.name.trim(), kind, mime, bytes: content.length, sha256: hash(content), textSha256: hash(Buffer.from(text, "utf8")), extraction, dataUrl: file.dataUrl, text, content };
  });
}
function createFileStore(home) {
  const directory = path.join(home, "rea-chat-files-v1");
  function locations(file) {
    if (!file || !validId(file.id) || !["application/pdf", "text/plain", DATA_MIME, ...Object.values(OFFICE_MIME)].includes(file.mime)) throw Error("文件附件记录无效");
    return [path.join(directory, `${file.id}.original`), path.join(directory, `${file.id}.text`)];
  }
  function save(input) {
    const files = validateFiles(input);
    if (files.length) {
      const existing = fs.lstatSync(directory, { throwIfNoEntry: false });
      if (existing && (!existing.isDirectory() || existing.isSymbolicLink())) throw Error("文件附件目录不可用");
      try { fs.mkdirSync(directory, { recursive: true, mode: 0o700 }); } catch { throw Error("文件附件保存失败，请检查存储空间"); }
    }
    return files.map(({ content, dataUrl, text, ...file }) => {
      const names = locations(file), payloads = [content, Buffer.from(text, "utf8")], digests = [file.sha256, file.textSha256];
      for (let index = 0; index < names.length; index += 1) {
        try {
          const existing = fs.lstatSync(names[index], { throwIfNoEntry: false });
          if (existing) {
            if (!existing.isFile() || existing.isSymbolicLink() || existing.size > (index ? MAX_FILE_TEXT * 4 : MAX_FILE_BYTES) || hash(fs.readFileSync(names[index])) !== digests[index]) throw Error("attachment-conflict");
          } else fs.writeFileSync(names[index], payloads[index], { flag: "wx", mode: 0o600 });
        } catch { throw Error("文件附件保存失败或与已有附件不同，原文件保留"); }
      }
      return file;
    });
  }
  function load(file) {
    try {
      const names = locations(file), buffers = names.map((name, index) => {
        const stat = fs.lstatSync(name);
        if (!stat.isFile() || stat.isSymbolicLink() || stat.size > (index ? MAX_FILE_TEXT * 4 : MAX_FILE_BYTES)) throw Error("attachment-unavailable");
        return fs.readFileSync(name);
      });
      if (buffers[0].length !== file.bytes || hash(buffers[0]) !== file.sha256 || hash(buffers[1]) !== file.textSha256) throw Error("attachment-corrupt");
      const text = buffers[1].toString("utf8");
      const [checked] = validateFiles([{ ...file, text, dataUrl: `data:${file.mime};base64,${buffers[0].toString("base64")}` }]);
      if (checked.textSha256 !== file.textSha256 || checked.extraction.chars !== file.extraction?.chars) throw Error("attachment-corrupt");
      const { content, ...result } = checked; return result;
    } catch { throw Error("文件附件不可用或校验失败，原文件保留，请重新添加"); }
  }
  function hydrate(thread, { strict = false } = {}) {
    const files = values => (values ?? []).map(file => { try { return load(file); } catch (error) { if (strict) throw error; return { ...file, dataUrl: null, text: null, error: "文件附件不可用或校验失败" }; } });
    return { ...thread, draftFiles: files(thread.draftFiles), messages: thread.messages.map(message => ({ ...message, files: files(message.files) })) };
  }
  return { save, load, hydrate };
}
function withFileText(messages) {
  return messages.map(message => {
    if (!message.files?.length) return message;
    if (message.role !== "user") throw Error("文件仅可作为用户输入");
    const files = validateFiles(message.files);
    const blocks = files.map(file => {
      const source = file.kind === "pdf" ? `PDF.js 提取文本，共 ${file.extraction.pages} 页；未读取页面图片，也未进行 OCR`
        : OFFICE_MIME[file.kind] ? `${file.kind.toUpperCase()} 原格式结构文本；包含表格、单元格或备注等可读内容；原件与格式保留，嵌入图片未作为模型图像输入` : `完整文本，${file.extraction.encoding}`;
      if (file.kind === "data") return `【用户文件：${file.name}；数据文件，${file.bytes} 字节，未作为文本读取。需要时用 python 工具读取 ./inputs/${file.name}（原件副本）】`;
      return `【用户文件：${file.name}；${source}】\n${file.text}\n【用户文件文本结束】`;
    });
    return { ...message, text: [message.text, ...blocks].filter(Boolean).join("\n\n") };
  });
}
module.exports = { MAX_FILES, MAX_FILE_BYTES, MAX_TOTAL_FILE_BYTES, MAX_FILE_TEXT, MAX_TOTAL_FILE_TEXT, MAX_PDF_PAGES, TEXT_EXTENSIONS, OFFICE_MIME, fileKind, decodeText, validateFiles, createFileStore, withFileText };
