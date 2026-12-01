import Foundation
import LimaProtocol

/// The rules Lima gives every OpenCode session.
enum OpenCodeRules {
    static let denyAll: [JSONValue] = [rule("*", "*", "deny")]
    /// A chat outside a workspace has no sandbox, so it can look but not touch.
    static let readOnly: [JSONValue] = denyAll + ["read", "glob", "grep"].map { rule($0, "*", "allow") }
        + [rule("read", "*.env", "deny"), rule("read", "*.env.*", "deny")]

    private static func rule(_ action: String, _ resource: String, _ effect: String) -> JSONValue {
        .object(["action": .string(action), "resource": .string(resource), "effect": .string(effect)])
    }

    /// The rules for a request's session, or nil if its configuration can't
    /// be read. A session's rules go on top of every agent's own and reach
    /// its subagents, so a project's opencode.json can't undo them. The
    /// "allow everything" a workspace starts with stays in the
    /// configuration: here it would undo limits the user set.
    static func session(for request: AgentRunRequest) -> [JSONValue]? {
        if request.mode == .quickAsk { return denyAll }
        guard let content = request.extraEnvironment["OPENCODE_CONFIG_CONTENT"] else {
            return request.sandbox == nil ? readOnly : nil
        }
        guard let config = try? JSONDecoder().decode(JSONValue.self, from: Data(content.utf8)),
              let rules = config["permissions"]?.arrayValue else { return nil }
        return rules.filter { $0 != rule("*", "*", "allow") }
    }
}

/// A server that's still starting, so Stop (or anything else that ends the
/// turn) ends it at once.
final class OpenCodeStart: @unchecked Sendable {
    private let lock = NSLock()
    private var cancelled = false
    private var server: OpenCodeAgentServer?

    var isCancelled: Bool { lock.withLock { cancelled } }

    func cancel() {
        let started = lock.withLock { () -> OpenCodeAgentServer? in
            cancelled = true
            defer { server = nil }
            return server
        }
        started?.close()
    }

    /// Closes the server straight away if the turn has already ended.
    fileprivate func adopt(_ started: OpenCodeAgentServer) {
        let late = lock.withLock { () -> Bool in
            if !cancelled { server = started }
            return cancelled
        }
        if late { started.close() }
    }
}

/// Private, authenticated OpenCode 2 server for one turn. The CLI sends its
/// prompt to this server, never to the user's background service: that one
/// has neither Lima's rules nor its sandbox.
final class OpenCodeAgentServer: @unchecked Sendable {
    private let process: Process
    private let closeLock = NSLock()
    private var closed = false
    private let session: URLSession
    private let events: URLSession
    private let input: Pipe
    private let output: Pipe
    let url: URL
    let password: String

    private init(process: Process, input: Pipe, output: Pipe, url: URL, password: String) {
        self.process = process
        self.input = input
        self.output = output
        self.url = url
        self.password = password
        let config = URLSessionConfiguration.ephemeral
        config.timeoutIntervalForRequest = 3
        config.timeoutIntervalForResource = 5
        config.connectionProxyDictionary = [:]
        session = URLSession(configuration: config, delegate: LoopbackOnly(), delegateQueue: nil)
        config.timeoutIntervalForRequest = 30
        config.timeoutIntervalForResource = 60
        events = URLSession(configuration: config, delegate: LoopbackOnly(), delegateQueue: nil)
    }

