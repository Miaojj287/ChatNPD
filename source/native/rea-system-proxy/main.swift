import Foundation
import CFNetwork

private struct Failure: Error {
    let code: String
    let message: String
    init(_ code: String, _ message: String) { self.code = code; self.message = message }
}

private func route(for raw: String) throws -> String {
    guard raw.utf8.count <= 4096, let url = URL(string: raw), url.scheme == "https",
          url.host != nil, url.user == nil, url.password == nil, url.fragment == nil else {
        throw Failure("PROXY_URL", "系统代理查询只接受不含凭据的HTTPS地址")
    }
    guard let settings = CFNetworkCopySystemProxySettings()?.takeRetainedValue() else {
        throw Failure("PROXY_SETTINGS", "系统代理设置暂时无法读取")
    }
    let dictionary = settings as NSDictionary
    // Do not turn unimplemented PAC/WPAD policy into a direct connection.
    for key in [kCFNetworkProxiesProxyAutoConfigEnable, kCFNetworkProxiesProxyAutoDiscoveryEnable] {
        if let value = dictionary[key] as? NSNumber, value.boolValue {
            throw Failure("PROXY_AUTO_UNSUPPORTED", "当前系统使用自动代理配置，暂不支持解析该路线")
        }
    }
    let proxies = CFNetworkCopyProxiesForURL(url as CFURL, settings).takeRetainedValue() as NSArray
    var routes: [String] = []
    for case let proxy as NSDictionary in proxies {
        if proxy[kCFProxyUsernameKey] != nil || proxy[kCFProxyPasswordKey] != nil {
            throw Failure("PROXY_AUTH_UNSUPPORTED", "当前系统代理需要独立认证，未读取认证信息")
        }
        guard let type = proxy[kCFProxyTypeKey] as? String else {
            throw Failure("PROXY_ROUTE", "系统代理路线格式无效")
        }
        if type == kCFProxyTypeNone as String { routes.append("DIRECT"); continue }
        let prefix: String
        if type == kCFProxyTypeHTTP as String || type == kCFProxyTypeHTTPS as String {
            // CFProxyTypeHTTPS selects the proxy for HTTPS destinations. It
            // describes HTTP CONNECT, not a TLS connection to the proxy itself.
            prefix = "PROXY"
        } else if type == kCFProxyTypeSOCKS as String { prefix = "SOCKS5"
        } else if type == kCFProxyTypeAutoConfigurationURL as String || type == kCFProxyTypeAutoConfigurationJavaScript as String {
            throw Failure("PROXY_AUTO_UNSUPPORTED", "当前系统使用自动代理配置，暂不支持解析该路线")
        } else { throw Failure("PROXY_TYPE", "当前系统代理类型暂不支持")
        }
        guard let host = proxy[kCFProxyHostNameKey] as? String, !host.isEmpty, host.utf8.count <= 253,
              host.range(of: "^[A-Za-z0-9.\\-:\\[\\]]+$", options: .regularExpression) != nil,
              let port = proxy[kCFProxyPortNumberKey] as? NSNumber,
              port.doubleValue == Double(port.intValue), (1...65535).contains(port.intValue) else {
            throw Failure("PROXY_ROUTE", "系统代理路线格式无效")
        }
        let authority = host.contains(":") && !host.hasPrefix("[") ? "[\(host)]" : host
        routes.append("\(prefix) \(authority):\(port.intValue)")
    }
    guard !routes.isEmpty else { throw Failure("PROXY_ROUTE", "系统未返回可确认的代理路线") }
    return routes.joined(separator: "; ")
}

@main
private enum Main {
    static func main() {
        do {
            guard CommandLine.arguments.count == 1 else { throw Failure("PROXY_INPUT", "系统代理查询参数无效") }
            var input = Data()
            while let part = try FileHandle.standardInput.read(upToCount: 8193 - input.count), !part.isEmpty {
                input.append(part)
                if input.count > 8192 { throw Failure("PROXY_INPUT", "系统代理查询输入过长") }
            }
            guard let value = try JSONSerialization.jsonObject(with: input) as? [String: Any],
                  Set(value.keys) == Set(["url"]), let url = value["url"] as? String else {
                throw Failure("PROXY_INPUT", "系统代理查询输入无效")
            }
            let output = try JSONSerialization.data(withJSONObject: ["route": try route(for: url)])
            FileHandle.standardOutput.write(output); FileHandle.standardOutput.write(Data([10]))
        } catch {
            let failure = error as? Failure ?? Failure("PROXY_INPUT", "系统代理查询输入无效")
            let output = try! JSONSerialization.data(withJSONObject: ["error": ["code": failure.code, "message": failure.message]])
            FileHandle.standardOutput.write(output); FileHandle.standardOutput.write(Data([10])); exit(1)
        }
    }
}
