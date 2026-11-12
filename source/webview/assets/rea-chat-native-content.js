import { isHistoricalDsmlEnvelope, historicalDsmlNotice } from "./rea-chat-dsml-history.js";
import { chatMarkdownExtension } from "./rea-chat-markdown.js";
import { o as OriginalWebCitation, s as initializeWebCitation } from "./fallback-a829a1d28a35.js";
import { collectChatCitationSources, prepareChatCitationReferences, presentationForChatSource, lookupChatCitationSource, chatCitationInlineExtension } from "./rea-chat-citations.js";
import { M2t as OriginalLink, P2t as initializeLink } from "./app-initial-feb30b196d11.js";
import { createOriginalDynamicContent, normalizeDynamicReferences } from "./rea-chat-dynamic-content.js";
import { rCt as useOriginalScope, lCt as OriginalScopeProvider } from "./app-shared-2cae01273bae.js";
import { AQn as initializeOriginalScopes, GQn as originalThreadScope, CQn as originalUrlScope, Dun as initializeContentReferences,
  aun as referenceDirectiveName, oun as referenceExtensions, sun as referenceMarker, dTn as originalLexer } from "./app-initial-feb30b196d11.js";
import { a as initializeUrlActions, s as originalUrlAction } from "./sandbox-image-8ba2fba8b24e.js";
import { n as initializeReferenceMatch, t as matchReference } from "./content-reference-directive-match-ba3372726c29.js";
import { registerNativeContextHost, nativeMetadataFingerprint } from "./rea-chat-native-state.js";
import { createChatNativeSourceRenderer } from "./rea-chat-native-prose.js";
import { observeInlineVisualizationFailures } from "./rea-chat-inline-runtime-feedback.js";
import { checkedNativeReportChartProgram, currentNativeReportReference } from "./rea-chat-native-report-chart.js";
import { USE_ORIGINAL_BODY, createOriginalChatBody } from "./rea-chat-original-body.js";

const MAX_STATE_BYTES = 1024 * 1024;
const encoder = new TextEncoder();

function visitTokens(tokens, visitor) {
  for (const token of tokens ?? []) {
    visitor(token);
    if (Array.isArray(token.tokens)) visitTokens(token.tokens, visitor);
    if (Array.isArray(token.items)) visitTokens(token.items, visitor);
    if (Array.isArray(token.header)) visitTokens(token.header, visitor);
    if (Array.isArray(token.rows)) for (const row of token.rows) visitTokens(row, visitor);
  }
}

/** Native markers use the original lexer. Pure offsets are translated only
 * inside an exact plain paragraph; structured source is kept intact. */
export function prepareNativeMarkdown({ text, rawReferences, references, rootProgram, rootDil }) {
  initializeContentReferences(); initializeReferenceMatch();
  const source = typeof text === "string" ? text : "";
  const raw = [...rawReferences];
  const byIndex = new Map();
  for (const reference of references) {
    const index = reference.index < 0 ? raw.length : reference.index;
    if (reference.index < 0) raw.push({ type: "dil", ...(rootProgram ? { model_dil_v2: rootProgram } : {}), ...(rootDil ? { dil: rootDil } : {}) });
    byIndex.set(index, reference);
  }
  const tokens = originalLexer(source, referenceExtensions, { cache: false });
  const present = new Set();
  visitTokens(tokens, token => {
    if (token.type !== "codexDirective" || token.name !== referenceDirectiveName) return;
    const match = matchReference(token.attributes, raw);
    if (match && byIndex.has(match.index)) present.add(match.index);
  });
  let cursor = 0;
  const spans = tokens.map(token => { const start = cursor; cursor += token.raw?.length ?? 0; return { token, start, end: cursor }; });
  const exactSource = cursor === source.length && tokens.map(token => token.raw ?? "").join("") === source;
  const points = Array.from(source), offsets = [0];
  for (const point of points) offsets.push(offsets.at(-1) + point.length);
  const replacements = [], trailing = [];
  let occupiedEnd = -1;
  for (const [index, reference] of byIndex) {
    if (present.has(index)) continue;
    const marker = referenceMarker(index);
    const start = offsets[reference.startIndex], end = offsets[reference.endIndex];
    const containing = exactSource && Number.isInteger(start) && Number.isInteger(end) && end >= start
      ? spans.find(span => start >= span.start && end <= span.end) : null;
    const plain = containing?.token.type === "paragraph" && containing.token.tokens?.every(token => token.type === "text" && !token.tokens);
    if (plain && start >= occupiedEnd && reference.availability === "ready") {
      replacements.push({ start, end, text: `\n\n${marker}\n\n` }); occupiedEnd = end;
    } else trailing.push(marker);
  }
  let fullText = source;
  for (const replacement of replacements.sort((a, b) => b.start - a.start)) fullText = fullText.slice(0, replacement.start) + replacement.text + fullText.slice(replacement.end);
  if (trailing.length) fullText += `${fullText ? "\n\n" : ""}${trailing.join("\n\n")}\n`;
  return { text: fullText, rawReferences: raw, referencesByIndex: byIndex };
}

