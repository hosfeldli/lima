import CryptoKit
import Foundation
import LimaProtocol
import LimaStorage

/// Lima's own unlock card: a small rounded card centred over the Lima window
/// that asked, with Touch ID inside it (LocalAuthenticationEmbeddedUI's
/// `LAAuthenticationView`, so macOS shows no sheet of its own) and "Use PIN"
/// and "Use Mac Password" in the same card.
///
/// Gecko can't load AppKit code, so the card is drawn by Lima's helper app
/// (`lima-helper.app … unlock-card`), started by the runtime for each ask: a
/// non-activating panel that takes the keyboard for the password field while
/// Lima stays the active app, and gives it back when it closes. The runtime
/// sends the request on the helper's stdin and reads one JSON outcome from
/// its stdout. This file is the part that doesn't need AppKit: the request
/// and outcome, the card's wording, where it goes, and what each button and
/// Touch ID result does (`UnlockCardMachine`), so they're tested without a
/// window. The window itself is `LimaHost/UnlockCardPanel.swift`.
public enum UnlockCard {
    /// What the card is for: its title and line of detail.
    public enum Purpose: String, Codable, Sendable {
        case unlock, censor, settings, vault, note, sharing
    }

    /// The Lima window's frame as Gecko reports it: points, origin at the
    /// top left of the main display, y downwards (`screenX`, `screenY`,
    /// `outerWidth`, `outerHeight`).
    public struct Frame: Codable, Equatable, Sendable {
        public var x: Double
        public var y: Double
        public var width: Double
        public var height: Double
        public init(x: Double, y: Double, width: Double, height: Double) {
            self.x = x; self.y = y; self.width = width; self.height = height
        }
    }

    /// A gated Secure Enclave key to open once it's you: the card computes
    /// the enclave's half of the key agreement in its own process, with the
    /// same LAContext Touch ID just approved, and returns the wrapping key.
    public struct Agreement: Codable, Equatable, Sendable {
        public var handle: Data
        public var peer: Data
        public var info: Data
        public var gate: KeyGate
    }

    public struct Request: Codable, Equatable, Sendable {
        public var purpose: Purpose
        /// Overrides the purpose's line of detail (a vault's or note's name).
        public var detail: String?
        public var allowPIN: Bool
        public var frame: Frame?
        /// The browser's process, to hand the keyboard back to.
        public var pid: Int32?
        public var agreement: Agreement?

        public init(purpose: Purpose, detail: String? = nil, allowPIN: Bool = false, frame: Frame? = nil, pid: Int32? = nil, agreement: Agreement? = nil) {
            self.purpose = purpose; self.detail = detail; self.allowPIN = allowPIN
            self.frame = frame; self.pid = pid; self.agreement = agreement
        }
    }

    public enum Result: String, Codable, Sendable {
        /// It's you (Touch ID or the Mac's password).
        case authenticated
        /// You chose "Use PIN": the browser's PIN dots take over.
        case pin
        /// Closed, Escape, or two minutes without an answer.
        case cancelled
        /// No card on this build (no helper app) or no window server.
        case unavailable
    }

    public enum Method: String, Codable, Sendable { case touchid, password }

    public struct Outcome: Codable, Equatable, Sendable {
        public var result: Result
        public var method: Method?
        /// The wrapping key, when the request carried an agreement.
        public var key: Data?
        public var message: String?
        public init(result: Result, method: Method? = nil, key: Data? = nil, message: String? = nil) {
            self.result = result; self.method = method; self.key = key; self.message = message
        }
    }

    /// The card's title and line of detail.
    public static func wording(_ request: Request) -> (title: String, detail: String) {
        let (title, detail): (String, String) = switch request.purpose {
        case .unlock: ("Unlock Lima", "Touch ID to show your windows.")
        case .censor: ("Show what's hidden", "Touch ID to turn off Censor Mode.")
        case .settings: ("Confirm it's you", "Touch ID to change Lima's PIN.")
        case .vault: ("Unlock Vault", "Touch ID to open the vault's tabs.")
        case .note: ("Open Locked Note", "Touch ID to open the note.")
        case .sharing: ("Share with Your Macs", "Touch ID to share with your paired Macs.")
        }
        return (title, request.detail.map { $0.trimmingCharacters(in: .whitespacesAndNewlines) }.flatMap { $0.isEmpty ? nil : String($0.prefix(120)) } ?? detail)
    }

    /// How the card offers the Mac's password.
    public enum PasswordStyle: String, Codable, Sendable {
        /// A password field in the card, checked by Open Directory.
        case inCard
        /// A key only macOS may open after your password (a `presence`
        /// enclave key): the card hands over to macOS's password sheet, the
        /// one case where macOS's own prompt still appears.
        case system
        /// Touch ID only (a `biometry` enclave key).
        case none
    }

