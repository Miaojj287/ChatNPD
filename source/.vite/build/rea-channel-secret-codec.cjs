"use strict";

// Pure on import. Only message-channel encode/decode start the native helper.
// Native key material never crosses this pipe; no Electron safeStorage is used.
const fs = require("node:fs"), fsp = require("node:fs/promises"), path = require("node:path");
const { spawn } = require("node:child_process");
const { createHash, randomUUID } = require("node:crypto");
const PREFIX = "chatnpd:message-channels:aes256gcm:v1:";
const COMPONENT = "chatnpd-message-channel-crypto";
const BINARY = "REA Channel Crypto";
const MAX_VALUE_BYTES = 65536, MAX_OUTPUT_BYTES = 524288, MAX_BINARY_BYTES = 8 * 1024 * 1024;
const NATIVE_ERRORS = new Set(["keychain_interaction_required", "keychain_unavailable", "keychain_identity_denied",
  "keychain_operation_failed", "keychain_key_invalid", "keychain_key_missing", "value_too_large", "crypto_failed",
  "unsupported_envelope", "invalid_envelope", "authentication_failed", "plaintext_invalid", "crypto_request_failed",
  "invalid_request", "request_too_large"]);
const digest = bytes => createHash("sha256").update(bytes).digest("hex");
function failure(code, message) { return Object.assign(new Error(message), { code, status: 503 }); }
function isNativeCiphertext(value) { return typeof value === "string" && value.startsWith(PREFIX); }
function validCiphertext(value) {
  if (!isNativeCiphertext(value)) return false;
  const encoded = value.slice(PREFIX.length);
  if (encoded.length > 87420 || !/^[A-Za-z0-9+/]*={0,2}$/.test(encoded)) return false;
  const bytes = Buffer.from(encoded, "base64");
  return bytes.length >= 28 && bytes.length <= MAX_VALUE_BYTES + 28 && bytes.toString("base64") === encoded;
}
function identityFailure() { return failure("secret_helper_identity_invalid", "频道加密组件身份校验失败，原配置保持不变"); }

async function readBoundedAsset(filename, maximum) {
  // These product assets stay in the signed app.asar. In source mode they live
  // alongside the helper. FileHandles work with Electron's ASAR filesystem.
  const stat = await fsp.lstat(filename);
  if (!stat.isFile() || stat.isSymbolicLink() || stat.size > maximum) throw identityFailure();
  const bytes = await fsp.readFile(filename);
  if (bytes.length !== stat.size || bytes.length > maximum) throw identityFailure();
  return bytes;
}
async function verifyDirectoryChain(filename) {
  const uid = process.getuid?.();
  if (!Number.isInteger(uid)) throw identityFailure();
  let directory = path.dirname(filename);
  while (true) {
    const stat = await fsp.lstat(directory);
    if (!stat.isDirectory() || stat.isSymbolicLink() || stat.uid !== uid && stat.uid !== 0 || (stat.mode & 0o022)) throw identityFailure();
    const parent = path.dirname(directory);
    if (directory === parent) break;
    directory = parent;
  }
}
function sameFile(left, right) {
  return left.dev === right.dev && left.ino === right.ino && left.size === right.size &&
    left.mtimeMs === right.mtimeMs && left.ctimeMs === right.ctimeMs && left.mode === right.mode &&
    left.uid === right.uid && left.nlink === right.nlink;
}
async function verifyHelper(assetDirectory, binaryPath) {
  const receiptBytes = await readBoundedAsset(path.join(assetDirectory, "native-build.json"), 32768);
  let receipt;
  try { receipt = JSON.parse(receiptBytes.toString("utf8")); } catch { throw identityFailure(); }
  if (receipt.version !== 1 || receipt.component !== COMPONENT || receipt.source !== "main.swift" || receipt.binary !== BINARY ||
      receipt.target !== "arm64-apple-macosx13.3" || receipt.keychainService !== "ChatNPD Message Channels v1" ||
      receipt.keychainAccount !== "com.miaoyijun.chatnpd" || receipt.keychainBackend !== "default-macos-file-keychain" ||
      receipt.envelopePrefix !== PREFIX || receipt.customDesignatedRequirement !== false ||
      receipt.signingIdentifier !== "com.miaoyijun.chatnpd.channel-crypto" ||
      !/^[a-f0-9]{64}$/.test(receipt.sourceSha256) || !/^[a-f0-9]{64}$/.test(receipt.buildScriptSha256) ||
      !/^[a-f0-9]{64}$/.test(receipt.binarySha256) || receipt.smoke?.status !== "cryptokit-memory-smoke-passed" ||
      receipt.smoke.keychainAccessed !== false || receipt.smoke.authorizationRequested !== false ||
      receipt.smoke.roundTrip !== true || receipt.smoke.ciphertextTamperRejected !== true || receipt.smoke.aadTamperRejected !== true ||
      receipt.keychainAccessed !== false || receipt.authorizationRequested !== false) throw identityFailure();
  const sourceBytes = await readBoundedAsset(path.join(assetDirectory, "main.swift"), 131072);
  const buildBytes = await readBoundedAsset(path.join(assetDirectory, "build.mjs"), 32768);
  if (digest(sourceBytes) !== receipt.sourceSha256 || digest(buildBytes) !== receipt.buildScriptSha256) throw identityFailure();
  await verifyDirectoryChain(binaryPath);
  const before = await fsp.lstat(binaryPath);
  if (!before.isFile() || before.isSymbolicLink() || before.uid !== process.getuid() || before.nlink !== 1 ||
      !(before.mode & 0o100) || before.mode & 0o022 || before.size !== receipt.binaryBytes || before.size > MAX_BINARY_BYTES ||
      path.resolve(await fsp.realpath(binaryPath)) !== binaryPath) throw identityFailure();
  const handle = await fsp.open(binaryPath, fs.constants.O_RDONLY | fs.constants.O_NOFOLLOW);
  try {
    const opened = await handle.stat();
    if (!sameFile(before, opened)) throw identityFailure();
    const binaryBytes = await handle.readFile();
    if (binaryBytes.length !== before.size || digest(binaryBytes) !== receipt.binarySha256 ||
        !sameFile(opened, await handle.stat()) || !sameFile(opened, await fsp.lstat(binaryPath))) throw identityFailure();
  } finally { await handle.close(); }
  return { stat: before, binarySha256: receipt.binarySha256 };
}

