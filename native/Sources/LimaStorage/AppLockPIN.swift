import CryptoKit
import Foundation
import Security

/// The PIN that opens Lima (Settings → Privacy & Security). Only a salted,
/// slow PBKDF2-SHA256 hash is kept, in the encrypted store; the PIN itself
/// is never written anywhere.
public struct PINRecord: Codable, Sendable, Equatable {
    public var v: Int
    public var salt: Data
    public var rounds: UInt32
    public var hash: Data
    /// Whether Lima asks for the PIN when it opens. A PIN set only for
    /// Censor Mode has `false`; records from before 6.1 have none, which
    /// means yes.
    public var lockOnOpen: Bool?

    public var locksOnOpen: Bool { lockOnOpen ?? true }
}

public enum AppLockPIN {
    /// About a quarter of a second on an Apple silicon Mac.
    public static let defaultRounds: UInt32 = 310_000

    /// 4 to 12 digits.
    public static func isAcceptable(_ pin: String) -> Bool {
        (4...12).contains(pin.count) && pin.allSatisfy { $0.isASCII && $0.isNumber }
    }

    public static func make(_ pin: String, rounds: UInt32 = defaultRounds, lockOnOpen: Bool = true) throws -> PINRecord {
        guard isAcceptable(pin) else { throw KeyProviderError.recovery("a PIN is 4 to 12 digits") }
        var salt = Data(count: 16)
        let status = salt.withUnsafeMutableBytes { SecRandomCopyBytes(kSecRandomDefault, 16, $0.baseAddress!) }
        guard status == errSecSuccess else { throw KeyProviderError.keychain(status) }
        return PINRecord(v: 1, salt: salt, rounds: rounds, hash: try derive(pin, salt: salt, rounds: rounds),
                         lockOnOpen: lockOnOpen ? nil : false)
    }

    /// Compares in constant time.
    public static func verify(_ pin: String, against record: PINRecord) -> Bool {
        guard record.v == 1, record.rounds >= 1, record.hash.count == 32,
              let candidate = try? derive(pin, salt: record.salt, rounds: record.rounds) else { return false }
        var difference: UInt8 = 0
        for (a, b) in zip(candidate, record.hash) { difference |= a ^ b }
        return difference == 0
    }

    static func derive(_ pin: String, salt: Data, rounds: UInt32) throws -> Data {
        try RecoveryKey.derive(passphrase: "lima-pin-v1:" + pin, salt: salt, rounds: rounds).withUnsafeBytes { Data($0) }
    }
}

/// Wrong-PIN rate limiting. Four tries are free; after that each wrong PIN
/// makes you wait longer: 30 seconds, 1, 5 and 15 minutes, then an hour.
/// Your Mac's password (or Touch ID) always unlocks Lima and clears this.
public struct PINLockout: Codable, Sendable, Equatable {
    public var failures = 0
    public var until: Date?

    public static let freeAttempts = 4
    static let waits: [TimeInterval] = [30, 60, 300, 900, 3600]

    public init(failures: Int = 0, until: Date? = nil) {
        self.failures = failures
        self.until = until
    }

    /// Seconds before another PIN can be tried.
    public func wait(now: Date = Date()) -> TimeInterval {
        guard let until else { return 0 }
        return max(0, until.timeIntervalSince(now))
    }

    /// Wrong PINs left before the first wait.
    public var attemptsBeforeWait: Int { max(0, Self.freeAttempts - failures) }

    public mutating func fail(now: Date = Date()) {
        failures += 1
        let step = failures - Self.freeAttempts
        until = step > 0 ? now.addingTimeInterval(Self.waits[min(step, Self.waits.count) - 1]) : nil
    }

    public mutating func succeed() {
        failures = 0
        until = nil
    }
}