    public static func passwordStyle(_ request: Request) -> PasswordStyle {
        guard let agreement = request.agreement else { return .inCard }
        switch agreement.gate {
        case .none: return .inCard
        case .presence: return .system
        case .biometry: return .none
        }
    }

    /// The card's frame in AppKit coordinates (origin at the bottom left of
    /// the main display): centred over the window, a little above the
    /// middle, kept inside the visible part of the display the window is
    /// on. Without a window, the middle of the main display. `screens` are
    /// visible frames, the main display first, and `mainHeight` the main
    /// display's full height.
    public static func cardFrame(window: Frame?, card: CGSize, screens: [CGRect], mainHeight: Double) -> CGRect {
        guard let main = screens.first else { return CGRect(origin: .zero, size: card) }
        var centre = CGPoint(x: main.midX, y: main.midY)
        if let window, window.width > 0, window.height > 0 {
            // Gecko's y runs down from the top of the main display.
            centre = CGPoint(x: window.x + window.width / 2, y: mainHeight - (window.y + window.height / 2) + window.height * 0.06)
        }
        let screen = screens.first { $0.contains(centre) } ?? screens.min { distance($0, centre) < distance($1, centre) } ?? main
        var origin = CGPoint(x: centre.x - card.width / 2, y: centre.y - card.height / 2)
        origin.x = min(max(origin.x, screen.minX + 8), max(screen.minX + 8, screen.maxX - card.width - 8))
        origin.y = min(max(origin.y, screen.minY + 8), max(screen.minY + 8, screen.maxY - card.height - 8))
        return CGRect(origin: origin, size: card).integral
    }

    private static func distance(_ rect: CGRect, _ point: CGPoint) -> Double {
        let dx = max(rect.minX - point.x, 0, point.x - rect.maxX), dy = max(rect.minY - point.y, 0, point.y - rect.maxY)
        return dx * dx + dy * dy
    }

    /// The scale-and-fade, or nothing under Reduce Motion.
    public static func motion(reduceMotion: Bool) -> (duration: Double, fromScale: Double) {
        reduceMotion ? (0, 1) : (0.16, 0.94)
    }

    /// How long the card waits for an answer.
    public static let timeout: TimeInterval = 120
}

/// The card's behaviour, without the window: which way of unlocking shows,
/// which buttons, what a Touch ID result or a password check does, and how
/// it ends. The AppKit panel feeds it events and draws its state.
public struct UnlockCardMachine: Equatable, Sendable {
    public enum Mode: String, Sendable { case touchID, password }

    public enum TouchIDFailure: Equatable, Sendable {
        /// Pressed Cancel in the view, or the system cancelled.
        case cancelled
        /// Too many failed fingers: only the password opens Touch ID again.
        case lockedOut
        /// Touch ID isn't set up or the fingers changed (a biometry key).
        case unavailable
        /// The finger wasn't recognised.
        case notRecognised
    }

    public enum Event: Equatable, Sendable {
        case touchIDSucceeded
        case touchIDFailed(TouchIDFailure)
        case choosePassword
        case chooseTouchID
        /// Open Directory's answer for the password typed in the card.
        case passwordChecked(Bool)
        /// macOS's password sheet (`PasswordStyle.system`) answered.
        case systemPassword(Bool)
        case usePIN
        case cancel
        case timeout
    }

    public enum Choice: String, Sendable { case usePIN, usePassword, useTouchID, cancel }

    public static let passwordTries = 5

    public let biometrics: Bool
    public let allowPIN: Bool
    public let passwordStyle: UnlockCard.PasswordStyle
    public private(set) var mode: Mode
    public private(set) var message: String?
    public private(set) var passwordFailures = 0
    public private(set) var touchIDLocked = false
    public private(set) var outcome: UnlockCard.Outcome?

    public init(biometrics: Bool, allowPIN: Bool, passwordStyle: UnlockCard.PasswordStyle) {
        self.biometrics = biometrics
        self.allowPIN = allowPIN
        self.passwordStyle = passwordStyle
        mode = biometrics || passwordStyle != .inCard ? .touchID : .password
        if !biometrics && passwordStyle == .none {
            message = "Touch ID isn't available. Use another way."
        } else if !biometrics && passwordStyle == .system {
            message = "Use your Mac's password."
        }
    }

    public var finished: Bool { outcome != nil }
    /// The password field takes typing.
    public var passwordEnabled: Bool { mode == .password && passwordFailures < Self.passwordTries }

    /// The buttons under Touch ID or the password, in order.
    public var choices: [Choice] {
        var out: [Choice] = []
        if allowPIN { out.append(.usePIN) }
        switch mode {
        case .touchID where passwordStyle != .none: out.append(.usePassword)
        case .password where biometrics && !touchIDLocked: out.append(.useTouchID)
        default: break
        }
        out.append(.cancel)
        return out
    }

