/** Verify or launch the single ChatNPD work copy. */
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { createHash } from "node:crypto";
import { createReadStream } from "node:fs";
import { readFile, stat } from "node:fs/promises";
import path from "node:path";
import { fileURLToPath } from "node:url";

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const manifest = JSON.parse(await readFile(path.join(root, "manifest.json"), "utf8"));
const app = path.join(root, manifest.app);
const resources = path.join(app, "Contents/Resources");
const runtimeName = manifest.runtimeExecutable ?? "Electron";
assert.ok(["ChatGPT", "Electron"].includes(runtimeName), "Unknown installed runtime executable");
const executable = path.join(app, "Contents/MacOS", runtimeName);
const action = process.argv[2] ?? "check";
const inspectUi = action === "launch" && process.argv[3] === "--inspect-ui";
assert.ok(["check", "status", "live-read", "launch"].includes(action),
  "Use: node scripts/chatnpd.mjs check|status|live-read [thread UUID]|launch [--inspect-ui]");
if (action === "launch") assert.ok(process.argv.length <= (inspectUi ? 4 : 3),
  "Use: node scripts/chatnpd.mjs launch [--inspect-ui]");

async function digest(file) {
  const hash = createHash("sha256");
  for await (const chunk of createReadStream(file)) hash.update(chunk);
  return hash.digest("hex");
}
for (const [file, expected] of [
  [path.join(resources, "app.asar"), manifest.asarSha256],
  [executable, manifest.electronSha256],
  [path.join(resources, "codex-cli/CodexCLI.app/Contents/MacOS/codex"), manifest.cliSha256],
  [path.join(resources, "rea-mobile-remote/bridge_v18_compat.py"), manifest.mobileAdapterSha256],
  ...(manifest.mobileChatHistoryAdapterSha256 ? [[path.join(resources, "rea-mobile-remote/bridge_chat_history.py"), manifest.mobileChatHistoryAdapterSha256]] : []),
  [path.join(resources, "ChatNPD.icns"), manifest.iconSha256],
  [path.join(resources, "native/REA Local Dictation.app/Contents/MacOS/REA Local Dictation"),
    manifest.dictationHelperSha256],
  ...(manifest.channelCryptoHelperSha256 ? [[path.join(resources, "native/rea-channel-crypto/REA Channel Crypto"), manifest.channelCryptoHelperSha256]] : []),
  ...(manifest.chromeProfileHelperSha256 ? [[path.join(resources,"native/rea-browser-google-chrome/ChatNPD Chrome Profile"),manifest.chromeProfileHelperSha256]] : []),
]) {
  assert.ok((await stat(file)).isFile(), `Missing packaged file: ${file}`);
  assert.equal(await digest(file), expected, `Packaged file changed: ${file}`);
}
const signature = spawnSync("/usr/bin/codesign", ["--verify", "--deep", "--strict", app],
  { encoding: "utf8", timeout: 45000 });
assert.equal(signature.status, 0, signature.stderr);

if (action === "check") {
  console.log(JSON.stringify({ status: "ready", app, bundleId: manifest.bundleId,
    signed: true, guiLaunched: false }));
} else if (action === "live-read") {
  const python = path.join(resources, "rea-mobile-remote/python/bin/python3.12");
  const threadId = process.argv[3];
  if (threadId) assert.match(threadId,
    /^[a-f0-9]{8}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{12}$/i);
  const result = spawnSync(python, ["-B", "-E", "-S",
    path.join(root, "scripts/mobile_live_read.py"), "--app", app,
    "--profile", "user", ...(threadId ? ["--thread", threadId] : ["--recent"])],
  { encoding: "utf8", timeout: 45000, maxBuffer: 16384 });
  assert.equal(result.status, 0, result.stderr);
  const value = JSON.parse(result.stdout);
  assert.equal(value.guiLaunched, false);
  console.log(JSON.stringify(value));
} else if (action === "status") {
  const python = path.join(resources, "rea-mobile-remote/python/bin/python3.12");
  const adapter = path.join(resources, "rea-mobile-remote/bridge_v18_compat.py");
  const result = spawnSync(python,
    ["-B", "-E", "-S", adapter, "--app", app, "--profile", "user"],
    { encoding: "utf8", timeout: 30000 });
  assert.equal(result.status, 0, result.stderr);
  const value = JSON.parse(result.stdout);
  assert.equal(value.application, app);
  console.log(JSON.stringify({ status: "owner-snapshot", app,
    runningPids: value.runningPids, readyForSameSession: value.readyForSameSession,
    socketExists: value.socketExists, guiLaunched: false }));
} else {
  const current = spawnSync("/bin/ps", ["-axo", "command="],
    { encoding: "utf8", timeout: 10000, maxBuffer: 8 * 1024 * 1024 });
  assert.equal(current.status, 0, current.stderr);
  const alreadyRunning = current.stdout.split("\n")
    .some(line => line.startsWith(executable));
  // Launch Services gives the app regular activation policy and a Dock icon.
  // Launching the Mach-O directly can leave it as a Dock-less accessory app.
  // An explicit development launch enables the existing GUI inspection path.
  // A running process keeps its current startup flags; it is never restarted.
  const opened = spawnSync("/usr/bin/open", ["-g", "-a", app,
    ...inspectUi ? ["--args", "--remote-debugging-address=127.0.0.1", "--remote-debugging-port=18791"] : []],
    { encoding: "utf8", timeout: 15000 });
  assert.equal(opened.status, 0, opened.stderr);
  console.log(JSON.stringify({ status: alreadyRunning ? "already-running" : "launch-requested",
    app, alreadyRunning, background: true, inspectionRequested: inspectUi,
    inspectionAppliesOnNewProcess: inspectUi && !alreadyRunning }));
}
