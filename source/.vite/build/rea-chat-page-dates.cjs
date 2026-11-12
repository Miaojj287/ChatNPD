"use strict";

// Source-declared dates stay separate from retrieval time. A script body is
// parsed only as JSON data; related articles never supply this page's date.
const PUBLISHED = new Set(["article:published_time", "datepublished", "date", "dc.date.issued", "dcterms.issued", "parsely-pub-date", "publication_date"]);
const MODIFIED = new Set(["article:modified_time", "og:updated_time", "datemodified", "dc.date.modified", "dcterms.modified", "last-modified"]);
const ARTICLE_TYPES = new Set(["Article", "NewsArticle", "BlogPosting", "TechArticle", "Report", "WebPage"]);
const attr = (tag, name) => new RegExp(`(?:^|\\s)${name}\\s*=\\s*(?:"([^"]*)"|'([^']*)'|([^\\s>]+))`, "i").exec(tag)?.slice(1).find(value => value !== undefined);
const decode = value => value.replace(/&(?:quot|apos|amp);|&#(?:34|39|38);/gi, token => ({ "&quot;": '"', "&apos;": "'", "&amp;": "&", "&#34;": '"', "&#39;": "'", "&#38;": "&" })[token.toLowerCase()]);

function sourceDate(value) {
  if (typeof value !== "string" || value.length > 100) return null;
  const text = value.trim();
  // A year, relative age, HTTP cache date or arbitrary Date.parse input is not
  // a declared publication date. Preserve ISO date precision explicitly.
  const match = /^(\d{4}-\d{2}-\d{2})(?:T\d{2}:\d{2}(?::\d{2}(?:\.\d{1,3})?)?(?:Z|[+-]\d{2}:?\d{2}))?$/.exec(text);
  if (!match) return null;
  const day = new Date(match[1] + "T00:00:00Z");
  if (!Number.isFinite(day.getTime()) || day.toISOString().slice(0, 10) !== match[1]) return null;
  if (text.length > 10 && !Number.isFinite(Date.parse(text))) return null;
  return { value: text, day: match[1], precision: text.length === 10 ? "date" : "timestamp" };
}

// Source timestamps are checked at the actual observation time. A header
// announcing a later same-day publication must not become usable merely
// because assessment was called again after the clock advanced.
function futureSourceDate(value, {today,checkedAt,retrievedAt} = {}) {
  const date=sourceDate(value);if(!date)return false;
  if(date.precision==="date")return typeof today==="string"&&date.day>today;
  const observed=typeof retrievedAt==="string"?Date.parse(retrievedAt):NaN;
  const cutoff=Number.isFinite(checkedAt)&&Number.isFinite(observed)?Math.min(checkedAt,observed):Number.isFinite(checkedAt)?checkedAt:observed;
  return Number.isFinite(cutoff)&&Date.parse(date.value)>cutoff;
}

// The day may agree while two precise assertions give different instants.
// Equivalent timezone spellings do not create an instant conflict; no later
// assertion wins merely because it is later or appears last in the page.
function dateCandidatesConflict(candidates,kind) {
  const dates=(Array.isArray(candidates)?candidates:[]).filter(row=>row?.kind===kind).map(row=>sourceDate(row.value)).filter(Boolean);
  const days=new Set(dates.filter(row=>row.precision==="date").map(row=>row.day)),instants=new Set(dates.filter(row=>row.precision==="timestamp").map(row=>Date.parse(row.value)));
  // Mixed precision does not assign an instant/timezone to a date-only value.
  // The original candidate day set still controls whether a display day exists.
  return days.size>1||instants.size>1;
}

function pageDates(raw, pageUrl) {
  const candidates = [], seen = new Set();
  const counts = { published: { observed: 0, omitted: 0 }, modified: { observed: 0, omitted: 0 } };
  const add = (kind, value, source) => {
    const date = sourceDate(value); if (!date) return;
    const key = `${kind}:${date.value}:${source}`; if (seen.has(key)) return;
    // A retained candidate budget cannot prove later declarations absent.
    // Keep a bounded identity set and report omissions instead of accepting
    // the first twelve metadata values as a complete date observation.
    if (seen.size < 4096) seen.add(key);
    counts[kind].observed++;
    if (candidates.length >= 12) { counts[kind].omitted++; return; }
    candidates.push({ kind, ...date, source });
  };
  const samePage = value => {
    if (value == null) return true;
    if (typeof value === "object") value = value["@id"] ?? value.url;
    if (typeof value !== "string") return false;
    try { const a = new URL(value, pageUrl), b = new URL(pageUrl); a.hash=""; b.hash=""; return a.href === b.href; } catch { return false; }
  };
  for (const match of raw.matchAll(/<meta\b([^>]*)>/gi)) {
    const name = decode(attr(match[1], "property") ?? attr(match[1], "name") ?? attr(match[1], "itemprop") ?? "").toLowerCase();
    const kind = PUBLISHED.has(name) ? "published" : MODIFIED.has(name) ? "modified" : null;
    if (kind) add(kind, decode(attr(match[1], "content") ?? ""), `meta:${name}`);
  }
  let scripts = 0, omittedContainers = 0, unexaminedNodes = 0, unparsedContainers = 0;
  for (const match of raw.matchAll(/<script\b([^>]*)>([\s\S]*?)<\/script\s*>/gi)) {
    if ((attr(match[1], "type") ?? "").toLowerCase() !== "application/ld+json") continue;
    if (++scripts > 16 || match[2].length > 65536) { omittedContainers++; continue; }
    let root; try { root = JSON.parse(match[2]); } catch { unparsedContainers++; continue; }
    // Traverse only top-level arrays and @graph. Nested recommends/citations
    // are not the current article, even when they have a recent date.
    const queue = Array.isArray(root) ? [...root] : [root]; let visited = 0;
    while (queue.length && ++visited <= 256) {
      const node = queue.shift(); if (!node || typeof node !== "object" || Array.isArray(node)) continue;
      if (Array.isArray(node["@graph"])) queue.push(...node["@graph"]);
      const types = Array.isArray(node["@type"]) ? node["@type"] : [node["@type"]];
      if (!types.some(type => ARTICLE_TYPES.has(type)) || !samePage(node.mainEntityOfPage ?? node.url ?? node["@id"])) continue;
      add("published", node.datePublished, "json-ld:datePublished");
      add("modified", node.dateModified, "json-ld:dateModified");
    }
    if (queue.length) unexaminedNodes += queue.length;
  }
  const dates = kind => [...new Set(candidates.filter(row => row.kind === kind).map(row => row.day))];
  const published = dates("published"), modified = dates("modified");
  const incomplete = counts.published.omitted + counts.modified.omitted + omittedContainers + unexaminedNodes + unparsedContainers > 0;
  return {
    publishedDate: !counts.published.omitted && !omittedContainers && !unexaminedNodes && !unparsedContainers && published.length === 1 ? published[0] : null,
    modifiedDate: !counts.modified.omitted && !omittedContainers && !unexaminedNodes && !unparsedContainers && modified.length === 1 ? modified[0] : null,
    dateStatus: dateCandidatesConflict(candidates,"published") || dateCandidatesConflict(candidates,"modified") ? "conflicting" : incomplete ? "incomplete" : candidates.length ? "source-declared" : "not-declared",
    dateCandidates: candidates,
    dateCoverage: { status: incomplete ? "partial" : "complete-within-parser", retained: candidates.length, kinds: counts, omittedContainers, unexaminedNodes, unparsedContainers,
      note: "仅覆盖当前解析器支持的网页日期声明；候选超限不会被当作完整核对。" },
    dateNote: "日期来自当前网页声明，未独立验证；修改日不等于发布日，取回日不等于内容日期。缺失、冲突或候选超限保持未知。",
  };
}

module.exports = { pageDates, sourceDate, futureSourceDate, dateCandidatesConflict };
