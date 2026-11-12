// Public source metadata is local to this Chat and bounded to messages before
// the current reply. No source number or text position is inferred here.
import { collectLocalChatSources } from "./rea-chat-source-records.js";
import { collectChatContextSources } from "./rea-chat-context-sources.js";
const LIMIT = 256;
const record = value => value !== null && typeof value === "object" && !Array.isArray(value);
const list = value => Array.isArray(value) ? value : [];
function publicUrl(value) {
  if (typeof value !== "string" || value.length > 4096) return null;
  try {
    const url = new URL(value), host = url.hostname.toLowerCase();
    if (!["https:", "http:"].includes(url.protocol) || url.username || url.password || host === "localhost" || host.endsWith(".localhost") || host.endsWith(".local") || host.endsWith(".internal")
      || /^(?:127\.|0\.|10\.|192\.168\.|169\.254\.|172\.(?:1[6-9]|2\d|3[01])\.)/.test(host) || ["[::]", "[::1]"].includes(host)
      || [...url.searchParams.keys()].some(key => /^(?:access_token|api_key|apikey|token|signature|sig|secret)$/i.test(key))) return null;
    return url.href;
  } catch { return null; }
}
const bounded = (value, max = 1024) => typeof value === "string" ? value.slice(0, max) : "";
function timeLabel(value) {
  if (typeof value !== "string" || !/^\d{4}-\d{2}-\d{2}T/.test(value)) return "";
  const date = new Date(value); if (!Number.isFinite(date.getTime())) return "";
  return new Intl.DateTimeFormat("zh-CN", { timeZone: "Asia/Shanghai", dateStyle: "short", timeStyle: "short" }).format(date);
}
function normalizeSource(raw, context = {}) {
  if (!record(raw)) return null;
  const url = publicUrl(raw.url); if (!url) return null;
  const title = bounded(raw.title), label = bounded(raw.attribution ?? raw.label, 220) || new URL(url).hostname.replace(/^www\./, "");
  const evidence = bounded(raw.evidence ?? raw.source ?? context.evidence, 80);
  const observation = raw.retrievedAt ?? context.retrievedAt;
  const queriedAt = context.queriedAt;
  const retrieval = timeLabel(observation), query = !retrieval ? timeLabel(queriedAt) : "";
  const notes = [context.prior ? "此前查询资料" : "", evidence === "search-result" ? "搜索摘要，正文未由本记录确认" : evidence === "page-read" ? "已读取网页正文" : evidence === "provider" ? "服务返回的引用" : "",
    retrieval ? `读取时间 ${retrieval}` : query ? `查询时间 ${query}` : ""].filter(Boolean);
  // Like the original source rows, show the page's own snippet; evidence and
  // retrieval time stay on the source record, not in the visible text.
  const snippet = bounded(raw.snippet, 1400) || (context.prior ? notes[0] : "");
  const source = { kind: "primary", label, title: title || label, url, ...(snippet ? { snippet } : {}), evidence, prior: context.prior === true,
    ...(typeof observation === "string" ? { retrievedAt: observation } : {}), ...(context.messageId ? { sourceMessageId: context.messageId } : {}) };
  // Only an explicitly supplied epoch-second publication time is a pubDate.
  if (Number.isFinite(raw.pub_date) && Number.isFinite(new Date(raw.pub_date * 1000).getTime())) source.pubDate = raw.pub_date;
  return source;
}

