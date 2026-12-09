import CryptoKit
import Foundation
import Testing
@testable import LimaProtocol
@testable import LimaRuntime
@testable import LimaStorage

private func openRuntime(_ dir: URL) async throws -> Runtime {
    try await Runtime.open(paths: RuntimePaths(data: dir, socket: dir.appendingPathComponent("s").path, lock: dir.appendingPathComponent("l").path))
}

/// Stands in for the card (test profiles only) and returns what it was asked.
private func standIn(_ dir: URL, _ answer: String) throws {
    try FileManager.default.createDirectory(at: dir, withIntermediateDirectories: true)
    try Data(answer.utf8).write(to: dir.appendingPathComponent("unlock-card-standin"))
}

private func lastRequest(_ dir: URL) throws -> UnlockCard.Request {
    try JSONDecoder().decode(UnlockCard.Request.self, from: Data(contentsOf: dir.appendingPathComponent("unlock-card-standin.request.json")))
}

@Test func touchIDInTheCardUnlocksWithoutAnyOtherStep() {
    var card = UnlockCardMachine(biometrics: true, allowPIN: true, passwordStyle: .inCard)
    #expect(card.mode == .touchID)
    #expect(card.choices == [.usePIN, .usePassword, .cancel])
    card.handle(.touchIDFailed(.notRecognised))
    #expect(!card.finished && card.message == "Not recognised. Try again.")
    card.handle(.touchIDSucceeded)
    #expect(card.outcome == .init(result: .authenticated, method: .touchid))
    // Once finished, nothing changes it.
    card.handle(.cancel)
    #expect(card.outcome?.result == .authenticated)
}

@Test func theMacPasswordIsTypedInTheCardAndWrongTriesStopAtFive() {
    var card = UnlockCardMachine(biometrics: true, allowPIN: false, passwordStyle: .inCard)
    card.handle(.choosePassword)
    #expect(card.mode == .password && card.passwordEnabled)
    #expect(card.choices == [.useTouchID, .cancel])
    for _ in 0..<4 { card.handle(.passwordChecked(false)) }
    #expect(card.message == "That isn't your Mac's password." && card.passwordEnabled)
    card.handle(.passwordChecked(false))
    #expect(!card.passwordEnabled && card.message == "Too many tries. Try again later.")
    // A late "yes" after the field closed can't unlock.
    card.handle(.passwordChecked(true))
    #expect(!card.finished)
    card.handle(.chooseTouchID)
    card.handle(.touchIDSucceeded)
    #expect(card.outcome?.method == .touchid)
}

@Test func withoutTouchIDTheCardOpensOnThePassword() {
    let card = UnlockCardMachine(biometrics: false, allowPIN: true, passwordStyle: .inCard)
    #expect(card.mode == .password && card.choices == [.usePIN, .cancel])
}

@Test func touchIDLockoutMovesToThePasswordAndHidesTouchID() {
    var card = UnlockCardMachine(biometrics: true, allowPIN: true, passwordStyle: .inCard)
    card.handle(.touchIDFailed(.lockedOut))
    #expect(card.mode == .password && card.touchIDLocked && card.choices == [.usePIN, .cancel])
    card.handle(.chooseTouchID)
    #expect(card.mode == .password)
}

@Test func usePINHandsBackToThePageAndCancelEnds() {
    var pin = UnlockCardMachine(biometrics: true, allowPIN: true, passwordStyle: .inCard)
    pin.handle(.usePIN)
    #expect(pin.outcome?.result == .pin)
    var noPIN = UnlockCardMachine(biometrics: true, allowPIN: false, passwordStyle: .inCard)
    noPIN.handle(.usePIN)
    #expect(!noPIN.finished)
    noPIN.handle(.timeout)
    #expect(noPIN.outcome?.result == .cancelled)
    var cancelled = UnlockCardMachine(biometrics: true, allowPIN: false, passwordStyle: .inCard)
    cancelled.handle(.touchIDFailed(.cancelled))
    #expect(cancelled.outcome?.result == .cancelled)
}

@Test func gatedKeysChooseHowThePasswordIsOffered() {
    let key = UnlockCard.Agreement(handle: Data(), peer: Data(), info: Data(), gate: .biometry)
    #expect(UnlockCard.passwordStyle(.init(purpose: .unlock)) == .inCard)
    #expect(UnlockCard.passwordStyle(.init(purpose: .vault, agreement: key)) == .none)
    var presence = key
    presence.gate = .presence
    #expect(UnlockCard.passwordStyle(.init(purpose: .note, agreement: presence)) == .system)
    // A Touch ID-only key: no password button; the system sheet only on demand.
    let touchOnly = UnlockCardMachine(biometrics: true, allowPIN: false, passwordStyle: .none)
    #expect(touchOnly.choices == [.cancel])
    var system = UnlockCardMachine(biometrics: true, allowPIN: false, passwordStyle: .system)
    #expect(system.choices == [.usePassword, .cancel])
    system.handle(.choosePassword)
    #expect(system.mode == .touchID)
    system.handle(.systemPassword(true))
    #expect(system.outcome == .init(result: .authenticated, method: .password))
    // A Mac with a Secure Enclave but no Touch ID: the password, through macOS.
    let noTouch = UnlockCardMachine(biometrics: false, allowPIN: false, passwordStyle: .system)
    #expect(noTouch.choices == [.usePassword, .cancel] && noTouch.message == "Use your Mac's password.")
}

