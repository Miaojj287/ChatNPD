"use strict";
// Work model capabilities (input modalities, context window, reasoning levels,
// multi-agent) reach Codex through model_catalog_json, which app-server 0.169
// reads only at startup: model/list and config/batchWrite{reloadUserConfig}
// keep the startup catalog (research/2026-11-19-work-model-reload/probe-output.txt).
// When the projected catalog on disk differs from the one the running engine
// started with, restart the local app-server like the original provider
// settings do (settings on(): busy check -> appServerLifecycle.restart ->
// reset ["models","list",host]), but only while no loaded thread is active.
const fs = require("node:fs");
const { createHash } = require("node:crypto");

const RETRY_MS = 5000, DEBOUNCE_MS = 800;
let target = null, catalogPath = null, startedHash = null;
let pending = false, timer = null, inFlight = null;

const hashOf = filename => {
  try { return createHash("sha256").update(fs.readFileSync(filename)).digest("hex"); }
  catch { return null; }
};
const log = (message, details) => console.info(`[rea-work-engine-reload] ${message}`, details ?? "");

function schedule(delay) {
  if (timer != null) clearTimeout(timer);
  timer = setTimeout(() => { timer = null; void run(); }, delay);
  timer.unref?.();
}

// Original settings nn(): any loaded thread with status "active" (running,
// waiting on approval or user input) blocks the restart.
async function hasActiveThread(connection) {
  let cursor = null;
  do {
    const page = await connection.sendAppServerRequest("thread/loaded/list", { cursor, limit: 100 });
    const reads = await Promise.all((page?.data ?? []).map(threadId =>
      connection.sendAppServerRequest("thread/read", { threadId, includeTurns: false })));
    if (reads.some(read => read?.thread?.status?.type === "active")) return true;
    cursor = page?.nextCursor ?? null;
  } while (cursor != null);
  return false;
}

async function run() {
  if (inFlight || !pending || !target || !catalogPath) return;
  inFlight = (async () => {
    const current = hashOf(catalogPath);
    if (current == null || current === startedHash) { pending = false; return; }
    const { connection, invalidateModels } = target;
    if (connection.getConnectionState?.() !== "connected") { schedule(RETRY_MS); return; }
    if (await hasActiveThread(connection)) { log("deferred: a Work thread is active"); schedule(RETRY_MS); return; }
    pending = false;
    log("restarting local app-server for the updated model catalog");
    await connection.restart({ intent: "restart" });
    invalidateModels?.();
  })().catch(error => {
    log("restart attempt failed; retrying", error?.message ?? String(error));
    pending = true; schedule(RETRY_MS);
  }).finally(() => { inFlight = null; });
  await inFlight;
}

module.exports = {
  // Main process, right after the local connection is registered.
  attachLocalConnection(connection, invalidateModels) {
    target = { connection, invalidateModels };
    if (pending) schedule(DEBOUNCE_MS);
  },
  // Each app-server spawn reads the catalog present at that moment.
  engineStarting(filename) { catalogPath = filename; startedHash = hashOf(filename); },
  // rea-provider after writing the Work projection.
  catalogWritten(filename) {
    catalogPath = filename;
    if (startedHash == null || hashOf(filename) === startedHash) return;
    pending = true;
    schedule(DEBOUNCE_MS);
  },
};
