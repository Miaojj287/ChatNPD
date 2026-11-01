import { rCt as useOriginalScope } from "./app-shared-2cae01273bae.js";
import { AQn as initializeOriginalScopes, CQn as originalRouteScope, Rnt as originalDownloadBlob, Cat as closeOriginalRegistration, reaChatMcpAppsIdentityRevision } from "./app-initial-feb30b196d11.js";
import { i as initializeOriginalMcpApps, o as initializeOriginalInline, r as OriginalMcpApp, s as OriginalFrame, a as OriginalInline, t as OriginalInlineRequest } from "./widget-8367811f39d7.js";
import { r as initializeOriginalResource, n as selectOriginalResource } from "./resource-52711a0ee5f2.js";
import { registerChatMcpAppIdentity, revokeChatMcpAppIdentity, resolveChatMcpAppIdentity } from "./rea-chat-mcp-apps-identity.js";
import { checkedMcpAppSnapshot, cloneMcpAppPayload, LEGACY_MCP_APP_FOLLOW_UP, readMcpAppFollowUp, MCP_APP_MESSAGE_MAX_BYTES } from "./rea-chat-mcp-apps-core.js";
import { createMcpAppDownload, createMcpAppFileOpen } from "./rea-chat-mcp-app-files.js";
import { WK as openOriginalFile, UK as initializeOriginalFile, aot as originalFilePanelOpener } from "./app-initial-feb30b196d11.js";
import { createMcpAppResourceRefresh } from "./rea-chat-mcp-app-refresh.js";
import { reaRefreshMcpAppResource } from "./app-primary-7d7313419f84.js";
import { T6 as Button, D6 as initializeButton, cH as RefreshIcon } from "./app-shared-2cae01273bae.js";

export { readMcpAppFollowUp };
const SERVER_METHODS = new Set(["tools/list", "tools/call", "resources/read", "resources/list", "resources/templates/list", "resources/subscribe", "resources/unsubscribe", "prompts/list"]);
const INVALID_CONNECTION = new Set(["MCP_CONFIG_CHANGED", "MCP_CLOSED", "MCP_PROCESS", "MCP_RESPONSE", "MCP_LIMIT", "MCP_TIMEOUT", "MCP_NETWORK", "MCP_HTTP", "MCP_AUTH", "MCP_APP_SOURCE_CHANGED", "MCP_APP_SESSION", "MCP_APP_UNAVAILABLE"]);
const HOST_DISPLAY_MODES = Object.freeze(["inline", "fullscreen"]);

