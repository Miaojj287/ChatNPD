"use strict";

const { randomUUID } = require("node:crypto");
const record = value => value !== null && typeof value === "object" && !Array.isArray(value);
const clone = value => JSON.parse(JSON.stringify(value));
const fail = (code, message) => Object.assign(Error(message), { code });
const validId = value => typeof value === "string" && value.length > 0 && value.length <= 512 && !value.includes("\0");

function checkMessage(message) {
  if (!record(message) || !validId(message.id) || typeof message.text !== "string"
    || !["user", "assistant"].includes(message.role)) throw fail("REPLY_BRANCH_INVALID", "回复版本记录无法读取，原数据已保留");
}

/** Active message bodies live only in thread.messages. Inactive nodes keep
 * their complete stored message, including attachments, native data and edits.
 * Call these helpers on raw store records, before attachment hydration. */
function readGraph(thread) {
  if (!record(thread) || !Array.isArray(thread.messages)) throw fail("REPLY_BRANCH_INVALID", "聊天记录无法读取，原数据已保留");
  const stored = thread.replyVariants;
  if (stored != null && (!record(stored) || stored.version !== 1 || !Array.isArray(stored.nodes)
    || !Array.isArray(stored.choices) || !Number.isSafeInteger(stored.revision) || stored.revision < 0)) {
    throw fail("REPLY_BRANCH_INVALID", "回复版本记录无法读取，原数据已保留");
  }
  const nodes = new Map(), choices = new Map();
  for (const node of stored?.nodes ?? []) {
    if (!record(node) || !validId(node.id) || node.parentId !== null && !validId(node.parentId) || nodes.has(node.id)) {
      throw fail("REPLY_BRANCH_INVALID", "回复分支标识无效，原数据已保留");
    }
    if (node.message != null) { checkMessage(node.message); if (node.message.id !== node.id) throw fail("REPLY_BRANCH_INVALID", "回复分支与消息不一致"); }
    nodes.set(node.id, { id: node.id, parentId: node.parentId, ...(node.message != null ? { message: clone(node.message) } : {}) });
  }
  for (const choice of stored?.choices ?? []) {
    if (!record(choice) || choice.parentId !== null && !validId(choice.parentId) || !validId(choice.childId) || choices.has(choice.parentId)) {
      throw fail("REPLY_BRANCH_INVALID", "回复分支选择无效，原数据已保留");
    }
    choices.set(choice.parentId, choice.childId);
  }
  let parentId = null;
  const activeIds = new Set();
  for (const message of thread.messages) {
    checkMessage(message);
    if (activeIds.has(message.id)) throw fail("REPLY_BRANCH_INVALID", "聊天消息标识重复，原数据已保留");
    const previous = nodes.get(message.id);
    if (previous && previous.parentId !== parentId) throw fail("REPLY_BRANCH_INVALID", "聊天消息父分支已变化，请重新打开会话");
    nodes.set(message.id, { id: message.id, parentId, message: clone(message) });
    choices.set(parentId, message.id); activeIds.add(message.id); parentId = message.id;
  }
  // The visible path is authoritative. Do not silently restore a formerly
  // selected later branch after an intentional truncation/regeneration.
  choices.delete(parentId);
  const children = new Map();
  for (const node of nodes.values()) {
    if (!node.message || node.parentId !== null && !nodes.has(node.parentId)) throw fail("REPLY_BRANCH_INVALID", "回复分支缺少消息或父上下文，原数据已保留");
    const siblings = children.get(node.parentId) ?? []; siblings.push(node.id); children.set(node.parentId, siblings);
  }
  const queue = [...(children.get(null) ?? [])], visited = new Set();
  for (let index = 0; index < queue.length; index++) {
    const id = queue[index]; if (visited.has(id)) throw fail("REPLY_BRANCH_INVALID", "回复分支存在循环，原数据已保留");
    visited.add(id); queue.push(...(children.get(id) ?? []));
  }
  if (visited.size !== nodes.size) throw fail("REPLY_BRANCH_INVALID", "回复分支存在循环，原数据已保留");
  for (const [parent, child] of choices) if (!nodes.has(child) || nodes.get(child).parentId !== parent) {
    throw fail("REPLY_BRANCH_INVALID", "回复分支选择与消息不一致，原数据已保留");
  }
  return { version: 1, revision: stored?.revision ?? 0, nodes, choices, children, activeLeafId: parentId };
}

