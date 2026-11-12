import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { execFileSync } from "node:child_process";
import { createHash } from "node:crypto";
import assert from "node:assert/strict";

const directory = path.dirname(fileURLToPath(import.meta.url)), source = path.join(directory, "main.swift");
const binary = path.join(directory, "REA Safe Storage"), manifest = path.join(directory, "native-build.json");
const identifier = "com.miaoyijun.chatnpd.safe-storage", target = "arm64-apple-macosx13.3";
const sha = file => createHash("sha256").update(fs.readFileSync(file)).digest("hex");
assert.equal(process.platform, "darwin"); assert.equal(process.arch, "arm64");
assert(process.argv.slice(2).every(argument => argument === "--smoke"));
const compilerPath = execFileSync("/usr/bin/xcrun", ["--find", "swiftc"], { encoding: "utf8", timeout: 10000 }).trim();
const compiler = execFileSync(compilerPath, ["--version"], { encoding: "utf8", timeout: 10000 }).trim();
const sdk = execFileSync("/usr/bin/xcrun", ["--show-sdk-path"], { encoding: "utf8", timeout: 10000 }).trim();
const sourceSha256 = sha(source), buildScriptSha256 = sha(fileURLToPath(import.meta.url));
const text = fs.readFileSync(source, "utf8"), digestText = value => createHash("sha256").update(value).digest("hex");
const cryptoSourceSha256 = digestText(text.slice(text.indexOf("private enum V10Cipher"), text.indexOf("private enum Operation")));
const memoryCoreSourceSha256 = digestText(text.slice(text.indexOf("private func memoryCore"), text.indexOf("@main")));
let previous; try { previous = JSON.parse(fs.readFileSync(manifest, "utf8")); } catch {}
const cached = previous?.sourceSha256 === sourceSha256 && previous?.buildScriptSha256 === buildScriptSha256
  && previous?.compiler === compiler && previous?.target === target && fs.existsSync(binary) && previous.binarySha256 === sha(binary);
if (!cached) {
  execFileSync(compilerPath, ["-parse-as-library", "-swift-version", "6", "-strict-concurrency=complete", "-O", "-whole-module-optimization", "-sdk", sdk, "-target", target, source, "-o", binary], { stdio: "inherit", timeout: 120000 });
  fs.chmodSync(binary, 0o755);
  // Reuse the identical signed artifact on future unchanged builds. Never
  // install a custom requirement, entitlement, or alter any Keychain ACL.
  execFileSync("/usr/bin/codesign", ["--force", "--sign", "-", "--identifier", identifier, "--timestamp=none", binary], { stdio: "ignore", timeout: 15000 });
}
execFileSync("/usr/bin/codesign", ["--verify", "--strict", binary], { stdio: "pipe", timeout: 10000 });
const stat = fs.lstatSync(binary); assert(stat.isFile() && !stat.isSymbolicLink() && stat.uid === process.getuid() && stat.nlink === 1);
// Keychain query/explicit initialization changes need compilation, not a repeat
// of an already passed, byte-identical codec/core. Retain its original identity.
const sameCryptoCore = previous?.cryptoSourceSha256 === cryptoSourceSha256 && previous?.memoryCoreSourceSha256 === memoryCoreSourceSha256;
let memoryCore = sameCryptoCore ? previous.memoryCore : undefined;
let memoryCoreOriginalBinarySha256 = sameCryptoCore ? previous.memoryCoreOriginalBinarySha256 ?? previous.binarySha256 : undefined;
if (process.argv.includes("--smoke")) {
  memoryCore = JSON.parse(execFileSync(binary, ["--smoke"], { encoding: "utf8", timeout: 2500, maxBuffer: 4096, env: { PATH: "/usr/bin:/bin", LANG: "en_US.UTF-8" } }));
  assert.equal(memoryCore.status, "v10-memory-contract-passed"); assert.equal(memoryCore.keychainCalls, 0); assert.equal(memoryCore.authorizationRequested, false); assert.equal(memoryCore.keyExported, false);
  assert(memoryCore.fixedNodeVectorMatched && memoryCore.unicodeAndNULRoundTrip && memoryCore.emptyValueMatched && memoryCore.unsupportedVersionRejected && memoryCore.appDomainGCMRoundTrip && memoryCore.appDomainGCMTamperRejected);
  memoryCoreOriginalBinarySha256 = sha(binary);
}
const receipt = { version: 1, component: "chatnpd-safe-storage-fallback", preparedAt: previous?.preparedAt ?? new Date().toISOString(),
  source: "main.swift", binary: path.basename(binary), sourceSha256, buildScriptSha256, binarySha256: sha(binary), binaryBytes: stat.size,
  compilerPath, compiler, target, sdk, signingIdentifier: identifier, customDesignatedRequirement: false, keychainACLChanged: false,
  readExistingKeyOnly: true, explicitNewStoreInitialization: true, automaticKeyCreation: false,
  keychainService: "ChatNPD Safe Storage", keychainAccount: "ChatNPD", authenticationUI: "fail", keychainQueryDomain: "OS-default SecItem query; no search-list, DataProtection selector or access group",
  legacy: { prefix: "v10", algorithm: "AES128CBC-PKCS7", salt: "saltysalt", iterations: 1003, keyBytes: 16, iv: "16 ASCII spaces" },
  current: { prefix: "chatnpd:ss:gcm:v1:", algorithm: "AES256GCM", keyDerivation: "HKDF-SHA256 from existing v10-derived key", salt: "ChatNPD SafeStorage HKDF v1", info: "AES256GCM application storage", aad: "com.miaoyijun.chatnpd\u0000safe-storage\u0000v1" },
  cryptoSourceSha256, memoryCoreSourceSha256, memoryCoreOriginalBinarySha256, memoryCore,
  installed: false, keychainAccessed: false, authorizationRequested: false };
fs.writeFileSync(manifest, JSON.stringify(receipt, null, 2) + "\n", { mode: 0o644 });
console.log(JSON.stringify({ status: cached ? "cached-signed-artifact" : "built-and-signed", ...receipt }));
