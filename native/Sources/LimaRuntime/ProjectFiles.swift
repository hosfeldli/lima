import AppKit
import Darwin
import Foundation
import LimaProtocol

/// Files in one project folder, for the user's file explorer. Nothing here can
/// leave the folder. The parent of whatever is used is opened with
/// O_NOFOLLOW_ANY, which refuses a symlink anywhere in the path, and the work
/// is done through that open folder. Swapping a folder for a symlink after it
/// was checked therefore changes nothing.
struct ProjectFiles: Sendable {
    struct Entry: Codable, Equatable, Sendable {
        var name: String
        var path: String
        /// "file", "folder" or "link" (shown, never followed).
        var kind: String
        var size: Double
        var modified: Double
    }

    static let skipped: Set<String> = [".git", ".DS_Store", "node_modules", ".build", "__pycache__"]
    static let textLimit = 512 * 1024
    static let imageLimit = 8 * 1024 * 1024

    /// The project folder with every symlink resolved.
    let root: String

    init(root directory: String) throws {
        guard let resolved = realpath(directory, nil) else { throw BridgeError(.badRequest, "The project folder is no longer available.") }
        defer { free(resolved) }
        root = String(cString: resolved)
    }

    /// A path inside the project as its parts. "" is the project folder.
    static func parts(_ path: String) throws -> [String] {
        guard path.utf8.count <= 4096, !path.hasPrefix("/"), !path.hasPrefix("~"), !path.utf8.contains(0) else {
            throw BridgeError(.notAuthorized, "That path is outside this project.")
        }
        let parts = path.split(separator: "/").map(String.init)
        guard !parts.contains(where: { $0 == ".." || $0 == "." }) else { throw BridgeError(.notAuthorized, "That path is outside this project.") }
        // Git's own files can run programs and hold credentials.
        guard !parts.contains(where: { $0.caseInsensitiveCompare(".git") == .orderedSame }) else {
            throw BridgeError(.notAuthorized, "Git’s own files aren’t shown.")
        }
        return parts
    }

    static func validName(_ name: String) throws -> String {
        let name = name.trimmingCharacters(in: .whitespacesAndNewlines)
        guard (1...255).contains(name.utf8.count), !name.contains("/"), !name.contains(":"), try parts(name) == [name] else {
            throw BridgeError(.badRequest, "Use a name without “/” or “:”.")
        }
        return name
    }

    /// Opens a folder in the project for `body`; it's closed afterwards.
    private func withFolder<T>(_ parts: [String], _ body: (Int32) throws -> T) throws -> T {
        let path = ([root] + parts).joined(separator: "/")
        let folder = open(path, O_RDONLY | O_DIRECTORY | O_NOFOLLOW_ANY | O_CLOEXEC)
        guard folder >= 0 else { throw Self.failure() }
        defer { close(folder) }
        return try body(folder)
    }

    /// The open folder holding `path`, and the last part of the path.
    private func withParent<T>(_ path: String, _ body: (Int32, String) throws -> T) throws -> T {
        let parts = try Self.parts(path)
        guard let name = parts.last else { throw BridgeError(.badRequest, "Choose a file or folder in the project.") }
        return try withFolder(Array(parts.dropLast())) { try body($0, name) }
    }

    private static func failure(_ code: Int32 = errno) -> BridgeError {
        switch code {
        case ELOOP: BridgeError(.notAuthorized, "That goes through a link, which could lead outside this project.")
        case ENOENT, ENOTDIR: BridgeError(.badRequest, "That file or folder is no longer there.")
        case EEXIST, ENOTEMPTY: BridgeError(.badRequest, "Something with that name is already there.")
        case EACCES, EPERM: BridgeError(.notAuthorized, "macOS doesn’t let Lima use that.")
        case EINVAL: BridgeError(.badRequest, "A folder can’t go inside itself.")
        default: BridgeError(.internalError, String(cString: strerror(code)))
        }
    }

