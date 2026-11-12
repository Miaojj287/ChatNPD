/** Repackage the one ChatNPD application from its editable source. */
import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { createReadStream } from "node:fs";
import { chmod, cp, mkdir, mkdtemp, readFile, readdir, rename, rm, stat, writeFile } from "node:fs/promises";
import { execFile } from "node:child_process";
import { promisify } from "node:util";
import path from "node:path";
import os from "node:os";
import { fileURLToPath } from "node:url";
import { createPackageWithOptions } from "@electron/asar";
import { readAppInfo, usesOriginalRuntime, refreshOriginalRuntimeIntegrity, verifyOriginalDependencyReceipt, prepareOriginalRuntimeContents, verifyOriginalMainExecutable, runtimeExecutableName, alignOriginalRuntimeEntry }
  from "./rea-owl-runtime.mjs";
import { acquirePackageLock } from "./rea-package-lock.mjs";

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const source = path.join(root, "source");
const app = path.join(root, "ChatNPD.app");
const resources = path.join(app, "Contents/Resources");
const args = process.argv.slice(2);
const installingOriginalRuntime = args.includes("--original-runtime");
assert.ok(args.length === 0 || args.length === 1 && args[0] === "--desktop-only" ||
  args.length === 2 && args[0] === "--prepare" ||
  args.length === 1 && args[0] === "--original-runtime" ||
  args.length === 2 && args[0] === "--original-runtime" && args[1] === "--desktop-only",
  "Use node scripts/repack.mjs [--desktop-only | --prepare NEW_OUTPUT_DIRECTORY | --original-runtime --desktop-only]");
const prepare = args[0] === "--prepare";
const desktopOnly = args.includes("--desktop-only");
const preparedPath = prepare ? path.resolve(args[1]) : null;
if (preparedPath) {
  assert.ok(preparedPath !== root && !preparedPath.startsWith(app + path.sep) &&
    preparedPath !== app && !preparedPath.startsWith(source + path.sep) && preparedPath !== source,
    "Prepared archive must be outside the application and editable source");
}
const run = promisify(execFile);
let runtimeInfo = await readAppInfo(app);
let originalRuntime = usesOriginalRuntime(runtimeInfo);
let runtimeExecutable = path.join(app, "Contents/MacOS", runtimeExecutableName(runtimeInfo));
let runtimeEntryAlignment;
async function assertDesktopStopped() {
  const executables = ["ChatNPD", "ChatGPT", "Electron"].map(name => path.join(app, "Contents/MacOS", name));
  const { stdout } = await run("/bin/ps", ["-axo", "pid=,command="], { timeout: 10000 });
  const owners = stdout.split("\n").map(line => line.match(/^\s*(\d+)\s+(.+)$/))
    .filter(match => match && executables.some(executable => match[2] === executable || match[2].startsWith(executable + " ")))
    .map(match => Number(match[1]));
  assert.equal(owners.length, 0,
    "ChatNPD is still running (PID " + owners.join(", ") + "). Wait for its ordinary quit before replacing the package.");
}
async function digest(file) {
  const hash = createHash("sha256");
  for await (const chunk of createReadStream(file)) hash.update(chunk);
  return hash.digest("hex");
}
const sourceIdentity = JSON.parse(await readFile(path.join(source, "package.json"), "utf8"));
assert.equal(sourceIdentity.productName, "ChatNPD", "Set the application name before Electron initializes keychain storage");
assert.equal(sourceIdentity.name, "chatnpd-electron", "Keep the independent ChatNPD package identity");
if (!prepare) await assertDesktopStopped();
const staged = prepare ? (await mkdir(preparedPath), preparedPath) :
  await mkdtemp(path.join(os.tmpdir(), "chatnpd-package-"));
