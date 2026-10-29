"use strict";
const fs = require("node:fs/promises");
const path = require("node:path");
const { parse: parseToml } = require("./rea-vendor-smol-toml.cjs");
const { startResponsesObserver } = require("./rea-responses-observer.cjs");
const { normalizeResponsesContext, contextIdentity, receiptMatchesContext, receiptMatchesChild, readOriginalResponsesConfig, projectConfigReadFailure } = require("./rea-responses-config-reader.cjs");

function normalizeBase(value) {
  try {
    const url = new URL(value);
    if (!["http:", "https:"].includes(url.protocol) || url.username || url.password || url.search || url.hash ||
        url.protocol === "http:" && !["127.0.0.1", "localhost", "[::1]"].includes(url.hostname)) return null;
    return url.href.replace(/\/+$/, "");
  } catch { return null; }
}
function routingOverridesMatch(config, overrides) {
  for (const override of overrides) {
    if (!/^\s*(?:model_provider\b|model_providers\b|profile\b|config_profile\b|profiles\b)/.test(override)) continue;
    let parsed;
    try { parsed = parseToml(override); } catch { return false; }
    if (parsed.profile != null || parsed.config_profile != null || parsed.profiles != null) return false;
    if (parsed.model_provider != null && parsed.model_provider !== config.model_provider) return false;
    const supplied = parsed.model_providers?.rea_custom, effective = config.model_providers?.rea_custom;
    if (supplied?.wire_api != null && supplied.wire_api !== effective?.wire_api) return false;
    if (supplied?.base_url != null && normalizeBase(supplied.base_url) !== normalizeBase(effective?.base_url)) return false;
  }
  return true;
}
function createResponsesDevelopmentController(options = {}) {
  const requested = options.requested === true;
  const readSettings = options.readSettings ?? (async context => {
    const value = JSON.parse(await fs.readFile(path.join(context.providerHome, "rea-provider.json"), "utf8"));
    return { wireApi: value.wireApi, baseUrl: value.baseUrl };
  });
  const startObserver = options.startObserver ?? startResponsesObserver;
  let active = null, preparing = null, generation = 0, closed = false, closePromise, lastReason = requested ? "ready" : "disabled", lastFailure = null;
  const snapshot = () => ({ requested, state: closed ? "closed" : preparing != null ? "preparing" : active?.child != null ? "bound" : active != null ? "ready" : requested ? "direct" : "off",
    reason: lastReason, observerActive: active != null, metadataReadPending: preparing != null, failure: lastFailure });
  const status = (state, reason, failure = null) => {
    lastReason = reason;
    lastFailure = failure;
    if (typeof options.onStatus === "function") try { const result = options.onStatus({ source: "responses-development", state, reason, ...failure }); result?.catch?.(() => {}); } catch {}
  };
  const direct = (reason, failure) => { status(requested ? "direct" : "off", reason, failure); return []; };
  async function disposeRecord(record) {
    if (record.child != null && record.onExit != null) { record.child.removeListener("exit", record.onExit); record.child.removeListener("error", record.onExit); }
    await record.observer.close();
    if (active === record) active = null;
  }
  async function prepare(context, createMetadataTransport, epoch, signal) {
    let receipt, saved, stage = "prepare";
    try {
      receipt = await readOriginalResponsesConfig({ context, createMetadataTransport, signal, timeoutMs: options.timeoutMs });
      if (closed || generation !== epoch || signal.aborted) return direct(closed ? "closed" : "config-unavailable");
      if (!receiptMatchesContext(receipt, context)) return direct("config-context-mismatch");
      // config/read is the authority. Never manually overlay profile tables on
      // its raw response when the active profile's resolved view is unconfirmed.
      if (receipt.safe.profileSelectionPresent) return direct("profile-context-mismatch");
      stage = "settings-read"; saved = await readSettings(context);
    } catch (error) { return direct(closed ? "closed" : "config-unavailable", projectConfigReadFailure(error, stage)); }
    const config = receipt.config, provider = config.model_providers?.rea_custom;
    if (!routingOverridesMatch(config, context.originalOverrides)) return direct("config-context-mismatch");
    if (config.model_provider !== "rea_custom") return direct("provider-mismatch");
    if (saved?.wireApi !== "responses" || provider?.wire_api !== "responses") return direct("wire-api-mismatch");
    const savedBase = normalizeBase(saved.baseUrl), effectiveBase = normalizeBase(provider.base_url);
    if (savedBase == null || effectiveBase == null) return direct("base-unavailable");
    if (savedBase !== effectiveBase) return direct("base-mismatch");
    if (closed || generation !== epoch || signal.aborted) return direct(closed ? "closed" : "config-unavailable");
    let observer;
    try { observer = await startObserver({ enabled: true, upstreamBaseUrl: effectiveBase, onMetadata: options.onMetadata }); }
    catch { return direct("start-unavailable"); }
    if (closed || generation !== epoch || signal.aborted) { await observer.close(); return direct(closed ? "closed" : "config-unavailable"); }
    let overrides;
    try { overrides = observer.configOverrides(); }
    catch { await observer.close(); return direct("start-unavailable"); }
    active = { context, key: contextIdentity(context), receipt, observer, overrides: [...overrides], child: null, onExit: null };
    status("ready", "ready"); return [...overrides];
  }
  return Object.freeze({
    async getConfigOverrides(input, createMetadataTransport) {
      if (closed) return direct("closed");
      if (!requested) return direct("disabled");
      if (input?.hostConfig?.kind !== "local" || input.hostConfig.id !== "local") return direct("nonlocal");
      if (typeof options.expectedCwd !== "string" || !path.isAbsolute(options.expectedCwd)) return direct("cwd-required");
      if (typeof createMetadataTransport !== "function") return direct("reader-unavailable");
      let context;
      try { context = await normalizeResponsesContext({ ...input, providerHome: options.providerHome, expectedCwd: options.expectedCwd }); }
      catch (error) { return direct("context-invalid", projectConfigReadFailure(error, "context-normalize")); }
      if (closed) return direct("closed");
      const key = contextIdentity(context);
      if (active != null) {
        if (active.child?.exitCode != null || active.child?.signalCode != null) await disposeRecord(active);
        else if (active.key !== key) return direct("busy-context");
        else if (active.child != null) return direct("child-already-bound");
        else return direct("busy-context");
      }
      if (preparing != null) return direct("busy-context");
      const epoch = ++generation, abort = new AbortController();
      const operation = { key, abort, promise: null }; preparing = operation; status("preparing", "ready");
      operation.promise = prepare(context, createMetadataTransport, epoch, abort.signal)
        .catch(error => direct(closed ? "closed" : "config-unavailable", projectConfigReadFailure(error, "prepare")))
        .finally(() => { if (preparing === operation) preparing = null; });
      return [...await operation.promise];
    },
    bindChild(child) {
      if (active == null || child == null || !active.observer.matchesCliArgs(child.spawnargs)) return { status: "not-observed", requiresDirectRestart: false };
      const record = active;
      if (record.child === child) return { status: "bound", requiresDirectRestart: false };
      if (record.child != null || !receiptMatchesChild(record.receipt, child, record.overrides)) {
        status("direct", record.child != null ? "child-already-bound" : "child-mismatch");
        return { status: "mismatch", requiresDirectRestart: true };
      }
      try { record.observer.bindChild(child); } catch { status("direct", "child-mismatch"); return { status: "mismatch", requiresDirectRestart: true }; }
      record.child = child;
      record.onExit = () => { generation += 1; disposeRecord(record).then(() => status(closed ? "closed" : "direct", closed ? "closed" : "observer-closed"), () => status("direct", "config-unavailable")); };
      child.once("exit", record.onExit); child.once("error", record.onExit); status("bound", "bound");
      return { status: "bound", requiresDirectRestart: false };
    },
    async discardUnbound() {
      if (active?.child != null) return false;
      generation += 1;
      const pending = preparing;
      pending?.abort.abort();
      try { await pending?.promise; } catch {}
      if (active == null || active.child != null) return false;
      const record = active;
      await disposeRecord(record); status(closed ? "closed" : "direct", closed ? "closed" : "child-mismatch");
      return true;
    },
    close() {
      if (closePromise != null) return closePromise;
      closed = true; generation += 1; status("closing", "closed"); preparing?.abort.abort();
      closePromise = (async () => { try { await preparing?.promise; } catch {} if (active != null) await disposeRecord(active); status("closed", "closed"); })();
      return closePromise;
    },
    snapshot,
    toJSON: snapshot,
  });
}
module.exports = { createResponsesDevelopmentController };
