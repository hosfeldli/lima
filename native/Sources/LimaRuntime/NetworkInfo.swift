import Darwin
import Foundation
import LimaProtocol

/// What Check Connection asks the Mac: whether a VPN is on. macOS VPNs
/// (IKEv2, WireGuard, most company clients) add a `utun`, `ipsec` or `ppp`
/// interface with a routable address; the `utun` interfaces macOS keeps
/// for itself carry only link-local IPv6 addresses, so they don't count.
enum NetworkInfo {
    struct Interface: Codable, Equatable, Sendable {
        var name: String
        var address: String
    }

    static func tunnelLike(_ name: String) -> Bool {
        ["utun", "ipsec", "ppp", "tun", "tap", "wg"].contains { name.hasPrefix($0) }
    }

    /// A routable address: IPv4 other than link-local, or IPv6 outside fe80::/10.
    static func routable(_ address: String) -> Bool {
        if address.contains(":") { return !address.lowercased().hasPrefix("fe8") && !address.lowercased().hasPrefix("fe9")
            && !address.lowercased().hasPrefix("fea") && !address.lowercased().hasPrefix("feb") && address != "::1" }
        return !address.hasPrefix("169.254.") && !address.hasPrefix("127.")
    }

    static func vpnInterfaces(_ all: [Interface]) -> [Interface] {
        all.filter { tunnelLike($0.name) && routable($0.address) }
    }

    /// Every interface that's up, with its addresses.
    static func interfaces() -> [Interface] {
        var list: UnsafeMutablePointer<ifaddrs>?
        guard getifaddrs(&list) == 0, let first = list else { return [] }
        defer { freeifaddrs(first) }
        var out: [Interface] = []
        var node: UnsafeMutablePointer<ifaddrs>? = first
        while let entry = node {
            defer { node = entry.pointee.ifa_next }
            guard entry.pointee.ifa_flags & UInt32(IFF_UP) != 0, let address = entry.pointee.ifa_addr else { continue }
            let family = Int32(address.pointee.sa_family)
            guard family == AF_INET || family == AF_INET6 else { continue }
            var host = [CChar](repeating: 0, count: Int(NI_MAXHOST))
            let length = socklen_t(family == AF_INET ? MemoryLayout<sockaddr_in>.size : MemoryLayout<sockaddr_in6>.size)
            guard getnameinfo(address, length, &host, socklen_t(host.count), nil, 0, NI_NUMERICHOST) == 0 else { continue }
            let text = String(cString: host).split(separator: "%").first.map(String.init) ?? ""
            out.append(Interface(name: String(cString: entry.pointee.ifa_name), address: text))
        }
        return out
    }
}

extension Runtime {
    func registerNetworkInfo() {
        // Check Connection (the browser only): names of VPN interfaces, no addresses.
        register("network.vpn") { _, context in
            guard context.origin == .browser else { throw BridgeError(.notAuthorized, "only Lima's own Check Connection asks this") }
            let names = Array(Set(NetworkInfo.vpnInterfaces(NetworkInfo.interfaces()).map(\.name))).sorted()
            return .object(["detected": .bool(!names.isEmpty), "interfaces": .array(names.map { .string($0) })])
        }
    }
}
