import Darwin
import Foundation
import LimaProtocol

/// Files on the Mac that connected apps may arrange (2026-12-18): only
/// inside folders you chose in Settings → Integrations → Arranging, and
/// only by listing, making folders, moving, renaming and putting things in
/// the Trash. Nothing is ever deleted: every change has Undo.
///
/// Confinement (docs/architecture/mcp-server.md, "Arranging files"):
/// - a chosen folder is stored by its real path, and is checked again on
///   every call (a folder replaced by a link stops counting);
/// - paths are absolute (or `~/…`), with no `..` or `.` parts;
/// - every part below the chosen folder is looked at with lstat: a symbolic
///   link or a Finder alias anywhere on the way is refused, so nothing
///   leads outside;
/// - hidden items (names starting with a dot) are never listed or touched;
/// - a chosen folder itself can't be moved, renamed or put in the Trash.
enum FileArrange {
    static let maxPath = 1024

    struct Located: Sendable {
        let path: String
        let root: String
        let exists: Bool
        let isDirectory: Bool
    }

    static var home: String { realpath(FileManager.default.homeDirectoryForCurrentUser.path) ?? NSHomeDirectory() }

    static func realpath(_ path: String) -> String? {
        guard let resolved = Darwin.realpath(path, nil) else { return nil }
        defer { free(resolved) }
        return String(cString: resolved)
    }

    static func expand(_ path: String) -> String {
        if path == "~" { return home }
        if path.hasPrefix("~/") { return home + String(path.dropFirst(1)) }
        return path
    }

    /// Folders you may never choose: home itself, Library, the Trash, and
    /// anything outside your home folder.
    static func checkRoot(_ raw: String) throws -> String {
        let path = expand(raw.trimmingCharacters(in: .whitespacesAndNewlines))
        guard path.hasPrefix("/"), path.count <= maxPath else { throw BridgeError(.badRequest, "Choose a folder on this Mac.") }
        var info = stat()
        guard lstat(path, &info) == 0 else { throw BridgeError(.badRequest, "That folder doesn't exist.") }
        guard (info.st_mode & S_IFMT) == S_IFDIR else { throw BridgeError(.badRequest, "Choose a folder, not a link or a file.") }
        guard let real = realpath(path) else { throw BridgeError(.badRequest, "That folder doesn't exist.") }
        let home = home
        guard real.hasPrefix(home + "/") else { throw BridgeError(.badRequest, "Choose a folder inside your home folder.") }
        let inside = real.dropFirst(home.count + 1)
        let first = inside.split(separator: "/").first.map(String.init) ?? ""
        if first == "Library" || first.hasPrefix(".") || inside.split(separator: "/").contains(where: { $0.hasPrefix(".") }) {
            throw BridgeError(.badRequest, "Apps can't arrange Library, the Trash or hidden folders. Choose another folder.")
        }
        return real
    }

