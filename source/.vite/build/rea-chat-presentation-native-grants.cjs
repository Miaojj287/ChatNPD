"use strict";
const { randomUUID } = require("node:crypto");
const uuid = value => typeof value === "string" && /^[a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12}$/i.test(value);
const digest = value => typeof value === "string" && /^[a-f0-9]{64}$/.test(value);
const fail = message => Object.assign(Error(message), { code: "PRESENTATION_EXPORT_OWNER" });
const fields = ["threadId", "messageId", "requestId", "fileId", "sourceSha256", "branchRevision", "baseVersionId", "baseSha256", "baseRevision"];
function validOwner(owner) {
  return owner && ["threadId", "messageId", "requestId", "fileId"].every(key => uuid(owner[key]))
    && digest(owner.sourceSha256) && digest(owner.baseSha256) && (owner.baseVersionId === "original" || uuid(owner.baseVersionId))
    && [owner.branchRevision, owner.baseRevision].every(value => Number.isSafeInteger(value) && value >= 0);
}
function createPresentationExportGrants({ now = Date.now, ttlMs = 2 * 60 * 60 * 1000 } = {}) {
  const grants = new Map();
  function prune() { for (const [id, grant] of grants) if (grant.expiresAt < now() || grant.sender.isDestroyed?.()) grants.delete(id); }
  function prepare(sender, owner) {
    prune();
    if (!sender || sender.isDestroyed?.() || !validOwner(owner)) throw fail("原幻灯片编辑的回合或基础版本无效");
    if (grants.size >= 64) throw fail("已有幻灯片导出尚未结束，请保留当前修改");
    const id = randomUUID(), expiresAt = now() + ttlMs, grant = { id, sender, owner: { ...owner }, expiresAt, status: "open" };
    grants.set(id, grant);
    return { version: 1, id, ...grant.owner, expiresAt, source: "current-reader-and-original-document-version" };
  }
  function claim(sender, id, owner, operationId, modelSha256) {
    prune(); const grant = grants.get(id);
    if (!grant || grant.sender !== sender || sender.isDestroyed?.() || grant.status !== "open"
      || !validOwner(owner) || fields.some(key => owner[key] !== grant.owner[key]) || !uuid(operationId) || !digest(modelSha256)) {
      throw fail("幻灯片导出已离开原回合、原窗口或基础版本，修改保留");
    }
    grant.status = "exporting"; grant.operationId = operationId; grant.modelSha256 = modelSha256;
    return { id, owner: { ...grant.owner }, operationId, modelSha256 };
  }
  function finish(id, operationId, outcome) {
    const grant = grants.get(id);
    if (!grant || grant.status !== "exporting" || grant.operationId !== operationId) throw fail("幻灯片导出归属已变化");
    grant.status = outcome === "saved" ? "saved" : "failed";
  }
  function revoke(sender, id) { const grant = grants.get(id); if (grant?.sender === sender && grant.status === "open") grants.delete(id); }
  function close() { grants.clear(); }
  return { prepare, claim, finish, revoke, close };
}
module.exports = { createPresentationExportGrants, validPresentationExportOwner: validOwner };
