import Foundation
import LimaProtocol

/// Cookbook recipe timers as they travel between your devices (the Macs and
/// iPhone in one pairing) on the relay's "timers" channel: one sealed state
/// per device, the latest only. The merge rule lives in the browser's
/// ui/timer-sync.sys.mjs (the phone runs the same file); this only holds a
/// state to the shape and sizes that module reads, so nothing else rides
/// along (bridge-v1.md, `sync.timers.publish`).
enum TimerSyncState {
    static let states: Set<String> = ["running", "paused", "done", "reset"]
    static let maxTimers = 60, maxRuns = 20
    static let maxMs = 3.0 * 24 * 3600 * 1000
    /// The most one device's sealed state may be.
    static let maxBytes = 64 * 1024

    /// "recipe-id/step/index", as `timerSyncId` makes it.
    static func validSid(_ sid: String) -> Bool {
        let parts = sid.split(separator: "/", omittingEmptySubsequences: false)
        guard parts.count == 3, validRecipe(String(parts[0])) else { return false }
        return (1...4).contains(parts[1].count) && parts[1].allSatisfy { $0.isASCII && $0.isNumber }
            && (1...3).contains(parts[2].count) && parts[2].allSatisfy { $0.isASCII && $0.isNumber }
    }

    static func validRecipe(_ id: String) -> Bool {
        (1...80).contains(id.count) && id.unicodeScalars.allSatisfy { $0.isASCII && (CharacterSet.alphanumerics.contains($0) || $0 == "_" || $0 == "-") }
    }

    private static func text(_ value: JSONValue?, _ limit: Int) -> JSONValue { .string(String((value?.stringValue ?? "").prefix(limit))) }

    private static func whole(_ value: JSONValue?, _ low: Double, _ high: Double) -> Double? {
        guard let number = value?.doubleValue, number.isFinite else { return nil }
        return min(high, max(low, number.rounded()))
    }

    /// The state to seal, or nil when there's nothing in it.
    static func clean(_ params: JSONValue?, name: String, now: Double) -> JSONValue? {
        var timers: [JSONValue] = []
        for raw in (params?["timers"]?.arrayValue ?? []).prefix(maxTimers * 4) where timers.count < maxTimers {
            guard let sid = raw["sid"]?.stringValue, validSid(sid), let state = raw["state"]?.stringValue, states.contains(state),
                  let rev = whole(raw["rev"], 1, 8.64e15) else { continue }
            let parts = sid.split(separator: "/")
            var out: [String: JSONValue] = ["sid": .string(sid), "cookbook": .string(String(parts[0])), "step": .number(Double(parts[1]) ?? 0),
                                            "index": .number(Double(parts[2]) ?? 0), "state": .string(state), "rev": .number(rev),
                                            "by": text(raw["by"], 40), "title": text(raw["title"], 120), "label": text(raw["label"], 120)]
            let duration = whole(raw["durationMs"], 1000, maxMs)
            if duration == nil && state != "reset" { continue }
            out["durationMs"] = .number(duration ?? 0)
            if state == "running" {
                guard let ends = whole(raw["endsAt"], 1, 8.64e15) else { continue }
                out["endsAt"] = .number(ends)
            } else if state == "paused" {
                out["remainingMs"] = .number(whole(raw["remainingMs"], 0, maxMs) ?? 0)
            }
            timers.append(.object(out))
        }
        var runs: [JSONValue] = []
        for raw in (params?["runs"]?.arrayValue ?? []).prefix(maxRuns * 4) where runs.count < maxRuns {
            guard let cookbook = raw["cookbook"]?.stringValue, validRecipe(cookbook), let rev = whole(raw["rev"], 1, 8.64e15) else { continue }
            let steps = whole(raw["steps"], 1, 200) ?? 1
            runs.append(.object(["cookbook": .string(cookbook), "rev": .number(rev), "by": text(raw["by"], 40), "stopped": .bool(raw["stopped"]?.boolValue == true),
                                 "steps": .number(steps), "step": .number(whole(raw["step"], 0, steps - 1) ?? 0),
                                 "startedAt": .number(whole(raw["startedAt"], 0, 8.64e15) ?? 0), "title": text(raw["title"], 120)]))
        }
        if timers.isEmpty && runs.isEmpty { return nil }
        return .object(["v": .number(1), "name": .string(String(name.prefix(80))), "at": .number(now.rounded()), "timers": .array(timers), "runs": .array(runs)])
    }
}
