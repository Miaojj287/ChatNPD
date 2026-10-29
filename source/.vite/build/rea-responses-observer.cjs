"use strict";

// Explicit development observer. Requiring this module never opens a listener.
const http = require("node:http");
const https = require("node:https");
const { randomBytes, timingSafeEqual } = require("node:crypto");
const { Transform } = require("node:stream");
const { StringDecoder } = require("node:string_decoder");
const { performance } = require("node:perf_hooks");
const { projectRequest, projectHeaders, projectSseEvent } = require("./rea-responses-metadata.cjs");

let exclusive = null;
const hopHeaders = new Set(["connection", "keep-alive", "proxy-connection", "proxy-authenticate", "proxy-authorization", "te", "trailer", "transfer-encoding", "upgrade"]);
const safeError = code => Object.assign(new Error("Responses observer unavailable"), { code });
const numericLimit = (value, fallback, maximum) => Number.isSafeInteger(value) && value > 0 ? Math.min(value, maximum) : fallback;
const encoded = headers => typeof headers["content-encoding"] === "string" && headers["content-encoding"].trim().toLowerCase() !== "identity";
const httpVersion = value => ["1.0", "1.1", "2.0", "2"].includes(value) ? value : "unknown";
function developmentRequested({ argv = process.argv, env = process.env } = {}) {
  return Array.isArray(argv) && argv.includes("--chatnpd-responses-observer") || env?.CHATNPD_DEV_RESPONSES_OBSERVER === "1";
}

function fixedBase(value) {
  try {
    const base = new URL(value);
    if (!["http:", "https:"].includes(base.protocol) || base.username || base.password || base.search || base.hash ||
        base.protocol === "http:" && !["127.0.0.1", "localhost", "[::1]"].includes(base.hostname)) throw 0;
    return base;
  } catch { throw safeError("OBSERVER_INVALID_UPSTREAM"); }
}

function forwardingHeaders(message, targetHost) {
  const blocked = new Set(hopHeaders);
  for (const name of String(message.headers.connection ?? "").split(",")) blocked.add(name.trim().toLowerCase());
  if (targetHost != null) blocked.add("host");
  const output = [];
  for (let index = 0; index < message.rawHeaders.length; index += 2) {
    if (!blocked.has(message.rawHeaders[index].toLowerCase())) output.push(message.rawHeaders[index], message.rawHeaders[index + 1]);
  }
  if (targetHost != null) output.push("Host", targetHost);
  return output;
}

class MetadataTap extends Transform {
  constructor(chunk, finish, unavailable) { super(); this.chunk = chunk; this.finish = finish; this.unavailable = unavailable; }
  _transform(bytes, encoding, callback) {
    this.push(bytes);
    try { this.chunk(bytes); } catch { try { this.unavailable(); } catch {} }
    callback();
  }
  _flush(callback) {
    try { this.finish(); } catch { try { this.unavailable(); } catch {} }
    callback();
  }
}

function requestInspector(meta, budget, publish) {
  let chunks = [], size = 0, disabled = false;
  function clear() { for (const chunk of chunks) chunk.fill(0); chunks = []; }
  function unknown(reason) { disabled = true; clear(); meta.request = { state: "unknown", reason }; }
  return {
    unknown,
    chunk(bytes) {
      if (disabled) return;
      size += bytes.length;
      if (size > budget) { unknown("budget"); return; }
      // Copies belong only to the metadata sidecar; forwarded buffers stay intact.
      chunks.push(Buffer.from(bytes));
    },
    finish() {
      if (disabled) { publish("request-metadata-unknown"); return; }
      let copy;
      try {
        copy = Buffer.concat(chunks, size);
        const value = JSON.parse(copy.toString("utf8"));
        if (value == null || typeof value !== "object" || Array.isArray(value)) { unknown("shape"); return; }
        const projection = projectRequest(value);
        meta.request = { state: projection.projectionComplete === false ? "unknown" : "observed", ...projection };
      } catch { unknown("parse"); }
      finally { copy?.fill(0); clear(); publish("request-body-complete"); }
    },
    clear,
  };
}

