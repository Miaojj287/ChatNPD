"use strict";

// Main-only observer of the private Chrome connection. Targets are a
// conservative confirmation set; a URL match never grants input or ownership.
const { randomUUID } = require("node:crypto");
const TOKEN = /^[A-Za-z0-9_.:-]{1,512}$/, HASH = /^[0-9a-f]{64}$/;
const plain = value => value !== null && typeof value === "object" && !Array.isArray(value);
const fail = code => Object.assign(Error("账号页面的确认状态尚未取得"), { code });
const CONFIRMATION_HOSTS = new Set(["chrome-signin", "signin", "sync-confirmation", "signin-error", "profile-customization",
  "signin-dice-web-intercept.top-chrome", "signin-email-confirmation", "history-sync-optin", "managed-user-profile-notice", "profile-picker"]);
function confirmationKind(value) {
  try {
    const url = new URL(value);
    if (url.username || url.password) return "unknown";
    if (url.protocol === "https:" && url.hostname === "accounts.google.com") return "gaia";
    if (["chrome:", "chrome-untrusted:"].includes(url.protocol) && CONFIRMATION_HOSTS.has(url.hostname)) return "chrome-confirmation";
    if (["http:", "https:", "chrome:", "about:"].includes(url.protocol)) return "other";
    return "unknown";
  } catch { return "unknown"; }
}

