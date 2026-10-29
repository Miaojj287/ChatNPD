"use strict";
// Only owns the fresh private metadata transport created for this call.
const fs = require("node:fs/promises");
const path = require("node:path");
const { StringDecoder } = require("node:string_decoder");
const contexts = new WeakMap(), receipts = new WeakMap(), failures = new WeakMap(), usedTransports = new WeakSet(), usedConnections = new WeakSet();
const fail = code => Object.assign(new Error("Responses metadata configuration unavailable"), { code });
const exactArray = (left, right) => Array.isArray(left) && Array.isArray(right) && left.length === right.length && left.every((value, index) => value === right[index]);
const failureCodes = new Set(["CONFIG_CONTEXT_INVALID", "CONFIG_READER_UNAVAILABLE", "CONFIG_READER_ABORTED", "CONFIG_TRANSPORT_NOT_FRESH", "CONFIG_CONTEXT_MISMATCH", "CONFIG_CONNECTION_INVALID", "CONFIG_APP_ARG_LEAK", "CONFIG_PROFILE_CONTEXT_MISMATCH", "CONFIG_OVERRIDE_CONTEXT_MISMATCH", "CONFIG_READER_CLOSED", "CONFIG_READER_FAILED", "CONFIG_METADATA_BUDGET", "CONFIG_METADATA_PARSE", "CONFIG_RPC_REJECTED", "CONFIG_RPC_TIMEOUT", "CONFIG_HIERARCHY_UNAVAILABLE", "CONFIG_CLEANUP_UNCONFIRMED", "ENOENT", "EACCES", "EPERM", "EPIPE", "ECONNRESET", "ERR_INVALID_ARG_TYPE", "ERR_STREAM_WRITE_AFTER_END", "ABORT_ERR", "OTHER"]);
const failureStages = new Set(["context-normalize", "factory-create", "factory-validate", "transport-context", "transport-connect", "connection-shape", "child-argv", "child-home", "runtime-overrides", "stdout-attach", "stdout-jsonl", "initialize-wait", "initialized-send", "config-read-wait", "config-shape", "cleanup", "receipt", "settings-read", "prepare", "unknown"]);
const failureBooleans = ["connectionObserved", "optionsObserved", "childObserved", "childOwned", "stdinWritable", "stdoutReadable", "childExitObserved", "childCloseObserved", "cleanupConfirmed", "initializeReplyObserved", "configReadReplyObserved"];
const failureCounts = ["requestWriteCount", "stdoutChunkCount", "stdoutByteCount", "stdoutLfCount", "stdoutJsonlCount", "rpcResponseCount"];
function projectConfigReadFailure(error, fallbackStage = "unknown") {
  const value = failures.get(error) ?? {};
  const out = { failureStage: failureStages.has(value.failureStage) ? value.failureStage : failureStages.has(fallbackStage) ? fallbackStage : "unknown",
    failureCode: failureCodes.has(error?.code) ? error.code : "OTHER",
    inputFraming: "private-jsonl-lf", stdoutChunkKind: ["none", "buffer", "string", "typed-array", "mixed", "other"].includes(value.stdoutChunkKind) ? value.stdoutChunkKind : "none" };
  for (const key of failureBooleans) out[key] = value[key] === true;
  for (const key of failureCounts) out[key] = Number.isSafeInteger(value[key]) && value[key] >= 0 ? value[key] : 0;
  return out;
}

