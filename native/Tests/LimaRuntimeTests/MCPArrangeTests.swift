import Foundation
import Testing
@testable import LimaProtocol
@testable import LimaRuntime

/// Arranging (2026-12-18): apps may arrange tab folders, Notebook folders
/// and files in folders you choose, under their own switch, with Undo.

private func arrangeRuntime() async throws -> (Runtime, FakeBrowser, URL) {
    let (runtime, dir) = try await openRuntime()
    let browser = FakeBrowser()
    browser.install(on: runtime)
    return (runtime, browser, dir)
}

/// A chosen folder in a temporary place, stored by its real path.
private func chosenFolder() throws -> String {
    let base = URL(fileURLWithPath: NSTemporaryDirectory()).appendingPathComponent("lima-arrange-\(UUID().uuidString)")
    try FileManager.default.createDirectory(at: base, withIntermediateDirectories: true)
    return FileArrange.realpath(base.path)!
}

@Test(.timeLimit(.minutes(1))) func arrangingIsOffUntilTheUserTurnsItOn() async throws {
    let (runtime, browser, dir) = try await arrangeRuntime()
    defer { try? FileManager.default.removeItem(at: dir) }
    let app = try await TestApp.connect(runtime, name: "Claude")
    for (tool, arguments) in [("tabs_move", ["tab": JSONValue.string("t2"), "folder": .string("f1")]), ("folders_create", ["name": .string("Trip")]),
                              ("notes_folder_rename", ["folder": .string("Notes/Work"), "name": .string("Jobs")]), ("files_folders", [:])] {
        let refused = await app.tool(tool, arguments)
        #expect(refused.error?.code == .notAuthorized, "\(tool)")
        #expect(refused.error?.message.contains("Arranging") == true, "\(tool): \(refused.error?.message ?? "")")
    }
    #expect(!browser.requests.contains { MCPTools.browserArrange.contains($0) })
    // On, folders work, but files need a chosen folder too.
    #expect(await call(runtime, "mcp.access.arrange", ["arrange": .bool(true)]).ok)
    let moved = await app.tool("tabs_move", ["tab": .string("t2"), "folder": .string("f1")])
    #expect(moved.ok && browser.requests.contains("mcp.tabs.move"))
    let files = await app.tool("files_folders")
    #expect(files.error?.message.contains("chosen any folders") == true)
    // Apps can't turn it on, and a page can't name a folder (only the picker can).
    #expect(await call(runtime, "mcp.access.arrange", ["arrange": .bool(true)], origin: .mcp, session: app.session).error?.code == .notAuthorized)
}

@Test(.timeLimit(.minutes(1))) func arrangingChangesAreLoggedWithUndo() async throws {
    let (runtime, browser, dir) = try await arrangeRuntime()
    defer { try? FileManager.default.removeItem(at: dir) }
    runtime.browserCalls.responder = { kind, payload in
        if kind == "mcp.folders.create" { _ = try browser.respond(kind, payload); return .object(["id": .string("f9"), "grouped": .number(0)]) }
        return try browser.respond(kind, payload)
    }
    #expect(await call(runtime, "mcp.access.arrange", ["arrange": .bool(true)]).ok)
    let app = try await TestApp.connect(runtime, name: "Claude")
    #expect(await app.tool("folders_create", ["name": .string("Trip")]).ok)
    let log = try #require(await call(runtime, "mcp.access.activity", ["connection": .string("claude"), "kind": .string("arranged")]).result?.arrayValue)
    #expect(log.count == 1 && log[0]["canUndo"]?.boolValue == true && log[0]["change"]?.stringValue == "arranged")
    #expect(await call(runtime, "mcp.access.undo", ["id": log[0]["id"]!]).ok)
    #expect(browser.requests.contains("mcp.undo.arrange"))
}

