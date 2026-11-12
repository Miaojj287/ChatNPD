"use strict";
const { randomUUID } = require("node:crypto");
const { validateImages } = require("./rea-chat-modes-images.cjs");
const { validateFiles } = require("./rea-chat-modes-files.cjs");
const { checkedSelectedText } = require("./rea-chat-selected-text.cjs");
const clone = value => JSON.parse(JSON.stringify(value));
const state = thread => thread.queuedMessages ?? { version: 1, revision: 0, enabled: true, pausedReason: null, messages: [], receipts: [] };
const identity = value => typeof value === "string" && /^[0-9a-f-]{36}$/.test(value);

function installChatQueue({ app, ipcMain, store, running, trusted, imageStore, fileStore, emit, events, runReply, resolveModel, hasPendingToolCall, createPreview = () => null }) {
  const owners = new Map(), drains = new Set(); let closing = false;
  const loadMessage = message => fileStore.hydrate(imageStore.hydrate({ messages: [message] }, { strict: true }), { strict: true }).messages[0];
  const publish = (event, thread) => {
    events.watch(event.sender, thread.id);
    emit(event.sender, { type: "queue", threadId: thread.id, queue: publicState(thread) });
    emit(event.sender, { type: "history", threadId: thread.id });
    return publicState(thread);
  };
  function publicState(thread) {
    const q = state(thread);
    return { version: q.version, revision: q.revision, enabled: q.enabled, pausedReason: q.pausedReason,
      messages: q.messages.map(({ text, images, files, id, submission, createdAt, selectedTextAttachments }) => ({ id, text,
        imageCount: images.length, fileCount: files.length, submission, createdAt,
        images: images.map(({ id, name, mime, bytes }) => ({ id, name, mime, bytes })),
        files: files.map(({ id, name, kind, bytes }) => ({ id, name, kind, bytes })),
        selectedTextAttachments, previewSrc: createPreview(images[0]),
      })) };
  }
  function update(threadId, callback) {
    return store.update(threadId, thread => {
      thread.queuedMessages = clone(state(thread)); callback(thread.queuedMessages, thread); thread.queuedMessages.revision++;
    });
  }
  function paused(event, threadId, reason) {
    if (!state(store.read(threadId)).messages.length) return;
    publish(event, update(threadId, queue => { queue.enabled = false; queue.pausedReason = reason; }));
  }
  // Pending automatic work never resumes merely because the application starts.
  for (const row of store.list()) if (state(row).messages.length) update(row.id, queue => {
    queue.enabled = false; queue.pausedReason = "interrupted";
    for (const message of queue.messages) message.submission = { status: "queued" };
  });
  app.on("before-quit", () => { closing = true; });
  async function drain(threadId) {
    if (closing || drains.has(threadId) || running.has(threadId) || hasPendingToolCall(threadId)) return;
    const event = owners.get(threadId);
    if (!event || event.sender.isDestroyed()) return;
    drains.add(threadId);
    try {
      for (;;) {
        const thread = store.read(threadId), q = state(thread), message = q.messages[0];
        if (closing || thread.archived || !q.enabled || !message || running.has(threadId) || event.sender.isDestroyed()) break;
        if (JSON.stringify(thread.toolConnections ?? []) !== JSON.stringify(message.toolConnections ?? [])) {
          paused(event, threadId, "tools-changed"); break;
        }
        let input;
        try {
          const loaded = loadMessage(message);
          input = { id: threadId, text: loaded.text, images: loaded.images, files: loaded.files,
            selectedTextAttachments: loaded.selectedTextAttachments ?? [] };
          publish(event, update(threadId, queue => { queue.messages[0].submission = { status: "sending" }; }));
          const result = await runReply(event, input, false, false, message);
          const reply = result.messages.at(-1);
          if (reply?.status !== "complete") { paused(event, threadId, reply?.status === "stopped" ? "interrupted" : "failed"); break; }
        } catch (error) {
          const current = store.read(threadId);
          if (state(current).messages.some(item => item.id === message.id)) publish(event, update(threadId, queue => {
            const item = queue.messages.find(item => item.id === message.id);
            if (item) item.submission = { status: "queued" };
            queue.enabled = false; queue.pausedReason = "failed";
          }));
          break;
        }
      }
    } finally { drains.delete(threadId); }
  }
  const afterReply = (event, threadId, status) => {
    if (!owners.has(threadId)) owners.set(threadId, event);
    if (status !== "complete") paused(event, threadId, status === "stopped" ? "interrupted" : "failed");
    else queueMicrotask(() => { void drain(threadId).catch(() => {}); });
  };
  ipcMain.handle("rea:chat:queue", async (event, input) => {
    trusted(event);
    if (!identity(input?.id)) throw Error("聊天队列标识无效");
    const thread = store.read(input.id), q = state(thread);
    if(thread.subAgent)throw Error('子任务历史只读，不能加入消息队列');
    if (thread.archived) throw Error("请先恢复这个归档聊天");
    owners.set(thread.id, event);
    if (input.action === "read") return publicState(thread);
    if (input.action === "add") {
      if (!identity(input.operationId)) throw Error("排队消息标识无效");
      const found = q.messages.find(item => item.operationId === input.operationId) ?? q.receipts.find(item => item.operationId === input.operationId);
      if (found) return publicState(thread);
      const task = running.get(thread.id);
      if (!task || task.requestId !== input.requestId || !events.isReader(event.sender, thread.id)) throw Error("当前回复已结束，请确认后直接发送这条消息");
      if (q.messages.length >= 16) throw Error("每个聊天最多排队16条消息，请先处理已有队列");
      if (typeof input.text !== "string" || input.text.length > 1048576 || input.text.includes("\0")) throw Error("排队消息文字无效或过大");
      const text = input.text.trim(), images = validateImages(input.images ?? []), files = validateFiles(input.files ?? []);
      if (!text && !images.length && !files.length) throw Error("请输入消息或添加附件");
      const selectedTextAttachments = checkedSelectedText(thread, input.selectedTextAttachments ?? []);
      const mcpAppDraftSources = require("./rea-chat-mcp-draft.cjs").draftMessageSources(thread, { text, images, files });
      const model = resolveModel(thread);
      if (images.length && model.settings.supportsImages !== true) throw Error("当前模型不支持图片输入");
      const storedImages = imageStore.save(images), storedFiles = fileStore.save(files);
      const saved = update(thread.id, (queue, active) => {
        if (!running.has(active.id) || running.get(active.id).requestId !== input.requestId) throw Error("回复已改变，消息未排队");
        queue.messages.push({ id: randomUUID(), operationId: input.operationId, text, images: storedImages, files: storedFiles,
          selectedTextAttachments, modelSelection: model.selection ?? null, reasoningEffort: model.settings.reasoningEffort,
          mcpAppDraftSources,
          toolConnections: clone(active.toolConnections ?? []), createdAt: Date.now(), submission: { status: "queued" } });
        active.draft = ""; active.draftImages = []; active.draftFiles = []; delete active.draftSelectedTextAttachments; delete active.draftMcpAppSources;
      });
      return publish(event, saved);
    }
    if (!Number.isSafeInteger(input.expectedRevision) || input.expectedRevision !== q.revision) throw Error("队列已变化，请刷新后重试");
    if (input.action === "pause" || input.action === "resume") {
      const saved = update(thread.id, queue => { queue.enabled = input.action === "resume"; queue.pausedReason = queue.enabled ? null : "manual"; });
      const result = publish(event, saved); if (input.action === "resume") queueMicrotask(() => { void drain(thread.id).catch(() => {}); }); return result;
    }
    if (input.action === "reorder") {
      if (!Array.isArray(input.messageIds) || input.messageIds.length !== q.messages.length || new Set(input.messageIds).size !== q.messages.length
        || input.messageIds.some(id => !q.messages.some(message => message.id === id)) || q.messages.some(message => message.submission.status !== "queued")) throw Error("当前队列不能重新排序");
      return publish(event, update(thread.id, queue => { const map = new Map(queue.messages.map(m => [m.id,m])); queue.messages = input.messageIds.map(id => map.get(id)); }));
    }
    const message = q.messages.find(item => item.id === input.messageId);
    if (!message || message.submission.status !== "queued") throw Error("这条消息已开始处理，请刷新队列");
    if (input.action === "delete" || input.action === "edit") {
      if (input.action === "edit" && (thread.draft || thread.draftImages.length || thread.draftFiles.length)) throw Error("请先处理当前输入草稿，再编辑排队消息");
      const saved = update(thread.id, (queue, active) => {
        queue.messages = queue.messages.filter(item => item.id !== message.id);
        queue.receipts = [...queue.receipts, { operationId: message.operationId, id: message.id, status: input.action }].slice(-64);
        if (input.action === "edit") { active.draft = message.text; active.draftImages = message.images; active.draftFiles = message.files; active.draftSelectedTextAttachments = message.selectedTextAttachments; active.draftMcpAppSources = message.mcpAppDraftSources; }
      });
      const result = publish(event, saved); return input.action === "edit" ? { ...result, draft: loadMessage(message) } : result;
    }
    throw Error("队列操作无效");
  });
  return { afterReply, publicState, paused };
}
module.exports = { installChatQueue };
