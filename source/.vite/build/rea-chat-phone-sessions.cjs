"use strict";
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const { stateToken } = require("./rea-chat-phone-control.cjs");

function createPhoneSessions({ store, providerCatalog, trusted, emit, running, hasPendingToolCall, renameThread, archiveThread }) {
  const pending = new Map();
  const editing = new Set();
  function actions(thread) {
    const available = !running.has(thread.id) && !hasPendingToolCall(thread.id) && !editing.has(thread.id);
    return { canRename: available && !thread.archived, canArchive: available };
  }
  async function metadata(input) {
    if (!UUID.test(input.id ?? "") || !/^[a-f0-9]{64}$/.test(input.stateToken ?? "")
      || !["rename", "archive"].includes(input.method)) throw Error("手机聊天管理请求无效");
    if (input.method === "rename" && (typeof input.title !== "string" || !input.title.trim() || input.title.length > 120
      || /[\p{Cc}\p{Zl}\p{Zp}]/u.test(input.title))) throw Error("聊天名称需为1至120个字符且不含换行或控制字符");
    if (input.method === "archive" && typeof input.archived !== "boolean") throw Error("手机归档状态无效");
    const before = store.read(input.id), allowed = actions(before);
    if (!allowed[input.method === "rename" ? "canRename" : "canArchive"] || input.stateToken !== stateToken(before)) throw Error("聊天状态已变化或正在操作，请刷新后重试");
    editing.add(input.id);
    try {
      const window = require("./rea-provider-window-owner.cjs").existingMainPrimary(), sender = window?.webContents;
      if (!sender || sender.isDestroyed()) throw Error("桌面主窗口尚未就绪");
      const frame = sender.mainFrame, event = { sender, senderFrame: frame }; trusted(event);
      const prepared = await sender.executeJavaScript(`import('./assets/rea-chat-phone-sessions.js').then(m=>m.preparePhoneHistoryChange(${JSON.stringify(input.id)}))`);
      if (sender.isDestroyed() || sender.mainFrame !== frame || prepared?.id !== input.id) throw Error("桌面窗口已变化，聊天管理操作未完成");
      trusted(event);
      const current = store.read(input.id);
      if (running.has(input.id) || hasPendingToolCall(input.id) || stateToken(current) !== input.stateToken
        || current.title !== before.title || current.archived !== before.archived) throw Error("聊天或草稿已变化，请刷新后重试");
      const saved = input.method === "rename"
        ? await renameThread(event, { id: input.id, title: input.title, expectedTitle: before.title })
        : await archiveThread(event, { id: input.id, archived: input.archived });
      return { applied: true, id: saved.id, title: saved.title, archived: saved.archived === true, stateToken: stateToken(saved) };
    } finally { editing.delete(input.id); }
  }
  function prior(operationId, title) {
    const row = store.list().find(thread => thread.phoneCreation?.operationId === operationId);
    if (!row) return null;
    if (row.phoneCreation.title !== title) throw Error("同一创建请求不能使用不同聊天名称");
    return { id: row.id, created: true, duplicate: true, opened: false, mode: "chat" };
  }
  function create(input) {
    if (!UUID.test(input.operationId ?? "") || typeof input.title !== "string" || !input.title.trim()
      || input.title.length > 120 || /[\x00-\x1f\x7f]/.test(input.title)) throw Error("手机新聊天名称或请求标识无效");
    const title = input.title.trim(), previous = prior(input.operationId, title);
    if (previous) return Promise.resolve(previous);
    const active = pending.get(input.operationId);
    if (active) {
      if (active.title !== title) throw Error("创建请求已用于其它名称");
      return active.result;
    }
    if (pending.size >= 8) throw Error("已有新聊天请求正在处理，请稍后查看列表");
    const run = async () => {
      const window = require("./rea-provider-window-owner.cjs").existingMainPrimary(), sender = window?.webContents;
      if (!sender || sender.isDestroyed()) throw Error("桌面主窗口尚未就绪，聊天未创建");
      const frame = sender.mainFrame, event = { sender, senderFrame: frame };
      trusted(event);
      const prepared = await sender.executeJavaScript("import('./assets/rea-chat-phone-sessions.js').then(m=>m.preparePhoneNewChat())");
      if (sender.isDestroyed() || sender.mainFrame !== frame || typeof prepared?.entryId !== "string") throw Error("桌面窗口已变化，聊天未创建");
      trusted(event);
      // Persist one ordinary Chat and its operation identity together. A lost
      // gateway result can later find this same record without creating again.
      const saved = store.create(providerCatalog?.publicSnapshot().defaultSelection, thread => {
        thread.title = title;
        thread.phoneCreation = { operationId: input.operationId, title };
      });
      emit(sender, { type: "history", threadId: saved.id });
      let opened = false;
      try {
        const value = await sender.executeJavaScript(`import('./assets/rea-chat-phone-sessions.js').then(m=>m.openPhoneNewChat(${JSON.stringify({ id: saved.id, prepared })}))`);
        opened = value?.id === saved.id && value.opened === true && !sender.isDestroyed() && sender.mainFrame === frame;
      } catch { /* The saved Chat remains in history if navigation fails. */ }
      return { id: saved.id, created: true, duplicate: false, opened, mode: "chat" };
    };
    const record = { title, result: null };
    record.result = run().finally(() => pending.delete(input.operationId));
    pending.set(input.operationId, record);
    return record.result;
  }
  return { create, metadata, actions };
}
module.exports = { createPhoneSessions };
