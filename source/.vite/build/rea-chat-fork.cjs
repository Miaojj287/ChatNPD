"use strict";

const { forkSavedPath, captureActiveBranch } = require("./rea-chat-reply-variants.cjs");
const { validateBinding } = require("./rea-chat-mcp-app-resource.cjs");
const clone = value => JSON.parse(JSON.stringify(value));
const same = (a, b) => JSON.stringify(a) === JSON.stringify(b);
const fail = message => Object.assign(Error(message), { code: "CHAT_FORK_SOURCE" });

function prepareChatFork(source, input) {
  const path = forkSavedPath(source, input);
  // Only recorded UI sources can be reassigned to the new Chat owner. Keep
  // actual result and connection identity; a new pool supplies a new client.
  for (const message of path.messages) for (const app of message.mcpApps ?? []) {
    const binding = validateBinding(app.binding);
    const observation = message.research?.find(row => row.result?.mcpApp?.callId === app.callId)?.result;
    if (app.threadId !== source.id || binding.threadId !== source.id || app.messageId !== message.id
      || binding.messageId !== message.id || !same(observation?.mcpApp, app.binding)
      || !same(observation?.result, app.toolResult) || !same(observation?.toolInput ?? {}, app.toolInput)) {
      throw fail("原插件来源无法核对，新分支尚未创建");
    }
  }
  return { ...path, id: source.id };
}

function nextForkTitle(source, entries) {
  const base = source.forkOrigin?.baseTitle ?? source.title ?? "新聊天";
  const titles = new Set(entries.map(row => row.title));
  let index = 2;
  while (titles.has(`${base} (${index})`)) index++;
  return { baseTitle: base, title: `${base} (${index})` };
}

function initializeChatFork(target, source, prepared, { operationId, entries }) {
  const { title, baseTitle } = nextForkTitle(source, entries);
  target.title = title;
  target.messages = clone(prepared.messages);
  if (source.reasoningSelection) target.reasoningSelection = clone(source.reasoningSelection);
  if (source.toolConnections) target.toolConnections = clone(source.toolConnections);
  target.forkOrigin = { version: 1, sourceThreadId: source.id, messageId: prepared.messageId,
    sourceBranchRevision: prepared.branchRevision, operationId, baseTitle, createdAt: target.createdAt };
  for (const message of target.messages) for (const app of message.mcpApps ?? []) {
    app.threadId = target.id;
    app.binding.threadId = target.id;
    const observed = message.research.find(row => row.result?.mcpApp?.callId === app.callId);
    observed.result.mcpApp.threadId = target.id;
  }
  captureActiveBranch(target);
  return target;
}

module.exports = { prepareChatFork, initializeChatFork, nextForkTitle };
