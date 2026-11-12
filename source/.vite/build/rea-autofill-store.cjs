"use strict";
const fs = require("node:fs"), path = require("node:path");
const { randomBytes, randomUUID, createCipheriv, createDecipheriv } = require("node:crypto");
const CONTACT_FIELDS = ["fullName", "company", "street", "city", "region", "postalCode", "country", "phone", "email", "note"];
const AAD = Buffer.from("ChatNPD browser-autofill/v1"), MAX_BYTES = 16 * 1024 * 1024, MAX_RECORDS = 2000;
const idValid = id => typeof id === "string" && /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i.test(id);
function text(value, max, label) {
  if (typeof value !== "string" || value.length > max || value.includes("\0")) throw Error(`${label}无效`);
  return value;
}
function normalizeRecord(kind, data) {
  if (!data || typeof data !== "object" || Array.isArray(data)) throw Error("记录无效");
  if (kind === "password") {
    const website = text(data.website, 4096, "网站"), url = new URL(website);
    if (!["http:", "https:"].includes(url.protocol) || url.username || url.password) throw Error("请输入有效的 HTTP 或 HTTPS 网站地址");
    return { website: url.href, username: text(data.username ?? "", 1024, "用户名"),
      note: text(data.note ?? "", 4096, "备注"), ...(data.password != null ? { password: text(data.password, 4096, "密码") } : {}) };
  }
  if (kind !== "contact") throw Error("记录类型无效");
  const row = Object.fromEntries(CONTACT_FIELDS.map(name => [name, text(data[name] ?? "", name === "street" || name === "note" ? 4096 : 512, "联系信息")]));
  if (!CONTACT_FIELDS.some(name => name !== "note" && row[name].trim())) throw Error("请填写联系信息");
  return row;
}
function createStore({ file, legacyFile = null, safeStorage, now = Date.now }) {
  let queue = Promise.resolve(), closed = false;
  const queued = fn => { const next = queue.then(async () => { if (closed) throw Error("管理器正在退出"); return fn(); }); queue = next.catch(() => {}); return next; };
  async function encryptionReady() {
    if (typeof safeStorage.isAsyncEncryptionAvailable !== "function" || !await safeStorage.isAsyncEncryptionAvailable()) throw Error("系统加密服务不可用，请解锁系统钥匙串后重试");
  }
  function validate(document) {
    if (document?.version !== 1 || !Number.isSafeInteger(document.revision) || document.revision < 0 || !Array.isArray(document.records) || document.records.length > MAX_RECORDS) throw Error("保存的记录无效");
    const ids = new Set();
    for (const record of document.records) {
      if (!idValid(record.id) || ids.has(record.id) || !Number.isSafeInteger(record.createdAt) || !Number.isSafeInteger(record.updatedAt) || record.createdAt < 0 || record.updatedAt < record.createdAt) throw Error("保存的记录无效");
      ids.add(record.id); const normalized = normalizeRecord(record.kind, record);
      if (record.kind === "password" && !normalized.password) throw Error("保存的密码记录无效");
      if (Object.keys(normalized).some(name => normalized[name] !== record[name])) throw Error("保存的记录格式无效");
    }
    return document;
  }
  async function decryptDocument(bytes) {
    const envelope = JSON.parse(bytes.toString("utf8"));
    if (envelope.version !== 1 || ["wrappedKey", "iv", "tag", "data"].some(k => typeof envelope[k] !== "string" || !/^(?:[A-Za-z0-9+/]{4})*(?:[A-Za-z0-9+/]{2}==|[A-Za-z0-9+/]{3}=)?$/.test(envelope[k]))) throw Error("加密记录文件无效");
    await encryptionReady();
    const { result } = await safeStorage.decryptStringAsync(Buffer.from(envelope.wrappedKey, "base64"));
    if (typeof result !== "string" || !/^[0-9a-f]{64}$/.test(result)) throw Error("系统加密密钥无效");
    const key = Buffer.from(result, "hex"), iv = Buffer.from(envelope.iv, "base64"), tag = Buffer.from(envelope.tag, "base64");
    try {
      if (iv.length !== 12 || tag.length !== 16) throw Error("加密记录文件无效");
      const cipher = createDecipheriv("aes-256-gcm", key, iv); cipher.setAAD(AAD); cipher.setAuthTag(tag);
      const bytes = Buffer.concat([cipher.update(Buffer.from(envelope.data, "base64")), cipher.final()]);
      try { return validate(JSON.parse(bytes.toString("utf8"))); } finally { bytes.fill(0); }
    } finally { key.fill(0); }
  }
  async function read() {
    if (!fs.existsSync(file)) return { version: 1, revision: 0, records: [] };
    const stat = fs.lstatSync(file);
    if (!stat.isFile() || stat.isSymbolicLink() || stat.size > MAX_BYTES) throw Error("加密记录文件无效");
    return decryptDocument(fs.readFileSync(file));
  }
  async function write(document, commitAllowed = () => true, { initializeNewStore = true, onCommitted } = {}) {
    validate(document);
    if (closed || !commitAllowed()) throw Error("管理器或网页已变化，未保存记录");
    if (initializeNewStore && !fs.existsSync(file)) await safeStorage.ensureEncryptionKeyForNewStore?.();
    await encryptionReady();
    if (closed || !commitAllowed()) throw Error("管理器或网页已变化，未保存记录");
    const key = randomBytes(32), iv = randomBytes(12), plain = Buffer.from(JSON.stringify(document));
    try {
      const cipher = createCipheriv("aes-256-gcm", key, iv); cipher.setAAD(AAD);
      const data = Buffer.concat([cipher.update(plain), cipher.final()]);
      const wrappedKey = await safeStorage.encryptStringAsync(key.toString("hex"));
      const bytes = JSON.stringify({ version: 1, wrappedKey: wrappedKey.toString("base64"), iv: iv.toString("base64"), tag: cipher.getAuthTag().toString("base64"), data: data.toString("base64") });
      if (Buffer.byteLength(bytes) > MAX_BYTES) throw Error("记录超过可保存的大小");
      if (closed) throw Error("管理器正在退出");
      if (!commitAllowed()) throw Error("网页已变化，未保存密码");
      const directory = path.dirname(file); fs.mkdirSync(directory, { recursive: true, mode: 0o700 });
      const temporary = path.join(directory, ".vault-" + randomUUID() + ".tmp"); let fd;
      try {
        fd = fs.openSync(temporary, "wx", 0o600); fs.writeFileSync(fd, bytes); fs.fsyncSync(fd); fs.closeSync(fd); fd = null;
        if (closed || !commitAllowed()) throw Error("管理器或网页已变化，未保存记录");
        fs.renameSync(temporary, file);
        onCommitted?.();
      } finally { if (fd != null) fs.closeSync(fd); fs.rmSync(temporary, { force: true }); }
    } finally { key.fill(0); plain.fill(0); }
  }
  const publicRecord = row => { const { password, ...record } = row; return { ...record, ...(row.kind === "password" ? { hasPassword: true } : {}) }; };
  const snapshot = document => ({ revision: document.revision, records: document.records.map(publicRecord),
    legacyImported: legacyFile != null && require("./rea-autofill-migration.cjs").alreadyImported(document.legacyImport, legacyFile) });
  function checkRevision(document, revision) {
    if (!Number.isSafeInteger(revision) || revision !== document.revision) throw Error("记录已在其他页面更改，请刷新后重试");
  }
  return {
    list: () => queued(async () => snapshot(await read())),
    importLegacy: (request, commitAllowed, onCommitted) => queued(async () => {
      if (legacyFile == null || request?.source !== legacyFile || typeof commitAllowed !== "function") throw Error("旧记录迁入请求无效");
      const allowed = () => !closed && commitAllowed();
      if (!allowed()) throw Error("旧记录迁入已取消，未保存记录");
      const migration = require("./rea-autofill-migration.cjs"), target = migration.captureTarget({ file, maxBytes: MAX_BYTES });
      let source;
      try {
        const document = target.bytes == null ? { version: 1, revision: 0, records: [] } : await decryptDocument(target.bytes);
        checkRevision(document, request.expectedRevision);
        target.assertUnchanged();
        if (!allowed()) throw Error("旧记录迁入已取消，未保存记录");
        source = migration.captureLegacy({ source: legacyFile, target: file, maxBytes: MAX_BYTES });
        let legacy;
        try { legacy = await decryptDocument(source.bytes); }
        catch { throw Error("无法使用 ChatNPD 的独立密钥解密旧记录。旧文件与当前记录保持不变；未访问其他应用的钥匙串"); }
        source.assertUnchanged(); target.assertUnchanged();
        if (!allowed()) throw Error("旧记录迁入已取消，未保存记录");
        const { records, counts } = migration.mergeRecords(document.records, legacy.records, CONTACT_FIELDS);
        if (records.length > MAX_RECORDS) throw Error("合并后的记录超过保存上限；旧文件与当前记录保持不变");
        const at = now();
        if (!Number.isSafeInteger(at) || at < 0) throw Error("系统时间无效");
        const next = { ...document, revision: document.revision + 1, records,
          legacyImport: { sourceSha256: source.sourceSha256, sourceIdentity: source.sourceIdentity, importedAt: at, counts } };
        const checked = () => { if (!allowed()) return false; source.assertUnchanged(); target.assertUnchanged(); return true; };
        await write(next, checked, { initializeNewStore: false, onCommitted });
        let sourceChangedAfterCommit = false;
        try { source.assertUnchanged(); } catch { sourceChangedAfterCommit = true; }
        return { ...snapshot(next), migration: { ...counts, legacyFileRetained: true, sourceChangedAfterCommit } };
      } finally { source?.dispose(); target.dispose(); }
    }),
    save: request => queued(async () => {
      const document = await read(); checkRevision(document, request.revision);
      const existing = request.id == null ? null : document.records.find(r => r.id === request.id);
      if (request.id != null && (!existing || existing.kind !== request.kind)) throw Error("记录已不存在，请刷新后重试");
      const data = normalizeRecord(request.kind, request.data), at = now();
      if (!Number.isSafeInteger(at) || at < 0) throw Error("系统时间无效");
      if (request.kind === "password") { data.password ??= existing?.password; if (!data.password) throw Error("请填写密码"); }
      const record = { id: existing?.id ?? randomUUID(), kind: request.kind, createdAt: existing?.createdAt ?? at, updatedAt: Math.max(at, existing?.updatedAt ?? at), ...data };
      if (record.kind === "password" && document.records.some(r => r.id !== record.id && r.kind === "password" && r.website === record.website && r.username === record.username)) throw Error("此网站和用户名已有密码记录，请编辑已有记录");
      const next = { ...document, revision: document.revision + 1, records: existing ? document.records.map(r => r.id === record.id ? record : r) : [...document.records, record] };
      await write(next); return { ...snapshot(next), savedId: record.id };
    }),
    remove: request => queued(async () => {
      const document = await read(); checkRevision(document, request.revision);
      if (!idValid(request.id) || !document.records.some(r => r.id === request.id && r.kind === request.kind)) throw Error("记录已不存在，请刷新后重试");
      const next = { ...document, revision: document.revision + 1, records: document.records.filter(r => r.id !== request.id) };
      await write(next); return snapshot(next);
    }),
    secret: request => queued(async () => {
      const document = await read(); checkRevision(document, request.revision);
      const row = document.records.find(r => r.id === request.id && r.kind === "password");
      if (!row) throw Error("记录已不存在，请刷新后重试"); return row.password;
    }),
    contact: request => queued(async () => {
      const document = await read(); checkRevision(document, request.revision);
      const row = document.records.find(r => r.id === request.id && r.kind === "contact");
      if (!row) throw Error("记录已不存在，请重新选择联系信息");
      return Object.fromEntries(CONTACT_FIELDS.filter(field => field !== "note").map(field => [field, row[field]]));
    }),
    passwordChoices: request => queued(async () => {
      const origin = require("./rea-password-fill.cjs").credentialOrigin(request.origin);
      if (!origin || origin !== request.origin) throw Error("密码网站地址无效");
      const document = await read();
      return { revision: document.revision, accounts: document.records.filter(row => row.kind === "password" &&
        require("./rea-password-fill.cjs").credentialOrigin(row.website) === origin).map(row => ({ id: row.id, username: row.username, website: row.website })) };
    }),
    credential: request => queued(async () => {
      const origin = require("./rea-password-fill.cjs").credentialOrigin(request.origin);
      if (!origin || origin !== request.origin) throw Error("密码网站地址无效");
      const document = await read(); checkRevision(document, request.revision);
      const row = document.records.find(row => row.id === request.id && row.kind === "password" &&
        require("./rea-password-fill.cjs").credentialOrigin(row.website) === origin);
      if (!row) throw Error("此网站的密码记录已变化，请重新选择");
      return { username: row.username, password: row.password };
    }),
    passwordProposal: request => queued(async () => {
      const origin = require("./rea-password-fill.cjs").credentialOrigin(request.origin);
      if (!origin || origin !== request.origin) throw Error("密码网站地址无效");
      const data = normalizeRecord("password", { ...request, website: origin });
      if (!data.password) throw Error("请填写密码");
      const document = await read(), matches = document.records.filter(row => row.kind === "password" &&
        require("./rea-password-fill.cjs").credentialOrigin(row.website) === origin && row.username === data.username);
      if (matches.length > 1) throw Error("此账号有多条密码记录，请在管理器确认");
      const row = matches[0];
      return { revision: document.revision, id: row?.id ?? null, operation: row ? "update" : "save",
        unchanged: row?.password === data.password };
    }),
    savePasswordProposal: (request, commitAllowed) => queued(async () => {
      const origin = require("./rea-password-fill.cjs").credentialOrigin(request.origin);
      if (!origin || origin !== request.origin) throw Error("密码网站地址无效");
      const data = normalizeRecord("password", { ...request, website: origin });
      if (!data.password) throw Error("请填写密码");
      const document = await read(); checkRevision(document, request.revision);
      const matches = document.records.filter(row => row.kind === "password" &&
        require("./rea-password-fill.cjs").credentialOrigin(row.website) === origin && row.username === data.username);
      if (matches.length > 1 || (matches[0]?.id ?? null) !== request.id) throw Error("账号记录已变化，请重新提交后确认");
      const existing = matches[0], at = now();
      if (!Number.isSafeInteger(at) || at < 0) throw Error("系统时间无效");
      const record = { id: existing?.id ?? randomUUID(), kind: "password", createdAt: existing?.createdAt ?? at,
        updatedAt: Math.max(at, existing?.updatedAt ?? at), ...data, website: existing?.website ?? data.website, note: existing?.note ?? "" };
      const next = { ...document, revision: document.revision + 1, records: existing ? document.records.map(row => row.id === record.id ? record : row) : [...document.records, record] };
      await write(next, commitAllowed); return { saved: true, id: record.id, operation: existing ? "update" : "save" };
    }),
    dispose() { closed = true; },
  };
}
module.exports = { createStore, normalizeRecord, CONTACT_FIELDS };
