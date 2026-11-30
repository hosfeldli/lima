import Foundation
import Testing
@testable import LimaAgentSupervisor
@testable import LimaStorage

@Test func claudeStreamParses() {
    var parser = AgentEventParser(provider: .claude)
    let lines = [
        #"{"type":"system","subtype":"init","session_id":"S1"}"#,
        #"{"type":"stream_event","event":{"type":"content_block_delta","delta":{"type":"text_delta","text":"po"}}}"#,
        #"{"type":"stream_event","event":{"type":"content_block_delta","delta":{"type":"text_delta","text":"ng"}}}"#,
        #"{"type":"assistant","message":{"content":[{"type":"text","text":"pong"}]}}"#,
        #"{"type":"result","subtype":"success","is_error":false,"result":"pong","session_id":"S1"}"#
    ]
    let events = lines.flatMap { parser.parse(line: $0) }
    #expect(events == [.session("S1"), .delta("po"), .delta("ng"), .completed(text: "pong")])
}

@Test func codexStreamParses() {
    var parser = AgentEventParser(provider: .codex)
    let lines = [
        #"{"type":"thread.started","thread_id":"T1"}"#,
        #"{"type":"item.completed","item":{"type":"reasoning","text":"thinking"}}"#,
        #"{"type":"item.completed","item":{"type":"agent_message","text":"pong"}}"#,
        #"{"type":"turn.completed","usage":{}}"#
    ]
    #expect(lines.flatMap { parser.parse(line: $0) } == [.session("T1"), .delta("pong"), .completed(text: "pong")])
}

@Test func codexStartupDiagnosticsDoNotBecomeToolCallsOrFailTheTurn() {
    var parser = AgentEventParser(provider: .codex)
    let messages = [
        #"{"type":"item.started","item":{"id":"notice-1","type":"error","message":"Refresh pending"}}"#,
        #"{"type":"item.completed","item":{"id":"notice-1","type":"error","message":"Refresh pending"}}"#,
        #"{"type":"item.completed","item":{"id":"notice-2","type":"error","message":"Integration unavailable"}}"#,
        #"{"type":"item.completed","item":{"id":"reply","type":"agent_message","text":"Ready"}}"#,
        #"{"type":"turn.completed","usage":{}}"#,
    ]
    #expect(messages.flatMap { parser.parse(line: $0) } == [
        .diagnostic("Refresh pending"), .diagnostic("Integration unavailable"),
        .delta("Ready"), .completed(text: "Ready"),
    ])
    let failure = parser.parse(line: #"{"type":"turn.failed","error":{"message":"Not logged in"}}"#)
    #expect(failure == [.failed(AgentFailure(.authentication, "Not logged in"))])
}

@Test func providerToolFailuresKeepTheirNamesAndReasons() {
    var claude = AgentEventParser(provider: .claude)
    _ = claude.parse(line: #"{"type":"assistant","message":{"content":[{"id":"tool-1","type":"tool_use","name":"Read","input":{}}]}}"#)
    #expect(claude.parse(line: #"{"type":"user","message":{"content":[{"type":"tool_result","tool_use_id":"tool-1","is_error":true,"content":[{"type":"text","text":"File not found"}]}]}}"#)
        .contains(.diagnostic("Read: File not found")))
    var codex = AgentEventParser(provider: .codex)
    _ = codex.parse(line: #"{"type":"item.started","item":{"id":"tool-1","type":"command_execution","command":"ls","status":"in_progress"}}"#)
    #expect(codex.parse(line: #"{"type":"item.completed","item":{"id":"tool-1","type":"command_execution","status":"failed","exit_code":2}}"#)
        .contains(.diagnostic("Shell: Exited with status 2.")))
    var opencode = AgentEventParser(provider: .opencode)
    #expect(opencode.parse(line: #"{"type":"tool_use","sessionID":"session-1","part":{"callID":"tool-1","tool":"read","state":{"status":"error","error":"File not found"}}}"#)
        .contains(.diagnostic("read: File not found")))
}

@Test func failuresAreClassified() {
    #expect(AgentFailure.classify("Error: Invalid API key · Please run /login").kind == .authentication)
    #expect(AgentFailure.classify("model 'gpt-9' not found").kind == .modelRejected)
    #expect(AgentFailure.classify("error: unexpected argument '--include-partial-messages'").kind == .incompatibleVersion)
    #expect(AgentFailure.classify("getaddrinfo ENOTFOUND api.anthropic.com").kind == .connection)
    #expect(AgentFailure.classify("boom", exitCode: 139).kind == .processCrashed)
}