export function collectChatCitationSources(message, sourceContext = []) {
  const found = new Map();
  function add(raw, meta) {
    const source = normalizeSource(raw, meta); if (!source) return;
    const previous = found.get(source.url);
    const better = !previous || previous.prior && !source.prior || previous.evidence !== "page-read" && source.evidence === "page-read"
      || previous.prior && source.prior && source.evidence === "page-read" && previous.sourceMessageId !== source.sourceMessageId;
    if (better && (previous || found.size < LIMIT)) found.set(source.url, source);
  }
  function collect(value, prior) {
    if (!record(value)) return;
    const meta = { prior, messageId: value.messageId ?? value.id };
    // Saved tool observations are authoritative for their original source and
    // timestamps. Failed results do not add purported source observations.
    for (const entry of list(value.research).slice(0, 128)) {
      const result = entry?.result;
      if (!record(result) || !["complete", "partial"].includes(result.status)) continue;
      const evidence = entry.tool === "read_webpage" ? "page-read" : entry.tool === "web_search" ? "search-result" : "tool-result";
      for (const raw of list(result.sources).slice(0, 128)) add(raw, { ...meta, evidence, retrievedAt: result.retrievedAt, queriedAt: entry.queriedAt });
    }
    for (const raw of list(value.sources ?? value.activity?.sources).slice(0, 128)) add(raw, meta);
    for (const raw of list(value.citations).slice(0, 128)) add(raw, { ...meta, evidence: "provider" });
  }
  // Caller supplies only the current Chat's preceding message contexts. No
  // global source cache, later message or other thread is consulted.
  for (const context of list(sourceContext).slice(-64)) collect(context, true);
  collect(message, false);
  return found;
}

/** A Sources panel includes the saved search/read records and explicit source
 * references, including supporting sites. Text URLs are not inferred as cited. */
export function collectChatPanelSources(message, sourceContext = [], originalNormalizers = {}) {
  const found = collectChatCitationSources(message, sourceContext);
  function collectReferences(value, prior) {
    if (!record(value)) return;
    for (const entry of snapshotChatReferenceSources(value).sources) {
        const source = entry.source;
        const next = { ...source, prior, sourceMessageId: entry.sourceMessageId,
          localMessageId: entry.localMessageId, referenceIndex: entry.referenceIndex, sourceReferenceType: entry.sourceReferenceType,
          ...(prior ? { snippet: ["此前查询资料", source.snippet].filter(Boolean).join("。 ") } : {}) };
        const previous = found.get(next.url);
        if ((!previous || previous.prior && !prior) && (previous || found.size < LIMIT)) found.set(next.url, next);
    }
  }
  for (const context of list(sourceContext).slice(-64)) collectReferences(context, true);
  collectReferences(message, false);
  for (const source of collectLocalChatSources(message, sourceContext)) if (found.size < LIMIT) found.set(source.key, source);
  for (const source of collectChatContextSources(message, sourceContext, originalNormalizers)) if (found.size < LIMIT) found.set(source.key, source);
  return [...found.values()];
}

/** Keep only bounded public source observations in preceding-reply contexts.
 * Programs, widget state and private endpoints are not copied into this view. */
export function snapshotChatReferenceSources(value) {
  if (value?.referenceSources?.version === 1 && Array.isArray(value.referenceSources.sources)) return value.referenceSources;
  const sources = [], seen = new Set(); let bytes = 0, omittedSources = 0;
  const metadata = value?.dynamicContent ?? value ?? {};
  const references = list(metadata.contentReferences ?? metadata.content_references).slice(0, 64);
  for (const [referenceIndex, reference] of references.entries()) {
    for (const raw of [reference, ...list(reference?.source_content_references).slice(0,128)]) {
      for (const presentation of sourceFromReference(raw)) for (const source of presentation.sources) {
        const origin = raw.source_message_id ?? reference?.source_message_id ?? value?.messageId ?? value?.id;
        const entry = { source, referenceIndex, sourceReferenceType: raw.type,
          localMessageId: value?.messageId ?? value?.id,
          ...(typeof origin === "string" && origin.length <= 512 && !origin.includes("\0") ? { sourceMessageId: origin } : {}) };
        const key = JSON.stringify([referenceIndex, source.url, entry.sourceMessageId]);
        if (seen.has(key)) continue; seen.add(key);
        const size = new TextEncoder().encode(JSON.stringify(entry)).byteLength;
        if (sources.length >= LIMIT || bytes + size > 262144) { omittedSources++; continue; }
        bytes += size; sources.push(entry);
      }
    }
  }
  return { version: 1, sources, omittedSources };
}

