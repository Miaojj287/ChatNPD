"use strict";
const fs = require("node:fs"), path = require("node:path"), { createHash } = require("node:crypto");
const { imageMime, validateImages } = require("./rea-chat-modes-images.cjs");
const { fileKind, validateFiles } = require("./rea-chat-modes-files.cjs");
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/;
const MAX_FILE = 10 * 1024 * 1024, MAX_STAGED = 128 * 1024 * 1024, MAX_CHUNK = 48 * 1024;
const sha = bytes => createHash("sha256").update(bytes).digest("hex");
function createPhoneAttachments({ home, store }) {
  const root = path.join(home, "rea-chat-phone-uploads-v1"), rows = new Map(); let initialized = false;
  function directory() {
    if (initialized) return;
    fs.mkdirSync(root, { recursive: true, mode: 0o700 });
    const s = fs.lstatSync(root);
    if (!s.isDirectory() || s.isSymbolicLink() || s.uid !== process.getuid() || s.mode & 0o077) throw Error("手机附件暂存目录不可用");
    const names = fs.readdirSync(root).filter(name => name.endsWith(".json"));
    if (names.length > 256) throw Error("手机待发附件较多，请先处理已有附件");
    for (const name of names) {
      const p = path.join(root, name), st = fs.lstatSync(p);
      if (!st.isFile() || st.isSymbolicLink() || st.size > 4096) throw Error("手机附件记录无效");
      const row = JSON.parse(fs.readFileSync(p, "utf8"));
      if (!UUID.test(row.threadId ?? "") || !UUID.test(row.id ?? "") || name !== `${row.threadId}-${row.id}.json`
        || !Number.isSafeInteger(row.bytes) || row.bytes < 1 || row.bytes > MAX_FILE || !/^[a-f0-9]{64}$/.test(row.sha256 ?? "")) throw Error("手机附件记录无效");
      if (row.ready !== true || Date.now() - row.createdAt > 24 * 3600000) {
        for (const suffix of [".part", ".bin", ".json"]) { try { fs.unlinkSync(path.join(root, `${row.threadId}-${row.id}${suffix}`)); } catch (e) { if (e.code !== "ENOENT") throw e; } }
      } else rows.set(`${row.threadId}-${row.id}`, row);
    }
    initialized = true;
  }
  function key(threadId, attachmentId) {
    if (!UUID.test(threadId ?? "") || !UUID.test(attachmentId ?? "")) throw Error("手机附件标识无效");
    return `${threadId}-${attachmentId}`;
  }
  function checkedFile(filename, maximum) {
    const s = fs.lstatSync(filename);
    if (!s.isFile() || s.isSymbolicLink() || s.uid !== process.getuid() || s.size > maximum) throw Error("手机附件原件不可用");
    return fs.readFileSync(filename);
  }
  function publicRow(row) { return { attachmentId: row.id, name: row.name, bytes: row.bytes, sha256: row.sha256, mime: row.mime, kind: row.kind }; }
  function begin(input) {
    directory(); const k = key(input.id, input.attachmentId), thread = store.read(input.id);
    if (thread.archived || typeof input.name !== "string" || !input.name.trim() || input.name.length > 255 || /[\r\n\0/\\]/.test(input.name)
      || !Number.isSafeInteger(input.bytes) || input.bytes < 1 || input.bytes > MAX_FILE || !/^[a-f0-9]{64}$/.test(input.sha256 ?? "")) throw Error("手机附件名称、大小或聊天状态无效");
    const old = rows.get(k);
    if (old) {
      if (old.sha256 !== input.sha256 || old.bytes !== input.bytes || old.name !== input.name) throw Error("同一手机附件标识不能用于不同原件");
      return { attachmentId: old.id, offset: old.offset, ready: old.ready === true };
    }
    if (rows.size >= 256 || [...rows.values()].reduce((sum, row) => sum + row.bytes, 0) + input.bytes > MAX_STAGED) throw Error("手机附件暂存已达上限，请处理旧附件后重试");
    const row = { threadId: input.id, id: input.attachmentId, name: input.name, bytes: input.bytes, sha256: input.sha256,
      offset: 0, ready: false, createdAt: Date.now() };
    fs.writeFileSync(path.join(root, k + ".part"), Buffer.alloc(0), { flag: "wx", mode: 0o600 });
    try { fs.writeFileSync(path.join(root, k + ".json"), JSON.stringify(row), { flag: "wx", mode: 0o600 }); }
    catch (error) { fs.unlinkSync(path.join(root, k + ".part")); throw error; }
    rows.set(k, row);
    return { attachmentId: row.id, offset: 0, ready: false };
  }
  function chunk(input) {
    directory(); const k = key(input.id, input.attachmentId), row = rows.get(k);
    if (!row || row.ready || input.offset !== row.offset || typeof input.data !== "string" || input.data.length > MAX_CHUNK * 4 / 3
      || !/^[A-Za-z0-9+/]+={0,2}$/.test(input.data)) throw Error("手机附件传输位置无效，请重新添加附件");
    const bytes = Buffer.from(input.data, "base64");
    if (!bytes.length || bytes.length > MAX_CHUNK || bytes.toString("base64") !== input.data || row.offset + bytes.length > row.bytes) throw Error("手机附件传输内容无效");
    const p = path.join(root, k + ".part");
    if (fs.lstatSync(p).size !== row.offset) throw Error("手机附件传输状态已变化");
    const fd = fs.openSync(p, fs.constants.O_WRONLY | fs.constants.O_NOFOLLOW);
    try { const wrote = fs.writeSync(fd, bytes, 0, bytes.length, row.offset); if (wrote !== bytes.length) throw Error("手机附件写入不完整"); }
    finally { fs.closeSync(fd); }
    row.offset += bytes.length;
    return { attachmentId: row.id, offset: row.offset };
  }
  function finish(input) {
    directory(); const k = key(input.id, input.attachmentId), row = rows.get(k);
    if (!row) throw Error("手机附件暂存不存在，请重新添加");
    if (row.ready) { read(input.id, row.id); return { ready: true, ...publicRow(row) }; }
    if (row.offset !== row.bytes) throw Error("手机附件传输尚未完成");
    const bytes = checkedFile(path.join(root, k + ".part"), MAX_FILE);
    if (bytes.length !== row.bytes || sha(bytes) !== row.sha256) throw Error("手机附件原件校验失败");
    const mime = imageMime(bytes);
    if (mime && bytes.length > 5 * 1024 * 1024) throw Error("单张手机图片不能超过5 MiB");
    const kind = mime ? "image" : fileKind(row.name, bytes);
    const saved = { ...row, ready: true, mime: mime ?? (kind === "text" ? "text/plain" : "application/octet-stream"), kind };
    fs.renameSync(path.join(root, k + ".part"), path.join(root, k + ".bin"));
    const temporary = path.join(root, k + ".tmp");
    try { fs.writeFileSync(temporary, JSON.stringify(saved), { flag: "wx", mode: 0o600 }); fs.renameSync(temporary, path.join(root, k + ".json")); }
    finally { try { fs.unlinkSync(temporary); } catch (e) { if (e.code !== "ENOENT") throw e; } }
    Object.assign(row, saved);
    return { ready: true, ...publicRow(row) };
  }
  function read(threadId, attachmentId) {
    directory(); const k = key(threadId, attachmentId), row = rows.get(k);
    if (!row?.ready) throw Error("手机附件没有准备好，请重新添加");
    const bytes = checkedFile(path.join(root, k + ".bin"), MAX_FILE);
    if (bytes.length !== row.bytes || sha(bytes) !== row.sha256) throw Error("手机附件内容已变化，原消息未发送");
    return { ...publicRow(row), id: row.id, data: bytes.toString("base64") };
  }
  async function prepare(sender, threadId, ids, supportsImages) {
    if (!Array.isArray(ids) || ids.length > 8 || new Set(ids).size !== ids.length) throw Error("每条手机消息最多4张图片和4个文件");
    const attachments = ids.map(id => read(threadId, id));
    const images = attachments.filter(row => row.kind === "image"), documents = attachments.filter(row => row.kind !== "image");
    if (images.length > 4 || documents.length > 4 || images.reduce((sum, row) => sum + row.bytes, 0) > 10 * 1024 * 1024
      || documents.reduce((sum, row) => sum + row.bytes, 0) > 20 * 1024 * 1024) throw Error("手机图片或文件的数量、总大小超过Chat限制");
    if (images.length && supportsImages !== true) throw Error("当前聊天模型未启用图像输入，请先在桌面选择支持图片的模型");
    if (!attachments.length) return { images: [], files: [] };
    const parsed = await sender.executeJavaScript(`import('./assets/rea-chat-phone-attachments.js').then(m=>m.readPhoneAttachments(${JSON.stringify(attachments)}))`);
    const checkedImages = validateImages(parsed?.images), checkedFiles = validateFiles(parsed?.files);
    if (checkedImages.length !== images.length || checkedFiles.length !== documents.length
      || [...checkedImages, ...checkedFiles].some(row => !attachments.some(a => a.id === row.id && a.sha256 === row.sha256 && a.name === row.name))) throw Error("手机附件解析结果与原件不一致");
    return { images: parsed.images, files: parsed.files };
  }
  function release(threadId, ids) {
    for (const id of ids) { const k = key(threadId, id), row = rows.get(k); if (!row?.ready) continue;
      for (const suffix of [".bin", ".json"]) fs.unlinkSync(path.join(root, k + suffix)); rows.delete(k); }
  }
  return { begin, chunk, finish, prepare, release };
}
function savedPhoneAttachment({ store, imageStore, fileStore }, input) {
  if (![input.id, input.messageId, input.attachmentId].every(value => UUID.test(value ?? ""))) throw Error("手机附件来源标识无效");
  const message = store.read(input.id).messages.find(row => row.id === input.messageId && row.role === "user");
  const image = message?.images?.find(row => row.id === input.attachmentId), file = message?.files?.find(row => row.id === input.attachmentId);
  if (!image && !file) throw Error("这个附件不属于指定聊天消息");
  const loaded = image ? imageStore.load(image) : fileStore.load(file), match = /^data:([^;]+);base64,(.*)$/.exec(loaded.dataUrl);
  if (!match) throw Error("桌面附件原件未能读取");
  return { attachment: { id: loaded.id, name: loaded.name, bytes: loaded.bytes, sha256: loaded.sha256, mime: match[1], data: match[2] } };
}
module.exports = { createPhoneAttachments, savedPhoneAttachment };