function sseInspector(meta, limits, publish) {
  const decoder = new StringDecoder("utf8");
  let text = "", data = [], event = "", frameBytes = 0, inspectedBytes = 0, count = 0, disabled = false;
  function unknown(reason) { disabled = true; text = ""; data = []; event = ""; meta.sse.state = "unknown"; meta.sse.reason = reason; }
  function dispatch() {
    if (data.length === 0 && event === "") { frameBytes = 0; return; }
    if (++count > limits.eventCount) { unknown("event-budget"); return; }
    let value = null, projected;
    const body = data.join("\n");
    try {
      if (body === "[DONE]") projected = { event: "done" };
      else { value = body === "" ? null : JSON.parse(body); projected = projectSseEvent(event, value); }
    } catch { unknown("parse"); return; }
    const type = projected.event, firstType = meta.sse.eventCounts[type] == null;
    meta.sse.eventCounts[type] = (meta.sse.eventCounts[type] ?? 0) + 1;
    meta.sse.eventCount += 1;
    meta.sse.errorObjectPresent ||= projected.errorObjectPresent === true;
    meta.sse.errorCodePresent ||= projected.errorCodePresent === true;
    meta.sse.deltaPresent ||= projected.deltaPresent === true;
    meta.sse.state = "observed";
    const elapsed = meta.elapsed();
    meta.timing.firstSseEventMs ??= elapsed;
    meta.timing.lastSseEventMs = elapsed;
    if (type === "response.output_text.delta") meta.timing.firstTextDeltaMs ??= elapsed;
    data = []; event = ""; frameBytes = 0;
    if (firstType) publish("sse-event-type");
  }
  function lines(final) {
    for (;;) {
      const found = /[\r\n]/.exec(text);
      if (found == null) break;
      const index = found.index;
      if (!final && text[index] === "\r" && index === text.length - 1) break;
      const end = text[index] === "\r" && text[index + 1] === "\n" ? 2 : 1;
      const line = text.slice(0, index); text = text.slice(index + end);
      frameBytes += Buffer.byteLength(line) + end;
      if (frameBytes > limits.eventBytes) { unknown("frame-budget"); return; }
      if (line === "") dispatch();
      else if (!line.startsWith(":")) {
        const colon = line.indexOf(":"), field = colon < 0 ? line : line.slice(0, colon);
        const value = colon < 0 ? "" : line.slice(colon + 1).replace(/^ /, "");
        if (field === "data") data.push(value);
        else if (field === "event") event = value;
        // SSE IDs and retry values are not retained in metadata.
      }
      if (disabled) return;
    }
    if (Buffer.byteLength(text) + frameBytes > limits.eventBytes) unknown("frame-budget");
  }
  return {
    unknown,
    chunk(bytes) {
      if (disabled) return;
      inspectedBytes += bytes.length;
      if (inspectedBytes > limits.responseBytes) { unknown("budget"); return; }
      text += decoder.write(bytes); lines(false);
    },
    finish() {
      if (!disabled) {
        text += decoder.end(); lines(true);
        if (!disabled && (text !== "" || data.length > 0 || event !== "")) unknown("incomplete-event");
        else if (!disabled && meta.sse.state === "pending") meta.sse.state = "empty";
      }
      publish("response-body-complete");
    },
    clear() { text = ""; data = []; event = ""; },
  };
}

