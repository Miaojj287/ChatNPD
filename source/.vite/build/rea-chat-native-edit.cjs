"use strict";

const path = require("node:path");
const { pathToFileURL } = require("node:url");
const { boundedClone, nativeMetadataFingerprint } = require("./rea-chat-dynamic-content.cjs");
let corePromise;
const loadCore = () => corePromise ??= import(pathToFileURL(path.resolve(__dirname, "../../webview/assets/rea-chat-native-edit-core.js")).href);
const fail = (code, message) => Object.assign(Error(message), { code });
const keyFor = (id, messageId) => `${id}:${messageId}`;

function installChatNativeEdits({ app, ipcMain, store, running, trusted, emit = (sender, value) => {
  if (!sender.isDestroyed()) sender.send("rea:chat:event", value);
} }) {
  const jobs = new Map();
  const current = input => {
    if (running.has(input.id)) throw fail("NATIVE_EDIT_BUSY", "请等待当前回复结束后编辑动态内容");
    const thread = store.read(input.id);
    if (thread.archived) throw fail("NATIVE_EDIT_ARCHIVED", "请先恢复这个归档聊天");
    const message = thread.messages.find(value => value.id === input.messageId && value.role === "assistant");
    if (!message || message.status === "streaming" || message.dynamicContentError || !message.dynamicContent?.model_dil_v2) throw fail("NATIVE_EDIT_TARGET", "这条动态回复当前不可编辑");
    if (message.text !== input.expectedText || nativeMetadataFingerprint(message.dynamicContent) !== input.metadataFingerprint) throw fail("NATIVE_EDIT_CONFLICT", "动态回复已变化，未保存编辑仍保留，请返回当前回复后重试");
    return { thread, message };
  };
  const checked = raw => {
    const input = boundedClone(raw);
    if (!input || typeof input.id !== "string" || !/^[0-9a-f-]{36}$/.test(input.id)
      || typeof input.messageId !== "string" || !input.messageId || input.messageId.length > 512
      || typeof input.operationId !== "string" || !/^[0-9a-f-]{36}$/.test(input.operationId)
      || typeof input.expectedText !== "string" || Buffer.byteLength(input.expectedText) > 262144
      || typeof input.metadataFingerprint !== "string" || input.metadataFingerprint.length > 128
      || input.referenceIndex !== -1 || !Array.isArray(input.regions) || !input.regions.length || input.regions.length > 64) throw fail("NATIVE_EDIT_INPUT", "动态内容编辑请求无效或过大");
    const ids = new Set();
    for (const region of input.regions) {
      if (!region || typeof region.id !== "string" || region.id.length > 128 || ids.has(region.id) || !region.document || typeof region.document !== "object") throw fail("NATIVE_EDIT_INPUT", "编辑区域标识无效");
      ids.add(region.id);
    }
    return input;
  };
  ipcMain.handle("rea:chat:native-edit:save", async (event, raw) => {
    trusted(event);
    const input = checked(raw), identity = keyFor(input.id, input.messageId);
    current(input);
    if (jobs.has(identity)) throw fail("NATIVE_EDIT_PENDING", "这条动态内容正在保存，请稍候");
    const controller = new AbortController(), job = { sender: event.sender, operationId: input.operationId, controller };
    jobs.set(identity, job);
    const destroyed = () => controller.abort(); event.sender.once("destroyed", destroyed);
    try {
      const core = await loadCore();
      if (controller.signal.aborted) throw fail("NATIVE_EDIT_CANCELED", "编辑保存已取消");
      const { message } = current(input);
      let edited = core.inspectNativeSource(message.text, message.dynamicContent);
      if (!edited.editable) throw fail("NATIVE_EDIT_SOURCE", "原始源映射或指纹无效，已保留原回复");
      for (const region of input.regions) {
        edited = core.editNativeSourceRegion({ source: edited.source, metadata: edited.metadata, regionId: region.id, document: region.document });
        if (!edited.editable) throw fail("NATIVE_EDIT_DOCUMENT", "编辑不符合原文档模板，原回复未修改");
      }
      if (controller.signal.aborted || jobs.get(identity) !== job) throw fail("NATIVE_EDIT_CANCELED", "编辑保存已取消");
      current(input);
      // Preserve local/provider source fields; only the original compiler's
      // projected source metadata and references are replaced.
      const metadata = boundedClone({ ...message.dynamicContent, ...edited.metadata,
        contentReferences: edited.metadata.content_references ?? [] });
      const thread = store.update(input.id, thread => {
        const target = thread.messages.find(value => value.id === input.messageId && value.role === "assistant");
        if (!target || target.text !== input.expectedText || nativeMetadataFingerprint(target.dynamicContent) !== input.metadataFingerprint
          || running.has(input.id) || controller.signal.aborted) throw fail("NATIVE_EDIT_CONFLICT", "回复已变化，编辑未覆盖当前内容");
        target.text = edited.source; target.dynamicContent = metadata; target.editedAt = Date.now();
      });
      const saved = thread.messages.find(value => value.id === input.messageId);
      if (!event.sender.isDestroyed()) {
        // Editing a completed message has no running model request. Keep its
        // persistent update separate from request-owned streaming metadata.
        emit(event.sender, { type: "message-updated", threadId: input.id,
          operationId: input.operationId, updatedAt: thread.updatedAt, message: saved });
        emit(event.sender, { type: "history", threadId: input.id });
      }
      return { status: "saved", operationId: input.operationId, message: saved, metadataFingerprint: nativeMetadataFingerprint(saved.dynamicContent) };
    } finally { event.sender.removeListener("destroyed", destroyed); if (jobs.get(identity) === job) jobs.delete(identity); }
  });
  ipcMain.handle("rea:chat:native-edit:cancel", (event, raw) => {
    trusted(event);
    const input = boundedClone(raw);
    if (typeof input?.id !== "string" || typeof input?.messageId !== "string" || typeof input?.operationId !== "string") throw fail("NATIVE_EDIT_INPUT", "取消编辑标识无效");
    const job = jobs.get(keyFor(input.id, input.messageId));
    if (!job || job.operationId !== input.operationId) return { status: "not_pending" };
    if (job.sender !== event.sender) throw fail("NATIVE_EDIT_OWNER", "编辑保存属于另一窗口");
    job.controller.abort(); return { status: "canceled" };
  });
  app.on("before-quit", () => { for (const job of jobs.values()) job.controller.abort(); });
  return { jobs };
}

module.exports = { installChatNativeEdits };