// The original synchronous persistence contract gets a namespace for precisely
// one local Chat/message/reference. It cannot read other widgets or app keys.
export function createNativeStateStore({ threadId, messageId, referenceId, storage, isCurrent }) {
  const key = `chatnpd-native-dil-state-v1:${JSON.stringify([threadId, messageId, referenceId])}`;
  const read = () => {
    const source = storage.getItem(key);
    if (source == null) return {};
    if (encoder.encode(source).byteLength > MAX_STATE_BYTES) throw Error("动态控件状态超出保存限制");
    const state = JSON.parse(source);
    if (!state || typeof state !== "object" || Array.isArray(state) || Object.keys(state).length > 128
      || Object.values(state).some(value => typeof value !== "string")) throw Error("动态控件状态无法读取");
    return state;
  };
  const checkedKey = value => {
    if (typeof value !== "string" || value.length > 256 || value.includes("\0")) throw Error("动态控件状态标识无效");
    return value;
  };
  return {
    getItem(value) { checkedKey(value); const state = read(); return Object.hasOwn(state, value) ? state[value] : null; },
    setItem(value, contents) {
      checkedKey(value);
      if (isCurrent() !== true) throw Error("当前聊天已改变，控件状态未保存");
      if (typeof contents !== "string" || encoder.encode(contents).byteLength > 65536) throw Error("动态控件状态超出保存限制");
      const state = read();
      Object.defineProperty(state, value, { value: contents, enumerable: true, configurable: true, writable: true });
      const json = JSON.stringify(state);
      if (Object.keys(state).length > 128 || encoder.encode(json).byteLength > MAX_STATE_BYTES) throw Error("动态控件状态超出保存限制");
      storage.setItem(key, json);
    },
    snapshot: read,
  };
}

