"use strict";
const { createHash, randomUUID } = require("node:crypto");
const { RESEARCH_JSON_RECORD_TABLE_VIEW_CODE, RESEARCH_JSON_RECORD_SELECTOR_TABLE_VIEW_CODE, RESEARCH_SELECTOR_TABLE_VIEW_CODE, RESEARCH_VIEW_CODE, RESEARCH_TABLE_VIEW_CODE, RESEARCH_READABLE_VIEW_CODE, RESEARCH_READABLE_TABLE_VIEW_CODE, buildNativeResearchTable } = require("./rea-chat-research-view.cjs");
const { createResearchScope, assessResearchEvidence } = require("./rea-chat-research-evidence.cjs");
const { researchReadReceipt } = require("./rea-chat-research-facts.cjs");
const hash = text => createHash("sha256").update(text).digest("hex");
const fixedPrograms = new Map([
  [RESEARCH_JSON_RECORD_TABLE_VIEW_CODE, new Set(["table"])],
  [RESEARCH_JSON_RECORD_SELECTOR_TABLE_VIEW_CODE, new Set(["table"])],
  [RESEARCH_SELECTOR_TABLE_VIEW_CODE, new Set(["table"])],
  [RESEARCH_VIEW_CODE, new Set(["bar", "line"])],
  [RESEARCH_READABLE_VIEW_CODE, new Set(["bar", "line"])],
  [RESEARCH_TABLE_VIEW_CODE, new Set(["table"])],
  [RESEARCH_READABLE_TABLE_VIEW_CODE, new Set(["table"])],
]);
const identity = (value, limit) => typeof value === "string" && value.length > 0 && value.length <= limit && !/[\0\r\n]/.test(value);
const digest = value => typeof value === "string" && /^[a-f0-9]{64}$/.test(value);
function checkedResult(result) {
  const program = result?.carrier?.model_dil_v2, data = program?.constants?.researchView;
  if (result?.source !== "source_bound_research_facts" || result.status !== "complete" || result.carrier?.version !== 1
    || !fixedPrograms.has(program?.code) || !fixedPrograms.get(program.code).has(data?.chartType)
    || program.requiredComponents?.length !== 0 || data.version !== 1 || !Array.isArray(data.rows) || !data.rows.length
    || !Array.isArray(data.metrics) || !data.metrics.length || result.compiler?.valid !== true
    || result.compiler.codeSha256 !== hash(program.code) || result.compiler.executed !== false
    || !digest(result.carrierSha256) || hash(JSON.stringify(result.carrier)) !== result.carrierSha256
    || result.rowCount !== data.rows.length || result.metricCount !== data.metrics.length
    || !Array.isArray(result.factIds) || result.factIds.length !== data.rows.length
    || new Set(result.factIds).size !== result.factIds.length || result.factIds.some(id => !/^rf_[a-f0-9]{32}$/.test(id))
    || data.rows.some(row => !result.factIds.includes(row.factId))) throw Error("研究图表未能关联到实际来源工具结果");
  return result;
}
function makeRecord(result, context, { id = randomUUID(), createdAt = Date.now() } = {}) {
  checkedResult(result);
  if (![context?.threadId, context?.messageId, context?.requestId].every(value => identity(value, 128))
    || !identity(context?.sourceCallId, 256)) throw Error("研究图表的原回复归属无效");
  const record = { version: 1, id, threadId: context.threadId, messageId: context.messageId, requestId: context.requestId,
    sourceCallId: context.sourceCallId, source: result.source, carrier: result.carrier, carrierSha256: result.carrierSha256,
    compiler: result.compiler, factIds: result.factIds, rowCount: result.rowCount, metricCount: result.metricCount, createdAt };
  const text = JSON.stringify(record);
  if (Buffer.byteLength(text) > 1024 * 1024) throw Error("研究图表记录超出保存范围");
  return JSON.parse(text);
}
function researchViewRecord(result, context) { return makeRecord(result, context); }

/** Pure read-time recovery of already completed host tool records. The exact
 * original tool/message/request identifies each record. No model/tool call,
 * store write, parent status change or missing sibling result is synthesized. */