    public mutating func handle(_ event: Event) {
        guard outcome == nil else { return }
        switch event {
        case .touchIDSucceeded:
            outcome = .init(result: .authenticated, method: .touchid)
        case .touchIDFailed(let failure):
            switch failure {
            case .cancelled:
                outcome = .init(result: .cancelled)
            case .lockedOut:
                touchIDLocked = true
                message = "Touch ID is locked. Use your Mac's password."
                if passwordStyle == .inCard { mode = .password }
            case .unavailable:
                touchIDLocked = true
                message = "Touch ID isn't available. Use another way."
                if passwordStyle == .inCard { mode = .password }
            case .notRecognised:
                message = "Not recognised. Try again."
            }
        case .choosePassword:
            guard passwordStyle != .none else { return }
            message = nil
            if passwordStyle == .inCard { mode = .password }
        case .chooseTouchID:
            guard biometrics, !touchIDLocked else { return }
            message = nil
            mode = .touchID
        case .passwordChecked(let ok):
            guard mode == .password, passwordStyle == .inCard, passwordFailures < Self.passwordTries else { return }
            if ok {
                outcome = .init(result: .authenticated, method: .password)
            } else {
                passwordFailures += 1
                message = passwordFailures >= Self.passwordTries
                    ? (allowPIN ? "Too many tries. Use your PIN, or try again later." : "Too many tries. Try again later.")
                    : "That isn't your Mac's password."
            }
        case .systemPassword(let ok):
            guard passwordStyle == .system else { return }
            if ok { outcome = .init(result: .authenticated, method: .password) } else { message = nil }
        case .usePIN:
            guard allowPIN else { return }
            outcome = .init(result: .pin)
        case .cancel:
            outcome = .init(result: .cancelled)
        case .timeout:
            outcome = .init(result: .cancelled, message: "Lima stopped waiting.")
        }
    }
}

/// Runs the card: Lima's helper app draws it; tests and development
/// profiles can stand in for it.
public actor UnlockCardPresenter {
    public static let shared = UnlockCardPresenter()
    private var showing = false

    /// Test and development profiles only (they set `LIMA_KEY_FILE`): the
    /// text of `<data>/unlock-card-standin` ("authenticated", "password",
    /// "pin" or "cancelled") stands in for the card, and the request is
    /// written beside it. A real profile never reads it.
    static func standIn(data: URL?) -> URL? {
        guard ProcessInfo.processInfo.environment["LIMA_KEY_FILE"] != nil, let data else { return nil }
        let url = data.appendingPathComponent("unlock-card-standin")
        return FileManager.default.fileExists(atPath: url.path) ? url : nil
    }

    public func present(_ request: UnlockCard.Request, data: URL?) async -> UnlockCard.Outcome {
        if let file = Self.standIn(data: data) { return Self.standInOutcome(request, file: file) }
        // Test profiles never put a real card (or Touch ID) on the screen.
        if ProcessInfo.processInfo.environment["LIMA_KEY_FILE"] != nil {
            return .init(result: .cancelled, message: "Test profiles have no unlock card.")
        }
        // One card at a time: a second ask while one shows is cancelled.
        guard !showing else { return .init(result: .cancelled, message: "Lima is already asking.") }
        guard let helper = CodeTrust.helperExecutable else {
            return .init(result: .unavailable, message: "This build of Lima has no unlock card.")
        }
        showing = true
        defer { showing = false }
        return await Self.run(helper: helper, request: request)
    }

    static func standInOutcome(_ request: UnlockCard.Request, file: URL) -> UnlockCard.Outcome {
        var recorded = request
        recorded.agreement = recorded.agreement.map { UnlockCard.Agreement(handle: Data(), peer: Data(), info: $0.info, gate: $0.gate) }
        if let data = try? JSONEncoder().encode(recorded) {
            try? data.write(to: file.deletingLastPathComponent().appendingPathComponent("unlock-card-standin.request.json"))
        }
        let answer = (try? String(contentsOf: file, encoding: .utf8))?.trimmingCharacters(in: .whitespacesAndNewlines) ?? ""
        switch answer {
        case "authenticated", "touchid", "password":
            var key: Data?
            if let agreement = request.agreement {
                // Only ungated keys open without a person (tests seal that way).
                guard let wrapping = try? EnclaveSeal.wrappingKey(handle: agreement.handle, peer: agreement.peer, info: agreement.info) else {
                    return .init(result: .cancelled, message: "The stand-in can't open a gated key.")
                }
                key = wrapping.withUnsafeBytes { Data($0) }
            }
            return .init(result: .authenticated, method: answer == "password" ? .password : .touchid, key: key)
        case "pin": return .init(result: request.allowPIN ? .pin : .cancelled)
        case "unavailable": return .init(result: .unavailable)
        default: return .init(result: .cancelled)
        }
    }

    static func run(helper: String, request: UnlockCard.Request) async -> UnlockCard.Outcome {
        let process = Process()
        process.executableURL = URL(fileURLWithPath: helper)
        process.arguments = ["unlock-card"]
        let input = Pipe(), output = Pipe()
        process.standardInput = input
        process.standardOutput = output
        process.standardError = FileHandle.nullDevice
        do {
            try process.run()
            try input.fileHandleForWriting.write(contentsOf: JSONEncoder().encode(request))
            try input.fileHandleForWriting.close()
        } catch {
            return .init(result: .unavailable, message: "Lima couldn't show its unlock card.")
        }
        // The helper gives up after two minutes; this is a backstop.
        let watchdog = Task.detached {
            try? await Task.sleep(for: .seconds(UnlockCard.timeout + 15))
            if process.isRunning { process.terminate() }
        }
        let data = await Task.detached { output.fileHandleForReading.readDataToEndOfFile() }.value
        process.waitUntilExit()
        watchdog.cancel()
        let line = data.split(separator: UInt8(ascii: "\n")).last.map { Data($0) } ?? Data()
        return (try? JSONDecoder().decode(UnlockCard.Outcome.self, from: line))
            ?? .init(result: process.terminationStatus == 0 ? .cancelled : .unavailable)
    }
}