function ancestry(graph, id) {
  const result = [];
  for (let node = graph.nodes.get(id); node; node = node.parentId == null ? null : graph.nodes.get(node.parentId)) result.push(node.id);
  return result.reverse();
}

function selectedPath(graph, id) {
  const path = ancestry(graph, id);
  let leaf = id;
  while (graph.choices.has(leaf)) { leaf = graph.choices.get(leaf); path.push(leaf); }
  return path;
}

function writeGraph(thread, graph, path) {
  const active = new Set(path);
  const messages = path.map(id => clone(graph.nodes.get(id).message));
  const metadata = { version: 1, revision: graph.revision, activeLeafId: path.at(-1) ?? null,
    nodes: [...graph.nodes.values()].map(node => ({ id: node.id, parentId: node.parentId,
      ...(!active.has(node.id) ? { message: clone(node.message) } : {}) })),
    choices: [...graph.choices].map(([parentId, childId]) => ({ parentId, childId })) };
  thread.messages = messages; thread.replyVariants = metadata;
}

function requestFor(input) { return typeof input === "string" ? { messageId: input } : input ?? {}; }
function mutationAllowed(thread, graph, input) {
  if (thread.archived) throw fail("REPLY_BRANCH_ARCHIVED", "请先恢复这个归档聊天");
  if (thread.messages.some(message => message.status === "streaming")) throw fail("REPLY_BRANCH_BUSY", "请等待当前回复结束后操作回复版本");
  if (input.expectedRevision != null && input.expectedRevision !== graph.revision) throw fail("REPLY_BRANCH_CHANGED", "回复版本已变化，请重新打开会话后再试");
}

function replyNode(graph, input) {
  const node = graph.nodes.get(input.messageId ?? input.assistantMessageId);
  const prompt = node?.parentId == null ? null : graph.nodes.get(node.parentId);
  if (node?.message.role !== "assistant" || prompt?.message.role !== "user") throw fail("REPLY_VARIANT_TARGET", "这条回复没有对应的已保存提问");
  return { node, prompt };
}

function description(graph, node, prompt) {
  const variantIds = (graph.children.get(prompt.id) ?? []).filter(id => graph.nodes.get(id).message.role === "assistant");
  const activeId = graph.choices.get(prompt.id);
  return { messageId: node.id, promptMessageId: prompt.id, variantIds,
    activeVariantIndex: variantIds.indexOf(activeId), activeVariantId: activeId ?? null,
    branchRevision: graph.revision, activeLeafId: graph.activeLeafId,
    variants: variantIds.map(id => {
      const message = graph.nodes.get(id).message;
      return { id, status: message.status, createdAt: message.createdAt,
        ...(message.model != null ? { model: message.model } : {}),
        ...(message.modelSelection != null ? { modelSelection: clone(message.modelSelection) } : {}) };
    }) };
}

/** Read-only, including for a v1 transcript not yet storing branch metadata. */
function describeVariant(thread, input) {
  const graph = readGraph(thread), request = requestFor(input);
  if (request.messageId != null || request.assistantMessageId != null) {
    const { node, prompt } = replyNode(graph, request); return description(graph, node, prompt);
  }
  return { branchRevision: graph.revision, activeLeafId: graph.activeLeafId,
    groups: thread.messages.filter(message => message.role === "assistant").flatMap(message => {
      const node = graph.nodes.get(message.id), prompt = graph.nodes.get(node.parentId);
      return prompt?.message.role === "user" ? [description(graph, node, prompt)] : [];
    }) };
}

