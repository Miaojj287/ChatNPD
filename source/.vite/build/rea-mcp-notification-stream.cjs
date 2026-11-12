"use strict";

const DEFAULT_EVENT_BYTES = 2 * 1024 * 1024;
const record = value => value !== null && typeof value === "object" && !Array.isArray(value);
const fail = (code, message) => Object.assign(Error(message), { code });

/** One caller-owned, non-resuming Streamable HTTP GET. The caller owns MCP
 * initialization, session headers, resource subscriptions and notification policy. */
function openMcpNotificationStream({ fetchImpl = fetch, url, headers = {}, signal,
  assertCurrent, onNotification, onServerRequest, onFailure, maxEventBytes = DEFAULT_EVENT_BYTES } = {}) {
  if (typeof fetchImpl !== "function" || typeof url !== "string" || !url
    || typeof assertCurrent !== "function" || typeof onNotification !== "function"
    || onFailure != null && typeof onFailure !== "function"
    || onServerRequest != null && typeof onServerRequest !== "function"
    || !Number.isSafeInteger(maxEventBytes) || maxEventBytes < 1) {
    throw TypeError("Invalid MCP notification stream options");
  }
  const controller = new AbortController();
  let reader = null, intentionalStop = false, terminal = false, failureReported = false;
  let readySettled = false, resolveReady, rejectReady, resolveDone;
  const ready = new Promise((resolve, reject) => { resolveReady = resolve; rejectReady = reject; });
  const done = new Promise(resolve => { resolveDone = resolve; });
  // A background connection may be closed before its owner starts awaiting ready.
  ready.catch(() => {});
  const settleReady = (error = null) => {
    if (readySettled) return;
    readySettled = true;
    error ? rejectReady(error) : resolveReady({ status: "connected" });
  };
  const current = () => {
    if (controller.signal.aborted) throw controller.signal.reason;
    try { assertCurrent(); }
    catch (error) { throw fail(error?.code ?? "MCP_APP_SOURCE_CHANGED", "插件通知来源已变化，请重新打开页面"); }
  };
  function close() {
    if (!terminal && !intentionalStop) {
      intentionalStop = true;
      controller.abort(fail("ABORTED", "插件通知连接已关闭"));
      void reader?.cancel().catch(() => {});
    }
    return done;
  }
  const abort = () => { close(); };
  if (signal?.aborted) close();
  else signal?.addEventListener("abort", abort, { once: true });

  void (async () => {
    let failure = null, buffer = "", eventBytes = 0, dataLines = [];
    const decoder = new TextDecoder("utf-8", { fatal: true });
    async function dispatch() {
      if (!dataLines.length) { eventBytes = 0; return; }
      const data = dataLines.join("\n"); dataLines = []; eventBytes = 0;
      let message;
      try { message = JSON.parse(data); }
      catch { throw fail("MCP_RESPONSE", "插件通知包含无效的 JSON 数据"); }
      const messages = Array.isArray(message) ? message : [message];
      if (!messages.length) throw fail("MCP_RESPONSE", "插件通知批次为空");
      for (const item of messages) {
        current();
        if (!record(item) || item.jsonrpc !== "2.0") throw fail("MCP_RESPONSE", "插件通知格式无效");
        // Requests are delivered only to an explicit owner supplied by the
        // caller. Response IDs on GET never resolve an unrelated POST.
        if (Object.hasOwn(item, "id")) {
          if (typeof item.method === "string" && onServerRequest) await onServerRequest(item);
          continue;
        }
        if (typeof item.method !== "string" || !item.method || Object.hasOwn(item, "result") || Object.hasOwn(item, "error")
          || Object.hasOwn(item, "params") && !record(item.params)) throw fail("MCP_RESPONSE", "插件通知格式不完整");
        try { await onNotification(item); }
        catch { throw fail("MCP_NOTIFICATION_DELIVERY", "插件通知无法送达当前页面"); }
      }
    }
    async function line(value, delimiterBytes) {
      const lineBytes = Buffer.byteLength(value, "utf8") + delimiterBytes;
      if (lineBytes > maxEventBytes) throw fail("MCP_LIMIT", "插件通知单行超过大小限制");
      if (!value) { await dispatch(); return; }
      if (value.startsWith(":")) return;
      const colon = value.indexOf(":"), field = colon < 0 ? value : value.slice(0, colon);
      let content = colon < 0 ? "" : value.slice(colon + 1);
      if (content.startsWith(" ")) content = content.slice(1);
      if (field === "data") {
        eventBytes += lineBytes;
        if (eventBytes > maxEventBytes) throw fail("MCP_LIMIT", "插件单条通知超过大小限制");
        dataLines.push(content);
      }
    }
    async function consume(text, final = false) {
      buffer += text;
      let offset = 0, match;
      const separators = /\r\n|[\r\n]/g;
      while ((match = separators.exec(buffer)) !== null) {
        // A CR at the chunk edge may be the first half of CRLF.
        if (!final && match[0] === "\r" && match.index + 1 === buffer.length) break;
        await line(buffer.slice(offset, match.index), match[0].length);
        offset = separators.lastIndex;
      }
      buffer = buffer.slice(offset);
      if (eventBytes + Buffer.byteLength(buffer, "utf8") > maxEventBytes) throw fail("MCP_LIMIT", "插件通知缓冲超过大小限制");
    }
    try {
      current();
      let requestHeaders;
      try { requestHeaders = new Headers(headers); requestHeaders.set("Accept", "text/event-stream"); }
      catch { throw fail("MCP_CONFIG", "插件通知请求头无效"); }
      let response;
      try { response = await fetchImpl(url, { method: "GET", headers: requestHeaders, redirect: "error", signal: controller.signal }); }
      catch { current(); throw fail("MCP_NETWORK", "插件通知服务暂时无法连接"); }
      current();
      if (response.status === 405) {
        await response.body?.cancel().catch(() => {});
        throw fail("MCP_SUBSCRIPTIONS_UNAVAILABLE", "所选插件没有提供 HTTP 通知流");
      }
      if (!response.ok) {
        await response.body?.cancel().catch(() => {});
        throw fail(response.status === 401 || response.status === 403 ? "MCP_AUTH" : "MCP_HTTP",
          response.status === 401 || response.status === 403 ? "插件通知凭据或权限不可用" : "插件通知服务返回 HTTP 错误");
      }
      const contentType = (response.headers.get("content-type") ?? "").split(";", 1)[0].trim().toLowerCase();
      if (contentType !== "text/event-stream" || !response.body?.getReader) {
        await response.body?.cancel().catch(() => {});
        throw fail("MCP_RESPONSE", "插件通知服务没有返回有效的事件流");
      }
      reader = response.body.getReader(); settleReady();
      while (true) {
        const next = await reader.read(); current();
        if (next.done) {
          let tail;
          try { tail = decoder.decode(); } catch { throw fail("MCP_RESPONSE", "插件通知包含不完整的 UTF-8 数据"); }
          await consume(tail, true);
          // An unterminated event is deliberately not dispatched at EOF.
          throw fail("MCP_NETWORK", "插件通知连接已结束，请重新打开页面");
        }
        let text;
        try { text = decoder.decode(next.value, { stream: true }); }
        catch { throw fail("MCP_RESPONSE", "插件通知包含无效的 UTF-8 数据"); }
        await consume(text);
      }
    } catch (error) {
      failure = intentionalStop ? null : error?.code ? error : fail("MCP_NETWORK", "插件通知连接已中断");
      settleReady(failure ?? fail("ABORTED", "插件通知连接已关闭"));
    } finally {
      terminal = true;
      signal?.removeEventListener("abort", abort);
      if (!controller.signal.aborted) controller.abort(failure ?? fail("ABORTED", "插件通知连接已关闭"));
      try { await reader?.cancel(); } catch {}
      try { reader?.releaseLock(); } catch {}
      reader = null; buffer = ""; dataLines = [];
      if (failure && !failureReported) {
        failureReported = true;
        // A failure owner may close its client and await this stream's done.
        // Do not make terminal settlement depend on that callback's cleanup.
        try { Promise.resolve(onFailure?.(failure)).catch(() => {}); } catch {}
      }
      resolveDone(failure ? { status: "failed", code: failure.code } : { status: "closed" });
    }
  })();
  return Object.freeze({ ready, done, close });
}

module.exports = { openMcpNotificationStream };
