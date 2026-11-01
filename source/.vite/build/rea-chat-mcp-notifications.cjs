"use strict";
const { readResourceUri } = require("./rea-chat-mcp-app-resource.cjs");
const fail = (code, message) => Object.assign(Error(message), { code });
const changed = new Set(["notifications/resources/list_changed", "notifications/tools/list_changed", "notifications/prompts/list_changed"]);
const record = value => value !== null && typeof value === "object" && !Array.isArray(value);

/** Each transport owns one subscription queue. Pages own references within it;
 * a second page never cancels another page's subscription to the same URI. */
function createMcpResourceNotifications({ send, initialize, supported, prepareNotifications, releaseNotifications = async () => {}, sanitize, assertCurrent }) {
  const owners = new Map(), remote = new Set(); let queue = Promise.resolve(), closed = false;
  const guard = () => { if (closed) throw fail("MCP_CLOSED", "插件通知连接已关闭"); assertCurrent(); };
  const ownerFor = id => { guard(); const owner = owners.get(id); if (!owner) throw fail("MCP_APP_CLOSED", "插件页面订阅已关闭"); return owner; };
  const desired = uri => [...owners.values()].some(owner => owner.uris.has(uri));
  const stopIfIdle = async () => { if (!remote.size && ![...owners.values()].some(owner => owner.uris.size)) await releaseNotifications(); };
  const enqueue = work => { const result = queue.then(work); queue = result.catch(() => {}); return result; };
  async function synchronize(uri, signal) {
    guard(); signal?.throwIfAborted(); if (!desired(uri) && !remote.has(uri)) { await stopIfIdle(); return {}; }
    await initialize(signal);
    if (!supported()) throw fail("MCP_SUBSCRIPTIONS_UNAVAILABLE", "所选插件没有声明资源更新订阅能力");
    if (desired(uri) && !remote.has(uri)) {
      await prepareNotifications(signal); guard(); signal?.throwIfAborted();
      await send("resources/subscribe", { uri }, signal); guard(); remote.add(uri);
    }
    if (!desired(uri) && remote.has(uri)) {
      await send("resources/unsubscribe", { uri }, signal); guard(); remote.delete(uri);
    }
    await stopIfIdle();
    return {};
  }
  return {
    registerOwner(id, notify, failure) {
      guard();
      if (typeof id !== "string" || !id || typeof notify !== "function" || owners.has(id)) throw fail("MCP_APP_OWNER", "插件通知来源登记无效");
      owners.set(id, { notify, failure, uris: new Set() });
    },
    async subscribe(id, uri, signal) {
      readResourceUri(uri); const owner = ownerFor(id); owner.uris.add(uri);
      try { const result = await enqueue(() => synchronize(uri, signal)); ownerFor(id); signal?.throwIfAborted(); return result; }
      catch (error) { if (owners.get(id) === owner) owner.uris.delete(uri); await enqueue(stopIfIdle); throw error; }
    },
    async unsubscribe(id, uri, signal) {
      readResourceUri(uri); ownerFor(id).uris.delete(uri);
      const result = await enqueue(() => synchronize(uri, signal)); ownerFor(id); return result;
    },
    releaseOwner(id) {
      const owner = owners.get(id); if (!owner) return Promise.resolve();
      owners.delete(id);
      return enqueue(async () => {
        if (closed) return;
        for (const uri of new Set([...owner.uris, ...remote])) await synchronize(uri, AbortSignal.timeout(30000));
        await stopIfIdle();
      });
    },
    publish(raw) {
      if (closed || !record(raw) || Object.hasOwn(raw, "id") || typeof raw.method !== "string") return;
      const resourceUpdated = raw.method === "notifications/resources/updated";
      if (!resourceUpdated && !changed.has(raw.method)) return;
      if (raw.params != null && !record(raw.params)) return;
      if (resourceUpdated) { try { readResourceUri(raw.params?.uri); } catch { return; } }
      try { guard(); } catch { return; }
      const notification = sanitize(raw);
      for (const [id, owner] of owners) {
        if (resourceUpdated && ![...owner.uris].some(uri => notification.params.uri === uri || notification.params.uri.startsWith(uri.endsWith("/") ? uri : uri + "/"))) continue;
        try { owner.notify(notification); } catch { void this.releaseOwner(id).catch(() => {}); }
      }
    },
    close() { closed = true; owners.clear(); remote.clear(); },
    fail(error) {
      if (closed) return;
      closed = true; const callbacks = [...owners.values()]; owners.clear(); remote.clear();
      for (const owner of callbacks) try { owner.failure?.(error); } catch {}
    },
  };
}
module.exports = { createMcpResourceNotifications };
