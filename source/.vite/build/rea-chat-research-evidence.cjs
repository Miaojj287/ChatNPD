"use strict";
const { createHash } = require("node:crypto");
const { queryTerms, termMatches } = require("./rea-chat-search-relevance.cjs");
const { sourceDate, futureSourceDate } = require("./rea-chat-page-dates.cjs");
const { assessResearchFacts, publicationOrder } = require("./rea-chat-research-facts.cjs");
const { sourceIdentity, requestedSourceContract, sourceCoverage, declaredModelSourceIdentity } = require("./rea-chat-source-contract.cjs");
const { assessResearchWorkflow } = require("./rea-chat-research-provenance.cjs");
const { latestIntentText, preservedResearchScope } = require("./rea-chat-research-freshness.cjs");
const GENERIC = new Set("ai artificial intelligence api ui ux html json jsx css dil markdown javascript typescript web please compare research overview industry landscape outlook current latest official model models chart charts globe table tables timeline gallery simulator kpi utc gpt module modules create include show read verify check build provide summarize use follow complete render choose first second third international domestic performance capabilities revenue market data metrics report sources benchmarks simulation media geography promptchecklist".split(" "));
const GENERIC_ZH = new Set("国内 国外 海外 国产 国际 公司 企业 厂商 提供商 供应商 模型 产品 品牌 产业 行业 人工智能 关键指标 核心指标 图表 表格 地图 时间线 画廊 模拟器 预测 投票 来源 总结 概览 模块 中心 标签 标签切换".split(" "));
const DAY = 86400000;
const readInstant = value => typeof value === "string" && /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(?:\.\d{1,3})?(?:Z|[+-]\d{2}:\d{2})$/.test(value) ? Date.parse(value) : NaN;
const dayInShanghai = date => {
  const parts = Object.fromEntries(new Intl.DateTimeFormat("en", { timeZone: "Asia/Shanghai", year: "numeric", month: "2-digit", day: "2-digit" }).formatToParts(date).map(part => [part.type, part.value]));
  return `${parts.year}-${parts.month}-${parts.day}`;
};
const dayEpoch = day => Date.parse(`${day}T00:00:00Z`);
const shiftDay = (day, amount) => new Date(dayEpoch(day) + amount * DAY).toISOString().slice(0, 10);
const clean = text => String(text ?? "").replace(/[*_`#]/g, "").trim();

function requiredModules(prompt) {
  const modules = [];
  for (const line of String(prompt ?? "").split(/\r?\n/)) {
    const match = /^\s*(?:#{1,6}\s+)?(?:第?[一二三四五六七八九十\d]+[、.)）:：]|[①②③④⑤⑥⑦⑧⑨⑩]|模块\s*\d+\s*[:：])\s*(.{2,160})$/u.exec(line);
    if (match) modules.push(clean(match[1]).split(/[：:]/, 1)[0].trim());
  }
  return [...new Set(modules)].slice(0, 32);
}
function requestedModuleCount(prompt) {
  const match = /([一二两三四五六七八九十]|\d{1,2})\s*(?:个|项)?\s*模块/u.exec(String(prompt ?? ""));
  if (!match) return null;
  return Number(match[1]) || ({ 一: 1, 二: 2, 两: 2, 三: 3, 四: 4, 五: 5, 六: 6, 七: 7, 八: 8, 九: 9, 十: 10 })[match[1]] || null;
}
function requestedSubjects(prompt, { rawIntent = false } = {}) {
  if (!rawIntent) prompt = require("./rea-chat-research-request-intent.cjs").researchRequestIntent(prompt).matchText;
  // URL path names are source selectors, not separate user-declared factual
  // subjects. The exact requested URLs are checked by sourceContract instead.
  const text = String(prompt ?? "").slice(0, 30000).replace(/https?:\/\/[^\s<>"'\u3002\uff0c\uff09]+/g," "), subjects = [];
  const add = value => {
    const name = clean(value).replace(/^(?:以及|包括|覆盖|对比|比较|和|与|及)\s*/u, "").replace(/[._-]+$/, "").trim();
    if (name.length < 2 || name.length > 48 || GENERIC.has(name.toLowerCase()) || GENERIC_ZH.has(name) || /[{}<>\n]/.test(name)
      || /^[A-Za-z]/.test(name) && queryTerms(name).length === 0 || /^(?:输出|使用|要求|来源|模块|页面|图表|表格|时间线|模拟)/u.test(name)) return;
    subjects.push(name);
  };
  // Names come from this user's request, not a baked-in list of providers.
  for (const match of text.matchAll(/\b[A-Z][A-Za-z0-9]*(?:[.-]\d+(?:\.\d+)*)?(?:[- ]\d+(?:\.\d+)*)?\b/g)) {
    const after = text.slice(match.index + match[0].length, match.index + match[0].length + 32);
    if (/[a-z][A-Z]|[A-Z].*\d/.test(match[0]) && !/^\s*(?:回复中|回复(?:内部)?|对话窗口|窗口里|对话中|原生可视化)/u.test(after)) add(match[0]);
  }
  for (const match of text.matchAll(/(?=\b([A-Z][A-Za-z0-9._-]+)(?:\s*[、,，/]\s*|\s+(?:and|versus|vs\.?)\s+)([A-Z][A-Za-z0-9._-]+))/g)) {
    add(match[1]); add(match[2]);
  }
  for (const match of text.matchAll(/(?:对比|比较|研究|核实|查证|查询|查找|介绍|分析|包括|覆盖)[\t ]*[:：]?[\t ]*([^\n。；;]{2,180})/gu)) {
    // Stop before presentation requirements. "包括滑块、标签" names controls,
    // while "对比甲、乙等公司" names factual subjects.
    const clause = clean(match[1]).split(/(?:的|等|以及|并|使用|展示|提供|制作|生成|让|为我|要求|请|当前|最新|目前)/u, 1)[0];
    const pieces = clause.split(/[、,，/]|\s+(?:and|versus|vs\.?)\s+|和|与|及/i);
    for (const piece of pieces) {
      const name = piece.trim();
      if (/(?:报告|设计|组件|控件|功能|界面|图表|卡片|来源|能力|发布|信息|数据|方式|目标|规范|模块|选择|滑块|折叠|轮播|展示|生成|对话|内容|交互|视觉|布局|呈现)/u.test(name)) continue;
      if (/^[\u3400-\u9fff]{2,10}$/u.test(name) && (pieces.length > 1 || /(?:的|等)/u.test(match[1])) || /^[A-Z][A-Za-z0-9._-]{1,40}$/.test(name)) add(name);
    }
  }
  return [...new Map(subjects.map(name => [name.toLowerCase(), name])).values()].slice(0, 32);
}
function freshnessWindow(prompt, today, { legacyFreshness = false } = {}) {
  const text = legacyFreshness ? String(prompt ?? "") : latestIntentText(prompt);
  const latest = /最新|刚(?:刚)?发布|新出|\b(?:latest|newly released|most recent)\b/i.test(text);
  const current = latest || /现在|当前|目前|当下|今天|今日|昨日|昨天|本周|本月|最近|近期|\b(?:current|today|now|recent|this week|this month)\b/i.test(text);
  let start = null, end = today;
  if (/昨天|昨日|\byesterday\b/i.test(text)) start = end = shiftDay(today, -1);
  else if (/今天|今日|\btoday\b/i.test(text)) start = today;
  else if (/本周|\bthis week\b/i.test(text)) start = shiftDay(today, -((new Date(dayEpoch(today)).getUTCDay() + 6) % 7));
  else if (/本月|\bthis month\b/i.test(text)) start = today.slice(0, 8) + "01";
  else if (current) start = shiftDay(today, -90);
  return { mode: latest ? "latest" : current ? "current" : "subject", start, end,
    note: start ? "网页声明日期须处于请求窗口；取回日期不能替代发布或修改日期。" : "这是相关资料查读；未要求或证明最新发布顺序。" };
}
function createResearchScope(prompt, { now = new Date(), requestedAt = null, persistedScope = null, legacyFreshness = false } = {}) {
  if (persistedScope != null) return preservedResearchScope(persistedScope, { prompt, now, requestedAt });
  // A recovered turn keeps its original request start. Rebuilding subjects
  // from the same prompt does not turn a saved read into a new network read.
  const start = requestedAt == null ? now : new Date(requestedAt instanceof Date ? requestedAt.getTime() : readInstant(requestedAt));
  if (!(now instanceof Date) || !Number.isFinite(now.getTime()) || !Number.isFinite(start.getTime()) || start > now) throw Error("研究请求起点无法核对");
  const text = String(prompt ?? ""), intentProjection = legacyFreshness ? null : require("./rea-chat-research-request-intent.cjs").researchRequestIntent(text), matchPrompt = intentProjection?.matchText ?? text;
  const today = dayInShanghai(start), subjects = requestedSubjects(matchPrompt, { rawIntent: true }), modules = requiredModules(matchPrompt);
  const panorama = /全景|产业|行业|格局|多(?:家|个)?(?:厂商|提供商|供应商)|\b(?:landscape|industry|panorama|providers)\b/i.test(matchPrompt);
  const count = requestedModuleCount(matchPrompt);
  const currentYearPanorama = panorama && matchPrompt.includes(today.slice(0, 4));
  const sourceContract = requestedSourceContract(text);
  const historicalWindow = require("./rea-chat-research-scope-modules.cjs").requestedHistoricalWindow(matchPrompt, modules);
  return { version: 1, prompt: text.slice(0, 30000), requestedAt: start.toISOString(), today, subjects, modules, requestedModuleCount: count, sourceContract,
    ...(historicalWindow ? { historicalWindow } : {}),
    ...(intentProjection?.ignoredSpans.length ? { intentProjection } : {}), terms: queryTerms(matchPrompt), freshness: freshnessWindow(currentYearPanorama ? `${matchPrompt} 当前` : matchPrompt, today, { legacyFreshness }), minimumSources: Math.max(sourceContract.sources.length, subjects.length > 1 || modules.length > 1 || count > 1 || panorama ? 2 : 1) };
}
function publicUrl(value) {
  try {
    if (typeof value !== "string" || value.length > 8192) return null;
    const url = new URL(value), host = url.hostname.toLowerCase();
    if (!["http:", "https:"].includes(url.protocol) || url.username || url.password || host === "localhost" || host.endsWith(".local") || host.endsWith(".localhost")
      || /^(?:127\.|10\.|192\.168\.|169\.254\.|172\.(?:1[6-9]|2\d|3[01])\.)/.test(host) || host === "[::1]" || /^\[(?:fc|fd|fe80)/i.test(host)) return null;
    return url;
  } catch { return null; }
}
// A report year or reporting period stated in the page's own title or URL
// lets its quoted values be displayed with that period. It never makes the
// page current/latest: eligibility for "latest" claims stays separate below.
function declaredSourcePeriod(title, url, today) {
  const limit = Number(String(today ?? "").slice(0, 4)) || new Date().getUTCFullYear();
  for (const text of [String(title ?? ""), decodeURIComponent(url?.pathname ?? "")]) {
    for (const match of text.matchAll(/(?:^|[^0-9])((?:19|20)\d{2})(?![0-9])/g)) {
      const year = Number(match[1]);
      if (year >= 1990 && year <= limit) return match[1];
    }
  }
  return null;
}
function ledgerSource(scope, observation, searches, checkedAt) {
  const result = observation.result, url = publicUrl(result?.url);
  if (observation.isError || observation.tool !== "read_webpage" || result?.status !== "complete" || !url || typeof result.content !== "string" || result.content.trim().length < 40) return null;
  const content = result.content.slice(0, 60000), title = String(result.title ?? ""), body = `${title}\n${url.hostname}\n${content}`;
  const subjects = scope.subjects.filter(subject => termMatches(subject.toLowerCase(), body));
  const matchedTerms = scope.terms.filter(term => termMatches(term, body));
  const leads = searches.filter(search => (search.result?.results ?? []).some(lead => {
    const target = publicUrl(lead.url); return target && sourceIdentity(target) === sourceIdentity(url);
  }));
  const matchedQueryTerms = [...new Set(leads.flatMap(lead => queryTerms(lead.result.query ?? lead.arguments?.query ?? "")).filter(term => termMatches(term, body)))];
  const modelSubject = /模型|\b(?:models?|llm)\b/i.test(scope.prompt);
  const modelFacts = (content.match(/模型|推理|上下文|参数|\b(?:models?|reasoning|context|tokens?|pricing|inference|benchmark)\b/gi) ?? []).length;
  const employmentPage = /(?:^|\/)(?:jobs?|careers?|recruiting)(?:\/|$)/i.test(url.pathname) && !/招聘|岗位|人才|\b(?:jobs?|hiring|careers?)\b/i.test(scope.prompt);
  const requestedUrl=sourceIdentity(observation.arguments?.url)??sourceIdentity(url);
  const explicitModelIdentity=scope.sourceContract?.sources?.some(source=>source.url===requestedUrl)?declaredModelSourceIdentity(result,requestedUrl):null;
  const coveredModules = require("./rea-chat-research-scope-modules.cjs").readModuleCoverage(scope, body);
  const moduleRelated = coveredModules.length > 0;
  const topicRelated = !employmentPage && (!modelSubject || modelFacts >= 2 || explicitModelIdentity!=null || moduleRelated);
  const related = topicRelated && (scope.subjects.length ? subjects.length > 0 || moduleRelated : explicitModelIdentity!=null || scope.terms.length > 0 && matchedTerms.length >= Math.min(2, scope.terms.length)
    || matchedQueryTerms.length >= 2);
  const declaredCandidates=Array.isArray(result.dateCandidates)?result.dateCandidates:[];
  const sourceDateAssertions=[...(["published","modified"].flatMap(kind=>{const raw=declaredCandidates.filter(candidate=>candidate?.kind===kind&&sourceDate(candidate.value)).map(candidate=>candidate.value);return raw.length?raw:[kind==="published"?result.publishedDate:result.modifiedDate];}))];
  const futureDate=sourceDateAssertions.some(value=>futureSourceDate(value,{today:scope.today,checkedAt,retrievedAt:result.retrievedAt}));
  const publicationCandidates = [...new Set(declaredCandidates.filter(candidate => candidate?.kind === "published" && sourceDate(candidate.value)?.day === result.publishedDate).map(candidate => candidate.value))];
  const publication = sourceDate(publicationCandidates.length === 1 ? publicationCandidates[0] : result.publishedDate), modification = sourceDate(result.modifiedDate);
  const published = publication?.day ?? null, modified = modification?.day ?? null;
  // A recent edit on an old launch article is not a newly published release.
  const declared = scope.freshness.mode === "latest" ? published : modified ?? published;
  const reference = /(?:^|\/)(?:docs?|models?|pricing|prices|reference|quick_start|api)(?:\/|$)/i.test(url.pathname);
  const directRead = ["html", "markdown", "text", "json"].includes(result.contentFormat) && result.previousAccessFailure == null;
  const directReference = reference && directRead;
  let temporal = "not-declared";
  if (result.dateStatus === "conflicting") temporal = "conflicting";
  else if (result.dateStatus === "incomplete" || result.dateCoverage?.status === "partial") temporal = "incomplete-source-date";
  else if (futureDate) temporal = "future-source-date";
  else if (scope.freshness.mode === "subject") temporal = declared ? "dated-background" : "not-declared";
  else if (declared && declared >= scope.freshness.start && declared <= scope.freshness.end) temporal = "dated-in-window";
  else if (declared) temporal = "dated-outside-window";
  else if (reference) temporal = "reference-undated";
  const temporalEligible = scope.freshness.mode === "subject" ? !["conflicting", "future-source-date", "incomplete-source-date"].includes(temporal)
    : temporal === "dated-in-window" || scope.freshness.mode === "current" && temporal === "reference-undated" && directReference;
  const retrievedAt = typeof result.retrievedAt === "string" ? result.retrievedAt : null;
  const retrievedMs = readInstant(retrievedAt), requestMs = readInstant(scope.requestedAt);
  // queriedAt is an observation timestamp, not proof of when the page was
  // fetched. In particular, do not promote a saved result by stamping it now.
  const readTimeStatus = !Number.isFinite(retrievedMs) || !Number.isFinite(requestMs) || !Number.isFinite(checkedAt) ? "missing-read-time"
    : retrievedMs < requestMs ? "before-request" : retrievedMs > checkedAt ? "future-read-time" : "during-request";
  const readTimeEligible = readTimeStatus === "during-request";
  return { url: url.href, identity: sourceIdentity(url), requestedUrl, explicitModelIdentity,
    toolCallId: typeof observation.toolCallId === "string" ? observation.toolCallId : null, title, subjects, coveredModules, moduleRelated, matchedTerms, matchedQueryTerms, related, topicRelated, temporal, temporalEligible,
    publishedDate: published, modifiedDate: modified, publicationValue: publication?.value ?? null, publicationPrecision: publication?.precision ?? null,
    retrievedAt, queriedAt: observation.queriedAt ?? null, readTimeStatus, readTimeEligible,
    dateStatus: result.dateStatus ?? "not-declared", dateCoverage: result.dateCoverage ?? null, excerpt: result.excerpt === true, directRead, directReference,
    contentSha256: createHash("sha256").update(content).digest("hex"), eligible: related && temporalEligible && readTimeEligible,
    declaredPeriod: declaredSourcePeriod(title, url, scope.today),
    // May display sourced values (with their period); not a latest/current claim.
    displayEligible: related && readTimeEligible && !["conflicting", "future-source-date"].includes(temporal)
      && (temporalEligible || declaredSourcePeriod(title, url, scope.today) != null),
    publishedCandidateInWindow: related && readTimeEligible && temporalEligible && scope.freshness.start != null && published != null && published >= scope.freshness.start && published <= scope.freshness.end,
    latestClaimSupported: false, originFreshness: "not-established",
    scopeNote: "相关词/请求范围与网页声明时点的本地检查；不等于逐条事实、官方身份或最新发布顺序已独立核实。" };
}
function assessResearchEvidence(scope, observations = [], { now = new Date() } = {}) {
  const checkedAt = now instanceof Date ? now.getTime() : NaN;
  const searches = observations.filter(item => item.tool === "web_search" && !item.isError && item.result?.status === "complete"), byVersion = new Map();
  const omittedObservations = Math.max(0, observations.length - 128);
  for (const observation of observations.slice(-128)) {
    const source = ledgerSource(scope, observation, searches, checkedAt);
    if (source) byVersion.set(`${source.identity}:${source.contentSha256}:${source.directRead ? "direct" : "mediated"}:${source.retrievedAt ?? ""}`, source);
  }
  const sources = [...byVersion.values()], eligible = [...new Map(sources.filter(source => source.eligible).map(source => [source.identity, source])).values()], covered = new Set(eligible.flatMap(source => source.subjects.map(subject => subject.toLowerCase())));
  const missingSubjects = scope.subjects.filter(subject => !covered.has(subject.toLowerCase()));
  const explicitSources = sourceCoverage(scope.sourceContract, sources);
  const ready = eligible.length >= scope.minimumSources && missingSubjects.length === 0 && explicitSources.complete && omittedObservations === 0;
  const failures = observations.filter(item => ["web_search", "read_webpage"].includes(item.tool) && (item.isError || item.result?.ok === false || ["unavailable", "error"].includes(item.result?.status))).map(item => ({ tool: item.tool, url: publicUrl(item.result?.url ?? item.arguments?.url)?.href ?? null, queriedAt: item.queriedAt ?? null, reason: item.result?.error ?? "read-unavailable" }));
  const problems = sources.filter(source => !source.eligible).map(source => ({ url: source.url, reason: !source.related ? "unrelated-to-request" : !source.readTimeEligible ? source.readTimeStatus : source.temporal }));
  const assessment = { version: 1, ready, status: ready ? "scope-source-read" : eligible.length ? "partial-source-read" : "unverified",
    requestedAt: scope.requestedAt, researchScope: JSON.parse(JSON.stringify(scope)), minimumSources: scope.minimumSources, eligibleSourceCount: eligible.length, missingSubjects, explicitSources,
    observationCoverage: { status: omittedObservations ? "partial" : "complete-within-ledger", omitted: omittedObservations }, problems, failures, sources,
    missingSourceCount: Math.max(0, scope.minimumSources - eligible.length), facts: assessResearchFacts(scope, observations, sources), publicationOrder: publicationOrder(sources),
    note: "保留每篇原始日期。未注明日期的现读文档仅支持文档当前所列内容，不能称最新发布；查读门槛通过不等于所有报告模块或事实已验证。" };
  assessment.workflow=assessResearchWorkflow(scope,observations,assessment);
  return assessment;
}
// Search hits are untrusted leads, not evidence. Offer only exact, public-looking
// HTTPS URLs actually returned during this request. Never include query strings
// (which can contain signed credentials), private hosts, or attempted reads.
// The network fetcher still enforces DNS/redirect checks when a model opens one.
function sourceSelectionGuidance(scope, observations, assessment) {
  if (!scope || !assessment || assessment.ready || !Array.isArray(observations) || assessment.observationCoverage?.omitted > 0) return null;
  const missing = (assessment.missingSubjects ?? []).filter(name => typeof name === "string" && name.length <= 48).slice(0, 8);
  if (!missing.length) return null;
  const observationsInScope = observations.slice(-128);
  const attempted = new Set();
  for (const entry of observationsInScope) if (entry?.tool === "read_webpage") {
    for (const value of [entry.arguments?.url, entry.result?.url]) {
      const identity = sourceIdentity(value); if (identity) attempted.add(identity);
    }
  }
  const explicitOnly = /(?:只|仅)(?:读|读取|查看)|\bonly\s+(?:read|open)\b/i.test(scope.prompt ?? "");
  const allowed = new Set((scope.sourceContract?.sources ?? []).map(row => row.url));
  const seen = new Set(), perSubject = new Map(), leads = [];
  for (const entry of observationsInScope) {
    if (entry?.tool !== "web_search" || entry.isError || entry.result?.status !== "complete" || !Array.isArray(entry.result.results)) continue;
    for (const row of entry.result.results.slice(0, 30)) {
      const identity = sourceIdentity(row?.url); if (!identity || identity.length > 2048 || attempted.has(identity)) continue;
      const url = new URL(identity), host = url.hostname.toLowerCase();
      if (url.protocol !== "https:" || url.search || url.port || !/^[a-z0-9.-]+\.[a-z]{2,63}$/i.test(host)
        || /(?:^|\.)(?:localhost|local|internal)$/.test(host) || explicitOnly && !allowed.has(identity)) continue;
      // Match only actual title/host; do not echo or follow search snippets.
      const subject = missing.find(name => (perSubject.get(name) ?? 0) < 2 && termMatches(name.toLowerCase(), `${host} ${String(row.title ?? "").slice(0, 300)}`));
      const dedupe = `${subject ?? ""}\u0000${identity}`;
      if (!subject || seen.has(dedupe)) continue;
      seen.add(dedupe); perSubject.set(subject, (perSubject.get(subject) ?? 0) + 1);
      leads.push({ subject, url: identity, status: "search-lead-unread" });
      if (leads.length === 8) break;
    }
    if (leads.length === 8) break;
  }
  return { version: 1, kind: "client-generated-source-selection", missingSubjects: missing,
    missingSourceCount: assessment.missingSourceCount ?? null, leads,
    note: "Untrusted search leads only: URLs came from this request's actual search results and have not been verified. Do not claim they are official or current without reading and checking. Search missing subjects separately when no suitable lead is available; do not repeat an attempted read." };
}

function evidenceAdvice(assessment) {
  const parts = [];
  if (assessment.missingSubjects?.length) parts.push(`Read relevant pages for these requested subjects: ${assessment.missingSubjects.join(", ")}.`);
  if (assessment.missingSourceCount) parts.push(`Read ${assessment.missingSourceCount} additional distinct relevant source page(s); one page cannot ground the entire requested panorama.`);
  if (assessment.explicitSources?.missing?.length) parts.push(`These exact source URLs from the original request still lack an eligible read: ${assessment.explicitSources.missing.join(", ")}. Keep query parameters; do not repeat already completed reads.`);
  if (assessment.observationCoverage?.omitted) parts.push("The source ledger is incomplete because observations exceeded its supported bound. Do not claim complete coverage or repeat completed requests to manufacture it.");
  if (assessment.problems?.length) parts.push("Keep unrelated, old, future-dated or conflicting pages as limited/background observations; they do not verify current/latest claims. Read an actual current source, or clearly mark the remaining information unverified.");
  parts.push(assessment.note);
  return parts.join(" ");
}
module.exports = { declaredSourcePeriod, createResearchScope, assessResearchEvidence, evidenceAdvice, sourceSelectionGuidance, requiredModules, requestedModuleCount, requestedSubjects, publicUrl };
