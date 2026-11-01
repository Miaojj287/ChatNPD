"use strict";

// Ordinary Chat keeps its own transcript and uses read-only research tools.
const fs = require("node:fs");
const path = require("node:path");
const { randomUUID } = require("node:crypto");
const { readSse } = require("./rea-chat-gateway.cjs");
const { createImageStore, imageMessages, validateImages } = require("./rea-chat-modes-images.cjs");
const { INLINE_CONTENT_INSTRUCTIONS } = require("./rea-inline-content.cjs");
const { searchChatHistory } = require("./rea-chat-history-search.cjs");
const { requestFor, streamChat } = require("./rea-chat-orchestrator.cjs");
const { createChatTools } = require("./rea-chat-tools.cjs");
const { createChatPluginTools, createChatPluginClientPool, createToolApprovalBroker, checkedPluginSelection } = require("./rea-chat-plugin-tools.cjs");
const { installToolPoolShutdown } = require("./rea-chat-tool-client-pool.cjs");
const { createAppMcpRegistry } = require("./rea-mcp-config.cjs");
const { installChatNativeEdits } = require("./rea-chat-native-edit.cjs");
const { createChatNetwork } = require("./rea-chat-network.cjs");
const { createFileStore, validateFiles, withFileText } = require("./rea-chat-modes-files.cjs");
const { collectDynamicContent, mergeDynamicContent, hasDynamicProgram, checkedNativeContexts, nativeAssistantMessages, METADATA_ERROR } = require("./rea-chat-dynamic-content.cjs");
const { createNativeAssistantOutputStream } = require("./rea-chat-native-output.cjs");
const { installChatMcpApps } = require("./rea-chat-mcp-apps.cjs");
const { createChatEvents } = require("./rea-chat-events.cjs");
const { startRegeneration, selectVariant, describeVariant, captureActiveBranch, startPromptEdit, selectPromptVariant, describePromptVariant, openSavedMessageBranch } = require("./rea-chat-reply-variants.cjs");
const { reasoningForModel } = require("./rea-model-reasoning.cjs");
const { applyToolActivity } = require("./rea-chat-tool-activity.cjs");
const { prepareChatFork, initializeChatFork } = require("./rea-chat-fork.cjs");
const { checkedFeedback, createResponseFeedback, feedbackMessages } = require("./rea-chat-response-feedback.cjs");
const { checkedSelectedText, selectedTextRecords, resolveSavedQuote } = require("./rea-chat-selected-text.cjs");

function createChatStore(home) {
  const filename = path.join(home, "rea-chat-history-v1.json");
  let data = { version: 1, threads: [] };
  try {
    data = JSON.parse(fs.readFileSync(filename, "utf8"));
    if (data.version !== 1 || !Array.isArray(data.threads)) throw Error("unsupported-history");
    for (const thread of data.threads) {
      if (typeof thread.id !== "string" || !Array.isArray(thread.messages)) throw Error("invalid-history");
      for (const message of thread.messages) {
        if (typeof message.text !== "string" || !["user", "assistant"].includes(message.role)) throw Error("invalid-history");
        if (message.status === "streaming") {
          message.status = "interrupted";
          // A saved in-progress reply has no live task after startup. Its last
          // actual persisted observation bounds elapsed time; reboot time does
          // not pretend the model kept thinking while the app was closed.
          const observedAt = message.activity?.lastTextAt ?? thread.updatedAt ?? message.createdAt;
          message.completedAt ??= observedAt;
          if (message.activity) {
            message.activity.phase = "interrupted";
            message.activity.generatingNative = false;
            message.activity.nativeSequenceActive = false;
            message.activity.endedAt ??= observedAt;
            for (const tool of message.activity.tools ?? []) if (!["complete", "partial", "error", "stopped"].includes(tool.status)) {
              tool.status = "stopped";
              tool.endedAt ??= observedAt;
            }
          }
          // A saved progressive control cannot remain in a loading state
          // after its owning model request no longer exists at startup.
          if (message.dynamicContent?.nativeOutputSource?.format === "chatnpd-native") {
            for (const reference of message.dynamicContent.contentReferences ?? []) {
              const program = reference.model_dil_v2;
              if (program?.appData?.__nativeSequenceStatus !== "in_progress") continue;
              program.appData.__nativeSequenceStatus = "stopped";
              program.appDirectiveSequenceActive = false;
              reference.source_message_status = "finished_partial_completion";
            }
          }
        }
      }
    }
  } catch (error) { if (error.code !== "ENOENT") throw Error("Chat 历史无法读取，原文件已保留"); }
  function persist() {
    fs.mkdirSync(home, { recursive: true, mode: 0o700 });
    const temporary = `${filename}.${randomUUID()}.tmp`;
    try {
      fs.writeFileSync(temporary, JSON.stringify(data), { mode: 0o600 });
      const fd = fs.openSync(temporary, "r");
      try { fs.fsyncSync(fd); } finally { fs.closeSync(fd); }
      fs.renameSync(temporary, filename);
    } finally { try { fs.unlinkSync(temporary); } catch (error) { if (error.code !== "ENOENT") throw error; } }
  }
  const clone = value => JSON.parse(JSON.stringify(value));
  function get(id) {
    const thread = data.threads.find(thread => thread.id === id);
    if (!thread) throw Error("Chat 会话不存在");
    return thread;
  }
  return {
    search: request => searchChatHistory(data.threads, request),
    list: () => clone(data.threads.map(({ messages, draftImages, draftFiles, draftSelectedTextAttachments, replyVariants, ...thread }) => ({ ...thread, messageCount: messages.length, draftImageCount: draftImages?.length ?? 0, draftFileCount: draftFiles?.length ?? 0, draftSelectedTextCount: draftSelectedTextAttachments?.length ?? 0 })).sort((a,b) => b.updatedAt-a.updatedAt)),
    read: id => clone(get(id)),
    create: (modelSelection = null, initialize = () => {}) => { const previous = clone(data), thread = { id: randomUUID(), title: "新聊天", createdAt: Date.now(), updatedAt: Date.now(), archived: false, draft: "", draftImages: [], draftFiles: [], messages: [], ...(modelSelection ? { modelSelection } : {}) }; try { initialize(thread); data.threads.push(thread); persist(); return clone(thread); } catch (error) { data = previous; throw error; } },
    update: (id, update) => { const previous = clone(data); try { const thread = get(id); update(thread); if (thread.replyVariants) captureActiveBranch(thread); thread.updatedAt = Date.now(); persist(); return clone(thread); } catch (error) { data = previous; throw error; } },
    updateMetadata: (id, update) => { const previous = clone(data); try { const thread = get(id); update(thread); persist(); return clone(thread); } catch (error) { data = previous; throw error; } },
  };
}





