"use strict";

// Finite client intent rule. This is not a recovered cloud NLP parser: only
// a directly adjacent, explicit prohibition of the matched latest term is
// excluded. Unknown, qualified and double negations keep the existing gate.
const LATEST = /最新|刚(?:刚)?发布|新出|\b(?:latest|newly released|most recent)\b/gi;
const NEGATIVE_ZH = /(不要|不用|无需|不必|禁止|别|不)(?:再|重新|继续)?(?:判断|判定|推断|推定|断言|声称|宣称|认定|要求|说|称为|称)(?:是否)?[ \t]*$/u;
const NEGATIVE_EN = /\b(do not|don't|don’t|never)[ \t]+(?:judge|infer|assert|claim|declare|state|say|label|call|require)[ \t]+(?:the[ \t]+)?$/i;
const CLAUSE_END = /[。！？!?；;\r\n，,]/u;
const CONDITIONAL = /如果|假如|若|除非|倘若|\b(?:if|unless|whether)\b/i;
const DOUBLE_OR_QUALIFIED = /不要|不用|无需|不必|禁止|别|不|没有|没|并非|\b(?:not only|not just|not merely|not|never|do not|don't|don’t)\b/i;
const CACHE_WARNING = /缓存|旧(?:资料|记忆|结果|数据|来源)|过时|\b(?:cache|cached|outdated|stale)\b/i;

function latestIntent(prompt) {
  const text = String(prompt ?? ""), inspected = text.slice(0, 30000), ignored = [], retained = [];
  for (const match of inspected.matchAll(LATEST)) {
    const start = match.index, end = start + match[0].length;
    let clauseStart = start, clauseEnd = end;
    while (clauseStart > 0 && !CLAUSE_END.test(inspected[clauseStart - 1])) clauseStart--;
    while (clauseEnd < inspected.length && !CLAUSE_END.test(inspected[clauseEnd])) clauseEnd++;
    const clause = inspected.slice(clauseStart, clauseEnd), before = inspected.slice(Math.max(clauseStart, start - 96), start);
    const negative = NEGATIVE_ZH.exec(before) ?? NEGATIVE_EN.exec(before);
    const preceding = negative ? before.slice(0, negative.index) : "";
    const explicit = negative && !CONDITIONAL.test(clause) && !CACHE_WARNING.test(clause)
      && !DOUBLE_OR_QUALIFIED.test(preceding);
    const span = { start, end, clauseStart, clauseEnd };
    if (explicit) ignored.push({ ...span, negationStart: Math.max(clauseStart, start - 96) + negative.index, reason: "explicit-negated-latest" });
    else retained.push({ ...span, reason: negative ? "ambiguous-negation-kept" : "positive-or-unknown-kept" });
  }
  let matchText = text;
  for (const span of ignored.slice().reverse()) matchText = matchText.slice(0, span.start) + " ".repeat(span.end - span.start) + matchText.slice(span.end);
  return { version: 1, matchText, ignoredLatestSpans: ignored, retainedLatestSpans: retained,
    inspectedCharacters: inspected.length, uninspectedSuffix: text.length > inspected.length,
    coordinateUnit: "utf16-code-units", note: "有限客户端字面规则；仅排除明确直接否定的latest词，其它正向或不明要求仍保原时效门禁，不代表原云语义解析等价。" };
}
const latestIntentText = prompt => latestIntent(prompt).matchText;
function explicitReadIntent(prompt) {
  // Use the existing only-read vocabulary only when it starts an explicit
  // instruction clause. Quoted/descriptive/conditional or negated wording
  // does not acquire a new read permission merely by mentioning a URL.
  return String(prompt ?? "").slice(0, 30000).split(/[。！？!?；;\r\n]/u).some(clause =>
    /^(?:[ \t]*(?:请(?:你)?[ \t]*|please[ \t]+))?[ \t]*(?:(?:只|仅)(?:读取|读|查看)(?!模式|状态|权限)|only[ \t]+(?:read|open)\b)/i.test(clause));
}
const object = value => value !== null && typeof value === "object" && !Array.isArray(value);
const instant = value => typeof value === "string" && /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(?:\.\d{1,3})?(?:Z|[+-]\d{2}:\d{2})$/.test(value) ? Date.parse(value) : NaN;
const day = value => typeof value === "string" && /^\d{4}-\d{2}-\d{2}$/.test(value) && Number.isFinite(Date.parse(value + "T00:00:00Z"))
  && new Date(value + "T00:00:00Z").toISOString().slice(0, 10) === value;
const shanghaiDay = at => { const parts = Object.fromEntries(new Intl.DateTimeFormat("en", { timeZone: "Asia/Shanghai", year: "numeric", month: "2-digit", day: "2-digit" }).formatToParts(new Date(at)).map(part => [part.type, part.value])); return `${parts.year}-${parts.month}-${parts.day}`; };
const shiftDay = (value, offset) => new Date(Date.parse(value + "T00:00:00Z") + offset * 86400000).toISOString().slice(0, 10);
function scopeWindowBounds(prompt, today, mode) {
  let start = null, end = today;
  // Preserve the existing calendar branch order, including yesterday's end.
  if (/昨天|昨日|\byesterday\b/i.test(prompt)) start = end = shiftDay(today, -1);
  else if (/今天|今日|\btoday\b/i.test(prompt)) start = today;
  else if (/本周|\bthis week\b/i.test(prompt)) start = shiftDay(today, -((new Date(today + "T00:00:00Z").getUTCDay() + 6) % 7));
  else if (/本月|\bthis month\b/i.test(prompt)) start = today.slice(0, 8) + "01";
  else if (mode !== "subject") start = shiftDay(today, -90);
  return { start, end };
}
function preservedResearchScope(scope, { prompt, now, requestedAt = null } = {}) {
  const fail = () => { throw Object.assign(Error("原研究作用域、请求或读取起点无法核对；未采用新规则重解析旧请求"), { code: "RESEARCH_SCOPE_CHANGED" }); };
  const at = instant(scope?.requestedAt), current = now instanceof Date ? now.getTime() : NaN;
  if (!object(scope) || scope.version !== 1 || scope.prompt !== String(prompt ?? "").slice(0, 30000)
    || !Number.isFinite(at) || !Number.isFinite(current) || at > current || !day(scope.today) || scope.today !== shanghaiDay(at)
    || requestedAt != null && instant(requestedAt instanceof Date ? requestedAt.toISOString() : requestedAt) !== at
    || ![scope.subjects, scope.modules, scope.terms].every(values => Array.isArray(values) && values.length <= 256 && values.every(value => typeof value === "string"))
    || !Number.isSafeInteger(scope.minimumSources) || scope.minimumSources < 1 || scope.minimumSources > 256
    || !object(scope.freshness) || !["subject", "current", "latest"].includes(scope.freshness.mode)
    || !day(scope.freshness.end)
    || scope.freshness.start != null && (!day(scope.freshness.start) || scope.freshness.start > scope.freshness.end)
    || !object(scope.sourceContract) || scope.sourceContract.version !== 1 || !Array.isArray(scope.sourceContract.sources)
    || scope.sourceContract.sources.length > 16) fail();
  const matchPrompt = scope.intentProjection == null ? scope.prompt : require("./rea-chat-research-request-intent.cjs").preservedRequestIntent(scope.intentProjection, scope.prompt).matchText;
  if (scope.historicalWindow != null) {
    const expectedHistorical = require("./rea-chat-research-scope-modules.cjs").requestedHistoricalWindow(matchPrompt, scope.modules);
    if (JSON.stringify(scope.historicalWindow) !== JSON.stringify(expectedHistorical)) fail();
  }
  const expected = scopeWindowBounds(matchPrompt, scope.today, scope.freshness.mode);
  if (scope.freshness.start !== expected.start || scope.freshness.end !== expected.end) fail();
  const { sourceUrl } = require("./rea-chat-source-contract.cjs");
  for (const source of scope.sourceContract.sources) {
    if (!object(source) || !Number.isSafeInteger(source.promptStart) || !Number.isSafeInteger(source.promptEnd)
      || source.promptStart < 0 || source.promptEnd <= source.promptStart || source.promptEnd > scope.prompt.length) fail();
    const literal = sourceUrl(scope.prompt.slice(source.promptStart, source.promptEnd));
    if (!literal || literal.url !== source.url || literal.originalUrl !== source.originalUrl) fail();
  }
  const encoded = JSON.stringify(scope);
  if (Buffer.byteLength(encoded) > 256 * 1024) fail();
  return JSON.parse(encoded);
}

module.exports = { latestIntent, latestIntentText, explicitReadIntent, preservedResearchScope };