@Test(.timeLimit(.minutes(1))) func filePathsStayInsideChosenFolders() async throws {
    let root = try chosenFolder()
    let outside = try chosenFolder()
    defer { try? FileManager.default.removeItem(atPath: root); try? FileManager.default.removeItem(atPath: outside) }
    let fm = FileManager.default
    try fm.createDirectory(atPath: root + "/Inbox", withIntermediateDirectories: false)
    try Data("a".utf8).write(to: URL(fileURLWithPath: root + "/Inbox/a.txt"))
    try Data("secret".utf8).write(to: URL(fileURLWithPath: outside + "/secret.txt"))
    try fm.createSymbolicLink(atPath: root + "/escape", withDestinationPath: outside)
    // A Finder alias to the outside folder.
    let alias = try URL(fileURLWithPath: outside).bookmarkData(options: .suitableForBookmarkFile)
    try URL.writeBookmarkData(alias, to: URL(fileURLWithPath: root + "/alias"))
    try Data("h".utf8).write(to: URL(fileURLWithPath: root + "/.hidden"))
    let roots = [root]

    #expect(throws: BridgeError.self) { try FileArrange.locate(root + "/../" + (outside as NSString).lastPathComponent + "/secret.txt", roots: roots) }
    #expect(throws: BridgeError.self) { try FileArrange.locate(root + "/Inbox/./a.txt", roots: roots) }
    #expect(throws: BridgeError.self) { try FileArrange.locate(root + "/escape/secret.txt", roots: roots) }
    #expect(throws: BridgeError.self) { try FileArrange.locate(root + "/escape", roots: roots) }
    #expect(throws: BridgeError.self) { try FileArrange.locate(root + "/alias", roots: roots) }
    #expect(throws: BridgeError.self) { try FileArrange.locate(root + "/.hidden", roots: roots) }
    #expect(throws: BridgeError.self) { try FileArrange.locate(outside + "/secret.txt", roots: roots) }
    #expect(throws: BridgeError.self) { try FileArrange.locate("Inbox/a.txt", roots: roots) }
    #expect(throws: BridgeError.self) { try FileArrange.locate(root + "x/a.txt", roots: roots) }
    #expect(try FileArrange.locate(root + "/Inbox/a.txt", roots: roots).exists)
    // Moving into a link, or a link itself, is refused; nothing outside changed.
    #expect(throws: BridgeError.self) { try FileArrange.move([root + "/Inbox/a.txt"], into: root + "/escape", roots: roots) }
    #expect(throws: BridgeError.self) { try FileArrange.move([root + "/escape"], into: root + "/Inbox", roots: roots) }
    #expect(throws: BridgeError.self) { try FileArrange.move([root], into: root + "/Inbox", roots: roots) }
    #expect(throws: BridgeError.self) { try FileArrange.trash([root], roots: roots) }
    #expect(fm.fileExists(atPath: outside + "/secret.txt") && !fm.fileExists(atPath: outside + "/a.txt"))
    // A chosen folder later swapped for a link stops counting.
    let swapped = try chosenFolder()
    try fm.removeItem(atPath: swapped)
    try fm.createSymbolicLink(atPath: swapped, withDestinationPath: outside)
    defer { try? fm.removeItem(atPath: swapped) }
    #expect(throws: BridgeError.self) { try FileArrange.locate(swapped + "/secret.txt", roots: [swapped]) }
    // Settings refuses home itself, Library and places outside home.
    #expect(throws: BridgeError.self) { try FileArrange.checkRoot("~") }
    #expect(throws: BridgeError.self) { try FileArrange.checkRoot("~/Library") }
    #expect(throws: BridgeError.self) { try FileArrange.checkRoot("/etc") }
    #expect(throws: BridgeError.self) { try FileArrange.checkRoot(outside) }
    // Listing leaves hidden items out and marks links.
    let listed = try FileArrange.list(root, roots: roots)
    let kinds = Dictionary(uniqueKeysWithValues: listed.compactMap { item in item["name"]?.stringValue.map { ($0, item["kind"]?.stringValue ?? "") } })
    #expect(kinds == ["Inbox": "folder", "escape": "link", "alias": "link"])
}

