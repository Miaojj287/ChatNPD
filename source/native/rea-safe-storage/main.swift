import Foundation
import Security
import LocalAuthentication
import CommonCrypto
import CryptoKit
import Darwin

// Compatibility with this app's stock Electron 42 macOS SafeStorage only.
// Reading/decrypting never creates a key. Only explicit new-store initialization
// may add a missing key in this app's domain. No replacement, ACL update, export,
// account profile, network, or UI.
private enum StorageDomain {
    static let service = "ChatNPD Safe Storage"
    static let account = "ChatNPD"
    static let prefix = Data("v10".utf8)
    static let salt = Data("saltysalt".utf8)
    static let iterations: UInt32 = 1003
    static let keyBytes = 16
    static let maximumPlaintextBytes = 1_048_576
    static let maximumCiphertextBytes = maximumPlaintextBytes + 80
    static let maximumPacketBytes = 8_388_608
}

private struct Failure: Error, Encodable {
    let code: String
    let message: String
    let osStatus: Int32?
    init(_ code: String, _ message: String, status: OSStatus? = nil) {
        self.code = code; self.message = message; self.osStatus = status
    }
}
private func keychainFailure(_ status: OSStatus) -> Failure {
    switch status {
    case errSecItemNotFound:
        Failure("safe_storage_key_missing", "当前系统查询未找到 ChatNPD 密钥，未创建替代密钥，已有加密资料保持不变", status: status)
    case errSecInteractionNotAllowed, errSecAuthFailed, errSecUserCanceled:
        Failure("safe_storage_interaction_required", "系统未允许无交互访问 ChatNPD 加密密钥，已有资料保持不变", status: status)
    case errSecMissingEntitlement:
        Failure("safe_storage_identity_denied", "ChatNPD 加密组件尚未获得系统访问许可，已有资料保持不变", status: status)
    default:
        Failure("safe_storage_unavailable", "ChatNPD 系统加密暂不可用，已有资料保持不变", status: status)
    }
}

private struct ExistingAppKeychain {
    let context: LAContext
    init() throws {
        let policy = SecKeychainSetUserInteractionAllowed(false)
        guard policy == errSecSuccess else { throw keychainFailure(policy) }
        let context = LAContext(); context.interactionNotAllowed = true
        self.context = context
    }
    private func existingPassword() throws -> Data {
        // Chromium148 MakeGenericPasswordQuery/FindGenericPassword use the
        // OS-default SecItem query domain, without a default-file search list,
        // DataProtection selector or access group. Match that exact query.
        let query: [String: Any] = [
            kSecClass as String: kSecClassGenericPassword,
            kSecAttrService as String: StorageDomain.service,
            kSecAttrAccount as String: StorageDomain.account,
            kSecMatchLimit as String: kSecMatchLimitOne,
            kSecReturnData as String: true,
            kSecReturnAttributes as String: true,
            kSecUseAuthenticationContext as String: context,
            kSecUseAuthenticationUI as String: kSecUseAuthenticationUIFail,
        ]
        var value: CFTypeRef?
        let status = SecItemCopyMatching(query as CFDictionary, &value)
        guard status == errSecSuccess else { throw keychainFailure(status) }
        guard let attributes = value as? [String: Any], let password = attributes[kSecValueData as String] as? Data,
              !password.isEmpty, password.count <= 4096 else {
            throw Failure("safe_storage_key_invalid", "ChatNPD 原系统密钥格式无效，已有资料保持不变")
        }
        return password
    }
    private func addMissingPassword() throws -> Data {
        var random = Data(count: 16)
        defer { random.resetBytes(in: random.startIndex..<random.endIndex) }
        let entropyStatus = random.withUnsafeMutableBytes { bytes in SecRandomCopyBytes(kSecRandomDefault, 16, bytes.baseAddress!) }
        guard entropyStatus == errSecSuccess else { throw Failure("safe_storage_random_failed", "ChatNPD 系统密钥初始化失败，已有资料保持不变") }
        var candidate = Data(random.base64EncodedString().utf8)
        defer { candidate.resetBytes(in: candidate.startIndex..<candidate.endIndex) }
        let attributes: [String: Any] = [
            kSecClass as String: kSecClassGenericPassword,
            kSecAttrService as String: StorageDomain.service,
            kSecAttrAccount as String: StorageDomain.account,
            kSecAttrAccessible as String: kSecAttrAccessibleWhenUnlocked,
            kSecValueData as String: candidate,
            kSecUseAuthenticationContext as String: context,
            kSecUseAuthenticationUI as String: kSecUseAuthenticationUIFail,
        ]
        // Unlike Chromium's generic Add helper, never update an existing item.
        // If another explicit first-save wins the race, read its original key.
        let status = SecItemAdd(attributes as CFDictionary, nil)
        if status == errSecDuplicateItem { return try existingPassword() }
        guard status == errSecSuccess else { throw keychainFailure(status) }
        return candidate
    }
    func derivedKey(createForNewStore: Bool = false) throws -> Data {
        defer { context.invalidate() }
        var password: Data
        do { password = try existingPassword() }
        catch let failure as Failure where createForNewStore && failure.osStatus == errSecItemNotFound { password = try addMissingPassword() }
        defer { password.resetBytes(in: password.startIndex..<password.endIndex) }
        return try V10Cipher.derive(password)
    }
}

