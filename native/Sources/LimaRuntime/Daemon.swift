import AppKit
import Darwin
import Foundation
import LimaAuthorization
import LimaProtocol

/// The long-lived runtime process.
public enum Daemon {
    public static func run(paths: RuntimePaths = .resolve()) async -> Never {
        try? FileManager.default.createDirectory(at: paths.data, withIntermediateDirectories: true, attributes: [.posixPermissions: 0o700])
        guard RuntimeLock.acquire(at: paths.lock) != nil else {
            // Another runtime owns the socket. Exit 0 so launchd's
            // KeepAlive(SuccessfulExit=false) doesn't restart-loop.
            FileHandle.standardError.write(Data("lima-host: runtime already running\n".utf8))
            exit(0)
        }
        signal(SIGPIPE, SIG_IGN)
        // Diagnostics for tests: say who ended the runtime, and how.
        if ProcessInfo.processInfo.environment["LIMA_TRACE_EXIT"] != nil {
            atexit {
                let stack = Thread.callStackSymbols.prefix(14).joined(separator: "\n")
                FileHandle.standardError.write(Data("lima-host: exiting from\n\(stack)\n".utf8))
            }
            for sig in [SIGTERM, SIGINT, SIGHUP, SIGABRT, SIGSEGV, SIGBUS, SIGILL, SIGTRAP] {
                signal(sig) { number in
                    let line = "lima-host: signal \(number)\n"
                    _ = line.withCString { write(2, $0, strlen($0)) }
                    signal(number, SIG_DFL)
                    raise(number)
                }
            }
        }

        let runtime: Runtime
        do {
            runtime = try await Runtime.open(paths: paths)
        } catch {
            FileHandle.standardError.write(Data("lima-host: cannot open runtime: \(error)\n".utf8))
            exit(1)
        }
        LegacyBackgroundAgent.retire()

        // The runtime lives while something uses it: a Lima window's relay or
        // an MCP session. Shortly after the last connection closes it stops,
        // after a pause that lets an update's relaunch reconnect.
        let keep = ProcessInfo.processInfo.environment["LIMA_KEEP_DAEMON"] != nil
        let grace = ProcessInfo.processInfo.environment["LIMA_IDLE_EXIT_SECONDS"].flatMap(Double.init) ?? 10
        let usage = RuntimeUsage()
        @Sendable func stopWhenUnused(after delay: Double) {
            guard !keep else { return }
            let generation = usage.generation
            DispatchQueue.global().asyncAfter(deadline: .now() + delay) {
                guard usage.isIdle(since: generation) else { return }
                FileHandle.standardError.write(Data("lima-host: nothing uses the runtime; stopping\n".utf8))
                exit(0)
            }
        }
        // Daily backup: checked when a Lima window connects and when the Mac
        // wakes, never on a timer.
        @Sendable func backUpIfDue() {
            Task {
                do {
                    if try await Snapshots.take(store: runtime.store, data: paths.data) != nil { runtime.journal.add("backup", "daily backup taken") }
                } catch { runtime.journal.add("backup", "daily backup", outcome: "failed") }
            }
        }

        let origins = OriginTable()
        runtime.register("host.identify") { [unowned runtime] params, context in
            guard let client = context.client else { return .null }
            guard params?["workspaceToken"] == nil else {
                throw BridgeError(.notAuthorized, "Workspace authentication has been retired.")
            }
            // Apple Shortcuts run Lima's actions through Lima's own helper
            // app, which macOS starts; everyone else is an MCP client.
            let claimed = params.optionalString("origin")
            let requested: ActionOrigin = claimed == "browser" ? .browser : claimed == "shortcuts" ? .shortcuts : .mcp
            if !OriginRules.allows(requested, peerIsLimaHost: requested != .mcp && client.peerIsLimaHost,
                                   peerIsLimaHelper: requested == .shortcuts && client.peerIsLimaHelper) {
                throw BridgeError(.notAuthorized, "The \(requested.rawValue) origin is reserved for Lima itself.")
            }
            var session = params.optionalString("session").flatMap { $0.range(of: #"^[0-9A-Fa-f-]{36}$"#, options: .regularExpression) != nil ? $0 : nil }
            var name: String?
            if requested == .mcp {
                try await runtime.requireExternalMCP()
                // Each MCP session belongs to one app, named by its client.
                // A raw socket without a session gets one of its own.
                session = session ?? UUID().uuidString
                // The program that started this lima-host, shown under
                // Advanced (MCPCaller). Only a verified lima-host's parent
                // counts; a raw socket is unknown.
                let peer = client.peerPID
                let viaHost = peer != nil && client.peerIsLimaHost
                name = try await runtime.mcpAccess.attach(client, session: session!, name: params.optionalString("client"), peer: peer,
                    caller: { viaHost ? peer.flatMap { MCPCaller.identify(peer: $0, inspector: SystemProcessInspector()) } : nil }).name
            }
            origins.set(client, requested, session: session)
            if requested == .browser {
                runtime.connect(client)
                runtime.hangWatch.watch(client)
                runtime.journal.add("window", "Lima's browser connected to the runtime")
                backUpIfDue()
            } else { runtime.disconnect(client) }
            return .object(["origin": .string(requested.rawValue), "connection": name.map(JSONValue.string) ?? .null])
        }
        let server = SocketServer(path: paths.socket,
            onConnect: { _ in usage.opened() },
            onDisconnect: { client in
                if runtime.disconnect(client) {
                    runtime.journal.add("window", "Lima's browser disconnected from the runtime")
                    // The last window closed: lock again if a PIN is set.
                    if !runtime.hasBrowserClients { Task { await runtime.relockIfPINSet(endSession: true) } }
                }
                origins.remove(client)
                runtime.hangWatch.unwatch(client)
                Task { await runtime.mcpAccess.detach(client) }
                if usage.closed() { stopWhenUnused(after: grace) }
            },
            handler: { client, payload in
                guard let request = try? JSONDecoder().decode(BridgeRequest.self, from: payload) else {
                    if let data = try? JSONEncoder().encode(BridgeResponse.failure(id: "", BridgeError(.badRequest, "malformed request"))) { client.send(data) }
                    return
                }
                Task {
                    let (origin, session) = origins.binding(client)
                    // The last things the browser asked for, for hang reports (names only).
                    if origin == .browser, !request.method.hasPrefix("diagnostics.") { runtime.hangWatch.note("call", request.method) }
                    let response: BridgeResponse
                    do {
                        // A subcommand the runtime started proves it (LaunchTokens).
                        if request.method == "host.launch" {
                            let ok = client.peerIsLimaHost && LaunchTokens.shared.redeem(request.params)
                            let purpose = request.params?["purpose"]?.stringValue.flatMap(LaunchTokens.Purpose.init(rawValue:))?.rawValue ?? "unknown"
                            runtime.journal.add("launch", "lima-host \(purpose)", outcome: ok ? "started" : "refused")
                            if let data = try? JSONEncoder().encode(BridgeResponse.success(id: request.id, .object(["ok": .bool(ok)]))) { client.send(data) }
                            return
                        }
                        if origin == .mcp, request.method != "host.hello", request.method != "host.identify" {
                            try await runtime.requireExternalMCP()
                            guard Runtime.mcpEntryMethods.contains(request.method) else {
                                throw MCPHardDenial.forMethod(request.method)?.error
                                    ?? BridgeError(.notAuthorized, "Apps connected to Lima can use only Lima's MCP tools.")
                            }
                        }
                        response = await runtime.handle(request, context: CallContext(client: client, origin: origin, session: session))
                    } catch let error as BridgeError {
                        response = .failure(id: request.id, error)
                    } catch {
                        response = .failure(id: request.id, BridgeError(.notAuthorized, "Could not verify external MCP access."))
                    }
                    if let data = try? JSONEncoder().encode(response) { client.send(data) }
                }
            })
        do {
            try server.start()
        } catch {
            FileHandle.standardError.write(Data("lima-host: cannot listen on \(paths.socket): \(error)\n".utf8))
            exit(1)
        }
        // Apple Shortcuts finds Lima's actions in the helper app; make
        // sure macOS knows it (a no-op once registered).
        let helper = URL(fileURLWithPath: CodeTrust.helperBundle)
        if FileManager.default.fileExists(atPath: helper.appendingPathComponent("Contents/Resources/Metadata.appintents").path) {
            LSRegisterURL(helper as CFURL, false)
        }
        // A runtime started for a client that never connected stops too.
        stopWhenUnused(after: max(grace, 60))

        await MainActor.run {
            runtime.nowPlaying = NowPlayingMonitor { [weak runtime] item, _ in
                runtime?.broadcast("media.nowPlaying", (try? JSONValue.from(item)) ?? .null)
            }
        }
        let wake = NSWorkspace.shared.notificationCenter.addObserver(forName: NSWorkspace.didWakeNotification, object: nil, queue: .main) { _ in
            backUpIfDue()
        }
        let appearance = runtime.watchAppearance()
        defer { withExtendedLifetime((server, wake, appearance)) {} }
        FileHandle.standardError.write(Data("lima-host: runtime \(limaRuntimeVersion) listening on \(paths.socket)\n".utf8))
        // The async entry point already runs the main dispatch loop. Keep
        // the server alive without driving that loop from a worker thread.
        while !Task.isCancelled { try? await Task.sleep(for: .seconds(3600)) }
        exit(0)
    }
}

/// Who may claim which origin in `host.identify`.
enum OriginRules {
    /// `browser`: a lima-host signed like the runtime (the relay, which
    /// checks that the engine started it, and the hotkey helper, started by
    /// the runtime). `shortcuts`: only Lima's helper app, which macOS starts
    /// to run an Apple Shortcuts action or open a Spotlight result; a
    /// lima-host started from a shell can't run Shortcuts actions.
    static func allows(_ origin: ActionOrigin, peerIsLimaHost: Bool, peerIsLimaHelper: Bool) -> Bool {
        switch origin {
        case .browser: return peerIsLimaHost
        case .shortcuts: return peerIsLimaHost && peerIsLimaHelper
        default: return true
        }
    }
}

final class OriginTable: @unchecked Sendable {
    private let lock = NSLock()
    private var origins: [UUID: (ActionOrigin, String?)] = [:]
    func set(_ client: ClientConnection, _ origin: ActionOrigin, session: String? = nil) {
        lock.lock(); origins[client.id] = (origin, session); lock.unlock()
    }
    /// Unidentified clients get the least-privileged origin.
    func binding(_ client: ClientConnection) -> (ActionOrigin, String?) { lock.lock(); defer { lock.unlock() }; return origins[client.id] ?? (.mcp, nil) }
    func remove(_ client: ClientConnection) { lock.lock(); origins[client.id] = nil; lock.unlock() }
}

/// Open socket connections. Each change starts a new generation, so a stop
/// scheduled while idle is cancelled by any connection that came and went since.
final class RuntimeUsage: @unchecked Sendable {
    private let lock = NSLock()
    private var open = 0
    private var changes = 0
    var generation: Int { lock.withLock { changes } }

    func opened() { lock.withLock { open += 1; changes += 1 } }

    /// True when that was the last open connection.
    @discardableResult
    func closed() -> Bool {
        lock.withLock {
            open = max(0, open - 1)
            changes += 1
            return open == 0
        }
    }

    func isIdle(since generation: Int) -> Bool {
        lock.withLock { open == 0 && changes == generation }
    }
}

/// Client side of the daemon socket, used by the browser relay, the MCP
/// server and CLI subcommands.
public final class RuntimeClient: @unchecked Sendable {
    public let fd: Int32
    private var decoder = BridgeFrame.Decoder()
    /// Events received while waiting for a response (not re-read by call).
    public private(set) var events: [Data] = []
    private var nextID = 1

    init(fd: Int32) { self.fd = fd }

    /// Connects, starting the daemon if needed and replacing a daemon left
    /// running from a different build.
    public static func connect(paths: RuntimePaths = .resolve(), executable: String = CommandLine.arguments[0], origin: ActionOrigin, session: String? = nil,
                               clientName: String? = nil) throws -> RuntimeClient {
        var client = try connectOrSpawn(paths: paths, executable: executable)
        func timeout(_ socket: Int32, seconds: Int) {
            var interval = timeval(tv_sec: seconds, tv_usec: 0)
            setsockopt(socket, SOL_SOCKET, SO_RCVTIMEO, &interval, socklen_t(MemoryLayout<timeval>.size))
        }
        do {
            timeout(client.fd, seconds: 5)
            let hello = try client.call("host.hello")
            var identity: [String: JSONValue] = ["origin": .string(origin.rawValue)]
            if let session { identity["session"] = .string(session) }
            if let clientName { identity["client"] = .string(clientName) }
            _ = try client.call("host.identify", params: .object(identity))
            if origin == .browser, hello["buildID"]?.stringValue != RuntimeBuild.id,
               ProcessInfo.processInfo.environment["LIMA_KEEP_DAEMON"] == nil {
                _ = try client.call("host.shutdown")
                var stopped = false
                for _ in 0..<50 {
                    guard let probe = SocketServer.connect(path: paths.socket) else { stopped = true; break }
                    close(probe)
                    usleep(100_000)
                }
                guard stopped else { throw BridgeError(.deadlineExceeded, "The previous Lima runtime did not stop during the update.") }
                let replacement = try connectOrSpawn(paths: paths, executable: executable)
                close(client.fd)
                client = replacement
                timeout(client.fd, seconds: 5)
                _ = try client.call("host.identify", params: .object(identity))
            }
            timeout(client.fd, seconds: 0)
            return client
        } catch {
            close(client.fd)
            throw error
        }
    }

    private static func connectOrSpawn(paths: RuntimePaths, executable: String) throws -> RuntimeClient {
        if let fd = SocketServer.connect(path: paths.socket) { return RuntimeClient(fd: fd) }
        try spawnDaemon(executable: executable)
        // Usually well under a second. The first start after an update can
        // wait on macOS (moving an earlier Keychain key asks once), so allow
        // a minute before saying it failed.
        for _ in 0..<1200 {
            if let fd = SocketServer.connect(path: paths.socket) { return RuntimeClient(fd: fd) }
            usleep(50_000)
        }
        throw BridgeError(.internalError, "Lima runtime did not start (socket \(paths.socket))")
    }

    static func spawnDaemon(executable: String) throws {
        var attributes: posix_spawnattr_t?
        posix_spawnattr_init(&attributes)
        posix_spawnattr_setflags(&attributes, Int16(POSIX_SPAWN_SETSID | POSIX_SPAWN_CLOEXEC_DEFAULT))
        var actions: posix_spawn_file_actions_t?
        posix_spawn_file_actions_init(&actions)
        let logDir = FileManager.default.homeDirectoryForCurrentUser.appendingPathComponent("Library/Logs/Lima")
        try? FileManager.default.createDirectory(at: logDir, withIntermediateDirectories: true)
        posix_spawn_file_actions_addopen(&actions, 0, "/dev/null", O_RDONLY, 0)
        posix_spawn_file_actions_addopen(&actions, 1, logDir.appendingPathComponent("runtime.log").path, O_WRONLY | O_CREAT | O_APPEND, 0o600)
        posix_spawn_file_actions_adddup2(&actions, 1, 2)
        defer { posix_spawnattr_destroy(&attributes); posix_spawn_file_actions_destroy(&actions) }
        let argv: [UnsafeMutablePointer<CChar>?] = [strdup(executable), strdup("daemon"), nil]
        defer { argv.forEach { free($0) } }
        var pid: pid_t = 0
        let status = posix_spawn(&pid, executable, &actions, &attributes, argv, environ)
        guard status == 0 else { throw BridgeError(.internalError, "could not start runtime: \(String(cString: strerror(status)))") }
    }

    /// Ends a call in progress from another thread (its read fails), as when
    /// an MCP client cancels a request.
    public func interrupt() { shutdown(fd, SHUT_RDWR) }

    /// Closes the connection.
    public func disconnect() { close(fd) }

    /// Synchronous request/response; events received meanwhile are queued.
    public func call(_ method: String, params: JSONValue? = nil) throws -> JSONValue {
        let id = "c\(nextID)"
        nextID += 1
        try sendRaw(JSONEncoder().encode(BridgeRequest(id: id, method: method, params: params)))
        while true {
            for payload in try readPayloads() {
                if let response = try? JSONDecoder().decode(BridgeResponse.self, from: payload), response.id == id {
                    if response.ok { return response.result ?? .null }
                    throw response.error ?? BridgeError(.internalError, "request failed")
                }
                if events.count < 1000 { events.append(payload) }
            }
        }
    }

    func sendRaw(_ payload: Data) throws {
        let frame = BridgeFrame.encode(payload)
        try frame.withUnsafeBytes { raw in
            var offset = 0
            while offset < raw.count {
                let written = write(fd, raw.baseAddress!.advanced(by: offset), raw.count - offset)
                if written < 0 { if errno == EINTR { continue }; throw BridgeError(.internalError, "runtime connection closed") }
                offset += written
            }
        }
    }

    func readPayloads() throws -> [Data] {
        var buffer = [UInt8](repeating: 0, count: 64 * 1024)
        while true {
            let count = read(fd, &buffer, buffer.count)
            if count < 0 && errno == EINTR { continue }
            if count < 0 && (errno == EAGAIN || errno == EWOULDBLOCK) {
                throw BridgeError(.deadlineExceeded, "Lima’s runtime did not respond. An existing session may need to be closed before reopening Lima.")
            }
            guard count > 0 else { throw BridgeError(.internalError, "runtime connection closed") }
            let payloads = try decoder.append(Data(buffer[0..<count]))
            if !payloads.isEmpty { return payloads }
        }
    }
}

/// `lima-host --stdio`: pumps frames between the browser's pipes and the
/// daemon socket. When the browser exits, only the relay exits; services
/// and jobs continue in the daemon.
public enum StdioRelay {
    public static func run() -> Never {
        signal(SIGPIPE, SIG_IGN)
        guard CodeTrust.parentIsLimaEngine() else {
            let event = BridgeEvent(event: "host.unavailable", data: .string("lima-host --stdio only runs as a child of Lima."))
            if let data = try? JSONEncoder().encode(event) { FileHandle.standardOutput.write(BridgeFrame.encode(data)) }
            exit(1)
        }
        if let refusal = RemoteControlGuard.refusal() {
            let event = BridgeEvent(event: "host.unavailable", data: .string(refusal))
            if let data = try? JSONEncoder().encode(event) { FileHandle.standardOutput.write(BridgeFrame.encode(data)) }
            exit(1)
        }
        let client: RuntimeClient
        do {
            client = try RuntimeClient.connect(origin: .browser)
        } catch {
            let message = (error as? BridgeError)?.message ?? error.localizedDescription
            let event = BridgeEvent(event: "host.unavailable", data: .string(message))
            if let data = try? JSONEncoder().encode(event) { FileHandle.standardOutput.write(BridgeFrame.encode(data)) }
            exit(1)
        }
        let socketFD = client.fd
        // The music notes' listening runs here, in Lima's own child, so
        // macOS asks for (and lists) Lima, whoever started the runtime.
        let browser = PulseRelay(output: STDOUT_FILENO)
        AudioPulse.shared.emit = { reading in browser.send(BridgeEvent(event: "media.pulse", data: reading)) }
        Thread.detachNewThread {
            frames(from: socketFD) { payload in browser.write(payload: payload) }
        }
        frames(from: STDIN_FILENO) { payload in
            if let request = PulseRelay.pulseMethod(payload) { browser.answer(request); return }
            let frame = BridgeFrame.encode(payload)
            let delivered = frame.withUnsafeBytes { raw -> Bool in
                var offset = 0
                while offset < raw.count {
                    let written = write(socketFD, raw.baseAddress!.advanced(by: offset), raw.count - offset)
                    if written < 0 { if errno == EINTR { continue }; return false }
                    offset += written
                }
                return true
            }
            if !delivered { exit(0) }
        }
    }

    /// Reads whole frames until EOF, then exits: the browser going away
    /// ends only the relay, never the runtime.
    static func frames(from source: Int32, _ handle: (Data) -> Void) -> Never {
        var decoder = BridgeFrame.Decoder()
        var buffer = [UInt8](repeating: 0, count: 64 * 1024)
        while true {
            let count = buffer.withUnsafeMutableBytes { read(source, $0.baseAddress, $0.count) }
            if count < 0 && errno == EINTR { continue }
            if count <= 0 { exit(0) }
            guard let payloads = try? decoder.append(Data(buffer[0..<count])) else { exit(0) }
            for payload in payloads { handle(payload) }
        }
    }
}