export function createChatNativeContent({ React, OriginalMarkdown, initializeMarkdown }) {
  const h = React.createElement;
  const NativeContent = createOriginalDynamicContent({ React });
  const NativeSource = createChatNativeSourceRenderer({ React });
  const MessageContext = React.createContext(null);
  // originalHost / dilHostFallback come from the REA step 7 original DIL host
  // (rea-chat-original-dil.js); without them this is the ChatNPD host path.
  function NativeReference({ reference, metadata, source, threadId, messageId, message, streaming, onAction, onConfirm, onRuntimeEvent, isCurrent,
    originalHost, dilHostFallback }) {
    initializeUrlActions();
    const scope = useOriginalScope(originalUrlScope);
    const mounted = React.useRef(false), current = React.useRef(isCurrent), currentRevision = React.useRef(reference.revision);
    current.current = isCurrent; currentRevision.current = reference.revision;
    const currentReference = () => mounted.current && current.current(currentRevision.current) === true;
    const runtimeState = React.useRef(null);
    const onRegisterSnapshot = React.useCallback(host => {
      runtimeState.current = host;
      return () => { if (runtimeState.current === host) runtimeState.current = null; };
    }, []);
    const linkAbort = React.useRef(null);
    React.useEffect(() => { const controller = new AbortController(); linkAbort.current = controller; return () => controller.abort(); }, [threadId, messageId, reference.id]);
    const state = React.useMemo(() => createNativeStateStore({ threadId, messageId, referenceId: reference.id,
      storage: localStorage, isCurrent: () => mounted.current && current.current(currentRevision.current) === true }), [threadId, messageId, reference.id]);
    React.useLayoutEffect(() => { mounted.current = true; return () => { mounted.current = false; }; }, [threadId, messageId, reference.id]);
    React.useLayoutEffect(() => {
      const cleanup = registerNativeContextHost({ threadId, messageId, referenceId: reference.id, index: reference.index,
        sourceMessageId: reference.sourceMessageId, metadata, readState: () => runtimeState.current?.getSnapshot() ?? null,
        flush: () => runtimeState.current?.flush(), isCurrent: currentReference });
      return cleanup;
    }, [threadId, messageId, reference.id, reference.revision, metadata, state]);
    const readTheme = () => document.documentElement.dataset.theme === "dark" ? "dark" : "light";
    const [theme, setTheme] = React.useState(readTheme);
    React.useEffect(() => {
      const observer = new MutationObserver(() => setTheme(readTheme()));
      observer.observe(document.documentElement, { attributes: true, attributeFilter: ["data-theme"] });
      return () => observer.disconnect();
    }, []);
    const [reportChartGrant, setReportChartGrant] = React.useState(null);
    React.useEffect(() => {
      let live = true;
      void checkedNativeReportChartProgram({ reference, message, threadId }).then(allowed => {
        if (live && currentReference()) setReportChartGrant({ revision: reference.revision, allowed });
      }).catch(() => { if (live) setReportChartGrant({ revision: reference.revision, allowed: false }); });
      return () => { live = false; };
    }, [threadId, messageId, message?.requestId, reference.revision, reference.program, message?.activity?.tools]);
    // Charts in the fixed report now use the original host chart primitives
    // from the dynamic-content host table (as the original response renderer
    // does), not the legacy simulator chart bridge.
    const reportCandidate = reference.program?.constants?.nativeReport?.version === 1;
    if (reportCandidate && reportChartGrant?.revision !== reference.revision) return h("p", {
      role: "status", className: "text-sm text-tertiary" }, "正在核对报告组件…");
    const reportApproved = reportChartGrant?.revision === reference.revision && reportChartGrant.allowed;
    return h(NativeSource.Context.Provider, { value: { source, metadata, threadId, messageId, isCurrent: currentReference } }, h(NativeContent, { reference: reportApproved ? currentNativeReportReference(reference) : reference, theme, streaming, persistState: state, onRegisterSnapshot,
      NativeRendererOverride: NativeSource.Renderer, isCurrent: currentReference, disableExternalMedia: false, originalHost, dilHostFallback,
      onRuntimeEvent: value => onRuntimeEvent?.({ ...value, threadId, messageId }),
      // The original handler decides safe URL confirmation and the browser
      // target. Do not invent a new host IPC or bypass its URL checks.
      canOpenUrl: () => true,
      onAction: action => action.type === "open_url" ? currentReference() && linkAbort.current
        ? originalUrlAction(scope, { type: "open_url", payload: action.payload,
          turnContext: { safeUrls: reference.safeUrls }, sourceMessageId: null,
          contentReferenceStartIndex: reference.startIndex, signal: linkAbort.current.signal })
        : Promise.reject(Error("当前聊天已改变，链接未打开")) : onAction(reference, state, action),
      confirmIssueNewTurn: async (query, request) => {
        await runtimeState.current?.flush();
        if (!currentReference()) throw Error("当前动态回复已变化，后续消息未确认");
        return onConfirm(reference, state, query, request);
      },
    }));
  }
  function ContentReferenceDirective(props) {
    const context = React.useContext(MessageContext);
    if (!context) return props.children ?? null;
    const match = matchReference(props.attributes, context.prepared.rawReferences);
    const reference = match ? context.prepared.referencesByIndex.get(match.index) : null;
    if (!reference && match) {
      const raw = match.reference;
      if (["url", "webpage", "webpage_extended", "grouped_webpages", "grouped_webpages_v2", "grouped_webpages_model_predicted_fallback"].includes(raw.type)
        && (raw.style === "hidden" || ["loading", "error"].includes(raw.status))) return null;
      const citations = context.citationPresentations.get(match.index);
      if (citations?.length) return h(React.Fragment, {}, ...citations.map((presentation, index) => h(OriginalWebCitation, { key: `${match.index}:${index}`, ...presentation })));
    }
    if (!reference) return match ? (typeof match.reference.alt === "string" ? match.reference.alt : props.children ?? props.attributes.marker_text ?? null) : props.children ?? props.attributes.marker_text ?? null;
    return h(NativeReference, { key: reference.id, reference, metadata: context.metadata, source: context.source,
      threadId: context.threadId, messageId: context.messageId, streaming: context.streaming,
      message: context.message,
      onAction: context.onAction, onConfirm: context.onConfirm, onRuntimeEvent: context.onRuntimeEvent, isCurrent: context.isCurrent });
  }
  // Legacy body: generic Markdown + ChatNPD reference overrides. Kept as the
  // switchable fallback for the original assistant body (REA step 3).
  function LegacyChatNativeContent({ message, threadId, sourceContext, onAction, onConfirm, onRuntimeEvent, isCurrent }) {
    initializeOriginalScopes();
    const inlineRuntimeCurrent = React.useRef(null);
    inlineRuntimeCurrent.current = { message, isCurrent, onRuntimeEvent };
    React.useEffect(() => observeInlineVisualizationFailures({ ownerDocument: document, threadId,
      getCurrent: () => inlineRuntimeCurrent.current,
      onFailure: value => inlineRuntimeCurrent.current.onRuntimeEvent?.(value) }), [threadId, message.id]);
    // These original scopes carry the existing local Chat's display identity;
    // creating a scope does not create a Work session or select a workspace.
    const threadValue = React.useMemo(() => ({ clientThreadId: `local:${threadId}`, routeConversationId: null, orbitId: null }), [threadId]);
    const routeValue = React.useMemo(() => ({ routeKind: "other", pathname: globalThis.location?.pathname ?? "/",
      search: globalThis.location?.search ?? "" }), [threadId]);
    const input = { ...message.dynamicContent, text: message.text, messageId: message.id };
    // Code/constants identity stays stable while ordinary text deltas arrive.
    const payloads = React.useMemo(() => new Map(normalizeDynamicReferences(input).references.map(ref => [ref.id, { program: ref.program, prebuilt: ref.prebuilt, legacy: ref.legacy }])), [message.dynamicContent, message.id]);
    const layout = React.useMemo(() => normalizeDynamicReferences(input), [message.dynamicContent, message.text, message.id]);
    const revision = React.useMemo(() => nativeMetadataFingerprint(message.dynamicContent ?? null), [message.dynamicContent]);
    const references = layout.references.map(ref => ({ ...ref, ...payloads.get(ref.id), revision }));
    initializeMarkdown(); initializeWebCitation(); initializeLink();
    initializeContentReferences(); initializeReferenceMatch();
    const body = isHistoricalDsmlEnvelope(message) ? historicalDsmlNotice : message.dynamicContent?.source_format === "dil" && references.some(reference => reference.index === -1) ? "" : message.text;
    // Keep native source offsets in their original body coordinate system;
    // source citations are projected only after native markers are prepared.
    const nativePrepared = prepareNativeMarkdown({ text: body, references,
      rawReferences: input.contentReferences ?? input.content_references ?? [], rootProgram: input.model_dil_v2,
      rootDil: input.model_dil?.dil ?? input.dil ?? input.prebuiltWidget });
    const citationReferences = prepareChatCitationReferences({ message, text: nativePrepared.text,
      rawReferences: nativePrepared.rawReferences, referenceMarker,
      lexMarkdown: text => originalLexer(text, [...referenceExtensions, chatMarkdownExtension], { cache: false }) });
    const citationSources = React.useMemo(() => collectChatCitationSources(message, sourceContext), [message.research, message.activity?.sources, message.citations, sourceContext]);
    const prepared = { ...nativePrepared, text: citationReferences.text, rawReferences: citationReferences.rawReferences };
    const directives = React.useMemo(() => ({ [referenceDirectiveName]: ContentReferenceDirective }), []);
    const components = React.useMemo(() => ({ a({ href, children, ...props }) {
      const source = lookupChatCitationSource(citationSources, href);
      if (!source) return h(OriginalLink, { ...props, href, initiator: "markdown_link_click", children });
      return h(OriginalWebCitation, presentationForChatSource(source));
    } }), [citationSources]);
    return h(OriginalScopeProvider, { scope: originalThreadScope, value: threadValue },
      h(OriginalScopeProvider, { scope: originalUrlScope, value: routeValue },
      h(MessageContext.Provider, { value: { prepared, citationPresentations: citationReferences.citationPresentations, metadata: message.dynamicContent, source: message.text, threadId, messageId: message.id,
      message, streaming: message.status === "streaming", onAction, onConfirm, onRuntimeEvent, isCurrent } },
      h(OriginalMarkdown, { className: "text-size-chat leading-relaxed", hostId: "local", conversationId: threadId,
        turnId: message.id, renderCodeBlocksImmediately: true, renderInlineVisualizations: true,
        extensions: [...referenceExtensions, chatMarkdownExtension, chatCitationInlineExtension(citationReferences)], directives, components, isStreaming: message.status === "streaming", children: prepared.text }))));
  }
  // REA step 3: the original assistant body (assistant-message-content vr /
  // markdown-view gl -> Uc -> Oc/kc -> hc/gc) renders the adapter projection;
  // DIL references still mount through NativeReference above.
  if (!USE_ORIGINAL_BODY) return LegacyChatNativeContent;
  return createOriginalChatBody({ React, NativeReference, LegacyContent: LegacyChatNativeContent });
}