function deriveSavedResearchViews(message, { threadId } = {}) {
  if (message?.role !== "assistant" || !["streaming", "complete", "error"].includes(message.status)
    || !identity(threadId, 128) || !identity(message.id, 128) || !identity(message.requestId, 128)) return [];
  const records = [], seen = new Set();
  for (const observation of (message.research ?? []).slice(0, 256)) {
    if (observation?.tool !== "native_research_view" || observation.isError !== false
      || !identity(observation.toolCallId, 256) || seen.has(observation.toolCallId)) continue;
    try {
      const result = checkedResult(observation.result), context = { threadId, messageId: message.id,
        requestId: message.requestId, sourceCallId: observation.toolCallId };
      const id = `rv_${hash(JSON.stringify([threadId, message.id, message.requestId, observation.toolCallId, result.carrierSha256])).slice(0, 32)}`;
      const originalTime = typeof observation.queriedAt === "number" ? observation.queriedAt : Date.parse(observation.queriedAt);
      const createdAt = Number.isSafeInteger(originalTime) && originalTime >= 0 ? originalTime
        : Number.isSafeInteger(message.createdAt) && message.createdAt >= 0 ? message.createdAt : 0;
      records.push(makeRecord(result, context, { id, createdAt })); seen.add(observation.toolCallId);
      if (records.length >= 16) break;
    } catch { /* Invalid/unknown programs stay in original research; never rendered as a fixed view. */ }
  }
  return records;
}
const instant = value => typeof value === "number" && Number.isSafeInteger(value) ? value
  : typeof value === "string" ? Date.parse(value) : NaN;
