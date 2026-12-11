import CryptoKit
import Foundation
import LocalAuthentication
import Testing
@testable import LimaStorage

private let info = Data("lima-test-key-v1".utf8)
private func bytes(_ key: SymmetricKey) -> Data { key.withUnsafeBytes { Data($0) } }

@Test func withoutASecureEnclaveTheKeyIsKeptWithItsGateNoted() throws {
    let key = SymmetricKey(size: .bits256)
    let sealed = try EnclaveSeal.seal(key, info: info, gate: .biometry, enclave: false)
    #expect(sealed.plain == bytes(key) && !sealed.inEnclave && sealed.effectiveGate == .biometry)
    #expect(bytes(try EnclaveSeal.open(sealed, info: info)) == bytes(key))
    // Ungated keys write no gate, so older readers see the same file.
    #expect(try EnclaveSeal.seal(key, info: info, enclave: false).gate == nil)
}

@Test(.enabled(if: SecureEnclave.isAvailable)) func anUngatedEnclaveKeyOpensWithoutAskingAndOnlyForItsPurpose() throws {
    let key = SymmetricKey(size: .bits256)
    let sealed = try EnclaveSeal.seal(key, info: info)
    #expect(sealed.inEnclave && sealed.plain == nil && sealed.box != nil)
    // The file never holds the key.
    let file = try JSONEncoder().encode(sealed)
    #expect(file.range(of: bytes(key)) == nil)
    #expect(bytes(try EnclaveSeal.open(sealed, info: info)) == bytes(key))
    // Another purpose's info can't open it.
    #expect(throws: SealedKeyError.corrupt) { try EnclaveSeal.open(sealed, info: Data("other".utf8)) }
    // The card's split: the enclave's half, then the box.
    let wrapping = try EnclaveSeal.wrappingKey(handle: sealed.enclave!, peer: sealed.ephemeral!, info: info)
    #expect(bytes(try EnclaveSeal.open(sealed, info: info, wrapping: wrapping)) == bytes(key))
    #expect(throws: SealedKeyError.corrupt) { try EnclaveSeal.open(sealed, info: info, wrapping: SymmetricKey(size: .bits256)) }
}

@Test(.enabled(if: SecureEnclave.isAvailable)) func gatedKeysAreMadeWithoutAPromptAndRecordTheirGate() throws {
    // Making a Touch ID-only or presence key never asks; opening one does
    // (only Lima's card, with a person), so this checks only the seal.
    // A Mac without Touch ID (a build machine) can't make a Touch ID-only key.
    let touchID = LAContext().canEvaluatePolicy(.deviceOwnerAuthenticationWithBiometrics, error: nil)
    for gate in touchID ? [KeyGate.presence, .biometry] : [.presence] {
        let sealed = try EnclaveSeal.seal(SymmetricKey(size: .bits256), info: info, gate: gate)
        #expect(sealed.inEnclave && sealed.effectiveGate == gate)
    }
}

@Test func deviceKeyFilesFromBeforeGatesStillOpen() throws {
    // Lima 6.3's device-key file: no `gate` field.
    let key = SymmetricKey(size: .bits256)
    let old = #"{"v":1,"plain":"\#(bytes(key).base64EncodedString())"}"#
    let sealed = try JSONDecoder().decode(DeviceKeyProvider.Sealed.self, from: Data(old.utf8))
    #expect(sealed.effectiveGate == .none)
    #expect(bytes(try DeviceKeyProvider.open(sealed)) == bytes(key))
}
