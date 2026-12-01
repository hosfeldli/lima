import Foundation
import Testing
@testable import LimaAgentSupervisor
@testable import LimaProtocol
@testable import LimaStorage

/// An `opencode` whose server works like version 2's: it prints one short
/// line and keeps running. `calls` lists what it was asked to do.
private func fakeOpenCode(_ options: String = "") throws -> URL {
    let dir = try fakeCLI("opencode", script: "exec /usr/bin/python3 \"$(dirname \"$0\")/fake.py\" \"$@\"\n")
    try #"""
    import sys, os, json, time, base64, threading, http.server, urllib.request
    here = os.path.dirname(os.path.abspath(__file__))
    options = """\#(options)""".split()
    def note(text):
        with open(here + "/calls", "a") as calls: calls.write(text + "\n")
    args = sys.argv[1:]
    if args[0] == "--version":
        print("opencode v1.9.0" if "old" in options else "opencode v2.4.2"); sys.exit(0)
    if args[0] == "serve":
        note("serve " + str(os.getpid()) + " " + " ".join(args[1:]))
        if "old" in options: print("Unrecognized flag: --stdio"); sys.exit(1)
        if "mute" in options: time.sleep(60)
        if "slow-start" in options: time.sleep(1.5)
        sessions = {}
        secret = "Basic " + base64.b64encode(("opencode:" + os.environ["OPENCODE_SERVER_PASSWORD"]).encode()).decode()
        class Handler(http.server.BaseHTTPRequestHandler):
            def log_message(self, *a): pass
            def reply(self, status, value=None):
                body = json.dumps(value).encode() if value is not None else b""
                self.send_response(status); self.send_header("Content-Length", str(len(body))); self.end_headers(); self.wfile.write(body)
            def handle_call(self):
                if self.headers.get("Authorization") != secret: return self.reply(401, {})
                body = json.loads(self.rfile.read(int(self.headers.get("Content-Length") or 0)) or b"{}")
                path, saved = self.path.split("?")[0], here + "/session"
                if path == "/api/info": return self.reply(200, {"pid": os.getpid(), "version": "2.4.2"})
                if path == "/api/session" and self.command == "POST":
                    if "slow-session" in options: note("opening"); time.sleep(1.5)
                    if "ignores-rules" in options: body.pop("permissions")
                    session = {"id": "ses_made_up", "permissions": body.get("permissions"), "location": body["location"]}
                elif path.startswith("/api/session/ses_made_up") and os.path.exists(saved):
                    session = json.load(open(saved))
                    if self.command == "PATCH": session.update(body)
                    elif self.command == "DELETE": os.remove(saved); note("deleted"); return self.reply(204)
                else: return self.reply(404, {})
                json.dump(session, open(saved, "w"))
                if self.command != "GET": note(self.command + " " + json.dumps(body, sort_keys=True))
                self.reply(204 if self.command == "PATCH" else 200, None if self.command == "PATCH" else {"data": session})
            do_GET = do_POST = do_PATCH = do_DELETE = handle_call
        server = http.server.ThreadingHTTPServer(("127.0.0.1", 0), Handler)
        threading.Thread(target=server.serve_forever, daemon=True).start()
        print(json.dumps({"url": "http://127.0.0.1:%d" % server.server_address[1]}), flush=True)
        sys.stdin.read()
        sys.exit(0)
    prompt = sys.stdin.read()
    note("run " + " ".join(a for a in args[1:] if not a.startswith("http")) + " <<< " + prompt.replace("\n", "|"))
    session = args[args.index("--session") + 1]
    def event(kind, **fields): print(json.dumps({"type": kind, "sessionID": session, **fields}), flush=True)
    if "slow" in options: time.sleep(1.5)
    if "waits" in options: time.sleep(60)
    event("step_start", part={})
    event("text", part={"text": "answered"})
    """#.write(to: dir.appendingPathComponent("fake.py"), atomically: true, encoding: .utf8)
    return dir
}

private func calls(_ dir: URL) -> [String] {
    (try? String(contentsOf: dir.appendingPathComponent("calls"), encoding: .utf8))?.split(separator: "\n").map(String.init) ?? []
}

private func serverRuns(_ dir: URL) -> Bool {
    calls(dir).filter { $0.hasPrefix("serve ") }.compactMap { Int32($0.split(separator: " ")[1]) }.contains { kill($0, 0) == 0 }
}

private func settled(_ service: ConversationService, _ id: String, seconds: Double = 20) async throws -> Conversation {
    let end = Date().addingTimeInterval(seconds)
    while Date() < end {
        let chat = try await service.get(id)
        if let last = chat.messages.last, last.role == .assistant, last.status != .streaming { return chat }
        try await Task.sleep(for: .milliseconds(50))
    }
    return try await service.get(id)
}

private func until(_ seconds: Double = 10, _ check: () async throws -> Bool) async rethrows -> Bool {
    let end = Date().addingTimeInterval(seconds)
    while Date() < end {
        if try await check() { return true }
        try? await Task.sleep(for: .milliseconds(50))
    }
    return false
}

// One at a time: most start several processes.
@Suite(.serialized) struct OpenCodeRunTests {
    // A running OpenCode server prints one short line and stays open. Waiting for
    // more output than that left every workspace chat waiting for its first reply.
    @Test(.timeLimit(.minutes(1))) func openCodeChatStartsWhileItsServerKeepsRunning() async throws {
        let cli = try fakeOpenCode()
        let (service, dir) = try await makeConversations(cliDir: cli)
        defer { try? FileManager.default.removeItem(at: dir); try? FileManager.default.removeItem(at: cli) }
        let rules = #"[{"action":"*","resource":"*","effect":"allow"},{"action":"shell","resource":"git push*","effect":"deny"}]"#
        await service.setRunConfigurator { _ in
            ([], ["OPENCODE_CONFIG_CONTENT": #"{"permissions":\#(rules)}"#], "Preamble.",
             AgentSandbox.workspace(directory: cli, runtimeData: dir, socket: dir.path + "/run/socket"))
        }
        let chat = try await service.create(provider: .opencode, model: nil, workingDirectory: cli.path)
        Task { _ = try? await service.send(chat.id, text: "first") }
        let first = try await settled(service, chat.id)
        #expect(first.messages.last?.text == "answered")
        #expect(first.cliSessionID == "ses_made_up")
        // The session has the refusals, but not the "allow everything".
        #expect(calls(cli).contains { $0.hasPrefix("POST") && $0.contains(#""permissions": [{"action": "shell", "effect": "deny", "resource": "git push*"}]"#) })

        // The next message continues the same session, with its rules set again.
        _ = try await service.send(chat.id, text: "second")
        _ = try await settled(service, chat.id)
        #expect(calls(cli).contains { $0.hasPrefix("PATCH") && $0.contains("git push*") })
        #expect(calls(cli).last == "run --format json --session ses_made_up --server <<< Preamble.||second")

        // If OpenCode no longer has the session, the whole chat goes with the message.
        try FileManager.default.removeItem(at: cli.appendingPathComponent("session"))
        _ = try await service.send(chat.id, text: "third")
        _ = try await settled(service, chat.id)
        #expect(calls(cli).last?.contains("Preamble.||Conversation so far:|User: first||Assistant: answered") == true)
        #expect(await until { !serverRuns(cli) })
    }

    @Test(.timeLimit(.minutes(1)), arguments: [("ignores-rules", "safety rules"), ("old", "Update to OpenCode 2")])
    func openCodeNeverRunsWithoutLimasRules(option: String, message: String) async throws {
        let cli = try fakeOpenCode(option)
        let (service, dir) = try await makeConversations(cliDir: cli)
        defer { try? FileManager.default.removeItem(at: dir); try? FileManager.default.removeItem(at: cli) }
        let chat = try await service.create(provider: .opencode, model: nil, workingDirectory: cli.path)
        _ = try await service.send(chat.id, text: "hello")
        let result = try await settled(service, chat.id)
        #expect(result.messages.last?.error?.kind == .incompatibleVersion)
        #expect(result.messages.last?.error?.message.contains(message) == true)
        guard case .failure(let failure) = await service.quickAsk(provider: .opencode, model: nil, prompt: "hello", onDelta: { _ in }) else {
            Issue.record("A quick question ran without Lima's rules"); return
        }
        #expect(failure.kind == .incompatibleVersion)
        #expect(!calls(cli).contains { $0.hasPrefix("run") })
        #expect(await until { !serverRuns(cli) })
    }

    @Test(.timeLimit(.minutes(1))) func openCodeServerThatNeverStartsIsReportedAndStopped() async throws {
        let cli = try fakeOpenCode("mute")
        defer { try? FileManager.default.removeItem(at: cli) }
        let request = AgentRunRequest(provider: .opencode, prompt: "hi", workingDirectory: cli, mode: .quickAsk)
        let result = await OpenCodeAgentServer.start(request: request, executable: cli.appendingPathComponent("opencode").path,
                                                     searchPath: ["/usr/bin", "/bin"], timeout: 2)
        guard case .failure(let failure) = result else { Issue.record("started"); return }
        #expect(failure.message.contains("more than 2 seconds"))
        #expect(await until { !serverRuns(cli) })
    }

    @Test(.timeLimit(.minutes(1))) func openCodeQuickQuestionsRefuseEveryToolAndLeaveNoSession() async throws {
        let cli = try fakeOpenCode()
        let (service, dir) = try await makeConversations(cliDir: cli)
        defer { try? FileManager.default.removeItem(at: dir); try? FileManager.default.removeItem(at: cli) }
        let answer = await service.quickAsk(provider: .opencode, model: nil, prompt: "hello", onDelta: { _ in })
        #expect(answer == .success("answered"))
        #expect(calls(cli).contains { $0.hasPrefix("POST") && $0.contains(#""permissions": [{"action": "*", "effect": "deny", "resource": "*"}]"#) })
        #expect(calls(cli).last == "deleted")
        #expect(await until { !serverRuns(cli) })
    }

    @Test(.timeLimit(.minutes(1))) func slowProviderIsReportedNotStoppedAndItsAnswerStillArrives() async throws {
        let cli = try fakeOpenCode("slow")
        let (service, dir) = try await makeConversations(cliDir: cli)
        defer { try? FileManager.default.removeItem(at: dir); try? FileManager.default.removeItem(at: cli) }
        await service.setQuietStart(0.3)
        let chat = try await service.create(provider: .opencode, model: nil, workingDirectory: cli.path)
        _ = try await service.send(chat.id, text: "hello")
        #expect(try await until { try await service.get(chat.id).messages.last?.progress == .quiet })
        let result = try await settled(service, chat.id)
        #expect(result.messages.map(\.text) == ["hello", "answered"])
        #expect(result.messages.last?.status == .complete)
        #expect(result.messages.last?.progress == nil)
    }

    @Test(.timeLimit(.minutes(1))) func quietRunCanBeTriedAgainOrStopped() async throws {
        let cli = try fakeOpenCode("waits")
        let (service, dir) = try await makeConversations(cliDir: cli)
        defer { try? FileManager.default.removeItem(at: dir); try? FileManager.default.removeItem(at: cli) }
        await service.setQuietStart(0.3)
        let chat = try await service.create(provider: .opencode, model: nil, workingDirectory: cli.path)
        _ = try await service.send(chat.id, text: "hello")
        #expect(try await until { try await service.get(chat.id).messages.last?.progress == .quiet })
        let stuck = try #require(try await service.get(chat.id).messages.last)
        let again = try await service.retry(chat.id, assistantMessageID: stuck.id)
        #expect(again.messages.count == 2)
        #expect(again.messages.last?.id != stuck.id)
        #expect(again.messages.last?.status == .streaming)
        await service.cancel(chat.id)
        let stopped = try await settled(service, chat.id)
        #expect(stopped.messages.last?.error?.kind == .cancelled)
        #expect(await until { !serverRuns(cli) })
    }

    @Test(.timeLimit(.minutes(1))) func runEndsWhenItsProcessExitsEvenIfAChildKeepsTheOutputOpen() async throws {
        // The child keeps the CLI's output open long after the CLI has finished.
        let cli = try fakeCLI("codex", script: """
        cat >/dev/null
        echo '{"type":"thread.started","thread_id":"T1"}'
        sleep 30 &
        echo $! > "$(dirname "$0")/child"
        echo '{"type":"item.completed","item":{"type":"agent_message","text":"last words"}}'
        exit 1
        """)
        defer {
            if let pid = (try? String(contentsOf: cli.appendingPathComponent("child"), encoding: .utf8)).flatMap({ Int32($0.trimmingCharacters(in: .whitespacesAndNewlines)) }) { kill(pid, SIGKILL) }
            try? FileManager.default.removeItem(at: cli)
        }
        let request = AgentRunRequest(provider: .codex, prompt: "hi", workingDirectory: cli, mode: .chat)
        let run = AgentRun(request: request, executable: cli.appendingPathComponent("codex").path, searchPath: ["/usr/bin", "/bin"])
        let started = Date()
        var events: [AgentStreamEvent] = []
        for await event in run.events { events.append(event) }
        #expect(Date().timeIntervalSince(started) < 15)
        #expect(events.contains(.delta("last words")))
        guard case .failed = events.last else { Issue.record("The run didn't end"); return }
    }

    @Test func openCodeSaysWhyNothingArrivesAndWhatWentWrong() {
        var parser = AgentEventParser(provider: .opencode)
        let retry = parser.parse(line: #"{"type":"retry","sessionID":"ses_1","attempt":2,"error":{"type":"provider.transport","message":"ECONNREFUSED: Unable to connect."}}"#)
        #expect(retry.contains(.progress(.reconnecting)))
        #expect(retry.contains(.diagnostic("OpenCode is trying the model again: ECONNREFUSED: Unable to connect.")))
        let text = parser.parse(line: #"{"type":"text","sessionID":"ses_1","part":{"text":"Back"}}"#)
        #expect(text == [.progress(.thinking), .delta("Back")])

        func failure(_ error: String) -> AgentFailure? {
            var parser = AgentEventParser(provider: .opencode)
            guard case .failed(let failure) = parser.parse(line: #"{"type":"error","sessionID":"ses_1","error":\#(error)}"#).last else { return nil }
            return failure
        }
        #expect(failure(#"{"type":"provider.auth","message":"The key was refused"}"#) == AgentFailure(.authentication, "The key was refused"))
        #expect(failure(#"{"type":"provider.no-route","message":"Model unavailable: a/b"}"#) == AgentFailure(.modelRejected, "Model unavailable: a/b"))
        #expect(failure(#"{"type":"provider.transport","message":"ECONNREFUSED"}"#)?.kind == .connection)
        #expect(failure(#"{"name":"ProviderError","data":{"message":"Version 1 wording"}}"#)?.message == "Version 1 wording")
    }

    @Test func openCodeNeverUsesTheBackgroundService() {
        var request = AgentRunRequest(provider: .opencode, prompt: "hi", cliSessionID: "ses_1", workingDirectory: URL(fileURLWithPath: "/tmp"), mode: .chat)
        #expect(AgentCommandLine.arguments(for: request) == ["run", "--format", "json", "--standalone", "--session", "ses_1"])
        request.extraArguments = ["--server", "http://127.0.0.1:1"]
        #expect(AgentCommandLine.arguments(for: request) == ["run", "--format", "json", "--session", "ses_1", "--server", "http://127.0.0.1:1"])
    }

    @Test func openCodeRulesFailClosed() {
        var request = AgentRunRequest(provider: .opencode, prompt: "hi", workingDirectory: URL(fileURLWithPath: "/tmp"), mode: .chat)
        #expect(OpenCodeRules.session(for: request) == OpenCodeRules.readOnly)
        request.sandbox = AgentSandbox.workspace(directory: URL(fileURLWithPath: "/tmp"), runtimeData: URL(fileURLWithPath: "/tmp"), socket: "/tmp/socket")
        #expect(OpenCodeRules.session(for: request) == nil)
        request.extraEnvironment["OPENCODE_CONFIG_CONTENT"] = "not JSON"
        #expect(OpenCodeRules.session(for: request) == nil)
        #expect(OpenCodeAgentServer.address(in: #"{"url":"http://127.0.0.1:4096"}"#)?.port == 4096)
        #expect(OpenCodeAgentServer.address(in: "server listening on http://127.0.0.1:4096")?.port == 4096)
        #expect(OpenCodeAgentServer.address(in: #"{"url":"http://example.com:80"}"#) == nil)
    }

    // Lima asks the server about its agents while a chat runs. Pressing Stop
    // closes it, and asking again just then used to end Lima's whole runtime.
    @Test(.timeLimit(.minutes(1))) func closedOpenCodeServerAnswersNothingInsteadOfCrashing() async throws {
        let cli = try fakeOpenCode()
        defer { try? FileManager.default.removeItem(at: cli) }
        let request = AgentRunRequest(provider: .opencode, prompt: "hi", workingDirectory: cli, mode: .quickAsk)
        for _ in 0..<5 {
            let server = try await OpenCodeAgentServer.start(request: request, executable: cli.appendingPathComponent("opencode").path,
                                                             searchPath: ["/usr/bin", "/bin"]).get()
            await withTaskGroup(of: Void.self) { group in
                for _ in 0..<20 { group.addTask { _ = await server.inventory(root: "ses_made_up") } }
                group.addTask { server.close() }
            }
            #expect(await server.inventory(root: "ses_made_up") == nil)
        }
        #expect(await until { !serverRuns(cli) })
    }

    // Without --standalone, OpenCode's lists start its background service, which
    // then runs any chat that doesn't name a server of its own.
    @Test func checkingOpenCodeNeverStartsItsBackgroundService() async throws {
        let cli = try fakeCLI("opencode", script: "echo \"$@\" >> \"$(dirname \"$0\")/calls\"\necho '[]'")
        defer { try? FileManager.default.removeItem(at: cli) }
        _ = await CLIDiscovery(searchPaths: [cli.path, "/usr/bin", "/bin"], probeTimeout: 30).isConfigured(.opencode)
        #expect(calls(cli).allSatisfy { $0.contains("--standalone") || $0 == "--version" }, "\(calls(cli))")
    }

    /// Waits until a chat's OpenCode server is starting, or opening its session.
    private func untilStarting(_ cli: URL, _ stage: String) async {
        #expect(await until { calls(cli).contains { stage == "slow-start" ? $0.hasPrefix("serve ") : $0 == "opening" } })
    }

    private func prompts(_ cli: URL) -> [String] {
        calls(cli).filter { $0.hasPrefix("run ") }.map { String($0.split(separator: "<<< ", maxSplits: 1).last ?? "") }
    }

    // Until its server is ready, a chat has nothing running to stop.
    @Test(.timeLimit(.minutes(1)), arguments: ["slow-start", "slow-session"], ["stop", "delete"])
    func endingAStartingOpenCodeChatStopsItsServerAndSendsNothing(stage: String, action: String) async throws {
        let cli = try fakeOpenCode(stage)
        let (service, dir) = try await makeConversations(cliDir: cli)
        defer { try? FileManager.default.removeItem(at: dir); try? FileManager.default.removeItem(at: cli) }
        let chat = try await service.create(provider: .opencode, model: nil, workingDirectory: cli.path)
        _ = try await service.send(chat.id, text: "first")
        await untilStarting(cli, stage)
        #expect(await service.list().first { $0.id == chat.id }?.running == true, "so Lima won't restart its runtime or archive the workspace")
        await #expect(throws: (any Error).self) { try await service.record(chat.id, role: .user, text: "meanwhile") }
        if action == "stop" { await service.cancel(chat.id) } else { try await service.delete(chat.id) }
        // Well before the server would have been ready.
        #expect(await until(1) { !serverRuns(cli) })
        try await Task.sleep(for: .seconds(2))
        #expect(prompts(cli) == [])
        #expect(!serverRuns(cli))
        if action == "stop" {
            #expect(try await service.get(chat.id).messages.last?.error?.kind == .cancelled)
            #expect(await service.list().first?.running == false)
        } else {
            #expect(await service.list().isEmpty)
        }
    }

    @Test(.timeLimit(.minutes(1)), arguments: ["slow-start", "slow-session"], [true, false])
    func messagesSentWhileOpenCodeStartsNeverRunTwice(stage: String, sendNow: Bool) async throws {
        let cli = try fakeOpenCode(stage)
        let (service, dir) = try await makeConversations(cliDir: cli)
        defer { try? FileManager.default.removeItem(at: dir); try? FileManager.default.removeItem(at: cli) }
        let chat = try await service.create(provider: .opencode, model: nil, workingDirectory: cli.path)
        _ = try await service.send(chat.id, text: "first")
        await untilStarting(cli, stage)
        let sent = try await service.send(chat.id, text: "second", mode: sendNow ? .interrupt : .queue)
        if !sendNow { #expect(sent.messages.last?.status == .queued) }
        let done = await until(20) {
            let messages = (try? await service.get(chat.id).messages) ?? []
            return messages.last?.text == "answered" && messages.last?.status == .complete && !messages.contains { $0.status == .queued }
        }
        #expect(done)
        if sendNow {
            // The first is never sent by itself. It's part of what came before.
            #expect(prompts(cli) == ["User: first||User: second"] || prompts(cli) == ["Conversation so far:|User: first||User: second"])
        } else {
            #expect(prompts(cli) == ["first", "second"])
        }
        #expect(await until { !serverRuns(cli) })
    }

    @Test(.timeLimit(.minutes(1))) func switchingProviderWhileOpenCodeStartsRunsOnlyTheNewOne() async throws {
        let cli = try fakeOpenCode("slow-start")
        let codex = cli.appendingPathComponent("codex")
        try """
        #!/bin/sh
        cat >/dev/null
        echo '{"type":"item.completed","item":{"type":"agent_message","text":"Codex here"}}'
        echo '{"type":"turn.completed"}'
        """.write(to: codex, atomically: true, encoding: .utf8)
        try FileManager.default.setAttributes([.posixPermissions: 0o755], ofItemAtPath: codex.path)
        let (service, dir) = try await makeConversations(cliDir: cli)
        defer { try? FileManager.default.removeItem(at: dir); try? FileManager.default.removeItem(at: cli) }
        let chat = try await service.create(provider: .opencode, model: nil, workingDirectory: cli.path)
        _ = try await service.send(chat.id, text: "first")
        await untilStarting(cli, "slow-start")
        _ = try await service.configure(chat.id, provider: .codex, model: nil)
        #expect(try await settled(service, chat.id).messages.last?.text == "Codex here")
        try await Task.sleep(for: .seconds(2))
        #expect(prompts(cli) == [])
        #expect(try await service.get(chat.id).messages.count == 2)
        #expect(!serverRuns(cli))
    }

    /// The rules a chat gets, which a test can tighten as turning Autonomous mode
    /// off does.
    private actor Mode {
        private(set) var autonomous = true
        private(set) var reads = 0
        /// Turns it off right after a turn has read the looser rules.
        private var afterRead: (@Sendable () async -> Void)?
        func turnOff() { autonomous = false }
        func after(_ action: @escaping @Sendable () async -> Void) { afterRead = action }

        func environment() async -> [String: String] {
            let denied = autonomous ? "" : #",{"action":"shell","resource":"git push*","effect":"deny"}"#
            let rules = #"[{"action":"*","resource":"*","effect":"allow"},{"action":"shell","resource":"pay*","effect":"deny"}\#(denied)]"#
            reads += 1
            if let action = afterRead { afterRead = nil; await action() }
            return ["OPENCODE_CONFIG_CONTENT": #"{"permissions":\#(rules)}"#]
        }
    }

    // The run must never keep the looser rules, whenever it read them: while
    // Lima reads them, while the server starts, or while the session opens.
    @Test(.timeLimit(.minutes(1)), arguments: ["reading", "slow-start", "slow-session"])
    func turningAutonomousModeOffWhileOpenCodeStartsUsesTheNewRules(stage: String) async throws {
        let cli = try fakeOpenCode(stage)
        let (service, dir) = try await makeConversations(cliDir: cli)
        defer { try? FileManager.default.removeItem(at: dir); try? FileManager.default.removeItem(at: cli) }
        let mode = Mode()
        await service.setRunConfigurator { _ in
            ([], await mode.environment(), nil, AgentSandbox.workspace(directory: cli, runtimeData: dir, socket: dir.path + "/run/socket"))
        }
        let chat = try await service.create(provider: .opencode, model: nil, workingDirectory: cli.path, workspaceID: "made-up")
        if stage == "reading" {
            await mode.after {
                await mode.turnOff()
                await service.stopOpenCodeRunsWithOldRules()
            }
            _ = try await service.send(chat.id, text: "first")
        } else {
            _ = try await service.send(chat.id, text: "first")
            await untilStarting(cli, stage)
            await mode.turnOff()
            await service.stopOpenCodeRunsWithOldRules()
        }
        let result = try await settled(service, chat.id)
        #expect(result.messages.last?.text == "answered")
        #expect(prompts(cli) == ["first"], "sent once")
        let opened = try #require(calls(cli).lastIndex { $0.hasPrefix("POST") })
        let sent = try #require(calls(cli).firstIndex { $0.hasPrefix("run ") })
        #expect(opened < sent && calls(cli)[opened].contains("git push*"))
        #expect(await until { !serverRuns(cli) })
    }

    @Test(.timeLimit(.minutes(1))) func turningAutonomousModeOffStopsOnlyOpenCodeRunsWithLooserRules() async throws {
        let cli = try fakeOpenCode("waits")
        let (service, dir) = try await makeConversations(cliDir: cli)
        defer { try? FileManager.default.removeItem(at: dir); try? FileManager.default.removeItem(at: cli) }
        let loose = Mode(), strict = Mode()
        await strict.turnOff()
        let affected = try await service.create(provider: .opencode, model: nil, workingDirectory: cli.path, workspaceID: "loose")
        let other = try await service.create(provider: .opencode, model: nil, workingDirectory: cli.path, workspaceID: "strict")
        await service.setRunConfigurator { chat in
            ([], await (chat.workspaceID == "loose" ? loose : strict).environment(), nil,
             AgentSandbox.workspace(directory: cli, runtimeData: dir, socket: dir.path + "/run/socket"))
        }
        _ = try await service.send(affected.id, text: "loose")
        _ = try await service.send(other.id, text: "strict")
        #expect(await until { prompts(cli).count == 2 })
        // A change that takes nothing away stops nothing.
        await service.stopOpenCodeRunsWithOldRules()
        #expect(await service.list().allSatisfy(\.running))
        await loose.turnOff()
        await service.stopOpenCodeRunsWithOldRules()
        #expect(try await settled(service, affected.id).messages.last?.error?.kind == .cancelled)
        #expect(await service.list().first { $0.id == other.id }?.running == true)
        await service.cancel(other.id)
        #expect(await until { !serverRuns(cli) })
    }

    // What's left of a deleted workspace has no sandbox.
    @Test(.timeLimit(.minutes(1))) func openCodeNeverRunsAWorkspaceChatWithoutItsSandbox() async throws {
        let cli = try fakeOpenCode()
        let (service, dir) = try await makeConversations(cliDir: cli)
        defer { try? FileManager.default.removeItem(at: dir); try? FileManager.default.removeItem(at: cli) }
        await service.setRunConfigurator { _ in ([], [:], nil, nil) }
        let chat = try await service.create(provider: .opencode, model: nil, workingDirectory: cli.path, workspaceID: "deleted")
        _ = try await service.send(chat.id, text: "hello")
        #expect(try await settled(service, chat.id).messages.last?.error?.message.contains("sandbox") == true)
        #expect(calls(cli) == [])
    }

    private final class Shown: @unchecked Sendable {
        private let lock = NSLock()
        private var latest: Conversation?
        func show(_ event: ConversationEvent) { if case .updated(let chat) = event { lock.withLock { latest = chat } } }
        var chat: Conversation? { lock.withLock { latest } }
    }

    @Test(.timeLimit(.minutes(1))) func replyIsNeverLeftWorkingWhenSavingFails() async throws {
        let cli = try fakeOpenCode("ignores-rules slow-start")
        let dir = URL(fileURLWithPath: NSTemporaryDirectory()).appendingPathComponent("lima-conv-\(UUID().uuidString)")
        defer { try? FileManager.default.removeItem(at: dir); try? FileManager.default.removeItem(at: cli) }
        let store = try EncryptedStore(directory: dir, keyProvider: FileKeyProvider(url: dir.appendingPathComponent("key")))
        let shown = Shown()
        let service = try await ConversationService(store: store, discovery: CLIDiscovery(searchPaths: [cli.path, "/usr/bin", "/bin"])) { shown.show($0) }
        let chat = try await service.create(provider: .opencode, model: nil, workingDirectory: cli.path)
        _ = try await service.send(chat.id, text: "hello")
        await untilStarting(cli, "slow-start")
        // Saving fails from here on.
        let database = try #require(try FileManager.default.contentsOfDirectory(at: dir, includingPropertiesForKeys: nil).first { ["sqlite", "db"].contains($0.pathExtension) })
        let sqlite = Process()
        sqlite.executableURL = URL(fileURLWithPath: "/usr/bin/sqlite3")
        sqlite.arguments = [database.path, "CREATE TRIGGER full BEFORE INSERT ON records BEGIN SELECT RAISE(ABORT, 'made-up full disk'); END;"]
        try sqlite.run()
        sqlite.waitUntilExit()
        #expect(sqlite.terminationStatus == 0)

        #expect(await until { shown.chat?.messages.last?.status == .failed })
        #expect(await service.list().first?.running == false)
        let failed = try #require(try await service.get(chat.id).messages.last)
        await #expect(throws: (any Error).self) { try await service.retry(chat.id, assistantMessageID: failed.id) }
        #expect(try await service.get(chat.id).messages.contains { $0.status == .streaming } == false)
        #expect(shown.chat?.messages.contains { $0.status == .streaming } == false)
        #expect(await service.list().first?.running == false)
        #expect(await until { !serverRuns(cli) })
    }

    // No one is there to press Stop, so a helper's or a schedule's run that gives
    // no sign is restarted once, then fails. One that someone watches carries on.
    @Test(.timeLimit(.minutes(1)), arguments: [true, false]) func onlyAnUnattendedRunIsStoppedForGivingNoSign(unattended: Bool) async throws {
        let cli = try fakeCLI("claude", script: "echo run >> \"$(dirname \"$0\")/runs\"\nsleep 3\necho '{\"type\":\"result\",\"result\":\"late answer\"}'")
        let (service, dir) = try await makeConversations(cliDir: cli)
        defer { try? FileManager.default.removeItem(at: dir); try? FileManager.default.removeItem(at: cli) }
        await service.setQuietStart(0.2)
        await service.setUnattendedStart(1)
        await service.setUnattended { _ in unattended }
        let chat = try await service.create(provider: .claude, model: nil, workingDirectory: cli.path)
        _ = try await service.send(chat.id, text: "hello")
        #expect(try await until { try await service.get(chat.id).messages.last?.quietNote != nil })
        let result = try await settled(service, chat.id)
        let runs = (try? String(contentsOf: cli.appendingPathComponent("runs"), encoding: .utf8))?.split(separator: "\n").count
        if unattended {
            #expect(result.messages.last?.error?.kind == .processCrashed)
            #expect(runs == 2)
        } else {
            #expect(result.messages.last?.text == "late answer")
            #expect(runs == 1)
        }
        #expect(result.messages.last?.quietNote == nil)
    }

    @Test(.timeLimit(.minutes(1)), arguments: [CLIProvider.claude, .codex, .opencode]) func theTimeLimitEndsEveryRunEvenOneThatNeverAnswers(provider: CLIProvider) async throws {
        let cli = provider == .opencode ? try fakeOpenCode("waits") : try fakeCLI(provider.rawValue, script: "exec sleep 60")
        let (service, dir) = try await makeConversations(cliDir: cli)
        defer { try? FileManager.default.removeItem(at: dir); try? FileManager.default.removeItem(at: cli) }
        await service.setMinute(0.5)
        await service.setLimits(RunLimits(maxSteps: 10, maxMinutes: 2))
        let chat = try await service.create(provider: provider, model: nil, workingDirectory: cli.path)
        _ = try await service.send(chat.id, text: "hello")
        let result = try await settled(service, chat.id)
        // Failed, not a finished reply: a task waiting for it must not move on.
        #expect(result.messages.last?.status == .failed)
        #expect(result.messages.last?.error?.message.contains("the most one run may take") == true)
        #expect(result.messages.count == 2)
        #expect(await service.list().first?.running == false)
    }
}
