import Foundation
import Testing
@testable import LimaProtocol
@testable import LimaRuntime

private func automation(_ id: String = "a1", steps: [[String: JSONValue]], trigger: [String: JSONValue] = ["kind": .string("command")]) -> JSONValue {
    .object(["id": .string(id), "title": .string("Start my day"), "trigger": .object(trigger),
             "steps": .array(steps.map { .object($0) }), "createdAt": .number(0), "updatedAt": .number(0)])
}

@Test func automationsSaveListAndRecordRuns() async throws {
    let (runtime, dir) = try await openRuntime()
    defer { try? FileManager.default.removeItem(at: dir) }
    let saved = await call(runtime, "automation.save", ["automation": automation(steps: [
        ["id": .string("s1"), "type": .string("openURLs"), "urls": .array([.string("https://example.com/"), .string("https://example.org/")])],
        ["id": .string("s2"), "type": .string("cleanup")],
    ])])
    #expect(saved.error == nil)
    let list = await call(runtime, "automation.list")
    let all = try list.result!.decode(as: [Automation].self)
    #expect(all.map(\.title) == ["Start my day"])
    #expect(all[0].steps.map(\.type) == ["openURLs", "cleanup"])
    let run = await call(runtime, "automation.recordRun", ["id": .string("a1"), "run": .object([
        "at": .number(1), "ok": .bool(false), "stepsDone": .number(1), "failedStep": .number(2), "error": .string("No tabs to clean up."), "trigger": .string("command")])])
    #expect(run.error == nil)
    let fetched = try (await call(runtime, "automation.get", ["id": .string("a1")])).result!.decode(as: Automation.self)
    #expect(fetched.runs?.last?.failedStep == 2)
}

@Test func automationsRejectStepsThatArentPlainAndSafe() async throws {
    let (runtime, dir) = try await openRuntime()
    defer { try? FileManager.default.removeItem(at: dir) }
    for steps in [
        [["id": JSONValue.string("s"), "type": .string("click")]],
        [["id": .string("s"), "type": .string("openURLs"), "urls": .array([.string("javascript:alert(1)")])]],
        [["id": .string("s"), "type": .string("openURLs"), "urls": .array([.string("file:///etc/passwd")])]],
        [["id": .string("s"), "type": .string("mcpTool")]],
        [],
    ] {
        let response = await call(runtime, "automation.save", ["automation": automation(steps: steps)])
        #expect(response.error?.code == .badRequest, "\(steps)")
    }
    let late = await call(runtime, "automation.save", ["automation": automation(steps: [["id": .string("s"), "type": .string("cleanup")]],
                                                                               trigger: ["kind": .string("time"), "time": .number(2000)])])
    #expect(late.error?.code == .badRequest)
    // Apps never see or run automations.
    let app = await call(runtime, "automation.list", origin: .mcp)
    #expect(app.error?.code == .notAuthorized)
}

@Test func teachLimaRecordingsMigrateWhereAStepMapsDirectly() async throws {
    let (runtime, dir) = try await openRuntime()
    defer { try? FileManager.default.removeItem(at: dir) }
    let opens = RecordedAutomation(id: "r1", title: "Morning pages", site: "https://example.com", steps: [
        .init(id: "1", type: "open", label: "Open example.com", url: "https://example.com/"),
        .init(id: "2", type: "open", label: "Go to /news", url: "https://example.com/news"),
    ], schedule: .init(time: 540, days: [2, 3]), createdAt: 1, updatedAt: 2)
    let clicks = RecordedAutomation(id: "r2", title: "Order coffee", site: "https://shop.example", steps: [
        .init(id: "1", type: "open", label: "Open shop.example", url: "https://shop.example/"),
        .init(id: "2", type: "click", label: "Click Buy"),
    ], schedule: nil, createdAt: 3, updatedAt: 4)
    try await runtime.store.put(opens, collection: Runtime.recordingsCollection, id: "r1")
    try await runtime.store.put(clicks, collection: Runtime.recordingsCollection, id: "r2")

    let all = try (await call(runtime, "automation.list")).result!.decode(as: [Automation].self)
    let morning = try #require(all.first { $0.id == "r1" })
    #expect(morning.cantRun == nil)
    #expect(morning.steps.first?.urls == ["https://example.com/", "https://example.com/news"])
    #expect(morning.trigger == .init(kind: "time", time: 540, days: [2, 3]))
    let coffee = try #require(all.first { $0.id == "r2" })
    #expect(coffee.cantRun != nil)
    #expect(coffee.steps.isEmpty)
    #expect(coffee.recording?.contains("Click Buy") == true, "the recording stays viewable and exportable")
    // Migrated once: the recordings are gone, the automations stay.
    #expect(try await runtime.store.info(collection: Runtime.recordingsCollection).isEmpty)
    #expect(try (await call(runtime, "automation.list")).result!.decode(as: [Automation].self).count == 2)
}