/** Store callback helper: captures normal sends/edits/stream snapshots without
 * changing the branch revision or any draft, configuration or thread title. */
function captureActiveBranch(thread) {
  const graph = readGraph(thread);
  writeGraph(thread, graph, thread.messages.map(message => message.id));
  return { branchRevision: graph.revision, activeLeafId: graph.activeLeafId };
}

/** Store callback helper. Reuses the saved user prompt and its exact parent
 * path, stores the previous answer/later branch, then adds one fresh answer. */
function startRegeneration(thread, input) {
  const request = requestFor(input), graph = readGraph(thread);
  mutationAllowed(thread, graph, request);
  const { node, prompt } = replyNode(graph, request);
  if (request.assistant != null && (!record(request.assistant) || request.assistant.role != null && request.assistant.role !== "assistant"
    || request.assistant.text != null && request.assistant.text !== "")) throw fail("REPLY_REGENERATE_INPUT", "新回复记录无效");
  const assistant = { ...clone(request.assistant ?? {}), id: request.assistant?.id ?? request.assistantId ?? randomUUID(),
    requestId: request.assistant?.requestId ?? request.requestId ?? randomUUID(), role: "assistant", text: "", status: "streaming",
    createdAt: request.assistant?.createdAt ?? request.createdAt ?? Date.now() };
  if (!validId(assistant.id) || !validId(assistant.requestId) || !Number.isFinite(assistant.createdAt) || graph.nodes.has(assistant.id)) {
    throw fail("REPLY_REGENERATE_INPUT", "新回复标识无效或已存在");
  }
  const path = ancestry(graph, prompt.id), contextMessages = path.map(id => clone(graph.nodes.get(id).message));
  graph.nodes.set(assistant.id, { id: assistant.id, parentId: prompt.id, message: assistant });
  graph.children.set(prompt.id, [...(graph.children.get(prompt.id) ?? []), assistant.id]);
  for (let index = 0; index < path.length; index++) graph.choices.set(index ? path[index - 1] : null, path[index]);
  graph.choices.set(prompt.id, assistant.id); graph.revision++; graph.activeLeafId = assistant.id;
  writeGraph(thread, graph, [...path, assistant.id]);
  return { promptMessageId: prompt.id, previousAssistantId: node.id, assistantId: assistant.id, requestId: assistant.requestId,
    contextMessages, assistant: clone(assistant), ...description(graph, graph.nodes.get(assistant.id), prompt) };
}

/** Store callback helper: restores both the chosen answer and that answer's
 * previously selected descendants, while retaining the branch being left. */
function selectVariant(thread, input) {
  const request = requestFor(input), graph = readGraph(thread);
  mutationAllowed(thread, graph, request);
  const { node, prompt } = replyNode(graph, request);
  const path = selectedPath(graph, node.id);
  for (let index = 0; index < path.length; index++) graph.choices.set(index ? path[index - 1] : null, path[index]);
  graph.choices.delete(path.at(-1) ?? null); graph.revision++; graph.activeLeafId = path.at(-1) ?? null;
  writeGraph(thread, graph, path);
  return description(graph, node, prompt);
}

function promptNode(graph, input) {
  const node = graph.nodes.get(input.messageId ?? input.promptMessageId);
  if (node?.message.role !== "user") throw fail("PROMPT_VARIANT_TARGET", "这个已保存提问版本不存在");
  return node;
}

function promptDescription(graph, node) {
  const variantIds = (graph.children.get(node.parentId) ?? []).filter(id => graph.nodes.get(id).message.role === "user");
  const activeId = graph.choices.get(node.parentId);
  return { messageId: node.id, promptMessageId: node.id, parentMessageId: node.parentId, variantIds,
    activeVariantId: activeId ?? null, activeVariantIndex: variantIds.indexOf(activeId),
    branchRevision: graph.revision, activeLeafId: graph.activeLeafId,
    variants: variantIds.map(id => {
      const message = graph.nodes.get(id).message;
      return { id, status: message.status, createdAt: message.createdAt,
        imageCount: message.images?.length ?? 0, fileCount: message.files?.length ?? 0 };
    }) };
}

