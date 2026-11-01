import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { execFileSync } from "node:child_process";
import { createHash } from "node:crypto";
import assert from "node:assert/strict";

const directory = path.dirname(fileURLToPath(import.meta.url));
const source = path.join(directory, "main.swift");
const output = path.join(directory, "REA Channel Crypto");
const receiptPath = path.join(directory, "native-build.json");
const digest = file => createHash("sha256").update(fs.readFileSync(file)).digest("hex");
assert.equal(process.platform, "darwin");
assert.equal(process.arch, "arm64", "This product helper is built for the bundled macOS arm64 application");
assert.ok(process.argv.slice(2).every(arg => arg === "--smoke-only"), "Supported option: --smoke-only");
const smokeOnly = process.argv.includes("--smoke-only");
const target = "arm64-apple-macosx13.3";
let compiler, sdk, compilerPath, argumentsUsed;
if (!smokeOnly) {
  sdk = execFileSync("/usr/bin/xcrun", ["--show-sdk-path"], { encoding: "utf8", timeout: 10_000 }).trim();
  compilerPath = execFileSync("/usr/bin/xcrun", ["--find", "swiftc"], { encoding: "utf8", timeout: 10_000 }).trim();
  compiler = execFileSync(compilerPath, ["--version"], { encoding: "utf8", timeout: 10_000 }).trim();
  argumentsUsed = ["-parse-as-library", "-swift-version", "6", "-strict-concurrency=complete", "-O", "-whole-module-optimization",
    "-sdk", sdk, "-target", target, source, "-o", output];
  execFileSync(compilerPath, argumentsUsed, { stdio: "inherit", timeout: 120_000 });
  fs.chmodSync(output, 0o755);
  // Product build signing only; no custom requirement or access entitlement.
  execFileSync("/usr/bin/codesign", ["--force", "--sign", "-", "--identifier", "com.miaoyijun.chatnpd.channel-crypto", output],
    { stdio: "ignore", timeout: 15_000 });
}
const signature = execFileSync("/usr/bin/codesign", ["--verify", "--strict", output], { stdio: "pipe", timeout: 10_000 });
const binaryStat = fs.lstatSync(output);
assert.ok(binaryStat.isFile() && !binaryStat.isSymbolicLink() && binaryStat.uid === process.getuid() && binaryStat.nlink === 1);
const smoke = JSON.parse(execFileSync(output, ["--smoke"], { encoding: "utf8", timeout: 2500, maxBuffer: 4096,
  env: { PATH: "/usr/bin:/bin", LANG: "en_US.UTF-8" } }));
assert.equal(smoke.status, "cryptokit-memory-smoke-passed");
assert.equal(smoke.keychainAccessed, false);
assert.equal(smoke.authorizationRequested, false);
assert.equal(smoke.roundTrip && smoke.ciphertextTamperRejected && smoke.aadTamperRejected, true);
if (smokeOnly) {
  const build = JSON.parse(fs.readFileSync(receiptPath, "utf8"));
  assert.equal(build.sourceSha256, digest(source));
  assert.equal(build.binarySha256, digest(output));
  assert.equal(build.buildScriptSha256, digest(fileURLToPath(import.meta.url)));
  console.log(JSON.stringify({ ...smoke, binarySha256: build.binarySha256, sourceSha256: build.sourceSha256 }));
} else {
  const receipt = { version: 1, component: "chatnpd-message-channel-crypto", preparedAt: new Date().toISOString(),
    source: "main.swift", binary: "REA Channel Crypto", sourceSha256: digest(source), binarySha256: digest(output),
    binaryBytes: binaryStat.size, buildScriptSha256: digest(fileURLToPath(import.meta.url)), compiler, compilerPath,
    compilerSha256: digest(compilerPath), target, sdk, compilerArguments: argumentsUsed,
    signingIdentifier: "com.miaoyijun.chatnpd.channel-crypto", customDesignatedRequirement: false,
    keychainBackend: "default-macos-file-keychain", keychainService: "ChatNPD Message Channels v1", keychainAccount: "com.miaoyijun.chatnpd",
    aad: "com.miaoyijun.chatnpd\u0000message-channels\u0000v1", envelopePrefix: "chatnpd:message-channels:aes256gcm:v1:",
    smoke, installed: false, keychainAccessed: false, authorizationRequested: false };
  fs.writeFileSync(receiptPath, JSON.stringify(receipt, null, 2) + "\n", { mode: 0o644 });
  console.log(JSON.stringify(receipt));
}
