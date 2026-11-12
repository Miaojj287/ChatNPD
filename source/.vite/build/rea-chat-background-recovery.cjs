"use strict";
const fs = require("node:fs");
const path = require("node:path");
const { createHash, randomUUID } = require("node:crypto");
const MAX_BYTES = 48 * 1024 * 1024;
const uuid = value => typeof value === "string" && /^[0-9a-f-]{36}$/.test(value);
const sha = value => createHash("sha256").update(value).digest("hex");
const clone = value => JSON.parse(JSON.stringify(value));
const fail = message => Object.assign(Error(message), { code: "BACKGROUND_RECOVERY" });
function configIdentity(settings, key) {
  return sha(JSON.stringify({ baseUrl: settings.baseUrl, model: settings.model, wireApi: settings.wireApi,
    reasoningEffort: settings.reasoningEffort ?? null, supportsImages: settings.supportsImages === true,
    supportsImageGeneration: settings.supportsImageGeneration === true, supportsBackgroundResponses: settings.supportsBackgroundResponses === true,
    keyDigest: sha(key ?? "") }));
}
function pathIdentity(thread) {
  return sha(JSON.stringify({ branchRevision: thread.replyVariants?.revision ?? 0,
    messages: thread.messages.slice(0, -1).map(message => ({ id: message.id, role: message.role, text: message.text,
      images: message.images ?? [], files: message.files ?? [], editedAt: message.editedAt ?? null })),
    toolConnections: thread.toolConnections ?? [] }));
}
function resumableReply(thread) {
  const message = thread?.messages?.at(-1), descriptor = message?.backgroundRecovery;
  return message?.role === "assistant" && ["interrupted", "stopped", "error"].includes(message.status)
    && descriptor?.version === 1 && descriptor.available === true && uuid(descriptor.checkpointId)
    && descriptor.localMessageId === message.id && descriptor.requestId === message.requestId ? message : null;
}
function checkedState(value) {
  const state = value?.orchestration, stream = value?.stream, native = value?.nativeSeed;
  if (!state || !stream || !native || typeof native.rawText !== "string" || Buffer.byteLength(native.rawText) > 8 * 1024 * 1024
    || typeof stream.text !== "string" || !Array.isArray(stream.segments) || !Array.isArray(stream.items)
    || !Array.isArray(stream.calls) || !Array.isArray(stream.citations) || !Array.isArray(stream.summarySegments)
    || ["output", "pendingText", "publishedText", "publicCommentary", "narrationRaw"].some(key => typeof state[key] !== "string")
    || ["pendingPublicCarriers", "pendingImageOutputs", "research", "requiredResearchTools"].some(key => !Array.isArray(state[key]))
    || !Number.isInteger(state.callsMade) || state.callsMade < 0 || state.callsMade > 64
    || !Number.isInteger(state.nativeContinuations) || state.nativeContinuations < 0 || state.nativeContinuations > 2
    || !Number.isInteger(state.evidenceAttempts) || state.evidenceAttempts < 0
    || !Number.isSafeInteger(state.replyDeadline) || state.replyDeadline <= Date.now()) throw fail("后台回复恢复状态不完整或已超过本机期限，原内容保留");
  return value;
}
function createBackgroundRecoveryStore(home) {
  const directory = path.join(home, "rea-chat-background-recovery-v1");
  function file(checkpointId) { if (!uuid(checkpointId)) throw fail("后台回复恢复标识无效"); return path.join(directory, checkpointId + ".json"); }
  function checkedEntry(name, kind, optional = false) {
    const info = fs.lstatSync(name, { throwIfNoEntry: false });
    if (!info && optional) return null;
    if (!info || info.isSymbolicLink() || (typeof process.getuid === "function" && info.uid !== process.getuid())
      || info.mode & 0o077 || !(kind === "directory" ? info.isDirectory() : info.isFile())) throw fail("后台回复恢复文件的权限或身份无效，原数据保留");
    return info;
  }
  return {
    save({ checkpointId = randomUUID(), thread, messageId, requestId, settings, key, orchestration, stream, nativeSeed }) {
      if (!uuid(thread.id) || !uuid(messageId) || !uuid(requestId) || settings.wireApi !== "responses"
        || settings.supportsBackgroundResponses !== true || stream?.complete || !stream?.responseId
        || orchestration?.body?.background !== true) return null;
      const message = thread.messages.at(-1);
      if (message?.id !== messageId || message.requestId !== requestId) throw fail("后台回复已离开当前分支，恢复记录未写入");
      const value = { version: 1, checkpointId, threadId: thread.id, localMessageId: messageId, requestId,
        responseId: stream.responseId, branchRevision: thread.replyVariants?.revision ?? 0,
        configIdentity: configIdentity(settings, key), pathIdentity: pathIdentity(thread), modelSelection: message.modelSelection ?? null,
        messageEditedAt: message.editedAt ?? null,
        orchestration, stream, nativeSeed, savedAt: Date.now() };
      const bytes = JSON.stringify(value); if (Buffer.byteLength(bytes) > MAX_BYTES) throw fail("后台回复恢复记录超过保存限制，原回复保留");
      fs.mkdirSync(directory, { recursive: true, mode: 0o700 }); checkedEntry(directory, "directory");
      const destination = file(checkpointId), temporary = file(randomUUID());
      try { const fd = fs.openSync(temporary, "wx", 0o600); try { fs.writeFileSync(fd, bytes); fs.fsyncSync(fd); } finally { fs.closeSync(fd); } fs.renameSync(temporary, destination); }
      finally { fs.rmSync(temporary, { force: true }); }
      return { version: 1, checkpointId, localMessageId: messageId, requestId, available: true, responseId: stream.responseId };
    },
    read(thread, settings, key, checkpointId) {
      const message = resumableReply(thread);
      if (!message || thread.archived || message.backgroundRecovery.checkpointId !== checkpointId) throw fail("此回复没有可接续的后台任务，原记录保留");
      if (settings.wireApi !== "responses" || settings.supportsBackgroundResponses !== true) throw fail("此模型尚未启用后台任务读取，回复未接续");
      checkedEntry(directory, "directory"); const name = file(checkpointId), info = checkedEntry(name, "file");
      if (info.size > MAX_BYTES) throw fail("后台回复恢复记录超过读取限制");
      const fd = fs.openSync(name, fs.constants.O_RDONLY | (fs.constants.O_NOFOLLOW ?? 0)); let value;
      try { const opened = fs.fstatSync(fd); if (opened.dev !== info.dev || opened.ino !== info.ino || opened.size > MAX_BYTES) throw fail("后台回复恢复文件已变化"); value = JSON.parse(fs.readFileSync(fd, "utf8")); }
      finally { fs.closeSync(fd); }
      if (value?.version !== 1 || value.checkpointId !== checkpointId || value.threadId !== thread.id
        || value.localMessageId !== message.id || value.requestId !== message.requestId || value.responseId !== message.backgroundRecovery.responseId
        || value.stream?.responseId !== value.responseId || value.stream?.complete || value.orchestration?.body?.background !== true
        || value.orchestration.body.model !== settings.model || !Number.isInteger(value.orchestration.roundIndex)
        || value.orchestration.roundIndex < 0 || value.orchestration.roundIndex >= 12
        || value.branchRevision !== (thread.replyVariants?.revision ?? 0) || value.pathIdentity !== pathIdentity(thread)
        || value.configIdentity !== configIdentity(settings, key) || JSON.stringify(value.modelSelection) !== JSON.stringify(message.modelSelection ?? null)) {
        throw fail("后台回复的分支或模型配置已变化，原内容保留，未向其它连接发送任务");
      }
      if ((value.messageEditedAt ?? null) !== (message.editedAt ?? null)) throw fail("此回复已在本机编辑，后台恢复不会覆盖该修改");
      return checkedState(clone(value));
    },
    remove(checkpointId) { if (checkedEntry(directory, "directory", true) && checkedEntry(file(checkpointId), "file", true)) fs.unlinkSync(file(checkpointId)); },
  };
}
module.exports = { createBackgroundRecoveryStore, resumableReply, configIdentity, pathIdentity };
