"use strict";

// The guard follows the user's research request and the kind of actual data
// returned. Search snippets alone cannot ground current product/news claims;
// a price query is grounded by time-stamped quotes, not an unrelated webpage.
const currentRequest = /联网|搜(?:索|一下)|核实|查证|最新|新出|新闻|近期发布|刚(?:刚)?发布|(?:现在|当前|目前|当下|最近|近期).{0,40}(?:AI|人工智能|产业|行业|模型|产品|情况|现状|格局|趋势|进展)|(?:今天|今日|昨日|本周|本月).{0,30}(?:发布|公告|消息|规格|行情|价格)|\b(?:latest|(?:current|recent) (?:news|state|landscape|models?|industry|price)|newly released|search the web|verify online|(?:AI|industry) (?:today|now))\b/i;
const { createResearchScope, assessResearchEvidence, evidenceAdvice, sourceSelectionGuidance } = require("./rea-chat-research-evidence.cjs");
const { latestIntentText, explicitReadIntent } = require("./rea-chat-research-freshness.cjs");
const { requestedSourceContract } = require("./rea-chat-source-contract.cjs");
const publicQuote = quote => typeof quote?.symbol === "string" && Number.isFinite(quote?.price) && quote.price > 0
  && typeof quote.currency === "string" && [quote.quoteTime, quote.snapshotTime, quote.snapshotDate].some(value => typeof value === "string" && value.length > 0);
