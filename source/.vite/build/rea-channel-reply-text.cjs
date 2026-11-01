"use strict";

const MAX_REPLY_BYTES = 1024 * 1024;
const API_PAGE_BYTES = 65536;
const replyError = (code, message) => Object.assign(new Error(message), { code });
function checkReplyText(text) {
  if (typeof text !== "string" || text.includes("\0")) throw replyError("reply_invalid", "回复文字无效，完整回复请在桌面聊天查看");
  for (const point of text) if (point.length === 1 && /[\uD800-\uDFFF]/.test(point)) throw replyError("reply_invalid", "回复包含无法传输的文字编码，请在桌面聊天查看");
  if (Buffer.byteLength(text, "utf8") > MAX_REPLY_BYTES) throw replyError("reply_too_large", "完整回复超过频道 1 MiB 文字上限，请在桌面聊天查看；不会截断或重复执行回合");
  return text;
}
function splitReplyText(text, { maxBytes, maxCodePoints = Infinity, maxParts = 1024 } = {}) {
  checkReplyText(text);
  if (!Number.isSafeInteger(maxBytes) || maxBytes < 4 || !Number.isSafeInteger(maxParts) || maxParts < 1 ||
      maxCodePoints !== Infinity && (!Number.isSafeInteger(maxCodePoints) || maxCodePoints < 1)) throw TypeError("Invalid reply split limits");
  const parts = []; let part = "", bytes = 0, points = 0, newline = 0;
  function emit() {
    const cut = newline >= part.length / 2 ? newline : part.length;
    parts.push(part.slice(0, cut)); part = part.slice(cut);
    if (parts.length >= maxParts && part) throw replyError("reply_part_limit", "回复超过当前平台的分段次数，完整回复保留在桌面聊天和频道 API；未截断或自动重发");
    bytes = Buffer.byteLength(part, "utf8"); points = [...part].length; newline = part.lastIndexOf("\n") + 1;
  }
  for (const point of text) {
    const size = Buffer.byteLength(point, "utf8");
    if (bytes + size > maxBytes || points + 1 > maxCodePoints) emit();
    part += point; bytes += size; points++; if (point === "\n") newline = part.length;
  }
  if (part) parts.push(part);
  if (parts.length > maxParts) throw replyError("reply_part_limit", "回复超过当前平台的分段次数，完整回复保留在桌面聊天和频道 API；未截断或自动重发");
  return parts;
}
async function sendReplyParts(parts, send, label) {
  let sentParts = 0;
  for (let index = 0; index < parts.length; index++) {
    try { await send(parts[index], index); sentParts++; }
    catch (cause) {
      throw Object.assign(replyError(sentParts ? "reply_partial" : "reply_failed",
        `${label}回复第 ${index + 1}/${parts.length} 段未确认：${cause?.message ?? "发送失败"}。完整回复保留在桌面聊天和频道 API；不会自动重发。`),
      { delivery: { sentParts, totalParts: parts.length, failedPart: index + 1 } });
    }
  }
  return { sentParts, totalParts: parts.length, complete: true };
}
function replyPage(text, { cursor = 0, pageBytes = API_PAGE_BYTES } = {}) {
  checkReplyText(text);
  if (!Number.isSafeInteger(cursor) || cursor < 0 || cursor > text.length ||
      cursor > 0 && /[\uD800-\uDBFF]/.test(text[cursor - 1]) && /[\uDC00-\uDFFF]/.test(text[cursor]) ||
      !Number.isSafeInteger(pageBytes) || pageBytes < 4 || pageBytes > API_PAGE_BYTES) throw replyError("reply_page_invalid", "回复分页参数无效，请使用返回的 nextCursor，page_bytes 范围为 4–65536");
  let end = cursor, bytes = 0;
  for (const point of text.slice(cursor)) { const size = Buffer.byteLength(point, "utf8"); if (bytes + size > pageBytes) break; bytes += size; end += point.length; }
  return { text: text.slice(cursor, end), pagination: { cursor, nextCursor: end < text.length ? end : null,
    complete: end === text.length, totalBytes: Buffer.byteLength(text, "utf8"), totalCharacters: text.length, pageBytes } };
}

module.exports = { MAX_REPLY_BYTES, API_PAGE_BYTES, checkReplyText, splitReplyText, sendReplyParts, replyPage };