const same = (left, right) => JSON.stringify(left) === JSON.stringify(right);
function requestedTable(prompt) {
  if (typeof prompt !== "string" || !prompt.trim() || prompt.length > 30000
    || /(?:不要|无需|不需要|别|禁止)[^。；;\n]{0,16}(?:表格|表|table)|\b(?:no|without|do not|don't)[^.\n]{0,24}\btables?\b/i.test(prompt)) return false;
  return /(?:生成|制作|提供|保留|输出|展示|显示|列出|包含|加入|给出|用)[^。；;\n]{0,32}(?:表格|来源表|数据表|原表)|(?:表格|来源表|数据表)[^。；;\n]{0,20}(?:展示|显示|列出|呈现)|\b(?:create|make|generate|provide|show|include|keep|output)\b[^.\n]{0,48}\btables?\b/i.test(prompt);
}
function actualFactCall(message, observation) {
  const at = instant(observation.queriedAt);
  if (!Number.isFinite(at)) return null;
  const calls = (message.activity?.tools ?? []).filter(call => call?.name === "record_research_facts"
    && call.status === "complete" && identity(call.id, 256)
    && Number.isFinite(instant(call.startedAt)) && Number.isFinite(instant(call.endedAt))
    && instant(call.startedAt) <= at && at <= instant(call.endedAt)
    && (!identity(observation.toolCallId, 256) || call.id === observation.toolCallId));
  return calls.length === 1 ? calls[0].id : null;
}
function sourceIdentity(source) {
  return [source?.url, source?.contentSha256, source?.retrievedAt, source?.eligible, source?.related,
    source?.directRead, source?.readTimeStatus, source?.readTimeEligible, source?.temporal,
    source?.publishedDate ?? null, source?.modifiedDate ?? null, source?.dateStatus];
}
function factIdentity(fact) {
  const identity = [fact?.id, fact?.requestedAt, fact?.subject, fact?.modelVersion ?? null, fact?.property, fact?.value,
    fact?.unit ?? null, fact?.asOf ?? null, fact?.status, fact?.association,
    fact?.source?.url, fact?.source?.contentSha256, fact?.source?.retrievedAt, fact?.source?.quote,
    fact?.source?.quoteStart, fact?.source?.quoteEnd, fact?.source?.quoteSha256,
    fact?.source?.coordinateUnit, fact?.source?.observationIndex];
  if(fact?.source?.jsonRecord)identity.push(fact.source.jsonRecord,fact.source.fragments);
  return identity;
}
function matchingReadReceipt(observations, fact, scope) {
  const observation = observations[fact.source?.observationIndex], result = observation?.result;
  if (observation?.tool !== "read_webpage" || observation.isError !== false
    || result?.status !== "complete" || !["html", "markdown", "text", "json"].includes(result.contentFormat)
    || result.previousAccessFailure != null || !Number.isFinite(instant(observation.queriedAt))
    || instant(observation.queriedAt) < instant(scope.requestedAt)) return null;
  const receipt = researchReadReceipt(result, scope), saved = result.sourceSnapshot;
  if (!receipt || !saved || !["version", "requestedAt", "source_url", "source_sha256", "retrieved_at", "returnedCharacters", "coordinateUnit", "excerpt"].every(key => same(saved[key], receipt[key]))
    || receipt.source_url !== fact.source.url || receipt.source_sha256 !== fact.source.contentSha256
    || receipt.retrieved_at !== fact.source.retrievedAt || instant(receipt.retrieved_at) > instant(observation.queriedAt)) return null;
  return receipt;
}
/** A local readable supplement from original received facts. This never
 * manufactures a successful native table tool observation or a new read. */
function deriveSavedResearchFactTables(message, { threadId, userMessage } = {}) {
  if (message?.role !== "assistant" || !["complete", "error"].includes(message.status)
    || !identity(threadId, 128) || !identity(message.id, 128) || !identity(message.requestId, 128)
    || userMessage?.role !== "user" || !identity(userMessage.id, 128) || !requestedTable(userMessage.text)
    || message.researchAssessment?.prompt !== userMessage.text) return [];
  const observations = message.research, saved = message.researchAssessment.assessment;
  if (!Array.isArray(observations) || observations.length > 256 || saved?.version !== 1
    || !Number.isFinite(instant(saved.requestedAt)) || !Array.isArray(saved.sources)
    || saved.facts?.requestedAt !== saved.requestedAt || !Array.isArray(saved.facts.facts)) return [];
  // A completed original table already has its own rendering and provenance.
  if (observations.some(observation => {
    try { return observation.tool === "native_research_view" && observation.isError === false
      && identity(observation.toolCallId, 256) && checkedResult(observation.result).carrier.model_dil_v2.constants.researchView.chartType === "table"; }
    catch { return false; }
  })) return [];
  const recordedTimes = observations.map(observation => instant(observation?.queriedAt)).filter(Number.isFinite);
  if (!recordedTimes.length) return [];
  let scope, assessment;
  try {
    const originalNow = new Date(Math.max(...recordedTimes));
    scope = createResearchScope(userMessage.text, { now: originalNow, requestedAt: saved.requestedAt,
      persistedScope: saved.researchScope ?? null, legacyFreshness: saved.researchScope == null });
    assessment = assessResearchEvidence(scope, observations, { now: originalNow });
  } catch { return []; }
  if (scope.requestedAt !== saved.requestedAt || assessment.requestedAt !== saved.requestedAt) return [];
  const records = [], seen = new Set();
  for (const [index, observation] of observations.entries()) {
    const raw = observation?.result;
    if (observation?.tool !== "record_research_facts" || observation.isError !== false
      || raw?.status !== "complete" || raw.version !== 1 || raw.requestedAt !== scope.requestedAt
      || !Array.isArray(raw.facts) || !raw.facts.length || raw.facts.length > 64) continue;
    const factToolCallId = actualFactCall(message, observation);
    if (!factToolCallId || seen.has(factToolCallId) || instant(observation.queriedAt) < instant(scope.requestedAt)) continue;
    const receipts = [], facts = raw.facts.filter(fact => {
      if (fact?.status !== "supported" || fact?.association?.status !== "direct") return false;
      const current = assessment.facts.facts.find(value => value.id === fact.id), original = saved.facts.facts.find(value => value.id === fact.id);
      if (!current || !original || current.status !== "supported" || original.status !== "supported"
        || !same(factIdentity(fact), factIdentity(current)) || !same(factIdentity(fact), factIdentity(original))) return false;
      const source = assessment.sources.find(source => source.url === fact.source?.url && source.contentSha256 === fact.source?.contentSha256 && source.retrievedAt === fact.source?.retrievedAt);
      const originalSource = saved.sources.find(value => value.url === source?.url && value.contentSha256 === source?.contentSha256 && value.retrievedAt === source?.retrievedAt);
      const receipt = matchingReadReceipt(observations, fact, scope);
      if (!source || !originalSource || source.eligible !== true || !same(sourceIdentity(source), sourceIdentity(originalSource)) || !receipt
        || instant(receipt.retrieved_at) > instant(observation.queriedAt)) return false;
      receipts.push(receipt); return true;
    });
    if (!facts.length || new Set(facts.map(fact => fact.id)).size !== facts.length) continue;
    try {
      const result = buildNativeResearchTable({ title: "已收到事实的本地来源表格", facts }), factResultSha256 = hash(JSON.stringify(raw));
      const promptSha256 = hash(userMessage.text), id = `rv_${hash(JSON.stringify([threadId, message.id, message.requestId, "saved-facts-table", userMessage.id,
        scope.requestedAt, promptSha256, factToolCallId, factResultSha256, result.carrierSha256])).slice(0, 32)}`;
      const view = makeRecord(result, { threadId, messageId: message.id, requestId: message.requestId, sourceCallId: factToolCallId }, { id, createdAt: instant(observation.queriedAt) });
      Object.assign(view, { sourceOrigin: "saved-facts-table", factToolCallId, factResultSha256, factObservationIndex: index,
        userMessageId: userMessage.id, promptSha256, requestedAt: scope.requestedAt, originalTableToolExecuted: false,
        caption: "已收到事实的本地来源表格。由本回合已保存的事实结果派生；保留原请求与读取时点，未执行原表格工具。",
        readReceipts: [...new Map(receipts.map(receipt => [JSON.stringify(receipt), receipt])).values()] });
      if (Buffer.byteLength(JSON.stringify(view)) > 1024 * 1024) continue;
      records.push(view); seen.add(factToolCallId);
      if (records.length >= 16) break;
    } catch { /* Unknown, conflicting or invalid source facts remain original data only. */ }
  }
  return records;
}
function precedingUser(thread, messageId) {
  if (!Array.isArray(thread?.messages) || thread.messages.filter(message => message?.id === messageId).length !== 1) return null;
  const index = thread.messages.findIndex(message => message.id === messageId), user = thread.messages[index - 1];
  return user?.role === "user" && thread.messages.filter(message => message?.id === user.id).length === 1 ? user : null;
}
/** Runtime validation re-derives the exact local view from the original fact
 * result and receipt. Returned raw data are owned provenance, not execution. */
function resolveSavedResearchFactTable(thread, reference) {
  if (!identity(thread?.id, 128) || !identity(reference?.messageId, 128) || !identity(reference?.requestId, 128)
    || !identity(reference?.researchViewId, 256) || !identity(reference?.sourceCallId, 256) || !digest(reference?.referenceRevision)) return null;
  const message = thread.messages?.find(message => message.id === reference.messageId && message.requestId === reference.requestId);
  const view = deriveSavedResearchFactTables(message, { threadId: thread.id, userMessage: precedingUser(thread, reference.messageId) })
    .find(view => view.id === reference.researchViewId && view.sourceCallId === reference.sourceCallId && view.carrierSha256 === reference.referenceRevision);
  if (!view || reference.sourceOrigin != null && reference.sourceOrigin !== view.sourceOrigin) return null;
  const factObservation = message.research[view.factObservationIndex];
  return JSON.parse(JSON.stringify({ view, factToolCallId: view.factToolCallId, factResultSha256: view.factResultSha256,
    factObservation, userMessageId: view.userMessageId, requestedAt: view.requestedAt, readReceipts: view.readReceipts }));
}
function withDerivedResearchViews(thread) {
  if (!thread || !identity(thread.id, 128) || !Array.isArray(thread.messages)) return thread;
  let changed = false;
  const messages = thread.messages.map(message => {
    const derived = [...deriveSavedResearchViews(message, { threadId: thread.id }),
      ...deriveSavedResearchFactTables(message, { threadId: thread.id, userMessage: precedingUser(thread, message.id) })], existing = message.researchViews ?? [];
    const additions = derived.filter(view => !existing.some(saved => saved.sourceCallId === view.sourceCallId));
    if (!additions.length) return message;
    changed = true;
    return { ...message, researchViews: [...existing, ...additions].slice(0, 16) };
  });
  return changed ? { ...thread, messages } : thread;
}
module.exports = { researchViewRecord, deriveSavedResearchViews, deriveSavedResearchFactTables, resolveSavedResearchFactTable, withDerivedResearchViews };