async function createAccountTargetLifecycleWatcher({ binding, targetId, targetGeneration, actionId,
  readTargets, assertOwner, subscribe, onClose, isOwnedOrdinary, onChange = () => {}, browserContextId = null } = {}) {
  if (!plain(binding) || !HASH.test(binding.nativeProfileOwnerKey ?? "") ||
      !Number.isSafeInteger(binding.engineGeneration) || binding.engineGeneration < 1 || !TOKEN.test(binding.profileId ?? "") ||
      ![targetId, targetGeneration, actionId].every(value => TOKEN.test(value ?? "")) ||
      [readTargets, assertOwner, subscribe, onClose, isOwnedOrdinary].some(value => typeof value !== "function"))
    throw fail("chrome_account_target_watch_invalid");
  const owner = Object.freeze({ profileId: binding.profileId, engineGeneration: binding.engineGeneration,
    nativeProfileOwnerKey: binding.nativeProfileOwnerKey, targetId, targetGeneration, actionId });
  const observerId = randomUUID(), targets = new Map(), candidates = new Map(), destroyed = new Map();
  let sequence = 0, revision = 0, prepared = false, dispatchRecorded = false, preparedSequence = null;
  let stopped = false, coverageLost = false, baseline = null, sampleTail = Promise.resolve(), offEvent = null, offClose = null;
  const projection = info => {
    if (!plain(info) || !TOKEN.test(info.targetId ?? "") || typeof info.type !== "string" ||
        info.browserContextId != null && !TOKEN.test(info.browserContextId)) throw fail("chrome_account_target_inventory_invalid");
    return Object.freeze({ targetId: info.targetId, page: ["page", "other", "tab", "webview", "iframe"].includes(info.type), context: info.browserContextId ?? null,
      kind: confirmationKind(info.url), ownedOrdinary: isOwnedOrdinary(info.targetId) === true });
  };
  const relevant = row => row.page && row.context === browserContextId && !row.ownedOrdinary &&
    ["gaia", "chrome-confirmation"].includes(row.kind);
  function event(event) {
    if (stopped || !plain(event) || event.sessionId !== "" || !plain(event.params)) return;
    if (!["Target.targetCreated", "Target.targetInfoChanged", "Target.targetDestroyed"].includes(event.method)) return;
    sequence++;
    try {
      if (event.method === "Target.targetDestroyed") {
        const id = event.params.targetId;
        if (!TOKEN.test(id ?? "")) throw fail("chrome_account_target_inventory_invalid");
        const candidate = candidates.get(id);
        // Only the exact continuous subscription closes a candidate. A later
        // empty inventory, getTargetInfo failure or timeout cannot do so.
        if (candidate) { candidates.delete(id); destroyed.set(id, Object.freeze({ ...candidate, destroyedSequence: sequence,
          terminal: "target-destroyed-event" })); }
        targets.delete(id); revision++; notify(); return;
      }
      const row = projection(event.params.targetInfo);
      targets.set(row.targetId, row); revision++;
      if (!prepared) return;
      if (!relevant(row)) {
        const candidate = candidates.get(row.targetId);
        if (candidate && row.context === browserContextId && row.kind === "other") {
          candidates.delete(row.targetId); destroyed.set(row.targetId, Object.freeze({ ...candidate,
            destroyedSequence: sequence, terminal: "target-info-left-confirmation" })); notify();
        }
        return;
      }
      if (candidates.size + destroyed.size >= 128 && !candidates.has(row.targetId) && !destroyed.has(row.targetId)) { coverageLost = true; return; }
      if (destroyed.has(row.targetId)) { coverageLost = true; return; }
      if (!candidates.has(row.targetId)) candidates.set(row.targetId, Object.freeze({ targetId: row.targetId,
        kind: row.kind, firstObservedSequence: sequence, nativeOwnershipClaimed: false, actionCausalityClaimed: false }));
      notify();
    } catch { coverageLost = true; }
  }
  function snapshot() {
    return Object.freeze({ schema: "ChatNPDChromeAccountTargetLifecycle.v1", ...owner, observerId, prepared,
      originalDispatchObserved: dispatchRecorded, coverageComplete: !stopped && !coverageLost && baseline !== null,
      sequence, revision, preparedSequence, baselineCandidateCount: baseline?.candidateCount ?? null,
      pendingCandidateCount: candidates.size, endedCandidateCount: destroyed.size,
      destroyedCandidateCount: [...destroyed.values()].filter(row => row.terminal === "target-destroyed-event").length,
      candidateClosureObserved: [...destroyed.values()].some(row => row.destroyedSequence > preparedSequence),
      noNativeConfirmationUI: null, osPasskeyUIObserved: false,
      scope: "private-chrome-same-context-confirmation-candidate-lifecycle" });
  }
  function notify() { try { const result = onChange(snapshot()); result?.catch?.(() => {}); } catch {} }
  async function sample() {
    const task = sampleTail.catch(() => {}).then(async () => {
      if (stopped || coverageLost) throw fail("chrome_account_target_watch_unavailable");
      await assertOwner(owner);
      const started = revision, value = await readTargets();
      if (!Array.isArray(value) || value.length > 1000) throw fail("chrome_account_target_inventory_invalid");
      const rows = value.map(projection), ids = new Set(rows.map(row => row.targetId));
      if (ids.size !== rows.length) throw fail("chrome_account_target_inventory_invalid");
      await assertOwner(owner);
      if (stopped || coverageLost) throw fail("chrome_account_target_watch_unavailable");
      // Reconcile only a stable inventory. If events crossed this read, retain
      // the continuous event set and leave this sample incomplete for callers.
      if (started !== revision) return Object.freeze({ ...snapshot(), inventoryComplete: false });
      if (prepared) {
        for (const row of rows) if (relevant(row) && !candidates.has(row.targetId) && !destroyed.has(row.targetId)) {
          // This candidate appeared without its event reaching our subscription.
          coverageLost = true;
        }
        for (const id of candidates.keys()) if (!ids.has(id)) coverageLost = true;
      }
      targets.clear(); for (const row of rows) targets.set(row.targetId, row);
      const currentCandidates = rows.filter(relevant).length;
      return Object.freeze({ ...snapshot(), inventoryComplete: !coverageLost,
        currentCandidateCount: currentCandidates, candidateSetSettled: prepared && dispatchRecorded &&
          !coverageLost && candidates.size === 0 && currentCandidates === 0 });
    });
    sampleTail = task; return task;
  }
  async function prepareDispatch() {
    if (prepared || stopped) throw fail("chrome_account_target_watch_changed");
    const current = await sample();
    if (!current.inventoryComplete || current.currentCandidateCount !== 0)
      throw fail("chrome_account_existing_confirmation_pending");
    baseline = { candidateCount: 0, sequence, revision }; preparedSequence = sequence; prepared = true;
    return Object.freeze({ prepared: true, ...owner, observerId, preparedSequence });
  }
  function recordDispatch(receipt) {
    if (!prepared || stopped || dispatchRecorded || receipt?.dispatchAttempted !== true)
      throw fail("chrome_account_target_dispatch_unverified");
    dispatchRecorded = true; return Object.freeze({ recorded: true, actionId: owner.actionId, authenticationCompleted: false });
  }
  function close() { if (stopped) return; stopped = true; offEvent?.(); offClose?.(); offEvent = offClose = null; }
  try {
    await assertOwner(owner);
    offEvent = subscribe(event);
    offClose = onClose(() => { coverageLost = true; close(); });
    if (typeof offEvent !== "function" || typeof offClose !== "function") throw fail("chrome_account_target_watch_invalid");
    const initial = await sample();
    if (!initial.inventoryComplete) throw fail("chrome_account_target_inventory_pending");
    baseline = { candidateCount: initial.currentCandidateCount, sequence, revision };
    return Object.freeze({ ...owner, observerId, prepareDispatch, recordDispatch, sample, snapshot, close });
  } catch (error) { close(); throw error; }
}

module.exports = { createAccountTargetLifecycleWatcher };
