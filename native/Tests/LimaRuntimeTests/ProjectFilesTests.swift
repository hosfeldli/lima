import Foundation
import LimaProtocol
import Testing
@testable import LimaRuntime

/// A project beside a private folder it must never reach.
private func project() throws -> (files: ProjectFiles, root: URL, outside: URL, all: URL) {
    let all = URL(fileURLWithPath: NSTemporaryDirectory()).appendingPathComponent("lima-project-\(UUID())")
    let root = all.appendingPathComponent("project"), outside = all.appendingPathComponent("private")
    for folder in [root.appendingPathComponent("src"), outside] { try FileManager.default.createDirectory(at: folder, withIntermediateDirectories: true) }
    try Data("hello project".utf8).write(to: root.appendingPathComponent("src/a.txt"))
    try Data("top secret".utf8).write(to: outside.appendingPathComponent("key"))
    return (try ProjectFiles(root: root.path), root, outside, all)
}

@discardableResult
private func git(_ root: URL, _ arguments: String...) throws -> Int32 {
    let process = Process()
    process.executableURL = URL(fileURLWithPath: "/usr/bin/git")
    process.arguments = ["-C", root.path, "-c", "user.name=Test", "-c", "user.email=test@example.com", "-c", "commit.gpgsign=false"] + arguments
    process.standardOutput = FileHandle.nullDevice
    process.standardError = FileHandle.nullDevice
    try process.run()
    process.waitUntilExit()
    return process.terminationStatus
}