private enum V10Cipher {
    static func derive(_ password: Data) throws -> Data {
        guard !password.isEmpty else { throw Failure("safe_storage_key_invalid", "ChatNPD 原系统密钥为空") }
        var key = Data(count: StorageDomain.keyBytes)
        let status = password.withUnsafeBytes { passwordBytes in
            StorageDomain.salt.withUnsafeBytes { saltBytes in
                key.withUnsafeMutableBytes { keyBytes in
                    CCKeyDerivationPBKDF(CCPBKDFAlgorithm(kCCPBKDF2),
                        passwordBytes.baseAddress!.assumingMemoryBound(to: CChar.self), password.count,
                        saltBytes.baseAddress!.assumingMemoryBound(to: UInt8.self), StorageDomain.salt.count,
                        CCPseudoRandomAlgorithm(kCCPRFHmacAlgSHA1), StorageDomain.iterations,
                        keyBytes.baseAddress!.assumingMemoryBound(to: UInt8.self), StorageDomain.keyBytes)
                }
            }
        }
        guard status == kCCSuccess else { key.resetBytes(in: key.startIndex..<key.endIndex); throw Failure("safe_storage_derivation_failed", "ChatNPD 系统加密密钥派生失败") }
        return key
    }
    private static func crypt(_ bytes: Data, key: Data, operation: CCOperation) throws -> Data {
        guard key.count == StorageDomain.keyBytes else { throw Failure("safe_storage_key_invalid", "ChatNPD 系统加密密钥格式无效") }
        let iv = Data(repeating: 0x20, count: kCCBlockSizeAES128)
        let capacity = bytes.count + kCCBlockSizeAES128
        var output = Data(count: capacity), written = 0
        let status = key.withUnsafeBytes { keyBytes in
            iv.withUnsafeBytes { ivBytes in
                bytes.withUnsafeBytes { inputBytes in
                    output.withUnsafeMutableBytes { outputBytes in
                        CCCrypt(operation, CCAlgorithm(kCCAlgorithmAES128), CCOptions(kCCOptionPKCS7Padding),
                            keyBytes.baseAddress, key.count, ivBytes.baseAddress,
                            inputBytes.baseAddress, bytes.count, outputBytes.baseAddress, capacity, &written)
                    }
                }
            }
        }
        guard status == kCCSuccess else { output.resetBytes(in: output.startIndex..<output.endIndex); throw Failure("safe_storage_crypto_failed", "ChatNPD 加密资料无法处理，原文件保持不变") }
        output.removeSubrange(written..<output.count)
        return output
    }
    static func encrypt(_ plaintext: Data, key: Data) throws -> Data {
        guard plaintext.count <= StorageDomain.maximumPlaintextBytes else { throw Failure("value_too_large", "ChatNPD 加密内容超过长度限制") }
        if plaintext.isEmpty { return Data() }
        return StorageDomain.prefix + (try crypt(plaintext, key: key, operation: CCOperation(kCCEncrypt)))
    }
    static func payload(_ ciphertext: Data) throws -> Data {
        if ciphertext.isEmpty { return Data() }
        guard ciphertext.count <= StorageDomain.maximumCiphertextBytes,
              ciphertext.starts(with: StorageDomain.prefix), ciphertext.count > StorageDomain.prefix.count,
              (ciphertext.count - StorageDomain.prefix.count) % kCCBlockSizeAES128 == 0 else {
            throw Failure("invalid_ciphertext", "ChatNPD 密文不是受支持的 v10 格式，原文件保持不变")
        }
        return Data(ciphertext.dropFirst(StorageDomain.prefix.count))
    }
    static func decrypt(_ payload: Data, key: Data) throws -> String {
        if payload.isEmpty { return "" }
        var plaintext = try crypt(payload, key: key, operation: CCOperation(kCCDecrypt))
        defer { plaintext.resetBytes(in: plaintext.startIndex..<plaintext.endIndex) }
        guard plaintext.count <= StorageDomain.maximumPlaintextBytes, let string = String(data: plaintext, encoding: .utf8) else {
            throw Failure("plaintext_invalid", "ChatNPD 解密结果编码无效，原文件保持不变")
        }
        return string
    }
}

