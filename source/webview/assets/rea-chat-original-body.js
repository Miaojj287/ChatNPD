// REA step 3: mount the original assistant message body for a ChatNPD Chat
// reply. Chain (shipped original modules, unmodified):
//   assistant-message-content `vr` (export t) -> markdown-view `gl` (export t)
//   -> Uc directive table -> `Oc` (export a) -> kc -> hc/gc reference renderers.
// The adapter (rea-chat-original-message.js) supplies the original
// assistant-message item. DIL references are taken at the same directive slot
// Oc occupies and mount through the original DIL frame and host table
// (REA step 7, rea-chat-original-dil.js), falling back per widget to
// ChatNPD's own DIL host (NativeReference).
//
// One switch: set USE_ORIGINAL_BODY = false to return to the legacy body.
import { t as OriginalAssistantBody, n as initializeAssistantBody } from "./chatgpt-assistant-message-content-87ce2100fdab.js";
import { t as OriginalChatMarkdown, n as initializeChatMarkdown, a as OriginalContentReference, o as initializeContentReference } from "./chatgpt-markdown-view-dc89721afd49.js";
import { Vw as OriginalTurnContext, Uw as initializeTurnContext, $O as OriginalEgressPolicy, ek as initializeEgressPolicy,
Dun as initializeContentReferences, aun as referenceDirectiveName,
  AQn as initializeOriginalScopes, GQn as originalThreadScope, CQn as originalUrlScope,
  PXn as originalComposerScope, KXn as initializeComposerScope } from "./app-initial-feb30b196d11.js";
import { lCt as OriginalScopeProvider, yIt as initializePreload, vIt as preloadWithStyles, rCt as useOriginalScope } from "./app-shared-2cae01273bae.js";
import { WK as openOriginalFile, UK as initializeOriginalFile } from "./app-initial-feb30b196d11.js";
import { n as initializeReferenceMatch, t as matchReference } from "./content-reference-directive-match-ba3372726c29.js";
import { projectOriginalAssistantMessage } from "./rea-chat-original-message.js";
import { normalizeDynamicReferences } from "./rea-chat-dynamic-content.js";
import { nativeMetadataFingerprint } from "./rea-chat-native-state.js";
import { chatMarkdownExtension } from "./rea-chat-markdown.js";
import { observeInlineVisualizationFailures } from "./rea-chat-inline-runtime-feedback.js";
import { USE_ORIGINAL_DIL_HOST, createOriginalDilReference } from "./rea-chat-original-dil.js";

export const USE_ORIGINAL_BODY = true;
// Mount assistant-message-content vr itself (account-bound; see OriginalBody).
const MOUNT_ACCOUNT_BOUND_VR = false;

// Stylesheets the original lazy import of the ChatGPT Markdown view preloads
// (app-primary __vite__mapDeps for chatgpt-markdown-view-4c27ed240d98.js).
const ORIGINAL_BODY_STYLES = ["./app-shared-bd3e4e649b69.css", "./app-initial-56db6e0bcb8b.css", "./generated-image-placeholder-696fd55735f4.css",
  "./widget-e4bfe9e3f201.css", "./metadata-1af03955d81a.css", "./map-9c6da1a2e6bf.css", "./map-90a0a1d06d48.css", "./hover-card-280c7fb71b0a.css",
  "./Button-26a9ec0e398b.css", "./DatePicker-e9e40402f991.css", "./Markdown-e914cf961875.css", "./boundary-d75b691b5aae.css",
  "./SegmentedControl-34043f20fdb3.css", "./src-698ff4b66424.css", "./tooltip-11d7db4298f4.css", "./media-6c19f088ad34.css",
  "./dialog-shell-615700c272c0.css", "./thread-preview-6aa4e2453667.css", "./badge-b19b71cd5f3e.css",
  "./chatgpt-assistant-message-content-bc5c05b0b97b.css", "./user-formatted-text-fdce69a10464.css",
  "./chatgpt-conversation-share-preview-765cb4fd7761.css", "./chatgpt-conversation-share-dialog-a37533dac7c9.css",
  "./image-edit-viewer-6dc2c31e3a99.css", "./speech-ee9dfe4807d7.css"];
let stylesRequested = false;
function requestOriginalBodyStyles() {
  if (stylesRequested) return; stylesRequested = true;
  try { initializePreload(); void preloadWithStyles(() => Promise.resolve({}), ORIGINAL_BODY_STYLES, import.meta.url).catch(() => {}); } catch {}
}

let initialized = false;
function initializeOriginalBody() {
  if (initialized) return; initialized = true;
  initializeOriginalScopes(); initializeComposerScope(); initializeContentReferences(); initializeReferenceMatch();
  initializeTurnContext(); initializeEgressPolicy();
  initializeChatMarkdown(); initializeContentReference(); initializeAssistantBody();
}

const ASSISTANT_TEXT_STYLE = Object.freeze({ kind: "assistant-message" });
// gl className exactly as the original vr passes it.
const BODY_MARKDOWN_CLASS = "[&>*:last-child]:mb-0 [&>ol:first-child]:mt-0 [&>ul:first-child]:mt-0";