    private static func info(_ folder: Int32, _ name: String) throws -> stat {
        var info = stat()
        guard fstatat(folder, name, &info, AT_SYMLINK_NOFOLLOW) == 0 else { throw failure() }
        return info
    }

    // MARK: Reading

    func list(_ path: String) throws -> (entries: [Entry], truncated: Bool) {
        let parts = try Self.parts(path)
        let limit = 2000
        return try withFolder(parts) { folder in
            let copy = dup(folder)
            guard copy >= 0 else { throw Self.failure() }
            guard let stream = fdopendir(copy) else { close(copy); throw Self.failure() }
            defer { closedir(stream) }
            var entries: [Entry] = []
            while let item = readdir(stream) {
                let name = withUnsafePointer(to: item.pointee.d_name) {
                    $0.withMemoryRebound(to: CChar.self, capacity: Int(item.pointee.d_namlen) + 1) { String(cString: $0) }
                }
                guard name != ".", name != "..", !Self.skipped.contains(name), let info = try? Self.info(folder, name) else { continue }
                guard entries.count < limit else { return (Self.sorted(entries), true) }
                let kind = switch info.st_mode & S_IFMT {
                case S_IFDIR: "folder"
                case S_IFREG: "file"
                case S_IFLNK: "link"
                default: ""
                }
                // Sockets, devices and pipes aren't project files.
                guard !kind.isEmpty else { continue }
                entries.append(Entry(name: name, path: (parts + [name]).joined(separator: "/"), kind: kind, size: Double(info.st_size),
                                     modified: Double(info.st_mtimespec.tv_sec) * 1000))
            }
            return (Self.sorted(entries), false)
        }
    }

    private static func sorted(_ entries: [Entry]) -> [Entry] {
        entries.sorted { a, b in
            if (a.kind == "folder") != (b.kind == "folder") { return a.kind == "folder" }
            return a.name.localizedStandardCompare(b.name) == .orderedAscending
        }
    }

    /// Up to `limit` bytes of a regular file.
    func read(_ path: String, limit: Int) throws -> (data: Data, truncated: Bool) {
        try withParent(path) { folder, name in
            // O_NONBLOCK: opening a named pipe would otherwise wait for ever.
            let file = openat(folder, name, O_RDONLY | O_NOFOLLOW | O_NONBLOCK | O_CLOEXEC)
            guard file >= 0 else { throw Self.failure() }
            let handle = FileHandle(fileDescriptor: file, closeOnDealloc: true)
            var info = stat()
            guard fstat(file, &info) == 0 else { throw Self.failure() }
            guard info.st_mode & S_IFMT == S_IFREG else { throw BridgeError(.badRequest, "Only files can be shown.") }
            var data = Data()
            while data.count <= limit, let chunk = try handle.read(upToCount: limit + 1 - data.count), !chunk.isEmpty { data.append(chunk) }
            return (Data(data.prefix(limit)), data.count > limit)
        }
    }

    /// Names, and with `contents` the text inside files. Links aren't followed.
    func search(_ query: String, contents: Bool) throws -> (matches: [(entry: Entry, line: String?)], truncated: Bool) {
        let query = query.trimmingCharacters(in: .whitespacesAndNewlines)
        guard (1...200).contains(query.count) else { throw BridgeError(.badRequest, "Search for 1 to 200 characters.") }
        var matches: [(Entry, String?)] = []
        var waiting = [""]
        var visited = 0, bytes = 0
        let end = Date().addingTimeInterval(8)
        while let folder = waiting.popLast() {
            // A folder that went away or can't be opened is skipped.
            guard let listing = try? list(folder) else { continue }
            for entry in listing.entries {
                visited += 1
                guard visited <= 20_000, matches.count < 200, Date() < end else { return (matches, true) }
                if entry.kind == "folder" { waiting.append(entry.path) }
                if entry.name.localizedCaseInsensitiveContains(query) { matches.append((entry, nil)); continue }
                guard contents, entry.kind == "file", entry.size <= 1_000_000, bytes < 64_000_000,
                      let data = try? read(entry.path, limit: 1_000_000).data, !data.prefix(4096).contains(0) else { continue }
                bytes += data.count
                let text = String(decoding: data, as: UTF8.self)
                guard let found = text.range(of: query, options: .caseInsensitive) else { continue }
                matches.append((entry, String(text[text.lineRange(for: found)].trimmingCharacters(in: .whitespacesAndNewlines).prefix(200))))
            }
        }
        return (matches, bytes >= 64_000_000)
    }