private enum AppCipher {
    static let prefix = Data("chatnpd:ss:gcm:v1:".utf8)
    static let aad = Data("com.miaoyijun.chatnpd\0safe-storage\0v1".utf8)
    static let salt = Data("ChatNPD SafeStorage HKDF v1".utf8)
    static let info = Data("AES256GCM application storage".utf8)
    enum Envelope { case empty, legacy(Data), current(AES.GCM.SealedBox) }
    static func key(_ legacyKey: Data) -> SymmetricKey {
        HKDF<SHA256>.deriveKey(inputKeyMaterial: SymmetricKey(data: legacyKey), salt: salt, info: info, outputByteCount: 32)
    }
    static func seal(_ plaintext: Data, key legacyKey: Data) throws -> Data {
        if plaintext.isEmpty { return Data() }
        guard plaintext.count <= StorageDomain.maximumPlaintextBytes else { throw Failure("value_too_large", "ChatNPD 加密内容超过长度限制") }
        let box = try AES.GCM.seal(plaintext, using: key(legacyKey), authenticating: aad)
        guard let combined = box.combined else { throw Failure("safe_storage_crypto_failed", "ChatNPD 密文生成失败") }
        return prefix + combined
    }
    static func parse(_ ciphertext: Data) throws -> Envelope {
        if ciphertext.isEmpty { return .empty }
        guard ciphertext.count <= StorageDomain.maximumCiphertextBytes else { throw Failure("value_too_large", "ChatNPD 密文超过长度限制") }
        if ciphertext.starts(with: prefix) {
            let combined = Data(ciphertext.dropFirst(prefix.count))
            guard combined.count >= 28, combined.count <= StorageDomain.maximumPlaintextBytes + 28 else { throw Failure("invalid_ciphertext", "ChatNPD 密文格式无效，原文件保持不变") }
            do { return .current(try AES.GCM.SealedBox(combined: combined)) }
            catch { throw Failure("invalid_ciphertext", "ChatNPD 密文格式无效，原文件保持不变") }
        }
        return .legacy(try V10Cipher.payload(ciphertext))
    }
    static func open(_ envelope: Envelope, key legacyKey: Data) throws -> (String, Bool) {
        switch envelope {
        case .empty: return ("", false)
        case .legacy(let payload): return (try V10Cipher.decrypt(payload, key: legacyKey), true)
        case .current(let box):
            var plaintext: Data
            do { plaintext = try AES.GCM.open(box, using: key(legacyKey), authenticating: aad) }
            catch { throw Failure("safe_storage_authentication_failed", "ChatNPD 密文认证失败，原文件保持不变") }
            defer { plaintext.resetBytes(in: plaintext.startIndex..<plaintext.endIndex) }
            guard plaintext.count <= StorageDomain.maximumPlaintextBytes, let value = String(data: plaintext, encoding: .utf8) else { throw Failure("plaintext_invalid", "ChatNPD 解密结果编码无效，原文件保持不变") }
            return (value, false)
        }
    }
}

