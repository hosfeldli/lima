import Foundation
import Testing
@testable import LimaStorage

/// Real crashes: `lima-host journal-torture` writes generation after
/// generation and is killed with SIGKILL at a random moment, many times.
/// After each kill, recovery must leave one whole generation (replace) or
/// whole records only (append), and nothing behind.

private func runAndKill(_ host: URL, file: URL, mode: String, after microseconds: UInt32) throws {
    let process = Process()
    process.executableURL = host
    process.arguments = ["journal-torture", file.path, mode]
    let out = Pipe()
    process.standardOutput = out
    process.standardError = FileHandle.nullDevice
    try process.run()
    // Wait for the first whole write, then kill it somewhere in a later one.
    _ = out.fileHandleForReading.availableData
    usleep(microseconds)
    kill(process.processIdentifier, SIGKILL)
    process.waitUntilExit()
}

private func noLeftovers(_ dir: URL) -> Bool {
    let fm = FileManager.default
    let temporary = ((try? fm.contentsOfDirectory(atPath: dir.path)) ?? []).filter { $0.hasSuffix(".tmp") }
    let intents = (try? fm.contentsOfDirectory(atPath: dir.appendingPathComponent(".lima-journal").path)) ?? []
    return temporary.isEmpty && intents.isEmpty
}

@Test(.timeLimit(.minutes(3))) func aReplaceKilledMidWriteRecoversToOneWholeGeneration() throws {
    let host = try #require(limaHostExecutable(), "lima-host is built")
    let dir = URL(fileURLWithPath: NSTemporaryDirectory()).appendingPathComponent("lima-kill-\(UUID().uuidString)")
    try FileManager.default.createDirectory(at: dir, withIntermediateDirectories: true)
    defer { try? FileManager.default.removeItem(at: dir) }
    let file = dir.appendingPathComponent("record")
    var recovered = 0
    for round in 0..<12 {
        try runAndKill(host, file: file, mode: "replace", after: UInt32(3_000 + (round * 7_919) % 40_000))
        recovered += JournaledFile.recover(folder: dir).total
        let bytes = try Data(contentsOf: file)
        let value = try #require(bytes.first)
        #expect(bytes.allSatisfy { $0 == value }, "round \(round): the file mixes two generations")
        // Its length is one a generation of that value writes.
        let lengths = (0..<7).map { 200_000 + $0 * 37_000 }
        #expect(lengths.contains(bytes.count), "round \(round): \(bytes.count) bytes is a torn write")
        #expect(noLeftovers(dir))
    }
    // Most kills land mid-write, so recovery had something to do.
    #expect(recovered > 0)
}

@Test(.timeLimit(.minutes(3))) func anAppendKilledMidWriteKeepsWholeRecordsOnly() throws {
    let host = try #require(limaHostExecutable(), "lima-host is built")
    let dir = URL(fileURLWithPath: NSTemporaryDirectory()).appendingPathComponent("lima-kill-\(UUID().uuidString)")
    try FileManager.default.createDirectory(at: dir, withIntermediateDirectories: true)
    defer { try? FileManager.default.removeItem(at: dir) }
    let size = 48 * 1024
    for round in 0..<10 {
        let file = dir.appendingPathComponent("log-\(round)")
        try runAndKill(host, file: file, mode: "append", after: UInt32(2_000 + (round * 6_007) % 25_000))
        JournaledFile.recover(folder: dir)
        let bytes = try Data(contentsOf: file)
        #expect(bytes.count % size == 0, "round \(round): \(bytes.count) bytes ends inside a record")
        for start in stride(from: 0, to: bytes.count, by: size) {
            let record = bytes[start..<start + size]
            #expect(record.allSatisfy { $0 == record.first }, "round \(round): a record is torn")
        }
        #expect(noLeftovers(dir))
    }
}
