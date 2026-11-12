"use strict";

// Main-only consumer of the signed native helper. This observes the already
// owned Chrome process; it never launches Chrome or supplies credentials.
const fs = require("node:fs/promises"), path = require("node:path");
const { spawn: defaultSpawn } = require("node:child_process");
const { createHash, randomUUID } = require("node:crypto");
const HASH = /^[0-9a-f]{64}$/, TOKEN = /^[A-Za-z0-9_.:-]{1,512}$/;
const SCHEMA = "ChatNPDChromeNativeConfirmationState.v1";
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/;
const plain = value => value !== null && typeof value === "object" && !Array.isArray(value);
const integer = value => Number.isSafeInteger(value) && value >= 0;
const sameIdentity = (left, right) => left?.pid === right.pid && left.startedAtSeconds === right.startedAtSeconds && left.startedAtMicroseconds === right.startedAtMicroseconds;
const fail = code => Object.assign(Error("Chrome 原生确认观察尚未就绪"), { code });

function projectNativeObservation(raw, identity, observerId = null) {
  if (!plain(raw) || raw.schema !== SCHEMA || raw.version !== 1 || raw.operation !== "confirmation-state" || raw.mode !== "observe" ||
      !["armed", "state", "budget", "unavailable", "observer-ended"].includes(raw.phase) || !plain(raw.observation) ||
      !["present", "absent-in-scope", "unknown"].includes(raw.state) || raw.noNativeConfirmationUI !== null ||
      raw.coverage?.scope !== "owned-chrome-pid-native-widget-structure-outside-webareas" || raw.coverage.allNativeAuthenticationSurfacesCovered !== false ||
      raw.coverage.actionPerformed !== false || raw.coverage.textOrTitleOrValueRead !== false || raw.coverage.screenshotCaptured !== false)
    throw fail("chrome_native_confirmation_protocol_invalid");
  const observation = raw.observation, id = observation.id;
  if (id !== null && !UUID.test(id ?? "") || observerId && id !== observerId ||
      ["eventSequence", "registeredMarkerDestroyedSequence", "registeredMarkerDestroyedEvents", "budgetSequence", "sampleSequence"].some(key => !integer(observation[key])))
    throw fail("chrome_native_confirmation_protocol_invalid");
  const owned = raw.verificationComplete === true && raw.identityStable === true && Array.isArray(raw.matches) &&
    raw.matches.length === 1 && sameIdentity(raw.matches[0], identity);
  if (raw.verificationComplete === true && !owned) throw fail("chrome_native_confirmation_owner_changed");
  const counts = raw.markerCounts;
  const markersKnown = plain(counts) && ["sheet", "dialog", "modal-window"].every(key => integer(counts[key]) && counts[key] <= 128);
  const markers = markersKnown ? counts.sheet + counts.dialog + counts["modal-window"] : null;
  const continuous = observation.observerRegistered === true && observation.notificationsContinuousAcrossBudgets === true && UUID.test(id ?? "");
  const complete = owned && continuous && markersKnown && raw.structureCoverageComplete === true && raw.nativeScopeCoverageComplete === true;
  const absent = complete && raw.state === "absent-in-scope" && markers === 0 && raw.noNativeConfirmationInCoveredScope === true;
  const closed = absent && observation.closureObserved === true && observation.registeredMarkerDestroyedEvents > 0 &&
    observation.closureSource === "registered-owned-marker-AXUIElementDestroyed-and-complete-post-clear";
  return Object.freeze({ schema: SCHEMA, observerId: id, phase: raw.phase, owned, continuous, complete,
    accessibilityPermissionUnavailable: raw.phase === "unavailable" && raw.reason === "accessibility-permission-unavailable-no-prompt",
    armed: complete && observation.armed === true, absent, markers,
    presenceObserved: owned && continuous && markersKnown && markers > 0 && raw.nativeMarkerPresenceObserved === true,
    closureObserved: closed, eventSequence: observation.eventSequence,
    destroyedSequence: observation.registeredMarkerDestroyedSequence, destroyedEvents: observation.registeredMarkerDestroyedEvents,
    budgetSequence: observation.budgetSequence, sampleSequence: observation.sampleSequence,
    noNativeConfirmationUI: null, globalCompletionVerified: false,
    excluded: Object.freeze(["GAIA targets", "OS/passkey/other PID authentication", "unexposed or unrecognized structures"]) });
}