function networkDisabledByPrompt(prompt) {
  // A limit on repeating a search still permits the requested first search.
  // Keep explicit no-network and no-more-search instructions authoritative.
  return require("./rea-chat-research-request-intent.cjs").researchRequestIntent(prompt).networkDisabled || /(?:不要|不用|无需|禁止|不必|别|不)(?:再|重新)?(?:联网|上网|搜索|查网页)|\b(?:do not|don't) (?:browse|search the web)\b/i.test(prompt);
}
function toolObservationOnly(prompt) {
  // A transport diagnostic asks what actually returned, not whether a product
  // claim is current. Do not replace that answer with a latest-facts report.
  return /(?:联网|工具|搜索|网页).{0,12}(?:修复验证|验证|测试)|(?:修复验证|测试).{0,12}(?:联网|工具|搜索|网页)/.test(prompt)
    && /(?:只|仅).{0,30}(?:告知|说明|报告).{0,12}是否.{0,35}(?:搜到|读到|返回|正文)/.test(prompt)
    && !/(?:给出|列出|比较|对比|分析|核实).{0,16}(?:参数|规格|价格|性能|配置|最新发布)/.test(prompt);
}
function explicitReadOnlyUrl(prompt) {
  if (!/(?:只|仅)(?:读|读取|查看)|\bonly\s+(?:read|open)\b/i.test(prompt)) return null;
  const candidates=[...prompt.matchAll(/https?:\/\/[^\s<>"'\u3002\uff0c\uff09]+/g)].map(match=>match[0]);
  if(candidates.length!==1)return null;
  try{const url=new URL(candidates[0]);if(url.username||url.password||url.port&&!['80','443'].includes(url.port))return null;url.hash='';return url.href;}catch{return null;}
}
function assertResearchToolScope(policy,name,args) {
  if(policy?.kind!=="public-web")return;
  if(policy.networkDisabled===true&&["web_search","read_webpage"].includes(name))throw Object.assign(Error("本次请求禁止联网，网页工具未执行。"),{code:"RESEARCH_SOURCE_SCOPE"});
  const permitted=policy.explicitReadUrls??(policy.explicitReadUrl?[policy.explicitReadUrl]:null);if(!permitted)return;
  let url;try{url=new URL(args?.url);url.hash='';}catch{}
  if(name==="web_search"||name==="read_webpage"&&!permitted.includes(url?.href))throw Object.assign(Error("本次只读取用户指定的来源；其它搜索或网页未执行。"),{code:"RESEARCH_SOURCE_SCOPE"});
}
function researchPolicy(prompt, names, { noWeb = false, now = new Date(), providedResponse = false, persistedScope = null, legacyFreshness = false } = {}) {
  const available = new Set(names);
  const requestProjection = persistedScope?.intentProjection ? require("./rea-chat-research-request-intent.cjs").preservedRequestIntent(persistedScope.intentProjection, prompt) : persistedScope != null || legacyFreshness ? null : require("./rea-chat-research-request-intent.cjs").researchRequestIntent(prompt);
  const matchPrompt = requestProjection ? requestProjection.matchText + String(prompt ?? "").slice(requestProjection.matchText.length) : String(prompt ?? "");
  const intentText = persistedScope != null || legacyFreshness ? matchPrompt : latestIntentText(matchPrompt);
  const explicitReadRequested = explicitReadIntent(matchPrompt) && requestedSourceContract(prompt).sources.length > 0;
  // A new request uses the narrower ChatGPT-like admission; persisted and
  // resumed research keeps the exact legacy interpretation it started with.
  const legacy = persistedScope != null || legacyFreshness;
  const gate = legacy ? null : require("./rea-chat-research-request-intent.cjs").researchGateSignals(intentText);
  const marketQuery = (legacy ? /行情|现价|股价|报价|收盘价|实时价格|持仓.*(?:市值|净值|估值)|(?:市值|净值).*(?:持仓|股数)|\b(?:stock price|quotes?|portfolio value|net asset value)\b/i
    : /行情|现价|股价|报价(?!单|表|模板|系统|页)|收盘价|实时价格|持仓.*(?:市值|净值|估值)|(?:市值|净值).*(?:持仓|股数)|\b(?:stock price|(?:stock|share|price) quotes?|portfolio value|net asset value)\b/i).test(matchPrompt);
  const year = new Intl.DateTimeFormat("en", { timeZone: "Asia/Shanghai", year: "numeric" }).format(now);
  const currentPanorama = matchPrompt.includes(year) && /(?:AI|人工智能).{0,24}(?:产业|行业|全景|趋势)|\bAI (?:industry|landscape|outlook)\b/i.test(matchPrompt);
  if (!(legacy ? currentRequest.test(intentText) : gate.research) && !marketQuery && !currentPanorama && !explicitReadRequested) return null;
  if (toolObservationOnly(prompt)) return null;
  // Local source/config/attachment work can mention 'current model' without
  // requesting public current facts. Apply this only to a new request: saved
  // research scopes retain their original interpretation and time anchor.
  if (persistedScope == null && !legacyFreshness && !explicitReadRequested && !marketQuery && !currentPanorama
    && require("./rea-chat-local-request-intent.cjs").explicitLocalWorkIntent(intentText)) return null;
  // Negated web phrases ("不联网") are blanked in gate.matchText for new requests.
  const gateText = legacy ? intentText : gate.matchText;
  const explicitResearch = /联网|上网|核实|查证|\b(?:verify|search the web|browse)\b/i.test(gateText);
  const correctingResponse = providedResponse && /修复|修正|重排|语法|重新生成|\b(?:repair|reformat|regenerate)\b/i.test(prompt);
  const refreshRequested = explicitResearch || explicitReadRequested || /搜索|最新|重新研究|(?:更新|刷新).{0,24}(?:数据|信息|模型|行情|价格)|\b(?:latest|refresh|update (?:data|facts|models))\b/i.test(gateText);
  // Only the caller's persisted feedback snapshot can supply this context.
  // A visual/syntax repair keeps its real dated sources; it must not lose a
  // complete report merely because an unnecessary fresh lookup is blocked.
  if (correctingResponse && !refreshRequested) return null;
  const transformProvided = /(?:总结|概括|改写|翻译|润色|排版|重排|重做.*呈现|整理.*(?:原文|文本|资料))|\b(?:summarize|rewrite|translate|reformat)\b/i.test(prompt);
  // A quote of 'latest' inside supplied prose is not itself an instruction to
  // re-research that prose. Explicit verification still retains its guard.
  if (transformProvided && !explicitResearch && !explicitReadRequested) return null;
  if (marketQuery && !/新闻|发布|触屏|触摸|技术规格|\b(?:news|announcement|specification)\b/i.test(prompt)) {
    const portfolio = /持仓|净值|股数|现金余额|\b(?:holdings|portfolio|net asset)\b/i.test(prompt);
    const initialTool = noWeb ? null : portfolio && available.has("value_portfolio") ? "value_portfolio" : available.has("stock_quotes") ? "stock_quotes" : null;
    return { kind: "market-data", initialTool, followUpTool: initialTool };
  }
  const scope = createResearchScope(prompt, { now, persistedScope, legacyFreshness });
  if (noWeb) return { kind: "public-web", initialTool: null, followUpTool: null, scope, observations: [], networkDisabled: true };
  const explicitReadUrl=scope.minimumSources===1?explicitReadOnlyUrl(prompt):null;
  if(explicitReadUrl&&available.has("read_webpage"))return{kind:"public-web",initialTool:"read_webpage",followUpTool:"read_webpage",scope,observations:[],explicitReadUrl};
  const explicitReadUrls=/(?:只|仅)(?:读|读取|查看)|\bonly\s+(?:read|open)\b/i.test(prompt)&&scope.sourceContract.sources.length>1?scope.sourceContract.sources.map(source=>source.url):null;
  if(explicitReadUrls&&available.has("read_webpage"))return{kind:"public-web",initialTool:"read_webpage",followUpTool:"read_webpage",scope,observations:[],explicitReadUrls};
  if (available.has("web_search") && available.has("read_webpage")) return { kind: "public-web", initialTool: "web_search", followUpTool: "read_webpage", scope, observations: [] };
  // Unavailable research tools do not turn a request for current facts into
  // permission to answer without research.
  return { kind: "public-web", initialTool: null, followUpTool: null, scope, observations: [] };
}
function observeResearch(policy, name, result, isError, context = {}) {
  if (!policy) return null;
  if (policy.kind === "public-web" && ["web_search", "read_webpage", "record_research_facts", "native_research_view"].includes(name)) {
    policy.observations ??= [];
    policy.observations.push({ tool: name, result, isError: Boolean(isError), arguments: context.arguments, toolCallId: context.toolCallId ?? null, queriedAt: context.queriedAt ?? result?.retrievedAt ?? null });
    policy.assessment = assessResearchEvidence(policy.scope, policy.observations);
    return policy.assessment.ready ? "scope-source-read" : null;
  }
  if (!isError && policy.kind === "market-data" && ["stock_quotes", "value_portfolio"].includes(name) && ["complete", "partial"].includes(result?.status)) {
    const quotes = name === "stock_quotes" ? result.quotes ?? [] : (result.positions ?? []).map(position => position.quote).filter(Boolean);
    if (quotes.some(publicQuote)) return result.status === "complete" ? "dated-data" : "partial-dated-data";
  }
  return null;
}
function researchAssessment(policy, observations) {
  if (!policy || policy.kind !== "public-web") return null;
  return assessResearchEvidence(policy.scope, observations ?? policy.observations ?? []);
}
function researchSourceGuidance(policy) {
  if (!policy || policy.kind !== "public-web") return null;
  return sourceSelectionGuidance(policy.scope, policy.observations ?? [], researchAssessment(policy));
}
module.exports = { researchPolicy, observeResearch, researchAssessment, evidenceAdvice, researchSourceGuidance, networkDisabledByPrompt,explicitReadOnlyUrl,assertResearchToolScope };
