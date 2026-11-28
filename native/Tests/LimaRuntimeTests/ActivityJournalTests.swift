import Foundation
import Testing
import LimaNotes
import LimaProtocol
@testable import LimaRuntime

struct ActivityJournalTests {
    @Test(.timeLimit(.minutes(1))) func agentNoteEditsRestoreAndProtectLaterWork() async throws {
        let (runtime, dir) = try await workspaceRuntime()
        defer { try? FileManager.default.removeItem(at: dir) }
        let created = await call(runtime, "workspace.create", ["name": .string("Backlog")])
        let workspace = try #require(created.result?["id"]?.stringValue)
        let agent = CallContext(client: nil, origin: .mcp, workspaceID: workspace)
        let note = try await runtime.notes.create(title: "Backlog", kind: .classic, markdown: "Original launch notes")
        _ = try await runtime.journaledApply([.setMarkdown("23 open items")], to: note.id, author: .agent("mcp"), context: agent)
        let actions = await runtime.journal.list()
        let edit = try #require(actions.first)
        #expect(edit.kind == "note.edit" && edit.reversibility == .reversible && edit.agentName == "Backlog")
        // Restoring brings the note back and marks the action restored.
        let restored = await call(runtime, "journal.restore", ["id": .string(edit.id)])
        #expect(restored.result?["restored"]?.arrayValue?.count == 1, "\(String(describing: restored.result)) \(String(describing: restored.error))")
        #expect(try await runtime.notes.get(note.id).markdown == "Original launch notes")
        // An agent edit you then changed yourself comes back as a conflict.
        _ = try await runtime.journaledApply([.setMarkdown("Agent version")], to: note.id, author: .agent("mcp"), context: agent)
        _ = try await runtime.notes.apply([.setMarkdown("My later edit")], to: note.id, author: .user)
        let second = try #require(await runtime.journal.list().first { $0.restoredAt == nil && $0.kind == "note.edit" })
        let inspected = await call(runtime, "journal.inspect", ["id": .string(second.id)])
        #expect(inspected.result?["changedSince"]?.boolValue == true)
        let conflict = await call(runtime, "journal.restore", ["id": .string(second.id)])
        #expect(conflict.result?["conflicts"]?.arrayValue?.count == 1)
        #expect(try await runtime.notes.get(note.id).markdown == "My later edit", "nothing is overwritten without review")
        _ = await call(runtime, "journal.restore", ["id": .string(second.id), "force": .bool(true)])
        #expect(try await runtime.notes.get(note.id).markdown == "Original launch notes")
        // Agents can't read or restore the journal.
        #expect(await call(runtime, "journal.list", origin: .mcp, workspace: workspace).error != nil)
        #expect(await call(runtime, "journal.restore", ["id": .string(edit.id)], origin: .mcp, workspace: workspace).error != nil)
    }

    @Test(.timeLimit(.minutes(1))) func agentFileChangesInTheWorkspaceCanBeRestored() async throws {
        let (runtime, dir) = try await workspaceRuntime()
        defer { try? FileManager.default.removeItem(at: dir) }
        let created = await call(runtime, "workspace.create", ["name": .string("Site")])
        let workspace = try #require(created.result?["id"]?.stringValue)
        let folder = try #require(created.result?["directory"]?.stringValue)
        let file = URL(fileURLWithPath: folder).appendingPathComponent("index.html")
        try "<h1>One</h1>".write(to: file, atomically: true, encoding: .utf8)
        _ = await call(runtime, "journal.agentStep", ["step": .string("file"), "path": .string("index.html")], origin: .mcp, workspace: workspace)
        try "<h1>Two</h1>".write(to: file, atomically: true, encoding: .utf8)
        _ = await call(runtime, "journal.agentStep", ["step": .string("file"), "path": .string(file.path), "phase": .string("after")], origin: .mcp, workspace: workspace)
        // Outside the workspace: never read.
        _ = await call(runtime, "journal.agentStep", ["step": .string("file"), "path": .string("/etc/hosts")], origin: .mcp, workspace: workspace)
        _ = await call(runtime, "journal.agentStep", ["step": .string("command"), "command": .string("git push origin main"), "kind": .string("publish")], origin: .mcp, workspace: workspace)
        let actions = await runtime.journal.list()
        #expect(!actions.contains { $0.resource.id == "/etc/hosts" })
        #expect(actions.first { $0.kind == "shell.run" }?.reversibility == .rollback, "publishing is never shown as reversible")
        let change = try #require(actions.first { $0.kind == "file.change" })
        #expect(change.afterHash != nil)
        let restored = await call(runtime, "journal.restore", ["id": .string(change.id)])
        #expect(restored.result?["restored"]?.arrayValue?.count == 1)
        #expect(try String(contentsOf: file, encoding: .utf8) == "<h1>One</h1>")
    }

    @Test func hooksNameTheFilesAToolChanges() {
        #expect(ShellPolicy.files(inHookInput: .object(["tool_name": .string("Edit"), "tool_input": .object(["file_path": .string("/w/a.swift")])])) == ["/w/a.swift"])
        let patch = "*** Begin Patch\n*** Update File: src/app.js\n@@\n-a\n+b\n*** Add File: new.txt\n+x\n*** End Patch"
        #expect(ShellPolicy.files(inHookInput: .object(["tool_name": .string("apply_patch"), "tool_input": .object(["patch": .string(patch)])])) == ["src/app.js"])
        #expect(ShellPolicy.files(inHookInput: .object(["tool_name": .string("Bash"), "tool_input": .object(["command": .string("ls")])])).isEmpty)
    }
}
