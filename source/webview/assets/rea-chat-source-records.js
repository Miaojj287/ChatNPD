/** Local file and executed-tool provenance. Never infer a source from prose. */
const record = value => value !== null && typeof value === "object" && !Array.isArray(value);
const list = value => Array.isArray(value) ? value : [];
const id = value => typeof value === "string" && /^[a-f0-9-]{36}$/i.test(value);
const sha = value => typeof value === "string" && /^[a-f0-9]{64}$/i.test(value);
const name = value => typeof value === "string" && value.trim() && value.length <= 255 && !/[\0\r\n/\\]/.test(value);
const text = (value,max=256) => typeof value === "string" && !/[\0\r\n]/.test(value) ? value.slice(0,max) : "";

export function snapshotInputSourceContext(message) {
  if (message?.role !== "user" || !id(message.id)) return null;
  const providedFiles = list(message.files).slice(0,4).flatMap(file => {
    if (!id(file?.id) || !name(file.name) || !sha(file.sha256) || !sha(file.textSha256)
      || !Number.isSafeInteger(file.bytes) || file.bytes <= 0 || file.bytes > 10*1024*1024 || !text(file.mime)) return [];
    return [{ id: file.id, name: file.name, mime: file.mime, kind: file.kind, bytes: file.bytes,
      sha256: file.sha256, textSha256: file.textSha256,
      textCharacters: Number.isSafeInteger(file.extraction?.chars) ? file.extraction.chars : null }];
  });
  return providedFiles.length ? { messageId: message.id, status: message.status, providedFiles } : null;
}

export function collectLocalChatSources(message, sourceContext = []) {
  const sources = [];
  for (const value of [...list(sourceContext).slice(-64), message]) {
    if (!record(value)) continue;
    const messageId = value.messageId ?? value.id;
    for (const file of list(value.providedFiles).slice(0,4)) {
      if (!id(messageId) || !id(file.id) || !name(file.name) || !sha(file.sha256) || !sha(file.textSha256)) continue;
      sources.push({ kind: "file-source", key: `local-file:${messageId}:${file.id}`, label: file.name, title: file.name,
        fileName: file.name, mimeType: file.mime, localMessageId: messageId, sourceMessageId: messageId,
        localFile: file, providedInput: true, prior: true });
    }
    for (const [index, observation] of list(value.research).slice(0,128).entries()) {
      const result = observation?.result;
      if (!record(result) || result.ok !== true || result.status !== "complete" || !record(result.result)
        || !text(result.connection) || !text(result.tool)) continue;
      sources.push({ kind: "plugin", key: `local-tool:${messageId}:${index}`, label: text(result.tool), title: text(result.tool),
        localMessageId: messageId, sourceMessageId: messageId, connection: text(result.connection),
        toolName: text(result.tool), evidence: "executed-mcp-tool", observationIndex: index,
        ...(typeof result.retrievedAt === "string" ? { retrievedAt: result.retrievedAt } : {}), prior: value !== message });
    }
  }
  return sources.slice(0,256);
}

export function sourceFileFromThread(thread, source) {
  if (source?.kind !== "file-source" || !source.localFile || !id(source.localMessageId)) throw Error("文件来源记录无效。");
  const message = thread?.messages?.find(message => message.id === source.localMessageId && message.role === "user");
  const file = message?.files?.find(file => file.id === source.localFile.id);
  if (!file || file.sha256 !== source.localFile.sha256 || file.textSha256 !== source.localFile.textSha256
    || file.name !== source.localFile.name || file.bytes !== source.localFile.bytes || file.mime !== source.localFile.mime) throw Error("文件来源已改变，请重新打开来源。");
  if (file.error || !file.dataUrl) throw Error("原文件不可读取或校验失败，已保留原记录。");
  return file;
}
