// REA step 6: the original ChatGPT sources side panel for a ChatNPD Chat reply.
//
// 1. projectOriginalReplySources: one saved reply (and the source contexts
//    rea-chat-reply-state gives it) -> the original per-turn source records,
//    in the shape app-initial STr/zI normalize web sources to
//      {kind:"web", key:url, url, label, title, snippet, publishedAt, section, category}
//    and merged/ordered like pTr (memory -> file-source -> web; search
//    results the reply did not open or cite go last with section "more",
//    newest first). Skill records follow, as _F appends turn.skillSources.
//    ChatNPD memory / skill / provided-file / executed-tool records keep their
//    own fields (dr groups them by `kind`; their rows are ChatNPD rows).
//    Scope follows the original _F: only this reply's own sources and the
//    files attached to the prompt of this turn. Earlier replies' sources are
//    not listed (the original has no "此前资料" group).
// 2. originalSourceCount / originalButtonSources: the _F xF count and the
//    _Tr list the original oS sources button receives.
// 3. createOriginalSourcesViewport: mounts the original side panel `dr`
//    (chatgpt-sources-side-panel-tab, export t; init export r) with the
//    same container ChatNPD opens. dr owns the viewport, grouping (Lan/Fwr
//    category order, the Sources / More / Web split), group headings, counts,
//    "show more" and the original web rows (Wn). dr has no open hooks for
//    ChatNPD's local files, local memory/skill reads or executed tools, so
//    rows of those kinds are rendered by ChatNPD inside the dr group (vr)
//    that holds them: the panel's renderSlots receives dr's content and only
//    the row callback of those groups is replaced.
//
// One switch: USE_ORIGINAL_SOURCES_PANEL = false returns to the legacy panel.
// The panel also falls back to it on its own if dr throws.
import { t as OriginalSourcesSidePanel, r as initializeSourcesSidePanel } from "./chatgpt-sources-side-panel-tab-a09af7ba30aa.js";
import { s4n as originalAccountId } from "./app-initial-feb30b196d11.js";
import { cCt as useOriginalAtomValue, yIt as initializePreload, vIt as preloadWithStyles } from "./app-shared-2cae01273bae.js";
import { collectChatPanelSources } from "./rea-chat-citations.js";

export const USE_ORIGINAL_SOURCES_PANEL = true;

const record = value => value !== null && typeof value === "object" && !Array.isArray(value);
const list = value => Array.isArray(value) ? value : [];
const WEB_KINDS = new Set(["primary", "supporting", "web"]);
const CHATNPD_ROW_KINDS = new Set(["memory", "skill", "file-source", "plugin"]);

function linkKey(value) {
  try { const url = new URL(value); url.hash = ""; return url.href.replace(/\/$/, ""); } catch { return null; }
}

/** URLs the reply text links to (Markdown links and bare URLs). */
export function citedReplyLinks(message) {
  const urls = new Set();
  for (const match of String(message?.text ?? "").matchAll(/\]\((https?:[^)\s]+)\)|(https?:\/\/[^\s)\]>"']+)/g)) {
    const key = linkKey(match[1] ?? match[2]); if (key) urls.add(key);
  }
  return urls;
}

/** Original section of a web source: an unopened, uncited search result is "more" (hTr); read or cited pages have none. */
export function searchResultSection(source, cited) {
  if (source.kind && !WEB_KINDS.has(source.kind)) return undefined;
  if (source.evidence !== "search-result") return undefined;
  const key = linkKey(source.url) ?? source.url;
  return cited.has(key) ? undefined : "more";
}

/** Prompt inputs of this turn: the provided-file snapshots after the last reply context. */
export function currentTurnSourceContext(sourceContext) {
  const contexts = list(sourceContext), turn = [];
  for (let index = contexts.length - 1; index >= 0; index--) {
    const value = contexts[index];
    if (!record(value) || !Array.isArray(value.providedFiles)) break;
    turn.unshift(value);
  }
  return turn;
}

