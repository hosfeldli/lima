import CryptoKit
import Foundation
import Testing
@testable import LimaStorage

@Test func pinIsStoredOnlyAsASaltedSlowHash() throws {
    let record = try AppLockPIN.make("482916", rounds: 1_000)
    #expect(record.salt.count == 16 && record.hash.count == 32 && record.rounds == 1_000)
    let encoded = try JSONEncoder().encode(record)
    #expect(encoded.range(of: Data("482916".utf8)) == nil)
    // Same PIN, new salt: a different hash.
    let again = try AppLockPIN.make("482916", rounds: 1_000)
    #expect(again.hash != record.hash)
    #expect(AppLockPIN.defaultRounds >= 300_000)
}

@Test func pinVerifiesOnlyTheRightDigits() throws {
    let record = try AppLockPIN.make("0731", rounds: 1_000)
    #expect(AppLockPIN.verify("0731", against: record))
    #expect(!AppLockPIN.verify("0732", against: record))
    #expect(!AppLockPIN.verify("", against: record))
    #expect(!AppLockPIN.verify("07310", against: record))
    var damaged = record
    damaged.hash = Data(damaged.hash.prefix(16))
    #expect(!AppLockPIN.verify("0731", against: damaged))
}

@Test func pinMustBeFourToTwelveDigits() {
    #expect(AppLockPIN.isAcceptable("1234"))
    #expect(AppLockPIN.isAcceptable("123456789012"))
    #expect(!AppLockPIN.isAcceptable("123"))
    #expect(!AppLockPIN.isAcceptable("1234567890123"))
    #expect(!AppLockPIN.isAcceptable("12a4"))
    #expect(!AppLockPIN.isAcceptable("١٢٣٤"))
    #expect(throws: KeyProviderError.self) { try AppLockPIN.make("12") }
}

@Test func wrongPINsWaitLongerAfterFourFreeTries() {
    let start = Date(timeIntervalSince1970: 1_000_000)
    var lockout = PINLockout()
    for attempt in 1...4 {
        lockout.fail(now: start)
        #expect(lockout.wait(now: start) == 0, "attempt \(attempt) is free")
    }
    #expect(lockout.attemptsBeforeWait == 0)
    lockout.fail(now: start)
    #expect(lockout.wait(now: start) == 30)
    #expect(lockout.wait(now: start.addingTimeInterval(31)) == 0)
    lockout.fail(now: start)
    #expect(lockout.wait(now: start) == 60)
    for _ in 0..<10 { lockout.fail(now: start) }
    #expect(lockout.wait(now: start) == 3600)
    lockout.succeed()
    #expect(lockout == PINLockout())
    #expect(lockout.wait(now: start) == 0 && lockout.attemptsBeforeWait == 4)
}
