"use strict";

const { randomUUID, createHash } = require("node:crypto");
const { openChatMcpAppClient } = require("./rea-chat-plugin-tools.cjs");
const { ownCleanup } = require("./rea-native-lifetime.cjs");
const { createChatCallBudget } = require("./rea-chat-call-budget.cjs");
const { createMcpAppElicitation } = require("./rea-chat-mcp-app-elicitation.cjs");
const record = value => value != null && typeof value === "object" && !Array.isArray(value);
const fail = (code, message) => Object.assign(Error(message), { code });
const identifier = value => typeof value === "string" && value.length > 0 && value.length <= 256 && !/[\0\r\n]/.test(value);
function bounded(value, bytes = 1024 * 1024) {
  const text = JSON.stringify(value);
  if (typeof text !== "string" || Buffer.byteLength(text) > bytes) throw fail("MCP_APP_LIMIT", "插件页面内容超出本次保存范围");
  return JSON.parse(text);
}
const digest = value => createHash("sha256").update(JSON.stringify(value)).digest("hex");
function checkedSource(value) {
  const source = bounded(value);
  if (!record(source) || source.version !== 1 || ![source.threadId, source.messageId, source.callId, source.serverName, source.toolName, source.clientGeneration].every(identifier)
    || typeof source.connectionRevision !== "string" || !/^[a-f0-9]{64}$/.test(source.connectionRevision)
    || typeof source.resourceUri !== "string" || !source.resourceUri.startsWith("ui://") || source.resourceUri.length > 4096 || /[\0\r\n]/.test(source.resourceUri)) {
    throw fail("MCP_APP_SOURCE", "插件页面来源无效，请返回原工具回复");
  }
  return source;
}

/** A renderer can open only a UI resource from an actual saved tool result.
 * The random session belongs to its WebContents and to that exact Chat item. */