export function createChatMcpApps({ React }) {
  const h = React.createElement;

  // Electron recreates the guest when the native webview moves to the body's
  // global host. The original Frame already supports fullscreen positioning
  // and clipping inside its existing portal, so retain that DOM parent.
  function ChatFrame(props) {
    return h(OriginalFrame, { ...props, allowGlobalHost: false });
  }

  function OriginalPage({ snapshot, threadId, messageId, isCurrent, onFollowUp, onModelContextUpdate, onFailure, onClose }) {
    const scope = useOriginalScope(originalRouteScope);
    const current = React.useRef(isCurrent), callbacks = React.useRef({ onFollowUp, onModelContextUpdate });
    current.current = isCurrent; callbacks.current = { onFollowUp, onModelContextUpdate };
    const mounted = React.useRef(false), [registered, setRegistered] = React.useState(false), [closed, setClosed] = React.useState(false);
    const pending = React.useRef(new Set());
    const [latestResource, setLatestResource] = React.useState(null);
    const [refreshing, setRefreshing] = React.useState(false), [refreshError, setRefreshError] = React.useState(null);
    const notificationSinks = React.useRef(new Set());
    const checkCurrent = () => mounted.current && !closed && current.current() === true;
    React.useLayoutEffect(() => {
      mounted.current = true;
      let remove;
      try { remove = registerChatMcpAppIdentity({ ...snapshot, isCurrent: checkCurrent, onChange: () => scope.set(reaChatMcpAppsIdentityRevision, value => value + 1) }); setRegistered(true); }
      catch (error) { mounted.current = false; onFailure(error); }
      return () => {
        mounted.current = false;
        // The original retained Frame owns inline/fullscreen presentation.
        // This source still ends when its actual Chat page goes away.
        closeOriginalRegistration(scope, snapshot.sessionId);
        remove?.();
        for (const controller of pending.current) controller.abort();
        pending.current.clear();
        notificationSinks.current.clear();
      };
    }, [snapshot.sessionId]);
    React.useEffect(() => globalThis.electronBridge.reaChat.onEvent(event => {
      if (event?.type !== "mcp-app-notification" || event.sessionId !== snapshot.sessionId || event.threadId !== threadId || !checkCurrent()) return;
      for (const sink of notificationSinks.current) sink(event.notification);
    }), [snapshot.sessionId, threadId]);

    function assertActive() {
      if (!checkCurrent() || resolveChatMcpAppIdentity(snapshot.resourceIdentity.context) == null) throw Object.assign(Error("MCP 页面的聊天或工具连接已改变"), { code: "MCP_APP_SOURCE_CHANGED" });
    }
    const download = createMcpAppDownload({ assertActive, downloadBlob: originalDownloadBlob });
    initializeOriginalFile();
    const openFile = createMcpAppFileOpen({ assertActive,
      hasFilePanel: () => originalFilePanelOpener() != null,
      prepareFile: path => globalThis.electronBridge.reaChat.prepareMcpAppFile({ sessionId: snapshot.sessionId, path }),
      openFile: (path, signal) => new Promise((resolve, reject) => {
        const finish = error => { clearTimeout(timer); signal?.removeEventListener("abort", abort); error ? reject(error) : resolve(); };
        const abort = () => finish(signal.reason ?? new DOMException("打开文件已取消", "AbortError"));
        const timer = setTimeout(() => finish(Error("文件预览尚未确认，请查看右侧面板后重试")), 12000);
        signal?.addEventListener("abort", abort, { once: true });
        try {
          assertActive(); signal?.throwIfAborted();
          openOriginalFile({ scope, path, cwd: null, hostId: "local", openInSidePanel: true,
            sidePanelOptions: { fileOpenOrigin: "app" },
            onOpenTargetResolved: target => finish(target === null ? null : Error("当前文件未能在预览面板打开")) });
        } catch (error) { finish(error); }
      }) });
    const adapter = React.useMemo(() => ({
      chatnpdSessionId: snapshot.sessionId,
      // The original NNa treats a fixed adapter mode as an inline-only host.
      // Leave mode selection to the original session and its supported modes.
      forwardedRequestMethods: [...SERVER_METHODS, "ui/download-file", "openai/files/open", ...(onFollowUp ? ["ui/message"] : []), ...(onModelContextUpdate ? ["ui/update-model-context"] : [])],
      chatnpdHostCapabilities: { logging: {}, openLinks: {}, downloadFile: {}, serverResources: {}, serverTools: {},
        experimental: { "openai/files": {} },
        ...(onFollowUp ? { message: { text: {}, image: {}, resource: {}, resourceLink: {} } } : {}),
        ...(onModelContextUpdate ? { updateModelContext: { text: {}, image: {}, resource: {}, resourceLink: {}, structuredContent: {} } } : {}) },
      toolInfo: snapshot.toolInfo,
      assertActive,
      openFile,
      downloadBlob: download,
      connectNotificationSink(sink) {
        assertActive(); if (typeof sink !== "function") throw Error("插件通知入口无效");
        notificationSinks.current.add(sink); return () => notificationSinks.current.delete(sink);
      },
      async handleRequest(request, signal) {
        assertActive(); signal?.throwIfAborted();
        if (!request || typeof request.method !== "string") throw Error("MCP 页面请求无效");
        if (request.method === "ui/download-file") {
          // Preserve the structured-cloned Blob and original save path; JSON
          // cannot represent its bytes.
          download(request.params, signal);
          return {};
        }
        const controller = new AbortController(), requestId = crypto.randomUUID();
        const abort = () => {
          controller.abort(signal?.reason);
          if (SERVER_METHODS.has(request.method)) void globalThis.electronBridge.reaChat.cancelMcpAppRequest({ sessionId: snapshot.sessionId, requestId }).catch(() => {});
        };
        signal?.addEventListener("abort", abort, { once: true });
        if (signal?.aborted) abort();
        pending.current.add(controller);
        try {
          const params = cloneMcpAppPayload(request.params ?? {}, ["ui/message", "ui/update-model-context"].includes(request.method) ? MCP_APP_MESSAGE_MAX_BYTES : undefined);
          const ownRequest = { sessionId: snapshot.sessionId, requestId, source: snapshot.source, method: request.method, params, signal: controller.signal };
          let result;
          if (request.method === "ui/message" || request.method === LEGACY_MCP_APP_FOLLOW_UP) {
            readMcpAppFollowUp(ownRequest);
            const send = callbacks.current.onFollowUp;
            if (typeof send !== "function") throw Error("这个 MCP 页面的消息入口尚未连接");
            const sent = await send(ownRequest);
            result = sent === false ? { isError: true } : {};
          } else if (request.method === "ui/update-model-context") {
            const update = callbacks.current.onModelContextUpdate;
            if (typeof update !== "function") throw Error("这个 MCP 页面的聊天上下文入口尚未连接");
            result = await update(ownRequest);
          } else if (SERVER_METHODS.has(request.method)) {
            result = await globalThis.electronBridge.reaChat.requestMcpApp({ sessionId: snapshot.sessionId, requestId, method: request.method, params });
          } else throw Error(`这个 MCP 页面未提供 ${request.method}`);
          controller.signal.throwIfAborted(); assertActive();
          return result == null ? {} : cloneMcpAppPayload(result);
        } catch (error) {
          if (!checkCurrent() || INVALID_CONNECTION.has(error?.code)) { revokeChatMcpAppIdentity(snapshot.sessionId); onFailure(error); }
          throw error;
        } finally { pending.current.delete(controller); signal?.removeEventListener("abort", abort); }
      },
      onRequestClose() { closeOriginalRegistration(scope, snapshot.sessionId); revokeChatMcpAppIdentity(snapshot.sessionId); setClosed(true); onClose(); },
    }), [snapshot, onFollowUp != null, onModelContextUpdate != null]);

    const initialResource = React.useMemo(() => {
      initializeOriginalResource();
      const selected = selectOriginalResource(snapshot.resource);
      return selected?.kind === "dil" ? selected.htmlFallback ?? null : selected;
    }, [snapshot.resource]);
    const raw = latestResource ?? initialResource;
    const refetchResource = React.useMemo(() => createMcpAppResourceRefresh({
      api: globalThis.electronBridge.reaChat, snapshot, assertActive,
      selectResource: response => {
        initializeOriginalResource();
        const selected = selectOriginalResource(response);
        return selected?.kind === "dil" ? selected.htmlFallback ?? null : selected;
      },
      onResource: setLatestResource, pending: pending.current,
    }), [snapshot]);
    const resource = React.useMemo(() => ({ data: raw, error: raw?.html == null ? Error("这个工具没有返回可显示的 MCP 页面") : null, isLoading: false }), [raw]);
    if (closed) return null;
    const title = typeof snapshot.title === "string" ? snapshot.title : snapshot.toolInfo.title ?? snapshot.source.toolName;
    initializeButton();
    const refresh = async () => {
      if (refreshing) return;
      assertActive(); setRefreshing(true); setRefreshError(null);
      try { await reaRefreshMcpAppResource(scope, snapshot.sessionId); }
      catch (error) { if (checkCurrent()) setRefreshError(error.message ?? "插件页面刷新失败，原页面保持"); }
      finally { if (checkCurrent()) setRefreshing(false); }
    };
    return h(React.Fragment, null,
      registered && raw?.html != null ? h(OriginalMcpApp, { recipient: null, analyticsContext: { source: "local-chat", pluginId: null },
        resource, resourceIdentity: snapshot.resourceIdentity, refetchResource,
        hostId: "local", conversationId: threadId, mcpAppId: snapshot.sessionId, lifetime: "thread", server: snapshot.source.serverName,
        pluginId: null, fullSurface: false, globalSurface: false, hostedInThreadScrollLayout: false,
        hostDisplayModes: HOST_DISPLAY_MODES, legacyPreferredDisplayMode: "inline",
        mcpAppScope: { originResourceUri: snapshot.source.resourceUri, originTool: snapshot.source.toolName },
        toolArguments: snapshot.toolInput ?? {}, toolResult: snapshot.toolResult, mcpAppHostAdapter: adapter,
        sourceName: title, sidePanelTitle: title, title, Frame: ChatFrame }) : null,
      h(OriginalInlineRequest, { mcpAppId: snapshot.sessionId, isInlineRequested: registered && raw?.html != null }),
      h(OriginalInline, { resource, hostDisplayModes: HOST_DISPLAY_MODES, fullSurface: false, inlineSurface: "card", presentation: "inline", mcpAppId: snapshot.sessionId,
        pluginName: title, showLoadingStatus: true, onRetryResourceRead: () => onFailure(Error("MCP 页面需要重新打开")) }),
      h("div", { className: "flex items-center justify-end gap-2", "data-chatnpd-mcp-app-actions": snapshot.sessionId },
        refreshError ? h("span", { role: "alert", className: "text-sm text-danger" }, refreshError) : null,
        h(Button, { type: "button", color: "ghost", size: "compact", uniform: true, loading: refreshing, disabled: refreshing,
          "aria-label": "刷新插件页面", title: "刷新插件页面", onClick: refresh }, h(RefreshIcon, {}))));
  }

  function AppCard({ app, message, threadId, isCurrent, onFollowUp, onModelContextUpdate }) {
    const api = globalThis.electronBridge?.reaChat;
    const current = React.useRef(isCurrent); current.current = isCurrent;
    const [state, setState] = React.useState({ snapshot: null, error: null, loading: true });
    const [attempt, setAttempt] = React.useState(0);
    const previousStatus = React.useRef(message.status);
    const owned = React.useRef(null), active = React.useRef(false);
    const close = React.useCallback(() => {
      const sessionId = owned.current; owned.current = null;
      if (sessionId) { revokeChatMcpAppIdentity(sessionId); void api?.closeMcpApp?.({ sessionId }).catch(() => {}); }
    }, [api]);
    React.useEffect(() => {
      active.current = true; let cancelled = false;
      close(); setState({ snapshot: null, error: null, loading: true });
      if (typeof api?.openMcpApp !== "function" || typeof api?.requestMcpApp !== "function" || typeof api?.closeMcpApp !== "function") {
        setState({ snapshot: null, error: Error("本应用的 MCP 页面连接入口尚未加载"), loading: false });
        return () => { active.current = false; };
      }
      void api.openMcpApp({ id: threadId, messageId: message.id, callId: app.callId }).then(value => {
        if (cancelled || current.current() !== true) { if (value?.sessionId) void api.closeMcpApp({ sessionId: value.sessionId }).catch(() => {}); return; }
        let snapshot;
        try { snapshot = checkedMcpAppSnapshot(value, { threadId, messageId: message.id, callId: app.callId }); }
        catch (error) { if (value?.sessionId) void api.closeMcpApp({ sessionId: value.sessionId }).catch(() => {}); throw error; }
        owned.current = snapshot.sessionId; setState({ snapshot, error: null, loading: false });
      }).catch(error => { if (!cancelled) setState({ snapshot: null, error, loading: false }); });
      return () => { cancelled = true; active.current = false; close(); };
    }, [api, threadId, message.id, app.callId, app.resourceUri, app.connectionRevision, app.clientGeneration, attempt]);
    React.useEffect(() => api?.onEvent?.(event => {
      if (event?.type !== "mcp-app-closed" || event.sessionId !== owned.current) return;
      close(); if (active.current) setState({ snapshot: null, error: Error(event.message ?? "MCP 页面连接已结束"), loading: false });
    }), [api, close]);
    React.useEffect(() => {
      const previous = previousStatus.current; previousStatus.current = message.status;
      if (previous === "streaming" && message.status !== "streaming" && !state.snapshot && state.error?.code === "MCP_BUSY") setAttempt(value => value + 1);
    }, [message.status, state.snapshot, state.error]);
    const failure = React.useCallback(error => { close(); if (active.current) setState({ snapshot: null, error: error instanceof Error ? error : Error("MCP 页面操作失败"), loading: false }); }, [close]);
    const placeholderId = `chatnpd-mcp-${app.callId}`;
    const contents = state.snapshot ? h(OriginalPage, { key: state.snapshot.sessionId, snapshot: state.snapshot, threadId, messageId: message.id,
      isCurrent: () => active.current && current.current() === true && owned.current === state.snapshot.sessionId,
      onFollowUp, onModelContextUpdate, onFailure: failure, onClose: close })
      : h(OriginalInline, { resource: { data: null, error: state.error, isLoading: state.loading }, hostDisplayModes: HOST_DISPLAY_MODES, fullSurface: false,
        inlineSurface: "card", presentation: "inline", mcpAppId: placeholderId, pluginName: app.title ?? app.toolName,
        onRetryResourceRead: () => setAttempt(value => value + 1) });
    // The original fullscreen tab and the surrounding shell must share their
    // real visual scopes. A Chat UUID remains an explicit backend identity;
    // giving it a separate Work scope hides the tab from the surrounding UI.
    return contents;
  }

  return function ChatMcpApps({ message, threadId, isCurrent, onFollowUp, onModelContextUpdate }) {
    initializeOriginalScopes(); initializeOriginalMcpApps(); initializeOriginalInline(); initializeOriginalResource();
    if (message?.role !== "assistant" || !Array.isArray(message.mcpApps) || typeof isCurrent !== "function") return null;
    const calls = new Set();
    const apps = message.mcpApps.filter(app => app?.version === 1 && typeof app.callId === "string" && app.threadId === threadId && app.messageId === message.id
      && typeof app.resourceUri === "string" && app.resourceUri.startsWith("ui://") && !calls.has(app.callId) && (calls.add(app.callId), true)).slice(0, 64);
    return h(React.Fragment, null, apps.map(app => h(AppCard, { key: app.callId, app, message, threadId, isCurrent, onFollowUp, onModelContextUpdate })));
  };
}
