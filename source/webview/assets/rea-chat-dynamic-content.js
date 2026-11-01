/** Native model_dil_v2 content. The shipped DIL interpreter, renderer and
 * component registry own execution and visuals; this adapter owns local I/O. */
import { normalizeNativePrebuilt, loadNativeRegistry, convertLoadedNativePrebuilt,
  nativeReferenceRequirements } from "./rea-chat-native-registry.js";
import { normalizeLegacyPayload, createOriginalLegacyContent } from "./rea-chat-legacy-content.js";
import { useNativeImageViewer } from "./rea-chat-native-image-viewer.js";
import { useNativeVideoViewer } from "./rea-chat-native-video-viewer.js";
export const DYNAMIC_CONTENT_VERSION = 1;
const MAX_REFERENCES = 64;
const MAX_CODE_BYTES = 262144;
const MAX_DATA_BYTES = 1048576;
const COMPONENT_NAME = /^[A-Z][A-Za-z0-9_$]{0,63}$/;
const EMPTY_COMPONENTS = Object.freeze({});
const encoder = new TextEncoder();
const record = value => value !== null && typeof value === "object" && !Array.isArray(value);

function boundedRecord(value) {
  if (value === undefined) return {};
  if (!record(value)) return null;
  try {
    const json = JSON.stringify(value);
    return encoder.encode(json).byteLength <= MAX_DATA_BYTES ? JSON.parse(json) : null;
  } catch { return null; }
}

export function normalizeNativeProgram(value) {
  if (!record(value) || typeof value.code !== "string" || encoder.encode(value.code).byteLength > MAX_CODE_BYTES) return null;
  const constants = boundedRecord(value.constants);
  const appData = boundedRecord(value.appData);
  const clientDefinedWidgets = boundedRecord(value.clientDefinedWidgets);
  if (constants === null || appData === null || clientDefinedWidgets === null) return null;
  const requiredComponents = value.requiredComponents ?? [];
  if (!Array.isArray(requiredComponents) || requiredComponents.length > 256 || requiredComponents.some(name =>
    typeof name !== "string" || !COMPONENT_NAME.test(name) || name === "DIL" || name === "GenUI")) return null;
  const sourceMetadata = {};
  for (const key of ["sourceMap", "editing"]) if (value[key] !== undefined) {
    const copied = boundedRecord(value[key]);
    if (copied === null) return null;
    sourceMetadata[key] = copied;
  }
  if (value.sourceFingerprint !== undefined) {
    if (typeof value.sourceFingerprint !== "string" || value.sourceFingerprint.length > 128) return null;
    sourceMetadata.sourceFingerprint = value.sourceFingerprint;
  }
  if (value.compiledSource !== undefined) {
    if (typeof value.compiledSource !== "string" || encoder.encode(value.compiledSource).byteLength > MAX_CODE_BYTES) return null;
    sourceMetadata.compiledSource = value.compiledSource;
  }
  if (value.compiledReferences !== undefined) {
    if (!Array.isArray(value.compiledReferences)) return null;
    const copied = boundedRecord({ references: value.compiledReferences });
    if (!copied) return null;
    sourceMetadata.compiledReferences = copied.references;
  }
  return {
    code: value.code, constants, appData, clientDefinedWidgets, requiredComponents: [...new Set(requiredComponents)], ...sourceMetadata,
    ...(typeof value.appDirectiveSequenceActive === "boolean" ? { appDirectiveSequenceActive: value.appDirectiveSequenceActive } : {}),
    ...(value.programFailure?.status === "failed" ? { programFailure: { status: "failed", code: "payload_too_large", retryable: value.programFailure.retryable === true } } : {}),
  };
}

/** Returns JSON only. Native reference indices count Unicode codepoints, as
 * the original content-reference edits do; DOM/JS UTF-16 indices are separate. */