    /// Starts a server, or explains why it couldn't. Callers must not fall
    /// back to running OpenCode another way.
    static func start(request: AgentRunRequest, executable: String, searchPath: [String],
                      timeout: TimeInterval = 20, start: OpenCodeStart = OpenCodeStart()) async -> Result<OpenCodeAgentServer, AgentFailure> {
        // It waits for output, so not on the few threads every task shares.
        let started = await withCheckedContinuation { continuation in
            DispatchQueue.global(qos: .userInitiated).async {
                continuation.resume(returning: launch(request: request, executable: executable, searchPath: searchPath,
                                                      timeout: timeout, start: start))
            }
        }
        if case .success(let server) = started { start.adopt(server) }
        if start.isCancelled { return .failure(AgentFailure(.cancelled, "Stopped")) }
        guard case .success(let server) = started else {
            let version = (try? await ProcessProbe.run(executable, arguments: ["--version"], timeout: 5, path: searchPath))
                .flatMap(CLIDiscovery.parseVersion)
            if let version, ["0", "1"].contains(version.split(separator: ".").first.map(String.init)) {
                return .failure(AgentFailure(.incompatibleVersion,
                    "Lima can't apply its safety rules in OpenCode \(version), so your message wasn't sent. Update to OpenCode 2, then try again."))
            }
            return started
        }
        let info = await server.get("/api/info")
        guard info?["pid"]?.intValue == Int(server.process.processIdentifier),
              await server.status("/api/info", authenticated: false) == 401 else {
            server.close()
            return .failure(AgentFailure(.incompatibleVersion,
                "Lima couldn't check OpenCode's private server, so your message wasn't sent. Update OpenCode, then try again."))
        }
        return .success(server)
    }

    private static func launch(request: AgentRunRequest, executable: String, searchPath: [String],
                               timeout: TimeInterval, start: OpenCodeStart) -> Result<OpenCodeAgentServer, AgentFailure> {
        let password = UUID().uuidString + UUID().uuidString
        let process = Process()
        let input = Pipe(), output = Pipe()
        // --stdio: the server also stops when its input closes, so it can't
        // outlive Lima.
        let args = ["serve", "--stdio", "--hostname", "127.0.0.1", "--port", "0"]
        if let sandbox = request.sandbox {
            guard let wrapped = sandbox.command(executable: executable, arguments: args) else {
                return .failure(AgentFailure(.permissionDenied, "Lima couldn't start its sandbox, so your message wasn't sent."))
            }
            process.executableURL = URL(fileURLWithPath: wrapped.executable)
            process.arguments = wrapped.arguments
        } else {
            process.executableURL = URL(fileURLWithPath: executable)
            process.arguments = args
        }
        process.currentDirectoryURL = request.workingDirectory
        var environment = ProcessInfo.processInfo.environment
        environment.merge(request.extraEnvironment) { _, new in new }
        environment["PATH"] = searchPath.joined(separator: ":")
        environment["NO_COLOR"] = "1"
        environment["OPENCODE_SERVER_USERNAME"] = "opencode"
        environment["OPENCODE_SERVER_PASSWORD"] = password
        process.environment = environment
        process.standardInput = input
        process.standardOutput = output
        process.standardError = output
        do { try process.run() } catch {
            return .failure(AgentFailure(.missingExecutable, "Could not start OpenCode: \(error.localizedDescription)"))
        }
        var started = false
        defer { if !started { stop(process) } }
        let fd = output.fileHandleForReading.fileDescriptor
        let deadline = Date().addingTimeInterval(timeout)
        var buffer = Data()
        var firstLine = ""
        var bytes = [UInt8](repeating: 0, count: 4096)
        while deadline.timeIntervalSinceNow > 0, buffer.count < 65536, !start.isCancelled {
            var descriptor = pollfd(fd: fd, events: Int16(POLLIN), revents: 0)
            let ready = poll(&descriptor, 1, 100)
            if ready == 0 || (ready < 0 && errno == EINTR) { continue }
            guard ready > 0 else { break }
            // Not FileHandle.read(upToCount:): on a pipe it waits for all
            // 4,096 bytes or the end. A running server prints one short line,
            // so it never returned and chats never started.
            let count = read(fd, &bytes, bytes.count)
            if count < 0 && errno == EINTR { continue }
            guard count > 0 else { break }
            buffer.append(contentsOf: bytes[..<count])
            while let newline = buffer.firstIndex(of: 0x0A) {
                let line = String(decoding: buffer[buffer.startIndex..<newline], as: UTF8.self).trimmingCharacters(in: .whitespacesAndNewlines)
                buffer.removeSubrange(buffer.startIndex...newline)
                if let url = address(in: line) {
                    output.fileHandleForReading.readabilityHandler = { handle in
                        if handle.availableData.isEmpty { handle.readabilityHandler = nil }
                    }
                    started = true
                    return .success(OpenCodeAgentServer(process: process, input: input, output: output, url: url, password: password))
                }
                if !line.isEmpty, firstLine.isEmpty { firstLine = line }
            }
        }
        let reason = process.isRunning ? "OpenCode took more than \(Int(timeout)) seconds to start"
            : "OpenCode stopped while starting"
        return .failure(AgentFailure(.processCrashed, "\(reason), so your message wasn't sent.\(firstLine.isEmpty ? "" : " It said: \(firstLine.prefix(300))")"))
    }

