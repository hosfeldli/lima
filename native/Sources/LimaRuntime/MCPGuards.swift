import CryptoKit
import Foundation
import LimaProtocol

/// Guards around connected apps' tool calls, kept apart from the switch,
/// blocks and limits (MCPAccess):
///
/// - **Rate limits.** Each app gets a bucket of calls that refills over
///   time, with a smaller one for calls that change something, so a looping
///   agent slows down instead of flooding tabs or notes. A refused call says
///   when to try again.
/// - **Idempotency keys.** A call sent again with the same key (an agent
///   retrying after a lost reply) gets the first answer back instead of
///   acting twice. The same key with different arguments is an error.
/// - **A circuit breaker.** An app whose calls keep failing (bad arguments
///   in a loop, or hammering the rate limit) is paused: 30 s, doubling each
///   time up to 15 minutes. After the pause one call goes through; if it
///   works the app is back to normal. Refusals you chose don't count.
///
/// Everything here lives in memory and ends with the runtime.
actor MCPGuards {
    struct Limits: Sendable {
        /// Any call: a burst of `burst`, refilling `perMinute` a minute.
        var burst: Double = 120
        var perMinute: Double = 600
        /// Calls that change something.
        var writeBurst: Double = 40
        var writesPerMinute: Double = 120
        /// How long a keyed answer is kept.
        var replayFor: TimeInterval = 600
        /// Failures in a row that pause an app, and the first pause.
        var tripAfter = 12
        var firstPause: TimeInterval = 30
        var longestPause: TimeInterval = 900
    }

    private struct Breaker {
        var failures = 0
        var trips = 0
        var openUntil: Date?
        /// After a pause, one trial call decides.
        var trial = false
    }

    private struct Bucket {
        var tokens: Double
        var at: Date
    }

    private struct Replay {
        var fingerprint: String
        var result: JSONValue
        var at: Date
    }

    let limits: Limits
    private var buckets: [String: Bucket] = [:]
    private var replays: [String: Replay] = [:]
    private var breakers: [String: Breaker] = [:]

    init(limits: Limits = Limits()) { self.limits = limits }

    /// Takes one call from the app's buckets, or says how long to wait.
    func admit(_ connection: String, changes: Bool, now: Date = Date()) throws {
        var wanted = [("all:" + connection, limits.burst, limits.perMinute)]
        if changes { wanted.append(("write:" + connection, limits.writeBurst, limits.writesPerMinute)) }
        // Refill every bucket the call needs, and take from them only if
        // all of them have room.
        var wait = 0
        for (key, burst, perMinute) in wanted {
            var bucket = buckets[key] ?? Bucket(tokens: burst, at: now)
            bucket.tokens = min(burst, bucket.tokens + max(0, now.timeIntervalSince(bucket.at)) * perMinute / 60)
            bucket.at = now
            buckets[key] = bucket
            if bucket.tokens < 1 { wait = max(wait, Int(((1 - bucket.tokens) * 60 / perMinute).rounded(.up))) }
        }
        guard wait == 0 else {
            throw BridgeError(.badRequest, "Too many calls in a short time. Wait \(wait) s and try again, or do more in one call.")
        }
        for (key, _, _) in wanted { buckets[key]?.tokens -= 1 }
    }

    /// Refuses a call while the app's circuit is open.
    func check(_ connection: String, name: String, now: Date = Date()) throws {
        guard var breaker = breakers[connection], let until = breaker.openUntil else { return }
        if now < until {
            let wait = Int(until.timeIntervalSince(now).rounded(.up))
            throw BridgeError(.badRequest, "Lima paused calls from \(name) for \(wait) s because too many calls in a row failed. "
                + "Check the arguments against each tool's inputSchema, then try again after the pause.")
        }
        breaker.openUntil = nil
        breaker.trial = true
        breakers[connection] = breaker
    }

    /// Counts a call's outcome toward the app's circuit.
    func record(_ connection: String, ok: Bool, now: Date = Date()) {
        var breaker = breakers[connection] ?? Breaker()
        if ok {
            breaker = Breaker(trips: breaker.trial ? max(0, breaker.trips - 1) : breaker.trips)
        } else {
            breaker.failures += 1
            if breaker.trial || breaker.failures >= limits.tripAfter {
                let pause = min(limits.longestPause, limits.firstPause * pow(2, Double(breaker.trips)))
                breaker.openUntil = now.addingTimeInterval(pause)
                breaker.trips += 1
                breaker.failures = 0
                breaker.trial = false
            }
        }
        breakers[connection] = breaker
    }

    /// When an app's pause ends, if it's paused now.
    func pausedUntil(_ connection: String, now: Date = Date()) -> Date? {
        guard let until = breakers[connection]?.openUntil, until > now else { return nil }
        return until
    }

    /// A stable digest of a call's tool and arguments.
    static func fingerprint(_ tool: String, _ arguments: JSONValue?) -> String {
        let encoder = JSONEncoder()
        encoder.outputFormatting = [.sortedKeys]
        let data = (try? encoder.encode(JSONValue.object(["tool": .string(tool), "arguments": arguments ?? .null]))) ?? Data()
        return SHA256.hash(data: data).map { String(format: "%02x", $0) }.joined()
    }

    /// The earlier answer for this key, if the same call already ran.
    func replay(_ connection: String, key: String, fingerprint: String, now: Date = Date()) throws -> JSONValue? {
        prune(now)
        guard let earlier = replays[connection + "\u{0}" + key] else { return nil }
        guard earlier.fingerprint == fingerprint else {
            throw BridgeError(.badRequest, "This idempotency key was already used for a different call. Use a new key for a new call.")
        }
        return earlier.result
    }

    func remember(_ connection: String, key: String, fingerprint: String, result: JSONValue, now: Date = Date()) {
        prune(now)
        replays[connection + "\u{0}" + key] = Replay(fingerprint: fingerprint, result: result, at: now)
        // At most a few hundred answers are kept; the oldest go first.
        if replays.count > 500, let oldest = replays.min(by: { $0.value.at < $1.value.at })?.key { replays[oldest] = nil }
    }

    /// Forgets an app's state when its access is removed.
    func forget(_ connection: String) {
        buckets = buckets.filter { !$0.key.hasSuffix(":" + connection) }
        replays = replays.filter { !$0.key.hasPrefix(connection + "\u{0}") }
        breakers[connection] = nil
    }

    private func prune(_ now: Date) {
        replays = replays.filter { now.timeIntervalSince($0.value.at) < limits.replayFor }
    }
}
