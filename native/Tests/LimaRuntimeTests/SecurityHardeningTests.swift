import Foundation
import Testing
@testable import LimaRuntime

@Test func recoveryKeysGoOnlyToDocumentsWithoutReplacingOne() throws {
    let documents = TestEnvironment.freshDirectory()
    defer { try? FileManager.default.removeItem(at: documents) }
    try FileManager.default.createDirectory(at: documents, withIntermediateDirectories: true)
    let first = Runtime.recoveryKeyDestination(documents: documents)
    #expect(first.lastPathComponent == "Lima Recovery Key.limakey")
    try Data().write(to: first)
    #expect(Runtime.recoveryKeyDestination(documents: documents).lastPathComponent == "Lima Recovery Key 2.limakey")
}

@Test func onlySnapshotFoldersCanBeRestored() {
    #expect(Snapshots.isSnapshotName("lima-2026-12-03T10-00-00"))
    #expect(Snapshots.isSnapshotName("lima-2026-12-03T10-00-00-before-restore"))
    #expect(!Snapshots.isSnapshotName("../store"))
    #expect(!Snapshots.isSnapshotName("lima-2026/../../x"))
}

@Test func runtimeDataIsClosedToOtherAccounts() throws {
    let dir = TestEnvironment.freshDirectory()
    defer { try? FileManager.default.removeItem(at: dir) }
    let nested = dir.appendingPathComponent("store")
    try FileManager.default.createDirectory(at: nested, withIntermediateDirectories: true, attributes: [.posixPermissions: 0o755])
    let file = nested.appendingPathComponent("lima.db")
    FileManager.default.createFile(atPath: file.path, contents: Data("x".utf8), attributes: [.posixPermissions: 0o644])
    RuntimePaths(data: dir, socket: "", lock: "").tightenPermissions()
    let mode = { (path: String) in (try? FileManager.default.attributesOfItem(atPath: path)[.posixPermissions] as? Int) ?? -1 }
    #expect(mode(dir.path) == 0o700 && mode(nested.path) == 0o700 && mode(file.path) == 0o600)
}
