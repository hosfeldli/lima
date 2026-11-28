import Foundation
import Testing
@testable import LimaAgentSupervisor

struct AgentSandboxTests {
    @Test(.enabled(if: FileManager.default.isExecutableFile(atPath: AgentSandbox.executable)))
    func workspaceAgentsCantReadSecretsOrWriteOutsideTheirFolder() throws {
        let fm = FileManager.default
        let root = URL(fileURLWithPath: AgentSandbox.real(fm.temporaryDirectory.appendingPathComponent("sandbox-\(UUID().uuidString)").path))
        defer { try? fm.removeItem(at: root) }
        let home = root.appendingPathComponent("home"), workspace = root.appendingPathComponent("work")
        let ssh = home.appendingPathComponent(".ssh")
        let runtime = home.appendingPathComponent("Library/Application Support/Lima Browser/Runtime")
        for folder in [workspace, ssh, runtime.appendingPathComponent("run"), home.appendingPathComponent("Library/Application Support/Lima Browser/Profiles")] {
            try fm.createDirectory(at: folder, withIntermediateDirectories: true)
        }
        for file in [".ssh/id_ed25519", ".ssh/id_ed25519.pub", ".ssh/known_hosts", ".zshrc", "Library/Application Support/Lima Browser/Profiles/cookies.sqlite"] {
            try Data("x".utf8).write(to: home.appendingPathComponent(file))
        }
        let sandbox = AgentSandbox.workspace(directory: workspace, runtimeData: runtime, socket: runtime.appendingPathComponent("run/runtime.sock").path,
                                             home: home, temporary: workspace.path, systemTemporary: [])
        func run(_ script: String) throws -> Int32 {
            let process = Process()
            let command = try #require(sandbox.command(executable: "/bin/sh", arguments: ["-c", script]))
            process.executableURL = URL(fileURLWithPath: command.executable)
            process.arguments = command.arguments
            process.standardOutput = FileHandle.nullDevice
            process.standardError = FileHandle.nullDevice
            try process.run()
            process.waitUntilExit()
            return process.terminationStatus
        }
        let h = home.path
        #expect(try run("cat '\(h)/.ssh/id_ed25519'") != 0, "a private key stays unreadable")
        #expect(try run("cat '\(h)/Library/Application Support/Lima Browser/Profiles/cookies.sqlite'") != 0, "Lima's profile stays unreadable")
        #expect(try run("cat '\(h)/.ssh/known_hosts' '\(h)/.ssh/id_ed25519.pub'") == 0, "known hosts and public keys stay readable")
        #expect(try run("echo x >> '\(h)/.zshrc'") != 0, "nothing can be planted outside the workspace")
        #expect(try run("echo x > '\(workspace.path)/out.txt' && mkdir -p '\(workspace.path)/a/b'") == 0, "the workspace is writable")
        #expect(try run("touch '\(runtime.path)/run/probe'") == 0, "the runtime's socket folder stays reachable")
        #expect(try run("cat '\(h)/.zshrc'") == 0, "the rest of the disk stays readable")
    }
}

extension AgentSandboxTests {
    /// Helper agents work in Lima's runtime folder (browser-only helpers and
    /// git worktrees), which the sandbox otherwise hides.
    @Test(.enabled(if: FileManager.default.isExecutableFile(atPath: AgentSandbox.executable)))
    func helperAgentsCanWorkInsideLimasRuntimeFolder() throws {
        let fm = FileManager.default
        let root = URL(fileURLWithPath: AgentSandbox.real(fm.temporaryDirectory.appendingPathComponent("sandbox-\(UUID().uuidString)").path))
        defer { try? fm.removeItem(at: root) }
        let home = root.appendingPathComponent("home")
        let runtime = home.appendingPathComponent("Library/Application Support/Lima Browser/Runtime")
        let project = home.appendingPathComponent("project")
        try fm.createDirectory(at: runtime.appendingPathComponent("worktrees"), withIntermediateDirectories: true)
        try fm.createDirectory(at: project, withIntermediateDirectories: true)
        func git(_ args: [String], in folder: URL) throws {
            let process = Process()
            process.executableURL = URL(fileURLWithPath: "/usr/bin/git")
            process.arguments = ["-c", "user.name=Lima", "-c", "user.email=lima@example.com"] + args
            process.currentDirectoryURL = folder
            process.standardOutput = FileHandle.nullDevice
            process.standardError = FileHandle.nullDevice
            try process.run()
            process.waitUntilExit()
            #expect(process.terminationStatus == 0, "git \(args.joined(separator: " "))")
        }
        try git(["init", "-q"], in: project)
        try git(["commit", "-q", "--allow-empty", "-m", "start"], in: project)
        let worktree = runtime.appendingPathComponent("worktrees/helper")
        try git(["worktree", "add", "-q", worktree.path], in: project)
        let sandbox = AgentSandbox.workspace(directory: worktree, runtimeData: runtime, socket: runtime.appendingPathComponent("run/runtime.sock").path,
                                             home: home, temporary: worktree.path, systemTemporary: [])
        let process = Process()
        let script = "cd '\(worktree.path)' && ls >/dev/null && echo x > note.txt && git add note.txt && git -c user.name=Lima -c user.email=lima@example.com commit -qm note"
        let command = try #require(sandbox.command(executable: "/bin/sh", arguments: ["-c", script]))
        process.executableURL = URL(fileURLWithPath: command.executable)
        process.arguments = command.arguments
        process.currentDirectoryURL = worktree
        process.standardOutput = FileHandle.nullDevice
        let errors = Pipe()
        process.standardError = errors
        try process.run()
        process.waitUntilExit()
        let message = String(decoding: errors.fileHandleForReading.readDataToEndOfFile(), as: UTF8.self)
        #expect(process.terminationStatus == 0, "a helper reads, writes and commits in its worktree: \(message)")
    }
}
