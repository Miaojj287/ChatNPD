"use strict";

// Conservative diagnostics for an obviously unrelated index response. These
// string matches are never evidence that a factual claim has been verified.
const COMMON = new Set(("a an and are as at be been by can could for from has have how i in is it its may of on or our that the their these this to was were what when where which who will with would you your "
  + "site www com net org html http https official website homepage newsroom news announced announcement announces announce released release launches launched launch latest new today recent current currently "
  + "january february march april june july august september october november december jan feb mar apr jun jul aug sep sept oct nov dec month months year years").split(/\s+/));
const COMMON_ZH = new Set("请 帮我 帮忙 一下 查询 查找 搜索 联网 上网 核实 查证 最新 最近 近期 当前 现在 目前 当下 今日 今天 昨天 昨日 本周 本月 发布 新出 官方 官网 网页 网站 信息 资料 关于 的 和 与 及 或 等 一个 一些 进行 研究 分析 对比 比较 整理 介绍 展示 输出 报告 完整 模块 页面 内容 使用 需要 要求".split(" "));
const TOPIC_ALIASES = { 模型: ["model", "models"], 人工智能: ["ai", "artificial intelligence"], 价格: ["price", "prices", "pricing"], 基准: ["benchmark", "benchmarks"], 推理: ["reasoning", "inference"], 上下文: ["context"], 视频: ["video", "videos"] };

function queryTerms(query) {
  const withoutSites = String(query ?? "").replace(/(?:^|\s)site[:.][^\s]+/gi, " ").replace(/\b(?:[a-z0-9-]+\.)+[a-z]{2,63}\b/gi, " ");
  // Keep model/version tokens intact: gpt-6 is not a match for gpt-5.2.
  const terms = (withoutSites.match(/[a-z][a-z0-9]*(?:[._-][a-z0-9]+)*/gi) ?? []).map(term => term.toLowerCase()).filter(term => !COMMON.has(term));
  if (typeof Intl.Segmenter === "function") {
    const segments = new Intl.Segmenter("zh", { granularity: "word" }).segment(withoutSites);
    for (const { segment, isWordLike } of segments) if (isWordLike && /[\u3400-\u9fff]/u.test(segment) && segment.length >= 2 && !COMMON_ZH.has(segment)) terms.push(segment);
  } else for (const segment of withoutSites.match(/[\u3400-\u9fff]{2,8}/gu) ?? []) if (!COMMON_ZH.has(segment)) terms.push(segment);
  return [...new Set(terms)].slice(0, 64);
}
function termMatches(term, body) {
  const text = String(body ?? "").toLowerCase();
  const values = [term, ...(TOPIC_ALIASES[term] ?? [])];
  return values.some(value => /[\u3400-\u9fff]/u.test(value) ? text.includes(value)
    : new RegExp(`(?:^|[^a-z0-9])${value.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")}(?:$|${/[._-]\d/.test(value) ? "[^a-z0-9._-]" : "[^a-z0-9]"})`, "i").test(text));
}

function searchRelevance(query, results) {
  // 实际模型曾用 site.openai.com，索引把它当成 site 一词并返回 Google Sites。
  // 两种站点写法均保域约束，不把脱题索引当成模型发布证据。
  const sites = [...query.matchAll(/(?:^|\s)site[:.]([a-z0-9](?:[a-z0-9.-]*[a-z0-9])?\.[a-z]{2,63})(?:\/[^\s]*)?/gi)].map(match => match[1].toLowerCase());
  const terms = queryTerms(query);
  const assessKeywords = terms.length >= 2;
  const matches = (results ?? []).map((result, index) => {
    let host = ""; try { host = new URL(result.url).hostname.toLowerCase(); } catch {}
    const body = `${result.title ?? ""} ${result.url ?? ""} ${result.snippet ?? ""}`.toLowerCase();
    return { index, url: result.url, matchedTerms: terms.filter(term => termMatches(term, body)),
      siteMatched: sites.length ? sites.some(site => host === site || host.endsWith(`.${site}`)) : null };
  });
  const eligible = sites.length ? matches.filter(match => match.siteMatched) : matches;
  const reason = sites.length && !eligible.length ? "site_constraint_not_matched"
    : assessKeywords && eligible.length > 0 && eligible.every(match => match.matchedTerms.length < (terms.length >= 3 ? 2 : 1)) ? "query_terms_not_matched" : null;
  return { assessment: reason ? "weak" : !sites.length && !assessKeywords ? "unassessed" : "not_rejected",
    reject: reason != null, reason, sites, queryTerms: terms, keywordAssessment: assessKeywords ? "assessed" : "unassessed", matches,
    scopeNote: "仅检查搜索索引与明确查询词或域约束是否明显脱题；未评估不等于相关，词匹配不等于内容已核实。" };
}

module.exports = { searchRelevance, queryTerms, termMatches };
