"use strict";
// Pure on import; spawning and Keychain access only follow an explicit API call.
const fs = require("node:fs"), path = require("node:path"), { createHash, randomUUID } = require("node:crypto"), { spawn } = require("node:child_process");
const MAX_PLAINTEXT = 1048576, MAX_CIPHERTEXT = MAX_PLAINTEXT + 80, MAX_PACKET = 8388608;
const PREFIX = Buffer.from("chatnpd:ss:gcm:v1:");
const failure = (code, message, status) => Object.assign(Error(message), { code, ...(status == null ? {} : { osStatus: status }) });
function isMissingSafeStorageBinding(error) { return error?.message === "No such binding was linked: electron_browser_safe_storage"; }
function createSafeStorage(electron, { expectedSessionData, directory = typeof process.resourcesPath === "string" ? path.join(process.resourcesPath, "native/rea-safe-storage") : path.resolve(__dirname, "../../native/rea-safe-storage"), timeoutMs = 2500 } = {}) {
  let closed = false, verified = null, availability = null; const active = new Set();
  function identity() {
    if (closed) throw failure("safe_storage_closed", "ChatNPD 加密服务已关闭");
    if (!electron.app.isReady()) throw failure("safe_storage_not_ready", "ChatNPD 加密服务尚未就绪");
    if (electron.app.getName() !== "ChatNPD" || expectedSessionData != null && path.resolve(electron.app.getPath("sessionData")) !== path.resolve(expectedSessionData)) throw failure("safe_storage_identity_invalid", "ChatNPD 加密存储身份尚未隔离");
    if (verified) return verified;
    if (!path.isAbsolute(directory)) throw failure("safe_storage_helper_missing", "ChatNPD 系统加密组件路径无效");
    const binary = path.join(directory, "REA Safe Storage"), manifest = path.join(directory, "native-build.json"), stat = fs.lstatSync(binary, { throwIfNoEntry: false });
    if (!stat?.isFile() || stat.isSymbolicLink() || stat.nlink !== 1 || stat.uid !== process.getuid() || fs.realpathSync(binary) !== binary) throw failure("safe_storage_helper_missing", "ChatNPD 系统加密组件不可用");
    const build = JSON.parse(fs.readFileSync(manifest, "utf8"));
    if (build.component !== "chatnpd-safe-storage-fallback" || build.signingIdentifier !== "com.miaoyijun.chatnpd.safe-storage" || build.keychainService !== "ChatNPD Safe Storage" || build.keychainAccount !== "ChatNPD" || build.readExistingKeyOnly !== true || build.explicitNewStoreInitialization !== true || build.binarySha256 !== createHash("sha256").update(fs.readFileSync(binary)).digest("hex")) throw failure("safe_storage_helper_identity_invalid", "ChatNPD 系统加密组件身份不匹配");
    return verified = binary;
  }
  function request(operation, value = {}) {
    const binary = identity(), requestId = randomUUID(), packet = Buffer.from(JSON.stringify({ operation, requestId, ...value }));
    if (packet.length > MAX_PACKET) return Promise.reject(failure("safe_storage_request_too_large", "ChatNPD 加密请求超过长度限制"));
    if (active.size >= 4) return Promise.reject(failure("safe_storage_busy", "ChatNPD 加密服务正在处理其他请求"));
    return new Promise((resolve, reject) => {
      const child = spawn(binary, [], { stdio: ["pipe", "pipe", "pipe"], env: { PATH: "/usr/bin:/bin", LANG: "en_US.UTF-8" } });
      active.add(child); const output = []; let bytes = 0, settled = false;
      const finish = (error, value) => { if (settled) return; settled = true; clearTimeout(timer); active.delete(child); error ? reject(error) : resolve(value); };
      const timer = setTimeout(() => { child.kill("SIGKILL"); finish(failure("safe_storage_timeout", "ChatNPD 系统加密响应超时，原文件保持不变")); }, Math.max(100, Math.min(5000, timeoutMs)));
      child.stdout.on("data", chunk => { bytes += chunk.length; if (bytes > MAX_PACKET) { child.kill("SIGKILL"); finish(failure("safe_storage_response_too_large", "ChatNPD 加密返回内容过大，原文件保持不变")); } else output.push(chunk); });
      // Never surface raw native stderr or request payload in logs or errors.
      child.stderr.resume(); child.stdin.on("error", () => {});
      child.once("error", () => finish(failure("safe_storage_helper_failed", "ChatNPD 系统加密组件无法启动，原文件保持不变")));
      child.once("close", code => {
        if (settled) return;
        if (closed) return finish(failure("safe_storage_closed", "ChatNPD 加密服务已关闭，原文件保持不变"));
        let response; try { response = JSON.parse(Buffer.concat(output).toString("utf8")); } catch { return finish(failure("safe_storage_response_invalid", "ChatNPD 系统加密返回格式无效，原文件保持不变")); }
        if (response.requestId !== requestId) return finish(failure("safe_storage_response_invalid", "ChatNPD 系统加密请求身份不匹配"));
        if (!response.ok || code !== 0) return finish(failure(response.error?.code ?? "safe_storage_unavailable", response.error?.message ?? "ChatNPD 系统加密不可用，原文件保持不变", response.error?.osStatus));
        finish(null, response);
      });
      child.stdin.end(packet, () => packet.fill(0));
    });
  }
  const facade = {
    async ensureEncryptionKeyForNewStore() {
      // Only the caller's explicit first-save path may select this operation.
      // Reading/listing/availability/decryption never invokes initialization.
      const response = await request("initialize", { newStoreConfirmed: true });
      availability = null;
      if (response.available !== true) throw failure("safe_storage_unavailable", "ChatNPD 新记录系统密钥尚未就绪");
      return true;
    },
    async isAsyncEncryptionAvailable() {
      return availability ??= request("availability").then(response => response.available === true).finally(() => { availability = null; });
    },
    async encryptStringAsync(value) {
      if (typeof value !== "string" || Buffer.byteLength(value, "utf8") > MAX_PLAINTEXT) throw failure("value_too_large", "ChatNPD 加密内容需要长度有效的字符串");
      const response = await request("encrypt", { plaintext: value });
      if (typeof response.ciphertextBase64 !== "string") throw failure("safe_storage_response_invalid", "ChatNPD 加密返回格式无效");
      const result = Buffer.from(response.ciphertextBase64, "base64");
      if (result.length > MAX_CIPHERTEXT || result.toString("base64") !== response.ciphertextBase64 || result.length && (!result.subarray(0, PREFIX.length).equals(PREFIX) || result.length < PREFIX.length + 28)) throw failure("safe_storage_response_invalid", "ChatNPD 密文返回格式无效");
      return result;
    },
    async decryptStringAsync(value) {
      if (!Buffer.isBuffer(value) || value.length > MAX_CIPHERTEXT) throw failure("invalid_ciphertext", "ChatNPD 解密内容需要长度有效的 Buffer");
      if (value.length && !value.subarray(0, 3).equals(Buffer.from("v10")) && !value.subarray(0, PREFIX.length).equals(PREFIX)) throw failure("invalid_ciphertext", "ChatNPD 密文版本不受支持，原文件保持不变");
      const response = await request("decrypt", { ciphertextBase64: value.toString("base64") });
      if (typeof response.result !== "string" || typeof response.shouldReEncrypt !== "boolean" || Buffer.byteLength(response.result, "utf8") > MAX_PLAINTEXT) throw failure("safe_storage_response_invalid", "ChatNPD 解密返回格式无效");
      return { result: response.result, shouldReEncrypt: response.shouldReEncrypt };
    },
    dispose() { closed = true; for (const child of active) child.kill("SIGKILL"); verified = null; },
  };
  return Object.freeze(facade);
}
module.exports = { createSafeStorage, isMissingSafeStorageBinding };
