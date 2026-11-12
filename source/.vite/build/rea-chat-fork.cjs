"use strict";

const { forkSavedPath, captureActiveBranch } = require("./rea-chat-reply-variants.cjs");
const { validateBinding } = require("./rea-chat-mcp-app-resource.cjs");
const clone = value => JSON.parse(JSON.stringify(value));
const same = (a, b) => JSON.stringify(a) === JSON.stringify(b);
const fail = message => Object.assign(Error(message), { code: "CHAT_FORK_SOURCE" });

function prepareChatFork(source, input) {
  rejectSubagentFork(source);
  const path = forkSavedPath(source, input);
  for(const message of path.messages)for(const file of message.outputFiles??[])require("./rea-chat-output-files.cjs").validateOutputFileSource(file,message,source.id);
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
  for(const message of target.messages)for(const file of message.outputFiles??[])file.threadId=target.id;
  for(const message of target.messages)for(const input of message.userInputRequests??[]){
    if(input.threadId!==source.id||input.localMessageId!==message.id||input.requestId!==message.requestId)throw fail("原提问记录归属无法核对，新分支未创建");
    input.threadId=target.id;
  }
  for(const message of target.messages)for(const input of message.mcpElicitations??[]){
    if(input.threadId!==source.id||input.localMessageId!==message.id||input.requestId!==message.requestId)throw fail("原插件表单归属无法核对，新分支未创建");
    input.threadId=target.id;if(input.status==="pending")input.status="interrupted";
  }
  captureActiveBranch(target);
  return target;
}

module.exports = { prepareChatFork, initializeChatFork, nextForkTitle };
const rejectSubagentFork = source => { if(source?.subAgent)throw Error('子任务历史只读，请从父聊天创建分支'); };
