// REA step 1 adapter: project one saved ChatNPD assistant message into the
// original `assistant-message` turn item (app-initial dAr shape) that the
// original assistant body / ChatGPT Markdown view (markdown-view gl, Uc
// directive table, Oc/kc, hc/gc reference renderers) read from turn context.
//
// This is the single citation/reference normalization for the original body.
// It replaces, for that path, both prepareNativeMarkdown
// (rea-chat-native-content.js) and prepareChatCitationReferences
// (rea-chat-citations.js); those two stay only for the legacy fallback body.
//
// Coordinates follow the original _xr/yxr contract: start_idx/end_idx are
// Unicode code points into the displayed body text (Array.from), and
// references are written into `content` with the original marker spellings:
// block `\n\n::chatgpt-content-reference{index="N"}\n\n` (mI) and inline
// `:chatgpt-content-reference{index="N"}` (hI). Stored history is never
// rewritten; the projection is computed at display time.
import { legacyResearchDisplayMessage } from "./rea-chat-legacy-research-display.js";
import { isHistoricalDsmlEnvelope, historicalDsmlNotice } from "./rea-chat-dsml-history.js";
import { normalizeDynamicReferences } from "./rea-chat-dynamic-content.js";
import { collectChatCitationSources, lookupChatCitationSource } from "./rea-chat-citations.js";
import { el as initializeMarkdown, Dun as initializeContentReferences, aun as referenceDirectiveName,
  oun as referenceExtensions, dTn as originalLexer } from "./app-initial-feb30b196d11.js";
import { n as initializeReferenceMatch, t as matchReference } from "./content-reference-directive-match-ba3372726c29.js";

const record = value => value !== null && typeof value === "object" && !Array.isArray(value);
const list = value => Array.isArray(value) ? value : [];
const MAX_PROVIDER_CITATIONS = 256;
const MAX_LINK_REFERENCES = 256;
const blockMarker = index => `\n\n::${referenceDirectiveName}{index="${index}"}\n\n`;
const inlineMarker = index => `:${referenceDirectiveName}{index="${index}"}`;
const WEB_TYPES = new Set(["url", "webpage", "webpage_extended", "grouped_webpages", "grouped_webpages_v2", "grouped_webpages_model_predicted_fallback"]);

function visitTokens(tokens, visitor) {
  for (const token of tokens ?? []) {
    visitor(token);
    if (Array.isArray(token.tokens)) visitTokens(token.tokens, visitor);
    if (Array.isArray(token.items)) visitTokens(token.items, visitor);
    if (Array.isArray(token.header)) visitTokens(token.header, visitor);
    if (Array.isArray(token.rows)) for (const row of token.rows) visitTokens(row, visitor);
  }
}

// Code unit offset of every code point boundary, so code-point indexes can be
// mapped both ways without assuming BMP-only text.
function pointOffsets(text) {
  const offsets = [0];
  for (const point of text) offsets.push(offsets.at(-1) + point.length);
  return offsets;
}
function pointIndex(offsets, unit) {
  let low = 0, high = offsets.length - 1;
  while (low <= high) { const mid = (low + high) >> 1; if (offsets[mid] === unit) return mid; if (offsets[mid] < unit) low = mid + 1; else high = mid - 1; }
  return null;
}

function lexBody(text) {
  let tokens = null;
  try { tokens = originalLexer(text, referenceExtensions, { cache: false }); } catch { tokens = null; }
  if (!Array.isArray(tokens)) return { tokens: [], blocks: [], exact: false };
  let cursor = 0;
  const blocks = tokens.map(token => { const start = cursor; cursor += token.raw?.length ?? 0; return { token, start, end: cursor }; });
  const exact = cursor === text.length && tokens.map(token => token.raw ?? "").join("") === text;
  return { tokens, blocks, exact };
}

