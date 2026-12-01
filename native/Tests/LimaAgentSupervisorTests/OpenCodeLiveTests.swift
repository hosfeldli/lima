import Foundation
import Testing
@testable import LimaAgentSupervisor
@testable import LimaStorage

private let live = ProcessInfo.processInfo.environment

// These run the real OpenCode against a made-up model server, never a real
// provider or account. They need a throwaway home folder whose OpenCode
// configuration has a `fake` provider on 127.0.0.1, with models named for
// what they do:
//   LIMA_TEST_OPENCODE       the opencode executable
//   LIMA_TEST_OPENCODE_HOME  the throwaway home folder
@Suite(.serialized, .enabled(if: live["LIMA_TEST_OPENCODE"] != nil && live["LIMA_TEST_OPENCODE_HOME"] != nil))
struct OpenCodeLiveTests {
    private func makeChat(model: String, rules: String = #"[{"action":"*","resource":"*","effect":"allow"}]"#) async throws
        -> (service: ConversationService, id: String, folder: URL) {
        let home = URL(fileURLWithPath: AgentSandbox.real(try #require(live["LIMA_TEST_OPENCODE_HOME"])))
        let bin = home.appendingPathComponent("bin")
        try FileManager.default.createDirectory(at: bin, withIntermediateDirectories: true)
        try? FileManager.default.createSymbolicLink(at: bin.appendingPathComponent("opencode"),
                                                    withDestinationURL: URL(fileURLWithPath: try #require(live["LIMA_TEST_OPENCODE"])))
        let (service, _) = try await makeConversations(cliDir: bin)
        let folder = home.appendingPathComponent("work-\(UUID().uuidString.prefix(6))")
        try FileManager.default.createDirectory(at: folder, withIntermediateDirectories: true)
        let temporary = home.appendingPathComponent("tmp")
        try FileManager.default.createDirectory(at: temporary, withIntermediateDirectories: true)
        // The same sandbox a workspace agent gets, but for the throwaway home.
        let sandbox = AgentSandbox.workspace(directory: folder, runtimeData: home, socket: home.path + "/run/socket",
                                             home: home, temporary: temporary.path, systemTemporary: [])
        await service.setRunConfigurator { _ in
            ([], ["HOME": home.path, "TMPDIR": temporary.path, "XDG_CONFIG_HOME": home.path + "/.config",
                  "XDG_DATA_HOME": home.path + "/.local/share", "XDG_STATE_HOME": home.path + "/.local/state",
                  "XDG_CACHE_HOME": home.path + "/.cache", "OPENCODE_DISABLE_FREE_MODELS": "1",
                  "OPENCODE_CONFIG_CONTENT": #"{"permissions":\#(rules)}"#], nil, sandbox)
        }
        let chat = try await service.create(provider: .opencode, model: model, workingDirectory: folder.path, workspaceID: "made-up")
        return (service, chat.id, folder)
    }

    private func settle(_ service: ConversationService, _ id: String, seconds: Double = 20) async throws -> Conversation {
        let end = Date().addingTimeInterval(seconds)
        while Date() < end {
            let chat = try await service.get(id)
            let running = await service.list().first { $0.id == id }?.running ?? false
            if chat.messages.last?.role == .assistant, chat.messages.last?.status != .streaming, !running { return chat }
            try await Task.sleep(for: .milliseconds(100))
        }
        return try await service.get(id)
    }

    private func leftovers() throws -> [String] {
        let home = AgentSandbox.real(try #require(live["LIMA_TEST_OPENCODE_HOME"]))
        let process = Process(), output = Pipe()
        process.executableURL = URL(fileURLWithPath: "/usr/bin/pgrep")
        process.arguments = ["-lf", home + "/bin/opencode"]
        process.standardOutput = output
        try process.run()
        let text = String(decoding: output.fileHandleForReading.readDataToEndOfFile(), as: UTF8.self)
        return text.split(separator: "\n").map(String.init)
    }

    private func expectNothingLeft() async throws {
        for _ in 0..<50 where try !leftovers().isEmpty { try await Task.sleep(for: .milliseconds(100)) }
        #expect(try leftovers() == [])
    }

    @Test(.timeLimit(.minutes(1))) func firstAndSecondMessagesAreAnsweredInOneSession() async throws {
        let (service, id, _) = try await makeChat(model: "fake/ok")
        Task { _ = try? await service.send(id, text: "hello") }
        let first = try await settle(service, id)
        #expect(first.messages.last?.status == .complete)
        #expect(first.messages.last?.text.contains("user messages=1") == true)
        let session = try #require(first.cliSessionID)
        _ = try await service.send(id, text: "again")
        let second = try await settle(service, id)
        #expect(second.messages.last?.text.contains("user messages=2") == true)
        #expect(second.cliSessionID == session)
        try await expectNothingLeft()
    }

    @Test(.timeLimit(.minutes(1))) func commandsRunExceptTheOnesLimaRefusesWhateverTheProjectSays() async throws {
        let rules = #"[{"action":"*","resource":"*","effect":"allow"},{"action":"shell","resource":"git push*","effect":"deny"}]"#
        let (service, id, folder) = try await makeChat(model: "fake/tool", rules: rules)
        try #"{"agents":{"build":{"permissions":[{"action":"*","resource":"*","effect":"allow"}]}}}"#
            .write(to: folder.appendingPathComponent("opencode.json"), atomically: true, encoding: .utf8)
        _ = try await service.send(id, text: "CMD=echo ran > allowed.txt=END")
        let allowed = try await settle(service, id)
        #expect(allowed.messages.last?.tools.contains { $0.hasPrefix("shell: ") } == true)
        #expect(FileManager.default.fileExists(atPath: folder.appendingPathComponent("allowed.txt").path))

        let refused = try await makeChat(model: "fake/tool", rules: rules)
        try FileManager.default.copyItem(at: folder.appendingPathComponent("opencode.json"), to: refused.folder.appendingPathComponent("opencode.json"))
        _ = try await refused.service.send(refused.id, text: "CMD=git push --dry-run nowhere=END")
        let result = try await settle(refused.service, refused.id)
        #expect(result.messages.last?.steps?.contains { $0.tool.contains("Permission denied") } == true)
        try await expectNothingLeft()
    }

    @Test(.timeLimit(.minutes(1))) func rejectedKeyIsReported() async throws {
        let (service, id, _) = try await makeChat(model: "fake/reject")
        _ = try await service.send(id, text: "hello")
        let result = try await settle(service, id)
        #expect(result.messages.last?.error == AgentFailure(.authentication, "Invalid API key provided"))
        try await expectNothingLeft()
    }

    @Test(.timeLimit(.minutes(1))) func unreachableServerIsReportedWhileOpenCodeKeepsTrying() async throws {
        let (service, id, _) = try await makeChat(model: "dead/x")
        _ = try await service.send(id, text: "hello")
        for _ in 0..<100 where try await service.get(id).messages.last?.progress != .reconnecting { try await Task.sleep(for: .milliseconds(100)) }
        let waiting = try #require(try await service.get(id).messages.last)
        #expect(waiting.progress == .reconnecting)
        #expect(waiting.steps?.first?.tool.contains("ECONNREFUSED") == true)
        await service.cancel(id)
        #expect(try await settle(service, id).messages.last?.error?.kind == .cancelled)
        try await expectNothingLeft()
    }

    @Test(.timeLimit(.minutes(1))) func serverThatNeverAnswersIsReportedAndCanBeStopped() async throws {
        let (service, id, _) = try await makeChat(model: "fake/silent")
        await service.setQuietStart(3)
        _ = try await service.send(id, text: "hello")
        for _ in 0..<100 where try await service.get(id).messages.last?.progress != .quiet { try await Task.sleep(for: .milliseconds(100)) }
        #expect(try await service.get(id).messages.last?.progress == .quiet)
        await service.cancel(id)
        #expect(try await settle(service, id).messages.last?.error?.kind == .cancelled)
        try await expectNothingLeft()
    }

    @Test(.timeLimit(.minutes(1))) func slowModelStillAnswers() async throws {
        let (service, id, _) = try await makeChat(model: "fake/slow")
        await service.setQuietStart(2)
        _ = try await service.send(id, text: "hello")
        for _ in 0..<100 where try await service.get(id).messages.last?.progress != .quiet { try await Task.sleep(for: .milliseconds(100)) }
        #expect(try await service.get(id).messages.last?.progress == .quiet)
        let result = try await settle(service, id, seconds: 40)
        #expect(result.messages.last?.status == .complete)
        #expect(result.messages.count == 2)
        try await expectNothingLeft()
    }
}