    /// The address a starting server prints: `{"url":"http://127.0.0.1:…"}`
    /// with --stdio, or a "server listening on" line.
    static func address(in line: String) -> URL? {
        let prefix = "server listening on "
        let text = line.hasPrefix(prefix) ? String(line.dropFirst(prefix.count))
            : (try? JSONDecoder().decode(JSONValue.self, from: Data(line.utf8)))?["url"]?.stringValue
        guard let text, let url = URL(string: text), url.scheme == "http", url.host == "127.0.0.1", url.port != nil,
              url.path.isEmpty, url.user == nil, url.query == nil, url.fragment == nil else { return nil }
        return url
    }

    /// Creates the turn's session with Lima's rules, or updates the rules on
    /// the one it continues. nil unless OpenCode confirms it has the rules.
    /// A session that no longer exists, or that works in another folder, is
    /// replaced (`resumed` is false).
    func openSession(resuming id: String?, rules: [JSONValue], directory: URL, archived: Bool) async -> (id: String, resumed: Bool)? {
        let permissions = JSONValue.array(rules)
        let folder = AgentSandbox.real(directory.path)
        if let id, Self.validID(id) {
            switch await status("/api/session/\(id)", patient: true) {
            case 200:
                guard let existing = await get("/api/session/\(id)")?["data"] else { return nil }
                guard existing["location"]?["directory"]?.stringValue.map({ AgentSandbox.real($0) }) == folder else { break }
                guard await payload("/api/session/\(id)", method: "PATCH", body: .object(["permissions": permissions]), patient: true) != nil,
                      await get("/api/session/\(id)")?["data"]?["permissions"] == permissions else { return nil }
                return (id, true)
            case 404: break
            default: return nil
            }
        }
        let body = JSONValue.object(["permissions": permissions,
                                     "location": .object(["directory": .string(folder)])])
        guard let created = await get("/api/session", method: "POST", body: body, patient: true)?["data"],
              let new = created["id"]?.stringValue, Self.validID(new), created["permissions"] == permissions else { return nil }
        if archived { _ = await payload("/api/session/\(new)", method: "PATCH", body: .object(["archived": .bool(true)])) }
        return (new, false)
    }

    /// Only for sessions Lima made for one question.
    func deleteSession(_ id: String) async {
        guard Self.validID(id) else { return }
        _ = await payload("/api/session/\(id)", method: "DELETE")
    }

    deinit {
        close()
        session.invalidateAndCancel()
        events.invalidateAndCancel()
    }

    private var isClosed: Bool { closeLock.lock(); defer { closeLock.unlock() }; return closed }
    var isRunning: Bool { process.isRunning }
    var processID: Int32? { process.isRunning ? process.processIdentifier : nil }

    func close() {
        closeLock.lock()
        guard !closed else { closeLock.unlock(); return }
        closed = true
        closeLock.unlock()
        // A request starting now in an invalidated session would end Lima's
        // runtime, so the sessions themselves last until no request can.
        for session in [session, events] { session.getAllTasks { $0.forEach { $0.cancel() } } }
        try? input.fileHandleForWriting.close()
        Self.stop(process)
    }

    private static func stop(_ process: Process) {
        guard process.isRunning else { return }
        process.terminate()
        let pid = process.processIdentifier
        DispatchQueue.global().asyncAfter(deadline: .now() + 3) { [process] in
            if process.isRunning { kill(pid, SIGKILL) }
        }
    }

    func interrupt(_ id: String) async -> Bool {
        guard Self.validID(id) else { return false }
        let result = await get("/api/session/\(id)/interrupt", method: "POST")
        return result?["interrupted"]?.boolValue == true
    }