@Test func quickAskArgumentsDisableToolsAndPersistence() {
    let request = AgentRunRequest(provider: .claude, prompt: "hi", model: "haiku", workingDirectory: URL(fileURLWithPath: "/tmp"), mode: .quickAsk)
    let args = AgentCommandLine.arguments(for: request)
    #expect(args.contains("--no-session-persistence"))
    #expect(args.firstIndex(of: "--tools").map { args[$0 + 1] } == "")
    let codex = AgentCommandLine.arguments(for: AgentRunRequest(provider: .codex, prompt: "hi", cliSessionID: "T1", workingDirectory: URL(fileURLWithPath: "/tmp"), mode: .chat))
    #expect(Array(codex.suffix(3)) == ["resume", "T1", "-"])
}

// MARK: Conversation service with fake CLIs

func fakeCLI(_ name: String, script: String) throws -> URL {
    let dir = URL(fileURLWithPath: NSTemporaryDirectory()).appendingPathComponent("lima-fakecli-\(UUID().uuidString)")
    try FileManager.default.createDirectory(at: dir, withIntermediateDirectories: true)
    let file = dir.appendingPathComponent(name)
    try ("#!/bin/sh\n" + script).write(to: file, atomically: true, encoding: .utf8)
    try FileManager.default.setAttributes([.posixPermissions: 0o755], ofItemAtPath: file.path)
    return dir
}

func makeConversations(cliDir: URL) async throws -> (ConversationService, URL) {
    let dir = URL(fileURLWithPath: NSTemporaryDirectory()).appendingPathComponent("lima-conv-\(UUID().uuidString)")
    let store = try EncryptedStore(directory: dir, keyProvider: FileKeyProvider(url: dir.appendingPathComponent("key")))
    let service = try await ConversationService(store: store, discovery: CLIDiscovery(searchPaths: [cliDir.path, "/usr/bin", "/bin"])) { _ in }
    return (service, dir)
}

func waitIdle(_ service: ConversationService, _ id: String) async throws -> Conversation {
    for _ in 0..<100 {
        let conversation = try await service.get(id)
        let running = await service.list().first { $0.id == id }?.running ?? false
        if conversation.messages.last?.status != .streaming && !running { return conversation }
        try await Task.sleep(for: .milliseconds(50))
    }
    return try await service.get(id)
}

@Test(.timeLimit(.minutes(1))) func shortProviderOutputArrivesWhileProcessIsStillRunning() async throws {
    let cli = try fakeCLI("codex", script: """
    cat >/dev/null
    echo '{"type":"thread.started","thread_id":"LIVE"}'
    echo '{"type":"turn.started"}'
    echo '{"type":"item.completed","item":{"type":"agent_message","text":"First reply"}}'
    for try in 1 2 3 4 5 6 7 8 9 10 11 12; do
      [ -f "$(dirname "$0")/finish" ] && break
      sleep 1
    done
    echo '{"type":"turn.completed"}'
    """)
    let (service, dir) = try await makeConversations(cliDir: cli)
    defer {
        try? FileManager.default.removeItem(at: cli)
        try? FileManager.default.removeItem(at: dir)
    }
    let conversation = try await service.create(provider: .codex, model: nil, workingDirectory: nil)
    _ = try await service.send(conversation.id, text: "hello")
    // Generous under a loaded test run; the fake CLI waits up to 12 s.
    for _ in 0..<200 {
        if try await service.get(conversation.id).messages.last?.text == "First reply" { break }
        try await Task.sleep(for: .milliseconds(40))
    }
    let live = try await service.get(conversation.id)
    #expect(live.messages.last?.status == .streaming)
    #expect(live.messages.last?.progress == .thinking)
    #expect(live.messages.last?.text == "First reply")
    try Data().write(to: cli.appendingPathComponent("finish"))
    let finished = try await waitIdle(service, conversation.id)
    #expect(finished.messages.last?.status == .complete)
}

@Test(.timeLimit(.minutes(1))) func conversationStreamsAndResumesSession() async throws {
    // Echoes the prompt and records the args it was called with.
    let cli = try fakeCLI("claude", script: """
    prompt=$(cat)
    echo "$@" >> "$(dirname "$0")/calls"
    echo '{"type":"system","subtype":"init","session_id":"SESSION-1"}'
    echo '{"type":"stream_event","event":{"type":"content_block_delta","delta":{"type":"text_delta","text":"echo: '"$prompt"'"}}}'
    echo '{"type":"result","subtype":"success","is_error":false,"result":"echo: '"$prompt"'"}'
    """)
    let (service, dir) = try await makeConversations(cliDir: cli)
    defer { try? FileManager.default.removeItem(at: dir) }
    let conversation = try await service.create(provider: .claude, model: nil, workingDirectory: NSTemporaryDirectory())
    _ = try await service.send(conversation.id, text: "hello")
    var result = try await waitIdle(service, conversation.id)
    #expect(result.messages.map(\.text) == ["hello", "echo: hello"])
    #expect(result.cliSessionID == "SESSION-1")

    _ = try await service.send(conversation.id, text: "again")
    result = try await waitIdle(service, conversation.id)
    #expect(result.messages.last?.text == "echo: again")
    let calls = try String(contentsOf: cli.appendingPathComponent("calls"), encoding: .utf8)
    #expect(calls.contains("--resume SESSION-1"))
}

