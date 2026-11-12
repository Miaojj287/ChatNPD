"use strict";

// A fact record binds an explicitly selected excerpt to this request's actual
// page bytes. It is an extraction contract, not a semantic truth oracle.
const { createHash } = require("node:crypto");
const { sourceDate } = require("./rea-chat-page-dates.cjs");
const { termMatches } = require("./rea-chat-search-relevance.cjs");
const {associateFactValue,associateJsonRecord}=require("./rea-chat-fact-association.cjs");
const TOOL_NAME = "record_research_facts";
const MAX_FACTS = 128;
const FACT_NOTE = "原文锚定只确认此请求实际读取的正文、字段与字符范围；确定图表数据还须字段与原值直接关联。不证明任意释义、官方身份、全网最新或整份报告已核实。";
const record = value => value !== null && typeof value === "object" && !Array.isArray(value);
const hash = value => createHash("sha256").update(value).digest("hex");
const normal = value => String(value ?? "").normalize("NFKC").trim().toLowerCase();
const quoteHash = value => hash(Buffer.from(value, "utf8"));
function invalid(code, message) { return Object.assign(Error(message), { code }); }
function text(value, key, { min = 1, max = 256, optional = false } = {}) {
  if (optional && value == null) return null;
  if (typeof value !== "string" || value.length < min || value.length > max || /\0|[\u0001-\u0008\u000b\u000c\u000e-\u001f]/.test(value)) throw invalid("FACT_FIELD", `事实字段 ${key} 无效`);
  return value;
}
function publicSourceUrl(value) {
  try {
    const url = new URL(text(value, "source_url", { max: 8192 })), host = url.hostname.toLowerCase();
    if (!["https:", "http:"].includes(url.protocol) || url.username || url.password || host === "localhost" || host.endsWith(".localhost") || host.endsWith(".local") || host.endsWith(".internal")
      || /^(?:0\.|127\.|10\.|192\.168\.|169\.254\.|172\.(?:1[6-9]|2\d|3[01])\.)/.test(host) || ["[::]", "[::1]"].includes(host) || /^\[(?:fc|fd|fe80)/i.test(host)
      || [...url.searchParams.keys()].some(key => /^(?:access[_-]?token|api[_-]?key|token|secret|password|signature|sig|authorization)$/i.test(key))) return null;
    return url.href;
  } catch { return null; }
}
function exactTerm(term, quote) {
  const escaped = term.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
  return /[\u3400-\u9fff]/u.test(term) ? quote.includes(term) : new RegExp(`(?:^|[^a-z0-9._-])${escaped}(?:$|[^a-z0-9._-])`, "i").test(quote);
}
const UNIT_ALIASES = [["usd", "us$", "$", "dollars", "dollar", "美元"], ["billion", "bn", "b", "十亿"], ["million", "mn", "m", "百万"], ["trillion", "tn", "t", "万亿"],
  ["%", "percent", "per cent", "pct", "百分比"], ["rmb", "cny", "yuan", "元", "人民币"], ["tokens", "token"]];
// "USD billion" is shown in a quote as "$285.9 billion": each unit word may
// appear as a common equivalent, but every word must still be present.
function unitTokensAppear(unit, quote) {
  const lower = quote.toLowerCase(), words = unit.toLowerCase().split(/[\s/]+/).filter(Boolean);
  return words.length > 0 && words.every(word => (UNIT_ALIASES.find(group => group.includes(word)) ?? [word])
    .some(alias => /^[a-z]+$/.test(alias) ? new RegExp(`(?:^|[^a-z])${alias}(?:$|[^a-z])`).test(lower) || alias.length <= 2 && new RegExp(`\\d${alias}(?:$|[^a-z])`).test(lower) : lower.includes(alias)));
}
function unitAppears(unit, quote) {
  if (unitTokensAppear(unit, quote)) return true;
  // Model IDs keep their dot/hyphen boundary above. Units use ordinary word
  // boundaries so sentence punctuation does not invalidate "tokens.".
  if (/[\u3400-\u9fff]/u.test(unit) || !/[\p{L}\p{N}]/u.test(unit)) return quote.includes(unit);
  const escaped = unit.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
  return new RegExp(`(?:^|[^\\p{L}\\p{N}_])${escaped}(?:$|[^\\p{L}\\p{N}_])`, "iu").test(quote);
}
function numbersIn(quote) {
  const values = [];
  for (const match of quote.matchAll(/(?:^|[^a-z0-9._-])([+-]?(?:\d{1,3}(?:,\d{3})+|\d+)(?:\.\d+)?(?:[eE][+-]?\d+)?)(?=$|[^a-z0-9._-])/gi)) {
    const number = Number(match[1].replace(/,/g, ""));
    if (Number.isFinite(number)) values.push(number);
  }
  return values;
}
function valueAppears(value, quote) {
  if (typeof value === "number") return Number.isFinite(value) && numbersIn(quote).includes(value);
  if (typeof value === "boolean") return exactTerm(String(value), quote);
  return typeof value === "string" && value.trim().length > 0 && value.length <= 512 && quote.includes(value);
}
function publicValue(value) {
  if (typeof value === "number" && Number.isFinite(value) || typeof value === "boolean") return value;
  if (typeof value === "string" && value.length > 0 && value.length <= 512 && !/[\0\r\n]/.test(value)) return value;
  throw invalid("FACT_VALUE", "事实值须是原文中明确出现的短文字、有限数字或布尔值");
}
// Heading-like lines shortly before an excerpt name the subject of a section
// (for example "Economy" or "1. Corporate investment"). They are part of the
// same read page, not memory, so a subject may be inherited from them.
function headingContext(content, start) {
  const before = content.slice(Math.max(0, start - 2000), start).split(/\r?\n/), headings = [];
  for (let index = before.length - 1; index >= 0 && headings.length < 2; index--) {
    const line = before[index].trim();
    if (!line) continue;
    const blankBefore = index === 0 || !before[index - 1].trim();
    if (/^#{1,6}\s+\S/.test(line) || blankBefore && (line.length <= 200 && /^\d{1,2}[.)、]\s*\S/.test(line) || line.length <= 120 && !/[.。;；,，]$/.test(line)))
      headings.push(line.replace(/^#{1,6}\s+/, ""));
  }
  return headings;
}
function termIn(term, value) { return typeof value === "string" && value.length > 0 && (exactTerm(term, value) || termMatches(term.toLowerCase(), value)); }
function periodIn(period, values) { return values.some(value => typeof value === "string" && value.includes(period)); }
function splitsSurrogate(value, index) {
  return index > 0 && index < value.length && /[\uD800-\uDBFF]/.test(value[index - 1]) && /[\uDC00-\uDFFF]/.test(value[index]);
}
function sourceMatch(scope, observations, sources, input) {
  const url = publicSourceUrl(input.source_url);
  if (!url || !/^[a-f0-9]{64}$/.test(input.source_sha256 ?? "")) throw invalid("FACT_SOURCE", "事实来源须是本次已读公开正文及其准确摘要");
  const retrievedAt = text(input.retrieved_at, "retrieved_at", { max: 100 });
  const candidates = [];
  for (const [index, observation] of observations.entries()) {
    const result = observation?.result;
    if (observation?.tool !== "read_webpage" || observation.isError || result?.status !== "complete" || typeof result.content !== "string" || publicSourceUrl(result.url) !== url || result.retrievedAt !== retrievedAt) continue;
    const content = result.content.slice(0, 60000), contentSha256 = hash(content);
    if (contentSha256 !== input.source_sha256) continue;
    const directRead = ["html", "markdown", "text", "json"].includes(result.contentFormat) && result.previousAccessFailure == null;
    const source = sources.find(source => source.url === url && source.contentSha256 === contentSha256 && source.directRead === directRead && source.retrievedAt === retrievedAt);
    if (source) candidates.push({ observationIndex: index, observation, result, content, source });
  }
  if (!candidates.length) throw invalid("FACT_SOURCE_NOT_READ", "未找到同一请求中的准确正文读取记录；缓存、搜索摘要与此前记忆不能替代");
  const first = candidates[0];
  if (candidates.some(candidate => candidate.content !== first.content || candidate.source.readTimeStatus !== first.source.readTimeStatus)) throw invalid("FACT_SOURCE_AMBIGUOUS", "该来源的正文或读取身份有歧义，未建立事实关联");
  if (first.source.readTimeStatus !== "during-request" || first.source.readTimeEligible !== true || Date.parse(retrievedAt) < Date.parse(scope.requestedAt)) throw invalid("FACT_SOURCE_OLD", "这份正文不是原请求期间的实际读取；没有用旧记录冒充当前事实");
  return first;
}
function inputFact(scope, observations, sources, input) {
  if (!record(input)) throw invalid("FACT_FIELD", "事实记录必须是对象");
  const allowed = new Set(["subject", "version", "source_revision", "property", "value", "unit", "as_of", "period", "claim", "module", "source_url", "source_sha256", "retrieved_at", "quote", "quote_start", "quote_end", "json_record"]);
  if (Object.keys(input).some(key => !allowed.has(key))) throw invalid("FACT_FIELD", "事实记录含未支持字段");
  const subject = text(input.subject, "subject", { min: 2, max: 120 }), property = text(input.property, "property", { max: 120 }), value = publicValue(input.value);
  if (/^(?:api[_-]?key|access[_-]?token|token|secret|password|authorization|credentials|headers|base[_-]?url)$/i.test(property) || /[\r\n]/.test(subject + property)) throw invalid("FACT_PRIVATE_FIELD", "凭据、私有连接或多行字段不作为研究事实展示");
  const modelVersion = text(input.version, "version", { max: 120, optional: true }), unit = text(input.unit, "unit", { max: 80, optional: true });
  const modelTopic = /模型|\b(?:models?|llm)\b|\b(?:gpt|claude|llama|deepseek|gemini)[-_. ]\d/i.test(scope.prompt ?? "");
  const requestedVersions = modelTopic ? (scope.subjects ?? []).filter(subject => /[a-z]/i.test(subject) && /\d/.test(subject)) : [];
  if (requestedVersions.length && !modelVersion && !requestedVersions.some(version => normal(version) === normal(subject))) throw invalid("FACT_VERSION_REQUIRED", "原请求含明确型号，事实须标明所对应的精确版本");
  if (modelVersion && requestedVersions.length && !requestedVersions.some(version => normal(version) === normal(modelVersion))) throw invalid("FACT_VERSION_OUTSIDE_REQUEST", "该事实型号不属于原请求的明确版本范围");
  const claim = text(input.claim, "claim", { max: 1000, optional: true }), moduleLabel = text(input.module, "module", { max: 160, optional: true });
  const period = text(input.period, "period", { max: 40, optional: true });
  const asOf = input.as_of == null ? null : sourceDate(input.as_of)?.day;
  if (input.as_of != null && (asOf == null || input.as_of !== asOf || asOf > scope.today)) throw invalid("FACT_DATE", "事实所属日期须是明确且不晚于原请求的日期");
  const quote = text(input.quote, "quote", { min: 8, max: 2400 }); let start = input.quote_start, end = input.quote_end;
  const matched = sourceMatch(scope, observations, sources, input);
  if (start == null && end == null) {
    // A quote repeated verbatim in the page is the same evidence wherever it
    // occurs; the first occurrence is recorded instead of rejecting the fact.
    start = matched.content.indexOf(quote); end = start + quote.length;
    if (start < 0) throw invalid("FACT_QUOTE_MISMATCH", "所选原文没有在已读取正文中逐字出现，未接受事实记录");
  }
  if (!Number.isSafeInteger(start) || !Number.isSafeInteger(end) || start < 0 || end <= start || end > matched.content.length || splitsSurrogate(matched.content, start) || splitsSurrogate(matched.content, end)
      || matched.content.slice(start, end) !== quote) throw invalid("FACT_QUOTE_MISMATCH", "所选原文与正文UTF-16字符范围不一致，未接受事实记录");
  const pageTitle = String(matched.result.title ?? matched.source.title ?? ""), headings = headingContext(matched.content, start);
  let subjectEvidence = "json-record";
  if (input.json_record == null) {
    subjectEvidence = exactTerm(subject, quote) || termMatches(subject.toLowerCase(), quote) ? "quote"
      : headings.some(line => termIn(subject, line)) ? "section-heading" : termIn(subject, pageTitle) ? "page-title"
      // Pronoun-style quotes ("the company", "它") name the subject just before.
      : termIn(subject, matched.content.slice(Math.max(0, start - 1200), Math.min(matched.content.length, end + 300))) ? "nearby-context" : null;
    if (!subjectEvidence) throw invalid("FACT_SUBJECT_MISMATCH", "事实主体未出现在所选原文、所在小节标题或网页标题中；请改用原文里的主体名称");
  }
  if (period != null && !periodIn(period, [quote, pageTitle, matched.source.url, ...headings])) throw invalid("FACT_PERIOD_NOT_IN_SOURCE", "period须逐字出现在所选原文、小节标题、网页标题或URL中");
  if (input.json_record == null && modelVersion && !exactTerm(modelVersion, quote)) throw invalid("FACT_VERSION_MISMATCH", "所选原文没有该精确版本；相近型号或系列名称不能替代");
  if (input.json_record == null && !valueAppears(value, quote)) throw invalid("FACT_VALUE_MISMATCH", "事实值未在所选原文明确出现；未把其它值、推算或记忆当成原文事实");
  if (input.json_record == null && unit && !unitAppears(unit, quote)) throw invalid("FACT_UNIT_MISMATCH", "事实单位未在所选原文明确出现，未推断单位");
  if (input.json_record == null && asOf && !quote.includes(asOf)) throw invalid("FACT_DATE_NOT_IN_QUOTE", "as_of须逐字出现在所选原文；只有年份或报告期时请改用period（如\"2025\"）");
  const source = matched.source;
  const rawAssociation = input.json_record == null ? associateFactValue({quote,subject,modelVersion,property,value,unit})
    : associateJsonRecord({content:matched.content,contentFormat:matched.result.contentFormat,contentCharacters:matched.result.contentCharacters,
      excerpt:matched.result.excerpt,selector:input.json_record,subject,modelVersion,property,value,unit,asOf,
      sourceRevision:input.source_revision??null,quote,quoteStart:start,quoteEnd:end});
  const {jsonRecord,sourceFragments,revisionEvidence,...association}=rawAssociation;
  let sourceRevision=null;
  if(input.source_revision!=null){
    const revision=input.source_revision;
    if(!record(revision)||Object.keys(revision).some(key=>!["field","value"].includes(key))||!["sha","revision","version","modelVersion"].includes(revision.field))throw invalid("FACT_SOURCE_REVISION","来源版本须选择原记录明确sha/revision/version字段。");
    const revisionValue=text(revision.value,"source_revision.value",{max:120});
    if(jsonRecord){
      if(!revisionEvidence||revisionEvidence.field!==revision.field||revisionEvidence.value!==revisionValue)throw invalid("FACT_SOURCE_REVISION_RECORD","版本出处未绑定同一完整原记录。");
      sourceRevision={field:revision.field,value:revisionValue,kind:revision.field==="sha"?"source-declared-sha":"source-declared-revision",valueType:"string",
        quoteStart:revisionEvidence.quoteStart,quoteEnd:revisionEvidence.quoteEnd,pointer:revisionEvidence.pointer,coordinateBase:"read-content",
        note:"仅此完整原JSON记录的版本/sha字段；不等于推理服务版本，不推断模型别名或不可变发布身份。"};
    }else{
    const proof=associateFactValue({quote,subject,modelVersion,property:revision.field,value:revisionValue,unit:null});
    if(proof.status!=="direct"||!["structured-member","declared-table-cell"].includes(proof.kind))throw invalid("FACT_SOURCE_REVISION_UNBOUND","来源版本未与该主体的同一原记录直接关联，不采用另一版本/别名或整页文字。");
    if(!association.subjectEvidence||!proof.subjectEvidence||association.subjectEvidence.recordStart!==proof.subjectEvidence.recordStart||association.subjectEvidence.recordEnd!==proof.subjectEvidence.recordEnd)throw invalid("FACT_SOURCE_REVISION_RECORD","来源版本和该事实字段不属于同一完整原记录。");
    sourceRevision={field:revision.field,value:revisionValue,kind:revision.field==="sha"?"source-declared-sha":"source-declared-revision",valueType:"string",quoteStart:proof.valueStart,quoteEnd:proof.valueEnd,
      note:"仅原来源记录的版本/sha字段；字段服务含义须依其真实合同，不等于托管推理服务版本，不推断模型别名或不可变发布身份。"};
    }
  }
  const geographyProof = !source.eligible && association.status === "direct"
    ? require("./rea-chat-research-auxiliary-geography.cjs").assessAuxiliaryGeographyFact({ scope, observations, source,
      input: { ...input, quote_start: start, quote_end: end } }) : null;
  const auxiliary = geographyProof?.status === "eligible-coordinate-snapshot";
  const status = source.eligible&&association.status==="direct" ? "supported" : auxiliary ? "auxiliary-snapshot" : "unverified";
  const reason = auxiliary ? "exact-auxiliary-coordinate-snapshot" : !source.eligible ? !source.related ? "source-outside-request" : source.temporal : association.status==="direct" ? "exact-read-excerpt" : association.reason;
  const identity = [scope.requestedAt, source.url, source.contentSha256, source.retrievedAt, start, end, subject, modelVersion, property, unit, asOf, value];
  if (period != null) identity.push(["period", period]);
  // Display permission is separate from "current/latest": a page with an
  // explicit report year/period may show its quoted value with that period.
  const displayPeriod = period ?? (/(?:^|[^0-9])((?:19|20)\d{2})(?![0-9])/.exec(quote)?.[1] ?? source.declaredPeriod ?? null);
  const display = { allowed: status !== "conflicting" && (source.eligible || source.displayEligible === true && displayPeriod != null || auxiliary),
    period: displayPeriod, basis: source.eligible ? "current-read" : "declared-period", latestClaimSupported: false };
  if(sourceRevision)identity.push([sourceRevision.field,sourceRevision.value]);
  if(jsonRecord)identity.push(["json-record",jsonRecord.recordPointer,jsonRecord.recordSha256,jsonRecord.selector,
    sourceFragments.map(fragment=>[fragment.role,fragment.pointer,fragment.quoteStart,fragment.quoteEnd,fragment.quoteSha256,fragment.valueStart,fragment.valueEnd])]);
  return { id: `rf_${hash(JSON.stringify(identity)).slice(0, 32)}`, subject, modelVersion, property, value, unit, asOf, period, claim, module: moduleLabel,
    status, reason, association, subjectEvidence, display, ...(auxiliary ? { auxiliaryGeography: geographyProof } : {}), ...(sourceRevision?{sourceRevision}:{}), versionBinding: modelVersion == null ? "not-specified" : association.versionEvidence?.kind ?? "literal-clause",
    versionBindingNote: modelVersion == null ? "原文事实未指定精确版本。" : association.versionEvidence?.kind === "explicit-version-field" ? "版本逐字绑定到同一原记录的明确version字段；未证明该字段是不可变服务快照。" : "型号逐字绑定到此原记录/句式；source ID或名称不自动等于不可变发布版本，不推断别名映射。",
    requestedAt: scope.requestedAt, source: { url: source.url, title: source.title, contentSha256: source.contentSha256, retrievedAt: source.retrievedAt, toolCallId: source.toolCallId ?? null,
      publishedDate: source.publishedDate, modifiedDate: source.modifiedDate, dateStatus: source.dateStatus, directRead: source.directRead, temporal: source.temporal,
      observationIndex: matched.observationIndex, quote, quoteStart: start, quoteEnd: end, quoteSha256: quoteHash(quote), coordinateUnit: "utf16-code-units",
      ...(jsonRecord?{jsonRecord,fragments:sourceFragments}:{}) },
    semanticVerification: "not-performed", note: FACT_NOTE+" "+association.message };
}
function canonicalInput(fact) {
  return { subject: fact.subject, version: fact.modelVersion, ...(fact.sourceRevision?{source_revision:{field:fact.sourceRevision.field,value:fact.sourceRevision.value}}:{}), property: fact.property, value: fact.value, unit: fact.unit, as_of: fact.asOf, ...(fact.period != null ? { period: fact.period } : {}), claim: fact.claim, module: fact.module,
    source_url: fact.source?.url, source_sha256: fact.source?.contentSha256, retrieved_at: fact.source?.retrievedAt, quote: fact.source?.quote, quote_start: fact.source?.quoteStart, quote_end: fact.source?.quoteEnd,
    ...(fact.source?.jsonRecord?{json_record:fact.source.jsonRecord.selector}:{}) };
}
function conflictingFacts(facts) {
  const groups = new Map();
  for (const fact of facts) {
    if (!["supported", "conflicting", "auxiliary-snapshot"].includes(fact.status)) continue;
    // Source-bound subjects, version IDs, properties and units are exact.
    // Case or Unicode normalization cannot establish that distinct source
    // record IDs are aliases; semantic equivalence needs a separate contract.
    const key = JSON.stringify([fact.subject, fact.modelVersion, fact.sourceRevision?[fact.sourceRevision.field,fact.sourceRevision.value]:null, fact.property, fact.unit, fact.asOf,
      fact.auxiliaryGeography ? "auxiliary-coordinate-snapshot" : "ordinary-research-fact"]);
    const values = groups.get(key) ?? []; values.push(fact); groups.set(key, values);
  }
  const conflicts = [];
  for (const group of groups.values()) {
    // The association contract verifies the original scalar type. Preserve
    // that same type when comparing sources; text "true" is not boolean true
    // and a numeric-looking string is not silently converted to a number.
    const comparisonValue = value => JSON.stringify([typeof value, value]);
    if (new Set(group.map(fact => comparisonValue(fact.value))).size < 2) continue;
    const identity = group.map(fact => fact.id).sort();
    const conflictId = `rc_${hash(JSON.stringify(identity)).slice(0, 32)}`;
    for (const fact of group) { fact.status = "conflicting"; fact.reason = "different-source-values"; fact.conflictId = conflictId; }
    const sourceIdentities=new Set(group.map(fact=>JSON.stringify([fact.source.url,fact.source.contentSha256,fact.source.retrievedAt])));
    conflicts.push({ id: conflictId, subject: group[0].subject, modelVersion: group[0].modelVersion, property: group[0].property, unit: group[0].unit, asOf: group[0].asOf,
      scope:sourceIdentities.size>1?"multiple-read-records":"same-read-record", distinctReadCount:sourceIdentities.size,
      factIds: identity, values: group.map(fact => ({ factId: fact.id, value: fact.value, valueType: typeof fact.value, url: fact.source.url, publishedDate: fact.source.publishedDate, retrievedAt: fact.source.retrievedAt })),
      note: "同主体、精确版本、属性、单位和所属日期的已读原文给出不同值；差异存在，原因及正确值未自动裁定。" });
  }
  return conflicts;
}
function versionComparisons(facts) {
  const groups=new Map();
  for(const fact of facts){if(!["supported","conflicting"].includes(fact.status))continue;const key=JSON.stringify([fact.subject,fact.property,fact.unit,fact.asOf]);const group=groups.get(key)??[];group.push(fact);groups.set(key,group);}
  const result=[];
  for(const group of groups.values()){
    const versions=new Map();for(const fact of group){const key=JSON.stringify([fact.modelVersion,fact.sourceRevision?[fact.sourceRevision.field,fact.sourceRevision.value]:null]);const current=versions.get(key)??{modelVersion:fact.modelVersion,sourceRevision:fact.sourceRevision??null,factIds:[]};current.factIds.push(fact.id);versions.set(key,current);}
    if(versions.size<2)continue;
    result.push({subject:group[0].subject,property:group[0].property,unit:group[0].unit,asOf:group[0].asOf,status:[...versions.values()].some(value=>value.modelVersion===null&&value.sourceRevision===null)?"version-unconfirmed":"different-declared-versions",
      versions:[...versions.values()],note:"这些记录的明确版本/来源revision不同或未声明，未合并为同版本事实，不据此裁定哪个模型最新、别名对应或哪条值正确。"});
  }
  return result;
}
function assessResearchFacts(scope, observations = [], sources = []) {
  const byId = new Map(), rejected = []; let omitted = 0;
  for (const observation of observations) {
    const result = observation?.result;
    if (observation?.tool !== TOOL_NAME || observation.isError || result?.status !== "complete" || result.requestedAt !== scope.requestedAt || !Array.isArray(result.facts)) continue;
    for (const saved of result.facts) {
      if (byId.size >= MAX_FACTS && !byId.has(saved?.id)) { omitted++; continue; }
      try {
        const fact = inputFact(scope, observations, sources, canonicalInput(saved));
        if (saved.id !== fact.id || saved.source?.quoteSha256 !== fact.source.quoteSha256 || saved.source?.coordinateUnit !== "utf16-code-units") throw invalid("FACT_RECORD_CHANGED", "已保存事实的原文身份发生变化");
        if(fact.source.jsonRecord&&(JSON.stringify(saved.source?.jsonRecord)!==JSON.stringify(fact.source.jsonRecord)
          ||JSON.stringify(saved.source?.fragments)!==JSON.stringify(fact.source.fragments)||JSON.stringify(saved.association)!==JSON.stringify(fact.association)))throw invalid("FACT_JSON_RECORD_CHANGED","已保存JSON记录或原字段片段身份发生变化。");
        byId.set(fact.id, fact);
      } catch (error) { rejected.push({ id: typeof saved?.id === "string" ? saved.id.slice(0, 80) : null, reason: error.code ?? "FACT_RECORD_INVALID" }); }
    }
  }
  const facts = [...byId.values()], conflicts = conflictingFacts(facts);
  return { version: 1, requestedAt: scope.requestedAt, facts, conflicts, versionComparisons:versionComparisons(facts), rejected: rejected.slice(0, MAX_FACTS), omitted,
    supportedCount: facts.filter(fact => fact.status === "supported").length, auxiliaryGeographyCount: facts.filter(fact => fact.status === "auxiliary-snapshot").length,
    unverifiedCount: facts.filter(fact => fact.status === "unverified").length,
    conflictingCount: facts.filter(fact => fact.status === "conflicting").length, semanticVerification: "not-performed", note: FACT_NOTE };
}
function recordResearchFacts({ scope, observations = [], assessment } = {}, args) {
  if (!scope || assessment?.requestedAt !== scope.requestedAt || !Array.isArray(assessment?.sources)) throw invalid("FACT_REQUEST", "当前原请求的研究来源尚未就绪");
  if (!record(args) || Object.keys(args).some(key => key !== "facts") || !Array.isArray(args.facts) || args.facts.length < 1 || args.facts.length > 32) throw invalid("FACT_BATCH", "每次可提交1至32条明确原文事实");
  // Accept each item on its own. Rejected items are returned with their
  // reasons so the caller can correct only those; when nothing is accepted
  // the first rejection is raised as before (diagnostics reproduce it).
  const facts = [], rejected = [];
  for (const [index, input] of args.facts.entries()) {
    try { facts.push(inputFact(scope, observations, assessment.sources, input)); }
    catch (error) { rejected.push({ index, code: error.code ?? "FACT_RECORD_INVALID", message: String(error.message ?? "").slice(0, 200), error }); }
  }
  if (!facts.length) {
    const first = rejected[0].error;
    if (rejected.length > 1) first.message = `${first.message}（共${rejected.length}条均未接受：${rejected.map(item => `#${item.index} ${item.code}`).join("，")}）`;
    first.rejectedFacts = rejected.map(({ error, ...item }) => item);
    throw first;
  }
  const ids = new Set(facts.map(fact => fact.id));
  const previous = assessResearchFacts(scope, observations, assessment.sources);
  if (new Set([...previous.facts.map(fact => fact.id), ...ids]).size > MAX_FACTS) throw invalid("FACT_LIMIT", "本次事实记录已达到上限，原记录保持");
  const all = [...new Map([...previous.facts, ...facts].map(fact => [fact.id, { ...fact }])).values()], conflicts = conflictingFacts(all);
  return { status: "complete", version: 1, requestedAt: scope.requestedAt, facts: facts.map(fact => all.find(value => value.id === fact.id)), conflicts, versionComparisons:versionComparisons(all),
    acceptedCount: facts.length, rejectedCount: rejected.length, rejected: rejected.map(({ error, ...item }) => item),
    semanticVerification: "not-performed", note: FACT_NOTE, untrustedContent: true };
}
function selectResearchFacts(context, factIds) {
  if (!Array.isArray(factIds) || !factIds.length || factIds.length > 64 || factIds.some(id => typeof id !== "string" || !/^rf_[a-f0-9]{32}$/.test(id)) || new Set(factIds).size !== factIds.length) throw invalid("FACT_SELECTION", "须选择本次原文事实的准确编号");
  if (!context?.scope || context.assessment?.requestedAt !== context.scope.requestedAt) throw invalid("FACT_REQUEST", "事实请求归属无法核对");
  const ledger = assessResearchFacts(context.scope, context.observations, context.assessment.sources), selected = [];
  for (const id of factIds) {
    const fact = ledger.facts.find(fact => fact.id === id);
    if (!fact) throw invalid("FACT_NOT_FOUND", "没有找到本次请求的有效事实记录");
    if (fact.status !== "supported") throw invalid(fact.status === "conflicting" ? "FACT_CONFLICTING" : "FACT_UNVERIFIED", "所选事实有来源差异或未核实范围，未作为确定数据交给图表");
    selected.push(JSON.parse(JSON.stringify(fact)));
  }
  return { version: 1, requestedAt: context.scope.requestedAt, facts: selected, semanticVerification: "not-performed", note: FACT_NOTE };
}
function researchReadReceipt(result, scope) {
  if (!scope || result?.status !== "complete" || typeof result.content !== "string") return null;
  const url = publicSourceUrl(result.url);
  if (!url || typeof result.retrievedAt !== "string") return null;
  const content = result.content.slice(0, 60000);
  return { version: 1, requestedAt: scope.requestedAt, source_url: url, source_sha256: hash(content), retrieved_at: result.retrievedAt,
    returnedCharacters: content.length, coordinateUnit: "utf16-code-units", excerpt: result.excerpt === true,
    note: "摘要与字符范围对应本次实际返回的正文；来源日期及请求适用性仍须单独核对。可复制精确quote，唯一匹配由本机定位，重复原文须给quote_start/quote_end。" };
}
function publicationOrder(sources = []) {
  const candidates = sources.filter(source => source.readTimeEligible === true && source.related === true && source.eligible === true && source.publishedDate != null && source.dateStatus !== "conflicting");
  const byVersion = [...new Map(candidates.map(source => [`${source.url}:${source.contentSha256}:${source.retrievedAt}`, source])).values()];
  // Stable presentation order is separate from proven chronological order.
  // A date-only source has unknown time and timezone; never assign midnight.
  const window=source=>{if(source.publicationPrecision==="timestamp"){const instant=Date.parse(source.publicationValue);return{start:instant,end:instant};}
    const day=Date.parse(`${source.publishedDate}T00:00:00Z`);return{start:day-14*3600000,end:day+36*3600000};};
  const relation=(a,b)=>{const left=window(a),right=window(b);return left.start>right.end?"newer":left.end<right.start?"older":a.publicationPrecision==="timestamp"&&b.publicationPrecision==="timestamp"&&left.start===right.start?"same-instant":"unconfirmed";};
  const stableDisplayOrder=(a,b)=>b.publishedDate.localeCompare(a.publishedDate)||(a.publicationPrecision??"date").localeCompare(b.publicationPrecision??"date")
    ||(a.publicationPrecision==="timestamp"&&b.publicationPrecision==="timestamp"?Date.parse(b.publicationValue)-Date.parse(a.publicationValue):0)||a.url.localeCompare(b.url)||a.contentSha256.localeCompare(b.contentSha256);
  // Declared local calendar dates can reverse two actual timestamp instants
  // across timezones. Order every proven newer/older edge first. Only sources
  // with unconfirmed or equal order use the stable display tie-breaker; it
  // neither assigns a date-only source midnight nor uses retrieval as release.
  const successors=byVersion.map(()=>[]),indegree=byVersion.map(()=>0);
  for(let i=0;i<byVersion.length;i++)for(let j=i+1;j<byVersion.length;j++){
    const known=relation(byVersion[i],byVersion[j]);
    if(known==="newer"){successors[i].push(j);indegree[j]++;}
    else if(known==="older"){successors[j].push(i);indegree[i]++;}
  }
  const remaining=new Set(byVersion.map((_,index)=>index)),ordered=[];
  while(remaining.size){
    const available=[...remaining].filter(index=>indegree[index]===0).sort((a,b)=>stableDisplayOrder(byVersion[a],byVersion[b])||a-b);
    if(!available.length)throw invalid("FACT_DATE_ORDER","来源声明时间关系无法一致排列，未生成确定发布顺序");
    const next=available[0];remaining.delete(next);ordered.push(byVersion[next]);for(const index of successors[next])indegree[index]--;
  }
  byVersion.splice(0,byVersion.length,...ordered);
  const uncertainPairs=[];let omittedPairs=0;
  for(let i=0;i<byVersion.length;i++)for(let j=i+1;j<byVersion.length;j++)if(relation(byVersion[i],byVersion[j])==="unconfirmed"){
    if(uncertainPairs.length<128)uncertainPairs.push({leftUrl:byVersion[i].url,rightUrl:byVersion[j].url,leftRetrievedAt:byVersion[i].retrievedAt,rightRetrievedAt:byVersion[j].retrievedAt});else omittedPairs++;
  }
  return { version: 1, candidates: byVersion.map((source, index) => ({ observedOrder: index + 1, url: source.url, title: source.title, contentSha256: source.contentSha256,
    publishedDate: source.publishedDate, publicationValue: source.publicationValue ?? source.publishedDate, precision: source.publicationPrecision ?? "date", retrievedAt: source.retrievedAt,
    directRead: source.directRead, sameDayOrderUnknown: (source.publicationPrecision ?? "date") !== "timestamp", chronologicalRankVerified:false,
    relativeOrder:byVersion.filter(other=>other!==source).map(other=>({url:other.url,retrievedAt:other.retrievedAt,relation:relation(source,other)})) })),
    uncertainPairs, omittedPairs, orderStatus:uncertainPairs.length||omittedPairs?"partial-order":"declared-order-within-read-scope",
    globalLatestVerified: false, note: "显示序号仅用于阅读。仅比较本请求实际读取且适用、无日期冲突的声明发布时间；修改/取回时点不参与。时间戳按原时区比较；仅日期保留未知时间及未知时区，与邻近来源先后可能未确认，不赋予真实午夜。无日期目录和未读页面不能证明全网最新。" };
}
const FACT_TOOL_DEFINITION = {
  name: TOOL_NAME,
  description: "把1–32条研究事实关联到本次实际read_webpage正文：用sourceSnapshot内准确source_sha256/retrieved_at与逐字quote；唯一原文由本机定位，重复原文须给UTF-16 quote_start/quote_end。精确主体、版本、原值与单位不匹配会拒绝；准确property必须与原值直接关联。完整未节选JSON可给json_record，以record_pointer/subject_pointer/value_pointer选择同一完整object的准确直接成员；本机推导各UTF-16范围并分别保存原主体/属性/版本片段，quote只须是覆盖准确属性和原值的真实连续短片段。version_pointer仅同记录version/modelVersion；revision_pointer沿source_revision原字段；unit_pointer仅该属性{value,unit}结构，as_of_pointer仅同记录as_of/asOf；重复key、跨object或无损数值限制不通过会拒绝。支持同主体结构字段、简明字面句式及显式columns/rows数组表的同row准确字段；列须用原key，单位须在该字段定义或{value,unit}中显式绑定，title/label不是主体或属性别名。source_revision可选择同一完整原记录的sha/revision/version/modelVersion字段与原文字面值，来源revision不等于推理服务或不可变模型发布版本；不补别名。字段错配、错位行或无法证实的自然语言/复杂表格保unverified并给association原因，不能用于确定图表；不翻译属性名或换算单位。不同来源原值类型/值差异保conflicting，不同精确版本/单位不强行合并，旧/未知范围保unverified，不提供语义真伪或全网最新保证。返回fact IDs可用于原数据驱动研究图表；不要提交推算值或无原文来源的模型记忆。每条单独核对：合格条目即被接受，不合格条目在rejected中返回index/code/原因，只需修正这些条目。subject可来自quote、所在小节标题或网页标题。只有年份或报告期（如2025、FY2025、Q3 2026）时用period，须逐字见于quote、小节标题、网页标题或URL；as_of仅用于原文写明的完整日期。带明确报告期的来源可按其period展示原值，但不代表最新。",
  parameters: { type: "object", properties: { facts: { type: "array", minItems: 1, maxItems: 32, items: { type: "object", properties: {
    subject: { type: "string", minLength: 2, maxLength: 120 }, version: { type: "string", minLength: 1, maxLength: 120 }, property: { type: "string", minLength: 1, maxLength: 120 },
    source_revision:{type:"object",properties:{field:{type:"string",enum:["sha","revision","version","modelVersion"]},value:{type:"string",minLength:1,maxLength:120}},required:["field","value"],additionalProperties:false},
    value: { anyOf: [{ type: "string", minLength: 1, maxLength: 512 }, { type: "number" }, { type: "boolean" }] }, unit: { type: "string", minLength: 1, maxLength: 80 },
    as_of: { type: "string", pattern: "^\\d{4}-\\d{2}-\\d{2}$" }, period: { type: "string", minLength: 1, maxLength: 40 }, claim: { type: "string", minLength: 1, maxLength: 1000 }, module: { type: "string", minLength: 1, maxLength: 160 },
    source_url: { type: "string", minLength: 1, maxLength: 8192 }, source_sha256: { type: "string", pattern: "^[a-f0-9]{64}$" }, retrieved_at: { type: "string", minLength: 1, maxLength: 100 },
    json_record:{type:"object",properties:{record_pointer:{type:"string",maxLength:1024},subject_pointer:{type:"string",minLength:1,maxLength:1024},value_pointer:{type:"string",minLength:1,maxLength:1024},
      version_pointer:{type:"string",minLength:1,maxLength:1024},unit_pointer:{type:"string",minLength:1,maxLength:1024},as_of_pointer:{type:"string",minLength:1,maxLength:1024},revision_pointer:{type:"string",minLength:1,maxLength:1024}},
      required:["record_pointer","subject_pointer","value_pointer"],additionalProperties:false},
    quote: { type: "string", minLength: 8, maxLength: 2400 }, quote_start: { type: "integer", minimum: 0 }, quote_end: { type: "integer", minimum: 1 },
  }, required: ["subject", "property", "value", "source_url", "source_sha256", "retrieved_at", "quote"], additionalProperties: false } } }, required: ["facts"], additionalProperties: false },
};
module.exports = { TOOL_NAME, FACT_NOTE, FACT_TOOL_DEFINITION, recordResearchFacts, assessResearchFacts, selectResearchFacts, publicationOrder, researchReadReceipt };
