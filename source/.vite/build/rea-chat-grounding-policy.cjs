"use strict";

// The guard follows the user's research request and the kind of actual data
// returned. Search snippets alone cannot ground current product/news claims;
// a price query is grounded by time-stamped quotes, not an unrelated webpage.
const currentRequest = /联网|搜(?:索|一下)|核实|查证|最新|新出|新闻|近期发布|刚(?:刚)?发布|(?:现在|当前|目前|当下).{0,40}(?:AI|人工智能|产业|行业|模型|产品|情况|现状|格局|趋势|进展)|(?:今天|今日|昨日|本周|本月).{0,30}(?:发布|公告|消息|规格|行情|价格)|\b(?:latest|current (?:news|state|landscape|models?|industry|price)|newly released|search the web|verify online|(?:AI|industry) (?:today|now))\b/i;
const publicQuote = quote => typeof quote?.symbol === "string" && Number.isFinite(quote?.price) && quote.price > 0
  && typeof quote.currency === "string" && [quote.quoteTime, quote.snapshotTime, quote.snapshotDate].some(value => typeof value === "string" && value.length > 0);
function researchPolicy(prompt, names, { noWeb = false, now = new Date(), providedResponse = false } = {}) {
  const available = new Set(names);
  const marketQuery = /行情|现价|股价|报价|收盘价|实时价格|持仓.*(?:市值|净值|估值)|(?:市值|净值).*(?:持仓|股数)|\b(?:stock price|quotes?|portfolio value|net asset value)\b/i.test(prompt);
  const year = new Intl.DateTimeFormat("en", { timeZone: "Asia/Shanghai", year: "numeric" }).format(now);
  const currentPanorama = prompt.includes(year) && /(?:AI|人工智能).{0,24}(?:产业|行业|全景|趋势)|\bAI (?:industry|landscape|outlook)\b/i.test(prompt);
  if (noWeb || !currentRequest.test(prompt) && !marketQuery && !currentPanorama) return null;
  const explicitResearch = /联网|上网|核实|查证|\b(?:verify|search the web|browse)\b/i.test(prompt);
  const correctingResponse = providedResponse && /修复|修正|重排|语法|重新生成|\b(?:repair|reformat|regenerate)\b/i.test(prompt);
  const refreshRequested = explicitResearch || /搜索|最新|重新研究|(?:更新|刷新).{0,24}(?:数据|信息|模型|行情|价格)|\b(?:latest|refresh|update (?:data|facts|models))\b/i.test(prompt);
  // Only the caller's persisted feedback snapshot can supply this context.
  // A visual/syntax repair keeps its real dated sources; it must not lose a
  // complete report merely because an unnecessary fresh lookup is blocked.
  if (correctingResponse && !refreshRequested) return null;
  const transformProvided = /(?:总结|概括|改写|翻译|润色|排版|重排|重做.*呈现|整理.*(?:原文|文本|资料))|\b(?:summarize|rewrite|translate|reformat)\b/i.test(prompt);
  // A quote of 'latest' inside supplied prose is not itself an instruction to
  // re-research that prose. Explicit verification still retains its guard.
  if (transformProvided && !explicitResearch) return null;
  if (marketQuery && !/新闻|发布|触屏|触摸|技术规格|\b(?:news|announcement|specification)\b/i.test(prompt)) {
    const portfolio = /持仓|净值|股数|现金余额|\b(?:holdings|portfolio|net asset)\b/i.test(prompt);
    const initialTool = portfolio && available.has("value_portfolio") ? "value_portfolio" : available.has("stock_quotes") ? "stock_quotes" : null;
    return { kind: "market-data", initialTool, followUpTool: initialTool };
  }
  if (available.has("web_search") && available.has("read_webpage")) return { kind: "public-web", initialTool: "web_search", followUpTool: "read_webpage" };
  // Unavailable research tools do not turn a request for current facts into
  // permission to answer without research.
  return { kind: "public-web", initialTool: null, followUpTool: null };
}
function observeResearch(policy, name, result, isError) {
  if (!policy || isError) return null;
  if (policy.kind === "public-web" && name === "read_webpage" && result?.status === "complete" && typeof result.content === "string" && result.content.trim()) return "source-read";
  if (policy.kind === "market-data" && ["stock_quotes", "value_portfolio"].includes(name) && ["complete", "partial"].includes(result?.status)) {
    const quotes = name === "stock_quotes" ? result.quotes ?? [] : (result.positions ?? []).map(position => position.quote).filter(Boolean);
    if (quotes.some(publicQuote)) return result.status === "complete" ? "dated-data" : "partial-dated-data";
  }
  return null;
}
module.exports = { researchPolicy, observeResearch };
