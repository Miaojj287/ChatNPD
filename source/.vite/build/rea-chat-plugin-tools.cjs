"use strict";
const { spawn } = require("node:child_process");
const { createHash, randomUUID } = require("node:crypto");
const { createAppMcpRegistry } = require("./rea-mcp-config.cjs");
const { readMcpConfig, mcpClient } = require("./rea-chat-tools.cjs");
const { createChatToolClientPool } = require("./rea-chat-tool-client-pool.cjs");
const { readResourceUri, normalizeResource, uiDescriptor, displayTool, validateBinding } = require("./rea-chat-mcp-app-resource.cjs");
const { catalogRequest, requireCatalogCapability, catalogPage } = require("./rea-chat-mcp-catalog.cjs");
const { createMcpResourceNotifications } = require("./rea-chat-mcp-notifications.cjs");
const MAX_BYTES = 1024 * 1024, PROTOCOL = "2025-03-26";
const fail = (code, message) => Object.assign(Error(message), { code });
const hash = value => createHash("sha256").update(value).digest("hex");
const record = value => value !== null && typeof value === "object" && !Array.isArray(value);
const checkAbort = signal => { if (signal?.aborted) throw signal.reason ?? fail("ABORTED", "工具操作已停止"); };

function bounded(value, maximum = MAX_BYTES) {
  const json = JSON.stringify(value);
  if (typeof json !== "string" || Buffer.byteLength(json) > maximum) throw fail("MCP_LIMIT", "插件内容超过大小限制，请缩小范围");
  return JSON.parse(json);
}
function stableArguments(value) {
  if (Array.isArray(value)) return value.map(stableArguments);
  if (record(value)) return Object.fromEntries(Object.keys(value).sort().map(key => [key, stableArguments(value[key])]));
  return value;
}
function sanitized(value, secrets) {
  const hide = text => { let result = text; for (const secret of secrets) if (typeof secret === "string" && secret.length >= 4) result = result.split(secret).join("[已隐藏连接凭据]"); return result; };
  const visit = item => typeof item === "string" ? hide(item) : Array.isArray(item) ? item.map(visit) : record(item) ? Object.fromEntries(Object.entries(item).map(([key, child]) => [hide(key), visit(child)])) : item;
  return bounded(visit(value));
}
function selection(registry, input) {
  if (!Array.isArray(input) || input.length > 16 || input.some(name => typeof name !== "string" || !name || name.length > 200 || /[\0\r\n]/.test(name)))
    throw fail("MCP_SELECTION", "请选择最多16个本应用已配置的工具连接");
  const names = [...new Set(input)];
  for (const name of names) {
    const config = registry.connection(name);
    if (!config || config.entry.enabled === false || typeof config.entry.url !== "string" && typeof config.entry.command !== "string")
      throw fail("MCP_SELECTION", `工具连接“${name}”未配置、已停用或不支持`);
  }
  return names;
}

/** The child is created only after the user selected its existing app-owned
 * connection. No shell, external config fallback or credential import. */
