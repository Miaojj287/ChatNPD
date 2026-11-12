"use strict";

// The original client binds a refresh to one message/target, observes its
// terminal status, and keeps reads finite. This service adapter uses only the
// configured Responses endpoint and the ID actually returned by that service.
const { readSse } = require("./rea-chat-gateway.cjs");
const { readModelError } = require("./rea-chat-model-errors.cjs");
const MAX_BYTES = 16 * 1024 * 1024;
const pending = new Set(["queued", "in_progress"]);
const terminal = new Set(["completed", "failed", "cancelled", "incomplete"]);
const taskId = value => typeof value === "string" && /^[A-Za-z0-9_-]{1,512}$/.test(value);
const failure = (code, message) => Object.assign(new Error(message), { code });
function waitFor(ms, signal) {
  return new Promise((resolve, reject) => {
    const abort = () => { clearTimeout(timer); reject(signal.reason ?? failure("ABORTED", "回复已停止")); };
    const timer = setTimeout(() => { signal.removeEventListener("abort", abort); resolve(); }, ms);
    if (signal.aborted) abort(); else signal.addEventListener("abort", abort, { once: true });
  });
}
async function readSnapshot(response, signal) {
  if (!response.body || !response.headers.get("content-type")?.toLowerCase().includes("application/json")) throw failure("BACKGROUND_PROTOCOL", "服务任务读取没有返回JSON状态");
  const chunks = []; let bytes = 0;
  for await (const chunk of response.body) {
    if (signal.aborted) throw signal.reason;
    bytes += chunk.byteLength;
    if (bytes > MAX_BYTES) throw failure("BACKGROUND_LIMIT", "服务任务结果超过读取限制");
    chunks.push(Buffer.from(chunk));
  }
  let value;
  try { value = JSON.parse(Buffer.concat(chunks).toString("utf8")); }
  catch { throw failure("BACKGROUND_PROTOCOL", "服务任务状态不是有效JSON"); }
  if (!value || typeof value !== "object" || Array.isArray(value) || !taskId(value.id)
    || !pending.has(value.status) && !terminal.has(value.status)) throw failure("BACKGROUND_PROTOCOL", "服务任务标识或状态无效");
  return value;
}

async function* backgroundResponseFrames({ response, url, key, signal, onTask, resetIdle,
  fetchImpl = fetch, wait = waitFor, pollIntervalMs = 2000, maxFailures = 3, resume }) {
  let id = resume?.responseId ?? null, status = null, cursor = resume?.cursor ?? null, polling = Boolean(resume), failures = 0, reads = resume ? 1 : 0;
  const headers = { "content-type": "application/json", accept: "application/json", ...(key ? { authorization: `Bearer ${key}` } : {}) };
  function observe(value, sequenceNumber) {
    if (value?.id != null) {
      if (!taskId(value.id) || id != null && value.id !== id) throw failure("BACKGROUND_ID_CHANGED", "服务任务标识发生变化，当前回复已保留");
      id = value.id;
    }
    if (value?.status != null) {
      if (!pending.has(value.status) && !terminal.has(value.status)) throw failure("BACKGROUND_PROTOCOL", "服务任务返回了未知状态");
      status = value.status;
    }
    // Transport keepalives are never a stored-event cursor.
    if (Number.isSafeInteger(sequenceNumber) && sequenceNumber >= 0) cursor = Math.max(cursor ?? 0, sequenceNumber);
    if (id) onTask?.({ version: 1, responseId: id, status, cursor, polling, reads });
  }
  function finalFrame(value) {
    if (pending.has(value.status)) return null;
    if (value.status === "cancelled") throw failure("BACKGROUND_CANCELLED", "服务任务已取消，收到的内容保留");
    return { data: JSON.stringify({ type: `response.${value.status}`, response: value }) };
  }
  try {
    const streaming = response.headers.get("content-type")?.toLowerCase().includes("text/event-stream");
    if (streaming && response.body) {
      try {
        async function* monitored() {
          for await (const bytes of response.body) { resetIdle?.(); if (signal.aborted) throw signal.reason; yield bytes; }
        }
        for await (const frame of readSse(monitored())) {
          let event;
          try { event = JSON.parse(frame.data); }
          catch { throw failure("BACKGROUND_PROTOCOL", "服务任务返回了无效流事件"); }
          observe(event.response, event.type === "keepalive" ? null : event.sequence_number);
          yield frame;
          if (terminal.has(status) && event.type === `response.${status}`) return;
        }
      } catch (error) {
        if (signal.aborted || !id || error.code?.startsWith("BACKGROUND_")) throw error;
        // Only a dropped transport resumes by reading the existing task.
      }
    } else {
      const initial = await readSnapshot(response, signal); observe(initial);
      const frame = finalFrame(initial); if (frame) { yield frame; return; }
    }
    if (!id || !pending.has(status)) throw failure("BACKGROUND_UNAVAILABLE", "服务没有返回可读取的后台任务，已保留收到的内容");
    polling = true; observe(null);
    while (pending.has(status)) {
      if (signal.aborted) throw signal.reason;
      await wait(pollIntervalMs, signal);
      if (signal.aborted) throw signal.reason;
      let snapshot;
      try {
        const result = await fetchImpl(`${url}/${encodeURIComponent(id)}`, { method: "GET", headers,
          signal: AbortSignal.any([signal, AbortSignal.timeout(15000)]), redirect: "error" });
        resetIdle?.(); reads++;
        if (!result.ok) {
          const message = await readModelError(result, { key, baseUrl: url });
          if (![408, 429, 500, 502, 503, 504].includes(result.status)) throw failure("BACKGROUND_HTTP", message);
          throw failure("BACKGROUND_TRANSIENT", message);
        }
        snapshot = await readSnapshot(result, signal);
      } catch (error) {
        if (signal.aborted || error.code?.startsWith("BACKGROUND_") && error.code !== "BACKGROUND_TRANSIENT") throw error;
        if (++failures >= maxFailures) throw failure("BACKGROUND_READ_FAILED", "服务任务连续读取失败，收到的内容和任务记录保留");
        observe(null); continue;
      }
      failures = 0; observe(snapshot);
      const frame = finalFrame(snapshot); if (frame) { yield frame; return; }
    }
  } finally {
    // An explicit desktop Stop cancels this exact service task once. Closing
    // a window or timing out never impersonates an explicit cancel request.
    if (signal.aborted && signal.reason?.code === "USER_STOP" && id && pending.has(status)) {
      try {
        const cancelled = await fetchImpl(`${url}/${encodeURIComponent(id)}/cancel`, {
          method: "POST", headers, signal: AbortSignal.timeout(12000), redirect: "error" });
        if (!cancelled.ok) throw Error("cancel-unconfirmed");
        const value = await readSnapshot(cancelled, new AbortController().signal); observe(value);
        onTask?.({ version: 1, responseId: id, status, cursor, polling: false, reads,
          cancelConfirmed: status === "cancelled", serviceEndedConfirmed: terminal.has(status) });
      } catch { onTask?.({ version: 1, responseId: id, status, cursor, polling: false, reads, cancelConfirmed: false }); }
    }
  }
}
module.exports = { backgroundResponseFrames };