    /// Finds `raw` inside one of `roots`, or refuses. `mustExist` false is
    /// for a new name: everything above it must exist, it mustn't.
    static func locate(_ raw: String, roots: [String], mustExist: Bool = true) throws -> Located {
        let path = expand(raw.trimmingCharacters(in: .whitespacesAndNewlines))
        guard !roots.isEmpty else {
            throw BridgeError(.notAuthorized, "The user hasn't chosen any folders for apps to arrange.")
        }
        guard path.hasPrefix("/"), path.count <= maxPath, !path.contains("\0") else {
            throw BridgeError(.badRequest, "Give a full path inside one of the folders from files_folders, such as \(roots[0])/Invoices.")
        }
        let parts = path.split(separator: "/", omittingEmptySubsequences: true).map(String.init)
        guard !parts.contains(where: { $0 == ".." || $0 == "." }) else {
            throw BridgeError(.notAuthorized, "Paths can't use .. or . parts. Give the full path inside a chosen folder.")
        }
        let clean = "/" + parts.joined(separator: "/")
        // The chosen folder it's in, still where it was and still a folder.
        guard let root = roots.sorted(by: { $0.count > $1.count }).first(where: { clean == $0 || clean.hasPrefix($0 + "/") }) else {
            throw BridgeError(.notAuthorized, "\(clean.prefix(200)) isn't inside a folder the user chose for apps. Call files_folders for them.")
        }
        var info = stat()
        guard lstat(root, &info) == 0, (info.st_mode & S_IFMT) == S_IFDIR, realpath(root) == root else {
            throw BridgeError(.notAuthorized, "The folder \(root) moved or changed since the user chose it, so apps can't use it until they choose it again.")
        }
        let below = clean == root ? [] : clean.dropFirst(root.count + 1).split(separator: "/").map(String.init)
        var at = root
        var exists = true
        var isDirectory = true
        for (index, name) in below.enumerated() {
            if name.hasPrefix(".") { throw BridgeError(.notAuthorized, "Apps can't touch hidden items (\(name.prefix(80))).") }
            guard name.count <= 255 else { throw BridgeError(.badRequest, "Names are at most 255 characters.") }
            at += "/" + name
            if lstat(at, &info) != 0 {
                guard errno == ENOENT, index == below.count - 1, !mustExist else {
                    throw BridgeError(.badRequest, "\(at.prefix(300)) doesn't exist. Call files_list to see what's there.")
                }
                exists = false
                isDirectory = false
                break
            }
            let mode = info.st_mode & S_IFMT
            if mode == S_IFLNK { throw BridgeError(.notAuthorized, "\(name.prefix(80)) is a link. Apps can't follow or move links.") }
            if mode == S_IFREG, isAlias(at) { throw BridgeError(.notAuthorized, "\(name.prefix(80)) is an alias. Apps can't follow or move aliases.") }
            isDirectory = mode == S_IFDIR
            if index < below.count - 1, !isDirectory { throw BridgeError(.badRequest, "\(at.prefix(300)) isn't a folder.") }
        }
        if mustExist == false, exists {
            throw BridgeError(.badRequest, "\(clean.prefix(300)) already exists. Lima never replaces a file; choose another name.")
        }
        return Located(path: clean, root: root, exists: exists, isDirectory: isDirectory)
    }

    static func isAlias(_ path: String) -> Bool {
        (try? URL(fileURLWithPath: path).resourceValues(forKeys: [.isAliasFileKey]).isAliasFile) == true
    }

    // MARK: What apps can do

    static func list(_ raw: String, roots: [String]) throws -> [JSONValue] {
        let folder = try locate(raw, roots: roots)
        guard folder.isDirectory else { throw BridgeError(.badRequest, "\(folder.path.prefix(300)) isn't a folder.") }
        let names = try FileManager.default.contentsOfDirectory(atPath: folder.path).filter { !$0.hasPrefix(".") }.sorted {
            $0.localizedStandardCompare($1) == .orderedAscending
        }
        return names.prefix(5000).map { name in
            let path = folder.path + "/" + name
            var info = stat()
            _ = lstat(path, &info)
            let mode = info.st_mode & S_IFMT
            let kind = mode == S_IFDIR ? "folder" : mode == S_IFLNK || isAlias(path) ? "link" : "file"
            return .object(["name": .string(name), "path": .string(path), "kind": .string(kind),
                            "size": .number(kind == "file" ? Double(info.st_size) : 0),
                            "modifiedAt": MCPTools.iso(Double(info.st_mtimespec.tv_sec) * 1000)])
        }
    }

    static func makeFolder(_ raw: String, roots: [String]) throws -> String {
        let target = try locate(raw, roots: roots, mustExist: false)
        try FileManager.default.createDirectory(atPath: target.path, withIntermediateDirectories: false)
        return target.path
    }

