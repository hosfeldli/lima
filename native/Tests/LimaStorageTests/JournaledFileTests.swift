import Foundation
import Testing
@testable import LimaStorage

/// Atomic journalled writes: a write stopped at any point (as a kill there
/// would stop it) leaves, after recovery, the old file or the new one whole.

private func folder() throws -> URL {
    let url = URL(fileURLWithPath: NSTemporaryDirectory()).appendingPathComponent("lima-journal-\(UUID().uuidString)", isDirectory: true)
    try FileManager.default.createDirectory(at: url, withIntermediateDirectories: true)
    return url
}

private func leftovers(_ dir: URL) -> [String] {
    let fm = FileManager.default
    let temporary = ((try? fm.contentsOfDirectory(atPath: dir.path)) ?? []).filter { $0.hasSuffix(".tmp") }
    let intents = ((try? fm.contentsOfDirectory(atPath: dir.appendingPathComponent(".lima-journal").path)) ?? [])
    return temporary + intents
}

@Test func aJournalledWriteReplacesTheFileAndLeavesNothingBehind() throws {
    let dir = try folder()
    defer { try? FileManager.default.removeItem(at: dir) }
    let file = dir.appendingPathComponent("record")
    try JournaledFile.write(Data("first".utf8), to: file)
    try JournaledFile.write(Data("second".utf8), to: file)
    #expect(try Data(contentsOf: file) == Data("second".utf8))
    #expect(leftovers(dir).isEmpty)
    let mode = (try FileManager.default.attributesOfItem(atPath: file.path)[.posixPermissions] as? NSNumber)?.intValue
    #expect(mode == 0o600)
}

@Test(arguments: JournaledFile.Stage.allCases)
func aReplaceKilledAtAnyStageRecoversToOneWholeVersion(stage: JournaledFile.Stage) throws {
    let dir = try folder()
    defer { try? FileManager.default.removeItem(at: dir) }
    let file = dir.appendingPathComponent("record")
    let old = Data(repeating: 0x41, count: 70_000), new = Data(repeating: 0x42, count: 90_000)
    try JournaledFile.write(old, to: file)
    #expect(throws: JournaledFile.Crash(stage: stage)) { try JournaledFile.write(new, to: file, crashAfter: stage) }
    let recovery = JournaledFile.recover(folder: dir)
    let after = try Data(contentsOf: file)
    switch stage {
    case .intentWritten, .dataWritten:
        // The new bytes never all reached the disk: the old file stays.
        #expect(after == old)
    case .dataSynced, .renamed:
        // The new bytes were whole and synced: recovery finishes the write.
        #expect(after == new)
    }
    #expect(recovery.total >= 1)
    #expect(leftovers(dir).isEmpty, "recovery leaves no intent or temporary file")
}

@Test(arguments: JournaledFile.Stage.allCases)
func anAppendKilledAtAnyStageKeepsWholeRecordsOnly(stage: JournaledFile.Stage) throws {
    let dir = try folder()
    defer { try? FileManager.default.removeItem(at: dir) }
    let file = dir.appendingPathComponent("log")
    let first = Data(repeating: 1, count: 4096), second = Data(repeating: 2, count: 4096)
    try JournaledFile.append(first, to: file)
    #expect(throws: JournaledFile.Crash(stage: stage)) { try JournaledFile.append(second, to: file, crashAfter: stage) }
    JournaledFile.recover(folder: dir)
    let after = try Data(contentsOf: file)
    #expect(after == first || after == first + second, "never a torn record: \(after.count) bytes")
    if stage == .dataWritten || stage == .intentWritten { #expect(after == first) }
    if stage == .dataSynced { #expect(after == first + second) }
    #expect(leftovers(dir).isEmpty)
}

@Test func aDamagedTemporaryFileIsRolledBackNotRenamed() throws {
    let dir = try folder()
    defer { try? FileManager.default.removeItem(at: dir) }
    let file = dir.appendingPathComponent("record")
    try JournaledFile.write(Data("keep me".utf8), to: file)
    #expect(throws: JournaledFile.Crash.self) { try JournaledFile.write(Data(repeating: 7, count: 5000), to: file, crashAfter: .dataSynced) }
    // The disk flipped a byte in the temporary file before the crash.
    let temporary = try #require(try FileManager.default.contentsOfDirectory(at: dir, includingPropertiesForKeys: nil).first { $0.lastPathComponent.hasSuffix(".tmp") })
    var bytes = try Data(contentsOf: temporary)
    bytes[100] ^= 0xFF
    try bytes.write(to: temporary)
    let recovery = JournaledFile.recover(folder: dir)
    #expect(recovery.rolledBack == 1)
    #expect(try Data(contentsOf: file) == Data("keep me".utf8))
}

@Test func aTornIntentIsDiscarded() throws {
    let dir = try folder()
    defer { try? FileManager.default.removeItem(at: dir) }
    let journal = dir.appendingPathComponent(".lima-journal")
    try FileManager.default.createDirectory(at: journal, withIntermediateDirectories: true)
    try Data("{\"op\":\"repl".utf8).write(to: journal.appendingPathComponent("x.partial"))
    try Data("not json".utf8).write(to: journal.appendingPathComponent("y.intent"))
    try Data("stray".utf8).write(to: dir.appendingPathComponent(".record.123.tmp"))
    let recovery = JournaledFile.recover(folder: dir)
    #expect(recovery.strays == 2)
    #expect(leftovers(dir).isEmpty)
}

@Test func privateFilesAndSecretsWriteThroughTheJournal() throws {
    let dir = try folder()
    defer { try? FileManager.default.removeItem(at: dir) }
    let file = dir.appendingPathComponent("secret")
    try PrivateFile.write(Data("one".utf8), to: file)
    // A kill after the bytes were synced but before the rename...
    #expect(throws: JournaledFile.Crash.self) { try JournaledFile.write(Data("two".utf8), to: file, crashAfter: .dataSynced) }
    // ...is finished the next time the file is read.
    #expect(try PrivateFile.readIfPresent(file) == Data("two".utf8))
    #expect(leftovers(dir).isEmpty)
}

@Test func theStoreFinishesAnAttachmentWriteAKillInterrupted() async throws {
    let dir = try folder()
    defer { try? FileManager.default.removeItem(at: dir) }
    let keyFile = dir.appendingPathComponent("key")
    try Data((0..<32).map { _ in UInt8.random(in: 0...255) }).write(to: keyFile)
    let storeDir = dir.appendingPathComponent("store")
    do {
        let store = try EncryptedStore(directory: storeDir, keyProvider: FileKeyProvider(url: keyFile))
        try await store.put("hello", collection: "c", id: "a")
        _ = store
    }
    // An attachment file's write cut off after its bytes were synced.
    let cas = storeDir.appendingPathComponent("blobs").appendingPathComponent(EncryptedStore.casFolder)
    let target = cas.appendingPathComponent("abc")
    #expect(throws: JournaledFile.Crash.self) {
        try JournaledFile.write(Data("sealed".utf8), to: target, journal: storeDir.appendingPathComponent("blobs/.lima-journal"), crashAfter: .dataSynced)
    }
    let reopened = try EncryptedStore(directory: storeDir, keyProvider: FileKeyProvider(url: keyFile))
    #expect(await reopened.recovered.finished == 1)
    #expect(try Data(contentsOf: target) == Data("sealed".utf8))
    #expect(try await reopened.get(String.self, collection: "c", id: "a") == "hello")
}
