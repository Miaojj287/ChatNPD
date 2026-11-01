const MAX_BYTES = 1024 * 1024;
export const MCP_APP_MESSAGE_MAX_BYTES = 42 * MAX_BYTES;
const object = value => value != null && typeof value === "object" && !Array.isArray(value);
const validId = value => typeof value === "string" && value.length > 0 && value.length <= 256 && !/[\0\r\n]/.test(value);
export const LEGACY_MCP_APP_FOLLOW_UP = "chatnpd/send-follow-up-message";

export function cloneMcpAppPayload(value, maxBytes = MAX_BYTES) {
  const source = JSON.stringify(value);
  if (typeof source !== "string" || new TextEncoder().encode(source).byteLength > maxBytes) throw Error("MCP 页面数据超出本次显示限制");
  return JSON.parse(source);
}

export function checkedMcpAppSnapshot(value, { threadId, messageId, callId }) {
  if (!object(value) || !validId(value.sessionId) || !object(value.source) || !object(value.resourceIdentity)
    || !object(value.resource) || !Array.isArray(value.resource.contents) || !object(value.toolInfo) || !object(value.toolResult)) throw Error("MCP 页面返回内容不完整");
  const source = value.source;
  if (source.version !== 1 || source.threadId !== threadId || source.messageId !== messageId || source.callId !== callId
    || ![source.serverName, source.toolName, source.clientGeneration, source.connectionRevision].every(validId)
    || typeof source.resourceUri !== "string" || !source.resourceUri.startsWith("ui://") || source.resourceUri.length > 4096
    || value.toolInfo.name !== source.toolName || value.resourceIdentity.context?.chatnpdSessionId !== value.sessionId) throw Error("MCP 页面来源与当前工具回复不一致");
  return cloneMcpAppPayload(value, 3 * MAX_BYTES);
}

// Match the original widget's text/image/resource/resource_link message kinds.
// Attachment bytes are resolved before the original follow-up confirmation.
export function readMcpAppFollowUp({ method, params }) {
  if (!object(params)) throw Error("MCP 页面消息参数无效");
  if (method === LEGACY_MCP_APP_FOLLOW_UP) {
    if (typeof params.prompt !== "string" || !params.prompt.trim()) throw Error("MCP 页面后续消息不能为空");
    return { prompt: params.prompt.trim(), context: params.context ?? null, title: typeof params.title === "string" ? params.title : null };
  }
  const options = params._meta?.["openai/message"];
  if (method !== "ui/message" || params.role !== "user" || !Array.isArray(params.content) || !params.content.length || params.content.length > 32
    ) throw Error("MCP 页面消息角色或内容无效");
  if (options != null && (!object(options) || options.target != null && !["active", "new"].includes(options.target)
    || options.send != null && typeof options.send !== "boolean")) throw Error("MCP 页面消息目标无效");
  if (params.content.some(item => !object(item) || !["text", "image", "resource", "resource_link"].includes(item.type)
    || item.type === "text" && (typeof item.text !== "string" || item.text.includes("\0"))
    || item.type === "image" && (typeof item.data !== "string" || typeof item.mimeType !== "string")
    || item.type === "resource" && (!object(item.resource) || typeof item.resource.uri !== "string")
    || item.type === "resource_link" && typeof item.uri !== "string")) throw Error("MCP 页面消息内容无效；支持文字、图片和文件资源");
  const prompt = params.content.filter(item => item.type === "text" && !(typeof item._meta?.["openai/title"] === "string" && item._meta["openai/title"].trim())).map(item => item.text).join("\n\n");
  if (!params.content.some(item => item.type !== "text" || item.text.trim())) throw Error("MCP 页面后续消息不能为空");
  cloneMcpAppPayload(params, MCP_APP_MESSAGE_MAX_BYTES);
  return { prompt, context: null, title: null, content: params.content, send: options?.send !== false, target: options?.target ?? "active" };
}
