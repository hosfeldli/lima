import Foundation
import LimaProtocol

/// Arranging tools (2026-12-18): apps may arrange the sidebar's tab folders,
/// the Notebook's folders and files in folders you choose on the Mac. They
/// sit under their own switch in Settings → Integrations → Arranging, off by
/// default. Each change is one step with Undo: a toast in the sidebar and a
/// line in Activity. Nothing here opens, closes, switches or reloads a tab,
/// and nothing deletes: files go to the Trash, and Undo puts them back.
extension MCPTools {
    static let arrangeTools: [MCPToolDefinition] = tabFolderTools + noteFolderTools + fileTools

    static let tabArgument = string("A tab id from tabs_list or tabs_search.")

    static let tabFolderTools: [MCPToolDefinition] = [
        MCPToolDefinition(
            name: "tabs_move", grant: .arrangeFolders, title: "Move a tab into a folder",
            description: "Move a tab into one of the user's sidebar tab folders (a folder id from folders_list). Needs the user's Arranging switch. The user can undo it.",
            properties: ["tab": tabArgument, "folder": string("A folder id from folders_list.")], required: ["tab", "folder"], hints: .changeAgain,
            output: out(["moved": type("boolean")], required: ["moved"])
        ) { call in
            let tab = try await describeTab(call, call.string("tab"))
            let title = tab["title"]?.stringValue ?? ""
            call.target = "tab " + quoted(title)
            try await call.require(.arrangeFolders, "move the tab \(quoted(title)) into a folder")
            let result = try await call.browser("mcp.tabs.move", ["id": tab["id"] ?? .null, "folder": .string(call.string("folder") ?? "")])
            if let run = result["run"]?.stringValue { call.undo = .object(["kind": .string("cleanup"), "run": .string(run)]) }
            let moved = result["moved"]?.boolValue == true
            call.toast = "Moved \(quoted(title))" + (result["folder"]?.stringValue.map { " into \($0)" } ?? "")
            return MCPResult(moved ? "Moved \(quoted(title)) into the folder. The user can undo it." : "\(quoted(title)) stayed where it is (it's pinned or already there).",
                             ["moved": .bool(moved)])
        },
        MCPToolDefinition(
            name: "folders_create", grant: .arrangeFolders, title: "Create a tab folder",
            description: "Make a sidebar tab folder, optionally moving tabs into it. Needs the user's Arranging switch. The user can undo it.",
            properties: ["name": string("The folder's name.", examples: ["Trip planning"], maxLength: 80),
                         "tabs": list("Tab ids to move into the new folder.", maxItems: 200)],
            required: ["name"], hints: .change,
            output: out(["id": type("string", nullable: true), "grouped": type("integer")], required: ["id", "grouped"])
        ) { call in
            let name = String((call.string("name") ?? "").prefix(80))
            call.target = "folder " + quoted(name)
            try await call.require(.arrangeFolders, "make the folder \(quoted(name))")
            let result = try await call.browser("mcp.folders.create", ["name": .string(name), "ids": .array(call.strings("tabs").map(JSONValue.string))])
            if let run = result["run"]?.stringValue { call.undo = .object(["kind": .string("cleanup"), "run": .string(run)]) }
            else if let id = result["id"]?.stringValue { call.undo = .object(["kind": .string("folderCreate"), "id": .string(id)]) }
            let grouped = result["grouped"]?.intValue ?? 0
            call.toast = "Made the folder \(quoted(name))" + (grouped > 0 ? " with \(plural(grouped, "tab"))" : "")
            return MCPResult("Made the folder \(quoted(name))" + (grouped > 0 ? " with \(plural(grouped, "tab"))." : "."),
                             ["id": result["id"] ?? .null, "grouped": .number(Double(grouped))])
        },
        MCPToolDefinition(
            name: "folders_rename", grant: .arrangeFolders, title: "Rename a tab folder",
            description: "Rename one of the user's sidebar tab folders. Needs the user's Arranging switch. The user can undo it.",
            properties: ["folder": string("A folder id from folders_list."), "name": string("The new name.", maxLength: 80)],
            required: ["folder", "name"], hints: .changeAgain,
            output: out(["id": type("string"), "from": type("string"), "name": type("string")], required: ["id", "from", "name"])
        ) { call in
            let name = String((call.string("name") ?? "").prefix(80))
            let id = call.string("folder") ?? ""
            call.target = "folder " + quoted(name)
            try await call.require(.arrangeFolders, "rename a folder to \(quoted(name))")
            let result = try await call.browser("mcp.folders.rename", ["id": .string(id), "name": .string(name)])
            let from = result["from"]?.stringValue ?? ""
            call.undo = .object(["kind": .string("folderRename"), "id": .string(id), "name": .string(from), "now": .string(name)])
            call.toast = "Renamed \(quoted(from)) to \(quoted(name))"
            return MCPResult("Renamed \(quoted(from)) to \(quoted(name)).", ["id": .string(id), "from": .string(from), "name": .string(name)])
        },
    ]