export function normalizeDynamicReferences({ contentReferences, content_references, model_dil_v2, model_dil, dil, prebuiltWidget, text = "", messageId = "" } = {}) {
  const source = typeof text === "string" ? text : "";
  const points = Array.from(source);
  const input = Array.isArray(contentReferences) ? contentReferences : Array.isArray(content_references) ? content_references : [];
  const refs = input.slice(0, MAX_REFERENCES).flatMap((ref, index) => {
    if (!record(ref) || ref.category === "app_block" || ref.model_dil_v2 == null && ref.dil == null) return [];
    const program = ref.model_dil_v2 == null ? null : normalizeNativeProgram(ref.model_dil_v2);
    const prebuilt = ref.model_dil_v2 == null ? normalizeNativePrebuilt(ref.dil) : null;
    const raw = ref.model_dil_v2 == null && !prebuilt ? normalizeLegacyPayload(ref.dil) : null;
    const kind = ref.model_dil_v2 != null ? "model_dil_v2" : prebuilt ? "prebuilt_dil" : "legacy_dil";
    const start = Number.isInteger(ref.start_idx) && ref.start_idx >= 0 && ref.start_idx <= points.length ? ref.start_idx : null;
    const end = start !== null && Number.isInteger(ref.end_idx) && ref.end_idx >= start && ref.end_idx <= points.length ? ref.end_idx : start;
    const sourceMessageId = typeof ref.source_message_id === "string" ? ref.source_message_id : messageId;
    return [{ id: `${sourceMessageId || "message"}:${index}`, index, kind, placement: start === null ? "after" : "inline",
      startIndex: start, endIndex: program || prebuilt || raw ? end : start, sourceMessageId, sourceMessageStatus: typeof ref.source_message_status === "string" ? ref.source_message_status : null,
      program, prebuilt, legacy: raw?.legacy ?? null, initialState: raw?.initialState ?? null,
      availability: program || prebuilt || raw ? "ready" : "invalid_payload", safeUrls: Array.isArray(ref.source_safe_urls ?? ref.safe_urls)
        ? (ref.source_safe_urls ?? ref.safe_urls).filter(url => typeof url === "string").slice(0, 256) : [],
      sourceContentReferences: Array.isArray(ref.source_content_references) ? boundedRecord({ references: ref.source_content_references })?.references ?? [] : [],
      viewState: boundedRecord(ref.view_state) ?? {}, matchedText: typeof ref.matched_text === "string" ? ref.matched_text : null,
    }];
  });
  if (model_dil_v2 != null && !refs.length) {
    const program = normalizeNativeProgram(model_dil_v2);
    refs.push({ id: `${messageId || "message"}:root`, index: -1, kind: "model_dil_v2", placement: "after", startIndex: null, endIndex: null,
      sourceMessageId: messageId, sourceMessageStatus: null, program, prebuilt: null, legacy: null, initialState: null,
      availability: program ? "ready" : "invalid_payload", safeUrls: [], sourceContentReferences: [], viewState: {}, matchedText: null });
  } else if (model_dil_v2 == null && !refs.length && (prebuiltWidget != null || model_dil?.dil != null || dil != null)) {
    const prebuilt = normalizeNativePrebuilt(prebuiltWidget ?? model_dil?.dil ?? dil);
    const raw = !prebuilt ? normalizeLegacyPayload(model_dil?.dil ?? dil) : null;
    refs.push({ id: `${messageId || "message"}:root`, index: -1, kind: prebuilt ? "prebuilt_dil" : "legacy_dil", placement: "after", startIndex: null, endIndex: null,
      sourceMessageId: messageId, sourceMessageStatus: null, program: null, prebuilt, legacy: raw?.legacy ?? null, initialState: raw?.initialState ?? null,
      availability: prebuilt || raw ? "ready" : "invalid_payload", safeUrls: [], sourceContentReferences: [], viewState: {}, matchedText: null });
  }
  const segments = [];
  let cursor = 0;
  for (const ref of refs.filter(ref => ref.placement === "inline").sort((a, b) => a.startIndex - b.startIndex || a.index - b.index)) {
    if (ref.startIndex < cursor) { ref.placement = "after"; continue; }
    if (ref.startIndex > cursor) segments.push({ kind: "text", text: points.slice(cursor, ref.startIndex).join(""), startIndex: cursor, endIndex: ref.startIndex });
    segments.push({ kind: "dynamic", id: ref.id, referenceIndex: ref.index });
    cursor = ref.endIndex;
  }
  if (cursor < points.length) segments.push({ kind: "text", text: points.slice(cursor).join(""), startIndex: cursor, endIndex: points.length });
  for (const ref of refs.filter(ref => ref.placement === "after")) segments.push({ kind: "dynamic", id: ref.id, referenceIndex: ref.index });
  return { version: DYNAMIC_CONTENT_VERSION, messageId, text: source, references: refs, segments };
}

