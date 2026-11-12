"use strict";

const { randomUUID, createHash } = require("node:crypto");
const { requestOf, contentOf } = require("./rea-chat-elicitation-schema.cjs");
const { channelFormEligibility } = require("./rea-channel-chat-elicitation.cjs");
const object = value => value !== null && typeof value === "object" && !Array.isArray(value);
const clone = value => JSON.parse(JSON.stringify(value));
const hash = value => createHash("sha256").update(JSON.stringify(value)).digest("hex");
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const sensitive = /(?:password|passwd|passcode|secret|token|api[ _-]?key|credential|authorization|authentication|cookie|\botp\b|private[ _-]?key|密码|口令|密钥|凭据|验证码|身份证|银行卡|私钥|令牌|\bBearer\s+\S+|\bsk[-_][A-Za-z0-9_-]{12,}|https?:\/\/[^/\s]*@)/i;
const fail = (code, message) => Object.assign(Error(message), { code });

// A saved row cannot resume a transport operation after process restart.
// Its original source, completed parent reply and ordinary field draft remain.
function recoverMcpAppElicitations(message) {
  let changed = false;
  for (const row of message.mcpAppElicitations ?? []) {
    if (!["pending", "submitted"].includes(row.status)) continue;
    row.status = row.status === "submitted" ? "outcome-unknown" : "interrupted";
    row.deliveryStatus = row.status === "outcome-unknown" ? "unknown" : "not-submitted";
    row.completedAt = Date.now(); changed = true;
  }
  if (changed) message.mcpAppElicitationRevision = (message.mcpAppElicitationRevision ?? 0) + 1;
  return changed;
}

/** Independent App actions have their own lifetime, even when their parent
 * assistant has completed. No synthetic model turn or shared Chat form owner. */
