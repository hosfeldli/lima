import CryptoKit
import Foundation
import Testing
import LimaRelay

/// A fixed code, and what every device must derive from it. The same values
/// are checked by the phone (phone/LimaPhoneTests/RelayTests.swift) and by
/// phone/scripts/relay_crypto.py, which plays a Mac in the end-to-end check.
let fixedCode = "7k2qm-8d4xr-ovnb3-hj5tc-wyp9g-a"

@Test func aFixedCodeDerivesTheSameIdsOnEveryDevice() throws {
    let credentials = try RelayCredentials(code: fixedCode)
    #expect(try RelayCode.normalize(fixedCode) == "7K2QM8D4XR0VNB3HJ5TCWYP9GA")
    #expect(credentials.group == "a04c6eabb6d2d8c181e5854e25686f64")
    #expect(credentials.channel("timers") == "4c1df05b9d70b84e")
    #expect(credentials.handle("phone-device-1") == "36a96cd7204357673f3c")
    #expect(credentials.bearer == "Bearer bC8gZ2-uKNWZUrMKJHy4Z2p0aWQKRlkX4ptZb9usByU")
}

@Test func aStateSealedElsewhereOpensWithTheLiveKey() throws {
    let credentials = try RelayCredentials(code: fixedCode)
    // Sealed by relay_crypto.py with nonce 00…0b.
    let sealed = Data(hex: "000102030405060708090a0b7fb8dd7db4b88ac73e5c55eac8a38d7a1b13a0d627c95abba0234dfd8796b634b0")
    #expect(RelayLive.open(sealed, credentials) == Data(#"{"hello":"phone"}"#.utf8))
    let other = try RelayCredentials(code: "B3QK2-1F5HB-2XTNK-KBZYZ-00GHQ-8")
    #expect(RelayLive.open(sealed, other) == nil)
    let again = try RelayLive.seal(Data("x".utf8), credentials)
    #expect(RelayLive.open(again, credentials) == Data("x".utf8))
}

@Test func aPairingRecordOpensOnlyWithItsOwnCode() throws {
    let credentials = try RelayCredentials(code: fixedCode)
    let record = try ChaChaPoly.seal(try JSONEncoder().encode(RelayPairing(made: 1)), using: credentials.pairingKey).combined
    #expect(RelayLive.pairingOpens(record, credentials))
    #expect(!RelayLive.pairingOpens(record, try RelayCredentials(code: "B3QK2-1F5HB-2XTNK-KBZYZ-00GHQ-8")))
    #expect(throws: RelayCode.Failure.badCode) { try RelayCode.normalize("12345") }
}

private extension Data {
    init(hex: String) {
        var bytes: [UInt8] = []
        var index = hex.startIndex
        while index < hex.endIndex {
            let next = hex.index(index, offsetBy: 2)
            bytes.append(UInt8(hex[index..<next], radix: 16)!)
            index = next
        }
        self.init(bytes)
    }
}
