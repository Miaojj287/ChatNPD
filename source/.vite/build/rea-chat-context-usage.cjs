"use strict";

const { createHash } = require("node:crypto");
const hash = value => createHash("sha256").update(JSON.stringify(value)).digest("hex");
const clone = value => JSON.parse(JSON.stringify(value));
const fail = message => { throw Object.assign(Error(message), { code: "ANTHROPIC_COMPACTION_REBASE" }); };
const matches = (messages, count, digest) => Array.isArray(messages) && messages.length >= count && hash(messages.slice(0, count)) === digest;

// Project expectations only. Past request bodies and their usage remain the
// exact bodies actually sent to the provider before the prefix was compacted.
function projectRebasedPrefix(messages, rebases = []) {
  let result = clone(messages);
  for (const rebase of rebases) {
    if (!matches(result, rebase.fromCount, rebase.fromHash)) continue;
    result = [...clone(rebase.toMessages), ...result.slice(rebase.fromCount)];
  }
  return result;
}

function checkedCanonicalRebase({ body, expectedPrefix, roundIndex, completedRounds, pending,
  original, compacted, owner, compactionRequestId, model, configIdentity, systemToolsHash, expectedCalls = [] }) {
  if (!Number.isSafeInteger(roundIndex) || roundIndex < 0 || roundIndex >= 12 || roundIndex !== completedRounds || pending
      || body?.model !== model || body.stream !== true || !Array.isArray(body.messages)) fail("新签名压缩的模型回合或待发状态无法核对");
  if (hash({ system: body.system ?? null, tools: body.tools ?? [] }) !== systemToolsHash) fail("新签名压缩的系统或工具配置已变化");
  if (!matches(body.messages, expectedPrefix.length, hash(expectedPrefix))) fail("新签名压缩之前的实际回合前缀已变化");
  if (expectedCalls.length) {
    const results = body.messages[expectedPrefix.length];
    const ids = results?.role === "user" && Array.isArray(results.content)
      ? results.content.filter(block => block?.type === "tool_result").map(block => block.tool_use_id) : [];
    if (ids.length !== expectedCalls.length || new Set(ids).size !== ids.length || ids.some(id => !expectedCalls.includes(id)))
      fail("新签名压缩缺少同一完整工具回合的结果");
  }
  if (!original || !compacted || original.owner?.threadId !== owner.threadId || compacted.owner?.threadId !== owner.threadId
      || compacted.owner.requestId !== compactionRequestId || compacted.owner.messageId !== owner.messageId
      || compacted.owner.branchRevision !== owner.branchRevision || original.configIdentity !== configIdentity || compacted.configIdentity !== configIdentity
      || compacted.kind !== "signed-compaction" || compacted.compactedFromId !== original.id
      || compacted.sourceHash !== original.sourceHash || compacted.sourceItemsCount !== original.sourceItemsCount
      || compacted.throughMessageId !== original.throughMessageId || compacted.systemToolsHash !== original.systemToolsHash
      || compacted.systemToolsHash !== systemToolsHash || compacted.requiredBeta !== "compact-2026-09-04")
    fail("新签名压缩与原完整上下文、模型连接或所有者不一致");
  const prefix = original.canonicalMessages, output = compacted.canonicalMessages;
  if (!Array.isArray(prefix) || !prefix.length || !Array.isArray(output) || output.length !== 1
      || hash(prefix) !== original.canonicalHash || hash(output) !== compacted.canonicalHash
      || output[0]?.role !== "assistant" || !Array.isArray(output[0].content) || output[0].content.length !== 1
      || output[0].content[0]?.type !== "compaction" || typeof output[0].content[0]?.content !== "string"
      || !output[0].content[0].content.trim() || typeof output[0].content[0]?.signature !== "string" || !output[0].content[0].signature
      || !matches(body.messages, prefix.length, original.canonicalHash)) fail("原消息前缀或新签名压缩块不完整");
  const tail = body.messages.slice(prefix.length), next = { ...clone(body), messages: [...clone(output), ...clone(tail)] };
  if (Buffer.byteLength(JSON.stringify(next)) > 16 * 1024 * 1024 || hash(next.messages.slice(output.length)) !== hash(tail))
    fail("新签名压缩无法完整保留本回合尾部");
  return { body: next, requiredBeta: compacted.requiredBeta,
    rebase: { version: 1, roundIndex, originalId: original.id, compactionId: compacted.id,
      fromHash: original.canonicalHash, fromCount: prefix.length, toMessages: clone(output),
      beforeBodyHash: hash(body), afterBodyHash: hash(next), tailHash: hash(tail), tailCount: tail.length } };
}

module.exports = { projectRebasedPrefix, checkedCanonicalRebase };
