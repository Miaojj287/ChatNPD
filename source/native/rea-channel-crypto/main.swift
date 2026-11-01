import Foundation
import CryptoKit
import Security
import LocalAuthentication
import Darwin

// This executable owns only the new message-channel key. It has no profile,
// browser, credential migration, network, GUI, or key-export operation.
private enum ChannelDomain {
    static let service = "ChatNPD Message Channels v1"
    static let account = "com.miaoyijun.chatnpd"
    static let prefix = "chatnpd:message-channels:aes256gcm:v1:"
    static let aad = Data("com.miaoyijun.chatnpd\0message-channels\0v1".utf8)
    static let maximumValueBytes = 65_536
    static let maximumPacketBytes = 524_288
}

private struct HelperFailure: Error, Encodable {
    let code: String
    let message: String
    let osStatus: Int32?

    init(_ code: String, _ message: String, status: OSStatus? = nil) {
        self.code = code
        self.message = message
        self.osStatus = status
    }
}

private enum Operation: String, Decodable { case seal, open }
private struct Request: Decodable {
    let operation: Operation
    let requestId: String
    let value: String
}
private struct Response: Encodable {
    let requestId: String?
    let ok: Bool
    let result: String?
    let error: HelperFailure?
}

private func systemFailure(_ status: OSStatus) -> HelperFailure {
    switch status {
    case errSecInteractionNotAllowed, errSecAuthFailed, errSecUserCanceled:
        HelperFailure("keychain_interaction_required", "系统钥匙串未允许无交互访问，频道配置未提交", status: status)
    case errSecNotAvailable, errSecNoSuchKeychain, errSecInvalidKeychain:
        HelperFailure("keychain_unavailable", "系统钥匙串当前不可用，频道配置未提交", status: status)
    case errSecMissingEntitlement:
        HelperFailure("keychain_identity_denied", "频道加密组件身份未获得系统访问许可，频道配置未提交", status: status)
    default:
        HelperFailure("keychain_operation_failed", "系统钥匙串操作失败，频道配置未提交", status: status)
    }
}

private struct ChannelKeychain {
    let context: LAContext
    let keychain: SecKeychain

    init() throws {
        // The legacy file-based Keychain can use its own optional authorization
        // UI. Disable it process-wide as well as setting the SecItem/LA flags.
        // This changes this process's interaction policy, never an item's ACL.
        let policyStatus = SecKeychainSetUserInteractionAllowed(false)
        guard policyStatus == errSecSuccess else { throw systemFailure(policyStatus) }
        let context = LAContext()
        context.interactionNotAllowed = true
        self.context = context
        var reference: SecKeychain?
        let status = SecKeychainCopyDefault(&reference)
        guard status == errSecSuccess else { throw systemFailure(status) }
        guard let reference else { throw HelperFailure("keychain_unavailable", "系统默认钥匙串不可用，频道配置未提交") }
        self.keychain = reference
    }

    private var attributes: [String: Any] {
        [kSecClass as String: kSecClassGenericPassword,
         kSecAttrService as String: ChannelDomain.service,
         kSecAttrAccount as String: ChannelDomain.account,
         kSecUseAuthenticationContext as String: context,
         kSecUseAuthenticationUI as String: kSecUseAuthenticationUIFail]
    }

    private func existingKey() throws -> SymmetricKey? {
        var query = attributes
        query[kSecMatchSearchList as String] = [keychain]
        query[kSecMatchLimit as String] = kSecMatchLimitOne
        query[kSecReturnData as String] = true
        var result: CFTypeRef?
        let status = SecItemCopyMatching(query as CFDictionary, &result)
        if status == errSecItemNotFound { return nil }
        guard status == errSecSuccess else { throw systemFailure(status) }
        guard var bytes = result as? Data, bytes.count == 32 else {
            throw HelperFailure("keychain_key_invalid", "频道系统密钥格式无效，频道配置未提交")
        }
        defer { bytes.resetBytes(in: bytes.startIndex..<bytes.endIndex) }
        return SymmetricKey(data: bytes)
    }

    func key(createIfMissing: Bool) throws -> SymmetricKey {
        if let key = try existingKey() { return key }
        guard createIfMissing else {
            throw HelperFailure("keychain_key_missing", "频道系统密钥缺失，无法读取已保存凭据")
        }
        let candidate = SymmetricKey(size: .bits256)
        var bytes = candidate.withUnsafeBytes { Data($0) }
        defer { bytes.resetBytes(in: bytes.startIndex..<bytes.endIndex) }
        var item = attributes
        item[kSecUseKeychain as String] = keychain
        item[kSecValueData as String] = bytes
        // Omit kSecAttrAccess / kSecAttrAccessControl: a new item's default
        // system ACL belongs to this executable. Never update or delete an ACL.
        let status = SecItemAdd(item as CFDictionary, nil)
        if status == errSecSuccess { return candidate }
        if status == errSecDuplicateItem, let key = try existingKey() { return key }
        throw systemFailure(status)
    }
}

private enum ChannelCipher {
    static func seal(_ value: String, key: SymmetricKey) throws -> String {
        guard value.utf8.count <= ChannelDomain.maximumValueBytes else {
            throw HelperFailure("value_too_large", "频道凭据超过加密长度限制")
        }
        let box = try AES.GCM.seal(Data(value.utf8), using: key, authenticating: ChannelDomain.aad)
        guard let combined = box.combined else { throw HelperFailure("crypto_failed", "频道密文格式生成失败") }
        return ChannelDomain.prefix + combined.base64EncodedString()
    }

