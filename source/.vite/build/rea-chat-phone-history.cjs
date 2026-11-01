"use strict";

const fs = require("node:fs");
const path = require("node:path");
const net = require("node:net");
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const PROTOCOL = "chatnpd.phone.history.v1";
const MAX_REQUEST = 96 * 1024, MAX_REPLY = 16 * 1024 * 1024;

// The phone reads the running desktop store. It never opens the history file
// independently, hydrates credentials, or promotes a saved tool call to an action.
function projectThread(thread, running, models, sessions) {
  const messages = thread.messages.map(message => ({
    id: message.id, role: message.role, text: message.text,
    status: message.status, createdAt: message.createdAt,
    ...(message.requestId ? { requestId: message.requestId } : {}),
    ...(message.model ? { model: message.model } : {}),
    ...(message.reasoningEffort ? { reasoningEffort: message.reasoningEffort } : {}),
    ...(message.phoneClientMessageId ? { phoneClientMessageId: message.phoneClientMessageId } : {}),
    attachments: [...(message.images ?? []).map(item => ({ id: item.id, name: item.name, type: "image", bytes: item.bytes })),
      ...(message.files ?? []).map(item => ({ id: item.id, name: item.name, type: "file", bytes: item.bytes }))],
    ...(message.selectedTextAttachments?.length ? { selectedText: message.selectedTextAttachments.map(item => item.text) } : {}),
  }));
  const active = running.get(thread.id);
  return { id: thread.id, title: thread.title, createdAt: thread.createdAt, updatedAt: thread.updatedAt,
    archived: thread.archived === true, messages, activeRequestId: active?.requestId ?? null,
    stateToken: require("./rea-chat-phone-control.cjs").stateToken(thread),
    modelSettings: models?.current(thread) ?? null,
    historyActions: sessions?.actions(thread) ?? null,
    hasUnsentDraft: Boolean(thread.draft?.length || thread.draftImages?.length || thread.draftFiles?.length
      || thread.draftSelectedTextAttachments?.length || thread.draftMcpAppSources?.length) };
}

function historyRequest(store, running, input, control, approvals, attachmentRead, models, sessions) {
  const fields = { list: [], read: ["id"], send: ["id", "text", "submissionId", "stateToken", "attachmentIds"], stop: ["id", "turnId"], approve: ["id", "turnId", "approvalId", "approved"],
    "upload-begin": ["id", "attachmentId", "name", "bytes", "sha256"], "upload-chunk": ["id", "attachmentId", "offset", "data"], "upload-finish": ["id", "attachmentId"], "attachment-read": ["id", "messageId", "attachmentId"],
    catalog: ["id"], settings: ["id", "model", "effort", "catalogIdentity", "stateToken"], create: ["operationId", "title"],
    rename: ["id", "title", "stateToken"], archive: ["id", "archived", "stateToken"] };
  if (!input || typeof input !== "object" || Array.isArray(input) || input.protocol !== PROTOCOL
    || !UUID.test(input.requestId ?? "") || !Object.hasOwn(fields, input.method)
    || Object.keys(input).some(key => !["protocol", "requestId", "method", ...fields[input.method]].includes(key)))
    throw Error("手机聊天读取请求无效");
  if (input.method === "create" && sessions) return sessions.create(input);
  if (input.method === "list" && input.id === undefined) return { threads: store.list().map(row => ({
    id: row.id, title: row.title, createdAt: row.createdAt, updatedAt: row.updatedAt,
    archived: row.archived === true, messageCount: row.messageCount,
    activeRequestId: running.get(row.id)?.requestId ?? null,
  })) };
  if (input.method === "read" && UUID.test(input.id ?? "")) {
    if (!store.list().some(row => row.id === input.id)) return { thread: null };
    running.get(input.id)?.flush?.();
    return { thread: { ...projectThread(store.read(input.id), running, models, sessions), approvals: approvals?.(input.id) ?? [] } };
  }
  if (input.method === "catalog" && UUID.test(input.id ?? "") && models) return { catalog: models.catalog(input.id) };
  if (input.method === "settings" && UUID.test(input.id ?? "") && models) return models.settings(input);
  if (["rename", "archive"].includes(input.method) && sessions) return sessions.metadata(input);
  if (["send", "stop", "approve", "upload-begin", "upload-chunk", "upload-finish"].includes(input.method) && typeof control === "function") return control(input);
  if (input.method === "attachment-read" && typeof attachmentRead === "function") return attachmentRead(input);
  throw Error("此手机聊天操作尚未就绪");
}