async function startResponsesObserver(options = {}) {
  if (options.enabled !== true) return Object.freeze({ enabled: false, snapshot: () => ({ enabled: false, state: "disabled" }), close: async () => {}, toJSON: () => ({ enabled: false, state: "disabled" }) });
  if (exclusive != null) throw safeError("OBSERVER_ALREADY_ACTIVE");
  const base = fixedBase(options.upstreamBaseUrl);
  const upstreamPath = `${base.pathname.replace(/\/+$/, "")}/responses`;
  const privatePrefix = `/rea-observer-${randomBytes(32).toString("hex")}`;
  const privatePath = Buffer.from(`${privatePrefix}/responses`);
  const limits = {
    requestBytes: numericLimit(options.requestMetadataBytes, 512 * 1024, 8 * 1024 * 1024),
    responseBytes: numericLimit(options.responseMetadataBytes, 4 * 1024 * 1024, 16 * 1024 * 1024),
    eventBytes: numericLimit(options.eventMetadataBytes, 64 * 1024, 1024 * 1024),
    eventCount: numericLimit(options.maxMetadataEvents, 2048, 8192),
    retainedExchanges: numericLimit(options.retainedExchanges, 16, 64),
  };
  const sockets = new Set(), exchanges = new Set(), recent = [];
  let server, runtimeBaseUrl, closed = false, closePromise, childBinding = null, completed = 0;
  const snapshotRecord = meta => {
    const { elapsed, ...safe } = meta;
    return JSON.parse(JSON.stringify(safe));
  };
  const snapshot = () => ({ enabled: true, state: closed ? "closed" : "listening", activeExchangeCount: exchanges.size,
    completedExchangeCount: completed, socketCount: sockets.size,
    active: [...exchanges].map(exchange => snapshotRecord(exchange.meta)), recent: recent.map(record => JSON.parse(JSON.stringify(record))) });
  function emit(meta, phase) {
    if (typeof options.onMetadata !== "function") return;
    try {
      const pending = options.onMetadata({ source: "responses-byte-observer", phase, ...snapshotRecord(meta) });
      if (pending != null && typeof pending.catch === "function") pending.catch(() => {});
    } catch { /* A diagnostic sink must never interfere with forwarding. */ }
  }
  function trackSocket(socket) { sockets.add(socket); socket.once("close", () => sockets.delete(socket)); }
  function handle(request, response) {
    const raw = request.url ?? "", query = raw.indexOf("?"), pathname = query < 0 ? raw : raw.slice(0, query), candidate = Buffer.from(pathname);
    if (closed || request.method !== "POST" || candidate.length !== privatePath.length || !timingSafeEqual(candidate, privatePath)) {
      request.resume(); response.writeHead(404).end(); return;
    }
    const began = performance.now(), elapsed = () => Math.round((performance.now() - began) * 1000) / 1000;
    const meta = { at: new Date().toISOString(), state: "active", outcome: null, elapsed,
      incomingHttpVersion: httpVersion(request.httpVersion), upstreamRequestHttpVersion: "1.1",
      request: { state: "pending" }, response: { state: "pending" },
      sse: { state: "pending", eventCounts: {}, eventCount: 0, errorObjectPresent: false, errorCodePresent: false, deltaPresent: false },
      byteCounts: { request: 0, response: 0 },
      timing: { requestBodyCompleteMs: null, socketAssignedMs: null, upstreamConnectedMs: null, httpHeadersMs: null,
        firstResponseByteMs: null, firstSseEventMs: null, lastSseEventMs: null, firstTextDeltaMs: null, finishMs: null } };
    let upstream, upstreamResponse, output, outputTap, inputTap, finished = false;
    const publish = phase => { if (!finished || phase === "exchange-finished") emit(meta, phase); };
    const input = requestInspector(meta, limits.requestBytes, publish);
    function finish(outcome) {
      if (finished) return;
      finished = true; meta.state = "finished"; meta.outcome = outcome; meta.timing.finishMs = elapsed();
      if (meta.request.state === "pending") input.unknown("incomplete-body");
      if (meta.response.state === "pending") meta.response = { state: "unknown", reason: "headers-unavailable", httpStatus: null };
      if (meta.sse.state === "pending") meta.sse = { ...meta.sse, state: "unknown", reason: "not-observed" };
      input.clear(); output?.clear(); exchanges.delete(exchange); completed += 1;
      recent.push(snapshotRecord(meta)); if (recent.length > limits.retainedExchanges) recent.shift();
      publish("exchange-finished");
    }
    function abort(outcome) {
      if (finished) return;
      finish(outcome); request.unpipe(inputTap); inputTap.unpipe();
      inputTap.destroy(); outputTap?.destroy(); upstreamResponse?.destroy(); upstream?.destroy(); response.destroy();
    }
    const exchange = { meta, abort }; exchanges.add(exchange);
    inputTap = new MetadataTap(bytes => { meta.byteCounts.request += bytes.length; input.chunk(bytes); }, () => {
      meta.timing.requestBodyCompleteMs = elapsed(); input.finish();
    }, () => input.unknown("inspection-error"));
    if (encoded(request.headers)) input.unknown("content-encoded");
    try {
      const transport = base.protocol === "https:" ? https : http;
      upstream = transport.request({ protocol: base.protocol, hostname: base.hostname.replace(/^\[|\]$/g, ""),
        port: base.port || undefined, method: request.method,
        path: upstreamPath + (query < 0 ? "" : raw.slice(query)),
        headers: forwardingHeaders(request, base.host), agent: false }, received => {
        if (finished) { received.destroy(); return; }
        upstreamResponse = received; meta.timing.httpHeadersMs = elapsed();
        meta.response = { state: "observed", ...projectHeaders(received.statusCode, received.headers["content-type"], {httpVersion:received.httpVersion,contentEncoding:received.headers["content-encoding"]}), upstreamHttpVersion: httpVersion(received.httpVersion) };
        publish("http-headers");
        if (finished) { received.destroy(); return; }
        if (meta.response.contentKind === "sse" && !encoded(received.headers)) output = sseInspector(meta, limits, publish);
        else meta.sse = { ...meta.sse, state: "unknown", reason: encoded(received.headers) ? "content-encoded" : "not-sse" };
        outputTap = new MetadataTap(bytes => {
          meta.byteCounts.response += bytes.length; meta.timing.firstResponseByteMs ??= elapsed(); output?.chunk(bytes);
        }, () => { output?.finish(); }, () => output?.unknown("inspection-error"));
        received.on("aborted", () => abort("upstream-aborted"));
        received.on("error", () => abort("upstream-error"));
        outputTap.on("error", () => abort("stream-error"));
        try { response.writeHead(received.statusCode, received.statusMessage, forwardingHeaders(received)); }
        catch { abort("downstream-error"); return; }
        received.pipe(outputTap).pipe(response);
      });
      upstream.on("socket", socket => {
        trackSocket(socket); meta.timing.socketAssignedMs = elapsed();
        const connected = () => { if (!finished) { meta.timing.upstreamConnectedMs ??= elapsed(); publish("upstream-connected"); } };
        if (!socket.connecting) connected();
        else socket.once(base.protocol === "https:" ? "secureConnect" : "connect", connected);
      });
      upstream.on("information", information => {
        try {
          if (information.statusCode === 100) response.writeContinue();
          else if (information.statusCode === 102) response.writeProcessing();
          else if (information.statusCode === 103 && response.writeEarlyHints) response.writeEarlyHints(information.headers);
        } catch { /* Final response forwarding retains its own error handling. */ }
      });
      upstream.on("error", () => abort("upstream-error"));
      inputTap.on("error", () => abort("stream-error"));
      request.on("aborted", () => abort("downstream-aborted"));
      request.on("error", () => abort("downstream-error"));
      request.on("close", () => { if (!request.complete) abort("downstream-aborted"); });
      response.on("error", () => abort("downstream-error"));
      response.on("close", () => { if (!response.writableFinished) abort("downstream-aborted"); });
      response.on("finish", () => finish("complete"));
      publish("request-open");
      if (!finished) { upstream.flushHeaders(); request.pipe(inputTap).pipe(upstream); }
    } catch { abort("upstream-error"); }
  }
  server = http.createServer(handle);
  server.on("checkContinue", handle);
  server.on("connection", trackSocket);
  server.on("clientError", (_error, socket) => socket.destroy());
  server.requestTimeout = 0; server.timeout = 0;
  const handleObject = {
    enabled: true,
    get runtimeBaseUrl() { if (closed || runtimeBaseUrl == null) throw safeError("OBSERVER_NOT_LISTENING"); return runtimeBaseUrl; },
    configOverrides() { return [`model_providers.rea_custom.base_url=${JSON.stringify(this.runtimeBaseUrl)}`]; },
    snapshot,
    matchesCliArgs(args) { return Array.isArray(args) && runtimeBaseUrl != null && args.includes(`model_providers.rea_custom.base_url=${JSON.stringify(runtimeBaseUrl)}`); },
    bindChild(child) {
      if (closed || childBinding != null || child == null || typeof child.once !== "function" || !this.matchesCliArgs(child.spawnargs)) throw safeError("OBSERVER_CLI_OWNER_MISMATCH");
      const end = () => { this.close().catch(() => {}); };
      childBinding = { child, end }; child.once("exit", end); child.once("error", end);
      if (child.exitCode != null || child.signalCode != null) end();
      return () => this.close();
    },
    close() {
      if (closePromise != null) return closePromise;
      closed = true;
      if (childBinding != null) { childBinding.child.removeListener("exit", childBinding.end); childBinding.child.removeListener("error", childBinding.end); childBinding = null; }
      closePromise = new Promise(resolve => {
        const done = () => { if (exclusive === handleObject) exclusive = null; resolve(); };
        for (const exchange of [...exchanges]) exchange.abort("observer-closed");
        try { server.close(done); } catch { done(); }
        for (const socket of [...sockets]) socket.destroy();
      });
      return closePromise;
    },
    toJSON() { return { enabled: true, state: closed ? "closed" : "listening", activeExchangeCount: exchanges.size }; },
  };
  exclusive = handleObject;
  try {
    await new Promise((resolve, reject) => {
      const failed = () => reject(safeError("OBSERVER_LISTEN_UNAVAILABLE"));
      server.once("error", failed);
      server.listen(0, "127.0.0.1", () => { server.removeListener("error", failed); resolve(); });
    });
    server.on("error", () => { handleObject.close().catch(() => {}); });
    const address = server.address();
    if (address == null || typeof address === "string") throw safeError("OBSERVER_LISTEN_UNAVAILABLE");
    runtimeBaseUrl = `http://127.0.0.1:${address.port}${privatePrefix}`;
    return handleObject;
  } catch { await handleObject.close(); throw safeError("OBSERVER_LISTEN_UNAVAILABLE"); }
}

module.exports = { developmentRequested, startResponsesObserver };