    static let noteFolderTools: [MCPToolDefinition] = [
        MCPToolDefinition(
            name: "notes_folder_move", grant: .arrangeFolders, title: "Move a note folder",
            description: "Move a Notebook folder (a path from notes_folders, such as Notes/Recipes) inside another folder, or to the top of Notes with into \"Notes\". "
                + "To make a folder, file a note into a new path with notes_organize. Needs the user's Arranging switch. The user can undo it.",
            properties: ["folder": string("The folder's path.", examples: ["Notes/Recipes"], maxLength: 400),
                         "into": string("The folder to put it in.", examples: ["Notes/Home", "Notes"], maxLength: 400)],
            required: ["folder", "into"], hints: .changeAgain,
            output: out(["folder": type("string")], required: ["folder"])
        ) { call in
            let folder = insideNotes(call.string("folder") ?? ""), into = insideNotes(call.string("into") ?? "")
            call.target = "note folder " + quoted(folder)
            try await call.require(.arrangeFolders, "move the note folder \(quoted(folder))")
            let result = try await call.browser("mcp.notes.folderMove", ["folder": .string(folder), "into": .string(into)])
            call.undo = .object(["kind": .string("noteFolderMove"), "guid": result["guid"] ?? .null, "parentGuid": result["from"] ?? .null])
            let now = result["path"]?.stringValue ?? ""
            call.toast = "Moved the note folder \(quoted((folder as NSString).lastPathComponent))"
            return MCPResult("Moved the note folder to Notes/\(now).", ["folder": .string("Notes/" + now)])
        },
        MCPToolDefinition(
            name: "notes_folder_rename", grant: .arrangeFolders, title: "Rename a note folder",
            description: "Rename a Notebook folder (a path from notes_folders). Needs the user's Arranging switch. The user can undo it.",
            properties: ["folder": string("The folder's path.", examples: ["Notes/Recipes"], maxLength: 400),
                         "name": string("The new name.", maxLength: 80)],
            required: ["folder", "name"], hints: .changeAgain,
            output: out(["folder": type("string")], required: ["folder"])
        ) { call in
            let folder = insideNotes(call.string("folder") ?? ""), name = String((call.string("name") ?? "").prefix(80))
            call.target = "note folder " + quoted(folder)
            try await call.require(.arrangeFolders, "rename the note folder \(quoted(folder))")
            let result = try await call.browser("mcp.notes.folderRename", ["folder": .string(folder), "name": .string(name)])
            call.undo = .object(["kind": .string("noteFolderRename"), "guid": result["guid"] ?? .null, "name": result["from"] ?? .null, "now": .string(name)])
            call.toast = "Renamed the note folder to \(quoted(name))"
            return MCPResult("Renamed the note folder to \(quoted(name)).", ["folder": .string("Notes/" + (result["path"]?.stringValue ?? name))])
        },
    ]

    static let fileEntry = out(["name": type("string"), "path": type("string"), "kind": type("string"), "size": type("integer"),
                                "modifiedAt": type("string")], required: ["name", "path", "kind"])