/// Secure Enclave keys opened through the card (locked notes, the vault).
struct CardPresence: PresenceAgreement {
    let data: URL?
    var purpose: UnlockCard.Purpose = .note
    var detail: String?
    var frame: UnlockCard.Frame?

    func wrappingKey(handle: Data, peer: Data, info: Data, gate: KeyGate, reason: String) async throws -> SymmetricKey {
        let request = UnlockCard.Request(purpose: purpose, detail: detail, frame: frame,
                                         agreement: .init(handle: handle, peer: peer, info: info, gate: gate))
        let outcome = await UnlockCardPresenter.shared.present(request, data: data)
        switch outcome.result {
        case .authenticated:
            guard let key = outcome.key, key.count == 32 else { throw SealedKeyError.cancelled }
            return SymmetricKey(data: key)
        case .unavailable:
            // No card in this build: macOS's own prompt.
            return try await LocalPresence().wrappingKey(handle: handle, peer: peer, info: info, gate: gate, reason: reason)
        case .pin, .cancelled:
            throw SealedKeyError.cancelled
        }
    }

    func confirm(reason: String) async throws {
        let outcome = await UnlockCardPresenter.shared.present(.init(purpose: purpose, detail: detail, frame: frame), data: data)
        switch outcome.result {
        case .authenticated: return
        case .unavailable: try await LocalPresence().confirm(reason: reason)
        case .pin, .cancelled: throw SealedKeyError.cancelled
        }
    }
}

extension Runtime {
    /// `security.auth.present`: shows the card for App Lock, Censor Mode and
    /// PIN settings. The runtime, not the browser, ran the check, so a
    /// confirmed owner also clears wrong-PIN waits here.
    func registerUnlockCard() {
        register("security.auth.present") { [unowned self] params, context in
            try Runtime.requireLocalSettings(context)
            let purpose = UnlockCard.Purpose(rawValue: params.optionalString("purpose") ?? "unlock") ?? .unlock
            guard purpose != .note, purpose != .vault else { throw BridgeError(.badRequest, "Use the note's or vault's own method.") }
            var frame: UnlockCard.Frame?
            if let value = params?["frame"], let decoded = try? value.decode(as: UnlockCard.Frame.self) { frame = decoded }
            let pid = params?["pid"]?.doubleValue.map { Int32(clamping: Int($0)) }
            let request = UnlockCard.Request(purpose: purpose, detail: params.optionalString("detail"),
                                             allowPIN: params.bool("allowPIN", default: false), frame: frame, pid: pid)
            let outcome = await UnlockCardPresenter.shared.present(request, data: paths.data)
            var fields: [String: JSONValue] = ["result": .string(outcome.result.rawValue)]
            switch outcome.result {
            case .authenticated:
                // The runtime ran the check, so the browser gets a one-time
                // grant for it (OwnerChecks) rather than being taken at its word.
                try await store.put(PINLockout(), collection: "settings", id: AppLock.lockoutID)
                fields["grant"] = .string(ownerChecks.grant(purpose))
                if purpose == .unlock { fields["resume"] = .string(await markUnlocked()) }
            case .unavailable:
                ownerChecks.cardUnavailable(purpose)
            case .pin, .cancelled:
                break
            }
            if let method = outcome.method { fields["method"] = .string(method.rawValue) }
            if let message = outcome.message { fields["message"] = .string(message) }
            return .object(fields)
        }
    }
}
