const hosts = new Map();
const prefix = "chatnpd-native-edit-draft-v1:";
const encoder = new TextEncoder();
const keyFor = (threadId, messageId, referenceId) => prefix + JSON.stringify([threadId, messageId, referenceId]);

function notify() {
  const state = getNativeEditState();
  if (typeof document !== "undefined") document.documentElement.dataset.nativeEditDirty = String(state.dirty > 0 || state.pending > 0);
}

export function readNativeEditDraft(threadId, messageId, referenceId) {
  try {
    const text = localStorage.getItem(keyFor(threadId, messageId, referenceId));
    if (!text || encoder.encode(text).byteLength > 1048576) return null;
    const value = JSON.parse(text);
    return value?.version === 1 && value.dirty === true && typeof value.source === "string" && value.metadata && typeof value.baselineFingerprint === "string" ? value : null;
  } catch { return null; }
}

export function storeNativeEditDraft(threadId, messageId, referenceId, value) {
  const text = JSON.stringify({ ...value, version: 1, dirty: true });
  if (encoder.encode(text).byteLength > 1048576) throw Error("编辑草稿超过暂存限制，请先保存当前修改");
  localStorage.setItem(keyFor(threadId, messageId, referenceId), text); notify();
}

export function discardNativeEditDraft(threadId, messageId, referenceId) {
  localStorage.removeItem(keyFor(threadId, messageId, referenceId)); notify();
}

export function registerNativeEditGuard(identity, read) {
  const key = keyFor(identity.threadId, identity.messageId, identity.referenceId);
  const host = { ...identity, read }; hosts.set(key, host); notify();
  return { changed: notify, dispose() { if (hosts.get(key) === host) hosts.delete(key); notify(); } };
}

export function getNativeEditState(threadId) {
  let dirty = 0, pending = 0;
  const seen = new Set();
  for (const [key, host] of hosts) {
    if (threadId != null && host.threadId !== threadId) continue;
    const value = host.read();
    if (value?.dirty) dirty++; if (value?.pending) pending++; seen.add(key);
  }
  if (typeof localStorage !== "undefined") for (let index = 0; index < localStorage.length; index++) {
    const key = localStorage.key(index);
    if (!key?.startsWith(prefix) || seen.has(key)) continue;
    try { const identity = JSON.parse(key.slice(prefix.length)); if (threadId != null && identity[0] !== threadId) continue;
      if (readNativeEditDraft(...identity)) dirty++; } catch {}
  }
  return { dirty, pending };
}

export function assertNoNativeEdits(threadId) {
  if (typeof threadId !== "string" || !threadId) return;
  const state = getNativeEditState(threadId);
  if (state.pending) throw Error("动态内容正在保存，请等待保存完成或取消");
  if (state.dirty) throw Error("动态内容有未保存编辑，请先保存或取消后继续");
}
