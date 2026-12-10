import Testing
@testable import LimaRuntime

struct NetworkInfoTests {
    @Test func onlyRoutableTunnelsCountAsAVPN() {
        let all = [NetworkInfo.Interface(name: "en0", address: "192.168.1.4"), NetworkInfo.Interface(name: "utun0", address: "fe80::1"),
                   NetworkInfo.Interface(name: "utun3", address: "10.8.0.2"), NetworkInfo.Interface(name: "ipsec0", address: "fd00::5"),
                   NetworkInfo.Interface(name: "lo0", address: "127.0.0.1")]
        #expect(NetworkInfo.vpnInterfaces(all).map(\.name) == ["utun3", "ipsec0"])
        #expect(!NetworkInfo.interfaces().isEmpty)
    }
}
