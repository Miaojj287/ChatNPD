import originalCss from "./rea-chat-legacy-styles.js";
import { copyCurrentNativeNode } from "./rea-chat-native-node-copy.js";
import { nativeRuntimeFeedback, nativeRuntimeFeedbackKey, watchNativeResourceErrors } from "./rea-chat-native-runtime-feedback.js";

const MAX_BYTES = 1048576;
const ROOT_STATE = "dil:legacy:root";
const EMBEDDED_PREFIX = "dil:legacy:embedded:";
const encoder = new TextEncoder();
const record = value => value !== null && typeof value === "object" && !Array.isArray(value);

function jsonValue(value, depth = 0, seen = new Set()) {
  if (depth > 32) return false;
  if (value === null || typeof value === "string" || typeof value === "boolean") return true;
  if (typeof value === "number") return Number.isFinite(value);
  if (typeof value !== "object" || seen.has(value)) return false;
  seen.add(value);
  const valid = (Array.isArray(value) || record(value)) && Object.values(value).every(item => jsonValue(item, depth + 1, seen));
  seen.delete(value);
  return valid;
}

function copyRecord(value) {
  if (!record(value) || !jsonValue(value)) return null;
  try { const text = JSON.stringify(value); return encoder.encode(text).byteLength <= MAX_BYTES ? JSON.parse(text) : null; }
  catch { return null; }
}

/** Raw DIL remains JSON data. Canonical props/type/children processing is done
 * by the original Kan/fwr parser after the original renderer is loaded. */
export function normalizeLegacyPayload(value) {
  if (record(value?.dil)) value = value.dil;
  const legacy = copyRecord(value);
  if (!legacy || typeof legacy.type !== "string" || !legacy.type || legacy.type.length > 128) return null;
  const initial = legacy.initialState ?? legacy.props?.initialState ?? legacy.state ?? {};
  const initialState = copyRecord(initial);
  return initialState ? { legacy, initialState } : null;
}

let originalPromise;
export function loadOriginalLegacyContent() {
  return originalPromise ??= Promise.all([
    import("./dist-8d13311c67f9.js"), import("./app-initial-feb30b196d11.js"),
  ]).then(([renderer, initial]) => {
    initial.Gan();
    return { Renderer: renderer.DILRenderer, parse: initial.Kan };
  }).catch(error => { originalPromise = undefined; throw error; });
}

/** Preserve original dil.load/action/error and its real root/embedded stores.
 * Local keys adapt those original scopes to the existing string storage API. */