function stdioConfiguration(entry) {
  if (typeof entry.command !== "string" || !entry.command || entry.command.length > 4096 || /[\0\r\n]/.test(entry.command)
      || !Array.isArray(entry.args ?? []) || (entry.args ?? []).length > 128
      || (entry.args ?? []).some(arg => typeof arg !== "string" || arg.length > 16384 || arg.includes("\0"))) throw fail("MCP_CONFIG", "插件启动命令或参数无效");
  const env = Object.fromEntries(["PATH", "HOME", "TMPDIR", "LANG", "LC_ALL", "SYSTEMROOT", "COMSPEC"].filter(k => process.env[k] != null).map(k => [k, process.env[k]]));
  if (entry.env_vars != null && !Array.isArray(entry.env_vars)) throw fail("MCP_CONFIG", "插件环境变量列表无效");
  for (const name of entry.env_vars ?? []) {
    if (typeof name !== "string" || !/^[A-Za-z_][A-Za-z0-9_]*$/.test(name)) throw fail("MCP_CONFIG", "插件环境变量名称无效");
    if (process.env[name] != null) env[name] = process.env[name];
  }
  if (entry.env != null && !record(entry.env)) throw fail("MCP_CONFIG", "插件环境变量格式无效");
  for (const [name, value] of Object.entries(entry.env ?? {})) {
    if (!/^[A-Za-z_][A-Za-z0-9_]*$/.test(name) || typeof value !== "string" || value.includes("\0") || value.length > 32768) throw fail("MCP_CONFIG", "插件环境变量无效");
    env[name] = value;
  }
  const cwd = typeof entry.cwd === "string" ? require("node:path").resolve(entry.cwd) : process.cwd();
  return { command: entry.command, args: entry.args ?? [], env, cwd,
    secrets: [...Object.values(entry.env ?? {}), ...(entry.env_vars ?? []).map(name => process.env[name]).filter(Boolean)] };
}
function stdioClient(entry, assertCurrent, { configuration = stdioConfiguration(entry), threadId = null } = {}) {
  const { env, secrets } = configuration, pending = new Map();
  let child, buffer = "", nextId = 1, closed = false, initialization, toolList, listing, exitPromise = Promise.resolve(), closeTimer = null, forceClosed = false, closeWait = null, closeOutcome = null;
  const ownProcessGroup = process.platform !== "win32";
  let resourcesSupported = false, catalogCapabilities = null;
  const resourceNotifications = createMcpResourceNotifications({ send: (method, params, signal) => send(method, { ...params, ...contextMeta() }, signal), initialize, supported: () => catalogCapabilities?.resources?.subscribe === true,
    prepareNotifications: async () => {}, sanitize: value => sanitized(value, secrets), assertCurrent });
  const contextMeta = () => threadId ? { _meta: { thread_id: threadId, threadId } } : {};
  const rejectPending = reason => { for (const item of pending.values()) item.reject(reason); pending.clear(); };
  const rejectRequests = message => {
    if (message?.id != null && typeof message.method === "string") child.stdin.write(JSON.stringify({ jsonrpc: "2.0", id: message.id,
      error: { code: -32601, message: "This Chat client does not provide server-initiated requests" } }) + "\n");
  };
  function start() {
    if (closed) throw fail("MCP_CLOSED", "插件连接已关闭");
    if (child) return;
    assertCurrent();
    child = spawn(configuration.command, configuration.args, { env, cwd: configuration.cwd, detached: ownProcessGroup, shell: false, stdio: ["pipe", "pipe", "pipe"], windowsHide: true });
    exitPromise = new Promise(resolve => child.once("close", () => { clearTimeout(closeTimer); closeTimer = null; resolve(); }));
    child.stdout.setEncoding("utf8");
    child.stdout.on("data", chunk => {
      buffer += chunk;
      if (Buffer.byteLength(buffer) > 2 * MAX_BYTES) { rejectPending(fail("MCP_LIMIT", "插件返回的内容过大")); close(); return; }
      let end;
      while ((end = buffer.indexOf("\n")) >= 0) {
        const line = buffer.slice(0, end).trim(); buffer = buffer.slice(end + 1); if (!line) continue;
        let message; try { message = JSON.parse(line); } catch { rejectPending(fail("MCP_RESPONSE", "插件返回了无效协议内容")); close(); return; }
        if (message?.jsonrpc !== "2.0") continue;
        const item = pending.get(message.id);
        if (!item) {
          if (message.id == null && typeof message.method === "string") {
            if (message.method === "notifications/tools/list_changed") toolList = null;
            try { resourceNotifications.publish(message); }
            catch { rejectPending(fail("MCP_RESPONSE", "插件更新通知无效或过大")); void close(); return; }
          } else rejectRequests(message);
          continue;
        }
        pending.delete(message.id);
        if (message.error != null) item.reject(fail("MCP_REMOTE_ERROR", "插件操作失败，请检查连接和权限"));
        else if (!Object.hasOwn(message, "result")) item.reject(fail("MCP_RESPONSE", "插件结果不完整"));
        else item.resolve(message.result);
      }
    });
    // Drain private process diagnostics without publishing secret-bearing logs.
    child.stderr.on("data", () => {});
    child.stdin.on("error", () => { rejectPending(fail("MCP_PROCESS", "插件输入连接已关闭")); void close(); });
    child.on("error", () => rejectPending(fail("MCP_PROCESS", "插件进程无法启动，请检查已配置命令")));
    child.on("exit", () => { const error = fail("MCP_PROCESS", "插件进程已退出，操作结果未确认"); closed = true; resourceNotifications.fail(error); rejectPending(error); });
  }
  function signalOwned(signal) {
    if (!child || child.exitCode != null || child.signalCode != null) return;
    try { if (ownProcessGroup && Number.isInteger(child.pid)) process.kill(-child.pid, signal); else child.kill(signal); }
    catch (error) { if (error.code !== "ESRCH") try { child.kill(signal); } catch {} }
  }
  function close({ force = false } = {}) {
    resourceNotifications.close();
    if (!closed) { closed = true; rejectPending(fail("MCP_CLOSED", "插件连接已关闭")); child?.stdin.end(); }
    if (child && child.exitCode == null && child.signalCode == null) {
      if (force && !forceClosed) { forceClosed = true; clearTimeout(closeTimer); closeTimer = null; signalOwned("SIGKILL"); }
      else if (!forceClosed && !closeTimer) { signalOwned("SIGTERM"); closeTimer = setTimeout(() => signalOwned("SIGKILL"), 1500); closeTimer.unref(); }
    }
    if (!closeWait) closeWait = new Promise(resolve => {
      let done = false;
      const finish = outcome => { if (done) return; done = true; clearTimeout(deadline); closeOutcome = outcome; resolve(outcome); };
      const deadline = setTimeout(() => {
        const leaderActive = child != null && child.exitCode == null && child.signalCode == null;
        if (leaderActive) signalOwned("SIGKILL");
        clearTimeout(closeTimer); closeTimer = null;
        child?.stdin.destroy(); child?.stdout.destroy(); child?.stderr.destroy();
        finish({ confirmed: false, leaderExitObserved: !leaderActive, descendantCoverage: "unconfirmed" });
      }, 2000); deadline.unref();
      exitPromise.then(() => finish({ confirmed: true, leaderExitObserved: true, descendantCoverage: ownProcessGroup ? "owned-group-signaled-not-independently-inventoried" : "leader-only" }));
    });
    return closeWait;
  }
  async function send(method, params, signal, notification = false) {
    checkAbort(signal); assertCurrent(); start();
    const id = nextId++, message = bounded({ jsonrpc: "2.0", ...notification ? {} : { id }, method, ...params == null ? {} : { params } });
    if (notification) { child.stdin.write(JSON.stringify(message) + "\n"); return null; }
    return new Promise((resolve, reject) => {
      const finish = fn => value => { clearTimeout(timer); signal?.removeEventListener("abort", abort); pending.delete(id); fn(value); };
      const abort = () => { finish(reject)(signal.reason ?? fail("ABORTED", "工具操作已停止")); close(); };
      const timer = setTimeout(() => { finish(reject)(fail("MCP_TIMEOUT", "插件操作超时，结果未确认；没有自动重试")); close(); }, 30000);
      timer.unref();
      pending.set(id, { resolve: finish(resolve), reject: finish(reject) });
      signal?.addEventListener("abort", abort, { once: true });
      child.stdin.write(JSON.stringify(message) + "\n");
    });
  }
  async function initialize(signal) {
    initialization ??= (async () => {
      const result = await send("initialize", { protocolVersion: PROTOCOL, capabilities: {}, clientInfo: { name: "chatnpd-chat-plugins", version: "1" } }, signal);
      if (!record(result) || typeof result.protocolVersion !== "string" || result.capabilities?.tools == null) throw fail("MCP_TOOLS", "插件没有提供工具目录");
      resourcesSupported = result.capabilities?.resources != null;
      catalogCapabilities = result.capabilities;
      await send("notifications/initialized", null, signal, true);
    })();
    await initialization;
  }
  async function descriptions(signal) {
    await initialize(signal);
    if (!toolList) await refreshDescriptions(signal);
    return sanitized(bounded(toolList), secrets);
  }
  async function refreshDescriptions(signal) {
    await initialize(signal);
    listing ??= (async () => {
      const list = []; let cursor;
      for (let page = 0; page < 6; page++) {
        const result = await send("tools/list", cursor ? { cursor } : {}, signal);
        if (!Array.isArray(result.tools) || result.tools.length > 1000) throw fail("MCP_TOOLS", "插件工具目录无效或过大");
        list.push(...result.tools); if (list.length > 1000) throw fail("MCP_TOOLS", "插件工具目录超过1000项");
        if (result.nextCursor == null) { toolList = list; return; }
        cursor = result.nextCursor; if (typeof cursor !== "string" || cursor.length > 4096) throw fail("MCP_TOOLS", "插件目录游标无效");
      }
      throw fail("MCP_TOOLS", "插件工具目录分页超过本次范围");
    })().finally(() => { listing = null; });
    await listing; return sanitized(bounded(toolList), secrets);
  }
  return { descriptions, refreshDescriptions, close, sanitize: value => sanitized(value, secrets),
    registerResourceOwner: (id, notify, failure) => resourceNotifications.registerOwner(id, notify, failure),
    subscribeResource: (id, uri, signal) => resourceNotifications.subscribe(id, uri, signal),
    unsubscribeResource: (id, uri, signal) => resourceNotifications.unsubscribe(id, uri, signal),
    releaseResourceOwner: id => resourceNotifications.releaseOwner(id),
    async readCatalog(method, params, signal) {
      const input = catalogRequest(method, params); await initialize(signal); requireCatalogCapability(method, catalogCapabilities);
      return catalogPage(method, sanitized(bounded(await send(method, { ...input, ...(threadId ? { _meta: { ...input._meta, ...contextMeta()._meta } } : {}) }, signal)), secrets));
    },
    async readResource(uri, signal) { readResourceUri(uri); await initialize(signal); if (!resourcesSupported) throw fail("MCP_RESOURCES", "所选插件没有声明页面资源读取能力"); return normalizeResource(sanitized(bounded(await send("resources/read", { uri, ...contextMeta() }, signal)), secrets)); },
    status: () => ({ closed, pid: child?.pid ?? null, ownedProcessGroup: ownProcessGroup, exited: child == null || child.exitCode != null || child.signalCode != null, cleanupUnconfirmed: closeOutcome?.confirmed === false }), async call(name, args, signal) {
    const list = await descriptions(signal); if (!list.some(tool => tool.name === name)) throw fail("MCP_TOOL_MISSING", "插件目录已没有所需工具");
    const result = await send("tools/call", { name, arguments: args, ...contextMeta() }, signal);
    checkAbort(signal); assertCurrent();
    if (!record(result)) throw fail("MCP_RESPONSE", "插件返回格式无效");
    return sanitized(bounded(result), secrets);
  } };
}

