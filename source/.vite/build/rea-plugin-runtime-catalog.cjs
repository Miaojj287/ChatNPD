"use strict";

const { createHash } = require("node:crypto");
const { createPluginHostRequest } = require("./rea-plugin-apply.cjs");
const object = value => value != null && typeof value === "object" && !Array.isArray(value);
const fail = () => Object.assign(Error("本应用工具目录尚未完整返回"), { code: "PLUGIN_CATALOG_INVALID" });
const runtimeId = (name, pluginId) => "runtime-mcp:" + createHash("sha256").update(JSON.stringify([pluginId, name])).digest("hex").slice(0, 32);
const bounded = (value, limit) => typeof value === "string" ? value.slice(0, limit) : null;

function describeServer(server) {
  if (!object(server) || typeof server.name !== "string" || !server.name || server.name.length > 200 || /[\0\r\n]/.test(server.name)) throw fail();
  if (server.tools != null && !object(server.tools)) throw fail();
  const entries = Object.entries(server.tools ?? {});
  if (entries.length > 1000) throw fail();
  const tools = entries.map(([key, tool]) => {
    if (!object(tool)) throw fail();
    const name = typeof tool.name === "string" ? tool.name : key;
    if (!name || name.length > 256 || /[\0\r\n]/.test(name)) throw fail();
    return { name, description: bounded(tool.description, 4096) ?? "", ...(typeof tool.title === "string" ? { title: bounded(tool.title, 256) } : {}) };
  });
  const pluginId = bounded(server.pluginId, 512), authenticationRequired = server.authStatus === "notLoggedIn", toolsError = server.toolsError != null;
  // The original status response may have runtimeStatus:null even when ready.
  // Derive the display state from its observed startup/authentication evidence.
  const runtimeStatus = authenticationRequired ? "authentication-required" : toolsError ? "failed" : server.serverInfo != null ? "ready" : "pending";
  return { id: runtimeId(server.name, pluginId), name: server.name, serverName: server.name,
    kind: "mcp", source: "runtime", origin: pluginId ? pluginId.includes("openai-bundled") ? "bundled" : "plugin" : "runtime",
    pluginId, displayName: bounded(server.serverInfo?.title, 256) ?? server.name,
    description: "本应用实际加载的工具连接；可查看工具，连接权限由原设置管理。",
    readOnly: true, canToggle: false, canEdit: false, configured: false, enabled: null,
    connected: runtimeStatus === "ready", runtimeStatus, authenticationRequired, toolsError,
    toolCount: tools.length, tools };
}

function createPluginRuntimeCatalog() {
  let cache = null, inFlight = null, state = "idle", errorCode = null;
  function invalidate() { cache = null; state = "unavailable"; errorCode = "PLUGIN_CATALOG_UNAVAILABLE"; }
  function snapshot(revision) {
    if (cache && cache.revision !== revision) invalidate();
    if (cache) try { cache.host.current(); } catch { invalidate(); }
    return { state, errorCode, checkedAt: cache?.checkedAt ?? null, servers: cache?.servers ?? [] };
  }
  async function refresh({ expectedRevision, readRevision, force = false }) {
    const old = snapshot(expectedRevision);
    if (!force && cache && Date.now() - cache.checkedAt < 2000) return old;
    if (inFlight?.revision === expectedRevision) {
      try { inFlight.host?.current(); return await inFlight.promise; } catch {}
    }
    const ticket = { revision: expectedRevision, host: null, promise: null };
    inFlight = ticket; state = "loading"; errorCode = null;
    ticket.promise = (async () => {
      try {
        const host = createPluginHostRequest({ expectedRevision, readRevision, requireIdle: false });
        ticket.host = host;
        const servers = [], seenNames = new Set();
        let cursor = null, complete = false, toolCount = 0;
        for (let page = 0; page < 10; page++) {
          const response = await host.request("mcpServerStatus/list", { cursor, limit: 100 });
          host.current();
          if (!object(response) || !Array.isArray(response.data) || response.data.length > 100 ||
              response.nextCursor != null && (typeof response.nextCursor !== "string" || !response.nextCursor || response.nextCursor.length > 4096)) throw fail();
          for (const raw of response.data) {
            const server = describeServer(raw);
            if (seenNames.has(server.name)) throw fail();
            seenNames.add(server.name); servers.push(server); toolCount += server.toolCount;
            if (toolCount > 2000) throw fail();
          }
          if (response.nextCursor == null) { complete = true; break; }
          if (response.nextCursor === cursor) throw fail();
          cursor = response.nextCursor;
        }
        if (!complete) throw fail();
        host.current();
        if (inFlight === ticket) { cache = { revision: expectedRevision, checkedAt: Date.now(), servers, host }; state = "ready"; errorCode = null; }
      } catch (error) {
        if (inFlight === ticket) { invalidate(); errorCode = /^PLUGIN_[A-Z_]+$/.test(error?.code ?? "") ? error.code : "PLUGIN_CATALOG_UNAVAILABLE"; }
      } finally { if (inFlight === ticket) inFlight = null; }
      return snapshot(expectedRevision);
    })();
    return ticket.promise;
  }
  function merge(items, revision) {
    const catalog = snapshot(revision), manualNames = new Set(items.map(item => item.serverName ?? item.name));
    const byName = new Map(catalog.servers.map(server => [server.name, server]));
    const augmented = items.map(item => {
      const live = byName.get(item.serverName ?? item.name);
      const permissions = { readOnly: false, canToggle: true, canEdit: item.kind === "cli" ? item.owned === true || !item.configured : true };
      return live ? { ...item, ...permissions, connected: live.connected, runtimeStatus: live.runtimeStatus,
        origin: live.origin, pluginId: live.pluginId, toolCount: live.toolCount, tools: live.tools,
        authenticationRequired: live.authenticationRequired, toolsError: live.toolsError }
        : { ...item, ...permissions, toolCount: 0, tools: [], runtimeStatus: "unknown" };
    });
    return { items: [...augmented, ...catalog.servers.filter(server => !manualNames.has(server.name)).map(server => ({ ...server, revision }))],
      runtimeCatalogState: catalog.state, runtimeCatalogErrorCode: catalog.errorCode,
      runtimeCatalogCheckedAt: catalog.checkedAt, runtimeServerCount: catalog.servers.length,
      runtimeToolCount: catalog.servers.reduce((sum, server) => sum + server.toolCount, 0) };
  }
  return { refresh, merge };
}

module.exports = { createPluginRuntimeCatalog };