    /// Moves each of `from` into the folder `into`, or renames `from[0]` to
    /// `to`. Returns the moves made ([from, to]) for Undo; stops at the
    /// first that can't be made, after putting back the ones it made.
    static func move(_ from: [String], into: String? = nil, to: String? = nil, roots: [String]) throws -> [(String, String)] {
        var plan: [(String, String)] = []
        for raw in from {
            let source = try locate(raw, roots: roots)
            guard source.path != source.root else { throw BridgeError(.notAuthorized, "Apps can't move a folder the user chose.") }
            let destination: Located
            if let into {
                let folder = try locate(into, roots: roots)
                guard folder.isDirectory else { throw BridgeError(.badRequest, "\(folder.path.prefix(300)) isn't a folder.") }
                destination = try locate(folder.path + "/" + (source.path as NSString).lastPathComponent, roots: roots, mustExist: false)
            } else {
                destination = try locate(to ?? "", roots: roots, mustExist: false)
            }
            if source.isDirectory, destination.path.hasPrefix(source.path + "/") {
                throw BridgeError(.badRequest, "A folder can't go inside itself.")
            }
            plan.append((source.path, destination.path))
        }
        var done: [(String, String)] = []
        do {
            for (source, destination) in plan {
                try FileManager.default.moveItem(atPath: source, toPath: destination)
                done.append((source, destination))
            }
        } catch {
            for (source, destination) in done.reversed() { try? FileManager.default.moveItem(atPath: destination, toPath: source) }
            throw BridgeError(.badRequest, "Lima couldn't move that: \(error.localizedDescription). Nothing changed.")
        }
        return done
    }

    /// Puts each path in the Trash. Returns [original, in Trash] for Undo.
    static func trash(_ paths: [String], roots: [String]) throws -> [(String, String)] {
        let items = try paths.map { raw -> Located in
            let item = try locate(raw, roots: roots)
            guard item.path != item.root else { throw BridgeError(.notAuthorized, "Apps can't put a folder the user chose in the Trash.") }
            return item
        }
        var done: [(String, String)] = []
        for item in items {
            var landed: NSURL?
            do { try FileManager.default.trashItem(at: URL(fileURLWithPath: item.path), resultingItemURL: &landed) }
            catch {
                for (original, trashed) in done.reversed() { try? FileManager.default.moveItem(atPath: trashed, toPath: original) }
                throw BridgeError(.badRequest, "Lima couldn't put \(item.path.prefix(200)) in the Trash: \(error.localizedDescription). Nothing changed.")
            }
            done.append((item.path, (landed as URL?)?.path ?? ""))
        }
        return done
    }

    // MARK: Undo (your click)

    static func pairs(_ value: JSONValue?) -> [(String, String)] {
        (value?.arrayValue ?? []).compactMap { pair in
            guard let items = pair.arrayValue, items.count == 2, let a = items[0].stringValue, let b = items[1].stringValue else { return nil }
            return (a, b)
        }
    }

    static func json(_ pairs: [(String, String)]) -> JSONValue {
        .array(pairs.map { .array([.string($0.0), .string($0.1)]) })
    }

    /// Puts back what an app arranged, if it's still as the app left it,
    /// and still inside a chosen folder.
    static func undo(_ undo: JSONValue, roots: [String]) async throws -> JSONValue {
        switch undo["kind"]?.stringValue {
        case "fileMove":
            let moves = pairs(undo["moves"])
            for (from, to) in moves {
                _ = try locate(to, roots: roots)
                _ = try locate(from, roots: roots, mustExist: false)
            }
            for (from, to) in moves.reversed() { try FileManager.default.moveItem(atPath: to, toPath: from) }
            return .object(["restored": .number(Double(moves.count))])
        case "fileTrash":
            let items = pairs(undo["items"])
            for (original, trashed) in items {
                _ = try locate(original, roots: roots, mustExist: false)
                var info = stat()
                guard !trashed.isEmpty, lstat(trashed, &info) == 0 else {
                    throw BridgeError(.badRequest, "\((original as NSString).lastPathComponent) isn't in the Trash any more.")
                }
            }
            for (original, trashed) in items { try FileManager.default.moveItem(atPath: trashed, toPath: original) }
            return .object(["restored": .number(Double(items.count))])
        case "fileFolder":
            let folder = try locate(undo["path"]?.stringValue ?? "", roots: roots)
            guard folder.isDirectory, (try FileManager.default.contentsOfDirectory(atPath: folder.path)).filter({ $0 != ".DS_Store" }).isEmpty else {
                throw BridgeError(.badRequest, "That folder has things in it now, so it stays.")
            }
            try FileManager.default.removeItem(atPath: folder.path)
            return .object(["removed": .bool(true)])
        default:
            throw BridgeError(.badRequest, "Lima can't undo this.")
        }
    }
}