function createChatPluginClientPool({ home, fetchImpl = fetch, watch = true } = {}) {
  const registry = createAppMcpRegistry({ home });
  const readConnection = name => {
    const configured = registry.connection(name); if (!configured || configured.entry.enabled === false) return null;
    const entry = configured.entry;
    if (typeof entry.url === "string") {
      const config = readMcpConfig(registry, name); if (!config?.supported || !config.enabled) return null;
      return { revision: hash(JSON.stringify(stableArguments({ entry, url: config.url, headers: config.headers }))), entry, config, kind: "http", origin: new URL(config.url).origin };
    }
    const configuration = stdioConfiguration(entry);
    return { revision: hash(JSON.stringify(stableArguments({ entry, configuration }))), entry, configuration, kind: "stdio" };
  };
  return createChatToolClientPool({ home, readConnection, watch,
    makeClient: (configured, assertCurrent, { chatId }) => configured.kind === "http"
      ? mcpClient(configured.config, fetchImpl, assertCurrent, { serverName: "所选插件", allTools: true, threadId: chatId })
      : stdioClient(configured.entry, assertCurrent, { configuration: configured.configuration, threadId: chatId }) });
}

function createChatPluginTools({ home, selectedConnections = [], researchTools, signal, fetchImpl = fetch, confirm, clientPool = null, chatId, requestId } = {}) {
  const registry = createAppMcpRegistry({ home }), names = selection(registry, selectedConnections), records = new Map(), clients = [];
  let discovered, discoveryFailures = [];
  const denied = new Set(), writeAttempts = new Set();
  const close = () => { for (const client of clients) clientPool ? client.release?.() : void client.close?.(); };
  async function prepareConnection(name) {
    checkAbort(signal); const configured = registry.connection(name); if (!configured) throw fail("MCP_SELECTION", "工具连接已被删除"); let entry = configured.entry;
    let assertCurrent = () => { const now = registry.connection(name); if (!now || now.entry.enabled === false || now.revision !== configured.revision) throw fail("MCP_CONFIG_CHANGED", "工具连接在本回合期间变化，请重新发起请求"); };
    const client = clientPool ? await clientPool.acquire({ chatId, serverName: name, requestId, signal })
      : typeof entry.url === "string" ? mcpClient(readMcpConfig(registry, name), fetchImpl, assertCurrent, { serverName: name, allTools: true }) : stdioClient(entry, assertCurrent);
    if (clientPool) { assertCurrent = client.assertCurrent; entry = { ...entry, enabled_tools: client.toolFilters.enabledTools, disabled_tools: client.toolFilters.disabledTools }; }
    clients.push(client);
    const discoverySignal = AbortSignal.any([AbortSignal.timeout(12000), ...(signal ? [signal] : [])]);
    return { entry, assertCurrent, client, tools: await client.descriptions(discoverySignal) };
  }
  async function discover() {
    if (discovered) return discovered;
    const definitions = [...(await researchTools?.definitions?.() ?? [])];
    const prepared = new Map(); let next = 0;
    await Promise.all(Array.from({ length: Math.min(4, names.length) }, async () => {
      while (next < names.length && !signal?.aborted) { const name = names[next++];
        try { prepared.set(name, { value: await prepareConnection(name) }); }
        catch (error) { prepared.set(name, { error }); }
      }
    }));
    checkAbort(signal);
    for (const name of names) {
      try {
        const ready = prepared.get(name); if (ready.error) throw ready.error;
        const { entry, assertCurrent, client, tools } = ready.value;
        const include = Array.isArray(entry.enabled_tools) ? new Set(entry.enabled_tools) : null, exclude = new Set(entry.disabled_tools ?? []);
        for (const tool of tools) {
          if (typeof tool?.name !== "string" || !tool.name || tool.name.length > 200 || include && !include.has(tool.name) || exclude.has(tool.name)) continue;
          if (!record(tool.inputSchema) || tool.inputSchema.type !== "object") continue;
          const alias = `mcp_${hash(JSON.stringify([name, tool.name])).slice(0,40)}`;
          if (records.has(alias)) continue;
          const clean = bounded({ name: alias, description: `${name} / ${tool.name}: ${typeof tool.description === "string" ? tool.description.slice(0,6000) : "该插件提供的工具"}`,
            parameters: tool.inputSchema, label: `${name} / ${tool.name}` }, 65536);
          records.set(alias, { serverName: name, toolName: tool.name, client, assertCurrent,
            displayTool: displayTool(tool), uiDescriptor: uiDescriptor(tool._meta),
            requiresConfirmation: tool.annotations?.readOnlyHint !== true || tool.annotations?.destructiveHint === true });
          definitions.push(clean);
          if (definitions.length > 256 || Buffer.byteLength(JSON.stringify(definitions)) > 512 * 1024) throw fail("MCP_TOOLS", "本次选择的工具目录过大，请减少连接或在MCP设置中限制工具");
        }
      } catch (error) {
        if (signal?.aborted) throw error;
        // A failed connection does not disable the chat's other tools.
        for (const [alias, record] of records) if (record.serverName === name) records.delete(alias);
        for (let index=definitions.length-1;index>=0;index--) if (definitions[index].name.startsWith("mcp_") && !records.has(definitions[index].name)) definitions.splice(index,1);
        discoveryFailures.push({ connection: name, message: error.code ? error.message : "插件工具目录暂时无法读取" });
      }
    }
    return discovered = definitions;
  }
  return { definitions: discover, discoveryFailures: () => discoveryFailures.map(item => ({ ...item })), close,
    async execute(alias, args, options) {
      const selected = records.get(alias);
      if (!selected) return researchTools.execute(alias, args, options);
      checkAbort(options?.signal ?? signal); selected.assertCurrent();
      if (!record(args)) throw fail("MCP_ARGUMENTS", "插件工具参数须为对象");
      const input = bounded(args, 32768);
      const attemptKey = `${alias}:${hash(JSON.stringify(stableArguments(input)))}`;
      if (selected.requiresConfirmation) {
        if (denied.has(alias) || writeAttempts.has(attemptKey)) return { ok: false, status: "unavailable", error: "tool_not_approved", message: "本回合不重复已拒绝或已尝试的插件操作，请等待用户发出新的指示" };
        if (typeof confirm !== "function" || await confirm({ serverName: selected.serverName, toolName: selected.toolName, arguments: selected.client.sanitize(input), signal: options?.signal ?? signal }) !== true) {
          denied.add(alias);
          return { ok: false, status: "unavailable", error: "tool_not_approved", message: "你没有允许这次插件操作，工具未执行" };
        }
      }
      checkAbort(options?.signal ?? signal); selected.assertCurrent();
      if (selected.requiresConfirmation) writeAttempts.add(attemptKey);
      options?.onProgress?.({ label: `正在调用 ${selected.serverName} / ${selected.toolName}` });
      const callSignal = AbortSignal.any([AbortSignal.timeout(30000), ...((options?.signal ?? signal) ? [options?.signal ?? signal] : [])]);
      const result = await selected.client.call(selected.toolName, input, callSignal);
      const toolInput = selected.client.sanitize(input), resultDescriptor = uiDescriptor(result._meta);
      const resource = resultDescriptor.resourceUri ?? selected.uiDescriptor.resourceUri;
      const mcpApp = result.isError !== true && resource && clientPool && typeof options?.toolCallId === "string" && typeof options?.assistantId === "string"
        ? validateBinding({ version: 1, threadId: chatId, messageId: options.assistantId, callId: options.toolCallId,
          serverName: selected.serverName, toolName: selected.toolName, resourceUri: resource,
          invocationResourceUri: selected.uiDescriptor.resourceUri, connectionRevision: selected.client.connectionRevision,
          clientGeneration: selected.client.generation, toolMeta: selected.uiDescriptor.meta, resultMeta: resultDescriptor.meta }) : null;
      return { ok: result.isError !== true, status: result.isError === true ? "error" : "complete", connection: selected.serverName, tool: selected.toolName,
        retrievedAt: new Date().toISOString(), result, toolInput, displayTool: selected.displayTool, ...(mcpApp ? { mcpApp } : {}),
        ...result.isError === true ? { message: "插件返回操作失败，请查看返回说明" } : {} };
    } };
}