let originalPromise;
export function loadOriginalDynamicContent() {
  return originalPromise ??= Promise.all([
    import("./tooltip-9069084ef11f.js"), import("./boundary-8496769b4a90.js"),
    import("./src-1edaaae2db67.js"), import("./runtime-20a9f780de79.js"),
  ]).then(([native, boundary, primitives, runtime]) => {
    native.i();
    native.reaOriginalLocalDilRendererInit();
    boundary.r();
    runtime.r();
    return { Renderer: native.reaOriginalLocalDilRenderer, components: native.o, Boundary: boundary.t,
      runnerFactory: (code, options) => new runtime.l(code, { ...options,
        cspNonce: globalThis.document?.querySelector('meta[name="chatnpd-native-csp-nonce"]')?.content }),
      TooltipProvider: primitives.s };
  }).catch(error => { originalPromise = undefined; throw error; });
}

const actionName = action => action?.payload?.action ?? action?.type;
function nativeActionHandlers({ onAction, isCurrent, confirmIssueNewTurn, canOpenUrl, onUnavailable, safeUrls = [] }) {
  const current = () => typeof isCurrent === "function" && isCurrent() === true;
  const call = (type, payload) => {
    if (!current() || typeof onAction !== "function") return Promise.reject(new Error("当前聊天已改变，操作未执行"));
    return Promise.resolve(onAction({ type, payload }));
  };
  const followUp = async query => {
    if (typeof query !== "string" || !query.trim() || query.length > 32768) throw new Error("动态回复的后续消息无效");
    if (!current() || typeof confirmIssueNewTurn !== "function" || await confirmIssueNewTurn(query) !== true || !current()) return false;
    await call("issue_new_turn", { query });
    return true;
  };
  const unavailable = type => {
    const error = new Error(`此动态操作暂未连接：${type || "未知操作"}`);
    onUnavailable?.(error);
    return Promise.reject(error);
  };
  return {
    copy: value => typeof value === "string" && encoder.encode(value).byteLength <= MAX_CODE_BYTES ? call("copy", { value }) : Promise.reject(new TypeError("复制内容无效或过长")),
    openUrl: (url, options = {}) => {
      let parsed;
      try { parsed = new URL(url); } catch { return Promise.reject(new TypeError("链接无效")); }
      const allowed = typeof canOpenUrl === "function" ? canOpenUrl(parsed.href, safeUrls) === true : safeUrls.includes(parsed.href);
      return ["https:", "http:"].includes(parsed.protocol) && allowed ? call("open_url", { url: parsed.href, ...(options.require_safe_url_confirmation === true ? { require_safe_url_confirmation: true } : {}) }) : Promise.reject(new TypeError("此链接尚未通过校验"));
    },
    issueNewTurn: followUp,
    runAction: action => {
      const name = actionName(action);
      if (!record(action) || action.handler === "server") return unavailable(name);
      // Analytics remain a local no-op; no account event is reported as sent.
      if (name === "log_event") return undefined;
      if (name === "copy") return typeof action.payload?.value === "string" && encoder.encode(action.payload.value).byteLength <= MAX_CODE_BYTES ? call("copy", { value: action.payload.value }) : unavailable(name);
      if (name === "open_image_lightbox") return call("open_image_lightbox", action.payload);
      if (name === "open_video_lightbox") return call("open_video_lightbox", action.payload);
      if (name === "issue_new_turn") return followUp(action.payload?.query);
      if (name === "open_url") return nativeActionHandlers({ onAction, isCurrent, confirmIssueNewTurn, canOpenUrl, onUnavailable, safeUrls }).openUrl(action.payload?.url, action.payload);
      return unavailable(name);
    },
    unavailable,
  };
}

/** Creates the original renderer component with local same-chat action guards.
 * App/registry widgets remain unavailable until their actual host is supplied. */