@Test func theCardSaysWhatItUnlocks() {
    #expect(UnlockCard.wording(.init(purpose: .unlock)).title == "Unlock Lima")
    #expect(UnlockCard.wording(.init(purpose: .censor)).title == "Show what's hidden")
    #expect(UnlockCard.wording(.init(purpose: .vault, detail: "  Touch ID to open Bank.  ")).detail == "Touch ID to open Bank.")
    #expect(UnlockCard.wording(.init(purpose: .settings, detail: " ")).detail == "Touch ID to change Lima's PIN.")
}

@Test func theCardIsCentredOverTheWindowThatAsked() {
    let main = CGRect(x: 0, y: 0, width: 1440, height: 875)
    let card = CGSize(width: 300, height: 240)
    // Gecko: 200 from the left, 100 down from the top of a 900-high display.
    let window = UnlockCard.Frame(x: 200, y: 100, width: 1000, height: 700)
    let frame = UnlockCard.cardFrame(window: window, card: card, screens: [main], mainHeight: 900)
    #expect(frame.midX == 700)
    // Centre in AppKit: 900 - (100 + 350) = 450, nudged up 6% of 700.
    #expect(abs(frame.midY - (450 + 42)) <= 1)
    // A window on a second display to the right keeps the card there.
    let side = CGRect(x: 1440, y: 0, width: 1920, height: 1055)
    let there = UnlockCard.cardFrame(window: .init(x: 1600, y: 50, width: 800, height: 600), card: card, screens: [main, side], mainHeight: 900)
    #expect(side.contains(there))
    // Half off the screen: kept inside it.
    let edge = UnlockCard.cardFrame(window: .init(x: -900, y: 100, width: 1000, height: 700), card: card, screens: [main], mainHeight: 900)
    #expect(edge.minX >= 8)
    // No window: the middle of the main display.
    #expect(UnlockCard.cardFrame(window: nil, card: card, screens: [main], mainHeight: 900).midX == 720)
}

@Test func reduceMotionShowsTheCardWithoutAnimation() {
    #expect(UnlockCard.motion(reduceMotion: true).duration == 0)
    let normal = UnlockCard.motion(reduceMotion: false)
    #expect(normal.duration > 0 && normal.duration <= 0.2 && normal.fromScale < 1)
}

@Test func theRequestAndOutcomeCrossThePipeIntact() throws {
    let request = UnlockCard.Request(purpose: .vault, detail: "x", allowPIN: true, frame: .init(x: 1, y: 2, width: 3, height: 4), pid: 42,
                                     agreement: .init(handle: Data([1, 2]), peer: Data([3]), info: Data("i".utf8), gate: .biometry))
    #expect(try JSONDecoder().decode(UnlockCard.Request.self, from: JSONEncoder().encode(request)) == request)
    let outcome = UnlockCard.Outcome(result: .authenticated, method: .password, key: Data(repeating: 7, count: 32))
    #expect(try JSONDecoder().decode(UnlockCard.Outcome.self, from: JSONEncoder().encode(outcome)) == outcome)
}

@Test(.timeLimit(.minutes(2))) func presentShowsTheCardOnlyForLimasOwnInterface() async throws {
    let dir = TestEnvironment.freshDirectory()
    defer { try? FileManager.default.removeItem(at: dir) }
    let runtime = try await openRuntime(dir)
    #expect(await call(runtime, "security.auth.present", ["purpose": .string("unlock")], origin: .mcp).error?.code == .notAuthorized)
    // Test profiles never show a real card, nor macOS's sheet.
    #expect(await call(runtime, "security.auth.present", ["purpose": .string("censor")]).result?["result"]?.stringValue == "cancelled")
    // Notes and the vault open keys through their own methods.
    #expect(await call(runtime, "security.auth.present", ["purpose": .string("vault")]).error?.code == .badRequest)

    // With the card standing in: a yes unlocks Lima and clears wrong-PIN waits.
    #expect(await call(runtime, "security.lock.setPIN", ["pin": .string("2468")]).ok)
    _ = await call(runtime, "security.lock.lock")
    for _ in 0..<5 { _ = await call(runtime, "security.lock.verify", ["pin": .string("0000")]) }
    try standIn(dir, "authenticated")
    let frame: JSONValue = .object(["x": .number(10), "y": .number(20), "width": .number(800), "height": .number(600)])
    let yes = await call(runtime, "security.auth.present", ["purpose": .string("unlock"), "allowPIN": .bool(true), "frame": frame, "pid": .number(99)])
    #expect(yes.result?["result"]?.stringValue == "authenticated" && yes.result?["method"]?.stringValue == "touchid")
    let status = await call(runtime, "security.lock.status")
    #expect(status.result?["locked"]?.boolValue == false && status.result?["wait"]?.doubleValue == 0)
    let asked = try lastRequest(dir)
    #expect(asked.purpose == .unlock && asked.allowPIN && asked.frame == .init(x: 10, y: 20, width: 800, height: 600) && asked.pid == 99)

    // "Use PIN" and cancelling leave Lima locked.
    _ = await call(runtime, "security.lock.lock")
    try standIn(dir, "pin")
    #expect(await call(runtime, "security.auth.present", ["purpose": .string("unlock"), "allowPIN": .bool(true)]).result?["result"]?.stringValue == "pin")
    try standIn(dir, "cancelled")
    #expect(await call(runtime, "security.auth.present", ["purpose": .string("unlock")]).result?["result"]?.stringValue == "cancelled")
    #expect(await call(runtime, "security.lock.status").result?["locked"]?.boolValue == true)
}