    // MARK: Changing. Nothing is ever overwritten.

    func make(_ path: String, folder isFolder: Bool) throws {
        try withParent(path) { folder, name in
            let name = try Self.validName(name)
            if isFolder {
                guard mkdirat(folder, name, 0o755) == 0 else { throw Self.failure() }
            } else {
                let file = openat(folder, name, O_WRONLY | O_CREAT | O_EXCL | O_NOFOLLOW | O_CLOEXEC, 0o644)
                guard file >= 0 else { throw Self.failure() }
                close(file)
            }
        }
    }

    /// Renames or moves. A link is moved itself, not what it points to.
    func move(_ path: String, to destination: String) throws {
        try withParent(path) { from, name in
            try withParent(destination) { to, newName in
                let newName = try Self.validName(newName)
                // Changing only a name's case finds the same file.
                let source = try Self.info(from, name)
                if let existing = try? Self.info(to, newName) {
                    guard existing.st_ino == source.st_ino, existing.st_dev == source.st_dev, name != newName,
                          name.caseInsensitiveCompare(newName) == .orderedSame, path.split(separator: "/").dropLast() == destination.split(separator: "/").dropLast()
                    else { throw Self.failure(EEXIST) }
                    guard renameat(from, name, to, newName) == 0 else { throw Self.failure() }
                    return
                }
                guard renameatx_np(from, name, to, newName, UInt32(RENAME_EXCL)) == 0 else { throw Self.failure() }
            }
        }
    }

    /// Copies beside the original and returns the copy's path.
    func duplicate(_ path: String) throws -> String {
        try withParent(path) { folder, name in
            guard try Self.info(folder, name).st_mode & S_IFMT != S_IFLNK else { throw BridgeError(.badRequest, "Links can’t be duplicated.") }
            let parent = try Self.parts(path).dropLast()
            let ext = (name as NSString).pathExtension, base = (name as NSString).deletingPathExtension
            for number in 1...200 {
                let copy = "\(base) copy\(number == 1 ? "" : " \(number)")" + (ext.isEmpty ? "" : ".\(ext)")
                // Clones a whole folder too. Links inside stay links.
                if clonefileat(folder, name, folder, copy, UInt32(CLONE_NOFOLLOW)) == 0 { return (parent + [copy]).joined(separator: "/") }
                guard errno == EEXIST else {
                    if [ENOTSUP, EXDEV].contains(errno) { throw BridgeError(.badRequest, "This disk can’t duplicate files in place. Use Finder.") }
                    throw Self.failure()
                }
            }
            throw Self.failure(EEXIST)
        }
    }

    /// Moves it to the Trash, where Finder can put it back. macOS finds it by
    /// name, so the open folder's real location is checked right before.
    func trash(_ path: String) throws {
        try withParent(path) { folder, name in
            _ = try Self.info(folder, name)
            try FileManager.default.trashItem(at: try located(folder, name), resultingItemURL: nil)
        }
    }

    /// Where an item is now, for apps that need its name. Links aren't opened.
    func located(_ path: String) throws -> URL {
        if try Self.parts(path).isEmpty { return URL(fileURLWithPath: root, isDirectory: true) }
        return try withParent(path) { folder, name in
            guard try Self.info(folder, name).st_mode & S_IFMT != S_IFLNK else {
                throw BridgeError(.notAuthorized, "That’s a link, which could lead outside this project.")
            }
            return try located(folder, name)
        }
    }

