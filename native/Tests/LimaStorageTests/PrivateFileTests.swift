import CryptoKit
import Foundation
import Testing
@testable import LimaStorage

@Test func privateFilesAreWrittenOwnerOnly() throws {
    let dir = FileManager.default.temporaryDirectory.appendingPathComponent(UUID().uuidString)
    defer { try? FileManager.default.removeItem(at: dir) }
    let url = dir.appendingPathComponent("secret")
    #expect(try PrivateFile.readIfPresent(url) == nil)
    try PrivateFile.write(Data("one".utf8), to: url)
    try PrivateFile.write(Data("two".utf8), to: url)
    #expect(try PrivateFile.readIfPresent(url) == Data("two".utf8))
    #expect(try FileManager.default.attributesOfItem(atPath: url.path)[.posixPermissions] as? Int == 0o600)
    #expect(try FileManager.default.attributesOfItem(atPath: dir.path)[.posixPermissions] as? Int == 0o700)
    // No temporary files left behind.
    #expect(try FileManager.default.contentsOfDirectory(atPath: dir.path) == ["secret"])
}

@Test func unreadableDeviceKeyIsNeverReplacedWithANewOne() throws {
    let dir = FileManager.default.temporaryDirectory.appendingPathComponent(UUID().uuidString)
    defer { try? FileManager.default.removeItem(at: dir) }
    let url = dir.appendingPathComponent("device-key")
    let provider = DeviceKeyProvider(url: url, legacy: nil)
    _ = try provider.loadOrCreateKey()
    let original = try Data(contentsOf: url)
    // A read that fails for any reason but "missing" must not mint a key.
    chmod(url.path, 0o000)
    defer { chmod(url.path, 0o600) }
    #expect(throws: (any Error).self) { try provider.loadOrCreateKey() }
    chmod(url.path, 0o600)
    #expect(try Data(contentsOf: url) == original)
}
