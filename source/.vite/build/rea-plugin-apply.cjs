"use strict";

const lifetime = require("./rea-native-lifetime.cjs");
let hostProvider = null;
const fail = (code, message) => Object.assign(Error(message), { code });

function setPluginApplyHostProvider(provider) {
  hostProvider = typeof provider === "function" ? provider : null;
}

function inventorySummary(servers, inventoryComplete) {
  const failures = [], publicServers = [];
  let readyCount = 0, authRequiredCount = 0, pendingCount = 0;
  for (const server of servers.values()) {
    const authenticationRequired = server.authStatus === "notLoggedIn", toolsError = server.toolsError != null;
    const ready = !authenticationRequired && !toolsError && server.name !== "codex_apps" && server.serverInfo != null;
    publicServers.push({ name: server.name, ready,
      toolCount: server.tools != null && typeof server.tools === "object" && !Array.isArray(server.tools) ? Object.keys(server.tools).length : 0,
      authenticationRequired, toolsError });
    if (authenticationRequired) {
      authRequiredCount++;
      failures.push({ name: server.name, kind: "authentication" });
    } else if (toolsError) failures.push({ name: server.name, kind: "tools" });
    else if (ready) readyCount++;
    else pendingCount++;
  }
  return { inventoryComplete, serverCount: servers.size, readyCount, authRequiredCount, pendingCount,
    failedCount: failures.length, failures, servers: publicServers,
    connectionsReady: inventoryComplete && failures.length === 0 && pendingCount === 0,
    authenticationChecked: false, workThreadToolsVerified: false };
}

function createPluginHostRequest({ expectedRevision, readRevision, requireIdle = true }) {
  if (!/^[a-f0-9]{64}$/.test(expectedRevision ?? "") || typeof readRevision !== "function")
    throw fail("PLUGIN_INPUT", "插件配置版本无效，请刷新后重试");
  const provider = hostProvider, host = provider?.(), connection = host?.connection;
  if (!connection || typeof connection.sendAppServerRequest !== "function" ||
      typeof connection.getConnectionState !== "function" || typeof connection.getConnectionAttempt !== "function" ||
      typeof host.assertCurrent !== "function" || typeof host.isActive !== "function" ||
      typeof host.signal?.aborted !== "boolean")
    throw fail("PLUGIN_APPLY_UNAVAILABLE", "桌面工具服务尚未就绪，配置已保存，可稍后应用");
  const attempt = connection.getConnectionAttempt();
  if (!attempt || !Number.isInteger(attempt.generation) || !Number.isInteger(attempt.successGeneration) ||
      typeof attempt.invalidation?.aborted !== "boolean")
    throw fail("PLUGIN_APPLY_UNAVAILABLE", "桌面工具连接尚未就绪，配置已保存，可稍后应用");
  const current = () => {
    if (lifetime.isClosing() || host.signal.aborted || attempt.invalidation.aborted || hostProvider !== provider)
      throw fail("PLUGIN_APPLY_CHANGED", "桌面工具连接已变化，配置已保存，请稍后重新应用");
    host.assertCurrent();
    const latest = provider?.();
    if (latest?.connection !== connection || latest.signal !== host.signal)
      throw fail("PLUGIN_APPLY_CHANGED", "桌面工具连接已变化，配置已保存，请稍后重新应用");
    latest.assertCurrent();
    const next = connection.getConnectionAttempt();
    if (connection.getConnectionState() !== "connected" || next?.generation !== attempt.generation ||
        next?.successGeneration !== attempt.successGeneration || next?.invalidation !== attempt.invalidation)
      throw fail("PLUGIN_APPLY_CHANGED", "桌面工具连接已变化，配置已保存，请稍后重新应用");
    if (requireIdle && (host.isActive() !== false || latest.isActive() !== false))
      throw fail("PLUGIN_APPLY_ACTIVE", "当前有任务正在运行，配置已保存，请在任务结束后应用");
    if (readRevision() !== expectedRevision)
      throw fail("PLUGIN_CHANGED", "插件配置已变化，请刷新后重新应用");
  };
  const request = (method, params) => {
    current();
    // The original connection invokes this callback after ensureReady and
    // immediately before sendInternalRequest, preserving its request routing.
    return connection.sendAppServerRequest(method, params, current,
      { priority: "background", timeoutMs: 10000, coalesce: false });
  };
  return { current, request };
}

async function applyPluginConfiguration(options) {
  const { expectedRevision } = options;
  const { current, request } = createPluginHostRequest({ ...options, requireIdle: true });
  try {
    await request("config/mcpServer/reload", undefined);
    current();
    const servers = new Map();
    let cursor = null;
    for (let page = 0; page < 10; page++) {
      const result = await request("mcpServerStatus/list", { cursor, limit: 100 });
      current();
      if (!result || !Array.isArray(result.data) || result.data.length > 100 ||
          result.data.some(server => !server || typeof server.name !== "string" || !server.name || server.name.length > 256) ||
          result.nextCursor != null && (typeof result.nextCursor !== "string" || !result.nextCursor || result.nextCursor.length > 4096))
        throw fail("PLUGIN_APPLY_INCOMPLETE", "工具服务未返回完整状态，配置已保存，请刷新后检查");
      for (const server of result.data) servers.set(server.name, server);
      if (result.nextCursor == null) return { ...inventorySummary(servers, true), revision: expectedRevision };
      if (result.nextCursor === cursor) break;
      cursor = result.nextCursor;
    }
    throw Object.assign(fail("PLUGIN_APPLY_INCOMPLETE", "工具状态仍有未加载项目，配置已保存，请稍后检查"),
      { applyStatus: inventorySummary(servers, false) });
  } catch (error) {
    if (typeof error?.code === "string" && /^PLUGIN_/.test(error.code)) throw error;
    // Native connection errors may contain private paths or server details.
    throw fail("PLUGIN_APPLY_FAILED", "工具连接未能应用更改，配置已保存，请稍后重试");
  }
}

module.exports = { setPluginApplyHostProvider, applyPluginConfiguration, createPluginHostRequest };