    func inventory(root: String) async -> [ProviderAgentEvent]? {
        guard Self.validID(root), let active = await get("/api/session/active")?["data"]?.objectValue else { return nil }
        var events: [ProviderAgentEvent] = []
        var visited: Set<String> = [root]
        var parents = [root]
        let deadline = Date().addingTimeInterval(10)
        while !parents.isEmpty, visited.count < 33, Date() < deadline {
            let parent = parents.removeFirst()
            guard let rows = await get("/api/session", query: [.init(name: "parentID", value: parent), .init(name: "limit", value: "32")])?["data"]?.arrayValue else {
                if parent == root { return nil }
                continue
            }
            for row in rows.prefix(32) {
                guard let child = row["id"]?.stringValue, Self.validID(child),
                      row["parentID"]?.stringValue == parent, visited.insert(child).inserted else { continue }
                parents.append(child)
                let nativeStatus: TrackedAgentStatus? = active[child] != nil ? .working : nil
                events.append(ProviderAgentEvent(sessionID: root, agentID: child, parentID: parent == root ? nil : parent,
                    name: row["title"]?.stringValue, status: nativeStatus, discoversAgent: true))
                if Date() < deadline {
                    let history = await payload("/api/experimental/session/\(child)/log", query: [.init(name: "follow", value: "false")])
                    if let history { events += Self.logEvents(history, root: root, child: child, active: nativeStatus != nil) }
                }
                if visited.count >= 33 { break }
            }
        }
        return events
    }

    func followPermissions(root: String, receive: @escaping @Sendable (ProviderAgentEvent) async -> Void) async {
        let filters = ["permission.asked", "permission.replied"].map { URLQueryItem(name: "types", value: $0) }
        while !isClosed && isRunning && !Task.isCancelled {
            guard let streamRequest = request("/api/event", query: filters) else { return }
            if let (bytes, response) = try? await events.bytes(for: streamRequest),
               (response as? HTTPURLResponse)?.statusCode == 200 {
                do {
                    for try await line in bytes.lines {
                        guard !Task.isCancelled, isRunning else { return }
                        if let event = Self.permissionEvent(line, root: root) { await receive(event) }
                    }
                } catch { /* Inventory continues across a dropped stream. */ }
            }
            try? await Task.sleep(for: .seconds(2))
        }
    }

    static func permissionEvent(_ line: String, root: String) -> ProviderAgentEvent? {
        guard line.hasPrefix("data:"), line.utf8.count <= 32768,
              let envelope = try? JSONDecoder().decode(JSONValue.self, from: Data(line.dropFirst(5).utf8)) else { return nil }
        let event = envelope["payload"] ?? envelope
        let kind = event["type"]?.stringValue
        guard kind == "permission.asked" || kind == "permission.replied",
              let fields = event["data"] ?? event["properties"],
              let child = fields["sessionID"]?.stringValue, child != root, Self.validID(child) else { return nil }
        let waiting = kind == "permission.asked"
        let activity = event["id"]?.stringValue.map { id in
            AgentActivity(id: id, kind: .tool, title: waiting ? "Permission requested" : "Permission answered")
        }
        return ProviderAgentEvent(sessionID: root, agentID: child, status: waiting ? .attention : .working, activity: activity)
    }

