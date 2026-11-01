/** Ordinary Chat's native state registration. No files, network or host tools
 * are exposed. Current metadata identifies precisely which widgets may submit. */
const hosts = new Map();
const encoder = new TextEncoder();
const MAX_BYTES = 1024 * 1024;
const MAX_REFERENCES = 64;
const record = value => value != null && typeof value === "object" && !Array.isArray(value);

function boundedJson(value) {
  let nodes = 0;
  const visit = (item, depth) => {
    if (++nodes > 20000 || depth > 32) throw Error("动态上下文超出大小限制");
    if (item === null || typeof item === "boolean" || typeof item === "number" && Number.isFinite(item)) return;
    if (typeof item === "string") { if (encoder.encode(item).byteLength > MAX_BYTES) throw Error("动态上下文超出大小限制"); return; }
    if (Array.isArray(item)) { item.forEach(child => visit(child, depth + 1)); return; }
    if (record(item) && [Object.prototype, null].includes(Object.getPrototypeOf(item))) { for (const key of Object.keys(item)) visit(item[key], depth + 1); return; }
    throw Error("动态上下文格式无效");
  };
  visit(value, 0);
  const json = JSON.stringify(value);
  if (encoder.encode(json).byteLength > MAX_BYTES) throw Error("动态上下文超过1 MiB，请减少内容后重试");
  return JSON.parse(json);
}

/** Revision identity only; main-process membership uses its own saved source. */
export function nativeMetadataFingerprint(metadata) {
  const text = JSON.stringify(metadata ?? null);
  let first = 2166136261, second = 2246822519;
  for (let index = 0; index < text.length; index++) {
    const code = text.charCodeAt(index);
    first = Math.imul(first ^ code, 16777619); second = Math.imul(second ^ code, 3266489917);
  }
  return `native-v1:${encoder.encode(text).byteLength}:${(first >>> 0).toString(16)}:${(second >>> 0).toString(16)}`;
}

export function nativeReferenceIdentity(metadata, messageId) {
  const refs = Array.isArray(metadata?.contentReferences) ? metadata.contentReferences : Array.isArray(metadata?.content_references) ? metadata.content_references : [];
  const result = refs.flatMap((ref, index) => {
    if (!record(ref) || ref.model_dil_v2 == null && ref.dil == null) return [];
    if (ref.model_dil_v2 != null && (typeof ref.model_dil_v2.code !== "string" || !ref.model_dil_v2.code.trim())) return [];
    if (ref.dil != null && !record(ref.dil) && typeof ref.dil !== "string" && !Array.isArray(ref.dil)) return [];
    const sourceMessageId = typeof ref.source_message_id === "string" ? ref.source_message_id : messageId;
    return [{ index, sourceMessageId, referenceId: `${sourceMessageId || "message"}:${index}` }];
  });
  if (!result.length && (typeof metadata?.model_dil_v2?.code === "string" && metadata.model_dil_v2.code.trim()
    || metadata?.model_dil?.dil != null || metadata?.dil != null || record(metadata?.prebuiltWidget))) {
    result.push({ index: -1, sourceMessageId: messageId, referenceId: `${messageId || "message"}:root` });
  }
  return result;
}

const hostKey = (threadId, messageId, referenceId) => JSON.stringify([threadId, messageId, referenceId]);
function checkedState(value) {
  const state = boundedJson(value);
  if (!record(state) || Object.keys(state).length > 128) throw Error("动态控件状态格式无效");
  for (const [key, text] of Object.entries(state)) if (key.length > 256 || key.includes("\0")
    || typeof text !== "string" || encoder.encode(text).byteLength > 65536) throw Error("动态控件状态无效或过长");
  return state;
}