let releasePackageLock;
let originalRuntimePreparation;
try {
  if (!prepare) {
    releasePackageLock = await acquirePackageLock(root);
    await assertDesktopStopped();
    runtimeInfo = await readAppInfo(app);
    originalRuntime = usesOriginalRuntime(runtimeInfo);
    runtimeExecutable = path.join(app, "Contents/MacOS", runtimeExecutableName(runtimeInfo));
  }
  if (installingOriginalRuntime) {
    // Build from the fixed runtime and the current editable source, while
    // holding the same replacement lock as every normal package operation.
    const nextContents = path.join(staged, "original-runtime-contents");
    await mkdir(nextContents);
    originalRuntimePreparation = await prepareOriginalRuntimeContents(nextContents, runtimeInfo);
    const sqliteMember = "node_modules/better-sqlite3/build/Release/better_sqlite3.node";
    const sqliteReference = path.join(root, "reference/fixed-26.1021.31345/ChatGPT.app/Contents/Resources/app.asar.unpacked", sqliteMember);
    assert.equal(await digest(sqliteReference), "af64595500004c7768c554b288c235036843b746c382693adbf233981eab2f29");
    await cp(sqliteReference, path.join(source, sqliteMember));
    await chmod(path.join(source, sqliteMember), 0o755);
    await verifyOriginalDependencyReceipt(source);
    originalRuntime = true;
  }
  if (originalRuntime && !originalRuntimePreparation) await verifyOriginalMainExecutable(app);
  const dictationSource = path.join(source, "native/rea-local-dictation");
  const dictationBuild = JSON.parse(await readFile(path.join(dictationSource, "native-build.json"), "utf8"));
  const dictationBinary = path.join(dictationSource, "REA Local Dictation");
  assert.equal(await digest(path.join(dictationSource, "main.swift")), dictationBuild.sourceSha256,
    "Rebuild the native dictation helper after changing its Swift source");
  assert.equal(await digest(dictationBinary), dictationBuild.binarySha256,
    "Native dictation helper differs from its recorded source build");
  const channelCryptoSource = path.join(source, "native/rea-channel-crypto");
  const channelCryptoBuild = JSON.parse(await readFile(path.join(channelCryptoSource, "native-build.json"), "utf8"));
  const channelCryptoBinary = path.join(channelCryptoSource, channelCryptoBuild.binary);
  assert.equal(channelCryptoBuild.binary, "REA Channel Crypto");
  assert.equal(await digest(path.join(channelCryptoSource, "main.swift")), channelCryptoBuild.sourceSha256,
    "Rebuild the channel crypto helper after changing its Swift source");
  assert.equal(await digest(channelCryptoBinary), channelCryptoBuild.binarySha256,
    "Channel crypto helper differs from its recorded build");
  await run("/usr/bin/codesign", ["--verify", "--strict", channelCryptoBinary], { timeout: 10000 });
  const fileIconSource = path.join(source, "native/rea-download-file-icon");
  const fileIconBuild = JSON.parse(await readFile(path.join(fileIconSource, "native-build.json"), "utf8"));
  assert.equal(fileIconBuild.binary, "REA Download File Icon");
  const fileIconBinary = path.join(fileIconSource, fileIconBuild.binary);
  assert.equal(await digest(path.join(fileIconSource, "main.swift")), fileIconBuild.sourceSha256,
    "Rebuild the download file icon helper after changing its Swift source");
  assert.equal(await digest(fileIconBinary), fileIconBuild.binarySha256,
    "Download file icon helper differs from its recorded source build");
  await run("/usr/bin/codesign", ["--verify", "--strict", fileIconBinary], { timeout: 10000 });
  const safeStorageSource = path.join(source, "native/rea-safe-storage");
  const safeStorageBuild = JSON.parse(await readFile(path.join(safeStorageSource, "native-build.json"), "utf8"));
  const safeStorageBinary = path.join(safeStorageSource, "REA Safe Storage");
  assert.equal(safeStorageBuild.component, "chatnpd-safe-storage-fallback");
  assert.equal(await digest(path.join(safeStorageSource, "main.swift")), safeStorageBuild.sourceSha256);
  assert.equal(await digest(path.join(safeStorageSource, "build.mjs")), safeStorageBuild.buildScriptSha256);
  assert.equal(await digest(safeStorageBinary), safeStorageBuild.binarySha256);
  await run("/usr/bin/codesign", ["--verify", "--strict", safeStorageBinary], { timeout: 10000 });
  const systemProxySource = path.join(source, "native/rea-system-proxy");
  const systemProxyBuild = JSON.parse(await readFile(path.join(systemProxySource, "native-build.json"), "utf8"));
  const systemProxyBinary = path.join(systemProxySource, "REA System Proxy");
  assert.equal(systemProxyBuild.component, "chatnpd-system-proxy");
  assert.equal(await digest(path.join(systemProxySource, "main.swift")), systemProxyBuild.sourceSha256);
  assert.equal(await digest(path.join(systemProxySource, "build.mjs")), systemProxyBuild.buildScriptSha256);
  assert.equal(await digest(systemProxyBinary), systemProxyBuild.binarySha256);
  await run("/usr/bin/codesign", ["--verify", "--strict", systemProxyBinary], { timeout: 10000 });
  const chromeProfileSource = path.join(source,"native/rea-browser-google-chrome");
  const chromeProfileBuild=JSON.parse(await readFile(path.join(chromeProfileSource,"native-build.json"),"utf8"));
  assert.equal(chromeProfileBuild.binary,"ChatNPD Chrome Profile");
  const chromeProfileBinary=path.join(chromeProfileSource,chromeProfileBuild.executable);
  assert.equal(await digest(path.join(chromeProfileSource,"main.m")),chromeProfileBuild.sourceSha256);
  assert.equal(await digest(path.join(chromeProfileSource,"build.mjs")),chromeProfileBuild.buildScriptSha256);
  assert.equal(await digest(chromeProfileBinary),chromeProfileBuild.binarySha256);
  await run("/usr/bin/codesign",["--verify","--strict",chromeProfileBinary],{timeout:10000});
  const signedRuntimeSource = path.join(source, "native/rea-runtime-identities");
  const signedRuntimes = JSON.parse(await readFile(path.join(signedRuntimeSource, "manifest.json"), "utf8"));
  assert.equal(signedRuntimes.version, 1);
  assert.deepEqual(signedRuntimes.entries.map(entry => entry.targetBundle), [
    "codex-cli/CodexCLI.app", "cua_node/lib/node_modules/@oai/sky/Codex Computer Use.app",
  ]);
  for (const entry of signedRuntimes.entries) {
    assert.ok(!entry.sourceMetadata.includes(path.sep));
    assert.equal(entry.targetMetadata, entry.targetBundle + "/Contents/Info.plist");
    assert.ok(entry.targetExecutable.startsWith(entry.targetBundle + "/Contents/MacOS/"));
    assert.equal(await digest(path.join(signedRuntimeSource, entry.sourceMetadata)), entry.metadataSha256,
      "The signed runtime metadata differs from its reference");
    assert.equal(await digest(path.join(resources, entry.targetExecutable)), entry.executableSha256,
      "The bundled runtime binary differs from its original signature source");
  }
  const {stdout: importCheck}=await run(process.execPath,
    [path.join(root,"scripts/validate-source-imports.mjs")], {timeout:30000,maxBuffer:1024*1024});
  assert.equal(JSON.parse(importCheck).status,"renderer-imports-valid");
  // ASAR extraction made these original native files private (0600). The
  // node-pty helper is launched as a process, so it must keep its executable bit.
  const ptyNativeFiles = ["spawn-helper", "pty.node"].map(name =>
    path.join("node_modules/node-pty/build/Release", name));
  for (const relative of ptyNativeFiles) {
    const file = path.join(source, relative);
    assert.ok((await stat(file)).isFile(), "Missing PTY native file: " + relative);
    await chmod(file, 0o755);
  }
  // A signed archive can still contain an addon for the wrong Electron ABI.
  // Verify the editable native modules before replacing any application files.
  let nativeCheck;
  if (originalRuntime) {
    // The original host disables ELECTRON_RUN_AS_NODE. Reuse its actual
    // isolated compatibility check only while every checked input matches.
    nativeCheck = JSON.stringify(await verifyOriginalDependencyReceipt(source));
  } else {
  const result = await run(runtimeExecutable,
    [path.join(root, "scripts/native-check.cjs"), source], {
      env: { HOME: os.homedir(), PATH: process.env.PATH,
        TMPDIR: os.tmpdir(), ELECTRON_RUN_AS_NODE: "1" }, timeout: 15000,
    });
  nativeCheck = result.stdout;
  }
  assert.equal(JSON.parse(nativeCheck).status, "native-runtime-compatible");
  const archive = path.join(staged, "app.asar");
  await createPackageWithOptions(source, archive, {
    dot: true, unpackDir: "node_modules",
    globOptions: { ignore: [path.join(source, "mobile-remote/**"),
      path.join(source, "mobile-web/**"), "**/.DS_Store"] },
  });
  for (const relative of ptyNativeFiles) {
    const unpacked = path.join(archive + ".unpacked", relative);
    assert.equal((await stat(unpacked)).mode & 0o777, 0o755,
      "PTY native executable mode was lost in the prepared archive");
    assert.equal(await digest(unpacked), await digest(path.join(source, relative)),
      "PTY native bytes changed during packing");
  }
  const asarSha256 = await digest(archive);
  if (prepare) {
    const current = JSON.parse(await readFile(path.join(root, "manifest.json"), "utf8"));
    assert.equal(await digest(path.join(resources, "app.asar")), current.asarSha256);
    await writeFile(path.join(staged, "prepared.json"), JSON.stringify({
      status: "archive-prepared", targetApp: app, source, archive,
      asarSha256, installedAsarSha256: current.asarSha256,
      installedAdapterSha256: current.mobileAdapterSha256,
      preparedAt: new Date().toISOString(), nativeRuntimeCheck: JSON.parse(nativeCheck),
      rendererImportCheck: JSON.parse(importCheck),
      installed: false, signedApplicationChanged: false, guiRestarted: false,
    }, null, 2) + "\n");
    console.log(JSON.stringify({ status: "archive-prepared", archive, asarSha256,
      installed: false, guiRestarted: false }));
  } else {
  if (originalRuntimePreparation) {
    await assertDesktopStopped();
    const nextContents = path.join(staged, "original-runtime-contents");
    // Keep other resources and the inactive stock framework for now. Only
    // original-runtime components and the explicit app entry are installed.
    await cp(path.join(nextContents, "Frameworks"), path.join(app, "Contents/Frameworks"),
      { recursive: true, dereference: false, verbatimSymlinks: true });
    await cp(path.join(nextContents, "MacOS"), path.join(app, "Contents/MacOS"), { recursive: true });
    await cp(path.join(nextContents, "Info.plist"), path.join(app, "Contents/Info.plist"));
    runtimeInfo = await readAppInfo(app);
    runtimeExecutable = path.join(app, "Contents/MacOS", runtimeExecutableName(runtimeInfo));
    await run("/usr/bin/codesign", ["--force", "--sign", "-", "--timestamp=none", "--options", "runtime",
      "--identifier", "com.miaoyijun.chatnpd.runtime", "--entitlements",
      path.join(root, "source/native/rea-owl-launcher/runtime-entitlements.plist"),
      runtimeExecutable], { timeout: 15000 });
  }
  if (originalRuntime) {
    await assertDesktopStopped();
    runtimeEntryAlignment = await alignOriginalRuntimeEntry(app);
    runtimeInfo = await readAppInfo(app);
    runtimeExecutable = path.join(app, "Contents/MacOS", runtimeExecutableName(runtimeInfo));
    if (runtimeEntryAlignment.nameChanged || runtimeEntryAlignment.launcherChanged)
      await run("/usr/bin/codesign", ["--force", "--sign", "-", "--timestamp=none", "--options", "runtime",
        "--identifier", "com.miaoyijun.chatnpd.runtime", "--entitlements",
        path.join(root, "source/native/rea-owl-launcher/runtime-entitlements.plist"), runtimeExecutable], { timeout: 15000 });
  }
  // Auxiliary phone sources are external to ASAR, avoiding a self-hash cycle.
  const mobileRoot = path.join(resources, "rea-mobile-remote");
  const mobileWeb = path.join(source, "mobile-web");
  const bridgeSource = path.join(mobileRoot, "codex-mobile-bridge-extracted");
  await cp(path.join(source, "mobile-web/chat-control.js"), path.join(bridgeSource, "web/chat-control.js"));
  await cp(path.join(source, "mobile-web/index.html"), path.join(bridgeSource, "web/index.html"));
  if (!desktopOnly) {
  const mobileEntries = await readdir(mobileWeb, { withFileTypes: true });
  for (const entry of mobileEntries) {
    assert.ok(entry.isFile(), "Phone overrides must be regular files");
    await cp(path.join(mobileWeb, entry.name), path.join(bridgeSource, "web", entry.name));
  }
  const assetMapPath = path.join(bridgeSource, "web/assets.json");
  const assetMap = JSON.parse(await readFile(assetMapPath, "utf8"));
  for (const name of ["muse.css", "muse.js", "chatnpd-mark.png",
    "manifest.webmanifest", "icon.png", "icon-192.png", "icon-touch.png",
    "icon-ui.png", "icon-favicon.png"]) {
    assert.ok(mobileEntries.some(entry => entry.name === name), `Missing phone asset: ${name}`);
    assetMap[`/${name}`] = name;
  }
  await writeFile(assetMapPath, JSON.stringify(assetMap, null, 2) + "\n");
  }
  const adapterSource = path.join(source, "mobile-remote/bridge_v18_compat.py");
  let adapter = await readFile(adapterSource, "utf8");
  assert.equal((adapter.match(/'asar': '[a-f0-9]{64}'/g) ?? []).length, 1);
  adapter = adapter.replace(/'asar': '[a-f0-9]{64}'/, `'asar': '${asarSha256}'`);
  const { stdout: runtimePrefix } = await run(path.join(mobileRoot, "python/bin/python3.12"),
    ["-B", "-E", "-S", "-c", "import runpy,sys;from pathlib import Path;a=runpy.run_path(sys.argv[1]);print(a['digest_unsigned_executable'](Path(sys.argv[2])))",
      adapterSource, runtimeExecutable]);
  assert.match(runtimePrefix.trim(), /^[a-f0-9]{64}$/);
  adapter = adapter.replace(/'electronPrefix': '[a-f0-9]{64}'/, `'electronPrefix': '${runtimePrefix.trim()}'`);
  const entry = originalRuntime ? "ChatNPD" : "Electron";
  const launcherDigest = originalRuntime ? (await run(path.join(mobileRoot, "python/bin/python3.12"),
    ["-B", "-E", "-S", "-c", "import runpy,sys;from pathlib import Path;a=runpy.run_path(sys.argv[1]);print(a['digest_launcher_code'](Path(sys.argv[2])))",
      adapterSource, path.join(app, "Contents/MacOS/ChatNPD")])).stdout.trim() : null;
  if (launcherDigest) assert.match(launcherDigest, /^[a-f0-9]{64}$/);
  assert.equal((adapter.match(/'entry': '(?:ChatNPD|Electron)'/g) ?? []).length, 1);
  assert.equal((adapter.match(/'launcher': (?:None|'[a-f0-9]{64}')/g) ?? []).length, 1);
  adapter = adapter.replace(/'entry': '(?:ChatNPD|Electron)'/, `'entry': '${entry}'`)
    .replace(/'launcher': (?:None|'[a-f0-9]{64}')/, `'launcher': ${launcherDigest ? "'" + launcherDigest + "'" : "None"}`);
  assert.equal((adapter.match(/'runtime': '(?:ChatGPT|Electron)'/g) ?? []).length, 1);
  adapter = adapter.replace(/'runtime': '(?:ChatGPT|Electron)'/, `'runtime': '${runtimeExecutableName(runtimeInfo)}'`);
  // The adapter owns the exact tree digest algorithm.
  const { stdout: treeDigest } = await run(path.join(mobileRoot, "python/bin/python3.12"),
    ["-B", "-E", "-S", "-c", "import runpy,sys;from pathlib import Path;a=runpy.run_path(sys.argv[1]);print(a['source_tree_digest'](Path(sys.argv[2])))",
      adapterSource, bridgeSource]);
  assert.match(treeDigest.trim(), /^[a-f0-9]{64}$/);
  adapter = adapter.replace(/BRIDGE_SOURCE_TREE_SHA256 = '[a-f0-9]{64}'/,
    `BRIDGE_SOURCE_TREE_SHA256 = '${treeDigest.trim()}'`);
  const chatHistoryAdapter = path.join(source, "mobile-remote/bridge_chat_history.py");
  const chatHistoryAdapterSha256 = await digest(chatHistoryAdapter);
  assert.equal((adapter.match(/CHAT_HISTORY_ADAPTER_SHA256 = '[a-f0-9]{64}'/g) ?? []).length, 1);
  adapter = adapter.replace(/CHAT_HISTORY_ADAPTER_SHA256 = '[a-f0-9]{64}'/,
    `CHAT_HISTORY_ADAPTER_SHA256 = '${chatHistoryAdapterSha256}'`);
  await cp(chatHistoryAdapter, path.join(mobileRoot, "bridge_chat_history.py"));
  await writeFile(adapterSource, adapter);
  await writeFile(path.join(mobileRoot, "bridge_v18_compat.py"), adapter);
  const plist = path.join(app, "Contents/Info.plist");
  await run("/usr/bin/python3", ["-c", "import plistlib,sys;from pathlib import Path;p=Path(sys.argv[1]);v=plistlib.loads(p.read_bytes());v['CFBundleURLTypes']=[{'CFBundleURLName':'com.miaoyijun.chatnpd','CFBundleURLSchemes':['chatnpd'],'CFBundleTypeRole':'Editor'}];p.write_bytes(plistlib.dumps(v))", plist]);
  // The host has its own ChatNPD identity. Nested signed runtime metadata is
  // sealed by its original signature and must retain those exact bytes.
  for (const entry of signedRuntimes.entries) {
    await cp(path.join(signedRuntimeSource, entry.sourceMetadata), path.join(resources, entry.targetMetadata));
    await run("/usr/bin/codesign", ["--verify", "--strict", path.join(resources, entry.targetBundle)], { timeout: 15000 });
  }
  // Stage within the destination filesystem before replacing the live archive.
  await assertDesktopStopped();
  const dictationTarget = path.join(resources, "native/REA Local Dictation.app/Contents/MacOS/REA Local Dictation");
  assert.ok((await stat(dictationTarget)).isFile(), "The existing dictation helper is missing");
  await cp(dictationBinary, dictationTarget);
  await chmod(dictationTarget, 0o755);
  assert.equal(await digest(dictationTarget), dictationBuild.binarySha256);
  const channelCryptoTarget = path.join(resources, "native/rea-channel-crypto/REA Channel Crypto");
  await mkdir(path.dirname(channelCryptoTarget), { recursive: true, mode: 0o755 });
  await cp(channelCryptoBinary, channelCryptoTarget);
  await chmod(channelCryptoTarget, 0o755);
  await cp(path.join(channelCryptoSource, "native-build.json"), path.join(path.dirname(channelCryptoTarget), "native-build.json"));
  assert.equal(await digest(channelCryptoTarget), channelCryptoBuild.binarySha256);
  const fileIconTarget = path.join(resources, "native/rea-download-file-icon/REA Download File Icon");
  await mkdir(path.dirname(fileIconTarget), { recursive: true, mode: 0o755 });
  await cp(fileIconBinary, fileIconTarget);
  await chmod(fileIconTarget, 0o755);
  await cp(path.join(fileIconSource, "native-build.json"), path.join(path.dirname(fileIconTarget), "native-build.json"));
  assert.equal(await digest(fileIconTarget), fileIconBuild.binarySha256);
  const safeStorageTarget = path.join(resources, "native/rea-safe-storage/REA Safe Storage");
  await mkdir(path.dirname(safeStorageTarget), { recursive: true, mode: 0o755 });
  await cp(safeStorageBinary, safeStorageTarget);
  await chmod(safeStorageTarget, 0o755);
  await cp(path.join(safeStorageSource, "native-build.json"), path.join(path.dirname(safeStorageTarget), "native-build.json"));
  assert.equal(await digest(safeStorageTarget), safeStorageBuild.binarySha256);
  const systemProxyTarget = path.join(resources, "native/rea-system-proxy/REA System Proxy");
  await mkdir(path.dirname(systemProxyTarget), { recursive: true, mode: 0o755 });
  await cp(systemProxyBinary, systemProxyTarget);
  await chmod(systemProxyTarget, 0o755);
  await cp(path.join(systemProxySource, "native-build.json"), path.join(path.dirname(systemProxyTarget), "native-build.json"));
  assert.equal(await digest(systemProxyTarget), systemProxyBuild.binarySha256);
  const chromeProfileTarget=path.join(resources,"native/rea-browser-google-chrome/ChatNPD Chrome Profile");
  await mkdir(path.dirname(chromeProfileTarget),{recursive:true,mode:0o755});
  await cp(chromeProfileBinary,chromeProfileTarget);await chmod(chromeProfileTarget,0o755);
  await cp(path.join(chromeProfileSource,"native-build.json"),path.join(path.dirname(chromeProfileTarget),"native-build.json"));
  assert.equal(await digest(chromeProfileTarget),chromeProfileBuild.binarySha256);
  const nextArchive = path.join(resources, "app.build.asar");
  await cp(archive, nextArchive);
  const nextUnpacked = path.join(resources, "app.build.asar.unpacked");
  await rm(nextUnpacked, { recursive: true, force: true });
  await cp(archive + ".unpacked", nextUnpacked, { recursive: true });
  await rm(path.join(resources, "app.asar.unpacked"), { recursive: true, force: true });
  await rename(nextUnpacked, path.join(resources, "app.asar.unpacked"));
  await rename(nextArchive, path.join(resources, "app.asar"));
  const originalIntegrity = originalRuntime
    ? await refreshOriginalRuntimeIntegrity(app, path.join(resources, "app.asar"),
      { freshCopy: !!originalRuntimePreparation }) : null;
  for (const relative of ptyNativeFiles) {
    assert.equal((await stat(path.join(resources, "app.asar.unpacked", relative))).mode & 0o777, 0o755,
      "PTY native executable mode was lost in the installed application");
  }
  // Remove stale packaging intermediates left by earlier work.
  await rm(path.join(resources, "app.asar.next.unpacked"), { recursive: true, force: true });
  const signing = ["--force", "--deep", "--sign", "-"];
  if (originalRuntime) signing.push("--timestamp=none", "--options", "runtime", "--entitlements",
    path.join(root, "source/native/rea-owl-launcher/runtime-entitlements.plist"));
  await run("/usr/bin/codesign", [...signing, app], { timeout: 60000 });
  if (originalRuntime) {
    // Deep signing can change the standalone runtime's signature metadata.
    // Pin its final prefix, then seal the changed bridge resource by signing
    // only the outer application; nested runtime code stays at that identity.
    const { stdout: signedRuntimePrefix } = await run(path.join(mobileRoot, "python/bin/python3.12"),
      ["-B", "-E", "-S", "-c", "import runpy,sys;from pathlib import Path;a=runpy.run_path(sys.argv[1]);print(a['digest_unsigned_executable'](Path(sys.argv[2])))",
        adapterSource, runtimeExecutable]);
    assert.match(signedRuntimePrefix.trim(), /^[a-f0-9]{64}$/);
    if (signedRuntimePrefix.trim() !== runtimePrefix.trim()) {
      adapter = adapter.replace(/'electronPrefix': '[a-f0-9]{64}'/, `'electronPrefix': '${signedRuntimePrefix.trim()}'`);
      await writeFile(adapterSource, adapter);
      await writeFile(path.join(mobileRoot, "bridge_v18_compat.py"), adapter);
      await run("/usr/bin/codesign", [...signing.filter(option => option !== "--deep"), app], { timeout: 30000 });
    }
  }
  await run("/usr/bin/codesign", ["--verify", "--deep", "--strict", app], { timeout: 45000 });
  if (originalIntegrity) originalIntegrity.signaturePending = false;
  if (originalRuntime) {
    await verifyOriginalMainExecutable(app);
    const targets = [app, runtimeExecutable];
    const helperRoot = path.join(app, "Contents/Frameworks/Codex Framework.framework/Versions", runtimeInfo.ChromiumBaseVersion, "Helpers");
    for (const entry of await readdir(helperRoot, { withFileTypes: true }))
      if (entry.isDirectory() && entry.name.endsWith(".app")) targets.push(path.join(helperRoot, entry.name));
    targets.push(path.join(app, "Contents/Frameworks/Sparkle.framework/Versions/B/Updater.app"));
    for (const target of targets) {
      const { stdout, stderr } = await run("/usr/bin/codesign", ["-d", "--entitlements", ":-", target]);
      assert.ok(!/keychain-access-groups|application-identifier|com\.apple\.developer\.team-identifier|com\.apple\.security\.application-groups/.test(stdout + stderr),
        "The independent runtime inherited a shared account entitlement");
    }
  }
  assert.equal(await digest(fileIconTarget), fileIconBuild.binarySha256,
    "Signing changed the download file icon helper identity");
  assert.equal(await digest(safeStorageTarget), safeStorageBuild.binarySha256,
    "Signing changed the independent Safe Storage helper identity");
  assert.equal(await digest(systemProxyTarget), systemProxyBuild.binarySha256,
    "Signing changed the read-only system proxy helper identity");
  assert.equal(await digest(chromeProfileTarget),chromeProfileBuild.binarySha256,"Signing changed the Chrome profile helper identity");
  for (const entry of signedRuntimes.entries) {
    await run("/usr/bin/codesign", ["--verify", "--strict", path.join(resources, entry.targetBundle)], { timeout: 15000 });
    assert.equal(await digest(path.join(resources, entry.targetMetadata)), entry.metadataSha256);
    assert.equal(await digest(path.join(resources, entry.targetExecutable)), entry.executableSha256);
  }
  const manifest = JSON.parse(await readFile(path.join(root, "manifest.json"), "utf8"));
  Object.assign(manifest, { asarSha256,
    electronSha256: await digest(runtimeExecutable),
    runtimeExecutable: runtimeExecutableName(runtimeInfo),
    cliSha256: await digest(path.join(resources, "codex-cli/CodexCLI.app/Contents/MacOS/codex")),
    mobileAdapterSha256: await digest(path.join(mobileRoot, "bridge_v18_compat.py")),
    mobileChatHistoryAdapterSha256: chatHistoryAdapterSha256,
    iconSha256: await digest(path.join(resources, "ChatNPD.icns")),
    dictationHelperSha256: await digest(dictationTarget),
    channelCryptoHelperSha256: await digest(channelCryptoTarget),
    downloadFileIconHelperSha256: await digest(fileIconTarget),
    safeStorageHelperSha256: await digest(safeStorageTarget),
    systemProxyHelperSha256: await digest(systemProxyTarget),
    chromeProfileHelperSha256: await digest(chromeProfileTarget),
    signedRuntimeIdentities: signedRuntimes.entries.map(entry => ({
      bundle: entry.targetBundle, metadataSha256: entry.metadataSha256, executableSha256: entry.executableSha256,
    })),
    packagedAt: new Date().toISOString(),
    ...(originalRuntime ? { originalRuntime: { version: runtimeInfo.ChromiumBaseVersion,
      frameworkSha256: await digest(path.join(app, "Contents/Frameworks/Codex Framework.framework/Codex Framework")),
      launcherSha256: await digest(path.join(app, "Contents/MacOS/ChatNPD")), entryAlignment: runtimeEntryAlignment, integrity: originalIntegrity } } : {}),
  });
  await writeFile(path.join(root, "manifest.json"), JSON.stringify(manifest, null, 2) + "\n");
  console.log(JSON.stringify({ status: "packaged-and-signed", app, asarSha256,
    mobilePresentationInstalled: !desktopOnly, guiRestarted: false }));
  }
} finally {
  if (!prepare) await rm(staged, { recursive: true, force: true });
  await releasePackageLock?.();
}
