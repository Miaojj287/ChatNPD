/**
 * Keep the original native socket and peer check in the independent local lab.
 * Its packaged policy expects the parent app to have OpenAI's signing identity.
 * The lab's stock Electron host cannot have that identity, but its bundled CLI
 * and MCP helper retain their original Developer ID signatures.
 */
const path = require("node:path");
const trustedTeamId = "2DC432GLL2";
const trustedPeerIdentifiers = new Set(["codex", "node"]);
let loggedAcceptedLineage = false;
let lastRejectedLineage = null;

function authorize(addon, socketFd, devMode) {
  const result = addon.authorizeSocketPeer(socketFd, devMode);
  if (result.authorized || devMode || !process.env.REA_PROVIDER_HOME) return result;

  // The native module has already checked the kernel socket audit token and
  // proved that the peer is descended from this host. Only the lab host's
  // unavailable signing identity can be excepted; the peer must still carry
  // the original CLI or MCP helper's OpenAI Developer ID identity.
  if (
    result.reason !== "missing-code-signing-identity" ||
    result.teamId !== trustedTeamId ||
    !trustedPeerIdentifiers.has(result.signingIdentifier)
  ) return result;

  let check;
  try {
    const lineage = require(path.join(process.resourcesPath, "native/rea-peer-lineage.node"));
    check = lineage.authorizeLabLineage(
      socketFd,
      path.join(process.resourcesPath, "codex-cli/CodexCLI.app/Contents/MacOS/codex"),
      path.join(process.resourcesPath, "cua_node/bin/node"),
    );
  } catch {
    return { ...result, reason: "lab-lineage-check-unavailable" };
  }
  if (!check.authorized) {
    const fields = ["peerPid", "parentPid", "grandparentPid", "peerPathMatches", "parentPathMatches", "ownerMatches", "peerIdentityValid", "parentIdentityValid"];
    const observation = { reason: check.reason };
    for (const field of fields) if (typeof check[field] === "boolean" || Number.isSafeInteger(check[field])) observation[field] = check[field];
    if (lastRejectedLineage !== JSON.stringify(observation)) {
      lastRejectedLineage = JSON.stringify(observation);
      console.warn("[chatnpd-peer-authorization] local tool lineage rejected", lastRejectedLineage);
    }
    return { ...result, reason: `lab-lineage-${check.reason}` };
  }
  if (!loggedAcceptedLineage) {
    console.warn("[rea-peer-authorization] verified signed peer lineage for local lab", JSON.stringify({
      teamId: result.teamId, signingIdentifier: result.signingIdentifier,
    }));
    loggedAcceptedLineage = true;
  }
  const { reason: _reason, ...verifiedPeer } = result;
  return { ...verifiedPeer, authorized: true };
}

module.exports = { authorize };