@Test(.timeLimit(.minutes(1))) func failureStaysOnMessageAndRetryRecovers() async throws {
    let cli = try fakeCLI("codex", script: """
    cat >/dev/null
    marker="$(dirname "$0")/ok"
    if [ -f "$marker" ]; then
      echo '{"type":"thread.started","thread_id":"T9"}'
      echo '{"type":"item.completed","item":{"type":"agent_message","text":"recovered"}}'
      echo '{"type":"turn.completed"}'
    else
      echo "Error: Not logged in. Run codex login" >&2
      exit 1
    fi
    """)
    let (service, dir) = try await makeConversations(cliDir: cli)
    defer { try? FileManager.default.removeItem(at: dir) }
    let conversation = try await service.create(provider: .codex, model: nil, workingDirectory: nil)
    _ = try await service.send(conversation.id, text: "status?")
    let failed = try await waitIdle(service, conversation.id)
    #expect(failed.messages.count == 2)
    #expect(failed.messages[0].text == "status?")
    #expect(failed.messages[1].status == .failed)
    #expect(failed.messages[1].error?.kind == .authentication)

    try Data().write(to: cli.appendingPathComponent("ok"))
    _ = try await service.retry(conversation.id, assistantMessageID: failed.messages[1].id)
    let recovered = try await waitIdle(service, conversation.id)
    #expect(recovered.messages.map(\.text) == ["status?", "recovered"])
    #expect(recovered.messages[1].status == .complete)
}

@Test(.timeLimit(.minutes(1))) func missingCLIFailsGracefully() async throws {
    let empty = try fakeCLI("unrelated", script: "exit 0")
    let (service, dir) = try await makeConversations(cliDir: empty)
    defer { try? FileManager.default.removeItem(at: dir) }
    let conversation = try await service.create(provider: .opencode, model: nil, workingDirectory: nil)
    _ = try await service.send(conversation.id, text: "hi")
    let result = try await waitIdle(service, conversation.id)
    #expect(result.messages.last?.error?.kind == .missingExecutable)
}