export function createOriginalChatBody({ React, NativeReference, LegacyContent }) {
  const h = React.createElement;
  const LocalReplyContext = React.createContext(null);
  const OriginalDilReference = USE_ORIGINAL_DIL_HOST ? createOriginalDilReference({ React, NativeReference }) : null;
  // Same directive slot as the original Uc entry; only ChatNPD's own DIL
  // references are taken here, every other reference goes to the original Oc.
  function ChatContentReference(props) {
    const local = React.useContext(LocalReplyContext);
    if (local) {
      const match = matchReference(props.attributes, local.item.contentReferences);
      const projected = match ? local.native.get(match.index) : null;
      // A whole-message (root) DIL keeps index -1 for its state/context
      // identity (registerNativeContextHost), as in the legacy body; the
      // projected index only addresses the directive and the copy reference.
      const native = projected && projected.index !== -1 && projected.id.endsWith(":root") ? { ...projected, index: -1 } : projected;
      if (native) return OriginalDilReference
        ? h(OriginalDilReference, { key: native.id, reference: native, contentReferenceIndex: match.index, nativeProps: local.nativeProps })
        : h(NativeReference, { key: native.id, reference: native, ...local.nativeProps });
    }
    return h(OriginalContentReference, props);
  }
  let directives = null;
  const bodyDirectives = () => directives ??= { [referenceDirectiveName]: ChatContentReference };

  class OriginalBodyBoundary extends React.Component {
    constructor(props) { super(props); this.state = { failed: false }; }
    static getDerivedStateFromError() { return { failed: true }; }
    componentDidCatch(error) { console.warn("[ChatNPD] original assistant body failed; legacy body shown", error); }
    componentDidUpdate(previous) { if (this.state.failed && previous.resetKey !== this.props.resetKey) this.setState({ failed: false }); }
    render() {
      return this.state.failed ? h("div", { "data-chatnpd-original-body": "fallback" }, h(LegacyContent, this.props.contentProps)) : this.props.children;
    }
  }

  function OriginalBody({ message, threadId, sourceContext, onAction, onConfirm, onRuntimeEvent, isCurrent }) {
    initializeOriginalBody(); requestOriginalBodyStyles();
    const inlineRuntimeCurrent = React.useRef(null);
    inlineRuntimeCurrent.current = { message, isCurrent, onRuntimeEvent };
    // The body's own route scope is "other", where the original file-link
    // action has no side panel. Open local file references (Python outputs,
    // tool files) with the original opener in the surrounding route scope,
    // as Chat's MCP apps already do.
    const outerRouteScope = useOriginalScope(originalUrlScope);
    const openLocalFileReference = React.useCallback(event => {
      if (event.defaultPrevented || event.metaKey || event.ctrlKey || event.shiftKey || event.altKey) return;
      if (event.type === "keydown" && event.key !== "Enter" && event.key !== " ") return;
      if (event.type === "click" && event.button !== 0) return;
      const link = event.target?.closest?.("[data-file-reference=\"true\"][data-prompt-link-href]");
      const path = link?.getAttribute("data-prompt-link-href");
      if (!path || !path.startsWith("/")) return;
      event.preventDefault(); event.stopPropagation();
      try { initializeOriginalFile(); openOriginalFile({ scope: outerRouteScope, path, cwd: null, hostId: "local", openInSidePanel: true, sidePanelOptions: { fileOpenOrigin: "app" } }); }
      catch (error) { console.warn("ChatNPD file reference open failed", error); }
    }, [outerRouteScope]);
    React.useEffect(() => observeInlineVisualizationFailures({ ownerDocument: document, threadId,
      getCurrent: () => inlineRuntimeCurrent.current,
      onFailure: value => inlineRuntimeCurrent.current.onRuntimeEvent?.(value) }), [threadId, message.id]);
    // Original scopes carry the local Chat's display identity only (as the
    // legacy body did); no Work session or workspace is created.
    const threadValue = React.useMemo(() => ({ clientThreadId: `local:${threadId}`, routeConversationId: null, orbitId: null }), [threadId]);
    const routeValue = React.useMemo(() => ({ routeKind: "other", pathname: globalThis.location?.pathname ?? "/",
      search: globalThis.location?.search ?? "" }), [threadId]);
    // Composer scope as the original thread provides it; image_group and other
    // composer-bound renderers throw "Missing scope instance" without it.
    const composerValue = React.useMemo(() => ({ kind: "local", clientThreadId: `local:${threadId}`, routeConversationId: null }), [threadId]);
    const projection = React.useMemo(() => projectOriginalAssistantMessage(message, { sourceContext }), [message, sourceContext]);
    // DIL program identity stays stable while ordinary text deltas arrive.
    const payloads = React.useMemo(() => new Map(normalizeDynamicReferences({ ...message.dynamicContent, text: message.text, messageId: message.id })
      .references.map(ref => [ref.id, { program: ref.program, prebuilt: ref.prebuilt, legacy: ref.legacy }])), [message.dynamicContent, message.id]);
    const revision = React.useMemo(() => nativeMetadataFingerprint(message.dynamicContent ?? null), [message.dynamicContent]);
    const native = new Map([...projection.nativeByIndex].map(([index, ref]) => [index, { ...ref, ...payloads.get(ref.id), revision }]));
    const { item } = projection;
    const streaming = !item.completed;
    const local = { item, native, nativeProps: { metadata: message.dynamicContent, source: message.text, threadId, messageId: message.id,
      message, streaming, onAction, onConfirm, onRuntimeEvent, isCurrent } };
    // The original vr derives egress from the ChatGPT account lockdown atom
    // (app-initial Q9r, export rJt) and conversation atoms that query the
    // ChatGPT backend for the conversation id. A local Chat has no ChatGPT
    // account state, so vr would force "restricted" (links, citations and
    // widgets inert) and may issue backend lookups. Unless
    // MOUNT_ACCOUNT_BOUND_VR is enabled, the exact provider/context value vr
    // builds (Vw turn context + $O egress policy + its wrapper div) is
    // composed here around the original gl, with egress allowed as the legacy
    // local Chat did.
    const turnContext = React.useMemo(() => ({
      animate: false, browserConversationId: threadId, codeBlocks: undefined, conversationOrigin: null, conversationType: "primary",
      contentReferenceMessageIds: item.contentReferenceMessageIds, contentReferenceMessageStatuses: item.contentReferenceMessageStatuses,
      contentReferences: item.contentReferences, dilViewState: item.dilViewState, dilPreparationId: undefined, dilPreparing: false,
      renderTelemetryMessages: undefined, dilSpeechEligibleMessageIds: item.dilSpeechEligibleMessageIds, conversationId: threadId, hostId: "local",
      imageEngagementContext: undefined, isLatestActorMessage: false, isPresented: true, isReadOnly: false, canRequestQuote: false,
      isStreaming: streaming, isTemporaryChat: false, messageId: item.messageId, preciseLocationInfo: undefined, preciseLocationMessageId: undefined,
      sourceMessageIds: item.sourceMessageIds, savedContentResponse: undefined, shouldBlockExternalEgress: false,
      renderRestrictedWidgets: false, renderRestrictedImages: false, renderRestrictedModelResponses: false, shareEnabled: false,
      suppressCopyTurnToClipboardAnalytics: true, trackShownImpressions: false, turnId: message.id,
      writingBlockIndexes: item.writingBlockIndexes, writingBlockMessageIds: item.writingBlockMessageIds,
      writingBlockSources: item.writingBlockSources, copyWritingBlockMessageIds: item.copyWritingBlockMessageIds,
    }), [item, threadId, streaming, message.id]);
    const streamId = `${threadId}:${item.messageId}`;
    const buffering = React.useMemo(() => ({ kind: "adaptive", streamId }), [streamId]);
    const realBody = MOUNT_ACCOUNT_BOUND_VR;
    const body = realBody
      ? h(OriginalAssistantBody, { item, conversationId: threadId, browserConversationId: threadId, conversationType: "primary", cwd: null,
        hostId: "local", turnId: message.id, isPresented: true, isReadOnly: false, canRequestQuote: false, isLatestActorMessage: false,
        isTemporaryChat: false, shareEnabled: false, feedbackEnabled: false, trackShownImpressions: false,
        suppressCopyTurnToClipboardAnalytics: true, markdownDirectives: bodyDirectives() })
      : h(OriginalTurnContext.Provider, { value: turnContext }, h(OriginalEgressPolicy.Provider, { value: "allow" },
        h("div", { className: "group flex min-w-0 flex-col", "data-chatgpt-selection-conversation-id": threadId,
          "data-chatgpt-selection-message-id": item.messageId },
          h(OriginalChatMarkdown, { className: BODY_MARKDOWN_CLASS, animate: false, buffering, directives: bodyDirectives(),
            extensions: [chatMarkdownExtension], textStyle: ASSISTANT_TEXT_STYLE, conversationId: threadId, cwd: null, hostId: "local",
            turnId: message.id, allowWideBlocks: true, fadeSegmentDelayMs: 16, fadeSegmentMaxDelayMs: 96, isStreaming: streaming,
            forceCodeBlockWordWrap: false, openFileLinksInSidePanel: true, renderCodeBlocksAsWritingBlocks: false, trailingContent: null,
            // ChatNPD visualization fences: kept as in the legacy body.
            renderCodeBlocksImmediately: true, renderInlineVisualizations: true,
            children: item.content }))));
    return h(OriginalScopeProvider, { scope: originalThreadScope, value: threadValue },
      h(OriginalScopeProvider, { scope: originalUrlScope, value: routeValue },
      h(OriginalScopeProvider, { scope: originalComposerScope, value: composerValue },
        h(LocalReplyContext.Provider, { value: local },
          h("div", { className: "text-size-chat leading-relaxed", "data-chatnpd-original-body": realBody ? "vr" : "gl",
            onClickCapture: openLocalFileReference, onKeyDownCapture: openLocalFileReference }, body)))));
  }

  return function ChatOriginalAssistantContent(props) {
    return h(OriginalBodyBoundary, { resetKey: `${props.message?.id}:${props.message?.status}`, contentProps: props }, h(OriginalBody, props));
  };
}
