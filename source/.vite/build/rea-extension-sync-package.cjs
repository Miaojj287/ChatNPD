"use strict";
const fs = require("node:fs"), path = require("node:path"), { randomUUID } = require("node:crypto");
const { installSyncApi } = require("./rea-extension-sync-api.cjs");
function prepare(directory) {
  const file = path.join(directory, "manifest.json"), manifest = JSON.parse(fs.readFileSync(file, "utf8"));
  if (!(manifest.permissions ?? []).includes("storage")) return;
  const addedBackground = !manifest.background, name = "__chatnpd_sync_" + randomUUID().replaceAll("-", "") + ".js";
  fs.writeFileSync(path.join(directory, name), `(${installSyncApi.toString()})();`, { flag: "wx", mode: 0o600 });
  for (const entry of manifest.content_scripts ?? []) if ((entry.world ?? "ISOLATED") === "ISOLATED" && entry.js?.length) entry.js.unshift(name);
  if (!manifest.background) manifest.background = manifest.manifest_version === 3 ? { service_worker: name } : { scripts: [name], persistent: false };
  fs.writeFileSync(file, JSON.stringify(manifest, null, 2), { mode: 0o600 });
  return { version: 1, contentScriptBootstrap: name, addedBackground };
}
module.exports = { prepare };
