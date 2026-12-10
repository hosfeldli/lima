import Darwin
import Foundation
import LimaProtocol

/// One-time launch tokens for the lima-host subcommands only the runtime
/// may start (`apply-update`, `clipboard-shortcut`).
///
/// Checking that the parent is a signed lima-host isn't enough on its own:
/// the runtime also starts programs of other people's making (the stdio MCP
/// servers you add, MCPStdio.swift), and such a child can exec lima-host
/// and pass the parent check. So the runtime issues a token for each launch,
/// writes it to the child's standard input (never argv or the environment,
/// which other processes can read), and the child redeems it over the
/// runtime socket (`host.launch`) before it does anything. A token works
/// once, for one purpose, within a minute.
public final class LaunchTokens: @unchecked Sendable {
    public static let shared = LaunchTokens()

    public enum Purpose: String, Sendable {
        /// Install a newer build (`apply-update --keep-backup`).
        case update
        /// Put back an earlier build (Settings, or E2's automatic rollback).
        case rollback
        /// The global hotkeys helper.
        case hotkeys
    }

    private let lock = NSLock()
    private var issued: [String: (Purpose, Date)] = [:]
    private let lifetime: TimeInterval

    init(lifetime: TimeInterval = 60) { self.lifetime = lifetime }

    public func issue(_ purpose: Purpose, now: Date = Date()) -> String {
        var bytes = [UInt8](repeating: 0, count: 32)
        arc4random_buf(&bytes, bytes.count)
        let token = bytes.map { String(format: "%02x", $0) }.joined()
        lock.withLock {
            issued = issued.filter { $0.value.1 > now }
            issued[token] = (purpose, now.addingTimeInterval(lifetime))
        }
        return token
    }

    /// True once for a token issued for `purpose` that hasn't expired.
    public func redeem(_ token: String, purpose: Purpose, now: Date = Date()) -> Bool {
        lock.withLock {
            guard let (issuedFor, expiry) = issued.removeValue(forKey: token) else { return false }
            return issuedFor == purpose && expiry > now
        }
    }

    /// `host.launch`'s parameters: `{ token, purpose }`.
    func redeem(_ params: JSONValue?) -> Bool {
        guard let token = params?["token"]?.stringValue, let purpose = params?["purpose"]?.stringValue.flatMap(Purpose.init(rawValue:)) else { return false }
        return redeem(token, purpose: purpose)
    }

    /// Starts `process` with a new token for `purpose` on its standard input.
    func run(_ process: Process, purpose: Purpose) throws {
        let token = issue(purpose)
        let input = Pipe()
        process.standardInput = input
        let writer = input.fileHandleForWriting.fileDescriptor
        // A child that exits at once mustn't take the runtime with it (SIGPIPE).
        _ = fcntl(writer, F_SETNOSIGPIPE, 1)
        try process.run()
        let line = Array((token + "\n").utf8)
        _ = line.withUnsafeBytes { Darwin.write(writer, $0.baseAddress, $0.count) }
        try? input.fileHandleForWriting.close()
    }

    // MARK: The child's side

    /// In a subcommand only the runtime starts: the parent is a signed
    /// lima-host and the token on standard input is one it just issued for
    /// `purpose`. Reads standard input, so call it before anything else does.
    public static func verifyLaunch(_ purpose: Purpose, paths: RuntimePaths = .resolve()) -> Bool {
        guard CodeTrust.parentIsLimaHost(), let token = readToken(from: STDIN_FILENO) else { return false }
        return redeemWithRuntime(token, purpose: purpose, socket: paths.socket)
    }

    /// One line of at most 64 hex digits, waiting up to two seconds.
    static func readToken(from fd: Int32, timeout: Int32 = 2000) -> String? {
        var line = [UInt8]()
        var byte: UInt8 = 0
        while line.count <= 64 {
            var poller = pollfd(fd: fd, events: Int16(POLLIN), revents: 0)
            guard poll(&poller, 1, timeout) > 0 else { return nil }
            let count = read(fd, &byte, 1)
            if count < 0, errno == EINTR { continue }
            guard count == 1 else { break }
            if byte == UInt8(ascii: "\n") { break }
            line.append(byte)
        }
        let token = String(decoding: line, as: UTF8.self)
        guard token.count == 64, token.allSatisfy(\.isHexDigit) else { return nil }
        return token
    }

    static func redeemWithRuntime(_ token: String, purpose: Purpose, socket: String) -> Bool {
        guard let fd = SocketServer.connect(path: socket) else { return false }
        let client = RuntimeClient(fd: fd)
        defer { client.disconnect() }
        var interval = timeval(tv_sec: 5, tv_usec: 0)
        setsockopt(fd, SOL_SOCKET, SO_RCVTIMEO, &interval, socklen_t(MemoryLayout<timeval>.size))
        let answer = try? client.call("host.launch", params: .object(["token": .string(token), "purpose": .string(purpose.rawValue)]))
        return answer?["ok"]?.boolValue == true
    }
}
