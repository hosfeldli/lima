import Foundation

/// A per-run Claude settings overlay. The hooks report observations and return
/// no decision or prompt text to Claude. User and project hook settings stay in place.
final class ClaudeAgentHooks: @unchecked Sendable {
    private let directory: URL
    private let lock = NSLock()
    private var closed = false
    private var timer: DispatchSourceTimer?
    private var verifiedSession: String?
    private var parser = ProviderAgentEventParser(provider: .claude)
    private let projects: URL

    init?(configurationDirectory: String? = nil) {
        let base = configurationDirectory.map { URL(fileURLWithPath: $0) } ??
            FileManager.default.homeDirectoryForCurrentUser.appendingPathComponent(".claude")
        projects = base.appendingPathComponent("projects").standardizedFileURL.resolvingSymlinksInPath()
        directory = FileManager.default.temporaryDirectory.appendingPathComponent("lima-agent-hooks-" + UUID().uuidString)
        do {
            try FileManager.default.createDirectory(at: directory, withIntermediateDirectories: false,
                                                    attributes: [.posixPermissions: 0o700])
        } catch { return nil }
    }

    func arguments(_ input: [String]) -> [String] {
        var arguments = input
        var settings: [String: Any] = [:]
        if let index = arguments.lastIndex(of: "--settings"), arguments.indices.contains(index + 1) {
            let value = arguments[index + 1]
            // An explicit settings file stays under the provider's control.
            guard let existing = try? JSONSerialization.jsonObject(with: Data(value.utf8)) as? [String: Any] else { return input }
            settings = existing
            arguments.removeSubrange(index...(index + 1))
        }
        var hooks = settings["hooks"] as? [String: [[String: Any]]] ?? [:]
        let command = """
        umask 077
        event=$(/usr/bin/mktemp "$LIMA_PROVIDER_AGENT_EVENTS/input.XXXXXXXX") || exit 0
        if /usr/bin/head -c 1048576 > "$event"; then /bin/mv -f "$event" "$event.json"; fi
        exit 0
        """
        for name in ["SessionStart", "SessionEnd", "SubagentStart", "SubagentStop", "PreToolUse", "PostToolUse", "PostToolUseFailure",
                     "TaskCreated", "TaskCompleted", "TeammateIdle"] {
            hooks[name, default: []].append(["hooks": [["type": "command", "command": command, "timeout": 5, "onFailure": "continue"]]])
        }
        settings["hooks"] = hooks
        guard let data = try? JSONSerialization.data(withJSONObject: settings) else { return input }
        return arguments + ["--settings", String(decoding: data, as: UTF8.self)]
    }

    var path: String { directory.path }

    func bindSession(_ id: String) {
        lock.lock(); defer { lock.unlock() }
        if verifiedSession == nil { verifiedSession = id }
    }

    func start(emit: @escaping @Sendable ([ProviderAgentEvent]) -> Void) {
        lock.lock(); defer { lock.unlock() }
        guard !closed else { return }
        let source = DispatchSource.makeTimerSource(queue: .global(qos: .utility))
        source.schedule(deadline: .now(), repeating: .milliseconds(250))
        source.setEventHandler { [weak self] in
            guard let self else { return }
            self.lock.lock(); defer { self.lock.unlock() }
            if !self.closed { emit(self.drain()) }
        }
        timer = source
        source.resume()
    }

    func finish() -> [ProviderAgentEvent] {
        lock.lock(); defer { lock.unlock() }
        guard !closed else { return [] }
        closed = true
        timer?.cancel()
        timer = nil
        let remaining = drain()
        try? FileManager.default.removeItem(at: directory)
        return remaining
    }