    private func located(_ folder: Int32, _ name: String) throws -> URL {
        var buffer = [CChar](repeating: 0, count: Int(MAXPATHLEN))
        guard fcntl(folder, F_GETPATH, &buffer) == 0 else { throw Self.failure() }
        let path = buffer.withUnsafeBufferPointer { String(cString: $0.baseAddress!) }
        guard path == root || path.hasPrefix(root + "/") else { throw BridgeError(.notAuthorized, "That folder has left this project.") }
        return URL(fileURLWithPath: path, isDirectory: true).appendingPathComponent(name)
    }
}

/// Read-only Git for a project. A repository's own settings can name programs
/// for Git to run, so the ones it would use here are turned off. Filters can't
/// be turned off by name, so a project that sets any up isn't compared.
struct ProjectGit: Sendable {
    let root: String

    struct Change: Codable, Equatable, Sendable {
        var path: String
        /// "modified", "added", "deleted", "renamed" or "untracked".
        var state: String
    }

    struct Worktree: Codable, Equatable, Sendable {
        var path: String
        var branch: String?
    }

    func run(_ arguments: [String], limit: Int = 4_000_000, allowDifference: Bool = false) throws -> Data? {
        let process = Process()
        process.executableURL = URL(fileURLWithPath: "/usr/bin/git")
        process.arguments = ["--no-optional-locks", "--literal-pathspecs", "-c", "core.fsmonitor=false", "-c", "core.hooksPath=/dev/null",
                             "-c", "core.pager=cat", "-c", "diff.external=", "-c", "submodule.recurse=false", "-C", root] + arguments
        // The user's own Git settings aren't needed, and can name programs too.
        var environment = ProcessInfo.processInfo.environment.filter { !$0.key.hasPrefix("GIT_") }
        environment.merge(["GIT_CONFIG_NOSYSTEM": "1", "GIT_CONFIG_GLOBAL": "/dev/null", "GIT_TERMINAL_PROMPT": "0",
                           "GIT_NO_LAZY_FETCH": "1", "LC_ALL": "C"]) { $1 }
        process.environment = environment
        let output = Pipe()
        process.standardOutput = output
        process.standardError = FileHandle.nullDevice
        process.standardInput = FileHandle.nullDevice
        try process.run()
        let timer = DispatchWorkItem { if process.isRunning { process.terminate() } }
        DispatchQueue.global().asyncAfter(deadline: .now() + 15, execute: timer)
        defer { timer.cancel() }
        var data = Data()
        while data.count <= limit {
            let chunk = output.fileHandleForReading.readData(ofLength: 64 * 1024)
            if chunk.isEmpty { break }
            data.append(chunk)
        }
        let cut = data.count > limit
        if cut { process.terminate() }
        process.waitUntilExit()
        if cut { return Data(data.prefix(limit)) }
        return process.terminationStatus == 0 || (allowDifference && process.terminationStatus == 1) ? data : nil
    }

    private func text(_ arguments: [String]) throws -> String? {
        try run(arguments).map { String(decoding: $0, as: UTF8.self).trimmingCharacters(in: .newlines) }
    }

    /// Nil outside a Git repository.
    func branch() throws -> String? {
        guard try text(["rev-parse", "--is-inside-work-tree"]) == "true" else { return nil }
        let name = try text(["branch", "--show-current"]) ?? ""
        return name.isEmpty ? "detached" : name
    }

