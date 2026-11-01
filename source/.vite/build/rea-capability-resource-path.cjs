"use strict";

const ORIGINAL_SITE_CONFIGS = new Set([
  "templates/vinext-starter/.gitignore",
  "templates/vinext-starter/.npmrc",
  "templates/vinext-starter/.openai/hosting.json",
  "templates/worker-esm-starter/.gitignore",
  "templates/worker-esm-starter/.openai/hosting.json",
]);

function capabilityResourcePathAllowed(skillId, relative) {
  if (typeof relative !== "string" || relative.startsWith("/") || relative.includes("\\") || relative.includes("\0")) return false;
  const parts = relative.split("/");
  if (parts.some(part => !part || part === "." || part === "..")) return false;
  if (!parts.some(part => part.startsWith("."))) return true;
  const sourcePath = skillId === "sites" ? relative : skillId === "sites-remix" && relative.startsWith("sites/") ? relative.slice(6) : null;
  return sourcePath != null && ORIGINAL_SITE_CONFIGS.has(sourcePath);
}

module.exports = { capabilityResourcePathAllowed };
