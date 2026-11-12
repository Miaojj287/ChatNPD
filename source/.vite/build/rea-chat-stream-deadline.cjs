"use strict";

const record = value => value !== null && typeof value === "object" && !Array.isArray(value);
const failure = (code, message) => Object.assign(Error(message), { code });
const FIRST_SEMANTIC_EVENT_TIMEOUT_MS = 180000;

function createStreamDeadline({ controller, totalTimeoutMs, idleTimeoutMs, firstSemanticTimeoutMs, progressTimeoutMs,
  onTimeout, now = Date.now, setTimer = setTimeout, clearTimer = clearTimeout }) {
  const startedAt = now(); let lastTransportAt = null, headersAt = null, firstSemanticAt = null, lastSemanticAt = null;
  let semanticCount = 0, transportChunks = 0, transportBytes = 0, frameCount = 0, lastFrameAt = null, closed = false;
  let totalTimer, idleTimer, progressTimer;
  const schedule = (fn, ms) => { const timer = setTimer(fn, ms); timer?.unref?.(); return timer; };
  const snapshot = () => {
    const at = now();
    return { phase: headersAt === null ? "request-headers" : "response-body", waitPhase: headersAt === null ? "request-headers" : firstSemanticAt === null ? "first-semantic-event" : "semantic-idle",
      elapsedMs: Math.max(0, at - startedAt), headersAfterMs: headersAt === null ? null : Math.max(0, headersAt - startedAt),
      firstSemanticAfterMs: firstSemanticAt === null ? null : Math.max(0, firstSemanticAt - startedAt),
      lastSemanticAgoMs: lastSemanticAt === null ? null : Math.max(0, at - lastSemanticAt),
      lastTransportAgoMs: lastTransportAt === null ? null : Math.max(0, at - lastTransportAt),
      lastFrameAgoMs: lastFrameAt === null ? null : Math.max(0, at - lastFrameAt), semanticCount, frameCount, transportChunks, transportBytes,
      totalTimeoutMs, idleTimeoutMs, firstSemanticTimeoutMs, progressTimeoutMs };
  };
  function expire(kind) {
    if (closed || controller.signal.aborted) return;
    const diagnostic = snapshot();
    // Background stream quietness can fall back to reading its same task ID.
    // Its total and no-progress deadlines remain active.
    let handled = false; try { handled = onTimeout?.(kind, diagnostic) === true; } catch { /* Diagnostics cannot disable the original deadline. */ }
    if (handled) {
      if (kind === "idle") idleTimer = schedule(() => expire("idle"), idleTimeoutMs);
      return;
    }
    controller.abort(Object.assign(failure("STREAM_TIMEOUT", "模型回复等待超时，已保留收到的内容"), { timeoutKind: kind, streamDiagnostic: diagnostic }));
  }
  totalTimer = schedule(() => expire("total"), totalTimeoutMs);
  idleTimer = schedule(() => expire("idle"), Math.min(idleTimeoutMs, totalTimeoutMs));
  progressTimer = schedule(() => expire("no-progress"), progressTimeoutMs);
  return {
    headers() {
      if (headersAt !== null) return;
      headersAt = now(); clearTimer(idleTimer);
      idleTimer = schedule(() => expire("idle"), Math.min(firstSemanticTimeoutMs, Math.max(1, totalTimeoutMs - (headersAt - startedAt))));
    },
    transport(bytes) { lastTransportAt = now(); transportChunks++; transportBytes += bytes; },
    frame() { lastFrameAt = now(); frameCount++; },
    semantic() {
      if (closed || controller.signal.aborted) return;
      const at = now(); firstSemanticAt ??= at; lastSemanticAt = at; semanticCount++;
      clearTimer(idleTimer); clearTimer(progressTimer);
      idleTimer = schedule(() => expire("idle"), idleTimeoutMs);
      progressTimer = schedule(() => expire("no-progress"), progressTimeoutMs);
    },
    snapshot,
    close() { closed = true; clearTimer(idleTimer); clearTimer(totalTimer); clearTimer(progressTimer); },
  };
}

