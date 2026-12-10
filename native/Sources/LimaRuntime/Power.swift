import AppKit
import Foundation
import IOKit.ps
import LimaProtocol

/// Power and touch, for the sidebar (browser only):
/// - `system.power` says whether the Mac runs on battery or in Low Power
///   Mode, so Lima can unload idle tabs sooner and pause page pictures. It's
///   read when the browser asks (on launch and when a window comes forward),
///   never polled.
/// - `system.haptic { pattern }` taps the Force Touch trackpad once when a
///   tab snaps into a folder, a group forms or a split view locks in. macOS
///   delivers it only while a finger is on the trackpad, and not at all when
///   "Force Click and haptic feedback" is off.
enum PowerState {
    /// What the browser gets: `{ onBattery, lowPower, saving, batteryPercent }`.
    /// `batteryPercent` is the internal battery's charge (0–100), or null on
    /// a Mac without one; LimaBackground waits for power and a charged battery.
    static func describe(source: String?, lowPower: Bool, batteryPercent: Int? = nil) -> JSONValue {
        let onBattery = source == kIOPSBatteryPowerValue
        return .object(["onBattery": .bool(onBattery), "lowPower": .bool(lowPower), "saving": .bool(onBattery || lowPower),
                        "batteryPercent": batteryPercent.map { .number(Double(Swift.max(0, Swift.min(100, $0)))) } ?? .null])
    }

    /// Charge as a percentage from IOKit's current and maximum capacity.
    static func percent(current: Int?, max: Int?) -> Int? {
        guard let current, let max, max > 0 else { return nil }
        return Int((Double(current) / Double(max) * 100).rounded())
    }

    /// The internal battery's charge, or nil without one.
    static func currentBatteryPercent() -> Int? {
        guard let info = IOPSCopyPowerSourcesInfo()?.takeRetainedValue(),
              let sources = IOPSCopyPowerSourcesList(info)?.takeRetainedValue() as? [CFTypeRef] else { return nil }
        for source in sources {
            guard let description = IOPSGetPowerSourceDescription(info, source)?.takeUnretainedValue() as? [String: Any],
                  description[kIOPSTypeKey] as? String == kIOPSInternalBatteryType else { continue }
            return percent(current: description[kIOPSCurrentCapacityKey] as? Int, max: description[kIOPSMaxCapacityKey] as? Int)
        }
        return nil
    }

    /// The source now powering the Mac ("AC Power", "Battery Power"), or nil on a Mac without one.
    static func currentSource() -> String? {
        guard let info = IOPSCopyPowerSourcesInfo()?.takeRetainedValue(),
              let type = IOPSGetProvidingPowerSourceType(info)?.takeUnretainedValue() else { return nil }
        return type as String
    }

    /// The three taps Lima uses, by name. Anything else is refused.
    static func pattern(_ name: String) -> NSHapticFeedbackManager.FeedbackPattern? {
        switch name {
        case "snap": return .alignment
        case "group": return .levelChange
        case "split": return .alignment
        default: return nil
        }
    }
}

extension Runtime {
    func registerPower() {
        register("system.power") { _, context in
            guard context.origin == .browser else { return .null }
            return PowerState.describe(source: PowerState.currentSource(), lowPower: ProcessInfo.processInfo.isLowPowerModeEnabled,
                                       batteryPercent: PowerState.currentBatteryPercent())
        }
        register("system.haptic") { params, context in
            guard context.origin == .browser, let name = params?["pattern"]?.stringValue,
                  let pattern = PowerState.pattern(name) else { return .bool(false) }
            await MainActor.run {
                NSHapticFeedbackManager.defaultPerformer.perform(pattern, performanceTime: .now)
            }
            return .bool(true)
        }
    }
}
