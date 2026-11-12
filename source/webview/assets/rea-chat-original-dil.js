// REA step 7: render Chat DIL references (model_dil_v2, plus prebuilt authored
// widgets converted to model_dil_v2) through the original ChatGPT DIL host
// pieces instead of ChatNPD's own host table.
//
// Original chain: markdown-view So -> lazy-response `x` (export r; the
// ModelWrittenDILV2Renderer frame: named error boundary, presentation tracker,
// `my-4 first:mt-0 last:mb-0 empty:hidden` div with the copy attributes)
// -> lazy DilResponse `ps` -> response `hs` -> tooltip renderer `Tt` with the
// response host component table `Ns` spread over the base primitives `bt`.
//
// Mounted here (shipped original modules, bodies unmodified):
//   - lazy-response `x` as the per-reference frame, keyed like So;
//   - response `Ns` (alias reaOriginalDilHostComponents, appended export) over
//     tooltip `bt`, exactly as `Tt` merges them;
//   - the frame's presentation tracker (metrics context) receives the rendered
//     root and committed/failed snapshots, as hs reports them.
// Kept from ChatNPD (hs exposes no hook for them; see stubs below):
//   - DIL interpreter/runner: the original renderer `Ie` with the local
//     evaluator (hs always uses `Fe` with the CDN runner frame);
//   - persisted widget state (hs: `persistState: Cn ?? W`, Cn is a constant
//     undefined and W is the ChatGPT account view-state store);
//   - GenUI globals / client actions (hs routes them to ChatGPT server actions,
//     engagement analytics and account atoms);
//   - runtime feedback (nativeRuntimeFeedback) and the fixed report template.
// Account-bound stub: the host `image` (media Ya/Ja) checks every URL that is
// not in the turn safeUrls with POST /ecosystem/url_safe on the ChatGPT
// backend. ChatNPD's adapter has no server safe-URL list, and the ChatNPD host
// already shows external images (disableExternalMedia false), so each image
// node declares its own src as a safe URL in a turn-context copy, as ps does
// with source_safe_urls. No backend request is made.
//
// Per-widget fallback: any render error in the frame or the widget, and any
// DIL node error from a component whose implementation differs from the
// ChatNPD table, switches that one widget to the current NativeReference path.
//
// One switch: USE_ORIGINAL_DIL_HOST = false returns every widget to the
// ChatNPD host.
import { Vw as OriginalTurnContext, Uw as initializeTurnContext } from "./app-initial-feb30b196d11.js";
import { loadOriginalDynamicContent } from "./rea-chat-dynamic-content.js";

export const USE_ORIGINAL_DIL_HOST = true;

let hostPromise;
/** Loads the original frame, tracker context and host table. All three
 * modules are already in the graph of the original Markdown view. */
export function loadOriginalDilHost() {
  return hostPromise ??= Promise.all([
    import("./lazy-response-52c05a1a3be7.js"), import("./metrics-3c3066f7bd6c.js"), import("./response-96f72bb71d1d.js"),
    loadOriginalDynamicContent(),
  ]).then(([frame, metrics, response, local]) => {
    frame.a(); metrics.i(); response.t(); initializeTurnContext();
    const table = response.reaOriginalDilHostComponents;
    if (!table || typeof table !== "object" || typeof table.image !== "function" || typeof frame.r !== "function")
      throw Error("original DIL host unavailable");
    return { Frame: frame.r, TrackerContext: metrics.n, hostTable: table, basePrimitives: local.basePrimitives, localComponents: local.components };
  }).catch(error => { hostPromise = undefined; throw error; });
}