async function normalizeResponsesContext(input) {
  if (input != null && contexts.has(input)) return input;
  if (input?.hostConfig?.kind !== "local" || input.hostConfig.id !== "local" ||
      !Array.isArray(input.originalOverrides) || input.originalOverrides.some(value => typeof value !== "string" || value.includes("\0"))) throw fail("CONFIG_CONTEXT_INVALID");
  const names = ["providerHome", "repoRoot", "resourcesPath", "expectedCwd"];
  const canonical = {};
  for (const name of names) {
    const value = input[name];
    if (typeof value !== "string" || !path.isAbsolute(value)) throw fail("CONFIG_CONTEXT_INVALID");
    const real = await fs.realpath(value);
    if (!(await fs.stat(real)).isDirectory()) throw fail("CONFIG_CONTEXT_INVALID");
    canonical[name] = real;
  }
  const hostConfig = structuredClone(input.hostConfig);
  const context = { hostConfig, providerHome: input.providerHome, repoRoot: input.repoRoot,
    resourcesPath: input.resourcesPath, expectedCwd: input.expectedCwd,
    defaultOriginator: input.defaultOriginator, originalOverrides: Object.freeze([...input.originalOverrides]) };
  Object.defineProperty(context, "toJSON", { value: () => ({ hostKind: "local", expectedCwdPresent: true, originalOverrideCount: context.originalOverrides.length }) });
  const key = JSON.stringify([canonical, hostConfig, input.defaultOriginator ?? null, context.originalOverrides]);
  contexts.set(context, { key, canonical }); return Object.freeze(context);
}
function contextIdentity(context) { return contexts.get(context)?.key ?? null; }
function receiptMatchesContext(receipt, context) { return receipts.get(receipt)?.contextKey === contextIdentity(context) && contexts.has(context); }
function receiptMatchesChild(receipt, child, extraOverrides) {
  const stored = receipts.get(receipt);
  if (stored == null || !Array.isArray(extraOverrides)) return false;
  const expected = [...stored.spawnargs, ...extraOverrides.flatMap(value => ["-c", value])];
  return exactArray(expected, child?.spawnargs);
}