function createMcpAppElicitation({ ipcMain, trusted, store, events, emit, resolveSession }) {
  const pending = new Map();
  function publish(proof, mutate) {
    const thread = store.update(proof.threadId, value => {
      const message = value.messages.find(item => item.id === proof.messageId && item.role === "assistant" && item.requestId === proof.parentRequestId);
      const source = message?.mcpApps?.find(item => item.callId === proof.callId);
      if (!message || value.archived || hash(source) !== proof.sourceDigest) throw fail("MCP_APP_FORM_CHANGED", "插件页面原回复已变化");
      mutate(message);
      message.mcpAppElicitationRevision = (message.mcpAppElicitationRevision ?? 0) + 1;
    });
    const message = thread.messages.find(item => item.id === proof.messageId);
    emit(proof.sender, { type: "mcp-app-elicitation", threadId: proof.threadId, messageId: proof.messageId,
      branchRevision:thread.replyVariants?.revision??0,
      parentRequestId: proof.parentRequestId, mcpAppElicitations: message.mcpAppElicitations,
      mcpAppElicitationRevision: message.mcpAppElicitationRevision });
    return message;
  }
  function active(row) {
    row.assertCurrent(); row.budget.assertCurrent();
    if (pending.get(row.id) !== row || row.signal.aborted || row.proof.sender.isDestroyed()) throw fail("MCP_APP_FORM_ENDED", "原插件页面信息请求已结束");
    const session = resolveSession(row.proof.sessionId);
    if (!session || session !== row.proof.session || session.requests.get(row.proof.appRequestId) !== row.proof.controller) throw fail("MCP_APP_FORM_OWNER", "这份表单不属于当前插件页面操作");
    const message = store.read(row.proof.threadId).messages.find(item => item.id === row.proof.messageId && item.requestId === row.proof.parentRequestId);
    const saved = message?.mcpAppElicitations?.find(item => item.id === row.id);
    if (!saved || saved.status !== "pending" || saved.sessionId !== row.proof.sessionId || saved.appRequestId !== row.proof.appRequestId
      || saved.sourceDigest !== row.proof.sourceDigest || saved.expiresAt !== row.expiresAt || row.expiresAt <= Date.now()) throw fail("MCP_APP_FORM_CHANGED", "这份插件表单已结束或变化");
    return saved;
  }
  function owned(event, input) {
    trusted(event);
    if (!object(input) || !UUID.test(input.inputId ?? "") || typeof input.id !== "string") throw fail("MCP_APP_FORM_INPUT", "插件页面表单标识无效");
    const row = pending.get(input.inputId);
    if (!row || row.proof.threadId !== input.id || row.proof.sender !== event.sender || !events?.isReader(event.sender, input.id)) throw fail("MCP_APP_FORM_OWNER", "请在原插件页面所属聊天中处理表单");
    return { row, saved: active(row) };
  }
  ipcMain.handle("rea:chat:mcp-app:elicitation:read", (event, input) => {
    if (Object.keys(input ?? {}).some(key => !["id", "inputId"].includes(key))) throw fail("MCP_APP_FORM_INPUT", "插件页面表单标识无效");
    const { saved } = owned(event, input); return clone(saved);
  });
  ipcMain.handle("rea:chat:mcp-app:elicitation:answer", (event, input) => {
    let dispatched = false;
    try {
      if (Object.keys(input ?? {}).some(key => !["id", "inputId", "action", "content"].includes(key)) || !["accept", "decline", "cancel"].includes(input?.action)) throw fail("MCP_APP_FORM_INPUT", "插件页面表单决定无效");
      const { row } = owned(event, input);
      if (input.action !== "accept" && input.content != null) throw fail("MCP_APP_FORM_INPUT", "拒绝或取消不能提交字段");
      const content = input.action === "accept" ? contentOf(row.rawSchema, input.content) : undefined;
      // This first App path is ordinary forms only. Configured secrets and
      // explicit secret-looking values never enter the original draft API.
      if (content && (sensitive.test(JSON.stringify(content)) || hash(row.sanitize(content)) !== hash(content))) throw fail("MCP_APP_FORM_PRIVATE", "这份表单字段需要专用授权入口，普通表单没有提交");
      dispatched = true;
      const result = row.finish("submitted", { action: input.action, ...(content === undefined ? {} : { content }) });
      if (result?.handled !== true) throw fail("MCP_APP_FORM_UNKNOWN", "原插件表单决定尚未确认");
      return { handled: true, inputId: row.id, action: input.action, deliveryStatus: "pending" };
    } catch {
      const inputId = UUID.test(input?.inputId ?? "") ? input.inputId : null;
      // A stale accepted row is not a new pre-submit rejection.
      const saved = typeof input?.id === "string" ? (() => { try { return store.read(input.id).messages.flatMap(m => m.mcpAppElicitations ?? []).find(r => r.id === inputId); } catch { return null; } })() : null;
      const unknown = dispatched || ["submitted", "outcome-unknown", "accept", "decline", "cancel"].includes(saved?.status);
      return { handled: false, inputId, status: unknown ? "outcome-unknown" : "rejected", definitelyNotSubmitted: !unknown, submitted: unknown,
        message: unknown ? "原插件表单决定尚未确认；不会重复提交。" : "插件页面表单没有提交，请检查字段及当前聊天后重试。" };
    }
  });
  return {
    pending,
    async request(message, context, proof) {
      if (message?.method !== "elicitation/create" || !context?.budget || typeof context.assertCurrent !== "function" || typeof context.sanitize !== "function") throw fail("MCP_APP_FORM_CONTEXT", "插件页面没有本次信息等待归属");
      context.assertCurrent(); proof.assertCurrent();
      if (!channelFormEligibility(message.params).eligible) throw fail("MCP_APP_FORM_UNSUPPORTED", "这个插件页面请求需要专用授权入口；当前普通表单不支持该字段或模式");
      const raw = requestOf(message.params), safe = requestOf(context.sanitize(message.params));
      if (hash(raw) !== hash(safe) || !events?.isReader(proof.sender, proof.threadId) || [...pending.values()].some(row => row.proof.threadId === proof.threadId)) throw fail("MCP_APP_FORM_OWNER", "请打开原插件页面所属聊天后处理普通表单");
      const parent = store.read(proof.threadId).messages.find(item => item.id === proof.messageId && item.requestId === proof.parentRequestId);
      if (!parent || (parent.mcpAppElicitations ?? []).length >= 16) throw fail("MCP_APP_FORM_LIMIT", "本条回复的插件表单已达到保存上限");
      return context.budget.userWait(signal => new Promise((resolve, reject) => {
        const row = { id: randomUUID(), proof, budget: context.budget, assertCurrent: context.assertCurrent, signal,
          rawSchema: raw.schema, sanitize: context.sanitize, createdAt: Date.now(), originalRpcId: message.id };
        row.expiresAt = row.createdAt + context.budget.remainingWaitMs();
        const finish = (status, value) => {
          if (pending.get(row.id) !== row) return { handled: false };
          pending.delete(row.id); signal.removeEventListener("abort", abort); proof.sender.removeListener("destroyed", abort);
          try {
            publish(proof, parent => {
              const saved = parent.mcpAppElicitations.find(item => item.id === row.id);
              if (!saved || saved.status !== "pending") throw fail("MCP_APP_FORM_CHANGED", "原表单状态已变化");
              Object.assign(saved, { status, completedAt: Date.now(), deliveryStatus: value ? "pending" : "not-submitted", ...(value ? { action: value.action } : {}) });
            });
          } catch { reject(fail("MCP_APP_FORM_SAVE", "表单决定保存未确认；没有重复提交")); return { handled: false }; }
          if (value) { resolve(value); return { handled: true }; }
          reject(signal.reason ?? fail("MCP_APP_FORM_ENDED", "插件页面表单等待已结束")); return { handled: false };
        };
        const abort = () => finish(["USER_STOP", "MCP_APP_CANCELLED"].includes(signal.reason?.code) ? "stopped" : "interrupted");
        row.finish = finish; pending.set(row.id, row); signal.addEventListener("abort", abort, { once: true }); proof.sender.once("destroyed", abort);
        try {
          publish(proof, parent => {
            parent.mcpAppElicitations = [...(parent.mcpAppElicitations ?? []), { id: row.id, kind: "mcpAppForm", threadId: proof.threadId,
              localMessageId: proof.messageId, parentRequestId: proof.parentRequestId, sessionId: proof.sessionId, appRequestId: proof.appRequestId,
              branchRevision:proof.branchRevision,
              callId: proof.callId, sourceDigest: proof.sourceDigest, serverName: context.serverName, toolName: proof.toolName,
              message: safe.message, schema: safe.schema, status: "pending", deliveryStatus: "not-submitted", createdAt: row.createdAt, expiresAt: row.expiresAt }];
          });
        } catch (error) { pending.delete(row.id); signal.removeEventListener("abort", abort); proof.sender.removeListener("destroyed", abort); reject(error); }
        if (signal.aborted) abort();
      }));
    },
    settleOperation(proof, success) {
      const message = store.read(proof.threadId).messages.find(item => item.id === proof.messageId && item.requestId === proof.parentRequestId);
      const rows = (message?.mcpAppElicitations ?? []).filter(item => item.sessionId === proof.sessionId && item.appRequestId === proof.appRequestId && ["pending", "submitted"].includes(item.status));
      if (!rows.length) return;
      publish(proof, parent => {
        for (const row of parent.mcpAppElicitations) if (rows.some(item => item.id === row.id)) Object.assign(row, {
          status: row.status === "pending" ? "interrupted" : success ? row.action : "outcome-unknown",
          deliveryStatus: row.status === "pending" ? "not-submitted" : success ? "confirmed" : "unknown",
          toolResultStatus: success ? "observed" : "unknown", completedAt: Date.now() });
      });
    }
  };
}
module.exports = { createMcpAppElicitation, recoverMcpAppElicitations };