@Test(.timeLimit(.minutes(1))) func fileToolsMoveRenameAndTrashWithUndo() async throws {
    let (runtime, _, dir) = try await arrangeRuntime()
    let root = try chosenFolder()
    defer { try? FileManager.default.removeItem(at: dir); try? FileManager.default.removeItem(atPath: root) }
    let fm = FileManager.default
    try Data("invoice".utf8).write(to: URL(fileURLWithPath: root + "/invoice.pdf"))
    try Data("keep".utf8).write(to: URL(fileURLWithPath: root + "/notes.txt"))
    #expect(await call(runtime, "mcp.access.arrange", ["arrange": .bool(true)]).ok)
    try await runtime.mcpAccess.setFileFolders([root])
    let app = try await TestApp.connect(runtime, name: "Claude")
    let undoLast: () async throws -> Void = {
        let log = try #require(await call(runtime, "mcp.access.activity", ["connection": .string("claude"), "limit": .number(1)]).result?.arrayValue)
        let undone = await call(runtime, "mcp.access.undo", ["id": log[0]["id"]!])
        #expect(undone.ok, "\(undone.error?.message ?? "")")
    }

    #expect(await app.tool("files_create_folder", ["path": .string(root + "/2026")]).ok)
    #expect(await app.tool("files_move", ["paths": .array([.string(root + "/invoice.pdf")]), "into": .string(root + "/2026")]).ok)
    #expect(fm.fileExists(atPath: root + "/2026/invoice.pdf"))
    // Never replaces a file.
    try Data("other".utf8).write(to: URL(fileURLWithPath: root + "/2026/notes.txt"))
    let clash = await app.tool("files_move", ["paths": .array([.string(root + "/notes.txt")]), "into": .string(root + "/2026")])
    let kept = try String(contentsOfFile: root + "/2026/notes.txt", encoding: .utf8)
    #expect(clash.error != nil && kept == "other")
    try fm.removeItem(atPath: root + "/2026/notes.txt")
    // Undo the move.
    _ = await call(runtime, "mcp.access.activity", [:])
    let moves = try #require(await call(runtime, "mcp.access.activity", ["connection": .string("claude"), "tool": .string("files_move")]).result?.arrayValue)
    let done = try #require(moves.first { $0["result"]?.stringValue == "done" })
    #expect(await call(runtime, "mcp.access.undo", ["id": done["id"]!]).ok)
    #expect(fm.fileExists(atPath: root + "/invoice.pdf") && !fm.fileExists(atPath: root + "/2026/invoice.pdf"))

    #expect(await app.tool("files_rename", ["path": .string(root + "/notes.txt"), "name": .string("plan.txt")]).ok)
    #expect(fm.fileExists(atPath: root + "/plan.txt"))
    try await undoLast()
    #expect(fm.fileExists(atPath: root + "/notes.txt"))
    #expect(await app.tool("files_rename", ["path": .string(root + "/notes.txt"), "name": .string("../x.txt")]).error != nil)

    // Trash, never delete; Undo puts it back.
    let trashed = await app.tool("files_trash", ["paths": .array([.string(root + "/notes.txt")])])
    #expect(trashed.ok, "\(trashed.error?.message ?? "")")
    #expect(!fm.fileExists(atPath: root + "/notes.txt"))
    try await undoLast()
    #expect((try? String(contentsOfFile: root + "/notes.txt", encoding: .utf8)) == "keep")

    // Undo of a new folder removes it only while it's empty.
    let log = try #require(await call(runtime, "mcp.access.activity", ["connection": .string("claude"), "tool": .string("files_create_folder")]).result?.arrayValue)
    #expect(await call(runtime, "mcp.access.undo", ["id": log[0]["id"]!]).ok)
    #expect(!fm.fileExists(atPath: root + "/2026"))
}
