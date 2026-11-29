import Foundation
import LimaProtocol

/// Private, authenticated v2 server for one sandboxed workspace turn.
/// The CLI sends its usual prompt to this same server.
final class OpenCodeAgentServer: @unchecked Sendable {
    private let process: Process
    private let closeLock = NSLock()
    private var closed = false
    private let session: URLSession
    private let events: URLSession
    private let output: Pipe
    let url: URL
    let password: String

    private init(process: Process, output: Pipe, url: URL, password: String) {
        self.process = process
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

    static func start(request: AgentRunRequest, executable: String, searchPath: [String]) async -> OpenCodeAgentServer? {
        guard let sandbox = request.sandbox, request.mode == .chat else { return nil }
        let server = await Task.detached(priority: .utility) {
            let password = UUID().uuidString + UUID().uuidString
            let process = Process()
            let output = Pipe()
            let args = ["serve", "--hostname", "127.0.0.1", "--port", "0"]
            guard let wrapped = sandbox.command(executable: executable, arguments: args) else { return nil as OpenCodeAgentServer? }
            process.executableURL = URL(fileURLWithPath: wrapped.executable)
            process.arguments = wrapped.arguments
            process.currentDirectoryURL = request.workingDirectory
            var environment = ProcessInfo.processInfo.environment
            environment.merge(request.extraEnvironment) { _, new in new }
            environment["PATH"] = searchPath.joined(separator: ":")
            environment["NO_COLOR"] = "1"
            environment["OPENCODE_SERVER_USERNAME"] = "opencode"
            environment["OPENCODE_SERVER_PASSWORD"] = password
            process.environment = environment
            process.standardInput = FileHandle.nullDevice
            process.standardOutput = output
            process.standardError = FileHandle.nullDevice
            guard (try? process.run()) != nil else { return nil }
            var started = false
            defer { if !started && process.isRunning { process.terminate() } }
            let fd = output.fileHandleForReading.fileDescriptor
            let deadline = Date().addingTimeInterval(4)
            var buffer = Data()
            while Date() < deadline, buffer.count < 65536 {
                var descriptor = pollfd(fd: fd, events: Int16(POLLIN), revents: 0)
                guard poll(&descriptor, 1, max(1, Int32(max(0, deadline.timeIntervalSinceNow) * 1000))) > 0,
                      let bytes = try? output.fileHandleForReading.read(upToCount: 4096), !bytes.isEmpty else { return nil }
                buffer.append(bytes)
                while let newline = buffer.firstIndex(of: 0x0A) {
                    let line = String(decoding: buffer[..<newline], as: UTF8.self).trimmingCharacters(in: .whitespacesAndNewlines)
                    buffer.removeSubrange(...newline)
                    let prefix = "server listening on "
                    guard line.hasPrefix(prefix), let url = URL(string: String(line.dropFirst(prefix.count))),
                          url.scheme == "http", url.host == "127.0.0.1", url.port != nil,
                          url.path.isEmpty, url.user == nil, url.query == nil, url.fragment == nil else { continue }
                    output.fileHandleForReading.readabilityHandler = { handle in
                        if handle.availableData.isEmpty { handle.readabilityHandler = nil }
                    }
                    started = true
                    return OpenCodeAgentServer(process: process, output: output, url: url, password: password)
                }
            }
            return nil
        }.value
        guard let server else { return nil }
        let info = await server.get("/api/info")
        guard info?["pid"]?.intValue == Int(server.process.processIdentifier),
              await server.status("/api/info", authenticated: false) == 401 else {
            server.close()
            return nil
        }
        return server
    }

    deinit { close() }

    var isRunning: Bool { process.isRunning }
    var processID: Int32? { process.isRunning ? process.processIdentifier : nil }

    func close() {
        closeLock.lock()
        guard !closed else { closeLock.unlock(); return }
        closed = true
        closeLock.unlock()
        session.invalidateAndCancel()
        events.invalidateAndCancel()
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
        while isRunning && !Task.isCancelled {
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

    private func status(_ path: String, authenticated: Bool) async -> Int? {
        guard let request = request(path, authenticated: authenticated),
              let (_, response) = try? await session.data(for: request) else { return nil }
        return (response as? HTTPURLResponse)?.statusCode
    }

    private func get(_ path: String, query: [URLQueryItem] = [], method: String = "GET") async -> JSONValue? {
        guard let data = await payload(path, query: query, method: method) else { return nil }
        return try? JSONDecoder().decode(JSONValue.self, from: data)
    }

    private func payload(_ path: String, query: [URLQueryItem] = [], method: String = "GET") async -> Data? {
        guard let request = request(path, query: query, method: method),
              let (bytes, response) = try? await session.bytes(for: request),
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

    private func request(_ path: String, query: [URLQueryItem] = [], method: String = "GET", authenticated: Bool = true) -> URLRequest? {
        guard process.isRunning, var parts = URLComponents(url: url, resolvingAgainstBaseURL: false) else { return nil }
        parts.path = path
        parts.queryItems = query.isEmpty ? nil : query
        guard let address = parts.url else { return nil }
        var request = URLRequest(url: address)
        request.httpMethod = method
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