/** Read-only prompt sibling groups, including a legacy v1 transcript. */
function describePromptVariant(thread, input) {
  const graph = readGraph(thread), request = requestFor(input);
  if (request.messageId != null || request.promptMessageId != null) return promptDescription(graph, promptNode(graph, request));
  return { branchRevision: graph.revision, activeLeafId: graph.activeLeafId,
    groups: thread.messages.filter(message => message.role === "user").map(message => promptDescription(graph, graph.nodes.get(message.id))) };
}

/** Store callback helper. An edited submitted prompt becomes a same-parent
 * user sibling with inherited exact attachments and one fresh assistant. The
 * original prompt, answer versions and later branches remain untouched. */
function startPromptEdit(thread, input) {
  const request = requestFor(input), graph = readGraph(thread);
  mutationAllowed(thread, graph, request);
  const previous = promptNode(graph, request);
  if (!thread.messages.some(message => message.id === previous.id && message.role === "user")) {
    throw fail("PROMPT_EDIT_INACTIVE", "请先切换到这个提问版本，再编辑已发送内容");
  }
  if (request.expectedText != null && request.expectedText !== previous.message.text) throw fail("PROMPT_EDIT_CHANGED", "提问内容已变化，请重新打开会话后再编辑");
  if (typeof request.text !== "string" || request.text.length > 1024 * 1024 || request.text.includes("\0")
    || !request.text.trim() && !previous.message.images?.length && !previous.message.files?.length) throw fail("PROMPT_EDIT_INPUT", "请输入提问内容或保留原附件");
  if (request.text === previous.message.text) throw fail("PROMPT_EDIT_UNCHANGED", "提问内容没有变化");
  if (request.assistant != null && (!record(request.assistant) || request.assistant.role != null && request.assistant.role !== "assistant"
    || request.assistant.text != null && request.assistant.text !== "")) throw fail("PROMPT_EDIT_INPUT", "新回复记录无效");
  const createdAt = request.createdAt ?? Date.now();
  const prompt = { ...clone(previous.message), id: request.promptId ?? randomUUID(), text: request.text, createdAt, status: "complete" };
  const assistant = { ...clone(request.assistant ?? {}), id: request.assistant?.id ?? request.assistantId ?? randomUUID(),
    requestId: request.assistant?.requestId ?? request.requestId ?? randomUUID(), role: "assistant", text: "", status: "streaming",
    createdAt: request.assistant?.createdAt ?? createdAt };
  if (!validId(prompt.id) || !validId(assistant.id) || !validId(assistant.requestId) || prompt.id === assistant.id
    || !Number.isFinite(prompt.createdAt) || !Number.isFinite(assistant.createdAt) || graph.nodes.has(prompt.id) || graph.nodes.has(assistant.id)) {
    throw fail("PROMPT_EDIT_INPUT", "新提问或回复的标识无效或已存在");
  }
  const path = previous.parentId == null ? [] : ancestry(graph, previous.parentId);
  graph.nodes.set(prompt.id, { id: prompt.id, parentId: previous.parentId, message: prompt });
  graph.nodes.set(assistant.id, { id: assistant.id, parentId: prompt.id, message: assistant });
  graph.children.set(previous.parentId, [...(graph.children.get(previous.parentId) ?? []), prompt.id]);
  graph.children.set(prompt.id, [assistant.id]);
  for (let index = 0; index < path.length; index++) graph.choices.set(index ? path[index - 1] : null, path[index]);
  graph.choices.set(previous.parentId, prompt.id); graph.choices.set(prompt.id, assistant.id);
  graph.revision++; graph.activeLeafId = assistant.id;
  writeGraph(thread, graph, [...path, prompt.id, assistant.id]);
  return { previousPromptId: previous.id, newPromptId: prompt.id, promptMessageId: prompt.id,
    assistantId: assistant.id, requestId: assistant.requestId, prompt: clone(prompt), assistant: clone(assistant),
    contextMessages: [...path.map(id => clone(graph.nodes.get(id).message)), clone(prompt)], ...promptDescription(graph, graph.nodes.get(prompt.id)) };
}