export function createOriginalDilReference({ React, NativeReference }) {
  const h = React.createElement;
  let built = null;

  // Host image with its own src declared safe for this node only (see above).
  function trustedHostImage(HostImage) {
    function ChatNPDTrustedHostImage(props) {
      const turn = React.useContext(OriginalTurnContext);
      const src = typeof props.src === "string" ? props.src : null;
      const value = React.useMemo(() => {
        const base = turn ?? { conversationId: null, safeUrls: [] };
        return src && !base.safeUrls?.includes(src) ? { ...base, safeUrls: [...(base.safeUrls ?? []), src] } : base;
      }, [turn, src]);
      return h(OriginalTurnContext.Provider, { value }, h(HostImage, props));
    }
    return Object.assign(ChatNPDTrustedHostImage, HostImage);
  }

  function build(parts) {
    if (built) return built;
    // Same merge as the original renderer Tt: {...bt, ...Ns}.
    const components = Object.freeze({ ...parts.basePrimitives, ...parts.hostTable, image: trustedHostImage(parts.hostTable.image) });
    const differs = new Set([...Object.keys(components), ...Object.keys(parts.localComponents)]
      .filter(name => components[name] !== parts.localComponents[name]));
    return built = { Frame: parts.Frame, TrackerContext: parts.TrackerContext, components, differs };
  }

  class WidgetBoundary extends React.Component {
    constructor(props) { super(props); this.state = { failed: false }; }
    static getDerivedStateFromError() { return { failed: true }; }
    componentDidCatch(error) { this.props.onFailure(error); }
    render() { return this.state.failed ? null : this.props.children; }
  }

  // Child of the original frame: reads the frame's tracker and hands the
  // widget the host table plus the hooks hs would have wired.
  function HostedReference({ host, reference, nativeProps, onFallback }) {
    const tracker = React.useContext(host.TrackerContext);
    const latest = React.useRef(null);
    latest.current = { tracker, onFallback };
    const originalHost = React.useMemo(() => ({
      components: host.components,
      onRoot: element => latest.current.tracker?.presentation.observeRoot(element),
      onSnapshot: snapshot => {
        const presentation = latest.current.tracker?.presentation;
        if (!presentation || !(snapshot?.version > 0)) return;
        if (snapshot.error && snapshot.tree == null) presentation.reportRootFailure();
        else { presentation.reportCommittedRoot(); if (snapshot.error) presentation.reportTransientFailure(); }
      },
      onNodeError: (error, component) => {
        if (host.differs.has(component)) latest.current.onFallback("host_component_error", error, component);
        else latest.current.tracker?.presentation.reportTransientFailure();
      },
    }), [host]);
    return h(NativeReference, { reference, ...nativeProps, originalHost });
  }

  return function OriginalDilReference({ reference, contentReferenceIndex, nativeProps }) {
    const [host, setHost] = React.useState(() => built);
    const [failure, setFailure] = React.useState(null);
    const identity = `${reference.id}:${reference.revision ?? ""}`;
    React.useEffect(() => {
      if (host) return undefined;
      let live = true;
      loadOriginalDilHost().then(parts => { if (live) setHost(build(parts)); },
        error => { if (live) { console.warn("[ChatNPD] original DIL host unavailable; ChatNPD host shown", error); setFailure({ identity: null, stage: "host_load" }); } });
      return () => { live = false; };
    }, [host]);
    const fallBack = React.useCallback((stage, error, component) => {
      console.warn(`[ChatNPD] original DIL host failed (${stage}${component ? `: ${component}` : ""}); ChatNPD host shown`, error);
      setFailure(current => current?.identity === identity ? current : { identity, stage });
    }, [identity]);
    const failed = failure && (failure.identity === null || failure.identity === identity) ? failure : null;
    if (failed) return h(NativeReference, { reference, ...nativeProps, dilHostFallback: failed.stage });
    if (!host) return null;
    // As So: streaming only while the source message is unfinished; the frame
    // is keyed by the source message (no local DIL preparation id).
    const streaming = nativeProps.streaming === true && reference.sourceMessageStatus !== "finished_successfully";
    return h(WidgetBoundary, { onFailure: error => fallBack("frame_error", error) },
      h(host.Frame, { key: reference.sourceMessageId || reference.id, contentReferenceIndex, sourceMessageId: reference.sourceMessageId,
        isPreparing: false, isPresented: true, isStreaming: streaming },
        h(WidgetBoundary, { onFailure: error => fallBack("render_error", error) },
          h(HostedReference, { host, reference, nativeProps, onFallback: fallBack }))));
  };
}
