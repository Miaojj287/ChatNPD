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
function emptySearchFailure(raw, engine) {
  if (engine === "Google" && /<noscript\b[\s\S]*?\/httpservice\/retry\/enablejs[\s\S]*?<\/noscript>/i.test(raw)) {
    return { code: "SEARCH_SCRIPT_REQUIRED", message: "搜索服务返回了需要浏览器脚本的页面，尚未取得搜索结果" };
  }
  if (/action\s*=\s*["'][^"']*(?:\/sorry\/|\/captcha|\/challenge)|<title\b[^>]*>\s*(?:Just a moment|Verify you are human|Security check)/i.test(raw)) {
    return { code: "SEARCH_CHALLENGE", message: "搜索服务返回访问验证页，尚未取得搜索结果" };
  }
  return { code: "SEARCH_EMPTY", message: "公开搜索没有返回可读取结果" };
}
module.exports = { parseBraveSearch, emptySearchFailure };