private enum Operation: String, Decodable { case availability, initialize, encrypt, decrypt }
private struct Request: Decodable {
    let operation: Operation
    let requestId: String
    let plaintext: String?
    let ciphertextBase64: String?
    let newStoreConfirmed: Bool?
}
private struct Response: Encodable {
    let requestId: String?
    let ok: Bool
    let available: Bool?
    let ciphertextBase64: String?
    let result: String?
    let shouldReEncrypt: Bool?
    let error: Failure?
}
private func writeJSON<T: Encodable>(_ value: T) throws {
    var bytes = try JSONEncoder().encode(value); bytes.append(0x0a)
    try FileHandle.standardOutput.write(contentsOf: bytes)
}
private func readPacket() throws -> Data {
    var packet = Data()
    while let part = try FileHandle.standardInput.read(upToCount: 16_384), !part.isEmpty {
        guard packet.count <= StorageDomain.maximumPacketBytes - part.count else { throw Failure("request_too_large", "ChatNPD 加密请求超过长度限制") }
        packet.append(part)
    }
    return packet
}
private struct MemoryReceipt: Encodable {
    let status = "v10-memory-contract-passed"
    let fixedNodeVectorMatched: Bool
    let unicodeAndNULRoundTrip: Bool
    let emptyValueMatched: Bool
    let unsupportedVersionRejected: Bool
    let appDomainGCMRoundTrip: Bool
    let appDomainGCMTamperRejected: Bool
    let keychainCalls = 0
    let authorizationRequested = false
    let keyExported = false
}
private func memoryCore() throws -> MemoryReceipt {
    // Fixed synthetic password and a Node/OpenSSL-derived vector. This branch
    // never constructs ExistingAppKeychain or LAContext, or invokes Security.
    var key = try V10Cipher.derive(Data("ChatNPD-memory-contract-password".utf8))
    defer { key.resetBytes(in: key.startIndex..<key.endIndex) }
    let value = "ChatNPD v10 内存兼容\n\0🔒"
    let encrypted = try V10Cipher.encrypt(Data(value.utf8), key: key)
    guard encrypted.base64EncodedString() == "djEwxRsEheKUBX/KZ5o6WlxFc9m7cnecqoquJOEBgI9H0eI=",
          try V10Cipher.decrypt(V10Cipher.payload(encrypted), key: key) == value,
          try V10Cipher.encrypt(Data(), key: key).isEmpty,
          try V10Cipher.decrypt(V10Cipher.payload(Data()), key: key).isEmpty else {
        throw Failure("memory_core_failed", "v10 内存兼容检查失败")
    }
    var unsupportedRejected = false
    do { _ = try V10Cipher.payload(Data("v11unsupported".utf8)) }
    catch { unsupportedRejected = true }
    guard unsupportedRejected else { throw Failure("memory_core_failed", "v10 版本检查失败") }
    let fresh = try AppCipher.seal(Data(value.utf8), key: key)
    let opened = try AppCipher.open(AppCipher.parse(fresh), key: key)
    let legacy = try AppCipher.open(AppCipher.parse(encrypted), key: key)
    guard opened.0 == value, !opened.1, legacy.0 == value, legacy.1 else { throw Failure("memory_core_failed", "ChatNPD 独立域兼容检查失败") }
    var tampered = fresh; tampered[tampered.index(before: tampered.endIndex)] ^= 1
    var tamperRejected = false
    do { _ = try AppCipher.open(AppCipher.parse(tampered), key: key) }
    catch let failure as Failure { tamperRejected = failure.code == "safe_storage_authentication_failed" }
    guard tamperRejected else { throw Failure("memory_core_failed", "ChatNPD 独立域认证检查失败") }
    return MemoryReceipt(fixedNodeVectorMatched: true, unicodeAndNULRoundTrip: true, emptyValueMatched: true, unsupportedVersionRejected: true, appDomainGCMRoundTrip: true, appDomainGCMTamperRejected: true)
}