/** Restore a saved user prompt and that prompt's remembered answer/descendants. */
function selectPromptVariant(thread, input) {
  const request = requestFor(input), graph = readGraph(thread);
  mutationAllowed(thread, graph, request);
  const prompt = promptNode(graph, request), path = selectedPath(graph, prompt.id);
  for (let index = 0; index < path.length; index++) graph.choices.set(index ? path[index - 1] : null, path[index]);
  graph.choices.delete(path.at(-1) ?? null); graph.revision++; graph.activeLeafId = path.at(-1) ?? null;
  writeGraph(thread, graph, path);
  return promptDescription(graph, prompt);
}

/** Search only persisted user/assistant nodes, including remembered branches.
 * Active bodies are preferred and never duplicated by the graph's metadata. */
function searchableBranchMessages(thread) {
  const graph = readGraph(thread), activeIds = new Set(thread.messages.map(message => message.id));
  return { revision: graph.revision, messages: [
    ...thread.messages.map(message => ({ message, active: true })),
    ...[...graph.nodes.values()].filter(node => !activeIds.has(node.id)).map(node => ({ message: node.message, active: false })),
  ] };
}

/** Resolve an exact search hit to its saved path and remembered descendants.
 * Archived results can be previewed on a clone without changing their record. */
function openSavedMessageBranch(thread, input, { preview = false } = {}) {
  const request = requestFor(input), graph = readGraph(thread), node = graph.nodes.get(request.messageId);
  if (!node) throw fail("SEARCH_MESSAGE_MISSING", "搜索命中的消息已不存在，请重新搜索");
  if (request.expectedRevision !== graph.revision) throw fail("SEARCH_BRANCH_CHANGED", "聊天版本已变化，请重新搜索后打开");
  if (!preview) mutationAllowed(thread, graph, request);
  const result = preview ? clone(thread) : thread;
  if (thread.messages.some(message => message.id === node.id)) return { thread: result, messageId: node.id, changed: false };
  const path = selectedPath(graph, node.id);
  for (let index = 0; index < path.length; index++) graph.choices.set(index ? path[index - 1] : null, path[index]);
  graph.choices.delete(path.at(-1) ?? null);
  if (!preview) graph.revision++;
  graph.activeLeafId = path.at(-1) ?? null;
  writeGraph(result, graph, path);
  return { thread: result, messageId: node.id, changed: true };
}

/** A separate chat starts with the selected path through this saved answer.
 * It does not change the source's selected children or retained alternatives. */
function forkSavedPath(thread, input) {
  const graph = readGraph(thread), request = requestFor(input);
  if (request.expectedRevision !== graph.revision) throw fail("REPLY_BRANCH_CHANGED", "回复版本已变化，请重新打开后新建分支聊天");
  const { node } = replyNode(graph, request);
  const path = ancestry(graph, node.id), messages = path.map(id => clone(graph.nodes.get(id).message));
  if (messages.some(message => message.status === "streaming")) throw fail("REPLY_BRANCH_BUSY", "请等待当前回复结束后新建分支聊天");
  return { sourceThreadId: thread.id, messageId: node.id, branchRevision: graph.revision, messages };
}

module.exports = { startRegeneration, selectVariant, describeVariant, captureActiveBranch, forkSavedPath,
  startPromptEdit, selectPromptVariant, describePromptVariant, searchableBranchMessages, openSavedMessageBranch };
