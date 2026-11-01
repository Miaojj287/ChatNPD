"use strict";
const { validateImages } = require("./rea-chat-modes-images.cjs");
const { validateFiles } = require("./rea-chat-modes-files.cjs");

const MAX_DRAFT_TEXT = 1024 * 1024;
const MAX_DRAFT_SOURCES = 32;
const sourceFields = ["sourceId", "serverName", "toolName", "messageId", "callId", "connectionRevision"];
const object = value => value != null && typeof value === "object" && !Array.isArray(value);
const validId = value => typeof value === "string" && value.length > 0 && value.length <= 256 && !/[\0\r\n]/.test(value);
const attachmentId = value => typeof value === "string" && /^[0-9a-f-]{36}$/.test(value);
const sameIds = (left, right) => left.length === right.length && left.every((value, index) => value === right[index]);

function fail(code, message) { return Object.assign(Error(message), { code }); }
function checkedText(value) {
  if (typeof value !== "string" || value.length > MAX_DRAFT_TEXT || value.includes("\0")) throw fail("MCP_APP_DRAFT_INVALID", "插件草稿文字无效或超过输入上限");
  return value;
}
function ids(values) {
  if (!Array.isArray(values) || !values.every(item => object(item) && attachmentId(item.id))) throw fail("MCP_APP_DRAFT_INVALID", "插件草稿附件记录无效");
  return values.map(item => item.id);
}
function expectedIds(values) {
  if (!Array.isArray(values) || !values.every(attachmentId)) throw fail("MCP_APP_DRAFT_INVALID", "插件草稿预期附件标识无效");
  return values;
}
function checkedSource(value) {
  if (!object(value) || value.source !== "mcp_app" || value.untrusted !== true || !sourceFields.every(key => validId(value[key]))
      || typeof value.resourceUri !== "string" || !value.resourceUri.startsWith("ui://") || value.resourceUri.length > 4096 || /[\0\r\n]/.test(value.resourceUri)) {
    throw fail("MCP_APP_DRAFT_SOURCE", "插件草稿来源尚未由当前聊天确认");
  }
  return { source: "mcp_app", sourceId: value.sourceId, untrusted: true, serverName: value.serverName,
    toolName: value.toolName, messageId: value.messageId, callId: value.callId,
    resourceUri: value.resourceUri, connectionRevision: value.connectionRevision };
}
function sources(current) {
  const values = current.draftMcpAppSources ?? [];
  if (!Array.isArray(values) || values.length > MAX_DRAFT_SOURCES) throw fail("MCP_APP_DRAFT_SOURCE", "已保存的插件草稿来源记录无效");
  return values.map(checkedSource);
}
function loadAttachments(values, store) {
  if (values.length && typeof store?.load !== "function") throw fail("MCP_APP_DRAFT_INVALID", "原草稿附件读取入口不可用");
  // Do not turn missing/corrupt original attachments into an empty list.
  // The existing stores' load methods verify the real bytes and digests.
  return values.map(value => store.load(value));
}

/** Pure preparation only. Root supplies a store-read current thread and a
 * source returned by its authenticated MCP session; no renderer source is
 * accepted by the IPC caller. Root owns lifecycle checks and one transaction.
 */
function appendMcpDraft({ current, expected, text, images = [], files = [], source, imageStore, fileStore }) {
  if (!object(current) || !object(expected)) throw fail("MCP_APP_DRAFT_INVALID", "插件草稿当前状态无效");
  const draft = checkedText(current.draft ?? ""), nextText = checkedText(text);
  const originalImages = current.draftImages ?? [], originalFiles = current.draftFiles ?? [];
  if (draft !== checkedText(expected.text) || !sameIds(ids(originalImages), expectedIds(expected.imageIds))
      || !sameIds(ids(originalFiles), expectedIds(expected.fileIds))) {
    throw fail("MCP_APP_DRAFT_CHANGED", "草稿已变化，请检查当前输入后重新追加插件内容");
  }
  if (!Array.isArray(images) || !Array.isArray(files)) throw fail("MCP_APP_DRAFT_INVALID", "插件草稿附件无效");
  const nextSource = checkedSource(source), oldSources = sources(current);
  const draftMcpAppSources = [...oldSources.filter(value => value.sourceId !== nextSource.sourceId), nextSource];
  if (draftMcpAppSources.length > MAX_DRAFT_SOURCES) throw fail("MCP_APP_DRAFT_LIMIT", "一条草稿最多保留 32 个插件来源，请先发送或整理当前草稿");
  // Match original Qo -> updateLiteralText: no-op for empty appended text,
  // otherwise exactly one newline after any existing persisted text.
  const combinedText = nextText.length ? (draft.length ? `${draft}\n${nextText}` : nextText) : draft;
  checkedText(combinedText);
  const draftImages = validateImages([...loadAttachments(originalImages, imageStore), ...images]);
  const draftFiles = validateFiles([...loadAttachments(originalFiles, fileStore), ...files]);
  return { draft: combinedText, draftImages, draftFiles, draftMcpAppSources };
}

/** Only store-owned provenance is read here. Edited text or changed attachment
 * identity/order does not inherit the previous draft's plugin attribution.
 */
function draftMessageSources(current, { text, images = [], files = [] } = {}) {
  try {
    if (!object(current) || checkedText(text).trim() !== checkedText(current.draft ?? "").trim()
        || !sameIds(ids(images), ids(current.draftImages ?? []))
        || !sameIds(ids(files), ids(current.draftFiles ?? []))) return [];
    return sources(current);
  } catch { return []; }
}

module.exports = { appendMcpDraft, draftMessageSources };