@main
private enum SafeStorageMain {
    static func main() {
        var requestId: String?
        do {
            if CommandLine.arguments.count == 2 && CommandLine.arguments[1] == "--smoke" { try writeJSON(memoryCore()); return }
            guard CommandLine.arguments.count == 1 else { throw Failure("invalid_request", "ChatNPD 加密启动参数无效") }
            let packet = try readPacket()
            guard let object = try JSONSerialization.jsonObject(with: packet) as? [String: Any],
                  let identifier = object["requestId"] as? String, UUID(uuidString: identifier) != nil,
                  let operation = object["operation"] as? String,
                  let selected = Operation(rawValue: operation) else { throw Failure("invalid_request", "ChatNPD 加密请求格式无效") }
            let fields: Set<String> = switch selected {
            case .availability: ["operation", "requestId"]
            case .initialize: ["operation", "requestId", "newStoreConfirmed"]
            case .encrypt: ["operation", "requestId", "plaintext"]
            case .decrypt: ["operation", "requestId", "ciphertextBase64"]
            }
            guard Set(object.keys) == fields else { throw Failure("invalid_request", "ChatNPD 加密请求包含无效字段") }
            requestId = identifier
            let request = try JSONDecoder().decode(Request.self, from: packet)
            switch request.operation {
            case .availability:
                var key = try ExistingAppKeychain().derivedKey(); defer { key.resetBytes(in: key.startIndex..<key.endIndex) }
                try writeJSON(Response(requestId: identifier, ok: true, available: true, ciphertextBase64: nil, result: nil, shouldReEncrypt: nil, error: nil))
            case .initialize:
                guard request.newStoreConfirmed == true else { throw Failure("invalid_request", "ChatNPD 系统密钥初始化只允许明确的新记录首次保存") }
                var key = try ExistingAppKeychain().derivedKey(createForNewStore: true)
                defer { key.resetBytes(in: key.startIndex..<key.endIndex) }
                try writeJSON(Response(requestId: identifier, ok: true, available: true, ciphertextBase64: nil, result: nil, shouldReEncrypt: nil, error: nil))
            case .encrypt:
                guard let plaintext = request.plaintext, plaintext.utf8.count <= StorageDomain.maximumPlaintextBytes else { throw Failure("value_too_large", "ChatNPD 加密内容超过长度限制") }
                var key: Data
                if plaintext.isEmpty { key = Data(count: StorageDomain.keyBytes) } else { key = try ExistingAppKeychain().derivedKey() }
                defer { key.resetBytes(in: key.startIndex..<key.endIndex) }
                let bytes = try AppCipher.seal(Data(plaintext.utf8), key: key)
                try writeJSON(Response(requestId: identifier, ok: true, available: nil, ciphertextBase64: bytes.base64EncodedString(), result: nil, shouldReEncrypt: nil, error: nil))
            case .decrypt:
                guard let encoded = request.ciphertextBase64, let ciphertext = Data(base64Encoded: encoded), ciphertext.base64EncodedString() == encoded else { throw Failure("invalid_ciphertext", "ChatNPD 密文编码无效，原文件保持不变") }
                let envelope = try AppCipher.parse(ciphertext)
                var key: Data
                if ciphertext.isEmpty { key = Data(count: StorageDomain.keyBytes) } else { key = try ExistingAppKeychain().derivedKey() }
                defer { key.resetBytes(in: key.startIndex..<key.endIndex) }
                let value = try AppCipher.open(envelope, key: key)
                try writeJSON(Response(requestId: identifier, ok: true, available: nil, ciphertextBase64: nil, result: value.0, shouldReEncrypt: value.1, error: nil))
            }
        } catch {
            let failure = error as? Failure ?? Failure("safe_storage_request_failed", "ChatNPD 加密请求失败，原文件保持不变")
            try? writeJSON(Response(requestId: requestId, ok: false, available: nil, ciphertextBase64: nil, result: nil, shouldReEncrypt: nil, error: failure))
            exit(1)
        }
    }
}