function sourceFromReference(reference) {
  if (!record(reference) || reference.style === "hidden" || ["loading", "error"].includes(reference.status)) return [];
  if (reference.category?.toLowerCase() === "memory" || reference.attribution?.toLowerCase() === "past chat" || reference.type === "conversation_context_citation") return [];
  const raw = reference.type === "url" ? [reference.item] : ["webpage", "webpage_extended"].includes(reference.type) ? [reference]
    : ["grouped_webpages", "grouped_webpages_v2", "grouped_webpages_model_predicted_fallback"].includes(reference.type) ? list(reference.items).length ? list(reference.items) : list(reference.fallback_items) : [];
  return raw.flatMap(item => {
    const source = normalizeSource(item, { evidence: "provider" }); if (!source) return [];
    const supporting = list(item.supporting_websites).slice(0, 30).map(raw => normalizeSource(raw, { evidence: "provider" })).filter(Boolean).map(item => ({ ...item, kind: "supporting" }));
    return [{ attributes: { label: source.label, title: source.title, url: source.url, ...(supporting.length ? { supporting_count: String(supporting.length) } : {}) }, sources: [source, ...supporting] }];
  });
}

function originalCitationRange(citation, parts, text, message) {
  if (!record(citation) || ![citation.roundIndex, citation.outputIndex, citation.contentIndex, citation.startIndex, citation.endIndex].every(Number.isSafeInteger)
    || citation.roundIndex < 0 || citation.outputIndex < 0 || citation.contentIndex < 0 || citation.startIndex < 0 || citation.endIndex <= citation.startIndex) return null;
  const matches = list(parts).filter(part => part.roundIndex === citation.roundIndex && part.outputIndex === citation.outputIndex && part.contentIndex === citation.contentIndex
    && (citation.itemId == null || part.itemId === citation.itemId));
  if (matches.length !== 1 || typeof matches[0].text !== "string") return null;
  const part = matches[0];
  if ((part.phase ?? citation.phase) === "commentary") return null;
  const source = part.text, finalCarrier = message.dynamicContent?.nativeOutputSource?.text ?? message.text;
  if (typeof finalCarrier !== "string" || !source || !finalCarrier.includes(source) || citation.endIndex > source.length) return null;
  const points = Array.from(source), { startIndex: start, endIndex: end } = citation;
  // Unknown provider units are acceptable only where both interpretations
  // agree on the actual coordinate, not just a coincidentally repeated value.
  if (source.slice(0, start) !== points.slice(0, start).join("") || source.slice(0, end) !== points.slice(0, end).join("")) return null;
  const matched = source.slice(start, end);
  if (/^\uE200cite(?:\uE202[^\uE200\uE201]+)+\uE201$/u.test(matched)) {
    const index = text.indexOf(matched);
    if (index >= 0 && text.indexOf(matched, index + matched.length) < 0) return { kind: "marker", matched };
    return null;
  }
  // Native-fence projection can change text offsets. Plain ranges therefore
  // require the entire original part to survive verbatim in visible Markdown.
  const index = text.indexOf(source);
  if (index < 0 || text.indexOf(source, index + source.length) >= 0) return null;
  return { kind: "plain", start: index + start, end: index + end, matched };
}

function plainMarkdownRanges(text, lexMarkdown) {
  if (typeof lexMarkdown !== "function") return [];
  let tokens; try { tokens = lexMarkdown(text); } catch { return []; }
  if (!Array.isArray(tokens) || tokens.map(token => token.raw ?? "").join("") !== text) return [];
  const ranges = []; let cursor = 0;
  for (const block of tokens) {
    const raw = block.raw ?? "", blockStart = cursor; cursor += raw.length;
    if (!["paragraph", "heading"].includes(block.type) || !Array.isArray(block.tokens)) continue;
    const inline = block.tokens.map(token => token.raw ?? "").join(""), start = raw.indexOf(inline);
    if (!inline || start < 0 || raw.indexOf(inline, start + inline.length) >= 0) continue;
    let point = blockStart + start;
    for (const token of block.tokens) {
      const raw = token.raw ?? "";
      if (token.type === "text" && !token.tokens && raw === token.text) ranges.push({ start: point, end: point + raw.length });
      point += raw.length;
    }
  }
  return ranges;
}