async function readOriginalResponsesConfig({ context: supplied, createMetadataTransport, signal, timeoutMs = 12000 } = {}) {
  let stage = "context-normalize";
  const diagnostic = { stdoutChunkKind: "none", requestWriteCount: 0, stdoutChunkCount: 0, stdoutByteCount: 0,
    stdoutLfCount: 0, stdoutJsonlCount: 0, rpcResponseCount: 0 };
  try {
  const context = await normalizeResponsesContext(supplied);
  if (typeof createMetadataTransport !== "function") throw fail("CONFIG_READER_UNAVAILABLE");
  if (signal?.aborted) throw fail("CONFIG_READER_ABORTED");
  stage = "factory-create";
  const transport = await createMetadataTransport(context);
  stage = "factory-validate";
  if (transport == null || typeof transport.connect !== "function" || usedTransports.has(transport)) throw fail("CONFIG_TRANSPORT_NOT_FRESH");
  usedTransports.add(transport);
  stage = "transport-context";
  if (transport.options?.repoRoot != null && transport.options.repoRoot !== context.repoRoot) throw fail("CONFIG_CONTEXT_MISMATCH");
  if (transport.options?.hostConfig != null && (transport.options.hostConfig.kind !== "local" || transport.options.hostConfig.id !== "local")) throw fail("CONFIG_CONTEXT_MISMATCH");
  if (signal?.aborted) throw fail("CONFIG_READER_ABORTED");
  let connection, child, owned = false, childClosed = false, parsedConfig, cleanupConfirmed = false;
  const pending = new Map(), decoder = new StringDecoder("utf8");
  let text = "", seenBytes = 0, closedResolve, stdout;
  const closed = new Promise(resolve => { closedResolve = resolve; });
  const rejectPending = code => { for (const request of pending.values()) { clearTimeout(request.timer); request.reject(fail(code)); } pending.clear(); };
  const onClose = () => { childClosed = true; diagnostic.childCloseObserved = true; rejectPending("CONFIG_READER_CLOSED"); closedResolve(); };
  const onExit = () => { diagnostic.childExitObserved = true; };
  const onError = () => rejectPending("CONFIG_READER_FAILED");
  const onAbort = () => rejectPending("CONFIG_READER_ABORTED");
  const onData = bytes => {
    try {
    const kind = typeof bytes === "string" ? "string" : Buffer.isBuffer(bytes) ? "buffer" : ArrayBuffer.isView(bytes) ? "typed-array" : "other";
    diagnostic.stdoutChunkKind = diagnostic.stdoutChunkKind === "none" ? kind : diagnostic.stdoutChunkKind === kind ? kind : "mixed";
    diagnostic.stdoutChunkCount += 1;
    const chunk = typeof bytes === "string" ? bytes : decoder.write(bytes);
    seenBytes += typeof bytes === "string" ? Buffer.byteLength(bytes) : bytes.byteLength;
    diagnostic.stdoutByteCount = seenBytes; diagnostic.stdoutLfCount += chunk.split("\n").length - 1;
    if (seenBytes > 8 * 1024 * 1024) { text = ""; rejectPending("CONFIG_METADATA_BUDGET"); return; }
    text += chunk;
    if (Buffer.byteLength(text) > 4 * 1024 * 1024) { text = ""; rejectPending("CONFIG_METADATA_BUDGET"); return; }
    for (;;) {
      const end = text.indexOf("\n"); if (end < 0) break;
      const line = text.slice(0, end); text = text.slice(end + 1);
      diagnostic.stdoutJsonlCount += 1;
      let response;
      try { response = JSON.parse(line); } catch { diagnostic.failureStage = "stdout-jsonl"; rejectPending("CONFIG_METADATA_PARSE"); continue; }
      const request = pending.get(response.id); if (request == null) continue;
      pending.delete(response.id); clearTimeout(request.timer);
      diagnostic.rpcResponseCount += 1;
      if (response.id === 1) diagnostic.initializeReplyObserved = true;
      if (response.id === 2) diagnostic.configReadReplyObserved = true;
      if (response.error != null) request.reject(fail("CONFIG_RPC_REJECTED"));
      else request.resolve(response.result);
    }
    } catch { diagnostic.failureStage = "stdout-jsonl"; rejectPending("CONFIG_METADATA_PARSE"); }
  };
  const rpc = (id, method, params) => new Promise((resolve, reject) => {
    if (signal?.aborted) { reject(fail("CONFIG_READER_ABORTED")); return; }
    const timer = setTimeout(() => { pending.delete(id); reject(fail("CONFIG_RPC_TIMEOUT")); }, Math.min(Math.max(timeoutMs, 100), 30000));
    pending.set(id, { timer, resolve, reject });
    try {
      // Canonical JSONL is confined to this private short-lived metadata child.
      // Production connection.send is neither altered nor monkeypatched.
      child.stdin.write(JSON.stringify({ id, method, params }) + "\n");
      diagnostic.requestWriteCount += 1;
    } catch { pending.delete(id); clearTimeout(timer); reject(fail("CONFIG_READER_FAILED")); }
  });
  async function waitForExit(milliseconds) {
    if (childClosed) return true;
    let timer;
    try { return await Promise.race([closed.then(() => true), new Promise(resolve => { timer = setTimeout(() => resolve(false), milliseconds); })]); }
    finally { clearTimeout(timer); }
  }
  try {
    stage = "transport-connect";
    connection = await transport.connect(); child = connection?.proc;
    diagnostic.connectionObserved = connection != null; diagnostic.optionsObserved = connection?.options != null;
    diagnostic.childObserved = child != null; diagnostic.stdinWritable = child?.stdin?.writable === true; diagnostic.stdoutReadable = child?.stdout?.readable === true;
    stage = "connection-shape";
    if (connection == null || usedConnections.has(connection) || child == null || !child.stdin || !child.stdout || typeof child.once !== "function") throw fail("CONFIG_CONNECTION_INVALID");
    usedConnections.add(connection); owned = true; diagnostic.childOwned = true;
    child.once("close", onClose); child.once("exit", onExit); child.once("error", onError); child.stdin.on("error", onError);
    stage = "child-argv";
    if (!Array.isArray(child.spawnargs) || child.spawnargs.some(value => typeof value === "string" && value.startsWith("--chatnpd-responses-observer"))) throw fail("CONFIG_APP_ARG_LEAK");
    stage = "child-home";
    const home = connection.options?.env?.CODEX_HOME;
    if (home == null || await fs.realpath(home) !== contexts.get(context).canonical.providerHome) throw fail("CONFIG_PROFILE_CONTEXT_MISMATCH");
    stage = "runtime-overrides";
    if (typeof transport.options?.getConfigOverrides === "function" && !exactArray(await transport.options.getConfigOverrides(), context.originalOverrides)) throw fail("CONFIG_OVERRIDE_CONTEXT_MISMATCH");
    stage = "stdout-attach";
    stdout = child.stdout; stdout.on("data", onData); signal?.addEventListener("abort", onAbort, { once: true });
    if (child.exitCode != null || child.signalCode != null) throw fail("CONFIG_READER_CLOSED");
    stage = "initialize-wait";
    await rpc(1, "initialize", { clientInfo: { name: "chatnpd-responses-metadata", version: "0.0.0" }, capabilities: { experimentalApi: true } });
    stage = "initialized-send";
    child.stdin.write(JSON.stringify({ method: "initialized", params: {} }) + "\n");
    diagnostic.requestWriteCount += 1;
    stage = "config-read-wait";
    parsedConfig = await rpc(2, "config/read", { includeLayers: true, cwd: context.expectedCwd });
    stage = "config-shape";
    if (parsedConfig?.config == null || typeof parsedConfig.config !== "object" || Array.isArray(parsedConfig.config) || !Array.isArray(parsedConfig.layers)) throw fail("CONFIG_HIERARCHY_UNAVAILABLE");
    if (signal?.aborted) throw fail("CONFIG_READER_ABORTED");
  } catch (error) { diagnostic.failureStage ??= stage; throw error; }
  finally {
    stage = "cleanup";
    rejectPending("CONFIG_READER_CLOSED"); stdout?.removeListener("data", onData); signal?.removeEventListener("abort", onAbort); text = "";
    if (owned) {
      // Close only the child returned by the fresh factory's own connect call.
      if (!childClosed) { try { child.stdin.end(); } catch {} }
      if (!await waitForExit(450)) { try { connection.close(); } catch {} }
      // The original transport's shutdown can finish after the former five
      // second window. Await this exact private child; never treat a timeout as
      // proof of exit or reuse its observer route before cleanup is confirmed.
      cleanupConfirmed = await waitForExit(30000);
      diagnostic.cleanupConfirmed = cleanupConfirmed;
      diagnostic.childExitObserved ||= child.exitCode != null || child.signalCode != null;
      child.removeListener("close", onClose); child.removeListener("exit", onExit); child.removeListener("error", onError); child.stdin.removeListener("error", onError);
    }
  }
  if (!cleanupConfirmed) throw fail("CONFIG_CLEANUP_UNCONFIRMED");
  stage = "receipt";
  const profileSelectionPresent = child.spawnargs.some(value => value === "--profile" || value === "-p" || typeof value === "string" && value.startsWith("--profile=")) ||
    parsedConfig.config.profile != null || context.originalOverrides.some(value => /^\s*(?:profile|config_profile)\s*=/.test(value));
  const safe = Object.freeze({ source: "original-config/read", includeLayers: true, layerCount: parsedConfig.layers.length,
    profileSelectionPresent,
    rpcCount: 2, cleanupConfirmed: true, credentialFileReadByController: false, inferenceRequests: 0 });
  const receipt = {};
  Object.defineProperties(receipt, { config: { value: parsedConfig.config }, layers: { value: parsedConfig.layers },
    context: { value: context }, safe: { value: safe }, toJSON: { value: () => safe } });
  receipts.set(receipt, { contextKey: contextIdentity(context), spawnargs: [...child.spawnargs] });
  return Object.freeze(receipt);
  } catch (error) {
    const safe = fail(failureCodes.has(error?.code) ? error.code : "OTHER");
    failures.set(safe, { ...diagnostic, failureStage: diagnostic.failureStage ?? stage });
    throw safe;
  }
}

module.exports = { normalizeResponsesContext, contextIdentity, receiptMatchesContext, receiptMatchesChild, readOriginalResponsesConfig, projectConfigReadFailure };