function installChatMcpApps({ ipcMain, trusted, store, running, clientPool, toolApproval, emit, imageStore, fileStore, hydrate, events }) {
  const sessions = new Map(), uiCalls = new Set();
  const appElicitation = createMcpAppElicitation({ ipcMain, trusted, store, events, emit, resolveSession: id => sessions.get(id) });
  function stored(input) {
    const thread = store.read(input.id);
    if (thread.archived) throw fail("MCP_APP_ARCHIVED", "请先恢复这个归档聊天，再打开插件页面");
    const message = thread.messages.find(item => item.id === input.messageId && item.role === "assistant");
    const source = message?.mcpApps?.find(item => item.callId === input.callId);
    if (!source || source.threadId !== thread.id || source.messageId !== message.id || !thread.toolConnections?.includes(source.serverName)) {
      throw fail("MCP_APP_SOURCE", "原工具回复或所选连接已改变，请返回原聊天后重试");
    }
    const observed = message.research?.find(item => item.result?.mcpApp?.callId === source.callId)?.result;
    if (!observed?.mcpApp || observed.ok === false || observed.result?.isError === true
      || digest(observed.mcpApp) !== digest(source.binding)
      || digest(observed.result) !== digest(source.toolResult)
      || digest(observed.toolInput ?? {}) !== digest(source.toolInput)) {
      throw fail("MCP_APP_SOURCE", "插件页面与已保存的实际工具结果不符，页面未打开");
    }
    return { thread, message, source };
  }
  function assertSession(session) {
    if (sessions.get(session.id) !== session || session.controller.signal.aborted || session.sender.isDestroyed()) throw fail("MCP_APP_CLOSED", "插件页面会话已关闭");
    const current = stored(session.target);
    if (digest(current.source) !== session.sourceDigest) throw fail("MCP_APP_CHANGED", "插件页面来源已变化，请重新打开当前回复");
    if(session.activeBranchRevision!=null&&(current.thread.replyVariants?.revision??0)!==session.activeBranchRevision)throw fail("MCP_APP_CHANGED","插件页面操作的原聊天分支已变化");
    return current;
  }
  function close(session, reason = "closed") {
    if (sessions.get(session.id) !== session) return;
    sessions.delete(session.id); session.controller.abort(fail("MCP_APP_CLOSED", "插件页面会话已关闭")); session.sender.removeListener("destroyed", session.destroyed);
    try { Promise.resolve(session.client?.close?.()).catch(() => {}); } catch {}
    if (!session.sender.isDestroyed()) emit(session.sender, { type: "mcp-app-closed", threadId: session.target.id, sessionId: session.id, reason });
  }
  function sessionFor(event, input) {
    trusted(event);
    if (!record(input) || !identifier(input.sessionId)) throw fail("MCP_APP_SESSION", "插件页面会话标识无效");
    const session = sessions.get(input.sessionId);
    if (!session || session.sender !== event.sender) throw fail("MCP_APP_OWNER", "该插件页面已经关闭或属于另一窗口");
    try { assertSession(session); } catch (error) { close(session, "source_changed"); throw error; }
    return session;
  }
  function captureToolResult({ threadId, messageId, callId, result, isError }) {
    if (isError || !result?.mcpApp || result.result?.isError === true) return null;
    const binding = checkedSource(result.mcpApp);
    if (binding.threadId !== threadId || binding.messageId !== messageId || binding.callId !== callId || binding.serverName !== result.connection || binding.toolName !== result.tool) {
      throw fail("MCP_APP_SOURCE", "插件页面未能关联到当前实际工具调用");
    }
    return { ...binding, binding, toolInput: bounded(result.toolInput ?? {}, 32768), toolResult: bounded(result.result) };
  }
  ipcMain.handle("rea:chat:mcp-app:open", async (event, raw) => {
    trusted(event);
    const input = bounded(raw, 4096);
    if (!record(input) || ![input.id, input.messageId, input.callId].every(identifier)) throw fail("MCP_APP_SOURCE", "插件页面的聊天标识无效");
    const { source } = stored(input);
    // Remounting a component releases only that component's previous session.
    for (const existing of sessions.values()) if (existing.sender === event.sender && existing.target.id === input.id && existing.target.messageId === input.messageId && existing.target.callId === input.callId) close(existing, "reopened");
    if (sessions.size >= 64) throw fail("MCP_APP_LIMIT", "打开的插件页面已达到上限，请关闭不再使用的页面");
    const session = { id: randomUUID(), target: input, source, sourceDigest: digest(source), sender: event.sender, controller: new AbortController(), client: null, busy: false, requests: new Map() };
    session.destroyed = () => close(session, "owner_destroyed");
    sessions.set(session.id, session); event.sender.once("destroyed", session.destroyed);
    const current = () => { try { assertSession(session); return true; } catch { return false; } };
    try {
      session.client = await openChatMcpAppClient({ clientPool, binding: source.binding, isCurrent: current,
        requestId: session.id, signal: session.controller.signal,
        onNotification: notification => {
          assertSession(session);
          emit(session.sender, { type: "mcp-app-notification", threadId: input.id, sessionId: session.id, notification: bounded(notification) });
        },
        onNotificationFailure: () => close(session, "notification_connection_ended"),
        confirm: request => toolApproval.request({ sender: session.sender, threadId: input.id, requestId: session.id, ...request,
          mcpAppSource: { sessionId: session.id, messageId: input.messageId, callId: input.callId, resourceUri: source.resourceUri, connectionRevision: source.connectionRevision } }) });
      assertSession(session);
      const requestId = randomUUID();
      const resource = await session.client.request({ method: "resources/read", params: { uri: source.resourceUri }, requestId, signal: session.controller.signal });
      assertSession(session);
      const tools = Array.isArray(session.client.tools) ? session.client.tools : [];
      const toolInfo = tools.find(tool => tool.name === source.toolName);
      if (!toolInfo) throw fail("MCP_APP_TOOL", "当前插件目录已没有这个工具，请检查连接设置");
      const bound = session.client.binding;
      if (!bound?.clientGeneration || bound.connectionRevision !== source.connectionRevision) throw fail("MCP_APP_CHANGED", "插件连接身份已变化，请重新打开页面");
      const httpOrigin = session.client.httpOrigin ?? null;
      const identity = { kind: httpOrigin ? "http" : "local", hostId: "local", userId: null, accountId: null,
        environmentId: bound.clientGeneration, clientGeneration: bound.clientGeneration, connectionRevision: bound.connectionRevision,
        pluginId: null, httpOrigin, ...(httpOrigin ? { url: httpOrigin } : {}), server: source.serverName };
      return bounded({ sessionId: session.id, source, clientBinding: bound,
        resourceIdentity: { context: { hostId: "local", server: source.serverName, threadId: input.id, chatnpdSessionId: session.id }, identity },
        resource, toolInput: source.toolInput, toolResult: source.toolResult, toolInfo, tools });
    } catch (error) { close(session, "open_failed"); throw error; }
  });
  ipcMain.handle("rea:chat:mcp-app:request", async (event, raw) => {
    const input = bounded(raw), session = sessionFor(event, input);
    if (!["tools/list", "tools/call", "resources/read", "resources/list", "resources/templates/list", "resources/subscribe", "resources/unsubscribe", "prompts/list"].includes(input.method)) throw fail("MCP_APP_METHOD", "当前插件页面没有声明这个宿主操作");
    const formOperation=["tools/call","resources/read"].includes(input.method);
    if (formOperation && running.has(session.target.id)) throw fail("MCP_APP_BUSY", "请等当前回复结束，再操作插件页面");
    if (session.busy) throw fail("MCP_APP_BUSY", "插件页面正在处理上一次操作，请稍后重试");
    if (formOperation && uiCalls.has(session.target.id)) throw fail("MCP_APP_BUSY", "这个聊天的插件页面正在处理另一操作，请稍后重试");
    const operationParent=assertSession(session);
    if(!identifier(operationParent.message.requestId))throw fail("MCP_APP_SOURCE","原插件页面回复缺少可核对的请求归属");
    if (formOperation) uiCalls.add(session.target.id);
    session.busy = true;
    const requestId = identifier(input.requestId) ? input.requestId : randomUUID(), controller = new AbortController();
    session.requests.set(requestId, controller);
    const ownerSignal = AbortSignal.any([session.controller.signal, controller.signal]);
    const budget = formOperation ? createChatCallBudget(ownerSignal) : null;
    const parentRequestId = operationParent.message.requestId;
    const branchRevision=operationParent.thread.replyVariants?.revision??0;
    if(budget)session.activeBranchRevision=branchRevision;
    const proof = { threadId: session.target.id, messageId: session.target.messageId, parentRequestId, callId: session.target.callId,
      branchRevision,
      sessionId: session.id, session, appRequestId: requestId, controller, sender: session.sender, sourceDigest: session.sourceDigest, toolName: input.params?.name,
      assertCurrent() {
        const current = assertSession(session); budget?.assertCurrent();
        if (session.requests.get(requestId) !== controller || current.message.requestId !== parentRequestId || running.has(session.target.id)
          || controller.signal.aborted) throw fail("MCP_APP_OPERATION_CHANGED", "原插件页面操作已结束或离开当前回复");
      } };
    const callContext = budget ? { budget, chatId: proof.threadId, assistantId: proof.messageId, turnRequestId: parentRequestId,
      toolCallId: requestId, assertCurrent: proof.assertCurrent,
      mcpAppFormHandler: (message, context) => appElicitation.request(message, context, proof) } : undefined;
    let operationSucceeded = false;
    try {
      const result = await session.client.request({ method: input.method, params: bounded(input.params ?? {}, 65536), requestId, signal: ownerSignal, callContext });
      assertSession(session);if(budget)proof.assertCurrent();
      if (input.method === "resources/read") {
        const paths = (Array.isArray(result?.contents) ? result.contents : []).filter(item => typeof item?.uri === "string" && item.uri.startsWith("file:")).map(item => ({ uri: item.uri }));
        session.readResources = [...(session.readResources ?? []), ...paths].slice(-64);
      }
      if (input.method === "tools/call") {
        // Keep a page action as an actual tool observation in the same reply.
        // Do not rewrite the original invocation that identifies this page.
        const observation = bounded({ callId: session.target.callId, tool: input.params?.name, arguments: input.params?.arguments ?? {}, result, queriedAt: Date.now() });
        try {
          const saved = store.update(session.target.id, thread => {
            const message = thread.messages.find(item => item.id === session.target.messageId && item.role === "assistant");
            if (!message) throw fail("MCP_APP_CHANGED", "原工具回复已改变");
            const actions = [...(message.mcpAppActions ?? []), observation];
            if (actions.length > 64 || Buffer.byteLength(JSON.stringify(actions)) > 1024 * 1024) throw fail("MCP_APP_LIMIT", "本条回复的插件操作记录超过保存限制");
            message.mcpAppActions = actions;
          });
          emit(event.sender, { type: "mcp-app-actions", threadId: session.target.id, messageId: session.target.messageId,
            actions: saved.messages.find(item => item.id === session.target.messageId).mcpAppActions });
        } catch { throw fail("MCP_APP_SAVE", "插件操作已执行，但聊天记录保存失败；请先检查结果，勿重复可能写入的操作。"); }
      }
      operationSucceeded = true;
      if (budget) appElicitation.settleOperation(proof, true);
      return bounded(result);
    } catch (error) {
      if (session.controller.signal.aborted || !currentSource(session) || ["MCP_CONFIG_CHANGED", "MCP_CLOSED", "MCP_PROCESS", "MCP_APP_CHANGED"].includes(error.code)) close(session, "connection_changed");
      throw error;
    } finally {
      if (budget && !operationSucceeded) { try { appElicitation.settleOperation(proof, false); } catch {} }
      budget?.close(); session.requests.delete(requestId); session.busy = false; if (formOperation) {delete session.activeBranchRevision;uiCalls.delete(session.target.id);}
    }
  });
  ipcMain.handle("rea:chat:mcp-app:cancel", (event, raw) => {
    const input = bounded(raw, 4096), session = sessionFor(event, input);
    if (!identifier(input.requestId)) throw fail("MCP_APP_REQUEST", "插件页面取消请求标识无效");
    const controller = session.requests.get(input.requestId);
    if (!controller) return { status: "not_pending" };
    controller.abort(fail("MCP_APP_CANCELLED", "插件页面操作已取消")); return { status: "canceled" };
  });
  function currentSource(session) { try { assertSession(session); return true; } catch { return false; } }
  ipcMain.handle("rea:chat:mcp-app:open-file", async (event, raw) => {
    const input = bounded(raw, 8192), session = sessionFor(event, input);
    const filesystem = require("node:fs/promises"), paths = require("node:path");
    if (typeof input.path !== "string" || !input.path || input.path.length > 4096
      || /[\x00-\x1f\x7f]/.test(input.path) || !paths.isAbsolute(input.path) || input.path.startsWith("//")) {
      throw fail("MCP_APP_FILE_INVALID", "插件文件需要本机绝对路径");
    }
    // The configured tool must have actually exposed this file in the saved
    // tool result, an approved tool action, or a resource read by this page.
    const { message } = assertSession(session);
    const observed = [session.source.toolResult,
      ...(message.mcpAppActions ?? []).filter(item => item.callId === session.target.callId).map(item => item.result),
      ...(session.readResources ?? [])];
    const { fileURLToPath } = require("node:url");
    const mentionedPaths = [];
    const collect = value => {
      if (!value || typeof value !== "object") return;
      if (typeof value.uri === "string" && value.uri.startsWith("file:")) {
        try { mentionedPaths.push(fileURLToPath(value.uri)); } catch {}
      }
      for (const [key, child] of Object.entries(value)) {
        if (key === "_meta") continue;
        if (child && typeof child === "object") collect(child);
      }
    };
    observed.forEach(collect);
    const actual = await filesystem.realpath(input.path);
    const allowed = await Promise.all(mentionedPaths.map(file => filesystem.realpath(file).catch(() => null)));
    assertSession(session);
    if (!allowed.includes(actual)) throw fail("MCP_APP_FILE_SOURCE", "这个文件尚未由当前插件的实际结果提供，请先生成或读取该文件");
    const stat = await filesystem.stat(actual);
    assertSession(session);
    if (!stat.isFile() && !stat.isDirectory()) throw fail("MCP_APP_FILE_INVALID", "插件结果需要提供实际文件或目录");
    return { path: actual };
  });
  ipcMain.handle("rea:chat:mcp-app:context", (event, raw) => {
    const input = bounded(raw, 16 * 1024 * 1024), session = sessionFor(event, input);
    if (running.has(session.target.id)) throw fail("MCP_APP_BUSY", "请等待当前回复结束后更新插件页面上下文");
    const { prepareMcpAppContext } = require("./rea-chat-mcp-context.cjs");
    const material = prepareMcpAppContext(input.params);
    const updateId = material.active ? randomUUID() : null;
    const source = messageSource(event, { sessionId: session.id, threadId: session.target.id });
    const saved = store.update(session.target.id, thread => {
      assertSession(session);
      const message = thread.messages.find(item => item.id === session.target.messageId && item.role === "assistant");
      if (!message) throw fail("MCP_APP_CHANGED", "原回复已变化，上下文未保存");
      const contexts = { ...message.mcpAppContexts };
      if (!material.active) delete contexts[session.target.callId];
      else contexts[session.target.callId] = { version: 2, sourceDigest: session.sourceDigest, source,
        title: session.source.title ?? session.source.toolName, text: material.text,
        ...(material.structuredContent === undefined ? {} : { structuredContent: material.structuredContent }),
        images: imageStore.save(material.images), updateId, updatedAt: Date.now() };
      if (Buffer.byteLength(JSON.stringify(contexts)) > 1024 * 1024) throw fail("MCP_APP_LIMIT", "本条回复的插件页面上下文超过保存限制");
      if (Object.keys(contexts).length) message.mcpAppContexts = contexts;
      else delete message.mcpAppContexts;
    });
    emit(event.sender, { type: "mcp-app-context", threadId: session.target.id, messageId: session.target.messageId,
      contexts: saved.messages.find(item => item.id === session.target.messageId).mcpAppContexts ?? {} });
    return updateId == null ? {} : { _meta: { "openai/modelContext": { updateId } } };
  });
  ipcMain.handle("rea:chat:mcp-app:draft", (event, raw) => {
    const input = bounded(raw, 42 * 1024 * 1024), session = sessionFor(event, input);
    if (running.has(session.target.id) || uiCalls.has(session.target.id)) throw fail("MCP_APP_BUSY", "请等待当前回复或插件操作结束后再追加草稿");
    if (!imageStore || !fileStore || typeof hydrate !== "function") throw fail("MCP_APP_DRAFT_UNAVAILABLE", "插件草稿保存服务尚未加载");
    const source = messageSource(event, { sessionId: session.id, threadId: session.target.id });
    const { appendMcpDraft } = require("./rea-chat-mcp-draft.cjs");
    const saved = store.update(session.target.id, thread => {
      assertSession(session);
      if (thread.archived) throw fail("MCP_APP_ARCHIVED", "请先恢复这个归档聊天，再追加插件草稿");
      const draft = appendMcpDraft({ current: thread, expected: input.expected,
        text: input.text, images: input.images, files: input.files, source, imageStore, fileStore });
      Object.assign(thread, draft, { draftImages: imageStore.save(draft.draftImages), draftFiles: fileStore.save(draft.draftFiles) });
    });
    return hydrate(saved);
  });
  ipcMain.handle("rea:chat:mcp-app:new-target", (event, raw) => {
    const input = bounded(raw, 42 * 1024 * 1024), session = sessionFor(event, input);
    if (!identifier(input.operationId)) throw fail("MCP_APP_REQUEST", "新聊天请求标识无效");
    session.newTargets ??= new Map();
    if (session.newTargets.has(input.operationId)) return hydrate(store.read(session.newTargets.get(input.operationId)));
    if (session.newTargets.size >= 32) throw fail("MCP_APP_LIMIT", "此页面创建的新聊天已达到上限");
    if (running.has(session.target.id) || uiCalls.has(session.target.id)) throw fail("MCP_APP_BUSY", "请等待当前回复或插件操作结束后再创建新聊天");
    if (!imageStore || !fileStore || typeof hydrate !== "function") throw fail("MCP_APP_DRAFT_UNAVAILABLE", "新聊天附件保存入口尚未加载");
    const origin = assertSession(session).thread;
    const source = messageSource(event, { sessionId: session.id, threadId: session.target.id });
    const { appendMcpDraft } = require("./rea-chat-mcp-draft.cjs");
    // Validate the exact source draft without writing it or copying its text.
    appendMcpDraft({ current: origin, expected: input.expected, text: "", source, imageStore, fileStore });
    const draft = appendMcpDraft({ current: { draft: "", draftImages: [], draftFiles: [] },
      expected: { text: "", imageIds: [], fileIds: [] }, text: input.text,
      images: input.images, files: input.files, source, imageStore, fileStore });
    assertSession(session);
    const saved = store.create(origin.modelSelection ?? null, target => {
      Object.assign(target, draft, { draftImages: imageStore.save(draft.draftImages), draftFiles: fileStore.save(draft.draftFiles) });
      target.title = (draft.draft.trim() || draft.draftFiles[0]?.name || draft.draftImages[0]?.name || "插件新聊天").slice(0, 60);
    });
    session.newTargets.set(input.operationId, saved.id);
    emit(event.sender, { type: "history", threadId: saved.id });
    return hydrate(saved);
  });
  ipcMain.handle("rea:chat:mcp-app:close", (event, raw) => {
    trusted(event); const input = bounded(raw, 4096), session = sessions.get(input?.sessionId);
    if (!session) return { status: "closed" };
    if (session.sender !== event.sender) throw fail("MCP_APP_OWNER", "这个插件页面属于另一窗口");
    close(session); return { status: "closed" };
  });
  ownCleanup(() => { for (const session of sessions.values()) close(session, "application_exit"); });
  function reconcileThread(threadId) { for (const session of sessions.values()) if (session.target.id === threadId && !currentSource(session)) close(session, "source_changed"); }
  function messageSource(event, input) {
    const session = sessionFor(event, input);
    if (session.target.id !== input.threadId) throw fail("MCP_APP_OWNER", "插件页面消息不能发送到另一聊天");
    return bounded({ source: "mcp_app", sourceId: session.id, untrusted: true, serverName: session.source.serverName,
      toolName: session.source.toolName, messageId: session.target.messageId, callId: session.target.callId,
      resourceUri: session.source.resourceUri, connectionRevision: session.source.connectionRevision }, 4096);
  }
  return { captureToolResult, sessions, reconcileThread, messageSource, appElicitation, hasPendingToolCall: threadId => uiCalls.has(threadId) };
}

module.exports = { installChatMcpApps };
