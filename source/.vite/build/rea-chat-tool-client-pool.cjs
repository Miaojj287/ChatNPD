"use strict";
const fs = require("node:fs"), path = require("node:path"), { randomUUID } = require("node:crypto");
const fail = (code, message) => Object.assign(Error(message), { code });
const checkAbort = signal => { if (signal?.aborted) throw signal.reason ?? fail("ABORTED", "工具操作已停止"); };
const validId = value => typeof value === "string" && value.length > 0 && value.length <= 256 && !/[\0\r\n]/.test(value);
const broken = new Set(["MCP_PROCESS", "MCP_CLOSED", "MCP_RESPONSE", "MCP_LIMIT", "MCP_TIMEOUT", "MCP_NETWORK", "MCP_HTTP", "MCP_AUTH", "MCP_CONFIG_CHANGED"]);

/** One pool belongs to one private app home. Every Chat/server entry owns its
 * own process or HTTP session; a turn borrows it without owning its lifetime. */
function createChatToolClientPool({ home, readConnection, makeClient, watch = true, maxClients = 64 } = {}) {
  if (typeof home !== "string" || !path.isAbsolute(home) || typeof readConnection !== "function" || typeof makeClient !== "function") throw TypeError("Invalid tool client pool");
  const entries = new Map(), retiring = new Set(); let closed = false, watcher = null, watchTimer = null;
  const keyFor = (chatId, serverName) => JSON.stringify([chatId, serverName]);
  function retire(entry, reason = fail("MCP_CLOSED", "工具会话已结束，请重新发起请求"), force = false) {
    if (!entry.retired) { entry.retired = true; entry.controller.abort(reason); }
    if (force) try { entry.client?.close?.({ force: true }); } catch { entry.cleanupUnconfirmed = true; }
    if (!entry.retirement) {
      const work = Promise.resolve().then(() => entry.client?.close?.()).then(outcome => { if (outcome?.confirmed === false) entry.cleanupUnconfirmed = true; }).catch(() => { entry.cleanupUnconfirmed = true; }).finally(() => {
        if (!entry.cleanupUnconfirmed && entries.get(entry.key) === entry) entries.delete(entry.key); retiring.delete(work);
      });
      entry.retirement = work; retiring.add(work);
    }
    return entry.retirement;
  }
  function assertEntry(entry) {
    if (closed || entry.retired || entries.get(entry.key) !== entry) throw fail("MCP_CLOSED", "工具会话已结束，请重新发起请求");
    const current = readConnection(entry.serverName);
    if (!current || current.revision !== entry.revision) { void retire(entry, fail("MCP_CONFIG_CHANGED", "工具连接已变化，原工具会话已释放，请重新发起请求")); throw fail("MCP_CONFIG_CHANGED", "工具连接已变化，原工具会话已释放，请重新发起请求"); }
    if (entry.client?.status?.().closed) { void retire(entry, fail("MCP_PROCESS", "工具进程已结束，请重新发起请求")); throw fail("MCP_PROCESS", "工具进程已结束，请重新发起请求"); }
  }
  function reconcileConfiguration() {
    if (closed) return;
    for (const entry of entries.values()) {
      try { assertEntry(entry); }
      catch (error) { void retire(entry, error?.code ? error : fail("MCP_CONFIG_CHANGED", "工具配置暂时不可读取，原工具会话已释放")); }
    }
  }
  if (watch) try {
    watcher = fs.watch(home, { persistent: false }, (_, file) => {
      if (file != null && String(file) !== "config.toml") return;
      clearTimeout(watchTimer); watchTimer = setTimeout(reconcileConfiguration, 75); watchTimer.unref?.();
    });
    watcher.on("error", () => { watcher?.close(); watcher = null; reconcileConfiguration(); });
  } catch { /* Every acquire/call still validates the actual private entry. */ }
  async function ensureEntry({ chatId, serverName, requestId, signal, connectionRevision } = {}) {
    if (closed) throw fail("MCP_CLOSED", "应用工具会话已关闭");
    if (![chatId, serverName, requestId].every(validId)) throw fail("MCP_LEASE", "工具会话标识无效");
    checkAbort(signal);
    const key = keyFor(chatId, serverName); let entry = entries.get(key), configured = readConnection(serverName);
    if (!configured) throw fail("MCP_SELECTION", "本应用工具连接已停用或删除");
    if (connectionRevision != null && configured.revision !== connectionRevision) throw fail("MCP_APP_SOURCE_CHANGED", "插件页面的连接配置已变化，请重新执行来源工具后再打开");
    if (entry && (entry.retired || entry.revision !== configured.revision || entry.client?.status?.().closed)) {
      await retire(entry, fail("MCP_CONFIG_CHANGED", "工具连接或运行时已变化，旧工具会话已释放"));
      if (entry.cleanupUnconfirmed) throw fail("MCP_TEARDOWN_UNCONFIRMED", "旧工具会话的退出未完全确认，本次没有重新启动；请检查插件进程后重启应用");
      entry = null; checkAbort(signal);
      configured = readConnection(serverName); if (!configured) throw fail("MCP_SELECTION", "本应用工具连接已停用或删除");
      if (connectionRevision != null && configured.revision !== connectionRevision) throw fail("MCP_APP_SOURCE_CHANGED", "插件页面的连接配置已变化");
    }
    if (closed) throw fail("MCP_CLOSED", "应用工具会话已关闭");
    // Another acquire may have completed while this one awaited retirement.
    entry = entries.get(key) ?? entry;
    if (!entry) {
      if (entries.size >= maxClients) throw fail("MCP_POOL_LIMIT", "已达到本机工具会话数量上限，请取消不再使用的聊天工具连接后重试");
      entry = { key, chatId, serverName, revision: configured.revision, generation: randomUUID(), controller: new AbortController(), retired: false, active: null, busy: false,
        kind: configured.kind, origin: configured.origin ?? null,
        toolFilters: { enabledTools: Array.isArray(configured.entry.enabled_tools) ? [...configured.entry.enabled_tools] : null, disabledTools: Array.isArray(configured.entry.disabled_tools) ? [...configured.entry.disabled_tools] : [] } };
      entries.set(key, entry);
      try { entry.client = makeClient(configured, () => assertEntry(entry), { chatId, serverName }); }
      catch (error) { entries.delete(key); throw error; }
    }
    return entry;
  }
  async function acquire(options = {}) {
    const { signal } = options, entry = await ensureEntry(options); assertEntry(entry); checkAbort(signal);
    if (entry.active) throw fail("MCP_BUSY", "当前聊天的此工具会话正在处理另一回合，请稍后重试");
    const token = randomUUID(); entry.active = token;
    const abort = () => { if (entry.active === token && entry.busyToken === token) void retire(entry, fail("ABORTED", "运行中的工具操作已停止，原工具会话已释放；没有自动重试")); };
    signal?.addEventListener("abort", abort, { once: true });
    const assertLease = () => { checkAbort(signal); if (entry.active !== token) throw fail("MCP_LEASE", "本回合工具租约已结束"); assertEntry(entry); };
    async function run(method, args, operationSignal, callContext) {
      assertLease(); if (entry.busy) throw fail("MCP_BUSY", "当前工具已有调用在进行，不会并发修改同一运行时");
      entry.busy = true; entry.busyToken = token;
      const combined = AbortSignal.any([entry.controller.signal, ...(signal ? [signal] : []), ...(operationSignal ? [operationSignal] : [])]);
      let live=true;
      const scoped=["call","readResource"].includes(method)&&callContext?Object.freeze({...callContext,chatId:entry.chatId,serverName:entry.serverName,turnRequestId:options.requestId,
        generation:entry.generation,connectionRevision:entry.revision,
        assertCurrent:()=>{if(!live||entry.busyToken!==token)throw fail("MCP_CALL_ENDED","原工具调用已结束");checkAbort(combined);assertLease();callContext.assertCurrent?.();callContext.budget?.assertCurrent();}}):undefined;
      try { const value = await entry.client[method](...args, combined, scoped); assertLease(); return value; }
      catch (error) { if (method === "refreshDescriptions" || combined.aborted || broken.has(error?.code) || entry.client?.status?.().closed) void retire(entry, error); throw error; }
      finally { live=false;if (entry.busyToken === token) { entry.busy = false; entry.busyToken = null; } }
    }
    return Object.freeze({ generation: entry.generation, connectionRevision: entry.revision, toolFilters: entry.toolFilters,
      assertCurrent: assertLease,
      descriptions: operationSignal => run("refreshDescriptions", [], operationSignal),
      call: (name, args, operationSignal, callContext) => run("call", [name, args], operationSignal, callContext),
      readResource: (uri, operationSignal, callContext) => run("readResource", [uri], operationSignal, callContext),
      readCatalog: (method, params, operationSignal) => run("readCatalog", [method, params], operationSignal),
      sanitize: value => { assertLease(); return entry.client.sanitize(value); },
      release() { signal?.removeEventListener("abort", abort); if (entry.active !== token) return; if (entry.busyToken === token) void retire(entry, fail("MCP_LEASE", "未完成的工具租约已结束，结果未确认")); entry.active = null; },
    });
  }
  async function openClient(options) {
    const entry = await ensureEntry(options); assertEntry(entry);
    return { chatId: entry.chatId, serverName: entry.serverName, connectionRevision: entry.revision, clientGeneration: entry.generation,
      transport: entry.kind, httpOrigin: entry.origin, toolFilters: entry.toolFilters };
  }
  async function withBoundClient({ chatId, serverName, connectionRevision, clientGeneration, signal }, operation) {
    const entry = entries.get(keyFor(chatId, serverName));
    if (!entry || entry.generation !== clientGeneration || entry.revision !== connectionRevision) throw fail("MCP_APP_SESSION_CHANGED", "插件页面的工具会话已变化，请重新打开页面");
    assertEntry(entry); checkAbort(signal);
    if (entry.busy) throw fail("MCP_BUSY", "来源工具正在调用，请等待该调用结束后再读取页面");
    const token = randomUUID(); entry.busy = true; entry.busyToken = token; let active = true;
    const combined = AbortSignal.any([entry.controller.signal, ...(signal ? [signal] : [])]);
    const guard = () => { checkAbort(combined); if (!active || entry.busyToken !== token) throw fail("MCP_APP_SESSION_CHANGED", "本次插件页面操作已结束"); assertEntry(entry); };
    const invoke = async (method, args) => { guard(); const result = await entry.client[method](...args, combined); guard(); return result; };
    try { return await operation(Object.freeze({ toolFilters: entry.toolFilters,
      descriptions: () => invoke("refreshDescriptions", []), call: async(name,args,callContext)=>{
        guard();
        if(callContext!=null&&(typeof callContext!=="object"||typeof callContext.assertCurrent!=="function"||typeof callContext.budget?.assertCurrent!=="function"))throw fail("MCP_APP_CALL_CONTEXT","插件页面信息请求缺少本次操作归属");
        const scoped=callContext==null?undefined:Object.freeze({...callContext,chatId:entry.chatId,serverName:entry.serverName,generation:entry.generation,connectionRevision:entry.revision,
          assertCurrent:()=>{guard();callContext.assertCurrent();callContext.budget.assertCurrent();},sanitize:value=>{guard();return entry.client.sanitize(value);}});
        scoped?.assertCurrent();const result=await entry.client.call(name,args,combined,scoped);guard();scoped?.assertCurrent();return result;
      },
      readResource: async(uri,operationSignal,callContext)=>{
        guard();checkAbort(operationSignal);
        if(callContext!=null&&(typeof callContext!=="object"||typeof callContext.assertCurrent!=="function"||typeof callContext.budget?.assertCurrent!=="function"))throw fail("MCP_APP_CALL_CONTEXT","插件页面资源信息请求缺少本次操作归属");
        const readSignal=operationSignal?AbortSignal.any([combined,operationSignal]):combined;
        const scoped=callContext==null?undefined:Object.freeze({...callContext,chatId:entry.chatId,serverName:entry.serverName,generation:entry.generation,connectionRevision:entry.revision,
          assertCurrent:()=>{guard();checkAbort(readSignal);callContext.assertCurrent();callContext.budget.assertCurrent();},sanitize:value=>{guard();checkAbort(readSignal);return entry.client.sanitize(value);}});
        scoped?.assertCurrent();const result=await entry.client.readResource(uri,readSignal,scoped);guard();checkAbort(readSignal);scoped?.assertCurrent();return result;
      }, readCatalog: (method, params) => invoke("readCatalog", [method, params]),
      registerResourceOwner: (ownerId, notify, failure) => { guard(); entry.client.registerResourceOwner(ownerId, notification => { assertEntry(entry); notify(notification); }, error => { if (entries.get(entry.key) === entry) failure?.(error); }); },
      subscribeResource: (ownerId, uri) => invoke("subscribeResource", [ownerId, uri]),
      unsubscribeResource: (ownerId, uri) => invoke("unsubscribeResource", [ownerId, uri]),
      sanitize: value => { guard(); return entry.client.sanitize(value); } })); }
    catch (error) { if (combined.aborted || broken.has(error?.code) || entry.client?.status?.().closed) void retire(entry, error); throw error; }
    finally { active = false; if (entry.busyToken === token) { entry.busy = false; entry.busyToken = null; } }
  }
  function releaseResourceOwner({ chatId, serverName, connectionRevision, clientGeneration, ownerId }) {
    const entry = entries.get(keyFor(chatId, serverName));
    if (!entry || entry.generation !== clientGeneration || entry.revision !== connectionRevision || entry.retired) return Promise.resolve();
    // Subscription control is serialized by its transport owner. It can clear
    // a closed page while a model holds a tool lease, without stopping that tool.
    try { assertEntry(entry); return Promise.resolve(entry.client.releaseResourceOwner(ownerId)); }
    catch (error) { return Promise.reject(error); }
  }
  async function reconcileSelection(chatId, names) {
    const selected = new Set(names);
    await Promise.all([...entries.values()].filter(entry => entry.chatId === chatId && !selected.has(entry.serverName)).map(entry => retire(entry)));
  }
  async function releaseChat(chatId) { await Promise.all([...entries.values()].filter(entry => entry.chatId === chatId).map(entry => retire(entry))); }
  function closeAll({ force = false } = {}) {
    closed = true; clearTimeout(watchTimer); watcher?.close(); watcher = null;
    const work = [...entries.values()].map(entry => retire(entry, fail("MCP_CLOSED", "应用已退出，工具会话已结束"), force));
    return Promise.allSettled([...work, ...retiring]);
  }
  return Object.freeze({ acquire, openClient, withBoundClient, releaseResourceOwner, reconcileSelection, releaseChat, reconcileConfiguration, closeAll,
    closeSync: () => { void closeAll({ force: true }); },
    snapshot: () => ({ closed, entries: entries.size, activeLeases: [...entries.values()].filter(entry => entry.active != null).length, retiring: retiring.size,
      cleanupUnconfirmed: [...entries.values()].filter(entry => entry.cleanupUnconfirmed).length }) });
}

/** early-bootstrap installed this actual will-quit/app.exit cleanup registry.
 * Its synchronous disposer sends final termination to already owned children;
 * it does not re-enter quit or touch the original confirmation/flush stages. */
function installToolPoolShutdown(pool, { beforeClose } = {}) {
  return require("./rea-native-lifetime.cjs").ownCleanup(() => { try { beforeClose?.(); } finally { pool.closeSync(); } });
}

module.exports = { createChatToolClientPool, installToolPoolShutdown };