export function prepareChatCitationReferences({ message, text, rawReferences = [], lexMarkdown, referenceMarker }) {
  const raw = [...list(rawReferences)], byIndex = new Map(), groups = new Map();
  raw.forEach((ref, index) => { const presentations = sourceFromReference(ref); if (presentations.length) byIndex.set(index, presentations); });
  let plainRanges;
  for (const citation of list(message?.citations).slice(0, 256)) {
    const source = normalizeSource(citation, { evidence: "provider" }); if (!source) continue;
    const range = originalCitationRange(citation, message.citationParts, text, message);
    if (!range) continue;
    if (range.kind === "plain") {
      if (typeof referenceMarker !== "function") continue;
      plainRanges ??= plainMarkdownRanges(text, lexMarkdown);
      // No insertion into a link, code fence, inline code, escape, emphasis
      // delimiter or directive. Only a verified plain-text span can be bound.
      if (!plainRanges.some(span => range.start >= span.start && range.end <= span.end)) continue;
    }
    const key = range.kind === "marker" ? `marker:${range.matched}` : `plain:${range.end}`;
    let group = groups.get(key); if (!group) { group = { range, sources: new Map() }; groups.set(key, group); }
    group.sources.set(source.url, source);
  }
  const insertions = [], inlineIndexes = new Set();
  for (const { range, sources: values } of groups.values()) {
    // Internal indexes belong to actual reference metadata, not fabricated
    // provider search identifiers. Source counts derive only from this range.
    const sources = [...values.values()], index = raw.length;
    raw.push({ type: "grouped_webpages", ...(range.kind === "marker" ? { matched_text: range.matched } : {}),
      items: sources.map(source => ({ url: source.url, title: source.title, attribution: source.label })) });
    byIndex.set(index, [{ attributes: { label: sources[0].label, title: sources[0].title, url: sources[0].url,
      ...(sources.length > 1 ? { supporting_count: String(sources.length - 1) } : {}) }, sources: sources.map((source, i) => ({ ...source, kind: i ? "supporting" : "primary" })) }]);
    if (range.kind === "plain") { inlineIndexes.add(index); insertions.push({ end: range.end, marker: referenceMarker(index) }); }
  }
  let displayText = text;
  for (const insertion of insertions.sort((a, b) => b.end - a.end)) {
    displayText = displayText.slice(0, insertion.end) + ` ${insertion.marker} ` + displayText.slice(insertion.end);
  }
  return { text: displayText, rawReferences: raw, citationPresentations: byIndex, inlineIndexes };
}

// The original marker spelling is retained. Recognize its inline use only for
// indexes produced from the exact annotation range above; native blocks and
// arbitrary model/user directive indexes do not gain this additional route.
export function chatCitationInlineExtension(prepared) {
  const indexes = prepared?.inlineIndexes ?? new Set();
  return { extensions: [{ name: "codexDirective", level: "inline",
    start(source) { return source.indexOf('::chatgpt-content-reference{index="'); },
    tokenizer(source) {
      const match = /^::chatgpt-content-reference\{index="(\d+)"\}/.exec(source);
      if (!match || !indexes.has(Number(match[1]))) return;
      return { type: "codexDirective", raw: match[0], name: "chatgpt-content-reference", attributes: { index: match[1] }, block: false };
    },
  }] };
}

export function presentationForChatSource(source) {
  return source ? { attributes: { label: source.label, title: source.title, url: source.url }, sources: [source] } : null;
}
export function lookupChatCitationSource(sources, href) { const url = publicUrl(href); return url ? sources.get(url) ?? null : null; }