@Test func codexReportsAnMCPToolAtStartWithoutRepeatingItAtCompletion() {
    var parser = AgentEventParser(provider: .codex)
    let events = parser.parse(line: #"{"type":"item.started","item":{"id":"tool1","type":"mcp_tool_call","server":"lima","tool":"workspace_open_tab","arguments":{"url":"https://example.com"}}}"#)
    #expect(events == [.tool(name: "mcp__lima__workspace_open_tab", detail: #"{"url":"https://example.com"}"#)])
    let completion = parser.parse(line: #"{"type":"item.completed","item":{"id":"tool1","type":"mcp_tool_call","server":"lima","tool":"workspace_open_tab"}}"#)
    #expect(completion.isEmpty)
}

@Test func usageLimitsAreRateLimitsWithTheirResetTime() throws {
    let zone = TimeZone(identifier: "America/New_York")!
    var calendar = Calendar(identifier: .gregorian)
    calendar.timeZone = zone
    let now = calendar.date(from: DateComponents(year: 2026, month: 11, day: 23, hour: 9, minute: 5))!
    let message = "You've hit your 5-hour limit · resets 12:20pm (America/New_York)"
    let failure = AgentFailure.classify(message)
    #expect(failure.kind == .rateLimited)
    #expect(failure.resetsAt != nil)
    let reset = try #require(AgentFailure.usageReset(in: message, now: now))
    #expect(reset == calendar.date(from: DateComponents(year: 2026, month: 11, day: 23, hour: 12, minute: 20)))
    // A time earlier in the day means tomorrow.
    let tomorrow = try #require(AgentFailure.usageReset(in: "Limit reached · resets 3am (America/New_York)", now: now))
    #expect(tomorrow == calendar.date(from: DateComponents(year: 2026, month: 11, day: 24, hour: 3)))
    let weekly = try #require(AgentFailure.usageReset(in: "Weekly limit reached ∙ resets Nov 27, 1am (America/New_York)", now: now))
    #expect(weekly == calendar.date(from: DateComponents(year: 2026, month: 11, day: 27, hour: 1)))
    #expect(AgentFailure.classify("Weekly limit reached ∙ resets Nov 27, 1am").kind == .rateLimited)
    let relative = try #require(AgentFailure.usageReset(in: "You've hit your usage limit. Try again in 2 hours 5 minutes.", now: now))
    #expect(relative == now.addingTimeInterval(7_500))
    #expect(AgentFailure.usageReset(in: "Rate limit exceeded", now: now) == nil)
}

@Test(.timeLimit(.minutes(1))) func usageLimitSwitchesToAnotherReadyProvider() async throws {
    let cli = try fakeCLI("claude", script: """
    cat >/dev/null
    echo '{"type":"result","subtype":"error_during_execution","is_error":true,"result":"Claude AI usage limit reached"}'
    exit 1
    """)
    let codex = cli.appendingPathComponent("codex")
    try """
    #!/bin/sh
    cat >/dev/null
    echo '{"type":"thread.started","thread_id":"T2"}'
    echo '{"type":"item.completed","item":{"type":"agent_message","text":"Codex here"}}'
    echo '{"type":"turn.completed"}'
    """.write(to: codex, atomically: true, encoding: .utf8)
    try FileManager.default.setAttributes([.posixPermissions: 0o755], ofItemAtPath: codex.path)
    let (service, dir) = try await makeConversations(cliDir: cli)
    defer {
        try? FileManager.default.removeItem(at: cli)
        try? FileManager.default.removeItem(at: dir)
    }
    await service.setFailover { failed, tried in
        [.codex, .opencode].first { $0 != failed && !tried.contains($0) }
    }
    let conversation = try await service.create(provider: .claude, model: nil, workingDirectory: NSTemporaryDirectory())
    _ = try await service.send(conversation.id, text: "hello")
    let result = try await waitIdle(service, conversation.id)
    #expect(result.provider == .codex)
    #expect(result.messages.map(\.text) == ["hello", "Codex here"])
    #expect(result.messages.last?.status == .complete)
    #expect(result.messages.last?.notice == "Claude Code reached its usage limit, so Lima switched to Codex.")

    let quick = await service.quickAsk(provider: .claude, model: nil, prompt: "hi") { _ in }
    #expect((try? quick.get()) == "Codex here")
}

@Test(.timeLimit(.minutes(1))) func usageLimitWithoutAnotherProviderStaysOnTheMessage() async throws {
    let cli = try fakeCLI("claude", script: """
    cat >/dev/null
    echo '{"type":"result","subtype":"error_during_execution","is_error":true,"result":"Claude AI usage limit reached"}'
    exit 1
    """)
    let (service, dir) = try await makeConversations(cliDir: cli)
    defer {
        try? FileManager.default.removeItem(at: cli)
        try? FileManager.default.removeItem(at: dir)
    }
    await service.setFailover { _, _ in nil }
    let conversation = try await service.create(provider: .claude, model: nil, workingDirectory: NSTemporaryDirectory())
    _ = try await service.send(conversation.id, text: "hello")
    let result = try await waitIdle(service, conversation.id)
    #expect(result.provider == .claude)
    #expect(result.messages.last?.status == .failed)
    #expect(result.messages.last?.error?.kind == .rateLimited)
}

@Test(.timeLimit(.minutes(1))) func companionThreadsRecordContextAndContinueAsChats() async throws {
    // Echoes its prompt so the test can see the context the follow-up carried.
    let cli = try fakeCLI("claude", script: """
    prompt=$(cat)
    printf '%s' "$prompt" > "$(dirname "$0")/prompt"
    echo '{"type":"result","subtype":"success","is_error":false,"result":"ok"}'
    """)
    let (service, dir) = try await makeConversations(cliDir: cli)
    defer {
        try? FileManager.default.removeItem(at: cli)
        try? FileManager.default.removeItem(at: dir)
    }
    let thread = try await service.create(provider: .claude, model: nil, workingDirectory: NSTemporaryDirectory(), companion: true)
    _ = try await service.record(thread.id, role: .user, text: "Plan a Tokyo trip")
    let handed = try await service.record(thread.id, role: .assistant, text: "Handed off to Tokyo trip.", taskIDs: ["t1"])
    #expect(handed.title == "Plan a Tokyo trip")
    #expect(handed.taskIDs == ["t1"])
    #expect(await service.list().first { $0.id == thread.id }?.companion == true)
    #expect(await service.list().first { $0.id == thread.id }?.preview == "Handed off to Tokyo trip.")

    _ = try await service.send(thread.id, text: "Add a day in Kyoto")
    let result = try await waitIdle(service, thread.id)
    #expect(result.messages.map(\.text) == ["Plan a Tokyo trip", "Handed off to Tokyo trip.", "Add a day in Kyoto", "ok"])
    let prompt = try String(contentsOf: cli.appendingPathComponent("prompt"), encoding: .utf8)
    #expect(prompt.contains("User: Plan a Tokyo trip") && prompt.contains("Assistant: Handed off to Tokyo trip."))
}

@Test(.timeLimit(.minutes(1))) func switchingProviderMidReplyRestartsTheReplyOnTheNewProvider() async throws {
    // Claude never finishes; Codex answers at once.
    let cli = try fakeCLI("claude", script: """
    cat >/dev/null
    sleep 30
    """)
    let codex = cli.appendingPathComponent("codex")
    try """
    #!/bin/sh
    cat >/dev/null
    echo '{"type":"thread.started","thread_id":"C1"}'
    echo '{"type":"item.completed","item":{"type":"agent_message","text":"from codex"}}'
    echo '{"type":"turn.completed"}'
    """.write(to: codex, atomically: true, encoding: .utf8)
    try FileManager.default.setAttributes([.posixPermissions: 0o755], ofItemAtPath: codex.path)
    let (service, dir) = try await makeConversations(cliDir: cli)
    defer {
        try? FileManager.default.removeItem(at: cli)
        try? FileManager.default.removeItem(at: dir)
    }
    let conversation = try await service.create(provider: .claude, model: nil, workingDirectory: NSTemporaryDirectory())
    _ = try await service.send(conversation.id, text: "Hello")
    #expect(try await service.get(conversation.id).messages.last?.status == .streaming)

    let switched = try await service.configure(conversation.id, provider: .codex, model: nil)
    #expect(switched.provider == .codex)
    #expect(switched.messages.filter { $0.role == .assistant }.count == 1)
    let result = try await waitIdle(service, conversation.id)
    #expect(result.messages.map(\.text) == ["Hello", "from codex"])
    #expect(result.messages.last?.notice == "Restarted this reply on Codex.")
}

@Test(.timeLimit(.minutes(1))) func messagesSentDuringAReplyQueueOrInterrupt() async throws {
    // A request ending in "slow" writes a little and then hangs; others
    // answer at once. (Earlier turns arrive as transcript above it.)
    let cli = try fakeCLI("claude", script: """
    prompt=$(cat | tail -n 1)
    case "$prompt" in
      *slow)
        echo '{"type":"stream_event","event":{"type":"content_block_delta","delta":{"type":"text_delta","text":"partial"}}}'
        sleep 30 ;;
      *) echo '{"type":"result","subtype":"success","is_error":false,"result":"done"}' ;;
    esac
    """)
    let (service, dir) = try await makeConversations(cliDir: cli)
    defer {
        try? FileManager.default.removeItem(at: cli)
        try? FileManager.default.removeItem(at: dir)
    }
    let conversation = try await service.create(provider: .claude, model: nil, workingDirectory: NSTemporaryDirectory())
    let id = conversation.id
    _ = try await service.send(id, text: "one slow")
    // Up to 10 s: with the whole suite running, the fake CLI can take over 2 s to start.
    for _ in 0..<500 where try await service.get(id).messages.last?.text.isEmpty != false { try await Task.sleep(for: .milliseconds(20)) }

    // Queued: waits behind the reply; can be taken back.
    let queued = try await service.send(id, text: "later")
    #expect(queued.messages.last?.status == .queued)
    let taken = try await service.unqueue(id, messageID: try #require(queued.messages.last?.id))
    #expect(!taken.messages.contains { $0.text == "later" })

    // Queued, then a second message interrupts: the reply stops and keeps
    // its text, the interrupting message runs first, the queued one after.
    _ = try await service.send(id, text: "afterwards")
    _ = try await service.send(id, text: "now please", mode: .interrupt)
    let result = try await waitIdle(service, id)
    #expect(result.messages.map(\.text) == ["one slow", "partial", "now please", "done", "afterwards", "done"])
    #expect(result.messages[1].error?.kind == .cancelled)
    #expect(result.messages.allSatisfy { $0.status != .queued })

    // Stopping hands back what never ran.
    _ = try await service.send(id, text: "again slow")
    _ = try await service.send(id, text: "never sent")
    #expect(await service.cancel(id) == ["never sent"])
    #expect(try await waitIdle(service, id).messages.contains { $0.text == "never sent" } == false)
}

@Test func stepsCountChangedLinesAndKeepToolImages() throws {
    var parser = AgentEventParser(provider: .claude)
    let edit = #"{"type":"assistant","message":{"content":[{"type":"tool_use","name":"Edit","input":{"file_path":"/w/a.swift","old_string":"a\nb","new_string":"a\nb\nc\nd"}}]}}"#
    #expect(parser.parse(line: edit).last == .change(added: 4, removed: 2))
    let write = #"{"type":"assistant","message":{"content":[{"type":"tool_use","name":"Write","input":{"file_path":"/w/b.txt","content":"one\ntwo\n"}}]}}"#
    #expect(parser.parse(line: write).last == .change(added: 2, removed: 0))
    let png = Data([0x89, 0x50, 0x4E, 0x47]).base64EncodedString()
    let shot = #"{"type":"user","message":{"content":[{"type":"tool_result","content":[{"type":"text","text":"ok"},{"type":"image","source":{"type":"base64","media_type":"image/png","data":"\#(png)"}}]}]}}"#
    #expect(parser.parse(line: shot) == [.image(data: Data([0x89, 0x50, 0x4E, 0x47]), type: "image/png")])
    #expect(AgentEventParser.diffCounts("--- a/x\n+++ b/x\n@@\n-old\n+new\n+more\n context") == (2, 1))
}

@Test func claudeTextAroundToolCallsStaysInParagraphs() {
    var parser = AgentEventParser(provider: .claude)
    let lines = [
        #"{"type":"stream_event","event":{"type":"content_block_start","content_block":{"type":"text"}}}"#,
        #"{"type":"stream_event","event":{"type":"content_block_delta","delta":{"type":"text_delta","text":"Let me check."}}}"#,
        #"{"type":"assistant","message":{"content":[{"type":"tool_use","name":"Bash","input":{"command":"ls"}}]}}"#,
        #"{"type":"stream_event","event":{"type":"content_block_start","content_block":{"type":"text"}}}"#,
        #"{"type":"stream_event","event":{"type":"content_block_delta","delta":{"type":"text_delta","text":"All done."}}}"#,
        #"{"type":"result","subtype":"success","result":"All done."}"#,
    ]
    let events = lines.flatMap { parser.parse(line: $0) }
    let streamed = events.compactMap { if case .delta(let text) = $0 { text } else { nil } }.joined()
    #expect(streamed == "Let me check.\n\nAll done.")
    #expect(events.last == .completed(text: "Let me check.\n\nAll done."), "the whole reply stays, not just its last block")
}

@Test func chosenEffortReachesClaudeAndCodexButNotOpenCode() {
    var request = AgentRunRequest(provider: .claude, prompt: "hi", workingDirectory: URL(fileURLWithPath: "/tmp"), mode: .chat)
    request.effort = "high"
    let claude = AgentCommandLine.arguments(for: request)
    #expect(claude.contains("--effort") && claude[claude.firstIndex(of: "--effort")! + 1] == "high")
    request.provider = .codex
    #expect(AgentCommandLine.arguments(for: request).contains("model_reasoning_effort=\"high\""))
    request.provider = .opencode
    #expect(!AgentCommandLine.arguments(for: request).joined().contains("high"))
    request.provider = .claude
    request.effort = "ludicrous"
    #expect(!AgentCommandLine.arguments(for: request).contains("--effort"), "unknown levels are dropped")
}

@Test func replyPreviewShowsAReportsSummaryNotItsJSON() {
    let reply = "Done.\n\n```lima-report\n{\"status\":\"completed\",\"summary\":\"Booked three hotels.\"}\n```"
    #expect(ConversationService.preview(reply) == "Booked three hotels.")
    #expect(ConversationService.preview("Here:\n```swift\nlet x = 1\n```\n**Ready** to ship") == "Here: Ready to ship")
    #expect(ConversationService.preview("```lima-report\n{broken\n```").isEmpty)
}

@Test func editsOutsideTheWorkingFolderAreListed() {
    let tools = ["Edit: /Users/me/project/src/a.swift", "Write: /Users/me/.zshrc", "Read: /etc/hosts",
                 "Bash: rm -rf /Users/me/other", "apply_patch: /Users/me/other/b.txt", "Write: /tmp/scratch.txt",
                 "Edit: /Users/me/project/../secrets.txt"]
    #expect(changesOutside(tools, folder: "/Users/me/project") == ["/Users/me/.zshrc", "/Users/me/other/b.txt", "/Users/me/secrets.txt"])
    #expect(RunLimits(maxSteps: 1, maxMinutes: 99_999) == RunLimits(maxSteps: 10, maxMinutes: 600))
}

@Test(.timeLimit(.minutes(1))) func outOfCreditRetriesByItselfWhenNoOtherProviderIsReady() async throws {
    // The first run is out of credit; the second succeeds.
    let cli = try fakeCLI("claude", script: """
    cat >/dev/null
    marker="$(dirname "$0")/ran"
    if [ ! -f "$marker" ]; then
      touch "$marker"
      echo '{"type":"result","subtype":"error_during_execution","is_error":true,"result":"Credit balance is too low"}'
      exit 1
    fi
    echo '{"type":"result","subtype":"success","is_error":false,"result":"done"}'
    """)
    let (service, dir) = try await makeConversations(cliDir: cli)
    defer {
        try? FileManager.default.removeItem(at: cli)
        try? FileManager.default.removeItem(at: dir)
    }
    await service.setFailover { _, _ in nil }
    await service.setAutoRetryDelay { _ in 0.3 }
    let conversation = try await service.create(provider: .claude, model: nil, workingDirectory: NSTemporaryDirectory())
    _ = try await service.send(conversation.id, text: "hello")
    var result = try await waitIdle(service, conversation.id)
    #expect(result.messages.last?.error?.kind == .rateLimited)
    #expect(result.messages.last?.retryAt != nil && result.messages.last?.autoRetries == 0)
    for _ in 0..<60 where result.messages.last?.status != .complete {
        try await Task.sleep(nanoseconds: 100_000_000)
        result = try await service.get(conversation.id)
    }
    #expect(result.messages.last?.status == .complete && result.messages.last?.text == "done")
    #expect(result.messages.filter { $0.role == .assistant }.count == 1, "the retry replaces the failed reply")
}

// MARK: Background work between turns

/// A Claude CLI that ends its reply with a background command pending, then
/// (once `release` exists) starts a follow-up turn in the same process.
private let backgroundCLI = """
cat >/dev/null
echo '{"type":"system","subtype":"init","session_id":"BG"}'
echo '{"type":"assistant","message":{"content":[{"type":"tool_use","id":"t1","name":"Bash","input":{"command":"make build","run_in_background":true}}]}}'
echo '{"type":"system","subtype":"background_tasks_changed","tasks":[{"task_id":"b1","description":"Build Lima","status":"running"}]}'
echo '{"type":"stream_event","event":{"type":"content_block_delta","delta":{"type":"text_delta","text":"I'"'"'ll continue once the build finishes."}}}'
echo '{"type":"result","subtype":"success","is_error":false,"result":"I'"'"'ll continue once the build finishes."}'
for try in $(seq 1 100); do [ -f "$(dirname "$0")/release" ] && break; sleep 0.1; done
[ -f "$(dirname "$0")/vanish" ] && exit 0
echo '{"type":"system","subtype":"background_tasks_changed","tasks":[]}'
echo '{"type":"system","subtype":"init","session_id":"BG"}'
echo '{"type":"stream_event","event":{"type":"content_block_delta","delta":{"type":"text_delta","text":"The build passed."}}}'
echo '{"type":"result","subtype":"success","is_error":false,"result":"The build passed."}'
"""

private func waitFor(_ service: ConversationService, _ id: String, _ check: (Conversation) -> Bool) async throws -> Conversation {
    for _ in 0..<200 {
        let conversation = try await service.get(id)
        if check(conversation) { return conversation }
        try await Task.sleep(for: .milliseconds(25))
    }
    return try await service.get(id)
}

@Test func claudeBackgroundTasksParse() {
    var parser = AgentEventParser(provider: .claude)
    let events = parser.parse(line: #"{"type":"system","subtype":"background_tasks_changed","tasks":[{"description":"Build","status":"running"},{"description":"Old","status":"completed"}]}"#)
    #expect(events == [.backgroundTasks(["Build"])])
}

@Test(.timeLimit(.minutes(1))) func replyWithBackgroundWorkWaitsAndContinuesInANewReply() async throws {
    let cli = try fakeCLI("claude", script: backgroundCLI)
    let (service, dir) = try await makeConversations(cliDir: cli)
    defer { try? FileManager.default.removeItem(at: cli); try? FileManager.default.removeItem(at: dir) }
    let conversation = try await service.create(provider: .claude, model: nil, workingDirectory: NSTemporaryDirectory())
    _ = try await service.send(conversation.id, text: "build it")
    let waiting = try await waitFor(service, conversation.id) { $0.waitingFor != nil }
    #expect(waiting.waitingFor?.tasks == ["Build Lima"])
    #expect(waiting.messages.last?.status == .complete)
    #expect(await service.list().first { $0.id == conversation.id }?.running == true)

    // A message sent meanwhile waits for the follow-up instead of starting a second run.
    _ = try await service.send(conversation.id, text: "then deploy")
    #expect(try await service.get(conversation.id).messages.last?.status == .queued)

    try Data().write(to: cli.appendingPathComponent("release"))
    let resumed = try await waitFor(service, conversation.id) { $0.messages.contains { $0.text == "The build passed." && $0.status == .complete } }
    let replies = resumed.messages.filter { $0.role == .assistant }
    #expect(replies.first?.text == "I'll continue once the build finishes.")
    #expect(replies.contains { $0.text == "The build passed." && $0.notice != nil })
    // The first wait is over (the queued message's own run may start another).
    #expect(resumed.waitingFor?.replyID != replies.first?.id)
    // Then the queued message runs (the fake CLI answers it the same way).
    let user = resumed.messages.firstIndex { $0.text == "then deploy" }
    let followUp = resumed.messages.firstIndex { $0.text == "The build passed." }
    #expect(user != nil && followUp != nil && followUp! < user!)
}

@Test(.timeLimit(.minutes(1))) func backgroundWaitThatEndsWithoutFollowUpSaysSo() async throws {
    let cli = try fakeCLI("claude", script: backgroundCLI)
    let (service, dir) = try await makeConversations(cliDir: cli)
    defer { try? FileManager.default.removeItem(at: cli); try? FileManager.default.removeItem(at: dir) }
    let conversation = try await service.create(provider: .claude, model: nil, workingDirectory: NSTemporaryDirectory())
    _ = try await service.send(conversation.id, text: "build it")
    _ = try await waitFor(service, conversation.id) { $0.waitingFor != nil }
    try Data().write(to: cli.appendingPathComponent("vanish"))
    try Data().write(to: cli.appendingPathComponent("release"))
    let ended = try await waitFor(service, conversation.id) { $0.waitingFor == nil }
    #expect(ended.messages.last?.text.contains("ended without a follow-up") == true)
    #expect(await service.list().first { $0.id == conversation.id }?.running == false)
}

@Test(.timeLimit(.minutes(1))) func stoppingABackgroundWaitEndsIt() async throws {
    let cli = try fakeCLI("claude", script: backgroundCLI)
    let (service, dir) = try await makeConversations(cliDir: cli)
    defer { try? FileManager.default.removeItem(at: cli); try? FileManager.default.removeItem(at: dir) }
    let conversation = try await service.create(provider: .claude, model: nil, workingDirectory: NSTemporaryDirectory())
    _ = try await service.send(conversation.id, text: "build it")
    _ = try await waitFor(service, conversation.id) { $0.waitingFor != nil }
    _ = await service.cancel(conversation.id)
    let ended = try await waitFor(service, conversation.id) { $0.waitingFor == nil }
    #expect(ended.messages.last?.text.contains("You stopped waiting") == true)
}

@Test(.timeLimit(.minutes(1))) func aWaitingChatRefusesASecondRunAndStopsWhenItsModelChanges() async throws {
    let cli = try fakeCLI("claude", script: backgroundCLI)
    let (service, dir) = try await makeConversations(cliDir: cli)
    defer { try? FileManager.default.removeItem(at: cli); try? FileManager.default.removeItem(at: dir) }
    let conversation = try await service.create(provider: .claude, model: nil, workingDirectory: NSTemporaryDirectory())
    _ = try await service.send(conversation.id, text: "build it")
    let waiting = try await waitFor(service, conversation.id) { $0.waitingFor != nil }
    #expect(await service.activeProcessRoots()[conversation.id]?.isEmpty == false)
    let request = try #require(waiting.messages.first { $0.role == .user })
    await #expect(throws: ConversationError.self) { try await service.edit(conversation.id, messageID: request.id, text: "other") }

    _ = try await service.configure(conversation.id, provider: .claude, model: "haiku")
    let ended = try await waitFor(service, conversation.id) { $0.waitingFor == nil }
    #expect(ended.messages.last?.text.contains("you switched the model") == true)
    #expect(await service.list().first { $0.id == conversation.id }?.running == false)
}

@Test(.timeLimit(.minutes(1))) func deletingAWaitingChatStopsItsProcess() async throws {
    let cli = try fakeCLI("claude", script: backgroundCLI)
    let (service, dir) = try await makeConversations(cliDir: cli)
    defer { try? FileManager.default.removeItem(at: cli); try? FileManager.default.removeItem(at: dir) }
    let conversation = try await service.create(provider: .claude, model: nil, workingDirectory: NSTemporaryDirectory())
    _ = try await service.send(conversation.id, text: "build it")
    _ = try await waitFor(service, conversation.id) { $0.waitingFor != nil }
    let pid = try #require(await service.activeProcessRoots()[conversation.id]?.first)
    try await service.delete(conversation.id)
    var alive = true
    for _ in 0..<200 where alive {
        alive = kill(pid, 0) == 0
        if alive { try await Task.sleep(for: .milliseconds(25)) }
    }
    #expect(!alive)
    #expect(await service.activeProcessRoots()[conversation.id] == nil)
}