// The search engine's own page snippets saved with this reply's web_search
// results; evidence/retrieval notes are never part of the snippet.
function searchSnippets(message) {
  const snippets = new Map();
  for (const entry of list(message?.research).slice(0, 128)) {
    if (entry?.tool !== "web_search" || !record(entry.result) || !["complete", "partial"].includes(entry.result.status)) continue;
    for (const result of list(entry.result.results).slice(0, 128)) {
      const key = linkKey(result?.url);
      if (key && typeof result.snippet === "string" && result.snippet.trim() && !snippets.has(key)) snippets.set(key, result.snippet.slice(0, 1400));
    }
  }
  return snippets;
}

function webRecord(source, cited, snippets) {
  const key = linkKey(source.url);
  const snippet = typeof source.snippet === "string" && source.snippet ? source.snippet : key ? snippets.get(key) : undefined;
  const publishedAt = Number.isFinite(source.pubDate) ? source.pubDate * 1000 : undefined;
  return { category: undefined, key: source.url, kind: "web", label: source.label, title: source.title || undefined,
    snippet: snippet || undefined, publishedAt, section: searchResultSection(source, cited), url: source.url };
}

/**
 * Original per-turn source records for one saved reply.
 * @returns {object[]} memory, file-source, web (cited/read first, then "more"), skill, plugin records
 */
export function projectOriginalReplySources(message, sourceContext = [], originalNormalizers = {}) {
  if (!record(message) || message.role !== "assistant") return [];
  const turnContext = currentTurnSourceContext(sourceContext);
  const collected = collectChatPanelSources(message, turnContext, originalNormalizers);
  const cited = citedReplyLinks(message), snippets = searchSnippets(message);
  const web = new Map(), memory = [], files = [], skills = [], plugins = [];
  for (const source of collected) {
    if (!record(source)) continue;
    if (WEB_KINDS.has(source.kind) || source.kind == null) {
      if (source.prior || typeof source.url !== "string") continue;
      const next = webRecord(source, cited, snippets), previous = web.get(next.url);
      // pTr: merge by url; the first record keeps its section, missing fields fill in.
      web.set(next.url, previous == null ? next : { ...previous, category: previous.category ?? next.category, title: previous.title ?? next.title,
        snippet: previous.snippet ?? next.snippet, publishedAt: previous.publishedAt ?? next.publishedAt,
        section: previous.section === undefined || next.section === undefined ? undefined : previous.section });
    } else if (source.kind === "file-source") {
      // Provided files are this turn's prompt inputs (collected as preceding contexts).
      files.push({ ...source, prior: false });
    } else if (source.prior) continue;
    else if (source.kind === "memory") memory.push(source);
    else if (source.kind === "skill") skills.push(source);
    else if (source.kind === "plugin") plugins.push(source);
  }
  const webSources = [...web.values()];
  const more = webSources.filter(source => source.section === "more").map((source, index) => ({ source, index }))
    .sort((a, b) => (b.source.publishedAt ?? 0) - (a.source.publishedAt ?? 0) || a.index - b.index).map(entry => entry.source);
  return [...memory, ...files, ...webSources.filter(source => source.section !== "more"), ...more, ...skills, ...plugins];
}

/** _F xF: every source except unopened ("more") non-app web results. */
export function originalSourceCount(sources) {
  return list(sources).filter(source => source.kind !== "web" || source.category === "apps" || source.section !== "more").length;
}
/** _Tr: the web sources the original sources button receives. */
export function originalButtonSources(sources) {
  return list(sources).flatMap(source => source.kind === "web" && source.category !== "apps" && source.section !== "more"
    ? [{ label: source.label, title: source.title ?? null, url: source.url }] : []);
}

