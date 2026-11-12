"use strict";
const { createHash } = require("node:crypto");
const hash = text => createHash("sha256").update(text).digest("hex");
const instant = value => typeof value === "string" && /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(?:\.\d{1,3})?(?:Z|[+-]\d{2}:\d{2})$/.test(value) ? Date.parse(value) : NaN;
const readKey = source => JSON.stringify([source.url, source.contentSha256, source.retrievedAt, source.toolCallId]);
const BACKGROUND = new Set(["dated-background", "dated-outside-window", "reference-undated", "not-declared"]);

function checkedContext(context, now) {
  const scope = context?.scope;
  if (!scope || context.assessment?.requestedAt !== scope.requestedAt || !Array.isArray(context.observations)
    || !Number.isFinite(instant(scope.requestedAt)) || !(now instanceof Date) || !Number.isFinite(now.getTime()))
    throw Object.assign(Error("报告子集的原请求与来源归属无法核对"), { code: "RESEARCH_REPORT_SCOPE" });
  // Recalculate from actual observations. No caller-provided ready flag or
  // saved source row independently grants partial presentation permission.
  return require("./rea-chat-research-evidence.cjs").assessResearchEvidence(scope, context.observations, { now });
}
function checkedReportSources(context, { now = new Date() } = {}) {
  const assessment = checkedContext(context, now), scope = context.scope;
  const rows = [];
  for (const source of assessment.sources) {
    if (!source.related || !source.directRead || source.readTimeStatus !== "during-request" || source.readTimeEligible !== true
      || typeof source.toolCallId !== "string" || !source.toolCallId || source.toolCallId.length > 2048
      || !(source.eligible === true || BACKGROUND.has(source.temporal))
      || ["conflicting", "incomplete"].includes(source.dateStatus)) continue;
    const matches = context.observations.filter(observation => observation.tool === "read_webpage" && !observation.isError
      && observation.toolCallId === source.toolCallId && observation.result?.status === "complete"
      && observation.result.url === source.url && observation.result.retrievedAt === source.retrievedAt
      && typeof observation.result.content === "string"
      && ["html", "markdown", "text", "json"].includes(observation.result.contentFormat)
      && observation.result.previousAccessFailure == null
      && hash(observation.result.content.slice(0, 60000)) === source.contentSha256);
    if (!matches.length) continue;
    const receipt = require("./rea-chat-research-facts.cjs").researchReadReceipt(matches[0].result, scope);
    if (!receipt || receipt.source_url !== source.url || receipt.source_sha256 !== source.contentSha256
      || instant(source.retrievedAt) < instant(scope.requestedAt) || instant(source.retrievedAt) > now.getTime()) continue;
    rows.push({ toolCallId: source.toolCallId, url: source.url, contentSha256: source.contentSha256, retrievedAt: source.retrievedAt,
      publishedDate: source.publishedDate, modifiedDate: source.modifiedDate, dateStatus: source.dateStatus, temporal: source.temporal,
      sourceEligibility: source.eligible ? "current-read" : "background-quote", coveredModules: source.coveredModules ?? [],
      latestClaimSupported: false, period: null, quoteOnly: source.eligible !== true,
      note: source.eligible ? "只允许该来源已锚定的事实子集；不证明完整报告或全网最新。" : "仅允许本请求实际正文原文与背景来源记录；数据所属期未知，不能作为当前/最新确定值。" });
  }
  return rows;
}
function researchPresentationScope(context, { now = new Date() } = {}) {
  const assessment = checkedContext(context, now), reads = checkedReportSources(context, { now });
  const current = new Set(reads.filter(row => row.sourceEligibility === "current-read").map(readKey));
  const ledger = require("./rea-chat-research-facts.cjs").assessResearchFacts(context.scope, context.observations, assessment.sources);
  const supported = ledger.facts.filter(fact => fact.status === "supported" && fact.association?.status === "direct"
    && current.has(readKey(fact.source)) && context.observations.some(observation => observation.tool === "record_research_facts"
      && !observation.isError && typeof observation.toolCallId === "string" && observation.toolCallId
      && observation.result?.status === "complete" && observation.result.requestedAt === context.scope.requestedAt
      && observation.result.facts?.some(saved => saved.id === fact.id && saved.source?.quoteSha256 === fact.source.quoteSha256)));
  // Display-only facts: an exact quoted value from a read page with an
  // explicit report year/period. Shown with that period, never as latest.
  const allReads = new Set(reads.map(readKey)), supportedIds = new Set(supported.map(fact => fact.id));
  const displayable = ledger.facts.filter(fact => !supportedIds.has(fact.id) && fact.status === "unverified" && fact.display?.allowed === true
    && typeof fact.display.period === "string" && allReads.has(readKey(fact.source)) && context.observations.some(observation => observation.tool === "record_research_facts"
      && !observation.isError && observation.result?.status === "complete" && observation.result.requestedAt === context.scope.requestedAt
      && observation.result.facts?.some(saved => saved.id === fact.id && saved.source?.quoteSha256 === fact.source.quoteSha256)));
  const auxiliaryGeography = ledger.facts.filter(fact => fact.status === "auxiliary-snapshot"
    && require("./rea-chat-research-auxiliary-geography.cjs").isAuxiliaryGeographyFact(fact, {scope:context.scope,observations:context.observations,now}));
  const auxiliaryReadBindings = [...new Map(auxiliaryGeography.map(fact => [readKey(fact.source), {
    toolCallId: fact.source.toolCallId, url: fact.source.url, contentSha256: fact.source.contentSha256, retrievedAt: fact.source.retrievedAt,
    publishedDate: fact.source.publishedDate ?? null, modifiedDate: fact.source.modifiedDate ?? null, dateStatus: fact.source.dateStatus,
    temporal: fact.source.temporal, sourceEligibility: "auxiliary-coordinate-snapshot", coveredModules: [fact.module],
    quoteOnly: true, latestClaimSupported: false, companyLocationSupported: false
  }])).values()];
  return { version: 1, requestedAt: context.scope.requestedAt, completeResearch: assessment.ready === true,
    status: supported.length ? "partial-supported-facts" : reads.length ? "partial-quoted-sources" : "unverified",
    supportedFactIds: supported.map(fact => fact.id), displayFactIds: displayable.map(fact => fact.id), readBindings: reads,
    auxiliaryGeographyFactIds: auxiliaryGeography.map(fact => fact.id), auxiliaryReadBindings,
    unknownSubjects: (context.scope.subjects ?? []).filter(subject => !supported.some(fact => fact.subject === subject || fact.modelVersion === subject)),
    unknownModules: (context.scope.modules ?? []).filter(module => !supported.some(fact => fact.module === module)),
    historicalWindow: context.scope.historicalWindow ?? null,
    releaseUnverifiedNative: false, releaseArbitraryText: false, latestClaimSupported: false,
    note: "仅为结构化source-bound工具提供已核子集与原文背景许可；ready仍表示整份范围。未知/冲突字段不补值，未允许任意等待中的正文或原生代码整体放行。" };
}
module.exports = { checkedReportSources, researchPresentationScope };