// Plain-text spans (code units) where an inline marker may be inserted: text
// tokens directly inside a paragraph/heading whose raw is verbatim. Links,
// code, emphasis delimiters, escapes and directives are excluded.
function plainTextSpans(lexed) {
  if (!lexed.exact) return [];
  const spans = [];
  for (const { token: block, start: blockStart } of lexed.blocks) {
    if (!["paragraph", "heading"].includes(block.type) || !Array.isArray(block.tokens)) continue;
    const raw = block.raw ?? "", inline = block.tokens.map(token => token.raw ?? "").join(""), start = raw.indexOf(inline);
    if (!inline || start < 0 || raw.indexOf(inline, start + inline.length) >= 0) continue;
    let point = blockStart + start;
    for (const token of block.tokens) {
      const value = token.raw ?? "";
      if (token.type === "text" && !token.tokens && value === token.text) spans.push({ start: point, end: point + value.length });
      point += value.length;
    }
  }
  return spans;
}

function sourceItem(source, supporting = []) {
  return { url: source.url, title: source.title, attribution: source.label,
    ...(source.snippet ? { snippet: source.snippet } : {}), ...(Number.isFinite(source.pubDate) ? { pub_date: source.pubDate } : {}),
    ...(supporting.length ? { supporting_websites: supporting.map(item => sourceItem(item)) } : {}) };
}

// Port of the legacy provider-range check (rea-chat-citations.js
// originalCitationRange), resolved in the body's own coordinates. Anthropic
// web_search_result_location citations carry no offsets; they bind to the end
// of their own text block (citationParts) when that block survives verbatim.
function providerCitationPlacement(citation, message, text) {
  if (!record(citation) || ![citation.roundIndex, citation.outputIndex, citation.contentIndex].every(Number.isSafeInteger)
    || citation.roundIndex < 0 || citation.outputIndex < 0 || citation.contentIndex < 0) return null;
  const matches = list(message.citationParts).filter(part => part?.roundIndex === citation.roundIndex && part.outputIndex === citation.outputIndex
    && part.contentIndex === citation.contentIndex && (citation.itemId == null || part.itemId === citation.itemId));
  if (matches.length !== 1 || typeof matches[0].text !== "string" || !matches[0].text) return null;
  const part = matches[0];
  if ((part.phase ?? citation.phase) === "commentary") return null;
  const source = part.text, carrier = message.dynamicContent?.nativeOutputSource?.text ?? message.text;
  if (typeof carrier !== "string" || !carrier.includes(source)) return null;
  const at = text.indexOf(source);
  if (at < 0 || text.indexOf(source, at + source.length) >= 0) return null;
  const hasRange = Number.isSafeInteger(citation.startIndex) && Number.isSafeInteger(citation.endIndex);
  if (!hasRange) {
    // Offset-free provider citation: end of its block, trailing space trimmed.
    const end = at + source.replace(/\s+$/u, "").length;
    return end > at ? { kind: "plain", start: end, end } : null;
  }
  const { startIndex: start, endIndex: end } = citation;
  if (start < 0 || end <= start || end > source.length) return null;
  const points = Array.from(source);
  // Unknown provider units are accepted only where code units and code points agree.
  if (source.slice(0, start) !== points.slice(0, start).join("") || source.slice(0, end) !== points.slice(0, end).join("")) return null;
  const matched = source.slice(start, end);
  if (/^\uE200cite(?:\uE202[^\uE200\uE201]+)+\uE201$/u.test(matched)) {
    const index = text.indexOf(matched);
    return index >= 0 && text.indexOf(matched, index + matched.length) < 0 ? { kind: "marker", start: index, end: index + matched.length, matched } : null;
  }
  return { kind: "plain", start: at + start, end: at + end };
}

// Markdown link tokens per top-level block, located by raw text inside that
// block only. A raw string that also occurs elsewhere in the same block (for
// example inside an inline code span) is ambiguous and left as a link.
function linkOccurrences(lexed, text) {
  const result = [];
  const located = lexed.exact ? lexed.blocks : [{ token: { type: "document", tokens: lexed.tokens }, start: 0, end: text.length }];
  for (const block of located) {
    const links = [];
    visitTokens(block.token.type === "document" ? block.token.tokens : [block.token], token => { if (token.type === "link" && typeof token.raw === "string" && token.raw) links.push(token); });
    if (!links.length) continue;
    const blockText = text.slice(block.start, block.end);
    const byRaw = new Map();
    for (const link of links) { const rows = byRaw.get(link.raw) ?? []; rows.push(link); byRaw.set(link.raw, rows); }
    for (const [raw, rows] of byRaw) {
      const positions = []; let from = 0, found;
      while ((found = blockText.indexOf(raw, from)) >= 0) { positions.push(found); from = found + raw.length; }
      const placeable = positions.length === rows.length;
      rows.forEach((link, index) => result.push({ link, raw, start: placeable ? block.start + positions[index] : null }));
    }
  }
  return result;
}