function awaitAbortable(promise, signal, onLateValue) {
  return new Promise((resolve, reject) => {
    let settled = false;
    const finish = (fn, value) => { if (settled) return false; settled = true; signal?.removeEventListener("abort", abort); fn(value); return true; };
    const abort = () => finish(reject, signal.reason ?? failure("ABORTED", "回复已停止"));
    if (signal?.aborted) abort(); else signal?.addEventListener("abort", abort, { once: true });
    Promise.resolve(promise).then(value => {
      if (!finish(resolve, value) && signal?.aborted) { try { onLateValue?.(value); } catch { /* Cleanup cannot replace the original abort result. */ } }
    }, error => finish(reject, error));
  });
}

async function* abortableBody(body, signal) {
  if (!body || typeof body[Symbol.asyncIterator] !== "function") throw failure("NOT_STREAMING", "模型连接没有可读取的回复正文");
  const iterator = body[Symbol.asyncIterator](); let ended = false;
  try {
    for (;;) {
      if (signal?.aborted) throw signal.reason ?? failure("ABORTED", "回复已停止");
      const part = await awaitAbortable(iterator.next(), signal);
      if (part.done) { ended = true; return; }
      yield part.value;
    }
  } finally {
    // Some transports do not settle a pending next() after AbortSignal. Do
    // not let their cleanup promise keep Stop or the deadline waiting.
    if (!ended) { try { Promise.resolve(iterator.return?.()).catch(() => {}); } catch {} }
  }
}

async function* jsonModelResponseFrames(source, wireApi, maximumBytes = 16 * 1024 * 1024) {
  const decoder = new TextDecoder("utf-8", { fatal: true }); let text = "", size = 0;
  try {
    for await (const chunk of source) {
      size += chunk.byteLength;
      if (size > maximumBytes) throw failure("STREAM_LIMIT", "模型回合数据超过大小限制");
      text += decoder.decode(chunk, { stream: true });
    }
    text += decoder.decode();
  } catch (error) { if (error?.code) throw error; throw failure("INVALID_STREAM", "模型JSON正文编码无效或未读完"); }
  let value; try { value = JSON.parse(text); } catch { throw failure("INVALID_STREAM", "模型JSON正文不是完整JSON"); }
  if (!record(value)) throw failure("INVALID_STREAM", "模型JSON回复格式无效");
  if (value.error) { yield { event: "error", data: JSON.stringify(value) }; return; }
  if (wireApi === "openai-chat-completions") {
    const choices = Array.isArray(value.choices) ? value.choices.filter(choice => choice?.index === 0) : [];
    if (choices.length !== 1 || !record(choices[0].message) || !["stop", "tool_calls"].includes(choices[0].finish_reason))
      throw failure("MODEL_INCOMPLETE", "模型JSON回复没有确认的完整消息终态");
    yield { data: JSON.stringify(value) };
    // This adapter marker is admitted by an explicit complete JSON message,
    // never by EOF or a partial streamed tool argument.
    yield { data: "[DONE]" };
  } else if (wireApi === "responses") {
    const response = value.type === "response.completed" ? value.response : value;
    if (!record(response) || response.status !== "completed" || !Array.isArray(response.output) || typeof response.id !== "string" || !response.id)
      throw failure("MODEL_INCOMPLETE", "模型JSON回复没有确认的Responses完整终态");
    yield { event: "response.completed", data: JSON.stringify({ type: "response.completed", response }) };
  } else if (wireApi === "anthropic-messages") {
    if (value.role !== "assistant" || typeof value.id !== "string" || !value.id || !Array.isArray(value.content)
      || !["end_turn", "stop_sequence", "tool_use", "pause_turn", "refusal"].includes(value.stop_reason))
      throw failure("MODEL_INCOMPLETE", "模型JSON回复没有确认的Anthropic完整终态");
    yield { data: JSON.stringify({ type: "message_start", message: { ...value, content: [] } }) };
    for (const [index, block] of value.content.entries()) {
      if (!record(block)) throw failure("INVALID_STREAM", "模型JSON内容块格式无效");
      yield { data: JSON.stringify({ type: "content_block_start", index, content_block: block }) };
      yield { data: JSON.stringify({ type: "content_block_stop", index }) };
    }
    yield { data: JSON.stringify({ type: "message_delta", delta: { stop_reason: value.stop_reason, stop_sequence: value.stop_sequence ?? null }, usage: value.usage }) };
    yield { data: JSON.stringify({ type: "message_stop" }) };
  } else throw failure("INVALID_PROVIDER", "模型JSON回复协议无效");
}

module.exports = { FIRST_SEMANTIC_EVENT_TIMEOUT_MS, createStreamDeadline, awaitAbortable, abortableBody, jsonModelResponseFrames };