function createNativeSecretCodec(electron, storagePaths, { timeoutMs = 2500 } = {}) {
  const app = electron?.app;
  const assetDirectory = path.resolve(__dirname, "../../native/rea-channel-crypto");
  const binaryPath = app?.isPackaged === true ?
    path.resolve(process.resourcesPath, "native/rea-channel-crypto", BINARY) : path.join(assetDirectory, BINARY);
  const deadlineMs = Number.isFinite(timeoutMs) ? Math.max(1, Math.min(2500, timeoutMs)) : 2500;
  const pending = new Set();
  let closed = false, checks = 0, successes = 0, lastError = null;
  function assertOwner() {
    if (closed) throw failure("closing", "频道服务已关闭，操作未提交");
    if (process.platform !== "darwin" || process.arch !== "arm64" || app?.getName?.() !== "ChatNPD" ||
        storagePaths?.sessionData != null && path.resolve(app.getPath("sessionData")) !== path.resolve(storagePaths.sessionData)) throw identityFailure();
  }
  function terminate(record) {
    const child = record.child;
    if (child && !record.childClosed && child.exitCode == null && child.signalCode == null) {
      try { child.kill("SIGKILL"); } catch {}
    }
  }
  function invoke(operation, value) {
    return new Promise((resolve, reject) => {
      let record;
      try {
        assertOwner();
        if (typeof value !== "string" || operation === "seal" && Buffer.byteLength(value, "utf8") > MAX_VALUE_BYTES)
          throw failure("secret_value_invalid", "频道凭据超出加密长度限制，原配置保持不变");
        if (operation === "open" && !validCiphertext(value)) throw failure("secret_envelope_invalid", "频道密文格式无效，无法读取凭据");
        if (pending.size >= 8) throw failure("secret_helper_busy", "频道加密请求繁忙，请稍后重试，原配置保持不变");
        record = { child: null, childClosed: false, settled: false, timer: null, finish: null };
        pending.add(record); checks++;
      } catch (error) { lastError = error.code ?? "secret_helper_failed"; reject(error); return; }
      const requestId = randomUUID();
      const finish = (error, result) => {
        if (record.settled) return;
        record.settled = true; clearTimeout(record.timer);
        if (error) { lastError = error.code ?? "secret_helper_failed"; terminate(record); reject(error); }
        else { lastError = null; successes++; resolve(result); }
        // Keep timed-out children counted until the owned process closes.
        if (!record.child || record.childClosed) pending.delete(record);
      };
      record.finish = finish;
      record.timer = setTimeout(() => finish(failure("secret_timeout", "系统频道加密响应超时，请稍后重试，原配置保持不变")), deadlineMs);
      void (async () => {
        const identity = await verifyHelper(assetDirectory, binaryPath);
        if (record.settled) return;
        assertOwner();
        const child = spawn(binaryPath, [], { cwd: path.dirname(binaryPath), shell: false, stdio: ["pipe", "pipe", "pipe"],
          env: { PATH: "/usr/bin:/bin", LANG: "en_US.UTF-8" } });
        record.child = child;
        let outputSize = 0, stderrSize = 0, chunks = [];
        child.on("error", () => finish(failure("secret_helper_launch_failed", "频道加密组件无法启动，原配置保持不变")));
        child.stdin.on("error", () => finish(failure("secret_helper_io_failed", "频道加密组件通信失败，原配置保持不变")));
        child.stdout.on("error", () => finish(failure("secret_helper_io_failed", "频道加密组件通信失败，原配置保持不变")));
        child.stderr.on("error", () => finish(failure("secret_helper_io_failed", "频道加密组件通信失败，原配置保持不变")));
        child.stdout.on("data", chunk => {
          if (record.settled) return;
          outputSize += chunk.length;
          if (outputSize > MAX_OUTPUT_BYTES) { chunks = []; finish(failure("secret_helper_output_invalid", "频道加密组件响应超过限制，原配置保持不变")); }
          else chunks.push(chunk);
        });
        // Count and discard diagnostics; never retain or print a secret-bearing
        // stderr value or substitute it for the controlled error response.
        child.stderr.on("data", chunk => {
          stderrSize += chunk.length;
          if (stderrSize > 4096) finish(failure("secret_helper_output_invalid", "频道加密组件诊断超过限制，原配置保持不变"));
        });
        child.on("close", (code, signal) => {
          record.childClosed = true; pending.delete(record);
          if (record.settled) { chunks = []; return; }
          void (async () => {
            assertOwner();
            if (signal != null || code !== 0 && code !== 1 || !sameFile(identity.stat, await fsp.lstat(binaryPath))) throw identityFailure();
            let response;
            try { response = JSON.parse(Buffer.concat(chunks).toString("utf8")); } catch { throw failure("secret_helper_output_invalid", "频道加密组件响应格式无效，原配置保持不变"); }
            chunks = [];
            if (response?.requestId !== requestId || typeof response.ok !== "boolean") throw identityFailure();
            const fields = Object.keys(response).sort().join(",");
            if (fields !== (response.ok ? "ok,requestId,result" : "error,ok,requestId")) throw identityFailure();
            if (response.ok === false) {
              if (code !== 1 || typeof response.error?.code !== "string" || !NATIVE_ERRORS.has(response.error.code)) throw identityFailure();
              const error = failure(response.error.code,
                response.error.code === "keychain_interaction_required" ? "系统钥匙串未允许无交互访问，频道配置未提交" :
                  response.error.code === "keychain_key_missing" ? "频道系统密钥缺失，无法读取已保存凭据" :
                    response.error.code === "authentication_failed" ? "频道密文认证失败，无法读取凭据" :
                      "系统频道加密操作失败，原配置保持不变");
              if (Number.isInteger(response.error.osStatus)) error.osStatus = response.error.osStatus;
              throw error;
            }
            if (code !== 0 || typeof response.result !== "string" ||
                operation === "seal" && !validCiphertext(response.result) ||
                operation === "open" && Buffer.byteLength(response.result, "utf8") > MAX_VALUE_BYTES) throw identityFailure();
            if (!record.settled) finish(null, response.result);
          })().catch(error => finish(error));
        });
        // Verify the path still identifies the reviewed binary after spawning;
        // only the owned child can be killed, and no result is used before close.
        if (!sameFile(identity.stat, await fsp.lstat(binaryPath))) { finish(identityFailure()); return; }
        if (record.settled) { terminate(record); return; }
        child.stdin.end(JSON.stringify({ operation, requestId, value }) + "\n");
      })().catch(error => finish(error?.code?.startsWith?.("secret_") ? error :
        failure("secret_helper_unavailable", "频道加密组件不可用，原配置保持不变")));
    });
  }
  return Object.freeze({
    encode(value) { return invoke("seal", value); },
    decode(value) { return invoke("open", value); },
    diagnostics() { return { backend: "native-keychain-aes256gcm-v1", closed, checks, successes, activeProcesses: pending.size, lastError, timeoutMs: deadlineMs }; },
    dispose() { closed = true; for (const record of pending) record.finish(failure("closing", "频道服务已关闭，操作未提交")); }
  });
}

module.exports = { createNativeSecretCodec, isNativeCiphertext, PREFIX };
