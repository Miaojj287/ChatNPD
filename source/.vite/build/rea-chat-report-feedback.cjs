"use strict";

const { createHash } = require("node:crypto");
const { checkedFeedback } = require("./rea-chat-response-feedback.cjs");
const { preservedResearchScope } = require("./rea-chat-research-freshness.cjs");
const { assessResearchEvidence } = require("./rea-chat-research-evidence.cjs");
const { researchReadReceipt } = require("./rea-chat-research-facts.cjs");
const { researchPresentationScope } = require("./rea-chat-research-presentation-scope.cjs");
const record = value => value !== null && typeof value === "object" && !Array.isArray(value);
const id = (value, maximum = 128) => typeof value === "string" && value.length > 0 && value.length <= maximum && /^[A-Za-z0-9_.:-]+$/.test(value);
const instant = value => typeof value === "string" && /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(?:\.\d{1,3})?(?:Z|[+-]\d{2}:\d{2})$/.test(value) ? Date.parse(value) : NaN;
const hash = value => createHash("sha256").update(value).digest("hex");
const fail = () => { throw Object.assign(Error("原报告修复的回复、作用域或来源读取归属无法核对；未重读或采用新时间替代"), { code: "REPORT_FEEDBACK_CONTEXT" }); };

function formatReuseIntent(text) {
  const repair = /修复|修正|重排|排版|可视化|原生.{0,16}呈现|交互.{0,16}呈现|重新生成|\b(?:repair|reformat|visual|layout)\b/i.test(text);
  const reuse = /(?:保留|复用|使用|基于|只用|仅用).{0,40}(?:已读|已读取|上一(?:版|轮|条)|已有|已取得|现有).{0,30}(?:来源|资料|结果|正文)|(?:已读|已读取).{0,20}(?:来源|正文).{0,20}(?:保留|复用)|\b(?:reuse|use|based on).{0,60}(?:already (?:read|received)|previous|existing).{0,40}(?:sources?|results?|text)\b/i.test(text);
  // Negated operations are restrictions, not new research requests. The
  // positive remainder still rejects an explicit refresh mixed with repair.
  const operation = "(?:联网|上网|搜索|查证|核实|刷新|更新|读取|重读|研究)(?:来源|资料|正文|数据|事实|模型)?|重算已完成工具";
  const negative = "(?:不要|不用|无需|禁止|不许|不必|不得|别)(?:再|重新|新增|新)?";
  const coordinatedRestriction = new RegExp("(^|[。！？!?；;\\r\\n])([ \\t]*)" + negative + "(?:" + operation + ")" +
    "(?:[ \\t]*(?:、|或)[ \\t]*(?:" + negative + ")?(?:" + operation + "))+", "gu");
  const claimRestriction = /(?:不能|不得|不应|不可|不要|禁止|不许)(?:把|将)[^。！？!?；;\r\n，,]{1,64}?(?:当作|视为|称为|认定为|标为|说成)最新[^。！？!?；;\r\n，,]{0,16}?(?:数据|事实|模型|资料)|(?:不能|不得|不应|不可|不要|禁止|不许)(?:被)?(?:称为|声称(?:是|为)?|宣称(?:是|为)?|认定为|标为|说成)最新[^。！？!?；;\r\n，,]{0,16}?(?:数据|事实|模型|资料)/gu;
  const remainder = text
    .replace(coordinatedRestriction, "$1$2")
    // Only a bounded assertion restriction is removed. A refresh/action or
    // new instruction embedded in the same span remains conservatively live.
    .replace(claimRestriction, value => /联网|上网|搜索|查证|核实|刷新|更新|重读|重新读取|重新研究|请|但是|但请|并且/.test(value) ? value : "")
    .replace(/(?:不要|不用|无需|禁止|不许|不必|不得|别|不)(?:再|重新|新增|新)?(?:联网|上网|搜索|查证|核实|刷新|更新|读取|重读|研究)(?:来源|资料|正文|数据|事实)?/gu, "")
    .replace(/(?:未|无法|不能|尚未)(?:核实|确认)/gu, "")
    .replace(/\b(?:do not|don't|never|without|no new)\s+(?:browse|search|verify|refresh|update|re-?read)(?:\s+\w+){0,2}/gi, "");
  const refresh = /联网|上网|搜索|查证|核实|刷新|重新研究|重新读取|重读|(?:更新|最新).{0,16}(?:数据|事实|模型|资料)|\b(?:browse|search|verify|refresh|update|latest|re-?read)\b/i.test(remainder);
  return repair && reuse && !refresh;
}

function publicFinalFragments(replyContent, responseId) {
  if (replyContent == null) return [];
  if (!record(replyContent) || replyContent.version !== 1 || replyContent.localMessageId !== responseId || !Array.isArray(replyContent.rounds)) fail();
  const fragments = []; let bytes = 0;
  for (const round of replyContent.rounds) {
    if (round.complete !== true || !Array.isArray(round.items)) continue;
    const toolRound = round.items.some(item => item.kind === "tool-call");
    for (const item of round.items) {
      if (item.kind !== "assistant-message" || !["final_answer", "partial_answer", null, undefined].includes(item.phase)
        || item.phase == null && toolRound || !Array.isArray(item.parts)) continue;
      for (const part of item.parts) {
        if (part.kind !== "text" || typeof part.text !== "string") continue;
        if (part.text.includes("\0") || part.text.length > 65536 || fragments.length >= 128) fail();
        bytes += Buffer.byteLength(part.text); if (bytes > 262144) fail();
        const digest = hash(part.text);
        if (!part.excerpt && typeof part.textSha256 === "string" && digest !== part.textSha256) fail();
        fragments.push({ roundIndex: round.roundIndex, providerMessageId: item.providerItemId ?? null, phase: item.phase ?? null,
          contentIndex: part.contentIndex, text: part.text, textFragmentSha256: digest, excerpt: part.excerpt === true });
      }
    }
  }
  return fragments;
}

function publicDraftEvidence(replyContent, responseId) {
  if (!record(replyContent) || replyContent.version !== 1 || replyContent.localMessageId !== responseId
    || replyContent.representationComplete !== true || !Array.isArray(replyContent.rounds) || replyContent.rounds.length !== 1) return null;
  const round = replyContent.rounds[0], item = round.items?.[0], part = item?.parts?.[0], terminal = round.streamDiagnostic;
  if (round.complete !== true || round.omittedItems || !Number.isSafeInteger(round.roundIndex)
    || !Array.isArray(round.items) || round.items.length !== 1 || item.kind !== "assistant-message" || item.status !== "complete"
    || !["final_answer", null, undefined].includes(item.phase) || !Array.isArray(item.parts) || item.parts.length !== 1
    || part.kind !== "text" || part.excerpt !== false || part.textRetained === false || typeof part.text !== "string"
    || part.textCodeUnits !== part.text.length || part.textSha256 !== hash(part.text)
    || !record(terminal) || terminal.completionConfirmed !== true || terminal.finishReasonObserved !== true
    || terminal.finishReason !== "stop" || terminal.protocolTerminalObserved !== true || terminal.terminalType !== "chat-finish"
    || terminal.doneObserved !== true || terminal.pendingToolCalls !== 0) return null;
  return { version: 1, complete: true, parentMessageId: responseId, roundIndex: round.roundIndex, contentIndex: part.contentIndex,
    publicTextSha256: part.textSha256, publicTextUTF16: part.textCodeUnits,
    publicReplyContentSha256: hash(JSON.stringify(replyContent)), modelDidNotCallTool: true, receivedPresentation: round.presentation ?? null };
}

function prepareReportFeedbackContext(snapshot, { now = new Date() } = {}) {
  if (snapshot == null) return null;
  if (!record(snapshot) || snapshot.version !== 1) fail();
  const feedback = checkedFeedback(snapshot.feedback);
  if (!formatReuseIntent(feedback)) {
    if (require("./rea-chat-report-draft.cjs").isSavedReportDraftRequest(feedback))
      throw Object.assign(Error("本机草稿修复的原来源复用要求无法核对；未调用模型或发布草稿"), { code: "REPORT_DRAFT_CONTEXT" });
    return null;
  }
  const response = snapshot.response;
  if (!(now instanceof Date) || !Number.isFinite(now.getTime()) || !record(response) || response.role !== "assistant"
    || !id(response.id) || !id(response.requestId) || !Number.isSafeInteger(response.createdAt) || response.createdAt <= 0
    || response.createdAt > now.getTime() || response.status === "streaming" || response.contextualRetryFeedback != null
    || !record(response.researchAssessment) || !record(response.researchAssessment.assessment)) fail();
  // The feedback owner promotes this one flat origin from its saved parent
  // snapshot. Current response identity still owns its public final parts;
  // the source origin owns the immutable research request and read period.
  const anchor = response.sourceAnchor ?? { id: response.id, requestId: response.requestId, createdAt: response.createdAt };
  if (!record(anchor) || Object.keys(anchor).length !== 3 || Object.keys(anchor).some(key => !["id", "requestId", "createdAt"].includes(key))
    || !id(anchor.id) || !id(anchor.requestId) || !Number.isSafeInteger(anchor.createdAt) || anchor.createdAt <= 0
    || anchor.createdAt > response.createdAt || anchor.createdAt > now.getTime()) fail();
  if ((anchor.id === response.id || anchor.requestId === response.requestId)
    && (anchor.id !== response.id || anchor.requestId !== response.requestId || anchor.createdAt !== response.createdAt)) fail();
  const saved = response.researchAssessment.assessment, original = saved.researchScope;
  if (!record(original) || typeof original.prompt !== "string" || !original.prompt.trim()
    || response.researchAssessment.prompt !== original.prompt || saved.requestedAt !== original.requestedAt
    || instant(original.requestedAt) !== anchor.createdAt) fail();
  let scope; try { scope = preservedResearchScope(original, { prompt: original.prompt, now, requestedAt: new Date(anchor.createdAt) }); } catch { fail(); }
  if (!Array.isArray(response.research) || !response.research.length || response.research.length > 128) fail();
  let encoded; try { encoded = JSON.stringify(response.research); } catch { fail(); }
  if (Buffer.byteLength(encoded) > 2 * 1024 * 1024) fail();
  const observations = [], identities = new Map();
  for (const observation of response.research) {
    if (!record(observation)) fail();
    const serialized = JSON.stringify(observation), identity = typeof observation.toolCallId === "string" ? observation.toolCallId : null;
    if (identity && identities.has(identity)) { if (identities.get(identity) !== serialized) fail(); else continue; }
    if (identity) identities.set(identity, serialized);
    observations.push(JSON.parse(serialized));
  }
  const reads = observations.filter(observation => observation.tool === "read_webpage" && observation.isError === false
    && observation.result?.status === "complete" && typeof observation.result.content === "string" && observation.result.content.trim());
  if (!reads.length) fail();
  for (const read of reads) {
    const retrieved = instant(read.result.retrievedAt), queried = instant(read.queriedAt), receipt = researchReadReceipt(read.result, scope), snapshot = read.result.sourceSnapshot;
    if (!id(read.toolCallId, 2048) || !Number.isFinite(retrieved) || retrieved < anchor.createdAt || retrieved > now.getTime()
      || !Number.isFinite(queried) || queried < retrieved || queried > now.getTime() || !receipt || !record(snapshot)
      || snapshot.read_tool_call_id != null && snapshot.read_tool_call_id !== read.toolCallId) fail();
    for (const field of ["version", "requestedAt", "source_url", "source_sha256", "retrieved_at", "returnedCharacters", "coordinateUnit", "excerpt"])
      if (JSON.stringify(snapshot[field]) !== JSON.stringify(receipt[field])) fail();
  }
  const assessment = assessResearchEvidence(scope, observations, { now });
  const presentationScope = researchPresentationScope({ scope, observations, assessment }, { now });
  return { version: 1, formatOnly: true, feedback, prompt: scope.prompt, scope, observations, assessment, presentationScope,
    sourceAnchor: { ...anchor }, sourceMessageId: anchor.id, sourceRequestId: anchor.requestId, sourceCreatedAt: anchor.createdAt,
    sourceSnapshotSha256: hash(JSON.stringify({ id: anchor.id, requestId: anchor.requestId, createdAt: anchor.createdAt, scope, observations })),
    readBindings: presentationScope.readBindings, publicFinalFragments: publicFinalFragments(response.replyContent, response.id),
    publicDraftEvidence: publicDraftEvidence(response.replyContent, response.id),
    allowedTools: ["native_report_view"], freshLookupPerformed: false, sourceTimeAnchor: "original-request",
    releaseArbitraryText: false, newOwnerRequired: true };
}

module.exports = { prepareReportFeedbackContext };
