import CryptoKit
import Foundation
import Testing
@testable import LimaProtocol
@testable import LimaRuntime

/// A clock tests can move.
private final class TestClock: @unchecked Sendable {
    var now = Date(timeIntervalSince1970: 1_800_000_000)
}

@Test func theJournalKeepsOnlyTheLastThirtyMinutes() {
    let clock = TestClock()
    let journal = OperationsJournal(clock: { clock.now })
    journal.add("command", "old")
    clock.now += 20 * 60
    journal.add("command", "middle")
    clock.now += 11 * 60
    journal.add("command", "new")
    #expect(journal.snapshot().map(\.detail) == ["middle", "new"])
    // A browser time older than the window is never kept; a future one is now.
    journal.add("command", "stale", at: clock.now - 31 * 60)
    journal.add("command", "future", at: clock.now + 600)
    #expect(journal.snapshot().map(\.detail) == ["middle", "new", "future"])
    #expect(journal.snapshot().last?.at == clock.now)
}

@Test func theJournalIsCappedByEntriesAndBytes() {
    let clock = TestClock()
    let byCount = OperationsJournal(maxEntries: 5_000, clock: { clock.now })
    for index in 0..<5_200 { byCount.add("tab", "switched \(index)") }
    #expect(byCount.count == 5_000)
    #expect(byCount.snapshot().first?.detail == "switched 200")
    let byBytes = OperationsJournal(maxBytes: 10_000, clock: { clock.now })
    for _ in 0..<500 { byBytes.add("error", String(repeating: "x", count: 200)) }
    #expect(byBytes.byteCount <= 10_000)
    #expect(byBytes.count > 10 && byBytes.count < 500)
}

@Test func theJournalNeverTakesPrivateWindows() {
    let journal = OperationsJournal()
    journal.add("tab", "switched to a tab on secret.example", isPrivate: true)
    journal.add(fromBrowser: .object(["entries": .array([
        .object(["kind": .string("tab"), "detail": .string("opened a tab on private.example"), "private": .bool(true),
                 "at": .number(Date().timeIntervalSince1970 * 1000)]),
        .object(["kind": .string("tab"), "detail": .string("opened a tab on github.com"), "at": .number(Date().timeIntervalSince1970 * 1000)]),
    ])]))
    #expect(journal.snapshot().map(\.detail) == ["opened a tab on github.com"])
}

@Test func theJournalKeepsSiteNamesOnly() {
    let journal = OperationsJournal()
    journal.add("tab", "switched to https://me:pw@www.GitHub.com:443/anthropic/secret-repo?token=abc#top")
    journal.add("download", "from http://files.example.org/reports/q3.pdf finished")
    journal.add("error", "TypeError: x is null (resource://lima/LimaSidebar.sys.mjs:412) at file:///Users/ana/Desktop/plan.txt")
    journal.add("command", "sent to ana@example.com with key sk-ABCDEFGHIJKLMNOPQRSTUVWXYZ0123456789")
    let lines = journal.snapshot().map(\.detail)
    #expect(lines[0] == "switched to github.com")
    #expect(lines[1] == "from files.example.org finished")
    #expect(lines[2].contains("LimaSidebar.sys.mjs:412") && !lines[2].contains("ana") && !lines[2].contains("plan.txt"))
    #expect(!lines[3].contains("ana@example.com") && !lines[3].contains("ABCDEFGHIJKLMNOPQRSTUVWXYZ"))
    #expect(journal.lines().first?.contains("  tab  switched to github.com") == true)
}

@Test func theJournalRecordsFailedAndSlowRequestsByName() {
    let journal = OperationsJournal()
    journal.request("notes.get", origin: .browser, ms: 3, error: nil)
    journal.request("notes.update", origin: .browser, ms: 12, error: BridgeError(.badRequest, "Note “Ana's diary” is locked"))
    journal.request("search.query", origin: .browser, ms: 1500, error: nil)
    journal.request("updates.check", origin: .browser, ms: 80, error: nil)
    journal.request("mcp.tool", origin: .mcp, ms: 40, error: nil, app: "Claude")
    journal.request("diagnostics.ops", origin: .browser, ms: 2000, error: nil)
    let entries = journal.snapshot()
    #expect(entries.map(\.kind) == ["request", "slow", "update", "mcp"])
    #expect(entries[0].detail == "notes.update" && entries[0].outcome == "failed bad_request")
    #expect(!entries.contains { $0.detail.contains("diary") })
    #expect(entries[3].detail == "Claude: tool call" && entries[3].ms == 40)
}