    /// Whether the repository's settings name a program for Git to run on
    /// files, including in settings it includes from elsewhere.
    func runsPrograms() throws -> Bool {
        guard let found = try run(["config", "--includes", "--null", "--name-only", "--get-regexp",
                                   #"^(filter\..*\.(clean|smudge|process)|diff\..*\.(command|textconv))$"#], allowDifference: true) else { return true }
        return !found.isEmpty
    }

    /// Nil when the project can't be compared safely, or isn't in Git.
    func changes() throws -> (files: [Change], truncated: Bool)? {
        guard try branch() != nil, try !runsPrograms(), let prefix = try text(["rev-parse", "--show-prefix"]),
              let status = try run(["status", "--porcelain=v1", "-z", "--untracked-files=all", "--ignore-submodules=all", "--", "."]) else { return nil }
        let fields = status.split(separator: 0)
        var files: [Change] = []
        var index = 0
        while index < fields.count, files.count < 2000 {
            let record = fields[index]
            index += 1
            guard record.count >= 4 else { continue }
            let code = String(decoding: record.prefix(2), as: UTF8.self)
            let full = String(decoding: record.dropFirst(3), as: UTF8.self)
            // A rename's old name follows it.
            if code.contains("R") || code.contains("C") { index += 1 }
            guard full.hasPrefix(prefix) else { continue }
            let state = code == "??" ? "untracked" : code.contains("R") || code.contains("C") ? "renamed"
                : code.contains("D") ? "deleted" : code.contains("A") ? "added" : "modified"
            files.append(Change(path: String(full.dropFirst(prefix.count)), state: state))
        }
        return (files, index < fields.count)
    }

    /// The change since the last commit, with Git's own line counts (nil for
    /// files that aren't text).
    func diff(_ path: String) throws -> (text: String, added: Int?, removed: Int?, truncated: Bool) {
        let path = try ProjectFiles.parts(path).joined(separator: "/")
        guard !path.isEmpty, try branch() != nil else { throw BridgeError(.badRequest, "This project isn’t in a Git repository.") }
        guard try !runsPrograms() else {
            throw BridgeError(.notAuthorized, "This project’s Git settings run programs on its files, so Lima doesn’t compare them.")
        }
        let flags = ["--no-ext-diff", "--no-textconv", "--no-color", "--no-renames", "--ignore-submodules=all"]
        let hasCommit = try run(["rev-parse", "--verify", "--quiet", "HEAD"]) != nil
        let tracked = try run(["ls-files", "--error-unmatch", "--", path]) != nil
        func compare(_ extra: [String]) throws -> Data? {
            if tracked || hasCommit, let data = try run(["diff"] + flags + extra + (hasCommit ? ["HEAD"] : ["--cached"]) + ["--", path]), !data.isEmpty || tracked { return data }
            // Git opens an untracked file by name: only a real file in the project.
            _ = try ProjectFiles(root: root).read(path, limit: 1)
            return try run(["diff", "--no-index"] + flags + extra + ["--", "/dev/null", path], allowDifference: true)
        }
        let limit = 256 * 1024
        let data = try compare([]) ?? Data()
        let counts = String(decoding: try compare(["--numstat"]) ?? Data(), as: UTF8.self).split(separator: "\t")
        return (String(decoding: data.prefix(limit), as: UTF8.self), counts.count > 1 ? Int(counts[0]) : 0, counts.count > 1 ? Int(counts[1]) : 0, data.count > limit)
    }

    func worktrees() throws -> [Worktree] {
        guard let data = try run(["worktree", "list", "--porcelain", "-z"]) else { return [] }
        var found: [Worktree] = []
        for field in data.split(separator: 0, omittingEmptySubsequences: true) {
            let line = String(decoding: field, as: UTF8.self)
            if line.hasPrefix("worktree ") { found.append(Worktree(path: String(line.dropFirst(9)), branch: nil)) }
            else if line.hasPrefix("branch "), !found.isEmpty {
                found[found.count - 1].branch = line.dropFirst(7).replacingOccurrences(of: "refs/heads/", with: "")
            }
        }
        return found
    }
}

extension Runtime {
    /// The worktrees the user may switch to: inside the project, or already
    /// another workspace's folder. A repository can list any path.
    func projectWorktrees(_ workspace: Workspace) async -> [ProjectGit.Worktree] {
        guard let root = try? ProjectFiles(root: workspace.directory).root else { return [] }
        let others = Set(await workspaces.list().compactMap { try? ProjectFiles(root: $0.directory).root })
        let found = await Task.detached { (try? ProjectGit(root: root).worktrees()) ?? [] }.value
        return found.compactMap { tree in
            guard let path = try? ProjectFiles(root: tree.path).root,
                  path == root || path.hasPrefix(root + "/") || others.contains(path) else { return nil }
            return .init(path: path, branch: tree.branch)
        }
    }

    func registerProjectFiles() {
        /// The project's files, or those of a worktree it may use. Only the
        /// user has the explorer, so agents gain no access from it.
        @Sendable func files(_ runtime: Runtime, _ params: JSONValue?, _ context: CallContext) async throws -> ProjectFiles {
            guard context.origin == .browser, context.workspaceID == nil else { throw BridgeError(.notAuthorized, "The file explorer is only for you.") }
            let workspace = try await runtime.workspaces.get(try params.string("id"))
            try await runtime.workspaces.requireActive(workspace.id)
            let project = try ProjectFiles(root: workspace.directory)
            guard let wanted = params.optionalString("worktree"), !wanted.isEmpty, wanted != project.root else { return project }
            guard await runtime.projectWorktrees(workspace).contains(where: { $0.path == wanted }) else {
                throw BridgeError(.notAuthorized, "That worktree isn’t part of this project.")
            }
            return try ProjectFiles(root: wanted)
        }
        /// Disk work, off the runtime's threads.
        @Sendable func work<T: Sendable>(_ body: @escaping @Sendable () throws -> T) async throws -> T {
            try await Task.detached(priority: .userInitiated, operation: body).value
        }

        register("project.list") { [unowned self] params, context in
            let files = try await files(self, params, context)
            let path = params.optionalString("path") ?? ""
            let listing = try await work { try files.list(path) }
            return .object(["root": .string(files.root), "entries": try JSONValue.from(listing.entries), "truncated": .bool(listing.truncated)])
        }
        register("project.read") { [unowned self] params, context in
            let files = try await files(self, params, context)
            let path = try params.string("path")
            return try await work {
                let types = ["png": "image/png", "jpg": "image/jpeg", "jpeg": "image/jpeg", "gif": "image/gif", "webp": "image/webp"]
                if let type = types[(path as NSString).pathExtension.lowercased()] {
                    let (data, truncated) = try files.read(path, limit: ProjectFiles.imageLimit)
                    return truncated ? .object(["kind": .string("large")])
                        : .object(["kind": .string("image"), "type": .string(type), "data": .string(data.base64EncodedString())])
                }
                let (data, truncated) = try files.read(path, limit: ProjectFiles.textLimit)
                if data.prefix(4096).contains(0) { return .object(["kind": .string("binary")]) }
                return .object(["kind": .string("text"), "text": .string(String(decoding: data, as: UTF8.self)), "truncated": .bool(truncated)])
            }
        }
        register("project.search") { [unowned self] params, context in
            let files = try await files(self, params, context)
            let query = try params.string("query")
            let contents = params?["contents"]?.boolValue == true
            let found = try await work { try files.search(query, contents: contents) }
            return .object(["truncated": .bool(found.truncated), "matches": .array(try found.matches.map { match in
                .object(["entry": try JSONValue.from(match.entry), "line": match.line.map(JSONValue.string) ?? .null])
            })])
        }
        // Git's changes, and the files agents' recorded edits touched.
        register("project.changes") { [unowned self] params, context in
            let files = try await files(self, params, context)
            let git = ProjectGit(root: files.root)
            let (branch, changes, filtered) = try await work {
                let branch = try git.branch()
                return (branch, try git.changes(), try branch != nil && git.runsPrograms())
            }
            let edited = await self.journal.list(limit: 600).filter { action in
                action.resource.type == "file" && action.agent != "user" && action.result == "done" && action.restoredAt == nil
            }.compactMap { action -> String? in
                // Saved paths may name the folder another way (/tmp, /private/tmp).
                let url = URL(fileURLWithPath: action.resource.id)
                guard let parent = try? ProjectFiles(root: url.deletingLastPathComponent().path).root else { return nil }
                let path = parent + "/" + url.lastPathComponent
                return path.hasPrefix(files.root + "/") ? String(path.dropFirst(files.root.count + 1)) : nil
            }
            return .object(["branch": branch.map(JSONValue.string) ?? .null, "filtered": .bool(filtered),
                            "files": try JSONValue.from(changes?.files ?? []), "truncated": .bool(changes?.truncated == true),
                            "agent": .array(Set(edited).sorted().map(JSONValue.string))])
        }
        register("project.diff") { [unowned self] params, context in
            let files = try await files(self, params, context)
            let path = try params.string("path")
            let diff = try await work { try ProjectGit(root: files.root).diff(path) }
            return .object(["text": .string(diff.text), "truncated": .bool(diff.truncated),
                            "added": diff.added.map { .number(Double($0)) } ?? .null, "removed": diff.removed.map { .number(Double($0)) } ?? .null])
        }
        register("project.worktrees") { [unowned self] params, context in
            _ = try await files(self, params, context)
            return try JSONValue.from(await self.projectWorktrees(try await self.workspaces.get(try params.string("id"))))
        }
        register("project.make") { [unowned self] params, context in
            let files = try await files(self, params, context)
            let path = try params.string("path")
            let folder = params?["folder"]?.boolValue == true
            try await work { try files.make(path, folder: folder) }
            return .null
        }
        register("project.move") { [unowned self] params, context in
            let files = try await files(self, params, context)
            let (path, destination) = (try params.string("path"), try params.string("to"))
            try await work { try files.move(path, to: destination) }
            return .null
        }
        register("project.duplicate") { [unowned self] params, context in
            let files = try await files(self, params, context)
            let path = try params.string("path")
            return .string(try await work { try files.duplicate(path) })
        }
        register("project.trash") { [unowned self] params, context in
            let files = try await files(self, params, context)
            let path = try params.string("path")
            try await work { try files.trash(path) }
            return .null
        }
        // In Finder, or in the app that usually opens it. Programs aren't run.
        register("project.open") { [unowned self] params, context in
            let files = try await files(self, params, context)
            let url = try files.located(params.optionalString("path") ?? "")
            if params?["reveal"]?.boolValue == true {
                await MainActor.run { NSWorkspace.shared.activateFileViewerSelecting([url]) }
                return .null
            }
            guard ProjectFiles.opensSafely(url) else {
                throw BridgeError(.notAuthorized, "Opening this could run a program. Show it in Finder instead.")
            }
            guard await MainActor.run(body: { NSWorkspace.shared.open(url) }) else { throw BridgeError(.badRequest, "No app opened this file.") }
            return .null
        }
    }
}

extension ProjectFiles {
    /// Scripts, apps, installers and files that send you elsewhere only show
    /// in Finder: opening one could run it.
    static func opensSafely(_ url: URL) -> Bool {
        let risky: Set<String> = ["app", "command", "tool", "sh", "bash", "zsh", "csh", "fish", "terminal", "scpt", "scptd", "applescript",
                                  "workflow", "action", "pkg", "mpkg", "dmg", "jar", "jnlp", "webloc", "inetloc", "fileloc", "url",
                                  "prefpane", "mobileconfig", "service", "shortcut", "savesearch", "xip", "iso"]
        guard !risky.contains(url.pathExtension.lowercased()) else { return false }
        var isFolder: ObjCBool = false
        guard FileManager.default.fileExists(atPath: url.path, isDirectory: &isFolder) else { return false }
        // Packages and plain folders open in Finder; programs never do.
        return !isFolder.boolValue && !FileManager.default.isExecutableFile(atPath: url.path)
    }
}