/**
 * @returns {{ item: object, message: object, nativeReferences: object[], nativeByIndex: Map<number, object>,
 *   linkCitations: object[], stats: object }}
 */
export function projectOriginalAssistantMessage(storedMessage, { sourceContext = [] } = {}) {
  initializeMarkdown(); initializeContentReferences(); initializeReferenceMatch();
  const message = legacyResearchDisplayMessage(storedMessage) ?? {};
  const completed = message.status !== "streaming";
  const dynamic = record(message.dynamicContent) ? message.dynamicContent : {};
  const layout = normalizeDynamicReferences({ ...dynamic, text: message.text, messageId: message.id });
  const body = isHistoricalDsmlEnvelope(message) ? historicalDsmlNotice
    : dynamic.source_format === "dil" && layout.references.some(reference => reference.index === -1) ? ""
    : typeof message.text === "string" ? message.text : "";
  const raw = [...list(dynamic.contentReferences ?? dynamic.content_references)];
  const nativeByIndex = new Map();
  for (const reference of layout.references) {
    const index = reference.index < 0 ? raw.length : reference.index;
    if (reference.index < 0) raw.push({ type: "dil", ...(dynamic.model_dil_v2 ? { model_dil_v2: dynamic.model_dil_v2 } : {}),
      ...((dynamic.model_dil?.dil ?? dynamic.dil ?? dynamic.prebuiltWidget) ? { dil: dynamic.model_dil?.dil ?? dynamic.dil ?? dynamic.prebuiltWidget } : {}) });
    nativeByIndex.set(index, { ...reference, index });
  }
  const lexed = lexBody(body);
  const offsets = pointOffsets(body);
  const present = new Set();
  visitTokens(lexed.tokens, token => {
    if (token.type !== "codexDirective" || token.name !== referenceDirectiveName) return;
    const match = matchReference(token.attributes, raw);
    if (match) present.add(match.index);
  });
  const edits = [], trailing = [];
  const overlaps = (start, end) => edits.some(edit => start < edit.end && end > edit.start || start === end && start > edit.start && start < edit.end);
  const stats = { nativeInline: 0, nativeTrailing: 0, providerPlaced: 0, providerSkipped: 0, linkPlaced: 0, linkAmbiguous: 0, linkCovered: 0 };

  // 1. Native (DIL) references not yet present as directives: replace their
  // exact plain-paragraph range, otherwise append after the body (legacy rule).
  for (const [index, reference] of nativeByIndex) {
    if (present.has(index)) continue;
    const start = offsets[reference.startIndex], end = offsets[reference.endIndex];
    const containing = lexed.exact && Number.isInteger(start) && Number.isInteger(end) && end >= start
      ? lexed.blocks.find(block => start >= block.start && end <= block.end) : null;
    const plain = containing?.token.type === "paragraph" && containing.token.tokens?.every(token => token.type === "text" && !token.tokens);
    if (plain && reference.availability === "ready" && !overlaps(start, end)) {
      edits.push({ start, end, text: blockMarker(index), kind: "native" }); stats.nativeInline++;
    } else { trailing.push(blockMarker(index)); stats.nativeTrailing++; }
  }

  // 2. Provider annotations (OpenAI url_citation ranges, cite markers,
  // offset-free Anthropic block citations) grouped by placement.
  const spans = plainTextSpans(lexed), groups = new Map();
  for (const citation of list(message.citations).slice(0, MAX_PROVIDER_CITATIONS)) {
    const [source] = collectChatCitationSources({ citations: [citation] }).values();
    const placement = source ? providerCitationPlacement(citation, message, body) : null;
    if (!placement || placement.kind === "plain" && !spans.some(span => placement.end > span.start && placement.end <= span.end)) { stats.providerSkipped++; continue; }
    const key = placement.kind === "marker" ? `marker:${placement.matched}` : `plain:${placement.end}`;
    let group = groups.get(key); if (!group) { group = { placement, sources: new Map() }; groups.set(key, group); }
    group.sources.set(source.url, source);
  }
  for (const { placement, sources } of groups.values()) {
    const [first, ...rest] = [...sources.values()], index = raw.length;
    const startPoint = pointIndex(offsets, placement.start), endPoint = pointIndex(offsets, placement.end);
    raw.push({ type: "grouped_webpages", ...(startPoint != null ? { start_idx: startPoint } : {}), ...(endPoint != null ? { end_idx: endPoint } : {}),
      ...(placement.kind === "marker" ? { matched_text: placement.matched } : {}), items: [sourceItem(first, rest)] });
    if (placement.kind === "plain") {
      if (overlaps(placement.end, placement.end)) { stats.providerSkipped++; continue; }
      const lead = placement.end > 0 && !/\s/u.test(body[placement.end - 1]) ? " " : "";
      edits.push({ start: placement.end, end: placement.end, text: `${lead}${inlineMarker(index)}`, kind: "provider" });
    }
    // Cite markers stay in place; the original lexer reads them by marker_text.
    stats.providerPlaced++;
  }

  // 3. Markdown links whose href matches a saved source become the original
  // grouped_webpages citation replacing the link, as the legacy link override did.
  const sources = collectChatCitationSources(message, sourceContext);
  const linkCitations = [];
  for (const occurrence of linkOccurrences(lexed, body)) {
    const source = lookupChatCitationSource(sources, occurrence.link.href);
    if (!source) continue;
    const entry = { href: occurrence.link.href, url: source.url, raw: occurrence.raw, index: null, state: "ambiguous" };
    linkCitations.push(entry);
    if (occurrence.start == null) { stats.linkAmbiguous++; continue; }
    const start = occurrence.start, end = start + occurrence.raw.length;
    if (overlaps(start, end)) { entry.state = "covered"; stats.linkCovered++; continue; }
    if (raw.length >= list(dynamic.contentReferences ?? dynamic.content_references).length + MAX_LINK_REFERENCES) { entry.state = "limit"; continue; }
    const index = raw.length;
    raw.push({ type: "grouped_webpages", start_idx: pointIndex(offsets, start), end_idx: pointIndex(offsets, end), matched_text: occurrence.raw,
      items: [sourceItem(source)] });
    edits.push({ start, end, text: inlineMarker(index), kind: "link" });
    entry.index = index; entry.state = "placed"; stats.linkPlaced++;
  }

  let content = "", cursor = 0;
  for (const edit of [...edits].sort((a, b) => a.start - b.start || a.end - b.end)) {
    content += body.slice(cursor, edit.start) + edit.text; cursor = edit.end;
  }
  content += body.slice(cursor);
  if (trailing.length) content += `${content ? "\n\n" : ""}${trailing.join("\n\n")}\n`;

  const status = completed ? "finished_successfully" : "in_progress";
  const contentReferenceMessageIds = raw.map(reference => typeof reference?.source_message_id === "string" ? reference.source_message_id : message.id);
  const contentReferenceMessageStatuses = raw.map(reference => typeof reference?.source_message_status === "string" ? reference.source_message_status : status);
  const item = {
    type: "assistant-message", messageId: message.id, latestMessageId: message.id, sourceMessageIds: [message.id], completed,
    content, contentReferences: raw, contentReferenceMessageIds, contentReferenceMessageStatuses,
    fileCitations: [], dilSpeechEligibleMessageIds: [], ...(record(dynamic.view_state) ? { dilViewState: dynamic.view_state } : {}),
    writingBlockIndexes: {}, writingBlockSources: {}, writingBlockMessageIds: {}, copyWritingBlockMessageIds: [],
  };
  return { item, message, nativeReferences: layout.references, nativeByIndex, linkCitations, stats };
}

/** True when the reference renders through a web citation pill (fs → hi). */
export function isOriginalWebReference(reference) { return record(reference) && WEB_TYPES.has(reference.type); }

/** Visible text with original reference directives removed (test helper). */
export function withoutReferenceDirectives(text) {
  return typeof text === "string" ? text.replace(/[ \t]?:{1,2}chatgpt-content-reference\{[^}\n]*\}/g, "") : "";
}