@Test func aReportPreviewHasTheActivityAndRedactedParts() {
    let journal = OperationsJournal()
    journal.add("command", "open-settings", outcome: "ok", ms: 120)
    journal.add("tab", "switched to a tab on https://news.example.com/story/123")
    let folder = TestEnvironment.freshDirectory()
    defer { try? FileManager.default.removeItem(at: folder) }
    let sections = Support.reportSections(description: "It froze\nafter Clear All", replyTo: "me@example.com", includeLogs: false,
                                          updates: .object(["state": .string("idle")]),
                                          diagnostics: [Support.Check(name: "Signature", state: "ok", detail: "at \(NSHomeDirectory())/x")],
                                          operations: journal.lines(), hangs: HangWatchdog(folder: folder))
    #expect(sections.map(\.id) == ["summary", "system", "operations", "diagnostics"])
    #expect(sections[0].lines == ["It froze", "after Clear All", "Reply to: me@example.com"])
    #expect(sections[2].lines.count == 2 && sections[2].lines[1].hasSuffix("switched to a tab on news.example.com"))
    #expect(sections[2].lines[0].hasSuffix("open-settings (ok, 120 ms)"))
    #expect(sections[3].lines[0] == "[ok] Signature: at ~/x")
    let text = Support.text(sections)
    #expect(text.contains("— Lima's activity, last 30 minutes —") && !text.contains("/story/"))
}

@Test func reportsGoOnlyToLimasService() throws {
    #expect(try ReportUpload.url(environment: [:]).absoluteString == ReportUpload.endpoint)
    for good in ["https://reports.lima.liamhosfeld.com/v1/reports", "https://lima-report-intake-abc123-ue.a.run.app/v1/reports",
                 "http://127.0.0.1:8123/v1/reports", "http://localhost:9/v1/reports"] {
        #expect(throws: Never.self) { try ReportUpload.url(environment: ["LIMA_REPORT_ENDPOINT": good]) }
    }
    for bad in ["http://reports.lima.liamhosfeld.com/v1/reports", "https://evil.example/v1/reports", "https://reports.lima.liamhosfeld.com.evil.example/",
                "https://other-service.a.run.app/", "http://192.168.1.2/v1/reports", "https://u:p@reports.lima.liamhosfeld.com/v1/reports"] {
        #expect(throws: BridgeError.self) { try ReportUpload.url(environment: ["LIMA_REPORT_ENDPOINT": bad]) }
    }
}

@Test func theSentPayloadIsExactlyThePreview() throws {
    let sections = [Support.Section(id: "summary", title: "What happened", lines: ["It froze"]),
                    Support.Section(id: "operations", title: "Lima's activity, last 30 minutes", lines: ["12:00:01  tab  switched to a tab on github.com"])]
    let params: JSONValue = .object(["sections": try JSONValue.from(sections), "replyTo": .string("me@example.com")])
    let json = try ReportUpload.payload(params)
    let decoded = try JSONDecoder().decode(JSONValue.self, from: json)
    #expect(decoded["schema"] == .number(1))
    #expect(try JSONDecoder().decode([Support.Section].self, from: JSONEncoder().encode(decoded["sections"]!)) == sections)
    #expect(decoded["replyTo"] == .string("me@example.com"))
    #expect(decoded.objectValue?.keys.sorted() == ["replyTo", "schema", "sections"], "no install ID or anything else")
    #expect(throws: BridgeError.self) { try ReportUpload.payload(.object(["sections": try JSONValue.from(sections), "replyTo": .string("not an email")])) }
    #expect(throws: BridgeError.self) { try ReportUpload.payload(.object(["sections": .array([])])) }
}

