"use strict";

/** Resolve legacy scheduler roots against its already-resolved execution cwd. */
function absoluteAutomationRoots(sourceRoots, cwd, platformPath) {
  if (typeof cwd !== "string" || !platformPath.isAbsolute(cwd)) {
    throw new Error("Automation execution cwd must be absolute");
  }
  const roots = sourceRoots.length ? sourceRoots : [cwd];
  return [...new Set(roots.map(root => {
    if (typeof root !== "string" || !root || root.includes("\0")) {
      throw new Error("Automation source root must be a valid path");
    }
    // The original projectless dialog uses ~ as its default source-cwd sentinel.
    // Target resolution has already expanded it into this execution host's cwd.
    if (root === "~") return platformPath.normalize(cwd);
    if (/^~[/\\]/.test(root)) {
      throw new Error("Select an absolute automation source folder instead of an unexpanded home path");
    }
    return platformPath.isAbsolute(root) ? platformPath.normalize(root) : platformPath.resolve(cwd, root);
  }))];
}

module.exports = { absoluteAutomationRoots };
