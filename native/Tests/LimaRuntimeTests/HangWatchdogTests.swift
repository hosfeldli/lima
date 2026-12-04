import Darwin
import Foundation
import Testing
@testable import LimaProtocol
@testable import LimaRuntime

private final class Pings: @unchecked Sendable {
    private let lock = NSLock()
    private var count = 0
    func add() { lock.withLock { count += 1 } }
    var total: Int { lock.withLock { count } }
}

private func connection() -> ClientConnection {
    var fds: [Int32] = [0, 0]
    socketpair(AF_UNIX, SOCK_STREAM, 0, &fds)
    return ClientConnection(fd: fds[0])
}

@Test(.timeLimit(.minutes(1))) func aBrowserThatStopsAnsweringGetsAHangReportThatNamesNoPages() async throws {
    let folder = TestEnvironment.freshDirectory()
    defer { try? FileManager.default.removeItem(at: folder) }
    let watchdog = HangWatchdog(folder: folder, interval: 0.2, threshold: 1)
    let pings = Pings()
    watchdog.send = { _, data in
        #expect(data["seq"]?.doubleValue != nil)
        pings.add()
    }
    let client = connection()
    watchdog.note("command", "clear-all")
    watchdog.note("call", "notes.list")
    watchdog.watch(client)
    // Answering keeps it quiet. (Waits for conditions, not fixed times, so a
    // slow or busy machine only takes longer.)
    let started = Date()
    while pings.total < 3, Date().timeIntervalSince(started) < 20 {
        try await Task.sleep(for: .milliseconds(100))
        #expect(watchdog.answered(client) == nil)
    }
    #expect(pings.total >= 3)
    #expect(watchdog.list().isEmpty)

    // No answer for a second: one report, with versions and the last actions.
    let silent = Date()
    while watchdog.list().isEmpty, Date().timeIntervalSince(silent) < 20 {
        try await Task.sleep(for: .milliseconds(100))
    }
    let reports = watchdog.list()
    #expect(reports.count == 1)
    let report = try #require(reports.first)
    #expect(report["state"]?.stringValue == "frozen")
    #expect(report["lima"]?.stringValue == limaRuntimeVersion && report["macOS"]?.stringValue?.isEmpty == false)
    let names = report["lastActions"]?.arrayValue?.compactMap { $0["name"]?.stringValue } ?? []
    #expect(names == ["clear-all", "notes.list"])
    // Still frozen: no second report for the same hang.
    try await Task.sleep(for: .milliseconds(600))
    #expect(watchdog.list().count == 1)

    // It answers again: the report says it recovered, and the browser adds to it.
    let id = try #require(watchdog.answered(client))
    #expect(id == report["id"]?.stringValue)
    watchdog.update(id) { $0["browser"] = .object(["running": .array([.string("clear-all")])]) }
    let recovered = try #require(watchdog.list().first)
    #expect(recovered["state"]?.stringValue == "recovered" && (recovered["recoveredAfter"]?.doubleValue ?? 0) >= 1)
    #expect(recovered["browser"]?["running"] != nil)

    // Kept on this Mac only, readable by you alone.
    let file = folder.appendingPathComponent(id + ".json")
    let mode = (try FileManager.default.attributesOfItem(atPath: file.path)[.posixPermissions] as? NSNumber)?.intValue
    #expect(mode == 0o600)

    // No window, no timer.
    watchdog.unwatch(client)
    let before = pings.total
    try await Task.sleep(for: .milliseconds(600))
    #expect(pings.total == before)
    watchdog.delete(nil)
    #expect(watchdog.list().isEmpty)
    #expect(watchdog.read("../../etc/passwd") == nil)
}
