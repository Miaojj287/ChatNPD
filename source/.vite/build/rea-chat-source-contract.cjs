"use strict";
// Exact public source identity. Query strings are data/version selectors;
// fragments select page locations and are retained separately from transport.
function sourceUrl(value) {
  try {
    if (typeof value !== "string" || value.length > 8192) return null;
    const url = new URL(value), host = url.hostname.toLowerCase();
    if (!["http:", "https:"].includes(url.protocol) || url.username || url.password || host === "localhost" || host.endsWith(".localhost") || host.endsWith(".local") || host.endsWith(".internal")
      || /^(?:0\.|127\.|10\.|192\.168\.|169\.254\.|172\.(?:1[6-9]|2\d|3[01])\.)/.test(host) || ["[::]", "[::1]"].includes(host) || /^\[(?:fc|fd|fe80)/i.test(host)
      || [...url.searchParams.keys()].some(key => /^(?:access[_-]?token|api[_-]?key|token|secret|password|signature|sig|authorization)$/i.test(key))) return null;
    const originalUrl = url.href; url.hash = "";
    return { url: url.href, originalUrl };
  } catch { return null; }
}
function requestedSourceContract(prompt) {
  const matches = [...String(prompt ?? "").slice(0, 30000).matchAll(/https?:\/\/[^\s<>"'\u3002\uff0c\uff09]+/g)];
  const sources = new Map(); let omitted = 0;
  for (const match of matches) {
    const source = sourceUrl(match[0]); if (!source || sources.has(source.url)) continue;
    if (sources.size >= 16) { omitted++; continue; }
    sources.set(source.url, { ...source, promptStart: match.index, promptEnd: match.index + match[0].length });
  }
  return { version: 1, sources: [...sources.values()], omitted, coverage: omitted ? "partial" : "complete-within-parser",
    note: "仅记录原请求中的明确公开URL；查询参数和原片段保留，不建立官方身份、全网范围或语义来源别名。" };
}
function sourceIdentity(value) { return sourceUrl(typeof value === "string" ? value : value?.href)?.url ?? null; }
function declaredModelSourceIdentity(result, requestedUrl) {
  if (result?.contentFormat !== "json" || typeof result.content !== "string" || result.content.length > 60000) return null;
  const target=sourceUrl(requestedUrl);if(!target)return null;
  let row;try{row=JSON.parse(result.content);}catch{return null;}
  if(!row||typeof row!=="object"||Array.isArray(row)||typeof row.id!=="string"||row.id.length<2||row.id.length>120)return null;
  const path=new URL(target.url).pathname,marker="/api/models/",index=path.indexOf(marker);if(index<0)return null;
  let selected;try{selected=decodeURIComponent(path.slice(index+marker.length));}catch{return null;}
  if(selected!==row.id)return null;
  return {field:"id",value:row.id,kind:"explicit-request-source-record-id",semanticVerification:"not-performed",
    note:"仅原请求model路径与所读JSON记录id逐字相符；不证明官方身份、服务别名或发布版本。"};
}
function sourceCoverage(contract, sources) {
  const required = contract?.sources ?? [], missing = [], read = [];
  for (const source of required) {
    const matches = sources.filter(item => item.eligible === true && (item.requestedUrl === source.url || item.url === source.url));
    if (!matches.length) missing.push(source.url);
    else read.push({ requestedUrl: source.url, reads: matches.map(item => ({ url: item.url, retrievedAt: item.retrievedAt, contentSha256: item.contentSha256, toolCallId: item.toolCallId ?? null })) });
  }
  return { version: 1, requiredCount: required.length, readCount: read.length, missing, read,
    complete: missing.length === 0 && !(contract?.omitted > 0), omitted: contract?.omitted ?? 0 };
}
module.exports = { sourceUrl, sourceIdentity, requestedSourceContract, sourceCoverage, declaredModelSourceIdentity };