// Stylesheets the original lazy import of chatgpt-sources-side-panel-tab
// preloads (content-ff757b196746 __vite__mapDeps).
const ORIGINAL_SOURCES_STYLES = ["./app-shared-bd3e4e649b69.css", "./app-initial-56db6e0bcb8b.css", "./app-primary-5fa64a4ee99d.css",
  "./thread-summary-panel-components-c162310c9992.css", "./generated-image-placeholder-696fd55735f4.css", "./widget-e4bfe9e3f201.css",
  "./metadata-1af03955d81a.css", "./Button-26a9ec0e398b.css", "./DatePicker-e9e40402f991.css", "./Markdown-e914cf961875.css",
  "./SegmentedControl-34043f20fdb3.css", "./src-698ff4b66424.css"];
let stylesRequested = false;
function requestOriginalSourcesStyles() {
  if (stylesRequested) return; stylesRequested = true;
  try { initializePreload(); void preloadWithStyles(() => Promise.resolve({}), ORIGINAL_SOURCES_STYLES, import.meta.url).catch(() => {}); } catch {}
}
let initialized = false;
function initializeOriginalSources() {
  if (initialized) return;
  initializeSourcesSidePanel(); initialized = true;
}

const viewports = new WeakMap();
/**
 * @returns {(props: { sources: object[], conversationId: string, shouldBlockExternalEgress?: boolean,
 *   renderRow: (source: object) => any, renderFallback: () => any }) => any}
 */
export function createOriginalSourcesViewport({ React }) {
  const existing = viewports.get(React); if (existing) return existing;
  const h = React.createElement;
  class SourcesBoundary extends React.Component {
    constructor(props) { super(props); this.state = { failed: false }; }
    static getDerivedStateFromError() { return { failed: true }; }
    componentDidCatch(error) { console.warn("[ChatNPD] original sources panel failed; legacy panel shown", error); }
    componentDidUpdate(previous) { if (previous.resetKey !== this.props.resetKey && this.state.failed) this.setState({ failed: false }); }
    render() {
      return this.state.failed ? h("div", { className: "contents", "data-chatnpd-original-sources": "fallback" }, this.props.renderFallback()) : this.props.children;
    }
  }
  // dr content -> same content with ChatNPD rows for the kinds dr cannot open.
  function withChatRows(content, renderRow) {
    if (content == null) throw Error("Original sources panel did not render for the current account scope");
    if (!React.isValidElement(content)) return content;
    const swap = child => Array.isArray(child) ? child.map(swap)
      : React.isValidElement(child) && record(child.props?.group) && typeof child.props.children === "function"
        ? React.cloneElement(child, { children: source => CHATNPD_ROW_KINDS.has(source?.kind) ? renderRow(source) : child.props.children(source) })
        : child;
    // dr's viewport children are [loading, error, empty, groups[]]; keep them as varargs.
    return React.cloneElement(content, undefined, ...[].concat(content.props.children).map(swap));
  }
  function OriginalSources({ sources, conversationId, shouldBlockExternalEgress = false, renderRow }) {
    initializeOriginalSources(); requestOriginalSourcesStyles();
    // dr renders only when its sourceAccountId equals the current account
    // atom (s4n); the local Chat's sources belong to whichever account is current.
    const accountId = useOriginalAtomValue(originalAccountId);
    const renderSlots = React.useCallback(({ content }) => withChatRows(content, renderRow), [renderRow]);
    return h("div", { className: "contents", "data-chatnpd-original-sources": "dr" }, h(OriginalSourcesSidePanel, {
      conversationId, presentation: "side-panel", renderSlots, shouldBlockExternalEgress, sourceAccountId: accountId, sources }));
  }
  function OriginalSourcesViewport(props) {
    return h(SourcesBoundary, { resetKey: `${props.conversationId}:${props.resetKey ?? ""}`, renderFallback: props.renderFallback }, h(OriginalSources, props));
  }
  viewports.set(React, OriginalSourcesViewport);
  return OriginalSourcesViewport;
}