async function createChromeNativeConfirmationWatcher({ helper, helperSha256, profileRoot, chromeExecutable, identity, binding,
  assertOwner, signal, onState = () => {}, spawn = defaultSpawn, replyDeadlineMs = 10000 } = {}) {
  if (![helper, profileRoot, chromeExecutable].every(value => typeof value === "string" && path.isAbsolute(value) && !/[\u0000-\u001f\u007f]/.test(value)) ||
      !HASH.test(helperSha256 ?? "") || !plain(identity) || !integer(identity.pid) || identity.pid < 1 ||
      !integer(identity.startedAtSeconds) || identity.startedAtSeconds < 1 || !integer(identity.startedAtMicroseconds) || identity.startedAtMicroseconds >= 1000000 ||
      !plain(binding) || !TOKEN.test(binding.profileId ?? "") || !integer(binding.engineGeneration) || binding.engineGeneration < 1 ||
      !HASH.test(binding.nativeProfileOwnerKey ?? "") || typeof assertOwner !== "function" ||
      !integer(replyDeadlineMs) || replyDeadlineMs < 1000 || replyDeadlineMs > 15000) throw fail("chrome_native_confirmation_configuration_invalid");
  const processIdentity = Object.freeze({ pid: identity.pid, startedAtSeconds: identity.startedAtSeconds, startedAtMicroseconds: identity.startedAtMicroseconds });
  const ownerBinding = Object.freeze({ profileId: binding.profileId, engineGeneration: binding.engineGeneration, nativeProfileOwnerKey: binding.nativeProfileOwnerKey });
  if (signal?.aborted) throw fail("chrome_native_confirmation_canceled");
  await assertOwner(ownerBinding, processIdentity);
  const stat = await fs.lstat(helper);
  if (!stat.isFile() || stat.isSymbolicLink() || stat.size > 8388608 || !(stat.mode & 0o111)) throw fail("chrome_native_confirmation_helper_invalid");
  const bytes = await fs.readFile(helper);
  try { if (createHash("sha256").update(bytes).digest("hex") !== helperSha256) throw fail("chrome_native_confirmation_helper_changed"); }
  finally { bytes.fill(0); }
  await assertOwner(ownerBinding, processIdentity);
  if (signal?.aborted) throw fail("chrome_native_confirmation_canceled");
  const child = spawn(helper, ["confirmation-state", profileRoot, chromeExecutable,
    [processIdentity.pid, processIdentity.startedAtSeconds, processIdentity.startedAtMicroseconds].join(":"), "observe"],
    { shell: false, stdio: ["pipe", "pipe", "pipe"], windowsHide: true });
  const decoder = new TextDecoder("utf-8", { fatal: true }), waiters = new Set(), actions = new Map();
  let observerId = null, state = null, lineSequence = 0, pendingText = "", stderrBytes = 0;
  let ended = false, poisoned = false, stopRequested = false, closing = null, lastExitResult = null, sampleTail = Promise.resolve(), requestedSample = 0;
  let exitResolve; const exit = new Promise(resolve => { exitResolve = resolve; });
  const stopPipe = () => { try { if (!child.stdin.destroyed) { child.stdin.write("stop\n"); child.stdin.end(); } } catch {} };
  function unavailable(code) {
    state = Object.freeze({ ...ownerBinding, observerId, phase: "observer-ended", owned: false, continuous: false, complete: false,
      armed: false, absent: false, presenceObserved: false, closureObserved: false, noNativeConfirmationUI: null, globalCompletionVerified: false, code });
    for (const waiter of [...waiters]) waiter.reject(fail(code));
    try { onState(state); } catch {}
  }
  function accept(raw) {
    if (ended || poisoned || stopRequested) return;
    const next = projectNativeObservation(raw, processIdentity, observerId);
    if (next.observerId && !observerId) observerId = next.observerId;
    if (state?.eventSequence != null && (next.eventSequence < state.eventSequence || next.destroyedSequence < state.destroyedSequence ||
        next.destroyedEvents < state.destroyedEvents || next.budgetSequence < state.budgetSequence || next.sampleSequence < state.sampleSequence))
      throw fail("chrome_native_confirmation_sequence_invalid");
    state = Object.freeze({ ...next, ...ownerBinding, lineSequence: ++lineSequence });
    for (const action of actions.values()) if (action.dispatchAttempted && next.observerId === action.observerId &&
      next.eventSequence > action.baseline.eventSequence && next.presenceObserved) {
      action.markerPresenceObserved = true; action.presenceSequence = Math.max(action.presenceSequence, next.eventSequence);
    }
    for (const waiter of [...waiters]) if (waiter.predicate(state)) waiter.resolve(state);
    try { onState(state); } catch {}
    if (next.phase === "observer-ended") { ended = true; unavailable("chrome_native_confirmation_observer_ended"); }
  }
  child.stdout.on("data", chunk => {
    if (poisoned || ended || stopRequested) return;
    try {
      pendingText += decoder.decode(chunk, { stream: true });
      if (pendingText.length > 262144) throw fail("chrome_native_confirmation_output_limit");
      let at;
      while ((at = pendingText.indexOf("\n")) !== -1) {
        const line = pendingText.slice(0, at); pendingText = pendingText.slice(at + 1);
        if (!line || line.length > 65536) throw fail("chrome_native_confirmation_protocol_invalid");
        accept(JSON.parse(line));
      }
    } catch { poisoned = true; unavailable("chrome_native_confirmation_protocol_invalid"); stopPipe(); }
  });
  child.stderr.on("data", chunk => { stderrBytes += chunk.length; if (stderrBytes > 16384) { poisoned = true; unavailable("chrome_native_confirmation_diagnostic_limit"); stopPipe(); } });
  child.on("error", () => { ended = true; unavailable("chrome_native_confirmation_launch_failed"); lastExitResult = { exited: true, failed: true }; exitResolve(lastExitResult); });
  child.on("exit", (code, signalName) => { ended = true; unavailable("chrome_native_confirmation_observer_ended"); lastExitResult = { exited: true, code, signal: signalName }; exitResolve(lastExitResult); });
  const abort = () => { stopRequested = true; unavailable("chrome_native_confirmation_canceled"); stopPipe(); };
  signal?.addEventListener("abort", abort, { once: true });
  if (signal?.aborted) abort();
  function waitFor(predicate) {
    if (ended || poisoned || stopRequested || signal?.aborted) return Promise.reject(fail("chrome_native_confirmation_observer_unavailable"));
    if (state && predicate(state)) return Promise.resolve(state);
    return new Promise((resolve, reject) => {
      const timer = setTimeout(() => done(null, fail("chrome_native_confirmation_reply_pending")), replyDeadlineMs);
      const waiter = { predicate, resolve: value => done(value), reject: error => done(null, error) };
      function done(value, error) { if (!waiters.delete(waiter)) return; clearTimeout(timer); error ? reject(error) : resolve(value); }
      waiters.add(waiter);
    });
  }
  async function sample() {
    const next = sampleTail.catch(() => {}).then(async () => {
      if (ended || poisoned || stopRequested || !observerId) throw fail("chrome_native_confirmation_observer_unavailable");
      await assertOwner(ownerBinding, processIdentity);
      const wanted = Math.max(requestedSample, state?.sampleSequence ?? 0) + 1;
      requestedSample = wanted;
      await new Promise((resolve, reject) => child.stdin.write("sample\n", error => error ? reject(fail("chrome_native_confirmation_control_unavailable")) : resolve()));
      // Only a processed sample's acknowledgement is fresh. A buffered state,
      // budget event, successful write or elapsed time cannot satisfy this wait.
      const value = await waitFor(value => value.observerId === observerId && value.sampleSequence >= wanted);
      await assertOwner(ownerBinding, processIdentity); return value;
    });
    sampleTail = next; return next;
  }
  function requireAction(actionId) {
    const action = actions.get(actionId);
    if (!action || ended || poisoned || stopRequested || action.observerId !== observerId) throw fail("chrome_native_confirmation_action_changed");
    return action;
  }
  async function beginAction({ actionId, targetId, targetGeneration, method } = {}) {
    if (!UUID.test(actionId ?? "") || !TOKEN.test(targetId ?? "") || !TOKEN.test(targetGeneration ?? "") ||
        !["showSyncPassphraseDialog", "startSyncingWithEmail", "startKeyRetrieval", "startSignIn", "javascript-dialog"].includes(method) ||
        actions.size || actions.has(actionId)) throw fail("chrome_native_confirmation_action_invalid");
    const current = await sample();
    if (!current.armed || !current.complete || !current.absent) throw fail("chrome_native_confirmation_existing_or_unknown_ui");
    const token = randomUUID(), action = { token, actionId, targetId, targetGeneration, method, observerId,
      baseline: current, dispatchAttempted: false, originalDispatchObserved: false, markerPresenceObserved: false, presenceSequence: current.eventSequence };
    actions.set(actionId, action);
    return Object.freeze({ ...ownerBinding, actionId, token, targetId, targetGeneration, observerId,
      baselineEventSequence: current.eventSequence, baselineDestroyedSequence: current.destroyedSequence, sampleSequence: current.sampleSequence });
  }
  async function prepareDispatch(actionId, token) {
    const action = requireAction(actionId); if (action.token !== token || action.dispatchAttempted) throw fail("chrome_native_confirmation_action_changed");
    const current = await sample();
    if (!current.armed || !current.complete || !current.absent) throw fail("chrome_native_confirmation_existing_or_unknown_ui");
    action.baseline = current; action.presenceSequence = current.eventSequence; action.dispatchAttempted = true;
    return Object.freeze({ dispatchPrepared: true, actionId, observerId, sampleSequence: current.sampleSequence });
  }
  function recordDispatch(actionId, token, receipt) {
    const action = requireAction(actionId);
    if (action.token !== token || !action.dispatchAttempted || receipt?.dispatchAttempted !== true) throw fail("chrome_native_confirmation_dispatch_unverified");
    action.originalDispatchObserved = true; return Object.freeze({ recorded: true, actionId, authenticationCompleted: false });
  }
  async function localClosure(actionId, token) {
    const action = requireAction(actionId); if (action.token !== token) throw fail("chrome_native_confirmation_action_changed");
    const current = await sample();
    const verified = action.originalDispatchObserved && action.markerPresenceObserved && current.complete && current.absent && current.closureObserved &&
      current.eventSequence > action.presenceSequence && current.destroyedSequence > action.baseline.destroyedSequence && current.destroyedEvents > action.baseline.destroyedEvents;
    return Object.freeze({ ...ownerBinding, actionId, observerId, localClosureVerified: verified,
      originalDispatchObserved: action.originalDispatchObserved, armed: current.armed === true,
      localCoverageComplete: current.complete === true, absentInLocalScope: current.absent === true,
      markerPresenceAfterDispatchObserved: action.markerPresenceObserved, sampleSequence: current.sampleSequence,
      closureEventSequence: verified ? current.destroyedSequence : null, noNativeConfirmationUI: null, globalCompletionVerified: false,
      authenticationCompleted: false, cloudDataTransferVerified: false, excluded: current.excluded });
  }
  async function close() {
    if (lastExitResult) return Object.freeze({ ...lastExitResult, chromeClosed: false, authenticationCompleted: false });
    if (closing) return closing;
    closing = (async () => {
      stopRequested = true; unavailable("chrome_native_confirmation_observer_stopping"); stopPipe();
      let timer; const result = await Promise.race([exit, new Promise(resolve => { timer = setTimeout(() => resolve({ exited: false, stopping: true }), 10000); })]);
      clearTimeout(timer); signal?.removeEventListener("abort", abort);
      // This closes only the observer's pipe. A delayed exit remains pending;
      // it never kills Chrome or turns an observer timeout into UI completion.
      return Object.freeze({ ...result, chromeClosed: false, authenticationCompleted: false });
    })();
    const result = await closing;
    if (result.exited !== true) closing = null;
    return result;
  }
  try {
    const initial = await waitFor(value => value.observerId && value.continuous || value.accessibilityPermissionUnavailable === true);
    if (initial.accessibilityPermissionUnavailable === true) throw fail("chrome_native_confirmation_accessibility_unavailable");
    await assertOwner(ownerBinding, processIdentity);
  }
  catch (error) {
    const stopped = await close();
    if (stopped.exited !== true) { error.observerCleanup = close; error.observerStopPending = true; }
    throw error;
  }
  return Object.freeze({ binding: ownerBinding, identity: processIdentity, sample, beginAction, prepareDispatch, recordDispatch, localClosure, close,
    snapshot: () => state, alive: () => !ended && !poisoned && !stopRequested && !signal?.aborted });
}

module.exports = { createChromeNativeConfirmationWatcher, projectNativeObservation };