@Test func aDiagnosticsBundleTravelsOnlyAsAZipYouChose() throws {
    let sections: JSONValue = try JSONValue.from([Support.Section(id: "summary", title: "What happened", lines: ["It broke"])])
    let zip = Data([0x50, 0x4B, 0x05, 0x06] + [UInt8](repeating: 0, count: 18)).base64EncodedString()
    let attachment: JSONValue = .object(["name": .string("lima-example.com-diagnostics-2026-12-10.zip"), "type": .string("application/zip"), "data": .string(zip)])
    let json = try ReportUpload.payload(.object(["sections": sections, "attachment": attachment]))
    let sent = try JSONDecoder().decode(JSONValue.self, from: json)
    #expect(sent["attachment"]?["data"] == .string(zip))
    #expect(sent.objectValue?.keys.sorted() == ["attachment", "schema", "sections"])
    for bad: JSONValue in [
        .object(["name": .string("../evil.zip"), "type": .string("application/zip"), "data": .string(zip)]),
        .object(["name": .string("bundle.zip"), "type": .string("text/html"), "data": .string(zip)]),
        .object(["name": .string("bundle.zip"), "type": .string("application/zip"), "data": .string(Data("<html>".utf8).base64EncodedString())]),
        .object(["name": .string("bundle.zip"), "type": .string("application/zip"), "data": .string(String(repeating: "A", count: 1_500_004))]),
    ] {
        #expect(throws: BridgeError.self) { try ReportUpload.payload(.object(["sections": sections, "attachment": bad])) }
    }
}

@Test func controlCharactersNeverLeaveInAReport() throws {
    let sections = [Support.Section(id: "summary", title: "What\u{1B}[2J happened", lines: ["a\tb", "\u{1B}]52;c;aGk=\u{07}copied", "x\u{9B}31my\u{202E}z\u{7F}"])]
    let json = try ReportUpload.payload(.object(["sections": try JSONValue.from(sections)]))
    let sent = try JSONDecoder().decode(JSONValue.self, from: json)
    let back = try JSONDecoder().decode([Support.Section].self, from: JSONEncoder().encode(sent["sections"]!))
    #expect(back[0].title == "What[2J happened")
    #expect(back[0].lines == ["a b", "]52;c;aGk=copied", "x31myz"])
    #expect(!String(decoding: json, as: UTF8.self).unicodeScalars.contains(where: ReportUpload.isControl))
}

@Test func reportsAreGzippedWithAProofOfWork() throws {
    let json = Data(String(repeating: "{\"line\":\"switched to a tab on github.com\"}", count: 200).utf8)
    let gz = try Gzip.compress(json)
    #expect(gz.count < json.count / 4 && gz.prefix(2) == Data([0x1f, 0x8b]))
    #expect(try Gzip.decompress(gz) == json)
    #expect(Gzip.crc32(Data("123456789".utf8)) == 0xCBF4_3926)
    let proof = ReportUpload.proof(for: gz, bits: 12)
    let parts = proof.split(separator: ".")
    #expect(parts.count == 2)
    let digest = SHA256.hash(data: gz).map { String(format: "%02x", $0) }.joined()
    let check = SHA256.hash(data: Data("lima-report-v1:\(parts[0]):\(digest):\(parts[1])".utf8))
    #expect(ReportUpload.leadingZeroBits(check, atLeast: 12))
}

@Test func aFreezeReportCarriesTheLastThirtyMinutes() throws {
    let folder = TestEnvironment.freshDirectory()
    defer { try? FileManager.default.removeItem(at: folder) }
    let watchdog = HangWatchdog(folder: folder)
    let journal = OperationsJournal()
    watchdog.journal = journal
    journal.add("command", "clear-all", outcome: "ok", ms: 30)
    let id = try #require(watchdog.saveEnded())
    let report = try #require(watchdog.read(id))
    #expect(report["state"] == .string("ended"))
    let operations = report["operations"]?.arrayValue ?? []
    #expect(operations.count == 1 && operations[0]["detail"] == .string("clear-all"))
}