export function createOriginalLegacyContent({ React, createActionHandlers }) {
  const h = React.createElement;
  return function OriginalLegacyContent({ reference, theme = "light", streaming = false, isCurrent,
    onAction, confirmIssueNewTurn, canOpenUrl, persistState, onRegisterSnapshot,
    onLoad, onStateMutation, onError, onRuntimeEvent, disableExternalMedia = true }) {
    const [original, setOriginal] = React.useState(null);
    const [failure, setFailure] = React.useState(null);
    const [actionFailure, setActionFailure] = React.useState(null);
    const [runtimeFailures, setRuntimeFailures] = React.useState([]);
    const failureKeys = React.useRef(new Set()), container = React.useRef(null);
    const identity = `${reference?.id ?? ''}:${reference?.revision ?? ''}:${JSON.stringify(reference?.legacy ?? null)}`;
    const options = React.useRef({});
    options.current = { reference, isCurrent, onAction, confirmIssueNewTurn, canOpenUrl, persistState,
      onRegisterSnapshot, onLoad, onStateMutation, onError, onRuntimeEvent, identity };
    const imperative = React.useRef(null);
    const renderedNode = React.useRef(null);
    const embeddedIds = React.useRef(new Set());
    const registration = React.useRef(null);
    const unsubscribe = React.useRef(null);
    const loadVersion = React.useRef(0);
    const rawText = reference?.legacy ? JSON.stringify(reference.legacy) : "";
    const parsed = React.useMemo(() => original && rawText ? original.parse({ rawText: JSON.stringify({ dil: JSON.parse(rawText) }) }) : null, [original, rawText]);
    const actionTypes = React.useMemo(() => {
      const types = new Set(["copy", "copy_node", "open_image_lightbox", "open_video_lightbox", "open_url", "issue_new_turn", "log_event"]);
      const pending = reference?.legacy ? [reference.legacy] : [];
      while (pending.length) {
        const item = pending.pop();
        if (!item || typeof item !== "object") continue;
        if (item.handler === "client" && typeof item.type === "string") types.add(item.type);
        pending.push(...Object.values(item).filter(value => value && typeof value === "object"));
      }
      // Declared client actions reach the local refusal handler as well, so
      // the original unsupported-action filter does not silently swallow them.
      return [...types];
    }, [rawText]);
    const current = () => options.current.isCurrent?.() === true;
    const currentIdentity = () => options.current.identity === identity && current();
    const reportRuntimeFailure = React.useCallback(input => {
      if (options.current.identity !== identity || options.current.isCurrent?.() !== true) return;
      const value = nativeRuntimeFeedback(input, { reference: options.current.reference });
      if (!value) return;
      const key = nativeRuntimeFeedbackKey(value);
      if (failureKeys.current.has(key) || failureKeys.current.size >= 32) return;
      failureKeys.current.add(key);
      setRuntimeFailures(rows => [...rows, value].slice(-32));
      try { Promise.resolve(options.current.onRuntimeEvent?.(value)).catch(() => {}); } catch {}
    }, [identity]);
    React.useEffect(() => { failureKeys.current.clear(); setRuntimeFailures([]); }, [identity]);
    React.useEffect(() => watchNativeResourceErrors(container.current, {
      isCurrent: currentIdentity, onFailure: reportRuntimeFailure }), [identity, original, reportRuntimeFailure]);
    const readSavedRoot = () => {
      const saved = options.current.persistState?.getItem(ROOT_STATE);
      if (typeof saved !== "string") return reference?.viewState?.root ?? reference?.initialState ?? {};
      const value = copyRecord(JSON.parse(saved));
      if (!value) throw Error("旧动态内容状态无法读取");
      return value;
    };
    const initialState = React.useMemo(() => { try { return readSavedRoot(); } catch { return reference?.initialState ?? {}; } }, [reference?.id, rawText]);
    const assertReady = () => {
      if (!imperative.current || !current()) throw Error("当前聊天已改变，旧控件状态不可读取");
      return imperative.current;
    };
    const serialize = state => {
      const value = copyRecord(state);
      if (!value) throw Error("旧动态内容状态无效或过长");
      return JSON.stringify(value);
    };
    const getRealSnapshot = () => {
      const api = assertReady(), snapshot = Object.create(null);
      snapshot[ROOT_STATE] = serialize(api.getState());
      for (const id of embeddedIds.current) {
        const store = api.getEmbeddedWidgetStateStore?.(id);
        if (store) snapshot[EMBEDDED_PREFIX + id] = serialize(store.getState());
      }
      return snapshot;
    };
    const flush = () => {
      const snapshot = getRealSnapshot(), storage = options.current.persistState;
      if (!storage || typeof storage.setItem !== "function") throw Error("旧动态内容状态存储不可用");
      for (const [key, value] of Object.entries(snapshot)) storage.setItem(key, value);
      return snapshot;
    };
    const release = () => {
      loadVersion.current += 1;
      unsubscribe.current?.(); unsubscribe.current = null;
      registration.current?.(); registration.current = null;
      imperative.current = null;
      renderedNode.current = null;
      embeddedIds.current.clear();
    };
    React.useEffect(() => {
      let active = true;
      loadOriginalLegacyContent().then(value => { if (active) setOriginal(value); }, error => { if (active) { setFailure(error.message); options.current.onError?.(error); } });
      return () => { active = false; release(); };
    }, []);
    const handlers = React.useMemo(() => createActionHandlers({
      onAction: action => {
        if (typeof options.current.onAction !== "function") throw Error("此旧动态操作暂时不可用");
        return options.current.onAction(action);
      },
      isCurrent: () => options.current.isCurrent?.() === true,
      confirmIssueNewTurn: (query, request) => options.current.confirmIssueNewTurn?.(query, request) ?? false,
      canOpenUrl: url => typeof options.current.canOpenUrl === "function"
        ? options.current.canOpenUrl(url, options.current.reference?.safeUrls ?? []) === true
        : options.current.reference?.safeUrls?.includes(url) === true,
      onUnavailable: error => setActionFailure(error.message),
    }), []);
    const handleAction = React.useCallback(async (action, handler) => {
      if (!current()) throw Error("当前聊天已改变，旧动态操作未执行");
      if (!action?.type && (action?.updateState || action?.replaceState || action?.patchState)) { flush(); return; }
      // Original legacy handlers route these local types before server RPC.
      const local = ["copy", "copy_node", "open_image_lightbox", "open_video_lightbox", "open_url", "issue_new_turn", "log_event"].includes(action?.type);
      if (action?.type === "copy_node") {
        const version = loadVersion.current, getter = renderedNode.current;
        try {
          const copied = await copyCurrentNativeNode({ targetId: action.payload?.target_id,
            getRenderedNode: getter, isCurrent: () => version === loadVersion.current && getter === renderedNode.current && current() });
          setActionFailure(null);
          return copied;
        } catch (error) {
          error.code = "NATIVE_NODE_COPY";
          if (version === loadVersion.current && current()) setActionFailure(error.message);
          throw error;
        }
      }
      return handlers.runAction({ ...action, handler: local ? "client" : handler });
    }, [handlers]);
    const handleLoad = React.useCallback((api, getRenderedNode) => {
      release();
      const version = loadVersion.current;
      imperative.current = api;
      renderedNode.current = typeof getRenderedNode === "function" ? getRenderedNode : null;
      const host = Object.freeze({ flush, getSnapshot: getRealSnapshot });
      const registered = options.current.onRegisterSnapshot?.(host);
      registration.current = typeof registered === "function" ? registered : () => options.current.onRegisterSnapshot?.(null);
      unsubscribe.current = api.subscribe(() => { if (version === loadVersion.current && current()) try { flush(); } catch (error) { setActionFailure(error.message); } });
      if (current()) try { flush(); } catch (error) { setActionFailure(error.message); }
      queueMicrotask(() => {
        if (version !== loadVersion.current || !current()) return;
        const saved = options.current.persistState?.snapshot?.() ?? {};
        const widgets = { ...options.current.reference?.viewState?.widgets };
        for (const [key, value] of Object.entries(saved)) if (key.startsWith(EMBEDDED_PREFIX)) {
          try { widgets[key.slice(EMBEDDED_PREFIX.length)] = JSON.parse(value); } catch { setActionFailure("旧嵌入控件状态无法读取"); }
        }
        for (const [id, value] of Object.entries(widgets)) {
          const state = copyRecord(value), store = api.getEmbeddedWidgetStateStore?.(id);
          if (state && store && id.length <= 200) { embeddedIds.current.add(id); store.setState(state, true); }
        }
        try { flush(); } catch (error) { setActionFailure(error.message); }
      });
      options.current.onLoad?.(api, getRenderedNode);
    }, []);
    const handleMutation = React.useCallback(event => {
      if (event?.scope === "embedded" && typeof event.refId === "string") {
        if (event.refId.length > 200) { setActionFailure("旧嵌入控件状态标识过长"); return; }
        embeddedIds.current.add(event.refId);
      }
      if (current() && imperative.current) try { flush(); } catch (error) { setActionFailure(error.message); }
      options.current.onStateMutation?.(event);
    }, []);
    const handleError = React.useCallback(error => {
      if (options.current.identity !== identity || !current()) return;
      const message = error?.message ?? "旧动态内容无法显示";
      if (error?.code === "NATIVE_NODE_COPY" || message.startsWith("此动态操作暂未连接") || message.startsWith("当前聊天已改变")) setActionFailure(message);
      else { reportRuntimeFailure({ kind: "node-error", stage: "render_error", component: "legacy-root" }); release(); setFailure(message); options.current.onError?.(error); }
    }, [identity, reportRuntimeFailure]);
    const handleSoftFailure = React.useCallback(event => {
      // Original errorMode=soft applies its own prop fallback/action no-op or
      // node boundary. Preserve the root store and all successful siblings.
      reportRuntimeFailure({ kind: "node-error", stage: event?.scope === "action-resolution" ? "callback_error" : "render_error",
        component: "legacy-node" });
    }, [reportRuntimeFailure]);
    if (failure || !reference?.legacy || reference.availability !== "ready") return h("div", { className: "text-text/60 text-sm", role: "status" }, failure ?? "旧动态内容暂时不可用");
    if (!original) return h("div", { className: "text-text/60 text-sm", role: "status", "aria-busy": true }, "正在加载旧动态内容…");
    if (!parsed?.widget) return h("div", { className: "text-text/60 text-sm", role: "status" }, "旧动态内容格式无法读取");
    return h("div", { ref: container, className: "my-3", "data-dil-source-message-id": reference.sourceMessageId,
      "data-chatgpt-copy-reference": reference.index >= 0 ? reference.index : undefined, "data-markdown-copy": "contents" },
      h(original.Renderer, { key: reference.id, widget: parsed.widget, initialState, theme, streaming,
        disableExternalMedia, customCss: originalCss, errorMode: "soft", supportedClientActions: actionTypes,
        onLoad: handleLoad, onStateMutation: handleMutation, onAction: handleAction, onError: handleError,
        onSoftFailure: handleSoftFailure,
      }), runtimeFailures.length ? h("div", { className: "mt-2 text-text/60 text-sm", role: "status", "data-native-runtime-feedback": reference.id },
        "部分动态内容或资源未能完成。已显示的内容与控件保留。") : null,
      actionFailure ? h("div", { className: "mt-2 text-text/60 text-sm", role: "status" }, actionFailure) : null);
  };
}