/** Root verifies this binding against saved message/research and current
 * selection before opening. This layer never accepts an arbitrary host/server
 * from an App request, and never restarts the original tool invocation. */
async function openChatMcpAppClient({ clientPool, binding: source, isCurrent, signal, requestId, confirm, onNotification, onNotificationFailure } = {}) {
  const binding = validateBinding(source);
  if (typeof isCurrent !== "function" || !clientPool?.openClient || !clientPool?.withBoundClient) throw fail("MCP_APP_SOURCE", "插件页面当前来源尚未登记");
  const lifetime = new AbortController(), requests = new Set(); let closed = false;
  const check = () => { checkAbort(signal); checkAbort(lifetime.signal); if (closed || isCurrent() !== true) throw fail("MCP_APP_SOURCE_CHANGED", "插件页面的当前聊天或来源已变化"); };
  check();
  const identity = await clientPool.openClient({ chatId: binding.threadId, serverName: binding.serverName, connectionRevision: binding.connectionRevision, requestId, signal });
  check();
  const actualBinding = { ...binding, clientGeneration: identity.clientGeneration, connectionRevision: identity.connectionRevision };
  const bound = operationSignal => ({ chatId: binding.threadId, serverName: binding.serverName, connectionRevision: actualBinding.connectionRevision,
    clientGeneration: actualBinding.clientGeneration, signal: operationSignal });
  const toolsFor = client => client.descriptions().then(tools => tools.filter(tool =>
    typeof tool?.name === "string" && (!client.toolFilters.enabledTools || client.toolFilters.enabledTools.includes(tool.name)) && !client.toolFilters.disabledTools.includes(tool.name)).map(displayTool));
  const openingSignal = AbortSignal.any([AbortSignal.timeout(12000), lifetime.signal, ...(signal ? [signal] : [])]);
  const tools = await clientPool.withBoundClient(bound(openingSignal), toolsFor);
  const tool = tools.find(item => item.name === binding.toolName);
  if (!tool) throw fail("MCP_APP_TOOL_CHANGED", "插件页面的来源工具已停用或删除");
  const currentDescriptor = uiDescriptor(tool._meta);
  if (binding.invocationResourceUri != null && currentDescriptor.resourceUri !== binding.invocationResourceUri) throw fail("MCP_APP_TOOL_CHANGED", "插件页面的工具模板已变化，请重新执行来源工具");
  check();
  await clientPool.withBoundClient(bound(openingSignal), client => client.registerResourceOwner(requestId, notification => {
    check(); if (typeof onNotification === "function") onNotification(notification);
  }, error => { check(); onNotificationFailure?.(error); }));
  return { binding: actualBinding, tool, tools, httpOrigin: identity.httpOrigin ?? null, identity: {
    transport: identity.transport, connectionRevision: identity.connectionRevision, clientGeneration: identity.clientGeneration },
    close() {
      if (closed) return Promise.resolve();
      closed = true; lifetime.abort(fail("MCP_APP_CLOSED", "插件页面已关闭"));
      return clientPool.releaseResourceOwner({ ...bound(), ownerId: requestId });
    },
    async request({ method, params = {}, requestId: operationId, signal: operationSignal } = {}) {
      check();
      if (!["resources/read","resources/list","resources/templates/list","resources/subscribe","resources/unsubscribe","prompts/list","tools/list","tools/call"].includes(method) || !record(params) || typeof operationId !== "string" || !operationId || operationId.length > 256 || /[\0\r\n]/.test(operationId)) throw fail("MCP_APP_REQUEST", "插件页面操作无效");
      if (requests.has(operationId)) throw fail("MCP_APP_REPLAY", "此插件页面操作已处理，不会重复执行");
      requests.add(operationId);
      const callSignal = AbortSignal.any([AbortSignal.timeout(30000), lifetime.signal, ...(signal ? [signal] : []), ...(operationSignal ? [operationSignal] : [])]);
      if (method === "resources/subscribe" || method === "resources/unsubscribe") {
        readResourceUri(params.uri); if (Object.keys(params).some(key => key !== "uri")) throw fail("MCP_APP_REQUEST", "插件订阅参数无效");
        const result = await clientPool.withBoundClient(bound(callSignal), client => method === "resources/subscribe"
          ? client.subscribeResource(requestId, params.uri) : client.unsubscribeResource(requestId, params.uri));
        check(); return result;
      }
      if (method === "resources/read") {
        readResourceUri(params.uri); if (Object.keys(params).some(key => key !== "uri")) throw fail("MCP_APP_RESOURCE_FORBIDDEN", "本页面不能覆盖资源读取的来源参数");
        const result = await clientPool.withBoundClient(bound(callSignal), client => client.readResource(params.uri)); check(); return result;
      }
      if (["resources/list","resources/templates/list","prompts/list"].includes(method)) {
        const input = catalogRequest(method, params);
        const result = await clientPool.withBoundClient(bound(callSignal), client => client.readCatalog(method, input)); check(); return result;
      }
      if (method === "tools/list") { if (Object.keys(params).length) throw fail("MCP_APP_REQUEST", "本页面工具目录无需额外参数"); const current = await clientPool.withBoundClient(bound(callSignal), toolsFor); check(); return { tools: current }; }
      if (Object.keys(params).some(key => !["name","arguments"].includes(key)) || typeof params.name !== "string" || !params.name || params.name.length > 200 || !record(params.arguments ?? {})) throw fail("MCP_APP_ARGUMENTS", "插件页面工具参数无效");
      const input = bounded(params.arguments ?? {},32768);
      const directory = await clientPool.withBoundClient(bound(callSignal), toolsFor); check();
      const chosen = directory.find(item => item.name === params.name);
      if (!chosen) throw fail("MCP_APP_TOOL_CHANGED", "本页面没有获准使用这个当前工具");
      if (chosen.annotations?.readOnlyHint !== true || chosen.annotations?.destructiveHint === true) {
        if (typeof confirm !== "function" || await confirm({ serverName: binding.serverName, toolName: chosen.name, arguments: input, signal: callSignal }) !== true) throw fail("MCP_APP_NOT_APPROVED", "这次插件页面操作没有获得允许，工具未执行");
      }
      check(); const result = await clientPool.withBoundClient(bound(callSignal), client => client.call(chosen.name, input)); check(); return result;
    } };
}

