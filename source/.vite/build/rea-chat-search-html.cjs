"use strict";

// Parse only public web result containers returned by Brave's HTML search.
// No page scripts, account cookies or site instructions are executed.
function parseBraveSearch(raw, maximum, { plainHtml, webUrl }) {
  const html = raw.replace(/<(script|style|template)\b[^>]*>[\s\S]*?<\/\1\s*>/gi, "");
  const attribute = (source, name) => {
    const match = new RegExp(`\\b${name}\\s*=\\s*(?:"([^"]*)"|'([^']*)'|([^\\s>]+))`, "i").exec(source);
    return match?.[1] ?? match?.[2] ?? match?.[3] ?? null;
  };
  const containers = [...html.matchAll(/<div\b([^>]*)>/gi)].filter(match =>
    (attribute(match[1], "class") ?? "").split(/\s+/).includes("snippet") && attribute(match[1], "data-type") != null);
  const results = [], seen = new Set();
  for (const [index, container] of containers.entries()) {
    if (attribute(container[1], "data-type") !== "web") continue;
    const body = html.slice(container.index + container[0].length, containers[index + 1]?.index ?? html.length);
    const anchors = [...body.matchAll(/<a\b([^>]*)>([\s\S]*?)<\/a\s*>/gi)];
    let link = null, title = null;
    for (const anchor of anchors) {
      const heading = [...anchor[2].matchAll(/<div\b([^>]*)>([\s\S]*?)<\/div\s*>/gi)].find(match =>
        (attribute(match[1], "class") ?? "").split(/\s+/).includes("search-snippet-title"));
      if (!heading) continue;
      try { link = webUrl(plainHtml(attribute(anchor[1], "href") ?? "")).href; } catch { continue; }
      if (new URL(link).hostname === "search.brave.com") { link = null; continue; }
      title = plainHtml(heading[2]).slice(0, 220);
      if (title) break;
    }
    if (!link || !title || seen.has(link)) continue;
    const snippetStart = [...body.matchAll(/<div\b([^>]*)>/gi)].find(match =>
      (attribute(match[1], "class") ?? "").split(/\s+/).includes("generic-snippet"));
    const snippetBody = snippetStart ? body.slice(snippetStart.index + snippetStart[0].length) : "";
    const snippet = [...snippetBody.matchAll(/<div\b([^>]*)>([\s\S]*?)<\/div\s*>/gi)].find(match =>
      (attribute(match[1], "class") ?? "").split(/\s+/).includes("content"));
    seen.add(link);
    results.push({ title, url: link, snippet: snippet ? plainHtml(snippet[2]).slice(0, 1400) : "", publicationDate: null });
    if (results.length >= maximum) break;
  }
  return results;
}
// Parse Bing's HTML result page: top-level <li class="b_algo"> containers with
// an <h2><a href> title and the caption paragraph. Bing wraps targets in
// /ck/a?…&u=a1<base64url>; decode that to the real public URL. No scripts,
// cookies or page instructions are executed.
function parseBingSearchHtml(raw, maximum, { plainHtml, webUrl }) {
  const html = raw.replace(/<(script|style|template)\b[^>]*>[\s\S]*?<\/\1\s*>/gi, "");
  const results = [], seen = new Set();
  const decodeTarget = href => {
    let url; try { url = new URL(href, "https://www.bing.com"); } catch { return null; }
    if (url.hostname === "www.bing.com" && url.pathname === "/ck/a") {
      const packed = url.searchParams.get("u") ?? "";
      if (!packed.startsWith("a1")) return null;
      try { return Buffer.from(packed.slice(2).replace(/-/g, "+").replace(/_/g, "/"), "base64").toString("utf8"); } catch { return null; }
    }
    return url.href;
  };
  for (const match of html.matchAll(/<li\b[^>]*class=["'][^"']*\bb_algo\b[^"']*["'][^>]*>([\s\S]*?)<\/li>/gi)) {
    const body = match[1];
    const heading = /<h2\b[^>]*>\s*<a\b([^>]*)>([\s\S]*?)<\/a>/i.exec(body);
    if (!heading) continue;
    const href = /\bhref=["']([^"']+)["']/i.exec(heading[1]);
    const target = href ? decodeTarget(plainHtml(href[1])) : null;
    let link; try { link = webUrl(target ?? "").href; } catch { continue; }
    const hostname = new URL(link).hostname;
    if (/(?:^|\.)bing\.com$/i.test(hostname) || seen.has(link)) continue;
    const title = plainHtml(heading[2]).slice(0, 220);
    if (!title) continue;
    const caption = /<div\b[^>]*class=["'][^"']*\bb_caption\b[^"']*["'][^>]*>([\s\S]*?)<\/div>/i.exec(body);
    const paragraph = caption ? /<p\b[^>]*>([\s\S]*?)<\/p>/i.exec(caption[1]) : /<p\b[^>]*>([\s\S]*?)<\/p>/i.exec(body);
    const snippet = paragraph ? plainHtml(paragraph[1]).replace(/^\s*(?:\d+\s*(?:days?|hours?|weeks?|months?)\s*ago|[A-Z][a-z]{2}\s\d{1,2},\s\d{4}|\d{4}年\d{1,2}月\d{1,2}日)\s*·\s*/u, "").slice(0, 1400) : "";
    seen.add(link);
    results.push({ title, url: link, snippet, publicationDate: null });
    if (results.length >= maximum) break;
  }
  return results;
}
// Parse DuckDuckGo's script-free "lite" result page: result-link anchors whose
// href is a //duckduckgo.com/l/?uddg=<encoded target> redirect, followed by a
// result-snippet cell. Ad rows (y.js) are skipped. No scripts or cookies.
function parseDuckDuckGoLite(raw, maximum, { plainHtml, webUrl }) {
  const html = raw.replace(/<(script|style|template)\b[^>]*>[\s\S]*?<\/\1\s*>/gi, "");
  const results = [], seen = new Set();
  const decodeTarget = href => {
    let url; try { url = new URL(href.startsWith("//") ? "https:" + href : href, "https://lite.duckduckgo.com"); } catch { return null; }
    if (/(?:^|\.)duckduckgo\.com$/i.test(url.hostname) && url.pathname === "/l/") { const target = url.searchParams.get("uddg"); return target ? target : null; }
    return url.href;
  };
  for (const match of html.matchAll(/<a\b([^>]*class=["']result-link["'][^>]*)>([\s\S]*?)<\/a>/gi)) {
    const href = /\bhref=["']([^"']+)["']/i.exec(match[1]);
    const target = href ? decodeTarget(plainHtml(href[1])) : null;
    let link; try { link = webUrl(target ?? "").href; } catch { continue; }
    const hostname = new URL(link).hostname;
    if (/(?:^|\.)duckduckgo\.com$/i.test(hostname) || /(?:^|\.)bing\.com$/i.test(hostname) || seen.has(link)) continue;
    const title = plainHtml(match[2]).slice(0, 220);
    if (!title) continue;
    const tail = html.slice(match.index + match[0].length, match.index + match[0].length + 4000);
    const snippet = /<td\b[^>]*class=["']result-snippet["'][^>]*>([\s\S]*?)<\/td>/i.exec(tail);
    seen.add(link);
    results.push({ title, url: link, snippet: snippet ? plainHtml(snippet[1]).slice(0, 1400) : "", publicationDate: null });
    if (results.length >= maximum) break;
  }
  return results;
}
function emptySearchFailure(raw, engine) {
  if (engine === "Google" && /<noscript\b[\s\S]*?\/httpservice\/retry\/enablejs[\s\S]*?<\/noscript>/i.test(raw)) {
    return { code: "SEARCH_SCRIPT_REQUIRED", message: "搜索服务返回了需要浏览器脚本的页面，尚未取得搜索结果" };
  }
  if (/action\s*=\s*["'][^"']*(?:\/sorry\/|\/captcha|\/challenge)|<title\b[^>]*>\s*(?:Just a moment|Verify you are human|Security check)|anomaly-modal|class=["'][^"']*\bchallenge\b/i.test(raw)) {
    return { code: "SEARCH_CHALLENGE", message: "搜索服务返回访问验证页，尚未取得搜索结果" };
  }
  // Keep the page title so a parser/markup change is diagnosable from the saved attempt.
  const title = /<title\b[^>]*>([\s\S]{0,200}?)<\/title>/i.exec(raw)?.[1]?.replace(/\s+/g, " ").trim();
  return { code: "SEARCH_EMPTY", message: "公开搜索没有返回可读取结果" + (title ? `（页面标题：${title.slice(0, 80)}）` : "") };
}
module.exports = { parseBraveSearch, parseBingSearchHtml, parseDuckDuckGoLite, emptySearchFailure };
