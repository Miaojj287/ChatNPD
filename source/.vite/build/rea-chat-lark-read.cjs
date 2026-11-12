"use strict";
// Feishu/Lark links through the user's own lark-cli (2026-11-12 agent parity).
// Embedded sheets in Feishu docs are drawn on canvas, so neither plain HTTP nor
// browser text extraction can read them. When the user pasted a Feishu link and
// lark-cli is installed and signed in, read the document and its embedded
// sheets through the official API with read-only commands.
const fs = require("node:fs"), path = require("node:path"), os = require("node:os");
const { execFile } = require("node:child_process");

const LARK_HOST = /(^|\.)(feishu\.cn|feishu\.net|larksuite\.com|larkoffice\.com)$/i;
const DOC_PATH = /^\/(docx|docs|wiki|doc)\//i;
const MAX_SHEETS = 8, MAX_ROWS = 300, MAX_COLS = 30, CALL_TIMEOUT_MS = 40000;

function isLarkDocument(url) { try { const u = new URL(url); return LARK_HOST.test(u.hostname) && DOC_PATH.test(u.pathname); } catch { return false; } }

function findCli(home, env = process.env) {
  const candidates = [];
  try {
    const registry = JSON.parse(fs.readFileSync(path.join(home, "rea-cli-plugins-v1.json"), "utf8"));
    for (const item of registry?.items ?? []) if (item?.builtin === "lark" && typeof item.command === "string") candidates.push(item.command);
  } catch {}
  const homeDir = env.HOME || os.homedir();
  candidates.push(path.join(homeDir, ".npm-global/bin/lark-cli"), "/opt/homebrew/bin/lark-cli", "/usr/local/bin/lark-cli");
  return candidates.find(file => { try { const s = fs.statSync(file); return s.isFile() && (s.mode & 0o111) !== 0; } catch { return false; } }) ?? null;
}

function run(cli, args, signal) {
  return new Promise((resolve, reject) => {
    const child = execFile(cli, args, { timeout: CALL_TIMEOUT_MS, maxBuffer: 16 * 1024 * 1024, env: { ...process.env, PATH: `${path.dirname(cli)}:/usr/bin:/bin:/usr/local/bin:/opt/homebrew/bin` } },
      (error, stdout) => {
        let parsed = null; try { parsed = JSON.parse(stdout); } catch {}
        if (parsed) return resolve(parsed);
        reject(Object.assign(Error(error?.message ?? "lark-cli 没有返回可读结果"), { code: "LARK_CLI" }));
      });
    signal?.addEventListener?.("abort", () => { try { child.kill("SIGKILL"); } catch {} }, { once: true });
  });
}

const cellText = cell => {
  const value = cell && typeof cell === "object" && "value" in cell ? cell.value : cell;
  if (value == null) return "";
  if (Array.isArray(value)) return value.map(part => typeof part === "object" ? part?.text ?? part?.link ?? "" : String(part)).join("");
  if (typeof value === "object") return String(value.text ?? value.link ?? JSON.stringify(value));
  return String(value);
};
function sheetMarkdown(result) {
  const rows = (result?.data?.ranges?.[0]?.cells ?? []).slice(0, MAX_ROWS).map(row => row.slice(0, MAX_COLS).map(cell => cellText(cell).replace(/\s*\n\s*/g, " ").replace(/\|/g, "\\|").trim()));
  while (rows.length && rows.at(-1).every(value => !value)) rows.pop();
  if (!rows.length) return "（空表格）";
  const width = Math.max(...rows.map(row => row.length));
  const pad = row => [...row, ...Array(width - row.length).fill("")];
  return [pad(rows[0]), Array(width).fill("---"), ...rows.slice(1).map(pad)].map(row => `| ${row.join(" | ")} |`).join("\n");
}

function createLarkReader({ home, cliPath = null } = {}) {
  async function read(url, { signal } = {}) {
    const cli = cliPath ?? findCli(home);
    if (!cli) return { available: false, reason: "lark-cli 未安装" };
    const fetched = await run(cli, ["docs", "+fetch", "--doc", url, "--doc-format", "markdown", "--as", "user"], signal);
    if (fetched?.ok !== true || typeof fetched?.data?.document?.content !== "string") {
      return { available: true, ok: false, reason: String(fetched?.error?.message ?? fetched?.message ?? "飞书接口没有返回文档内容").slice(0, 300) };
    }
    let content = fetched.data.document.content, sheets = 0, unreadSheets = 0;
    const tags = [...content.matchAll(/<sheet\s+sheet-id="([^"]+)"\s+token="([^"]+)"\s*><\/sheet>/g)];
    for (const [index, match] of tags.entries()) {
      let replacement;
      if (index >= MAX_SHEETS) { unreadSheets++; replacement = "（嵌入电子表格未读取：超出本次读取数量）"; }
      else {
        try {
          const cells = await run(cli, ["sheets", "+cells-get", "--spreadsheet-token", match[2], "--sheet-id", match[1], "--range", "A1:AD300", "--as", "user"], signal);
          if (cells?.ok === true) { replacement = sheetMarkdown(cells); sheets++; }
          else { unreadSheets++; replacement = "（嵌入电子表格未能读取）"; }
        } catch (error) { if (signal?.aborted) throw error; unreadSheets++; replacement = "（嵌入电子表格未能读取）"; }
      }
      content = content.replace(match[0], replacement);
    }
    const unreadBlocks = (content.match(/<(bitable|whiteboard|mindnote|board)\b/g) ?? []).length;
    const title = /^#\s+(.+)$/m.exec(content)?.[1]?.trim() ?? "";
    return { available: true, ok: true, title, content: content.trim(), sheets, unreadSheets, unreadBlocks, documentId: fetched.data.document.document_id ?? null };
  }
  return { read, isLarkDocument };
}

module.exports = { createLarkReader, isLarkDocument, findCli, sheetMarkdown };