export function createOriginalDynamicContent({ React }) {
  const h = React.createElement;
  const LegacyContent = createOriginalLegacyContent({ React, createActionHandlers: nativeActionHandlers });
  function NativeDynamicContent({ reference, theme = "light", streaming = false, onAction, isCurrent,
    confirmIssueNewTurn, canOpenUrl, onSnapshot, onError, persistState, onRegisterSnapshot, NativeRendererOverride,
    disableExternalMedia = true, dilComponents = EMPTY_COMPONENTS }) {
    const [native, setNative] = React.useState(null);
    const [failure, setFailure] = React.useState(null);
    const [actionFailure, setActionFailure] = React.useState(null);
    const [catalogState, setCatalogState] = React.useState(null);
    const currentHost = React.useRef({});
    currentHost.current = { persistState, isCurrent, onRegisterSnapshot };
    const serializedState = React.useRef(Object.create(null));
    const hasPersistence = typeof persistState?.getItem === "function" && typeof persistState?.setItem === "function";
    const capturedPersistence = React.useMemo(() => hasPersistence ? {
      getItem(key) {
        const value = currentHost.current.persistState.getItem(key);
        if (typeof value === "string") serializedState.current[key] = value;
        else delete serializedState.current[key];
        return value;
      },
      setItem(key, value) {
        currentHost.current.persistState.setItem(key, value);
        serializedState.current[key] = value;
      },
    } : undefined, [hasPersistence]);
    const activeRunner = React.useRef(null);
    const runnerFactory = React.useMemo(() => native ? (code, options) => {
      const runner = native.runnerFactory(code, options);
      activeRunner.current = runner;
      const assertCurrent = () => {
        if (activeRunner.current !== runner || currentHost.current.isCurrent?.() !== true) throw Error("当前聊天已改变，控件状态不可读取");
      };
      const host = Object.freeze({
        flush() { assertCurrent(); runner.stateRuntime.commitStateSnapshot(); },
        getSnapshot() {
          assertCurrent();
          const snapshot = Object.create(null);
          for (const key of Object.keys(serializedState.current)) {
            const value = currentHost.current.persistState?.getItem(key);
            if (typeof value === "string") snapshot[key] = value;
          }
          return snapshot;
        },
      });
      const register = currentHost.current.onRegisterSnapshot;
      const unregister = typeof register === "function" ? register(host) : null;
      const originalDispose = runner.dispose;
      runner.dispose = () => {
        if (activeRunner.current === runner) activeRunner.current = null;
        if (typeof unregister === "function") unregister(); else register?.(null);
        originalDispose();
      };
      return runner;
    } : undefined, [native]);
    React.useEffect(() => {
      let active = true;
      loadOriginalDynamicContent().then(value => { if (active) { setNative(value); setFailure(null); } }, error => { if (active) { setFailure(error); onError?.(error); } });
      return () => { active = false; };
    }, []);
    const incomingProgram = reference?.program;
    const prebuiltKey = reference?.prebuilt ? JSON.stringify(reference.prebuilt) : "";
    const requirements = nativeReferenceRequirements(reference);
    // Original Yan keeps the widget code fixed and sends its state through
    // appData. Only authored component sources identify the loaded catalog.
    const catalogKey = [...new Set(requirements)].sort().join("\0");
    React.useEffect(() => {
      let active = true;
      loadNativeRegistry(requirements, { extraComponents: dilComponents }).then(registry => {
        if (active) setCatalogState({ key: catalogKey, extra: dilComponents, registry });
      }).catch(error => { if (active) { setCatalogState({ key: catalogKey, extra: dilComponents, error }); onError?.(error); } });
      return () => { active = false; };
    }, [catalogKey, dilComponents]);
    const readyCatalog = catalogState?.key === catalogKey && catalogState.extra === dilComponents ? catalogState : null;
    const prebuiltProgram = React.useMemo(() => {
      if (!reference?.prebuilt || !readyCatalog?.registry) return null;
      const converted = convertLoadedNativePrebuilt(reference.prebuilt, readyCatalog.registry, reference.id);
      return converted ? normalizeNativeProgram({ ...converted, requiredComponents: [reference.prebuilt.component] }) : null;
    }, [prebuiltKey, reference?.id, readyCatalog?.registry]);
    const program = reference?.prebuilt ? prebuiltProgram : incomingProgram;
    React.useEffect(() => { setFailure(null); setActionFailure(null); }, [program]);
    const safeUrls = reference?.safeUrls;
    const actionOptions = React.useRef({});
    actionOptions.current = { onAction, isCurrent, confirmIssueNewTurn, canOpenUrl, safeUrls };
    // Updating streamed metadata/callbacks keeps the same interpreter and state.
    const handlers = React.useMemo(() => nativeActionHandlers({
      onAction: action => {
        const callback = actionOptions.current.onAction;
        if (typeof callback !== "function") throw new Error("此动态操作暂时不可用");
        return callback(action);
      },
      isCurrent: () => actionOptions.current.isCurrent?.() === true,
      confirmIssueNewTurn: query => actionOptions.current.confirmIssueNewTurn?.(query) ?? false,
      canOpenUrl: url => {
        const options = actionOptions.current;
        return typeof options.canOpenUrl === "function" ? options.canOpenUrl(url, options.safeUrls ?? []) === true : options.safeUrls?.includes(url) === true;
      },
      onUnavailable: error => setActionFailure(error.message),
    }), []);
    const globals = React.useMemo(() => ({ GenUI: { copy: handlers.copy, openUrl: handlers.openUrl, issueNewTurn: handlers.issueNewTurn,
      dispatchAction: handlers.runAction, dispatchWidgetAction: action => ["open_image_lightbox", "open_video_lightbox"].includes(actionName(action)) ? handlers.runAction(action) : handlers.unavailable(action?.type),
      logEvent: () => undefined } }), [handlers]);
    const unsupported = readyCatalog?.registry ? [...readyCatalog.registry.missingNames, ...readyCatalog.registry.failures.map(item => item.name)] : [];
    const notifyError = React.useCallback(error => { setFailure(error); onError?.(error); }, [onError]);
    const fallback = h("div", { className: "text-text/60 text-sm", role: "status" }, "动态内容暂时不可用");
    if (reference?.availability === "unsupported_legacy") return h("div", { className: "text-text/60 text-sm", role: "status" }, "此旧版动态内容格式暂未接入");
    if (failure || readyCatalog?.error || reference?.availability !== "ready" || program?.programFailure) return fallback;
    if (unsupported.length) return h("div", { className: "text-text/60 text-sm", role: "status",
      "data-dil-unavailable-components": unsupported.join(",") }, `此动态内容需要不可用的原组件：${unsupported.join("、")}`);
    if (!native || !readyCatalog) return native ? h(native.Boundary, { theme, themeClassName: "_Renderer_29tf8_1" },
      h(native.TooltipProvider, {}, h(native.components.loading, { label: "正在加载动态内容", size: "sm" }))) : null;
    if (!program) return fallback;
    return h("div", { className: "my-4 first:mt-0 last:mb-0", "data-dil-source-message-id": reference.sourceMessageId,
      "data-chatgpt-copy-reference": reference.index >= 0 ? reference.index : undefined, "data-markdown-copy": "contents" },
      h(native.Boundary, { theme, themeClassName: "_Renderer_29tf8_1" },
        h(native.TooltipProvider, {}, h(NativeRendererOverride ?? native.Renderer, {
          ...(NativeRendererOverride ? { DefaultNativeRenderer: native.Renderer, nativeProgram: program, reference } : {}),
          dil: program.code, constants: program.constants, appData: program.appData,
          dilComponents: readyCatalog.registry.components, components: native.components, globals, theme, disableExternalMedia, runnerFactory,
          animateStreamingReveal: streaming && reference.sourceMessageStatus !== "finished_successfully",
          enableFluidStreamingAnimations: true, enableFluidStreamingAnimationColor: false,
          errorFallback: fallback, onSnapshot, onNodeError: notifyError,
          persistState: capturedPersistence,
        }))), actionFailure ? h("div", { className: "mt-2 text-text/60 text-sm", role: "status" }, actionFailure) : null);
  }
  return function OriginalDynamicContent(props) {
    const imageViewer = useNativeImageViewer({ React, identity: `${props.reference?.id}:${props.reference?.revision ?? ""}`, isCurrent: props.isCurrent });
    const videoViewer = useNativeVideoViewer({ React, identity: `${props.reference?.id}:${props.reference?.revision ?? ""}`, isCurrent: props.isCurrent });
    const next = { ...props, onAction: action => {
      if (action.type === "open_image_lightbox") { videoViewer.close(); return imageViewer.open(action.payload); }
      if (action.type === "open_video_lightbox") { imageViewer.close(); return videoViewer.open(action.payload); }
      if (typeof props.onAction !== "function") throw Error("此动态操作暂时不可用");
      return props.onAction(action);
    } };
    return h(React.Fragment, {}, props.reference?.kind === "legacy_dil" && props.reference.legacy
      ? h(LegacyContent, next) : h(NativeDynamicContent, next), imageViewer.view, videoViewer.view);
  };
}