export function registerNativeContextHost({ threadId, messageId, referenceId, index, sourceMessageId,
  metadata, readState, isCurrent, flush } = {}) {
  if (typeof threadId !== "string" || !threadId || typeof messageId !== "string" || !messageId
    || typeof readState !== "function" || typeof isCurrent !== "function" || flush != null && typeof flush !== "function") throw Error("动态控件上下文无法登记");
  const source = boundedJson(metadata);
  if (!nativeReferenceIdentity(source, messageId).some(ref => ref.index === index && ref.sourceMessageId === sourceMessageId && ref.referenceId === referenceId)) throw Error("动态控件不属于当前回复");
  const key = hostKey(threadId, messageId, referenceId);
  const entry = { threadId, messageId, referenceId, index, sourceMessageId, metadataFingerprint: nativeMetadataFingerprint(source), readState, isCurrent, flush, active: true };
  hosts.set(key, entry);
  return () => { entry.active = false; if (hosts.get(key) === entry) hosts.delete(key); };
}

function currentHosts({ threadId, messages } = {}) {
  if (typeof threadId !== "string" || !Array.isArray(messages)) throw Error("当前聊天动态上下文无法读取");
  const selected = [];
  for (const message of messages) {
    if (message?.role !== "assistant" || message.dynamicContentError) continue;
    const metadata = message.dynamicContent, refs = nativeReferenceIdentity(metadata, message.id);
    if (!refs.length) continue;
    const fingerprint = nativeMetadataFingerprint(boundedJson(metadata));
    for (const ref of refs) {
      const entry = hosts.get(hostKey(threadId, message.id, ref.referenceId));
      if (entry?.active && entry.metadataFingerprint === fingerprint && entry.index === ref.index && entry.sourceMessageId === ref.sourceMessageId) selected.push(entry);
    }
  }
  return selected;
}

export async function flushNativeContexts(input) {
  for (const entry of currentHosts(input)) {
    const key = hostKey(entry.threadId, entry.messageId, entry.referenceId);
    if (!entry.active || hosts.get(key) !== entry || entry.isCurrent() !== true) throw Error("当前动态回复已变化，消息未发送");
    if (entry.flush) await entry.flush();
    if (!entry.active || hosts.get(key) !== entry || entry.isCurrent() !== true) throw Error("当前动态回复已变化，消息未发送");
  }
}

export function readNativeContexts({ threadId, messages } = {}) {
  if (typeof threadId !== "string" || !Array.isArray(messages)) throw Error("当前聊天动态上下文无法读取");
  const result = { version: 1, threadId, messages: [] };
  for (const message of messages) {
    if (message?.role !== "assistant" || message.dynamicContentError) continue;
    const refs = nativeReferenceIdentity(message.dynamicContent, message.id);
    if (!refs.length) continue;
    if (refs.length > MAX_REFERENCES || result.messages.length >= 128) throw Error("动态上下文超出大小限制");
    const metadataFingerprint = nativeMetadataFingerprint(boundedJson(message.dynamicContent));
    const cached = message.nativeStateSnapshot?.metadataFingerprint === metadataFingerprint ? message.nativeStateSnapshot.references : [];
    const references = refs.map(ref => {
      const key = hostKey(threadId, message.id, ref.referenceId), entry = hosts.get(key);
      const fallback = () => {
        const saved = Array.isArray(cached) ? cached.find(item => item.index === ref.index && item.referenceId === ref.referenceId && item.sourceMessageId === ref.sourceMessageId) : null;
        const available = saved && saved.stateAvailable === true;
        return { ...ref, state: available ? checkedState(saved.state) : {}, stateAvailable: Boolean(available), stateSource: available ? "saved-current-revision" : "not-initialized" };
      };
      if (entry?.active && entry.metadataFingerprint === metadataFingerprint && entry.index === ref.index && entry.sourceMessageId === ref.sourceMessageId) {
        if (entry.isCurrent() !== true) throw Error("当前动态回复已变化，控件状态未读取");
        const rawState = entry.readState();
        if (!entry.active || hosts.get(key) !== entry || entry.isCurrent() !== true) throw Error("当前动态回复已变化，控件状态未读取");
        return rawState == null ? fallback() : { ...ref, state: checkedState(rawState), stateAvailable: true, stateSource: "current-widget" };
      }
      return fallback();
    });
    result.messages.push({ messageId: message.id, metadataFingerprint, references });
  }
  return boundedJson(result);
}