    static let fileTools: [MCPToolDefinition] = [
        MCPToolDefinition(
            name: "files_folders", grant: .arrangeFiles, title: "Folders you may arrange",
            description: "The folders on the user's Mac they chose for apps to arrange. Every files_ tool works only inside these. Needs the user's Arranging switch.",
            hints: .read, output: out(["folders": array(type("string"))], required: ["folders"])
        ) { call in
            call.target = "chosen folders"
            try await call.require(.arrangeFiles, "see the folders you chose")
            let roots = await call.runtime.mcpAccess.fileFolders()
            return MCPResult("\(plural(roots.count, "folder")): " + roots.joined(separator: ", ") + ".", ["folders": .array(roots.map(JSONValue.string))])
        },
        MCPToolDefinition(
            name: "files_list", grant: .arrangeFiles, title: "List a folder",
            description: "What a folder holds (names, kinds, sizes and dates; never a file's contents), inside a folder from files_folders. Hidden items aren't listed; links and aliases are listed but can't be moved.",
            properties: ["path": string("A full path inside a chosen folder.", maxLength: 1024)].merging(paging(limit: 200, maximum: 1000)) { $1 },
            required: ["path"], hints: .read,
            output: out(["items": array(fileEntry)].merging(pageOutput) { $1 }, required: ["items", "total", "nextCursor"])
        ) { call in
            let path = call.string("path") ?? ""
            call.target = path
            try await call.require(.arrangeFiles, "see what \(path) holds")
            let items = try FileArrange.list(path, roots: await call.runtime.mcpAccess.fileFolders())
            let page = try page(items, call, limit: 200)
            return MCPResult("\(plural(items.count, "item"))\(page.range).", ["items": .array(page.items)].merging(page.fields) { $1 })
        },
        MCPToolDefinition(
            name: "files_create_folder", grant: .arrangeFiles, title: "Make a folder",
            description: "Make a new folder inside a chosen folder. The user can undo it.",
            properties: ["path": string("The new folder's full path.", maxLength: 1024)], required: ["path"], hints: .change,
            output: out(["path": type("string")], required: ["path"])
        ) { call in
            let raw = call.string("path") ?? ""
            call.target = raw
            try await call.require(.arrangeFiles, "make the folder \(raw)")
            let path = try FileArrange.makeFolder(raw, roots: await call.runtime.mcpAccess.fileFolders())
            call.undo = .object(["kind": .string("fileFolder"), "path": .string(path)])
            call.toast = "Made the folder \(quoted((path as NSString).lastPathComponent))"
            return MCPResult("Made \(path).", ["path": .string(path)])
        },
        MCPToolDefinition(
            name: "files_move", grant: .arrangeFiles, title: "Move files",
            description: "Move files and folders into another folder, all inside chosen folders. Lima never replaces an existing file. The user can undo it.",
            properties: ["paths": list("Full paths to move.", maxItems: 200), "into": string("The folder to move them into.", maxLength: 1024)],
            required: ["paths", "into"], hints: .changeAgain,
            output: out(["moved": array(out(["from": type("string"), "to": type("string")], required: ["from", "to"]))], required: ["moved"])
        ) { call in
            let paths = call.strings("paths"), into = call.string("into") ?? ""
            call.target = paths.count == 1 ? paths[0] : "\(paths.count) items into \(into)"
            try await call.require(.arrangeFiles, "move files into \(into)")
            let moves = try FileArrange.move(paths, into: into, roots: await call.runtime.mcpAccess.fileFolders())
            call.undo = .object(["kind": .string("fileMove"), "moves": FileArrange.json(moves)])
            call.toast = "Moved \(moves.count == 1 ? quoted((moves[0].0 as NSString).lastPathComponent) : plural(moves.count, "item")) into \(quoted((into as NSString).lastPathComponent))"
            return MCPResult("Moved \(plural(moves.count, "item")). The user can undo it.",
                             ["moved": .array(moves.map { .object(["from": .string($0.0), "to": .string($0.1)]) })])
        },
        MCPToolDefinition(
            name: "files_rename", grant: .arrangeFiles, title: "Rename a file or folder",
            description: "Give a file or folder a new name in the same folder. Lima never replaces an existing file. The user can undo it.",
            properties: ["path": string("The full path.", maxLength: 1024), "name": string("The new name, without a folder.", maxLength: 255)],
            required: ["path", "name"], hints: .changeAgain,
            output: out(["path": type("string")], required: ["path"])
        ) { call in
            let path = call.string("path") ?? "", name = call.string("name") ?? ""
            call.target = path
            guard !name.contains("/"), !name.hasPrefix(".") else { throw BridgeError(.badRequest, "A name can't contain / or start with a dot.") }
            try await call.require(.arrangeFiles, "rename \(path)")
            let parent = (FileArrange.expand(path) as NSString).deletingLastPathComponent
            let moves = try FileArrange.move([path], to: parent + "/" + name, roots: await call.runtime.mcpAccess.fileFolders())
            call.undo = .object(["kind": .string("fileMove"), "moves": FileArrange.json(moves)])
            call.toast = "Renamed to \(quoted(name))"
            return MCPResult("Renamed to \(name). The user can undo it.", ["path": .string(moves.first?.1 ?? "")])
        },
        MCPToolDefinition(
            name: "files_trash", grant: .arrangeFiles, title: "Put files in the Trash",
            description: "Put files or folders in the Mac's Trash (never deleted). The user can undo it, which puts them back.",
            properties: ["paths": list("Full paths to put in the Trash.", maxItems: 50)], required: ["paths"], hints: .remove,
            output: out(["trashed": type("integer")], required: ["trashed"])
        ) { call in
            let paths = call.strings("paths")
            call.target = paths.count == 1 ? paths[0] : "\(paths.count) items"
            try await call.require(.arrangeFiles, "put \(plural(paths.count, "item")) in the Trash")
            let items = try FileArrange.trash(paths, roots: await call.runtime.mcpAccess.fileFolders())
            call.undo = .object(["kind": .string("fileTrash"), "items": FileArrange.json(items)])
            call.toast = "Put \(items.count == 1 ? quoted((items[0].0 as NSString).lastPathComponent) : plural(items.count, "item")) in the Trash"
            return MCPResult("Put \(plural(items.count, "item")) in the Trash. The user can undo it.", ["trashed": .number(Double(items.count))])
        },
    ]
}