@Test func pathsCannotNameAnythingOutside() throws {
    for path in ["/etc/passwd", "../private/key", "src/../../private", "~/x", "./src", ".git/config", "src/.GIT/hooks", "a\0b"] {
        #expect(throws: (any Error).self) { try ProjectFiles.parts(path) }
    }
    #expect(try ProjectFiles.parts("src//a.txt") == ["src", "a.txt"])
    for name in ["", "a/b", "..", "a:b", ".git"] { #expect(throws: (any Error).self) { try ProjectFiles.validName(name) } }
}

@Test func linksAreShownButNeverFollowed() throws {
    let (files, root, outside, all) = try project()
    defer { try? FileManager.default.removeItem(at: all) }
    let fm = FileManager.default
    try fm.createSymbolicLink(at: root.appendingPathComponent("folder-link"), withDestinationURL: outside)
    try fm.createSymbolicLink(at: root.appendingPathComponent("file-link"), withDestinationURL: outside.appendingPathComponent("key"))
    let kinds = Dictionary(uniqueKeysWithValues: try files.list("").entries.map { ($0.name, $0.kind) })
    #expect(kinds == ["src": "folder", "folder-link": "link", "file-link": "link"])

    #expect(throws: (any Error).self) { try files.list("folder-link") }
    for path in ["folder-link/key", "file-link"] { #expect(throws: (any Error).self) { try files.read(path, limit: 100) } }
    #expect(throws: (any Error).self) { try files.make("folder-link/new", folder: false) }
    #expect(throws: (any Error).self) { try files.move("src/a.txt", to: "folder-link/a.txt") }
    #expect(throws: (any Error).self) { try files.move("folder-link/key", to: "key") }
    #expect(throws: (any Error).self) { try files.trash("folder-link/key") }
    #expect(throws: (any Error).self) { try files.duplicate("file-link") }
    for path in ["file-link", "folder-link", "folder-link/key"] { #expect(throws: (any Error).self) { try files.located(path) } }
    #expect(try files.search("secret", contents: true).matches.isEmpty)
    #expect(try files.search("key", contents: false).matches.isEmpty)
    #expect(try fm.contentsOfDirectory(atPath: outside.path) == ["key"])

    // A link itself can be renamed; what it points to stays put.
    try files.move("file-link", to: "renamed-link")
    #expect(try String(contentsOf: outside.appendingPathComponent("key"), encoding: .utf8) == "top secret")
}

@Test func swappingAFolderForALinkNeverReachesOutside() async throws {
    let (files, root, outside, all) = try project()
    defer { try? FileManager.default.removeItem(at: all) }
    try Data("outside".utf8).write(to: outside.appendingPathComponent("a.txt"))
    let src = root.appendingPathComponent("src").path, spare = root.appendingPathComponent("spare").path
    let link = root.appendingPathComponent("link").path
    symlink(outside.path, link)
    let swapping = Task.detached {
        // Swap the real folder and the link as fast as possible.
        while !Task.isCancelled {
            rename(src, spare); rename(link, src)
            rename(src, link); rename(spare, src)
        }
    }
    var read = 0
    for number in 0..<4000 {
        if let data = try? files.read("src/a.txt", limit: 100).data {
            read += 1
            #expect(String(decoding: data, as: UTF8.self) == "hello project")
        }
        if number % 20 == 0 { try? files.make("src/made-\(number)", folder: false) }
    }
    swapping.cancel()
    await swapping.value
    #expect(read > 0, "some reads landed while the real folder was there")
    #expect(Set(try FileManager.default.contentsOfDirectory(atPath: outside.path)) == ["a.txt", "key"])
}

@Test func changesNeverOverwrite() throws {
    let (files, root, _, all) = try project()
    defer { try? FileManager.default.removeItem(at: all) }
    try files.make("notes.md", folder: false)
    try files.make("docs", folder: true)
    #expect(throws: (any Error).self) { try files.make("notes.md", folder: false) }
    #expect(throws: (any Error).self) { try files.move("notes.md", to: "src/a.txt") }
    #expect(throws: (any Error).self) { try files.move("docs", to: "docs/inside") }
    #expect(try String(decoding: files.read("src/a.txt", limit: 100).data, as: UTF8.self) == "hello project")
    #expect(try files.duplicate("src/a.txt") == "src/a copy.txt")
    #expect(try files.duplicate("src/a.txt") == "src/a copy 2.txt")
    #expect(try files.duplicate("src") == "src copy")
    try files.move("notes.md", to: "docs/notes.md")
    // Only the case changes.
    try files.move("docs/notes.md", to: "docs/Notes.md")
    #expect(try files.list("docs").entries.map(\.name) == ["Notes.md"])
    let (data, truncated) = try files.read("src/a.txt", limit: 5)
    #expect(String(decoding: data, as: UTF8.self) == "hello" && truncated)
    #expect(try files.search("HELLO", contents: true).matches.first { $0.entry.path == "src/a.txt" }?.line == "hello project")
    #expect(FileManager.default.fileExists(atPath: root.appendingPathComponent("src copy/a.txt").path))
}

@Test(.timeLimit(.minutes(1))) func pipesAndProgramsAreRefused() throws {
    let (files, root, _, all) = try project()
    defer { try? FileManager.default.removeItem(at: all) }
    mkfifo(root.appendingPathComponent("pipe").path, 0o600)
    #expect(try !files.list("").entries.contains { $0.name == "pipe" })
    #expect(throws: (any Error).self) { try files.read("pipe", limit: 10) }

    let script = root.appendingPathComponent("run")
    try Data("#!/bin/sh\n".utf8).write(to: script)
    #expect(ProjectFiles.opensSafely(script))
    try FileManager.default.setAttributes([.posixPermissions: 0o755], ofItemAtPath: script.path)
    #expect(!ProjectFiles.opensSafely(script))
    for name in ["a.command", "b.webloc", "c.SH"] {
        let file = root.appendingPathComponent(name)
        try Data().write(to: file)
        #expect(!ProjectFiles.opensSafely(file))
    }
    #expect(ProjectFiles.opensSafely(root.appendingPathComponent("src/a.txt")))
    #expect(!ProjectFiles.opensSafely(root.appendingPathComponent("missing.txt")))
}

@Test func gitStatusAndCountsComeFromGit() throws {
    let (_, root, _, all) = try project()
    defer { try? FileManager.default.removeItem(at: all) }
    #expect(try ProjectGit(root: root.path).branch() == nil)
    #expect(try ProjectGit(root: root.path).changes() == nil)
    try git(root, "init", "-b", "main")
    try Data("one\ntwo\n".utf8).write(to: root.appendingPathComponent("src/gone.txt"))
    try git(root, "add", ".")
    #expect(try git(root, "commit", "-m", "first") == 0)
    try Data("hello project\nmore\n".utf8).write(to: root.appendingPathComponent("src/a.txt"))
    try FileManager.default.removeItem(at: root.appendingPathComponent("src/gone.txt"))
    try Data("x\ny\n".utf8).write(to: root.appendingPathComponent("src/new file.txt"))

    let repository = ProjectGit(root: try ProjectFiles(root: root.path).root)
    #expect(try repository.branch() == "main")
    let states = Dictionary(uniqueKeysWithValues: try #require(try repository.changes()).files.map { ($0.path, $0.state) })
    #expect(states == ["src/a.txt": "modified", "src/gone.txt": "deleted", "src/new file.txt": "untracked"])
    // A project can be a folder inside a repository.
    let inner = ProjectGit(root: repository.root + "/src")
    #expect(Set(try #require(try inner.changes()).files.map(\.path)) == ["a.txt", "gone.txt", "new file.txt"])

    let gone = try repository.diff("src/gone.txt")
    #expect(gone.added == 0 && gone.removed == 2)
    let new = try repository.diff("src/new file.txt")
    #expect(new.added == 2 && new.removed == 0 && new.text.contains("+x"))
    #expect(throws: (any Error).self) { try repository.diff("../private/key") }
}

@Test func aProjectsGitSettingsNeverRunPrograms() throws {
    let (_, root, outside, all) = try project()
    defer { try? FileManager.default.removeItem(at: all) }
    let ran = all.appendingPathComponent("ran")
    let program = all.appendingPathComponent("program.sh")
    try Data("#!/bin/sh\ntouch '\(ran.path)'\ncat\n".utf8).write(to: program)
    try FileManager.default.setAttributes([.posixPermissions: 0o755], ofItemAtPath: program.path)
    try git(root, "init", "-b", "main")
    try git(root, "add", ".")
    try git(root, "commit", "-m", "first")
    func change() throws { try Data("changed \(UUID())\n".utf8).write(to: root.appendingPathComponent("src/a.txt")) }
    let repository = ProjectGit(root: try ProjectFiles(root: root.path).root)

    // These are turned off, so the project can still be compared.
    for key in ["core.fsmonitor", "diff.external", "core.pager"] { try git(root, "config", key, program.path) }
    try change()
    #expect(try repository.changes()?.files.map(\.path) == ["src/a.txt"])
    #expect(try repository.diff("src/a.txt").added == 1)
    #expect(!FileManager.default.fileExists(atPath: ran.path))

    // A filter would run on every comparison, even from an included file.
    try Data("* filter=run\n".utf8).write(to: root.appendingPathComponent(".gitattributes"))
    let included = outside.appendingPathComponent("config")
    try Data("[filter \"run\"]\n\tclean = \(program.path)\n".utf8).write(to: included)
    try git(root, "config", "include.path", included.path)
    try change()
    #expect(try repository.runsPrograms())
    #expect(try repository.changes() == nil)
    #expect(throws: (any Error).self) { try repository.diff("src/a.txt") }
    #expect(!FileManager.default.fileExists(atPath: ran.path))
    // The filter does run when nothing stops it, so this test means something.
    try git(root, "status")
    try git(root, "diff")
    #expect(FileManager.default.fileExists(atPath: ran.path))
}

@Test func anUntrackedLinkIsNeverCompared() throws {
    let (_, root, outside, all) = try project()
    defer { try? FileManager.default.removeItem(at: all) }
    try git(root, "init", "-b", "main")
    try FileManager.default.createSymbolicLink(at: root.appendingPathComponent("leak"), withDestinationURL: outside)
    try FileManager.default.createSymbolicLink(at: root.appendingPathComponent("leak.txt"), withDestinationURL: outside.appendingPathComponent("key"))
    let repository = ProjectGit(root: try ProjectFiles(root: root.path).root)
    for path in ["leak/key", "leak.txt"] {
        #expect((try? repository.diff(path))?.text.contains("top secret") != true)
    }
}

@Test(.timeLimit(.minutes(1))) func onlyTheUserHasTheExplorer() async throws {
    let (runtime, dir) = try await workspaceRuntime()
    defer { try? FileManager.default.removeItem(at: dir) }
    let created = await call(runtime, "workspace.create", ["name": .string("Explorer")])
    let id = try #require(created.result?["id"]?.stringValue)
    let directory = URL(fileURLWithPath: try #require(created.result?["directory"]?.stringValue))
    defer { try? FileManager.default.removeItem(at: directory) }
    try Data("hi".utf8).write(to: directory.appendingPathComponent("read me.txt"))

    let listed = await call(runtime, "project.list", ["id": .string(id)])
    #expect(listed.result?["entries"]?.arrayValue?.contains { $0["name"]?.stringValue == "read me.txt" } == true)
    #expect(await call(runtime, "project.read", ["id": .string(id), "path": .string("read me.txt")]).result?["text"]?.stringValue == "hi")
    // A worktree can only be one the project may use.
    #expect(await call(runtime, "project.list", ["id": .string(id), "worktree": .string(NSHomeDirectory())]).error != nil)
    for method in ["project.list", "project.read", "project.search", "project.changes", "project.diff", "project.worktrees",
                   "project.make", "project.move", "project.duplicate", "project.trash", "project.open"] {
        let params: JSONValue = .object(["id": .string(id), "path": .string("read me.txt"), "to": .string("x"), "query": .string("h")])
        #expect(await call(runtime, method, ["id": .string(id), "path": .string("read me.txt")], origin: .mcp).error != nil)
        let agent = CallContext(client: nil, origin: .mcp, workspaceID: id)
        #expect(await runtime.handle(BridgeRequest(id: "t", method: method, params: params), context: agent).error != nil)
    }
    #expect(FileManager.default.fileExists(atPath: directory.appendingPathComponent("read me.txt").path))
}