function createToolApprovalBroker({ ipcMain, trusted }) {
  const pending = new Map(), completedPhone = new Map();
  ipcMain.handle("rea:chat:tool-approval", (event, input) => {
    trusted(event);
    if (!record(input) || typeof input.token !== "string" || typeof input.approved !== "boolean" && input.shown !== true) throw fail("MCP_APPROVAL", "插件确认内容无效");
    const current = pending.get(input.token);
    if (!current || current.sender !== event.sender) throw fail("MCP_APPROVAL", "这次插件确认已结束或属于另一个窗口");
    if (input.shown === true && input.approved === undefined) current.shown();
    else current.finish(input.approved); return true;
  });
  return {
    phoneSnapshot(threadId, requestId) {
      if (typeof requestId !== "string") return [];
      return [...pending.values()].filter(row => row.threadId === threadId && row.requestId === requestId && !row.mcpAppSource)
        .map(row => { row.shown(); return { approvalId: row.phoneId, turnId: row.requestId, serverName: row.serverName,
          toolName: row.toolName, arguments: row.args, expiresAt: row.expiresAt }; });
    },
    phoneDecide({ threadId, requestId, approvalId, approved }) {
      if (typeof approved !== "boolean" || !/^[0-9a-f-]{36}$/i.test(approvalId ?? "")) throw fail("MCP_APPROVAL", "手机审批内容无效");
      const old = completedPhone.get(approvalId);
      if (old) {
        if (old.threadId !== threadId || old.requestId !== requestId || old.approved !== approved) throw fail("MCP_APPROVAL", "这条审批已经结束，不能改作其它决定");
        return { handled: true, duplicate: true, approved, approvalId, turnId: requestId };
      }
      const row = [...pending.values()].find(row => row.phoneId === approvalId && row.threadId === threadId && row.requestId === requestId && !row.mcpAppSource);
      if (!row || row.expiresAt <= Date.now() || row.sender.isDestroyed()) throw fail("MCP_APPROVAL", "这条手机审批已过期或不属于当前回复，工具未获得新许可");
      row.finish(approved);
      return { handled: true, duplicate: false, approved, approvalId, turnId: requestId };
    },
    request({ sender, threadId, requestId, serverName, toolName, arguments: args, signal, mcpAppSource, phoneControlled = false }) {
    checkAbort(signal); if (sender.isDestroyed()) return Promise.resolve(false);
    const token = randomUUID(), phoneId = randomUUID(), publicArgs = bounded(args,32768), expiresAt = Date.now() + 5 * 60 * 1000;
    return new Promise(resolve => {
      const finish = approved => {
        if (!pending.has(token)) return;
        pending.delete(token); signal?.removeEventListener("abort", abort); sender.removeListener("destroyed", abort); clearTimeout(deliveryTimer); clearTimeout(decisionTimer);
        completedPhone.set(phoneId, { threadId, requestId, approved });
        while (completedPhone.size > 256) completedPhone.delete(completedPhone.keys().next().value);
        if (!sender.isDestroyed()) { try { sender.send("rea:chat:event", { type: "tool-approval-resolved", token, threadId, requestId }); } catch {} }
        resolve(approved);
      };
      const abort = () => finish(false);
      const deliveryTimer = setTimeout(abort, 15000), decisionTimer = setTimeout(abort, 5 * 60 * 1000);
      deliveryTimer.unref(); decisionTimer.unref();
      const shown = () => clearTimeout(deliveryTimer);
      pending.set(token, { sender, threadId, requestId, finish, shown, phoneId, serverName, toolName, args: publicArgs, expiresAt, mcpAppSource });
      signal?.addEventListener("abort", abort, { once: true }); sender.once("destroyed", abort);
      if (signal?.aborted || sender.isDestroyed()) { abort(); return; }
      sender.send("rea:chat:event", { type: "tool-approval", token, threadId, requestId, serverName, toolName, arguments: publicArgs, phoneControlled: phoneControlled === true,
        ...(mcpAppSource ? { mcpAppSource: bounded(mcpAppSource,4096) } : {}) });
    });
  } };
}
module.exports = { createChatPluginTools, createChatPluginClientPool, openChatMcpAppClient, createToolApprovalBroker, stdioClient, checkedPluginSelection: selection };