    static func parse(_ envelope: String) throws -> AES.GCM.SealedBox {
        guard envelope.hasPrefix(ChannelDomain.prefix) else {
            throw HelperFailure("unsupported_envelope", "频道密文版本不受此组件支持")
        }
        let encoded = String(envelope.dropFirst(ChannelDomain.prefix.count))
        guard encoded.utf8.count <= 87_420,
              let bytes = Data(base64Encoded: encoded), bytes.count >= 28,
              bytes.count <= ChannelDomain.maximumValueBytes + 28,
              bytes.base64EncodedString() == encoded else {
            throw HelperFailure("invalid_envelope", "频道密文格式无效")
        }
        do { return try AES.GCM.SealedBox(combined: bytes) }
        catch { throw HelperFailure("invalid_envelope", "频道密文格式无效") }
    }

    static func open(_ box: AES.GCM.SealedBox, key: SymmetricKey) throws -> String {
        let bytes: Data
        do { bytes = try AES.GCM.open(box, using: key, authenticating: ChannelDomain.aad) }
        catch { throw HelperFailure("authentication_failed", "频道密文认证失败，无法读取凭据") }
        guard bytes.count <= ChannelDomain.maximumValueBytes, let value = String(data: bytes, encoding: .utf8) else {
            throw HelperFailure("plaintext_invalid", "频道凭据编码无效")
        }
        return value
    }
}

private struct SmokeReceipt: Encodable {
    let status = "cryptokit-memory-smoke-passed"
    let roundTrip: Bool
    let ciphertextTamperRejected: Bool
    let aadTamperRejected: Bool
    let keychainAccessed = false
    let authorizationRequested = false
}

private func memorySmoke() throws -> SmokeReceipt {
    // This branch never constructs ChannelKeychain or LAContext and never
    // invokes Security. It shares the product's actual CryptoKit codec.
    let key = SymmetricKey(size: .bits256)
    let plaintext = "ChatNPD 频道内存 smoke\n\0🔒"
    let envelope = try ChannelCipher.seal(plaintext, key: key)
    let box = try ChannelCipher.parse(envelope)
    guard try ChannelCipher.open(box, key: key) == plaintext else {
        throw HelperFailure("smoke_failed", "内存加解密冒烟失败")
    }
    guard var tampered = box.combined else { throw HelperFailure("smoke_failed", "内存密文生成失败") }
    tampered[tampered.index(before: tampered.endIndex)] ^= 1
    var ciphertextRejected = false
    do { _ = try ChannelCipher.open(try AES.GCM.SealedBox(combined: tampered), key: key) }
    catch let failure as HelperFailure { ciphertextRejected = failure.code == "authentication_failed" }
    var aadRejected = false
    do { _ = try AES.GCM.open(box, using: key, authenticating: Data("other-app-or-version".utf8)) }
    catch { aadRejected = true }
    guard ciphertextRejected, aadRejected else { throw HelperFailure("smoke_failed", "内存密文认证冒烟失败") }
    return SmokeReceipt(roundTrip: true, ciphertextTamperRejected: true, aadTamperRejected: true)
}

private func inputPacket() throws -> Data {
    var packet = Data()
    while let chunk = try FileHandle.standardInput.read(upToCount: 16_384), !chunk.isEmpty {
        guard packet.count <= ChannelDomain.maximumPacketBytes - chunk.count else {
            throw HelperFailure("request_too_large", "频道加密请求超过长度限制")
        }
        packet.append(chunk)
    }
    return packet
}

private func writeJSON<T: Encodable>(_ value: T) throws {
    var bytes = try JSONEncoder().encode(value)
    bytes.append(0x0a)
    try FileHandle.standardOutput.write(contentsOf: bytes)
}

@main
private enum ChannelCryptoMain {
    static func main() {
        var requestId: String?
        do {
            if CommandLine.arguments == [CommandLine.arguments[0], "--smoke"] {
                try writeJSON(memorySmoke())
                return
            }
            guard CommandLine.arguments.count == 1 else { throw HelperFailure("invalid_request", "频道加密启动参数无效") }
            let packet = try inputPacket()
            guard let object = try JSONSerialization.jsonObject(with: packet) as? [String: Any],
                  Set(object.keys) == ["operation", "requestId", "value"],
                  let identifier = object["requestId"] as? String,
                  UUID(uuidString: identifier) != nil else { throw HelperFailure("invalid_request", "频道加密请求格式无效") }
            requestId = identifier
            let request = try JSONDecoder().decode(Request.self, from: packet)
            let result: String
            switch request.operation {
            case .seal:
                guard request.value.utf8.count <= ChannelDomain.maximumValueBytes else { throw HelperFailure("value_too_large", "频道凭据超过加密长度限制") }
                result = try ChannelCipher.seal(request.value, key: ChannelKeychain().key(createIfMissing: true))
            case .open:
                // Reject malformed/new-version input before touching Keychain;
                // opening never creates a replacement for a missing key.
                let box = try ChannelCipher.parse(request.value)
                result = try ChannelCipher.open(box, key: ChannelKeychain().key(createIfMissing: false))
            }
            try writeJSON(Response(requestId: request.requestId, ok: true, result: result, error: nil))
        } catch {
            let failure = error as? HelperFailure ?? HelperFailure("crypto_request_failed", "频道加密请求失败，频道配置未提交")
            try? writeJSON(Response(requestId: requestId, ok: false, result: nil, error: failure))
            exit(1)
        }
    }
}
