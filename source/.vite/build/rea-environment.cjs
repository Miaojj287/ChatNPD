"use strict";

/** Set private runtime paths before the extracted main process loads. */
const fs = require("node:fs");
const os = require("node:os");
const path = require("node:path");

const resources = process.resourcesPath;
const profile = process.env.REA_LOCAL_MODEL_PROFILE || "user";
let data;
let codexHome;

if (profile === "user") {
  data = path.join(os.homedir(), "Library/Application Support/Codex Local");
  codexHome = path.join(data, "codex-home");
} else if (profile === "test") {
  // A short physical CODEX_HOME keeps Unix sockets in range and lets the CLI
  // identify the app-managed marketplace by the same canonical path.
  data = path.join(fs.realpathSync("/tmp"), `rea-codex-current-local-${process.getuid()}`);
  codexHome = path.join(data, "codex-home");
} else {
  throw new Error("REA_LOCAL_MODEL_PROFILE must be user or test");
}

const storageNamespace = require("./rea-storage-namespace.cjs").namespacePaths({ dataRoot: data, codexHome });
const electronData = storageNamespace.userData;
const sessionData = storageNamespace.sessionData;
const cli = path.join(resources, "codex-cli/CodexCLI.app/Contents/MacOS/codex");
if (!fs.statSync(cli, { throwIfNoEntry: false })?.isFile()) {
  throw new Error(`Bundled Codex CLI is missing: ${cli}`);
}
for (const directory of [data, codexHome, electronData, sessionData]) {
  const existing = fs.lstatSync(directory, { throwIfNoEntry: false });
  if (existing && !existing.isDirectory()) {
    throw new Error(`Private Codex Local data path is not a directory: ${directory}`);
  }
  fs.mkdirSync(directory, { recursive: true, mode: 0o700 });
  fs.chmodSync(directory, 0o700);
}
// Chromium freezes its session location when the first session is created.
// The extracted bootstrap sets userData later, after our ready handlers run.
const app = require("electron").app;
app.setPath("userData", electronData);
app.setPath("sessionData", sessionData);
if (profile === "test") {
  const downloads = path.join(data, "downloads");
  fs.mkdirSync(downloads, { recursive: true, mode: 0o700 });
  fs.chmodSync(downloads, 0o700);
  app.setPath("downloads", downloads);
}
process.env.REA_PROVIDER_HOME = codexHome;
process.env.CODEX_HOME = codexHome;
process.env.CODEX_ELECTRON_USER_DATA_PATH = electronData;
process.env.CODEX_CLI_PATH = cli;
process.env.CODEX_SPARKLE_ENABLED = "false";

module.exports = { profile, data, codexHome, electronData, sessionData, cli };