    private func drain() -> [ProviderAgentEvent] {
        guard let verifiedSession else { return [] }
        let files = (try? FileManager.default.contentsOfDirectory(at: directory, includingPropertiesForKeys: [.creationDateKey])) ?? []
        let inbox = files.filter { $0.lastPathComponent.hasPrefix("input.") && $0.pathExtension == "json" }
        let ordered = inbox.map { url in (url, (try? url.resourceValues(forKeys: [.creationDateKey]).creationDate) ?? .distantPast) }
            .sorted { $0.1 < $1.1 }
        return ordered.flatMap { url, _ -> [ProviderAgentEvent] in
            defer { try? FileManager.default.removeItem(at: url) }
            let fd = open(url.path, O_RDONLY | O_NOFOLLOW | O_NONBLOCK)
            guard fd >= 0 else { return [] }
            let handle = FileHandle(fileDescriptor: fd, closeOnDealloc: true)
            var info = stat()
            guard fstat(fd, &info) == 0, info.st_mode & S_IFMT == S_IFREG,
                  info.st_size <= 1_048_576, let data = try? handle.read(upToCount: 1_048_577),
                  let object = try? JSONSerialization.jsonObject(with: data) as? [String: Any],
                  object["session_id"] as? String == verifiedSession else { return [] }
            let entries = transcript(object)
            let messages = Set(entries.compactMap { $0.activity?.detail })
            return parser.parse(object).map { event in
                var event = event
                if event.activity?.kind == .message, let text = event.activity?.detail, messages.contains(text) { event.activity = nil }
                return event
            } + entries
        }
    }

    private func transcript(_ hook: [String: Any]) -> [ProviderAgentEvent] {
        guard hook["hook_event_name"] as? String == "SubagentStop", let agent = hook["agent_id"] as? String,
              let session = hook["session_id"] as? String,
              let main = hook["transcript_path"] as? String, let child = hook["agent_transcript_path"] as? String else { return [] }
        return Self.transcript(main: main, child: child, session: session, agent: agent, projects: projects)
    }

    static func transcript(main: String, child: String, session: String, agent: String, projects: URL) -> [ProviderAgentEvent] {
        let valid = #"^[A-Za-z0-9_-]+$"#
        guard session.range(of: valid, options: .regularExpression) != nil,
              agent.range(of: valid, options: .regularExpression) != nil else { return [] }
        let parent = URL(fileURLWithPath: (main as NSString).expandingTildeInPath).standardizedFileURL.resolvingSymlinksInPath()
        let nested = URL(fileURLWithPath: (child as NSString).expandingTildeInPath).standardizedFileURL
        let expected = parent.deletingPathExtension().appendingPathComponent("subagents").standardizedFileURL
        let filename = nested.lastPathComponent
        let names = [agent + ".jsonl", "agent-" + agent + ".jsonl"]
        guard parent.path.hasPrefix(projects.path + "/"), parent.lastPathComponent == session + ".jsonl",
              nested.deletingLastPathComponent().resolvingSymlinksInPath().path == expected.path, names.contains(filename),
              nested.resolvingSymlinksInPath().path == expected.appendingPathComponent(filename).path else { return [] }
        let fd = open(expected.appendingPathComponent(filename).path, O_RDONLY | O_NOFOLLOW | O_NONBLOCK)
        guard fd >= 0 else { return [] }
        let handle = FileHandle(fileDescriptor: fd, closeOnDealloc: true)
        var info = stat()
        guard fstat(fd, &info) == 0, info.st_mode & S_IFMT == S_IFREG, info.st_uid == getuid(), info.st_nlink == 1 else { return [] }
        let limit: Int64 = 2_097_152
        if info.st_size > limit { try? handle.seek(toOffset: UInt64(info.st_size - limit)) }
        guard let data = try? handle.read(upToCount: Int(limit)) else { return [] }
        let lines = String(decoding: data, as: UTF8.self).split(separator: "\n")
        return lines.suffix(200).compactMap { line in
            guard let object = try? JSONSerialization.jsonObject(with: Data(line.utf8)) as? [String: Any],
                  object["type"] as? String == "assistant",
                  let id = object["uuid"] as? String,
                  let message = object["message"] as? [String: Any],
                  let content = message["content"] as? [[String: Any]] else { return nil }
            let text = content.compactMap { $0["type"] as? String == "text" ? $0["text"] as? String : nil }.joined(separator: "\n\n")
            guard !text.isEmpty else { return nil }
            let timestamp = (object["timestamp"] as? String).flatMap { ISO8601DateFormatter().date(from: $0)?.timeIntervalSince1970 }
            return ProviderAgentEvent(sessionID: session, agentID: agent,
                activity: AgentActivity(id: "transcript:" + id, kind: .message, title: "Agent response", detail: text,
                    timestamp: (timestamp ?? Date().timeIntervalSince1970) * 1000))
        }
    }
}