    static func logEvents(_ data: Data, root: String, child: String, active: Bool) -> [ProviderAgentEvent] {
        let decoder = JSONDecoder()
        let lines = String(decoding: data, as: UTF8.self).split(separator: "\n")
        let objects = lines.suffix(600).compactMap { line -> JSONValue? in
            let raw = line.hasPrefix("data:") ? line.dropFirst(5) : line[...]
            return try? decoder.decode(JSONValue.self, from: Data(raw.utf8))
        }
        var state: TrackedAgentStatus?
        var activities: [ProviderAgentEvent] = []
        for object in objects {
            let event = object["event"] ?? object["payload"] ?? object
            let fields = event["data"] ?? .null
            if let session = (fields["sessionID"] ?? event["sessionID"] ?? event["durable"]?["id"])?.stringValue,
               session.hasPrefix("ses"), session != child { continue }
            switch event["type"]?.stringValue {
            case "session.execution.started": state = .working
            case "session.execution.succeeded": state = .completed
            case "session.execution.failed": state = .failed
            case "session.execution.interrupted": state = .cancelled
            case "permission.asked": state = .attention
            case "permission.replied": state = .working
            case "session.text.ended", "session.tool.called", "session.tool.success", "session.tool.failed":
                guard let id = event["id"]?.stringValue, let type = event["type"]?.stringValue else { continue }
                let text = fields["text"]?.stringValue
                let isText = type == "session.text.ended"
                if isText && text?.isEmpty != false { continue }
                let title = isText ? "Agent response" : fields["tool"]?.stringValue ?? "OpenCode tool"
                let outcome = type == "session.tool.success" ? "Completed" : type == "session.tool.failed" ? "Failed" : "Started"
                let timestamp = event["created"]?.doubleValue ?? Date().timeIntervalSince1970 * 1000
                activities.append(ProviderAgentEvent(sessionID: root, agentID: child,
                    activity: AgentActivity(id: id, kind: isText ? .message : .tool, title: title,
                        detail: isText ? text : outcome, timestamp: timestamp)))
            default: break
            }
        }
        if active && state != .attention { state = .working }
        if state == .working && !active { state = nil }
        if let state { activities.append(ProviderAgentEvent(sessionID: root, agentID: child, status: state)) }
        return activities
    }

    private static func validID(_ value: String) -> Bool {
        !value.isEmpty && value.utf8.count <= 200 && value.range(of: #"^[A-Za-z0-9_-]+$"#, options: .regularExpression) != nil
    }

    private func status(_ path: String, authenticated: Bool = true, patient: Bool = false) async -> Int? {
        guard let request = request(path, authenticated: authenticated),
              let (_, response) = try? await (patient ? events : session).data(for: request) else { return nil }
        return (response as? HTTPURLResponse)?.statusCode
    }

    private func get(_ path: String, query: [URLQueryItem] = [], method: String = "GET", body: JSONValue? = nil,
                     patient: Bool = false) async -> JSONValue? {
        guard let data = await payload(path, query: query, method: method, body: body, patient: patient) else { return nil }
        return try? JSONDecoder().decode(JSONValue.self, from: data)
    }

    /// `patient` allows for OpenCode loading the project the first time.
    private func payload(_ path: String, query: [URLQueryItem] = [], method: String = "GET", body: JSONValue? = nil,
                         patient: Bool = false) async -> Data? {
        guard let request = request(path, query: query, method: method, body: body),
              let (bytes, response) = try? await (patient ? events : session).bytes(for: request),
              let status = (response as? HTTPURLResponse)?.statusCode, (200..<300).contains(status) else { return nil }
        var data = Data()
        do {
            for try await byte in bytes {
                guard data.count < 2 * 1024 * 1024 else { return nil }
                data.append(byte)
            }
            return data
        } catch { return nil }
    }

    private func request(_ path: String, query: [URLQueryItem] = [], method: String = "GET", body: JSONValue? = nil,
                         authenticated: Bool = true) -> URLRequest? {
        guard !isClosed, process.isRunning, var parts = URLComponents(url: url, resolvingAgainstBaseURL: false) else { return nil }
        parts.path = path
        parts.queryItems = query.isEmpty ? nil : query
        guard let address = parts.url else { return nil }
        var request = URLRequest(url: address)
        request.httpMethod = method
        if let body {
            request.httpBody = try? JSONEncoder().encode(body)
            request.setValue("application/json", forHTTPHeaderField: "Content-Type")
        }
        if authenticated {
            let value = Data("opencode:\(password)".utf8).base64EncodedString()
            request.setValue("Basic " + value, forHTTPHeaderField: "Authorization")
        }
        return request
    }

    private final class LoopbackOnly: NSObject, URLSessionTaskDelegate {
        func urlSession(_ session: URLSession, task: URLSessionTask, willPerformHTTPRedirection response: HTTPURLResponse,
                        newRequest request: URLRequest, completionHandler: @escaping @Sendable (URLRequest?) -> Void) {
            completionHandler(nil)
        }
    }
}
