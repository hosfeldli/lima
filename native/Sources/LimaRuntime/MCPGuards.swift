import CryptoKit
import Foundation
import LimaProtocol

/// Guards around connected apps' tool calls, kept apart from grants and
/// sign-off (MCPAccess):
///
/// - **Rate limits.** Each app gets a bucket of calls that refills over
///   time, with a smaller one for calls that change something, so a looping
///   agent slows down instead of flooding tabs or notes. A refused call says
///   when to try again.
/// - **Idempotency keys.** A call sent again with the same key (an agent
///   retrying after a lost reply) gets the first answer back instead of
///   acting twice. The same key with different arguments is an error.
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
    }

    private func prune(_ now: Date) {
        replays = replays.filter { now.timeIntervalSince($0.value.at) < limits.replayFor }
    }
}
