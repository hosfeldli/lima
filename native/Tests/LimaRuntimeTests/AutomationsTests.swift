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

@Test func schedulesSitesAndComingBackAreTriggersWithPlainLimits() async throws {
    let (runtime, dir) = try await openRuntime()
    defer { try? FileManager.default.removeItem(at: dir) }
    let wait: [String: JSONValue] = ["id": .string("w"), "type": .string("wait"), "seconds": .number(5)]
    let saved = try (await call(runtime, "automation.save", ["automation": automation("i1", steps: [wait],
        trigger: ["kind": .string("interval"), "every": .number(30), "days": .array([.number(2), .number(9)]), "shortcut": .string("⌃⌥1")])]))
        .result!.decode(as: Automation.self)
    #expect(saved.trigger == .init(kind: "interval", days: [2], every: 30), "unknown days and stray fields are dropped")
    let site = try (await call(runtime, "automation.save", ["automation": automation("s1", steps: [wait],
        trigger: ["kind": .string("site"), "sites": .array([.string("https://www.Example.com/team/"), .string("example.com/team"), .string("docs.example.org")])])]))
        .result!.decode(as: Automation.self)
    #expect(site.trigger.sites == ["example.com/team", "docs.example.org"])
    #expect(site.trigger.auto == false, "a site trigger waits for its icon unless you choose otherwise")
    let once = await call(runtime, "automation.save", ["automation": automation("d1", steps: [wait],
        trigger: ["kind": .string("date"), "at": .number(1_800_000_000_000)])])
    #expect(once.error == nil)
    let back = await call(runtime, "automation.save", ["automation": automation("b1", steps: [wait], trigger: ["kind": .string("wake")])])
    #expect(back.error == nil)
    for trigger: [String: JSONValue] in [
        ["kind": .string("interval"), "every": .number(1)],
        ["kind": .string("interval"), "every": .number(2000)],
        ["kind": .string("date")],
        ["kind": .string("site"), "sites": .array([])],
        ["kind": .string("site"), "sites": .array([.string("javascript:alert(1)")])],
        ["kind": .string("whenever")],
    ] {
        let response = await call(runtime, "automation.save", ["automation": automation("x", steps: [wait], trigger: trigger)])
        #expect(response.error?.code == .badRequest, "\(trigger)")
    }
}

@Test func newStepsCheckTheirInputs() async throws {
    let (runtime, dir) = try await openRuntime()
    defer { try? FileManager.default.removeItem(at: dir) }
    let good = await call(runtime, "automation.save", ["automation": automation(steps: [
        ["id": .string("1"), "type": .string("saveTabs")],
        ["id": .string("2"), "type": .string("archiveFolder"), "folder": .string("Research")],
        ["id": .string("3"), "type": .string("notify"), "title": .string("Stand up and stretch")],
        ["id": .string("4"), "type": .string("wait"), "seconds": .number(10)],
        ["id": .string("5"), "type": .string("openToday")],
    ])])
    #expect(good.error == nil)
    for step: [String: JSONValue] in [
        ["id": .string("1"), "type": .string("archiveFolder")],
        ["id": .string("1"), "type": .string("notify"), "title": .string("  ")],
        ["id": .string("1"), "type": .string("wait"), "seconds": .number(0)],
        ["id": .string("1"), "type": .string("wait"), "seconds": .number(3600)],
    ] {
        let response = await call(runtime, "automation.save", ["automation": automation(steps: [step])])
        #expect(response.error?.code == .badRequest, "\(step)")
    }
}

@Test func conditionsAndCommandStepsAreKeptPlain() async throws {
    let (runtime, dir) = try await openRuntime()
    defer { try? FileManager.default.removeItem(at: dir) }
    var value = automation(steps: [["id": .string("1"), "type": .string("command"), "command": .string("today-note")],
                                   ["id": .string("2"), "type": .string("cleanup"), "command": .string("ignored")]])
    if case .object(var object) = value {
        object["conditions"] = .object(["days": .array([.number(2), .number(6), .number(9), .number(2)]), "folderHasTabs": .string("  Research ")])
        value = .object(object)
    }
    #expect(await call(runtime, "automation.save", ["automation": value]).error == nil)
    let saved = try (await call(runtime, "automation.get", ["id": .string("a1")])).result!.decode(as: Automation.self)
    #expect(saved.conditions == .init(days: [2, 6], folderHasTabs: "Research"))
    #expect(saved.steps[0].command == "today-note" && saved.steps[1].command == nil)
    let missing = await call(runtime, "automation.save", ["automation": automation(steps: [["id": .string("1"), "type": .string("command")]])])
    #expect(missing.error?.code == .badRequest)
}

@Test func shortcutsRunAnAutomationThroughTheBrowserByNameOrID() async throws {
    let (runtime, dir) = try await openRuntime()
    defer { try? FileManager.default.removeItem(at: dir) }
    _ = await call(runtime, "automation.save", ["automation": automation(steps: [["id": .string("1"), "type": .string("cleanup")]])])
    let asked = MCPServer.Locked<[String]>([])
    runtime.browserCalls.responder = { kind, payload in
        asked.value.append("\(kind):\(payload["id"]?.stringValue ?? ""):\(payload["trigger"]?.stringValue ?? "")")
        return .object(["ok": .bool(true), "steps": .array([])])
    }
    let byName = try await runtime.runAutomationFromShortcuts("start MY day")
    #expect(byName["ok"] == .bool(true))
    _ = try await runtime.runAutomationFromShortcuts("a1")
    #expect(asked.value == ["automation.run:a1:shortcuts", "automation.run:a1:shortcuts"])
    #expect(await runtime.automationsForShortcuts().map(\.title) == ["Start my day"])
    await #expect(throws: (any Error).self) { try await runtime.runAutomationFromShortcuts("Nothing like it") }
    var off = automation(steps: [["id": .string("1"), "type": .string("cleanup")]])
    if case .object(var object) = off { object["enabled"] = .bool(false); off = .object(object) }
    _ = await call(runtime, "automation.save", ["automation": off])
    await #expect(throws: (any Error).self) { try await runtime.runAutomationFromShortcuts("a1") }
}
