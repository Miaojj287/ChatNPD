// This registry has no original-module imports: app-initial reads it without
// creating a cycle. Only Root's successful opener supplies an identity snapshot.
const sessions = new Map();
const validId = value => typeof value === "string" && value.length > 0 && value.length <= 256 && !/[\0\r\n]/.test(value);
const object = value => value != null && typeof value === "object" && !Array.isArray(value);
function sameScalars(left, right) {
  if (!object(left) || !object(right)) return false;
  const names = Object.keys(left);
  return names.length === Object.keys(right).length && names.every(name => Object.hasOwn(right, name) && Object.is(left[name], right[name]));
}

export function registerChatMcpAppIdentity({ sessionId, source, clientBinding, resourceIdentity, isCurrent, onChange }) {
  const context = resourceIdentity?.context, identity = resourceIdentity?.identity;
  if (!validId(sessionId) || !object(source) || !object(clientBinding) || !object(context) || !object(identity) || typeof isCurrent !== "function"
    || source.version !== 1 || ![source.threadId, source.messageId, source.callId, source.serverName, source.toolName, source.clientGeneration, source.connectionRevision].every(validId)
    || context.chatnpdSessionId !== sessionId || context.hostId !== "local" || context.threadId !== source.threadId || context.server !== source.serverName
    || ![clientBinding.clientGeneration, clientBinding.connectionRevision].every(validId)
    || clientBinding.threadId !== source.threadId || clientBinding.serverName !== source.serverName || clientBinding.resourceUri !== source.resourceUri
    || !["local", "http"].includes(identity.kind) || identity.hostId !== "local" || identity.userId !== null || identity.accountId !== null
    || identity.kind === "local" && (identity.environmentId !== clientBinding.clientGeneration || identity.server !== source.serverName)
    || identity.kind === "http" && (identity.clientGeneration !== clientBinding.clientGeneration || identity.connectionRevision !== clientBinding.connectionRevision)) {
    throw Error("MCP 页面缺少当前聊天的可信连接身份");
  }
  if (sessions.has(sessionId)) throw Error("这个 MCP 页面会话已经登记");
  if (typeof onChange !== "function") throw Error("MCP 页面身份失效通知尚未连接");
  const entry = { context: Object.freeze({ ...context }), identity: Object.freeze({ ...identity }), isCurrent, onChange, revoked: false };
  sessions.set(sessionId, entry);
  onChange();
  return () => { entry.revoked = true; if (sessions.get(sessionId) === entry) { sessions.delete(sessionId); onChange(); } };
}

// undefined belongs to the original account/server path. A requested local
// session that is unknown, changed or no longer mounted fails closed as null.
export function resolveChatMcpAppIdentity(context) {
  if (!object(context) || !Object.hasOwn(context, "chatnpdSessionId")) return undefined;
  const entry = sessions.get(context.chatnpdSessionId);
  if (!entry || entry.revoked || !sameScalars(context, entry.context)) return null;
  try { return entry.isCurrent() === true ? entry.identity : null; } catch { return null; }
}

export function revokeChatMcpAppIdentity(sessionId) {
  const entry = sessions.get(sessionId);
  if (entry) { entry.revoked = true; sessions.delete(sessionId); entry.onChange(); }
}
