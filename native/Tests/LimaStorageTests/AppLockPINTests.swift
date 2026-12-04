import CryptoKit
import Foundation
import Testing
@testable import LimaStorage

@Test func pinIsStoredOnlyAsASaltedSlowHash() throws {
    let record = try AppLockPIN.make("4829", rounds: 1_000)
    #expect(record.salt.count == 16 && record.hash.count == 32 && record.rounds == 1_000)
    // Its length is kept (for the dots), never its digits.
    #expect(record.length == 4 && !record.needsNewPIN)
    let encoded = try JSONEncoder().encode(record)
    #expect(encoded.range(of: Data("4829".utf8)) == nil)
    // Same PIN, new salt: a different hash.
    let again = try AppLockPIN.make("4829", rounds: 1_000)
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

@Test func aNewPINMustBeExactlyFourDigits() {
    #expect(AppLockPIN.isAcceptable("1234"))
    #expect(AppLockPIN.isAcceptable("0000"))
    #expect(!AppLockPIN.isAcceptable("123"))
    #expect(!AppLockPIN.isAcceptable("12345"))
    #expect(!AppLockPIN.isAcceptable("123456789012"))
    #expect(!AppLockPIN.isAcceptable("12a4"))
    #expect(!AppLockPIN.isAcceptable("12 4"))
    #expect(!AppLockPIN.isAcceptable("١٢٣٤"))
    #expect(throws: KeyProviderError.self) { try AppLockPIN.make("12") }
    #expect(throws: KeyProviderError.self) { try AppLockPIN.make("123456") }
}

@Test func aPINFromBeforeFourDigitsStillVerifies() throws {
    // Saved by an earlier Lima: six digits, and no length on the record.
    let old = try AppLockPIN.seal("482916", rounds: 1_000, lockOnOpen: true, length: nil)
    #expect(old.length == nil && old.needsNewPIN)
    #expect(AppLockPIN.verify("482916", against: old))
    #expect(!AppLockPIN.verify("4829", against: old))
    // A record written before `length` existed still decodes.
    let json = #"{"v":1,"salt":"\#(old.salt.base64EncodedString())","rounds":1000,"hash":"\#(old.hash.base64EncodedString())"}"#
    let decoded = try JSONDecoder().decode(PINRecord.self, from: Data(json.utf8))
    #expect(decoded.length == nil && AppLockPIN.verify("482916", against: decoded))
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
