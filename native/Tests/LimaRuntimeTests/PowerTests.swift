import Foundation
import LimaProtocol
@testable import LimaRuntime
import Testing

// Battery and Low Power Mode for the sidebar, and the trackpad's taps.

@Test func batteryOrLowPowerModeMeansSaving() {
    #expect(PowerState.describe(source: "Battery Power", lowPower: false)
        == .object(["onBattery": .bool(true), "lowPower": .bool(false), "saving": .bool(true), "batteryPercent": .null]))
    #expect(PowerState.describe(source: "AC Power", lowPower: true)
        == .object(["onBattery": .bool(false), "lowPower": .bool(true), "saving": .bool(true), "batteryPercent": .null]))
    // A Mac mini has no power source to report: plugged in.
    #expect(PowerState.describe(source: nil, lowPower: false)
        == .object(["onBattery": .bool(false), "lowPower": .bool(false), "saving": .bool(false), "batteryPercent": .null]))
}

@Test func batteryChargeIsReportedAsAClampedPercentage() {
    #expect(PowerState.percent(current: 4200, max: 5000) == 84)
    #expect(PowerState.percent(current: 15, max: 100) == 15)
    #expect(PowerState.percent(current: 10, max: 0) == nil)
    #expect(PowerState.percent(current: nil, max: 100) == nil)
    #expect(PowerState.describe(source: "Battery Power", lowPower: false, batteryPercent: 18)
        == .object(["onBattery": .bool(true), "lowPower": .bool(false), "saving": .bool(true), "batteryPercent": .number(18)]))
    #expect(PowerState.describe(source: "AC Power", lowPower: false, batteryPercent: 140)
        == .object(["onBattery": .bool(false), "lowPower": .bool(false), "saving": .bool(false), "batteryPercent": .number(100)]))
}

@Test func onlyTheThreeNamedTapsAreAllowed() {
    #expect(PowerState.pattern("snap") != nil)
    #expect(PowerState.pattern("group") != nil)
    #expect(PowerState.pattern("split") != nil)
    #expect(PowerState.pattern("buzz") == nil)
}

@Test(.timeLimit(.minutes(1))) func powerAndHapticsAnswerOnlyTheBrowser() async throws {
    let (runtime, dir) = try await openRuntime()
    defer { try? FileManager.default.removeItem(at: dir) }
    let power = await call(runtime, "system.power")
    guard case .object(let state)? = power.result else { Issue.record("no power state: \(power)"); return }
    #expect(state["saving"] != nil && state["onBattery"] != nil && state["lowPower"] != nil)
    // A connected app can't read it or tap the trackpad.
    // (Refused before the handler, or answered with nothing.)
    let appPower = await call(runtime, "system.power", origin: .mcp)
    #expect(!appPower.ok || appPower.result == .null)
    let appTap = await call(runtime, "system.haptic", ["pattern": .string("snap")], origin: .mcp)
    #expect(!appTap.ok || appTap.result == .bool(false))
    #expect(await call(runtime, "system.haptic", ["pattern": .string("buzz")]).result == .bool(false))
}
