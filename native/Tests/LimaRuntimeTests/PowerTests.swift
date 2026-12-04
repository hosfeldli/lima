import Foundation
import LimaProtocol
@testable import LimaRuntime
import Testing

// Battery and Low Power Mode for the sidebar, and the trackpad's taps.

@Test func batteryOrLowPowerModeMeansSaving() {
    #expect(PowerState.describe(source: "Battery Power", lowPower: false)
        == .object(["onBattery": .bool(true), "lowPower": .bool(false), "saving": .bool(true)]))
    #expect(PowerState.describe(source: "AC Power", lowPower: true)
        == .object(["onBattery": .bool(false), "lowPower": .bool(true), "saving": .bool(true)]))
    // A Mac mini has no power source to report: plugged in.
    #expect(PowerState.describe(source: nil, lowPower: false)
        == .object(["onBattery": .bool(false), "lowPower": .bool(false), "saving": .bool(false)]))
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
