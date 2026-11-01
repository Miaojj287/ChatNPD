"use strict";

// Conservative diagnostics for an obviously unrelated index response. These
// string matches are never evidence that a factual claim has been verified.
const COMMON = new Set(("a an and are as at be been by can could for from has have how i in is it its may of on or our that the their these this to was were what when where which who will with would you your "
  + "site www com net org html http https official website homepage newsroom news announced announcement announces announce released release launches launched launch latest new today recent current currently "
  + "january february march april june july august september october november december jan feb mar apr jun jul aug sep sept oct nov dec month months year years").split(/\s+/));

function searchRelevance(query, results) {
  // 实际模型曾用 site.openai.com，索引把它当成 site 一词并返回 Google Sites。
  // 两种站点写法均保域约束，不把脱题索引当成模型发布证据。
  const sites = [...query.matchAll(/(?:^|\s)site[:.]([a-z0-9](?:[a-z0-9.-]*[a-z0-9])?\.[a-z]{2,63})(?:\/[^\s]*)?/gi)].map(match => match[1].toLowerCase());
  const withoutSites = query.replace(/(?:^|\s)site[:.][^\s]+/gi, " ").replace(/\b(?:[a-z0-9-]+\.)+[a-z]{2,63}\b/gi, " ");
  const plainEnglish = !/[^\x00-\x7f]/.test(withoutSites);
  const terms = [...new Set((withoutSites.match(/[a-z][a-z0-9]{1,63}/gi) ?? []).map(term => term.toLowerCase()).filter(term => !COMMON.has(term)))];
  const assessKeywords = plainEnglish && terms.length >= 3;
  const matches = (results ?? []).map((result, index) => {
    let host = ""; try { host = new URL(result.url).hostname.toLowerCase(); } catch {}
    const body = `${result.title ?? ""} ${result.url ?? ""} ${result.snippet ?? ""}`.toLowerCase();
    const words = new Set(body.match(/[a-z][a-z0-9]{1,63}/g) ?? []);
    return { index, url: result.url, matchedTerms: terms.filter(term => words.has(term)),
      siteMatched: sites.length ? sites.some(site => host === site || host.endsWith(`.${site}`)) : null };
  });
  const eligible = sites.length ? matches.filter(match => match.siteMatched) : matches;
  const reason = sites.length && !eligible.length ? "site_constraint_not_matched"
    : assessKeywords && eligible.length > 0 && eligible.every(match => match.matchedTerms.length <= 1) ? "query_terms_not_matched" : null;
  return { assessment: reason ? "weak" : !sites.length && !assessKeywords ? "unassessed" : "not_rejected",
    reject: reason != null, reason, sites, queryTerms: terms, keywordAssessment: assessKeywords ? "assessed" : "unassessed", matches,
    scopeNote: "仅检查搜索索引与明确查询词或域约束是否明显脱题；未评估不等于相关，词匹配不等于内容已核实。" };
}

module.exports = { searchRelevance };