function installChatModes({ app, ipcMain, home, loadSettings, readKey, trusted, providerCatalog = null }) {
  const store = createChatStore(home), imageStore = createImageStore(home), fileStore = createFileStore(home), running = new Map();
  let chatQueue;
  const hydrateContent = (thread, options) => require("./rea-chat-mcp-context.cjs").hydrateMcpAppContexts(fileStore.hydrate(imageStore.hydrate(thread, options), options), imageStore, options);
  const hydrate = (thread, options) => ({ ...hydrateContent(thread, options),
    ...(thread.queuedMessages && chatQueue ? { queuedMessages: chatQueue.publicState(thread) } : {}),
    replyVariantGroups: describeVariant(thread).groups, promptVariantGroups: describePromptVariant(thread).groups });
  const events = createChatEvents({ hydrate, running });
  const emit = events.emit;
  installChatNativeEdits({ app, ipcMain, store, running, trusted, emit });
  let researchNetwork;
  const publicResearchFetch = async (url, options) => {
    await app.whenReady(); researchNetwork ??= createChatNetwork();
    return researchNetwork.publicFetch(url, options);
  };
  const publicResearchPage = async (url, signal, maximum) => {
    await app.whenReady(); researchNetwork ??= createChatNetwork();
    return researchNetwork.readPublicPage(url, signal, maximum);
  };
  const researchTools = createChatTools({ home, publicFetchImpl: publicResearchFetch, publicGetImpl: publicResearchPage });
  const pluginClientPool = createChatPluginClientPool({ home });
  installToolPoolShutdown(pluginClientPool, { beforeClose: () => { for (const { controller, flush } of running.values()) { flush?.(); controller.abort(); } } });
  const pluginRegistry = createAppMcpRegistry({ home }), toolApproval = createToolApprovalBroker({ ipcMain, trusted });
  require("./rea-channel-chat-approvals.cjs").registerChannelChatApprovals({ store, running, toolApproval });
  require("./rea-channel-result-files.cjs").registerChannelChatOutputs({ store });
  ipcMain.handle("rea:chat:tool-connections", event => { trusted(event); return pluginRegistry.inventory(); });
  ipcMain.handle("rea:chat:tools", async (event, input) => {
    trusted(event); const threadId = id(input?.id);
    if (running.has(threadId)) throw Error("请等待回复结束后再调整工具连接");
    const connections = checkedPluginSelection(pluginRegistry, input?.connections);
    const saved = store.update(threadId, thread => { if (thread.archived) throw Error("请先恢复这个归档聊天"); thread.toolConnections = connections; });
    mcpApps.reconcileThread(threadId);
    await pluginClientPool.reconcileSelection(threadId, connections);
    return hydrate(saved);
  });
  const historyChanged = (event, value) => { events.watch(event.sender); emit(event.sender, { type: "history", threadId: value.id }); return value; };
  const mcpApps = installChatMcpApps({ ipcMain, trusted, store, running, clientPool: pluginClientPool, toolApproval, emit, imageStore, fileStore, hydrate });
  chatQueue = require("./rea-chat-queue.cjs").installChatQueue({ app, ipcMain, store, running, trusted,
    imageStore, fileStore, emit, events, runReply, hasPendingToolCall: id => mcpApps.hasPendingToolCall(id),
    createPreview: require("./rea-chat-queue-preview.cjs").createChatQueuePreview(imageStore),
    resolveModel: thread => {
      const resolved = providerCatalog ? providerCatalog.resolve(thread.modelSelection) : { settings: loadSettings(), selection: null };
      const saved = thread.reasoningSelection;
      return { ...resolved, settings: reasoningForModel(resolved.settings, JSON.stringify(saved?.modelSelection ?? null) === JSON.stringify(resolved.selection ?? null) ? saved?.effort : null) };
    } });
  function id(value) { if (typeof value !== "string" || !/^[0-9a-f-]{36}$/.test(value)) throw Error("Chat 会话标识无效"); return value; }
  function checkedText(value, limit = 1024 * 1024) { if (typeof value !== "string" || value.length > limit || value.includes("\0")) throw Error("Chat 输入无效"); return value; }
  ipcMain.handle("rea:chat:list", event => { trusted(event); events.watch(event.sender); return store.list(); });
  ipcMain.handle("rea:chat:create", event => { trusted(event); return historyChanged(event, store.create(providerCatalog?.publicSnapshot().defaultSelection)); });
  ipcMain.handle("rea:chat:read", (event, input) => {
    trusted(event); const threadId = id(input);
    // Flush before the synchronous snapshot so its sequence covers exactly
    // the text included in this read. Later deltas carry higher sequences.
    running.get(threadId)?.flush?.();
    const thread = hydrate(store.read(threadId));
    events.watch(event.sender, threadId);
    return thread;
  });
  ipcMain.handle("rea:chat:model", (event, input) => {
    trusted(event);
    const threadId = id(input?.id);
    if (!providerCatalog) throw Error("聊天模型目录尚未加载");
    if (running.has(threadId)) throw Error("请先等待回复结束再切换模型");
    const selection = providerCatalog.checkedSelection(input?.selection);
    return hydrate(store.update(threadId, thread => { if (thread.archived) throw Error("请先恢复这个归档聊天"); thread.modelSelection = selection; }));
  });
  ipcMain.handle("rea:chat:reasoning", (event, input) => {
    trusted(event); const threadId = id(input?.id), current = store.read(threadId);
    if (running.has(threadId)) throw Error("请等待当前回复结束后选择推理强度");
    const resolved = providerCatalog ? providerCatalog.resolve(current.modelSelection) : { settings: loadSettings() };
    const settings = reasoningForModel(resolved.settings, input?.effort);
    return hydrate(store.update(threadId, thread => { if (thread.archived) throw Error("请先恢复归档聊天"); thread.reasoningSelection = { modelSelection: resolved.selection ?? null, effort: settings.reasoningEffort }; }));
  });
  ipcMain.handle("rea:chat:draft", (event, input) => {
    trusted(event); const threadId = id(input?.id), text = checkedText(input?.text), current = store.read(threadId);
    const selections = input?.selectedTextAttachments == null ? undefined : checkedSelectedText(current, input.selectedTextAttachments);
    const images = input?.images == null ? undefined : imageStore.save(input.images), files = input?.files == null ? undefined : fileStore.save(input.files);
    if (current.draft === text && (images == null || JSON.stringify(current.draftImages ?? []) === JSON.stringify(images))
      && (files == null || JSON.stringify(current.draftFiles ?? []) === JSON.stringify(files))
      && (selections == null || JSON.stringify(current.draftSelectedTextAttachments ?? []) === JSON.stringify(selections))) return current;
    return historyChanged(event, store.update(threadId, thread => {
      thread.draft = text; if (images != null) thread.draftImages = images; if (files != null) thread.draftFiles = files;
      if (selections != null) thread.draftSelectedTextAttachments = selections;
      if (!text.length && !thread.draftImages?.length && !thread.draftFiles?.length && !thread.draftSelectedTextAttachments?.length) delete thread.draftMcpAppSources;
    }));
  });
  ipcMain.handle("rea:chat:search", (event, input) => { trusted(event); return store.search(input); });
  ipcMain.handle("rea:chat:fork", (event, input) => {
    trusted(event);
    const threadId = id(input?.id), operationId = id(input?.operationId);
    if (!Number.isSafeInteger(input?.expectedRevision) || input.expectedRevision < 0) throw Error("聊天分支版本无效");
    const entries = store.list(), existing = entries.find(row => row.forkOrigin?.operationId === operationId);
    if (existing) {
      const origin = existing.forkOrigin;
      if (origin.sourceThreadId !== threadId || origin.messageId !== input.messageId || origin.sourceBranchRevision !== input.expectedRevision) throw Error("分支操作与已创建聊天不一致");
      return { thread: hydrate(store.read(existing.id)), created: false };
    }
    if (running.has(threadId) || mcpApps.hasPendingToolCall(threadId)) throw Error("请等待当前回复或插件操作结束后新建分支聊天");
    const source = store.read(threadId), prepared = prepareChatFork(source, input);
    const nativeContexts = checkedNativeContexts(hydrateContent(prepared, { strict: true }), input?.nativeContexts);
    for (const message of prepared.messages) if (nativeContexts.has(message.id)) message.nativeStateSnapshot = nativeContexts.get(message.id);
    const forked = store.create(source.modelSelection ?? providerCatalog?.publicSnapshot().defaultSelection,
      target => initializeChatFork(target, source, prepared, { operationId, entries }));
    historyChanged(event, forked);
    return { thread: hydrate(forked), created: true };
  });
  ipcMain.handle("rea:chat:pin", (event, input) => {
    trusted(event); const threadId = id(input?.id);
    if (typeof input?.pinned !== "boolean" || !Number.isSafeInteger(input?.expectedPinRevision) || input.expectedPinRevision < 0) throw Error("置顶设置无效，请重新打开聊天菜单");
    const current = store.read(threadId);
    if (current.archived) throw Error("请先恢复归档聊天再置顶");
    if ((current.pinRevision ?? 0) !== input.expectedPinRevision) throw Error("置顶状态已变化，请重新打开聊天菜单");
    if (Boolean(current.pinned) === input.pinned) return hydrate(current);
    const saved = store.updateMetadata(threadId, thread => {
      thread.pinned = input.pinned; thread.pinnedAt = input.pinned ? Date.now() : null;
      thread.pinRevision = (thread.pinRevision ?? 0) + 1;
    });
    historyChanged(event, saved);
    return hydrate(saved);
  });
  ipcMain.handle("rea:chat:search-open", (event, input) => {
    trusted(event); const threadId = id(input?.id), current = store.read(threadId);
    if (running.has(threadId) || mcpApps.hasPendingToolCall(threadId)) throw Error("请等待当前回复或插件操作结束后打开其他版本");
    const quote = input?.selectedTextAttachmentId == null ? null : resolveSavedQuote(current, input.selectedTextAttachmentId);
    if (quote && input?.messageId !== quote.sourceMessageId) throw Error("引用与来源回答不一致，原聊天保留");
    const request = { messageId: input?.messageId, expectedRevision: input?.expectedRevision };
    const nativeContexts = checkedNativeContexts(hydrate(current, { strict: true }), input?.nativeContexts);
    const preview = openSavedMessageBranch(current, request, { preview: true });
    events.watch(event.sender, threadId);
    if (current.archived || !preview.changed) return { thread: hydrate(preview.thread), messageId: preview.messageId, preview: current.archived === true, ...(quote ? { quote } : {}) };
    const previousRevision = current.replyVariants?.revision ?? 0;
    const saved = store.update(threadId, thread => {
      for (const message of thread.messages) if (nativeContexts.has(message.id)) message.nativeStateSnapshot = nativeContexts.get(message.id);
      openSavedMessageBranch(thread, request);
    });
    mcpApps.reconcileThread(threadId);
    emit(event.sender, { type: "branch-selected", threadId, operationId: randomUUID(), previousRevision, thread: saved });
    historyChanged(event, saved);
    return { thread: hydrate(saved), messageId: preview.messageId, preview: false, ...(quote ? { quote } : {}) };
  });
  const renameThread = (event, input) => { trusted(event); const title = checkedText(input?.title, 200).trim(); if (!title) throw Error("聊天名称不能为空"); if (input?.expectedTitle != null) checkedText(input.expectedTitle, 200); return historyChanged(event, store.update(id(input?.id), thread => { if (input?.expectedTitle != null && thread.title !== input.expectedTitle) throw Error("聊天名称已变化，请刷新后重试"); thread.title = title; })); };
  const archiveThread = async (event, input) => { trusted(event); if (typeof input?.archived !== "boolean") throw Error("归档状态无效"); const threadId = id(input.id); if (running.has(threadId)) throw Error("请先停止回复再归档"); const saved = store.update(threadId, thread => { thread.archived = input.archived; }); mcpApps.reconcileThread(threadId); if (input.archived) await pluginClientPool.releaseChat(threadId); return historyChanged(event, saved); };
  ipcMain.handle("rea:chat:rename", renameThread);
  ipcMain.handle("rea:chat:archive", archiveThread);
  ipcMain.handle("rea:chat:stop", (event, input) => {
    trusted(event); const threadId = id(input?.id);
    if (typeof input?.requestId !== "string" || !/^[0-9a-f-]{36}$/.test(input.requestId)) throw Error("回复回合标识无效");
    const task = running.get(threadId);
    if (!task || task.requestId !== input.requestId) return false;
    if (task.sender !== event.sender && !events.isReader(event.sender, threadId)) throw Error("请先打开这个聊天再停止回复");
    task.controller.abort(); return true;
  });
  async function selectMessageBranch(event, input, promptBranch = false) {
    trusted(event); const threadId = id(input?.id);
    if (running.has(threadId) || mcpApps.hasPendingToolCall(threadId)) throw Error("请等待当前回复或插件操作结束后切换版本");
    const current = store.read(threadId), previousRevision = current.replyVariants?.revision ?? 0;
    const nativeContexts = checkedNativeContexts(hydrate(current, { strict: true }), input?.nativeContexts);
    const saved = store.update(threadId, thread => {
      for (const message of thread.messages) if (nativeContexts.has(message.id)) message.nativeStateSnapshot = nativeContexts.get(message.id);
      (promptBranch ? selectPromptVariant : selectVariant)(thread, { messageId: input?.messageId, expectedRevision: input?.expectedRevision });
    });
    mcpApps.reconcileThread(threadId);
    events.watch(event.sender, threadId);
    emit(event.sender, { type: "branch-selected", threadId, operationId: randomUUID(), previousRevision, thread: saved });
    historyChanged(event, saved);
    return hydrate(saved);
  }
  ipcMain.handle("rea:chat:variant", (event, input) => selectMessageBranch(event, input));
  ipcMain.handle("rea:chat:prompt-variant", (event, input) => selectMessageBranch(event, input, true));
  async function runReply(event, input, regeneration = false, promptEdit = false, queuedMessage = null) {
    trusted(event); const threadId = id(input?.id);
    const previousRaw = store.read(threadId);
    const channelClientMessageId = require("./rea-channel-chat-send-guard.cjs").assertChannelChatSend(previousRaw, input,event.sender.id);
    const phoneClientMessageId = require("./rea-chat-phone-control.cjs").assertPhoneSend(previousRaw, input);
    const branchReply = regeneration || promptEdit;
    const target = branchReply ? previousRaw.messages.find(message => message.id === input?.messageId && message.role === (promptEdit ? "user" : "assistant")) : null;
    if (branchReply && !target) throw Error(promptEdit ? "请打开已保存的提问后编辑" : "请打开已保存的回复后重新生成");
    const editedText = promptEdit ? checkedText(input?.text).trim() : null;
    const feedback = regeneration && input?.feedback != null ? checkedFeedback(input.feedback) : null;
    if (promptEdit && typeof input?.expectedText === "string" && input.expectedText !== target.text) throw Error("提问内容已变化，请重新打开后编辑");
    if (promptEdit && editedText === target.text) throw Error("提问没有修改");
    const previous = hydrate(previousRaw, { strict: true });
    const nativeContexts = checkedNativeContexts(previous, input?.nativeContexts);
    const prepared = JSON.parse(JSON.stringify(previousRaw));
    for (const message of prepared.messages) if (nativeContexts.has(message.id)) message.nativeStateSnapshot = nativeContexts.get(message.id);
    const retryFeedback = feedback != null ? createResponseFeedback(prepared.messages.find(message => message.id === target.id), feedback)
      : regeneration && target.contextualRetryFeedback != null ? JSON.parse(JSON.stringify(target.contextualRetryFeedback)) : null;
    const controller = new AbortController(), sender = event.sender, requestId = randomUUID(), assistantId = randomUUID();
    if (regeneration && input?.selection != null && !providerCatalog) throw Error("聊天模型目录尚未加载，请稍后重试");
    let requestedSelection = queuedMessage ? queuedMessage.modelSelection : regeneration && input?.selection != null ? providerCatalog.checkedSelection(input.selection) : previous.modelSelection;
    if (regeneration && input?.selection == null && providerCatalog && target.modelSelection) {
      try { requestedSelection = providerCatalog.checkedSelection(target.modelSelection); } catch { /* The original response model was removed; use the current valid selection. */ }
    }
    const resolved = providerCatalog ? providerCatalog.resolve(requestedSelection) : { settings: loadSettings(), key: readKey() };
    const key = resolved.key;
    const savedReasoning = previousRaw.reasoningSelection;
    const sameReasoningModel = JSON.stringify(savedReasoning?.modelSelection ?? null) === JSON.stringify(resolved.selection ?? null);
    const settings = reasoningForModel(resolved.settings, queuedMessage ? queuedMessage.reasoningEffort : regeneration && input?.effort != null ? input.effort : sameReasoningModel && resolved.settings.reasoningEfforts?.includes(savedReasoning?.effort) ? savedReasoning.effort : null);
    const assistant = { id: assistantId, role: "assistant", requestId, text: "", model: settings.model,
      ...(phoneClientMessageId ? { phoneClientMessageId } : {}),
      ...(retryFeedback ? { contextualRetryFeedback: retryFeedback } : {}),
      ...(resolved.selection ? { modelSelection: resolved.selection, providerName: settings.name } : {}),
      reasoningEffort: settings.reasoningEffort, createdAt: Date.now(), status: "streaming", activity: { startedAt: Date.now(), phase: "connecting", tools: [], sources: [] } };
    const editOptions = promptEdit ? { messageId: target.id, text: editedText, assistant, expectedRevision: input?.expectedRevision } : null;
    const branch = promptEdit ? startPromptEdit(prepared, editOptions) : regeneration ? startRegeneration(prepared, { messageId: target.id, expectedRevision: input?.expectedRevision, assistant }) : null;
    const prompt = branchReply ? hydrateContent({ ...prepared, messages: branch.contextMessages }, { strict: true }).messages.at(-1) : null;
    const text = branchReply ? prompt.text : checkedText(input?.text).trim();
    const pendingImages = branchReply ? prompt.images ?? [] : validateImages(input?.images ?? []);
    const pendingFiles = branchReply ? prompt.files ?? [] : validateFiles(input?.files ?? []);
    const pendingSelections = branchReply ? selectedTextRecords(prompt.selectedTextAttachments ?? [])
      : checkedSelectedText(previousRaw, input?.selectedTextAttachments ?? []);
    if (!text && !pendingImages.length && !pendingFiles.length) throw Error("请输入消息或添加附件");
    if (running.has(threadId)) throw Error("请等待当前回复结束");
    if (mcpApps.hasPendingToolCall(threadId)) throw Error("请等待这个聊天的插件页面操作结束，再发送消息");
    const mcpAppSource = !branchReply && input?.mcpAppSource != null ? mcpApps.messageSource(event, { ...input.mcpAppSource, threadId }) : null;
    const mcpAppDraftSources = queuedMessage?.mcpAppDraftSources ?? (!branchReply ? require("./rea-chat-mcp-draft.cjs").draftMessageSources(previousRaw, { text, images: pendingImages, files: pendingFiles }) : []);
    const nativeHistory = branchReply ? hydrateContent({ ...prepared, messages: branch.contextMessages.slice(0, -1) }, { strict: true }).messages : previous.messages.map(message => nativeContexts.has(message.id) ? { ...message, nativeStateSnapshot: nativeContexts.get(message.id) } : message);
    if (!settings.baseUrl || !settings.model) throw Error("请先在模型设置中配置模型连接");
    requestFor(settings, feedbackMessages([...nativeHistory, { role: "user", text, images: pendingImages, files: pendingFiles, selectedTextAttachments: pendingSelections }, assistant], { omitAssistantId: assistantId }));
    const images = branchReply ? null : imageStore.save(pendingImages), files = branchReply ? null : fileStore.save(pendingFiles);
    let transcript = store.update(threadId, thread => {
      if (thread.archived) throw Error("请先恢复这个归档聊天");
      if (!thread.modelSelection && resolved.selection) thread.modelSelection = resolved.selection;
      for (const message of thread.messages) if (nativeContexts.has(message.id)) message.nativeStateSnapshot = nativeContexts.get(message.id);
      if (promptEdit) { startPromptEdit(thread, { ...editOptions, promptId: branch.promptMessageId }); return; }
      if (regeneration) {
        startRegeneration(thread, { messageId: target.id, expectedRevision: input?.expectedRevision, assistant });
        return;
      }
      if (queuedMessage) {
        const queue = thread.queuedMessages, queued = queue?.messages[0];
        if (!queue?.enabled || queued?.id !== queuedMessage.id || queued.submission.status !== "sending") throw Error("排队消息已变化，未发送");
        queue.messages.shift(); queue.revision++;
        queue.receipts = [...queue.receipts, { id: queued.id, operationId: queued.operationId, status: "sent", requestId }].slice(-64);
      } else { thread.draft = ""; thread.draftImages = []; thread.draftFiles = []; delete thread.draftSelectedTextAttachments; delete thread.draftMcpAppSources; }
      if (!thread.messages.length) thread.title = (text || files[0]?.name || images[0]?.name || "附件聊天").slice(0, 60);
      thread.messages.push({ id: randomUUID(), role: "user", text, images, files, ...(channelClientMessageId ? { channelClientMessageId } : {}), ...(phoneClientMessageId ? { phoneClientMessageId, phoneAttachmentIds: input.phoneAttachmentIds ?? [] } : {}), ...(pendingSelections.length ? { selectedTextAttachments: pendingSelections } : {}), ...(mcpAppSource ? { mcpAppSource } : {}), ...(mcpAppDraftSources.length ? { mcpAppDraftSources } : {}), createdAt: Date.now(), status: "complete" }, assistant);
    });
    running.set(threadId, { controller, sender, requestId, eventSeq: 0 });
    events.watch(sender, threadId);
    const history = feedbackMessages(hydrate(transcript, { strict: true }).messages, { omitAssistantId: assistantId });
    emit(sender, { type: "start", threadId, requestId, thread: transcript, ...(branchReply ? { branchMutation: { ...(promptEdit ? { kind: "prompt-edit", previousPromptId: target.id } : {}), operationId: randomUUID(), previousRevision: previousRaw.replyVariants?.revision ?? 0, revision: transcript.replyVariants.revision, previousAssistantId: target.id, promptMessageId: branch.promptMessageId } } : {}) });
    let output = "", dynamicContent = null, dynamicContentError, nativeOutputError, responsePhase = null, saveTimer = null, persistenceError = null, research = [], citations = [], citationParts = [], appItems = [], mcpAppsError;
    const nativeOutput = createNativeAssistantOutputStream({ messageId: assistantId });
    const applyNativeOutput = (value, { announce = true, forceMetadata = false } = {}) => {
      if (announce && running.get(threadId)?.requestId !== requestId) return;
      const previousText = output;
      const replaceText = !value.text.startsWith(previousText);
      const metadataChanged = dynamicContent !== value.dynamicContent || dynamicContentError !== value.dynamicContentError || nativeOutputError !== value.nativeOutputError;
      const previousGeneration = activity.generatingNative, previousPhase = activity.phase;
      if (typeof value.nativeSequenceActive === "boolean") activity.nativeSequenceActive = value.nativeSequenceActive;
      if (typeof value.generatingNative === "boolean") activity.generatingNative = value.generatingNative;
      if (Number.isInteger(value.closedNativeBlocks)) activity.closedNativeBlocks = value.closedNativeBlocks;
      if (typeof value.hasNativeProtocol === "boolean") activity.hasNativeProtocol = value.hasNativeProtocol;
      if (value.text?.trim() || value.dynamicContent?.contentReferences?.some(ref => ref.model_dil_v2)) activity.answerStartedAt ??= Date.now();
      if (activity.generatingNative) activity.phase = "rendering";
      else if (previousGeneration && activity.phase === "rendering") activity.phase = activity.answerStartedAt ? "answering" : "composing";
      output = value.text; dynamicContent = value.dynamicContent; dynamicContentError = value.dynamicContentError; nativeOutputError = value.nativeOutputError;
      if (announce && (replaceText || metadataChanged || forceMetadata)) emit(sender, { type: "metadata", threadId, requestId, assistantId,
        text: output, dynamicContent, dynamicContentError, nativeOutputError });
      else if (announce && output.length > previousText.length) emit(sender, { type: "delta", threadId, requestId, delta: output.slice(previousText.length) });
      if (announce && (previousGeneration !== activity.generatingNative || previousPhase !== activity.phase)) {
        const { lastEmittedState, ...visibleActivity } = activity;
        emit(sender, { type: "progress", threadId, requestId, assistantId, activity: visibleActivity });
      }
    };
    const activity = { startedAt: Date.now(), phase: "connecting", tools: [], sources: [], reasoningSummary: "", comments: [], entries: [] };
    const sourceKeys = new Set();
    const addSources = sources => {
      for (const source of sources ?? []) {
        if (!source || typeof source.url !== "string" || activity.sources.length >= 128) continue;
        let url; try { url = new URL(source.url); } catch { continue; }
        if (!["https:", "http:"].includes(url.protocol) || url.username || url.password  ) continue;
        if (sourceKeys.has(url.href)) { const previous = activity.sources.find(item => item.url === url.href); if (previous && source.evidence === "page-read") previous.evidence = "page-read"; continue; }
        sourceKeys.add(url.href); activity.sources.push({ url: url.href, title: typeof source.title === "string" ? source.title.slice(0, 500) : url.hostname, evidence: source.evidence ?? source.source ?? "tool-result" });
      }
    };
    const savedReply = () => ({ text: output, dynamicContent, dynamicContentError, nativeOutputError, activity, research,
      ...(responsePhase ? { responsePhase } : {}),
      replyEventSeq: running.get(threadId)?.requestId === requestId ? running.get(threadId).eventSeq : 0,
      ...(citations.length ? { citations, citationParts } : {}), ...(appItems.length ? { mcpApps: appItems } : {}), ...(mcpAppsError ? { mcpAppsError } : {}) });
    const snapshot = () => { saveTimer = null; try { store.update(threadId, thread => { Object.assign(thread.messages.find(message => message.id === assistantId), savedReply()); }); } catch { persistenceError = "回复保存失败，请检查存储空间后重试"; controller.abort(); } };
    running.get(threadId).flush = () => { if (saveTimer) clearTimeout(saveTimer); snapshot(); };
    const onDestroyed = () => controller.abort(); sender.once("destroyed", onDestroyed);
    const timeout = setTimeout(() => controller.abort("timeout"), 10 * 60 * 1000);
    let chatTools;
    try {
      chatTools = createChatPluginTools({ home, selectedConnections: previous.toolConnections ?? [], researchTools, signal: controller.signal,
        clientPool: pluginClientPool, chatId: threadId, requestId,
        confirm: request => toolApproval.request({ sender, threadId, requestId, ...request, phoneControlled: phoneClientMessageId != null }) });
      await streamChat({ settings, key, messages: history, tools: chatTools, signal: controller.signal, assistantId,
        providedResponse: retryFeedback?.response?.research?.some(observation => observation.tool === "read_webpage"
          && observation.result?.status === "complete" && typeof observation.result.content === "string" && observation.result.content.trim()) === true,
        onResearch: value => { research = value; if (!saveTimer) saveTimer = setTimeout(snapshot, 350); },
        onCitations: value => {
          const distinct = new Map([...citations, ...value.citations].map(citation => [JSON.stringify(citation), citation]));
          citations = [...distinct.values()].slice(0, 256);
          const parts = new Map([...citationParts, ...value.citationParts].map(part => [`${part.roundIndex}:${part.outputIndex}:${part.contentIndex}`, part]));
          let bytes = 0; citationParts = [];
          for (const part of parts.values()) { const size = Buffer.byteLength(JSON.stringify(part)); if (bytes + size > 262144) continue; bytes += size; citationParts.push(part); }
          emit(sender, { type: "progress", threadId, requestId, assistantId, activity, citations, citationParts });
          if (!saveTimer) saveTimer = setTimeout(snapshot, 350);
        },
        onToolResult: value => {
          if (controller.signal.aborted || running.get(threadId)?.requestId !== requestId) return false;
          let item;
          try {
            item = mcpApps.captureToolResult({ threadId, messageId: assistantId, ...value });
            if (!item) return false;
            const next = [...appItems.filter(previous => previous.callId !== item.callId), item];
            if (next.length > 64 || Buffer.byteLength(JSON.stringify(next)) > 1024 * 1024) throw Error("本条回复的插件页面内容超出保存范围");
            appItems = next;
          } catch { mcpAppsError = "插件页面暂时无法保存，实际工具返回文字仍保留。"; }
          if (saveTimer) { clearTimeout(saveTimer); saveTimer = null; }
          // Persist the observed invocation before the inline resource can open.
          snapshot();
          emit(sender, { type: "mcp-apps", threadId, requestId, assistantId, mcpApps: appItems, mcpAppsError });
          return item != null && appItems.some(saved => saved.callId === item.callId) && persistenceError == null;
        },
        onProgress: progress => {
          if (Number.isInteger(progress.nativeContinuationCount)) activity.nativeContinuationCount = progress.nativeContinuationCount;
          if (typeof progress.generatingNative === "boolean") activity.generatingNative = activity.nativeSequenceActive === true || progress.generatingNative;
          // Public processing stops when an actual final-answer message starts;
          // rendering its later data is not more hidden model thinking.
          if (progress.answerPhase === "final_answer") activity.processingEndedAt ??= Date.now();
          if (progress.phase) activity.phase = activity.generatingNative ? "rendering" : progress.phase;
          if (progress.kind === "reasoning" && progress.status === "in_progress" && !activity.answerStartedAt && !activity.generatingNative) activity.phase = "reasoning";
          if (typeof progress.summary === "string") activity.reasoningSummary = (activity.reasoningSummary + progress.summary).slice(0, 65536);
          if (progress.kind === "commentary" && typeof progress.text === "string") {
            let comment = activity.comments.find(item => item.id === progress.id);
            if (!comment && activity.comments.length < 24) { comment = { id: progress.id }; activity.comments.push(comment); activity.entries.push({ kind: "commentary", id: progress.id }); }
            if (comment) { comment.text = progress.text.slice(0, 65536); comment.status = progress.status; }
          }
          if (progress.kind === "tool" || progress.kind === "provider_tool") {
            const toolId = progress.id || `${progress.name}:${activity.tools.length}`;
            let tool = activity.tools.find(tool => tool.id === toolId);
            if (!tool && activity.tools.length < 64) { tool = { id: toolId, name: progress.name, status: "in_progress", startedAt: Date.now() }; activity.tools.push(tool); activity.entries.push({ kind: "tool", id: toolId }); }
            if (tool) { tool.status = progress.status; if (typeof progress.detail === "string") tool.detail = progress.detail.slice(0, 500); if (Array.isArray(progress.sources)) tool.sources = progress.sources.slice(0, 30); if (typeof progress.label === "string") tool.label = progress.label.slice(0,300); if (["complete", "partial", "error"].includes(progress.status)) tool.endedAt = Date.now(); if (typeof progress.error === "string") tool.error = progress.error.slice(0, 500); }
            if (tool) applyToolActivity(tool, progress);
          }
          if (progress.citation) addSources([progress.citation]);
          if (progress.sources) addSources(progress.sources);
          if (progress.usage) activity.usage = progress.usage;
          if (progress.kind === "verification") activity.verification = progress.status;
          const fingerprint = JSON.stringify(activity);
          if (fingerprint !== activity.lastEmittedState) {
            // The comparison key is internal; don't persist it in a visible snapshot.
            const { lastEmittedState, ...visibleActivity } = activity;
            emit(sender, { type: "progress", threadId, requestId, assistantId, activity: visibleActivity });
            Object.defineProperty(activity, "lastEmittedState", { value: fingerprint, configurable: true, writable: true, enumerable: false });
            if (!saveTimer) saveTimer = setTimeout(snapshot, 350);
          }
        }, onDynamicContent: value => {
        applyNativeOutput(nativeOutput.service(value), { forceMetadata: true });
        if (!saveTimer) saveTimer = setTimeout(snapshot, 350);
      }, onNativeCheckpoint: () => {
        const value = nativeOutput.checkpoint();
        applyNativeOutput(value);
        return value;
      }, onText: (delta, metadata) => {
        if (controller.signal.aborted) return;
        if (metadata?.nativeCarrier === true) activity.publicNativeBlockCount = (activity.publicNativeBlockCount ?? 0) + 1;
        if (["commentary", "partial_answer", "final_answer"].includes(metadata?.phase)) responsePhase = metadata.phase;
        if (metadata?.phase === "final_answer") activity.processingEndedAt ??= Date.now();
        activity.textDeltaCount = (activity.textDeltaCount ?? 0) + 1; activity.firstTextAt ??= Date.now(); activity.lastTextAt = Date.now();
        applyNativeOutput(nativeOutput.push(delta));
        if (!saveTimer) saveTimer = setTimeout(snapshot, 350);
      } });
      if (controller.signal.aborted) throw Error("回复已停止");
      applyNativeOutput(nativeOutput.finish({ status: "complete" }), { announce: false });
      activity.phase = "complete"; activity.generatingNative = false; activity.nativeSequenceActive = false; activity.endedAt = Date.now();
      transcript = store.update(threadId, thread => { Object.assign(thread.messages.find(message => message.id === assistantId), { ...savedReply(), replyEventSeq: running.get(threadId).eventSeq + 1, completedAt: activity.endedAt, status: "complete" }); });
    } catch (error) {
      const stopped = controller.signal.aborted && persistenceError == null;
      applyNativeOutput(nativeOutput.finish({ status: stopped ? "stopped" : "error" }), { announce: false });
      activity.phase = stopped ? "stopped" : "error"; activity.generatingNative = false; activity.nativeSequenceActive = false; activity.endedAt = Date.now();
      for (const tool of activity.tools) if (!["complete", "partial", "error"].includes(tool.status)) tool.status = stopped ? "stopped" : "error";
      const messageError = persistenceError ?? (stopped ? (controller.signal.reason === "timeout" ? "回复超时，已保留收到的内容" : undefined) : error.message);
      try { transcript = store.update(threadId, thread => { Object.assign(thread.messages.find(message => message.id === assistantId), { ...savedReply(), replyEventSeq: running.get(threadId).eventSeq + 1, completedAt: activity.endedAt, status: stopped ? "stopped" : "error", error: messageError }); }); }
      catch { Object.assign(transcript.messages.find(message => message.id === assistantId), savedReply(), { status: "error", error: "回复保存失败，请检查存储空间后重试" }); }
    } finally {
      chatTools?.close();
      if (saveTimer) clearTimeout(saveTimer); clearTimeout(timeout); sender.removeListener("destroyed", onDestroyed);
      emit(sender, { type: "done", threadId, requestId, thread: transcript });
      running.delete(threadId);
      chatQueue.afterReply(event, threadId, transcript.messages.find(message => message.id === assistantId)?.status);
    }
    // Queue pause/dispatch revisions advance after the reply's done event.
    // Return that current queue without replacing this completed transcript.
    return hydrate({ ...transcript, queuedMessages: store.read(threadId).queuedMessages });
  }
  ipcMain.handle("rea:chat:send", (event, input) => runReply(event, input));
  ipcMain.handle("rea:chat:regenerate", (event, input) => runReply(event, input, true));
  ipcMain.handle("rea:chat:prompt-edit", (event, input) => runReply(event, input, false, true));
  const phoneControl = require("./rea-chat-phone-control.cjs").createPhoneControl({ home, store, running, trusted, runReply, toolApproval, modelSupportsImages: id => { try { return providerCatalog ? providerCatalog.resolve(store.read(id).modelSelection).settings.supportsImages === true : loadSettings().supportsImages === true; } catch { return false; } }, hasPendingToolCall: id => mcpApps.hasPendingToolCall(id) });
  const phoneModels = require("./rea-chat-phone-models.cjs").createPhoneModels({ store, running, providerCatalog, trusted, emit, hasPendingToolCall: id => mcpApps.hasPendingToolCall(id) });
  const phoneSessions = require("./rea-chat-phone-sessions.cjs").createPhoneSessions({ store, providerCatalog, trusted, emit, running, hasPendingToolCall: id => mcpApps.hasPendingToolCall(id), renameThread, archiveThread });
  const phoneHistory = require("./rea-chat-phone-history.cjs").installChatPhoneHistory({ app, home, store, running, control: phoneControl.control, models: phoneModels, sessions: phoneSessions, approvals: id => toolApproval.phoneSnapshot(id, running.get(id)?.requestId), attachmentRead: input => require("./rea-chat-phone-attachments.cjs").savedPhoneAttachment({ store, imageStore, fileStore }, input) });
  return { store, running, pluginClientPool, mcpApps, phoneHistory };
}

module.exports = { createChatStore, requestFor, streamChat, installChatModes };
