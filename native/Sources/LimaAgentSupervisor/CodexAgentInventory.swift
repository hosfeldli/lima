import Foundation
import LimaProtocol

/// Read-only App Server access. The execution process still owns its turn,
/// command policy, and approval channel.
enum CodexAgentInventory {
    static func load(root: String, request: AgentRunRequest, executable: String, searchPath: [String]) async -> [ProviderAgentEvent]? {
        await Task.detached(priority: .utility) {
            guard let peer = try? InventoryPeer(request: request, executable: executable, searchPath: searchPath) else { return nil }
            defer { peer.close() }
            do {
                _ = try peer.call("initialize", [
                    "clientInfo": .object(["name": .string("lima_agent_inventory"), "version": .string("1")]),
                    "capabilities": .object(["experimentalApi": .bool(true)]),
                ])
                try peer.notify("initialized")
                var cursor: String?
                var rows: [JSONValue] = []
                for _ in 0..<4 {
                    var filters: [String: JSONValue] = [
                        "sourceKinds": .array([.string("subAgentThreadSpawn")]),
                        "cwd": .string(request.workingDirectory.path), "limit": .number(80),
                    ]
                    if let cursor { filters["cursor"] = .string(cursor) }
                    let result = try peer.call("thread/list", filters)
                    guard let page = result["data"]?.arrayValue else { return nil }
                    rows += page
                    cursor = result["nextCursor"]?.stringValue
                    if cursor == nil { break }
                }
                var events = descendants(rows, root: root)
                for child in events.prefix(16) {
                    let id = JSONValue.string(child.agentID)
                    if let page = try? peer.call("thread/turns/list", ["threadId": id, "limit": .number(4), "itemsView": .string("full")]),
                       let rows = page["data"]?.arrayValue, !rows.isEmpty {
                        events += history(.object(["turns": .array(Array(rows.reversed()))]), root: root, child: child.agentID)
                    } else if let reply = try? peer.call("thread/read", ["threadId": id, "includeTurns": .bool(true)]),
                              let thread = reply["thread"], thread["id"]?.stringValue == child.agentID {
                        events += history(thread, root: root, child: child.agentID)
                    }
                }
                return events
            } catch { return nil }
        }.value
    }

    static func descendants(_ rows: [JSONValue], root: String) -> [ProviderAgentEvent] {
        var allowed: Set<String> = [root]
        var pending = rows
        var events: [ProviderAgentEvent] = []
        for _ in 0..<8 {
            var unresolved: [JSONValue] = []
            for row in pending {
                let spawn = row["source"]?["subAgent"]?["thread_spawn"]
                guard let parent = row["parentThreadId"]?.stringValue ?? spawn?["parent_thread_id"]?.stringValue,
                      let id = row["id"]?.stringValue, !id.isEmpty else { continue }
                guard allowed.contains(parent) else { unresolved.append(row); continue }
                guard allowed.insert(id).inserted else { continue }
                let name = row["agentNickname"]?.stringValue ?? spawn?["agent_nickname"]?.stringValue ?? row["name"]?.stringValue
                let status: TrackedAgentStatus? = row["status"]?["type"]?.stringValue == "active" ? .working : nil
                events.append(ProviderAgentEvent(sessionID: root, agentID: id, parentID: parent == root ? nil : parent,
                    name: name, objective: row["preview"]?.stringValue, status: status, discoversAgent: true))
                if events.count >= 64 { return events }
            }
            if unresolved.count == pending.count { break }
            pending = unresolved
        }
        return events
    }

    static func history(_ thread: JSONValue, root: String, child: String) -> [ProviderAgentEvent] {
        var parser = ProviderAgentEventParser(provider: .codex)
        _ = parser.parse(["type": "thread.started", "thread_id": root])
        let turns = thread["turns"]?.arrayValue ?? []
        var events: [ProviderAgentEvent] = []
        for turn in turns.suffix(4) {
            for item in (turn["items"]?.arrayValue ?? []).suffix(50) {
                guard let data = try? JSONEncoder().encode(item),
                      let raw = try? JSONSerialization.jsonObject(with: data) as? [String: Any] else { continue }
                events += parser.parse(["method": "item/completed", "params": ["threadId": child, "item": raw]])
            }
        }
        if let turn = turns.last, let status = turn["status"]?.stringValue {
            events += parser.parse(["method": "turn/completed", "params": ["threadId": child, "turn": ["status": status]]])
        }
        return events
    }
}

private final class InventoryPeer {
    private let process = Process()
    private let input = Pipe()
    private let output = Pipe()
    private var buffer = Data()
    private var requestID = 0
    private let deadline = Date().addingTimeInterval(7)

    init(request: AgentRunRequest, executable: String, searchPath: [String]) throws {
        let arguments = ["app-server", "--listen", "stdio://"]
        let wrapped = request.sandbox?.command(executable: executable, arguments: arguments)
        process.executableURL = URL(fileURLWithPath: wrapped?.executable ?? executable)
        process.arguments = wrapped?.arguments ?? arguments
        process.currentDirectoryURL = request.workingDirectory
        var environment = ProcessInfo.processInfo.environment
        environment["PATH"] = searchPath.joined(separator: ":")
        process.environment = environment
        process.standardInput = input
        process.standardOutput = output
        process.standardError = FileHandle.nullDevice
        _ = fcntl(input.fileHandleForWriting.fileDescriptor, F_SETNOSIGPIPE, 1)
        try process.run()
    }

    func close() {
        try? input.fileHandleForWriting.close()
        if process.isRunning { process.terminate() }
        try? output.fileHandleForReading.close()
    }

    func notify(_ method: String) throws {
        try send(["method": .string(method)])
    }

    func call(_ method: String, _ params: [String: JSONValue]) throws -> JSONValue {
        requestID += 1
        try send(["id": .number(Double(requestID)), "method": .string(method), "params": .object(params)])
        while Date() < deadline {
            if let end = buffer.firstIndex(of: 0x0A) {
                let data = Data(buffer[..<end])
                buffer.removeSubrange(...end)
                guard let payload = try? JSONDecoder().decode(JSONValue.self, from: data),
                      payload["id"]?.intValue == requestID else { continue }
                guard let result = payload["result"] else { throw InventoryError.unavailable }
                return result
            }
            let fd = output.fileHandleForReading.fileDescriptor
            var poller = pollfd(fd: fd, events: Int16(POLLIN), revents: 0)
            let remaining = max(1, Int32(max(0, deadline.timeIntervalSinceNow) * 1000))
            let ready = poll(&poller, 1, remaining)
            if ready < 0, errno == EINTR { continue }
            guard ready > 0, let chunk = try output.fileHandleForReading.read(upToCount: 16_384), !chunk.isEmpty,
                  buffer.count + chunk.count <= 4 * 1024 * 1024 else { break }
            buffer.append(chunk)
        }
        throw InventoryError.unavailable
    }

    private func send(_ fields: [String: JSONValue]) throws {
        var data = try JSONEncoder().encode(JSONValue.object(fields))
        data.append(0x0A)
        try input.fileHandleForWriting.write(contentsOf: data)
    }

    enum InventoryError: Error { case unavailable }
}
