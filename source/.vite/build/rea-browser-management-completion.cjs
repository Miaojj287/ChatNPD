"use strict";

// Completion of this Chrome management action, never a claim that every
// system authentication window is absent or that cloud data has transferred.
const SOURCE = "official-chrome-runtime";
const METHODS = new Set(["showSyncPassphraseDialog", "startSyncingWithEmail", "startKeyRetrieval", "startSignIn"]);
const plain = value => value !== null && typeof value === "object" && !Array.isArray(value);
const integer = value => Number.isSafeInteger(value) && value >= 0;
function accountObservation(value) {
  if (!plain(value) || value.schema !== "ChatNPDOfficialChromeAccountState.v1" || value.source !== SOURCE || value.available !== true ||
      !integer(value.revision) || !integer(value.observedAt) || !plain(value.account) || !plain(value.sync)) return null;
  return Object.freeze({ schema: value.schema, source: SOURCE, available: true,
    profileId: value.profileId, engineGeneration: value.engineGeneration, nativeProfileOwnerKey: value.nativeProfileOwnerKey,
    observedAt: value.observedAt, revision: value.revision,
    accountState: value.account.state, primaryIdentityCoherent: value.account.primaryIdentityCoherent === true,
    syncState: value.sync.state, firstSetupInProgress: value.sync.firstSetupInProgress,
    hasError: value.sync.hasError, hasUnrecoverableError: value.sync.hasUnrecoverableError,
    preferencesObserved: value.sync.preferencesObserved === true,
    passphraseRequired: value.sync.preferences?.passphraseRequired,
    trustedVaultKeysRequired: value.sync.preferences?.trustedVaultKeysRequired });
}
function sameOwner(value, owner) {
  return value?.profileId === owner.profileId && value.engineGeneration === owner.engineGeneration &&
    value.nativeProfileOwnerKey === owner.nativeProfileOwnerKey;
}
function managementCompletion({ owner, method, before, after, native, targets, reason = null } = {}) {
  const pending = code => Object.freeze({ schema: "ChatNPDChromeManagementCompletion.v1", source: SOURCE,
    ended: false, noNativeConfirmationUI: null, cloudDataTransferVerified: false, code });
  if (!plain(owner) || !METHODS.has(method) || !before || !after || !native || !targets ||
      !sameOwner(before, owner) || !sameOwner(after, owner) || !sameOwner(native, owner) || !sameOwner(targets, owner) ||
      native.actionId !== owner.actionId || targets.actionId !== owner.actionId ||
      targets.targetId !== owner.targetId || targets.targetGeneration !== owner.targetGeneration)
    return pending("chrome_management_completion_owner_changed");
  if (after.observedAt <= before.observedAt || after.revision < before.revision || after.firstSetupInProgress !== false ||
      after.primaryIdentityCoherent !== true)
    return pending("chrome_management_completion_account_pending");
  const localObserved = native.armed === true && native.localCoverageComplete === true && native.absentInLocalScope === true;
  const localUnavailable = native.accessibilityPermissionUnavailable === true && native.localCoverageComplete === false;
  if (native.originalDispatchObserved !== true || !localObserved && !localUnavailable ||
      targets.originalDispatchObserved !== true || targets.coverageComplete !== true ||
      targets.inventoryComplete !== true || targets.baselineCandidateCount !== 0 || targets.candidateSetSettled !== true)
    return pending("chrome_management_completion_confirmation_pending");

  const advanced = after.revision > before.revision;
  let resolved = false, outcome = "confirmation-closed";
  if (method === "startSignIn") {
    resolved = advanced && after.accountState === "signed-in" && after.hasError === false &&
      after.hasUnrecoverableError !== true && (before.accountState !== "signed-in" || before.hasError === true || before.hasUnrecoverableError === true);
    if (resolved) outcome = "browser-account-connected";
  } else if (method === "startSyncingWithEmail") {
    resolved = advanced && before.syncState !== "on" && after.syncState === "on" && after.accountState === "signed-in" && after.hasError === false;
    if (resolved) outcome = "chrome-sync-enabled";
  } else if (method === "showSyncPassphraseDialog") {
    resolved = advanced && before.preferencesObserved && after.preferencesObserved && before.passphraseRequired === true && after.passphraseRequired === false;
    if (resolved) outcome = "chrome-passphrase-requirement-resolved";
  } else if (method === "startKeyRetrieval") {
    resolved = advanced && before.preferencesObserved && after.preferencesObserved && before.trustedVaultKeysRequired === true && after.trustedVaultKeysRequired === false;
    if (resolved) outcome = "chrome-vault-key-requirement-resolved";
  }
  const localClosed = native.localClosureVerified === true, pagesClosed = targets.candidateClosureObserved === true;
  // The user's explicit finish ends this attempt once no confirmation page of
  // this profile remains (candidateSetSettled above); it claims no success.
  const userFinished = reason === "user-finish-request";
  // Accessibility permission is optional. Without it, Chrome's semantic
  // success, an observed close of this action's sign-in/confirmation page, or
  // the user's finish ends the action; a zero target count alone cannot.
  if (localUnavailable && !resolved && !pagesClosed && !userFinished) return pending("chrome_management_completion_native_service_pending");
  if (!resolved && !localClosed && !pagesClosed && !userFinished) return pending("chrome_management_completion_terminal_unobserved");
  return Object.freeze({ schema: "ChatNPDChromeManagementCompletion.v1", source: SOURCE, ...owner, method,
    ended: true, scope: "same-profile-management-action", noNativeConfirmationUI: null,
    accountOutcome: outcome, nativeServiceRequirementResolved: resolved, cloudDataTransferVerified: false,
    observation: Object.freeze({ kind: "exact-chrome-management-action-lifecycle", originalDispatchObserved: true,
      nativeWidgetScopeClear: localObserved, nativeWidgetCoverageComplete: localObserved,
      accessibilityPermissionUnavailable: localUnavailable, nativeServiceTerminalObserved: resolved,
      candidateSetSettled: true, candidateInventoryComplete: true, candidateLifecycleCovered: true,
      terminalObserved: true, terminalSource: resolved ? "native-account-state-transition" : localClosed ? "native-widget-destroyed" : pagesClosed ? "native-target-lifecycle" : "user-finish-request",
      accountRevision: after.revision, nativeObserverId: native.observerId, targetObserverId: targets.observerId,
      globalUIAbsenceClaimed: false, osPasskeyUIObserved: false }) });
}

module.exports = { accountObservation, managementCompletion };
