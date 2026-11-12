import { createOriginalDynamicContent, normalizeNativeProgram } from "./rea-chat-dynamic-content.js";
import { createNativeStateStore } from "./rea-chat-native-content.js";
import { RESEARCH_VIEW_CODE_SHA256, RESEARCH_READABLE_VIEW_CODE_SHA256 } from "./rea-chat-research-view-code.js";
import { isResearchTableProgramDigest } from "./rea-chat-research-view-table.js";

const hash = async text => Array.from(new Uint8Array(await crypto.subtle.digest("SHA-256", new TextEncoder().encode(text))),
  byte => byte.toString(16).padStart(2, "0")).join("");
const digest = value => typeof value === "string" && /^[a-f0-9]{64}$/.test(value);

/** Host-produced data views are independent of model-authored Markdown/DIL.
 * The original runtime and primitives render a verified immutable carrier. */
export function createChatResearchViews({ React }) {
  const h = React.createElement, NativeContent = createOriginalDynamicContent({ React });
  function ResearchView({ view, threadId, message, isCurrent, onRuntimeEvent }) {
    const [checked, setChecked] = React.useState(null), mounted = React.useRef(false), latest = React.useRef(null);
    latest.current = { view, isCurrent, onRuntimeEvent };
    const active = () => mounted.current && latest.current.view.id === view.id
      && latest.current.view.carrierSha256 === view.carrierSha256 && latest.current.isCurrent?.(view) === true;
    const id = `research-view:${view.id}`;
    const state = React.useMemo(() => createNativeStateStore({ threadId, messageId: message.id, referenceId: id,
      storage: localStorage, isCurrent: active }), [threadId, message.id, id, view.carrierSha256]);
    React.useLayoutEffect(() => { mounted.current = true; return () => { mounted.current = false; }; }, [view.id, view.carrierSha256]);
    React.useEffect(() => {
      let live = true;
      void (async () => {
        if (view.version !== 1 || view.threadId !== threadId || view.messageId !== message.id || view.requestId !== message.requestId
          || view.source !== "source_bound_research_facts" || typeof view.sourceCallId !== "string"
          || !digest(view.carrierSha256) || view.carrier?.version !== 1 || view.compiler?.valid !== true) throw Error("source-owner");
        const program = normalizeNativeProgram(view.carrier.model_dil_v2);
        const codeSha256 = program ? await hash(program.code) : null;
        if (!program || program.requiredComponents.length || (![RESEARCH_VIEW_CODE_SHA256, RESEARCH_READABLE_VIEW_CODE_SHA256].includes(codeSha256) && !isResearchTableProgramDigest(program, codeSha256))
          || await hash(JSON.stringify(view.carrier)) !== view.carrierSha256) throw Error("source-carrier");
        if (live && active()) setChecked({ sha256: view.carrierSha256, program });
      })().catch(() => { if (live) setChecked({ sha256: view.carrierSha256, error: true }); });
      return () => { live = false; };
    }, [threadId, message.id, message.requestId, view.id, view.carrierSha256]);
    const readTheme = () => document.documentElement.dataset.theme === "dark" ? "dark" : "light";
    const [theme, setTheme] = React.useState(readTheme);
    const reportFailure = React.useCallback(value => {
      if (active()) latest.current.onRuntimeEvent?.({ ...value, threadId, messageId: message.id, requestId: message.requestId,
        sourceKind: "research-view", researchViewId: view.id, sourceCallId: view.sourceCallId,
        ...(view.sourceOrigin==="saved-facts-table"?{sourceOrigin:view.sourceOrigin}:{}) });
    }, [threadId, message.id, message.requestId, view.id, view.carrierSha256]);
    React.useEffect(() => {
      const observer = new MutationObserver(() => setTheme(readTheme()));
      observer.observe(document.documentElement, { attributes: true, attributeFilter: ["data-theme"] });
      return () => observer.disconnect();
    }, []);
    if (!checked || checked.sha256 !== view.carrierSha256) return h("p", { role: "status", className: "text-sm text-tertiary" }, "正在核对研究视图…");
    if (checked.error) return h("p", { role: "status", className: "text-sm text-tertiary" }, "此研究视图的来源或数据已变化，原文与来源保留。");
    const reference = { id, index: -1, kind: "model_dil_v2", sourceMessageId: message.id,
      sourceMessageStatus: "finished_successfully", revision: view.carrierSha256, program: checked.program, availability: "ready", safeUrls: [] };
    return h("div", { className: "mt-4 min-w-0", "data-chatnpd-research-view": view.id,
      ...(view.sourceOrigin==="saved-facts-table"?{"data-chatnpd-research-view-origin":view.sourceOrigin}:{}) },
      view.sourceOrigin==="saved-facts-table"&&typeof view.caption==="string"?h("p",{className:"mb-2 text-sm text-secondary"},view.caption):null,
      h(NativeContent, { reference, theme, persistState: state, isCurrent: active, streaming: false,
        canOpenUrl: () => false, onAction: () => Promise.reject(Error("此来源图表没有外部操作")),
        onRuntimeEvent: reportFailure }));
  }
  return function ChatResearchViews({ message, threadId, isCurrent, onRuntimeEvent }) {
    const views = (message.researchViews ?? []).filter(view => view?.threadId === threadId && view.messageId === message.id
      && view.requestId === message.requestId && typeof view.id === "string" && view.id.length <= 256 && digest(view.carrierSha256));
    return h(React.Fragment, null, ...views.map(view => h(ResearchView, { key: `${view.id}:${view.carrierSha256}`,
      view, message, threadId, isCurrent, onRuntimeEvent })));
  };
}
