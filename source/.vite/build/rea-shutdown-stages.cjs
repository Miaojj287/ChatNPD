"use strict";

/** Observe shutdown work without changing its completion or its return value. */
const STAGES = new Set([
  "global-state.flush", "settings.flush", "micro.stop", "tracing.flush",
  "flush-barrier", "context.flush-and-dispose", "disposables.dispose",
  "second-quit.request",
]);

function createTracer({ sink = event => console.info("[chatnpd:shutdown-stage] " + JSON.stringify(event)),
  now = Date.now, pid = process.pid } = {}) {
  let sequence = 0, invocation = 0, evictedObservations = 0;
  const rows = [], events = [];
  function emit(row, phase, outcome) {
    let at;
    try { at = now(); } catch { at = null; }
    const event = { sequence: ++sequence, invocation: row.invocation, pid,
      stage: row.stage, phase, at, ...(outcome == null ? {} : { outcome }) };
    if (events.length >= 256) events.shift();
    events.push(event);
    // Logging failure must never fail a user's flush or replace its error.
    try { sink({ ...event }); } catch {}
  }
  function settled(row, outcome) {
    if (row.status !== "running") return;
    row.status = "settled"; row.outcome = outcome;
    if (outcome === "rejected") emit(row, "error", outcome);
    emit(row, "settled", outcome);
  }
  function run(stage, operation) {
    // Root calls only static, declared stage labels. Unknown labels cannot
    // disclose an accidental URL, request body, or key in diagnostics.
    if (!STAGES.has(stage)) return operation();
    const row = { invocation: ++invocation, stage, status: "running", outcome: null,
      observation: "pending" };
    if (rows.length >= 64) { rows.shift(); evictedObservations++; }
    rows.push(row); emit(row, "started");
    let result;
    try { result = operation(); }
    catch (error) { settled(row, "rejected"); throw error; }
    if (result == null || typeof result !== "object" && typeof result !== "function") {
      row.observation = "synchronous"; settled(row, "fulfilled"); return result;
    }
    try {
      // Observe the real promise once and return it unchanged. Calling the
      // intrinsic supports promises from another realm without invoking an
      // overridden `then` or assimilating an arbitrary thenable twice.
      Promise.prototype.then.call(result,
        () => settled(row, "fulfilled"), () => settled(row, "rejected"));
      row.observation = "promise";
    } catch {
      // Unsupported thenables/objects remain explicitly unobserved. They are
      // returned untouched for the original Promise.allSettled to handle.
      row.observation = "unavailable";
    }
    return result;
  }
  function snapshot() {
    return { pid, evictedObservations, stages: rows.map(row => ({ ...row })),
      events: events.map(event => ({ ...event })) };
  }
  return { run, snapshot };
}

const tracer = createTracer();
module.exports = { createTracer, run: tracer.run, snapshot: tracer.snapshot };
