import Foundation
import Testing
@testable import LimaProtocol
@testable import LimaRuntime

private func watch(_ id: String = "w1", url: String = "https://example.com/item", interval: Int = 60,
                   condition: [String: JSONValue] = ["kind": .string("any")]) -> JSONValue {
    .object([
        "id": .string(id), "url": .string(url), "title": .string("Item"),
        "part": .object(["selector": .string("#price"), "label": .string("Price"), "tag": .string("span")]),
        "interval": .number(Double(interval)), "condition": .object(condition), "userContextId": .number(0), "container": .string(""),
        "createdAt": .number(0), "paused": .bool(false), "history": .array([]),
    ])
}

@Test(.timeLimit(.minutes(1))) func watchesAreCheckedKeptAndOnlyYoursToChange() async throws {
    let (runtime, dir) = try await openRuntime()
    defer { try? FileManager.default.removeItem(at: dir) }
    let saved = await call(runtime, "watches.put", ["watch": watch()])
    #expect(saved.ok, "\(String(describing: saved.error))")
    #expect((saved.result?["createdAt"]?.doubleValue ?? 0) > 0)
    // Not a web page, too often, a threshold without a number: refused.
    #expect(await call(runtime, "watches.put", ["watch": watch("w2", url: "file:///etc/hosts")]).error?.code == .badRequest)
    #expect(await call(runtime, "watches.put", ["watch": watch("w2", interval: 5)]).error?.code == .badRequest)
    #expect(await call(runtime, "watches.put", ["watch": watch("w2", condition: ["kind": .string("above"), "value": .string("lots")])]).error?.code == .badRequest)
    #expect(await call(runtime, "watches.put", ["watch": watch("w2", condition: ["kind": .string("above"), "value": .string("50")])]).ok)
    // Apps connected over MCP can't see or change them.
    #expect(await call(runtime, "watches.list", origin: .mcp).error?.code == .notAuthorized)
    #expect(await call(runtime, "watches.list").result?.arrayValue?.count == 2)
}

@Test(.timeLimit(.minutes(1))) func eachCheckIsKeptInTheWatchsHistory() async throws {
    let (runtime, dir) = try await openRuntime()
    defer { try? FileManager.default.removeItem(at: dir) }
    _ = await call(runtime, "watches.put", ["watch": watch()])
    for (index, value) in ["42", "42", "37"].enumerated() {
        let check: JSONValue = .object(["at": .number(Double(1000 + index)), "value": .string(value), "found": .bool(true),
                                        "changed": .bool(index == 2), "notified": .bool(index == 2), "summary": .string(index == 2 ? "42 → 37" : "")])
        #expect(await call(runtime, "watches.record", ["id": .string("w1"), "check": check]).ok)
    }
    // A check that found nothing keeps the last value.
    _ = await call(runtime, "watches.record", ["id": .string("w1"), "check": .object(["at": .number(2000), "found": .bool(false), "changed": .bool(false),
        "notified": .bool(false), "summary": .string(""), "skipped": .string("missing")])])
    let saved = try #require(await call(runtime, "watches.list").result?.arrayValue?.first)
    #expect(saved["history"]?.arrayValue?.count == 4)
    #expect(saved["lastValue"]?.stringValue == "37")
    #expect(saved["lastCheckedAt"]?.doubleValue == 2000)
    // The browser can't rewrite the history by saving the watch again.
    _ = await call(runtime, "watches.put", ["watch": watch()])
    #expect(await call(runtime, "watches.list").result?.arrayValue?.first?["history"]?.arrayValue?.count == 4)
    var many = try #require(try? saved.decode(as: PageWatch.self))
    for index in 0..<150 { many.record(.init(at: Double(index), value: "\(index)", found: true, changed: true, notified: false, summary: "", skipped: nil)) }
    #expect(many.history.count == PageWatch.maxHistory && many.lastValue == "149")
    #expect(await call(runtime, "watches.delete", ["id": .string("w1")]).ok)
    #expect(await call(runtime, "watches.list").result?.arrayValue?.isEmpty == true)
}

@Test func watchPowerSaysBatteryAndLowPower() {
    let power = WatchPower.describe()
    #expect(power["onBattery"]?.boolValue != nil && power["lowPower"]?.boolValue != nil)
}