function installChatPhoneHistory({ app, home, store, running, control, approvals, attachmentRead, models, sessions }) {
  const directory = path.join(home, "ipc"), socketPath = path.join(directory, "chatnpd-chat-history.sock");
  const peers = new Set(); let server = null, closed = false, ownedInode = null;
  const unlinkOwned = () => { try { const s = fs.lstatSync(socketPath); if (s.ino === ownedInode && s.isSocket()) fs.unlinkSync(socketPath); } catch (e) { if (e.code !== "ENOENT") throw e; } };
  const close = () => { if (closed) return; closed = true; for (const peer of peers) peer.destroy(); peers.clear(); server?.close(); unlinkOwned(); };
  app.once("before-quit", close);
  const ready = app.whenReady().then(async () => {
    if (closed) return;
    fs.mkdirSync(directory, { recursive: true, mode: 0o700 });
    const d = fs.lstatSync(directory);
    if (!d.isDirectory() || d.uid !== process.getuid() || d.mode & 0o077) throw Error("手机聊天接口目录权限无效");
    try {
      const old = fs.lstatSync(socketPath);
      if (!old.isSocket() || old.uid !== process.getuid()) throw Error("手机聊天接口路径已被占用");
      const active = await new Promise((resolve, reject) => {
        const probe = net.connect(socketPath); const timer = setTimeout(() => { probe.destroy(); reject(Error("原手机聊天接口状态未确认")); }, 1000);
        probe.once("connect", () => { clearTimeout(timer); probe.destroy(); resolve(true); });
        probe.once("error", e => { clearTimeout(timer); if (e.code === "ECONNREFUSED" || e.code === "ENOENT") resolve(false); else reject(e); });
      });
      if (active) throw Error("已有桌面进程持有手机聊天接口");
      if (fs.lstatSync(socketPath).ino !== old.ino) throw Error("手机聊天接口归属已变化");
      fs.unlinkSync(socketPath);
    } catch (e) { if (e.code !== "ENOENT") throw e; }
    if (closed) return;
    server = net.createServer(peer => {
      if (closed || peers.size >= 4) { peer.destroy(); return; }
      peers.add(peer); let buffer = Buffer.alloc(0), queue = Promise.resolve(), pending = 0;
      peer.on("error", () => {}); peer.once("close", () => peers.delete(peer));
      peer.setTimeout(30000, () => peer.destroy());
      peer.on("data", chunk => {
        if (buffer.length + chunk.length > MAX_REQUEST + 4) { peer.destroy(); return; }
        buffer = Buffer.concat([buffer, chunk]);
        while (buffer.length >= 4) {
          const length = buffer.readUInt32LE();
          if (!length || length > MAX_REQUEST) { peer.destroy(); return; }
          if (buffer.length < length + 4) return;
          const bytes = buffer.subarray(4, length + 4); buffer = buffer.subarray(length + 4);
          if (++pending > 8) { peer.destroy(); return; }
          queue = queue.then(async () => {
            if (closed || peer.destroyed) return;
            let input, result;
            try { input = JSON.parse(bytes.toString("utf8")); result = { ok: true, ...await historyRequest(store, running, input, control, approvals, attachmentRead, models, sessions) }; }
            catch { result = { ok: false, error: "桌面聊天操作未完成，请检查草稿、回复状态并刷新；不要自动重发" }; }
            let reply = Buffer.from(JSON.stringify({ protocol: PROTOCOL, requestId: input?.requestId, ownerPid: process.pid, ...result }));
            if (reply.length > MAX_REPLY) reply = Buffer.from(JSON.stringify({ protocol: PROTOCOL, requestId: input?.requestId,
              ownerPid: process.pid, ok: false, error: "聊天正文超过手机读取上限，请在桌面查看" }));
            if (!peer.destroyed) { const header = Buffer.alloc(4); header.writeUInt32LE(reply.length); peer.write(Buffer.concat([header, reply])); }
          }).finally(() => { pending--; });
        }
      });
    });
    server.on("error", () => { for (const peer of peers) peer.destroy(); });
    await new Promise((resolve, reject) => { server.once("error", reject); server.listen(socketPath, resolve); });
    fs.chmodSync(socketPath, 0o600); ownedInode = fs.lstatSync(socketPath).ino;
    if (closed) { server.close(); unlinkOwned(); }
  });
  ready.catch(() => console.warn("[rea-chat-phone] phone history unavailable; desktop history retained"));
  return { ready, close, socketPath };
}

module.exports = { installChatPhoneHistory, historyRequest, projectThread, PROTOCOL };
