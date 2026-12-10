import CryptoKit
import Foundation

/// Atomic, journalled file writes for every file Lima's stores keep outside
/// SQLite (attachments, sealed files, secrets, keys, sync logs).
///
/// A write is never seen half done, even if Lima is killed or the Mac loses
/// power part-way through:
///
///   1. An intent goes into the journal folder: what file, which temporary
///      file, how long and the SHA-256 of the new bytes. The intent is itself
///      written to a temporary name, fsynced and renamed, and the journal
///      folder is fsynced, so an intent is either whole or absent.
///   2. The new bytes go to a temporary file beside the target, then fsync.
///   3. rename(2) puts it in place (atomic on APFS), then the folder is fsynced.
///   4. The intent is removed.
///
/// An append (a sync log) records the file's length before it instead, and
/// fsyncs after writing.
///
/// `recover(journal:)` runs when a store opens. For each intent left behind:
/// a replace whose temporary file is whole (its hash matches) is finished; one
/// that isn't is rolled back, leaving the old file. An append whose bytes are
/// all there stays; a torn one is truncated to where it started. Stray
/// temporary files go. So after recovery each file holds either everything
/// before the write or everything after it.
///
/// SQLite (the record store) has its own write-ahead log; `EncryptedStore`
/// runs it with `synchronous=FULL` so each commit is fsynced too.
public enum JournaledFile {
    /// Where a write can be cut short. Tests stop after one to stand in for a
    /// crash; `lima-host journal-torture` is killed for real.
    public enum Stage: String, CaseIterable, Sendable {
        case intentWritten, dataWritten, dataSynced, renamed
    }

    /// Thrown by a write stopped at a test's crash point. The disk is left
    /// exactly as a process killed at that point would leave it.
    public struct Crash: Error, Equatable {
        public var stage: Stage
    }

    struct Intent: Codable, Equatable {
        var op: String
        var target: String
        var temporary: String?
        /// For an append: the length before it. For a replace: the new length.
        var length: Int
        var added: Int?
        var sha256: String
    }

    public struct Recovery: Equatable, Sendable {
        public var finished = 0
        public var rolledBack = 0
        public var strays = 0
        public var total: Int { finished + rolledBack + strays }
        public init() {}
        public mutating func add(_ other: Recovery) {
            finished += other.finished
            rolledBack += other.rolledBack
            strays += other.strays
        }
    }

    static let folderName = ".lima-journal"

    /// The journal beside `file`, unless the caller keeps one elsewhere (a
    /// sync log in iCloud Drive keeps its journal on this Mac).
    public static func journal(for file: URL) -> URL {
        file.deletingLastPathComponent().appendingPathComponent(folderName, isDirectory: true)
    }

    static func hash(_ data: Data) -> String { SHA256.hash(data: data).map { String(format: "%02x", $0) }.joined() }

    // MARK: Writing

    /// Replaces `url`'s contents with `data`, atomically and durably.
    public static func write(_ data: Data, to url: URL, permissions: mode_t = 0o600, journal: URL? = nil, crashAfter: Stage? = nil) throws {
        let fm = FileManager.default
        let folder = url.deletingLastPathComponent()
        try fm.createDirectory(at: folder, withIntermediateDirectories: true, attributes: [.posixPermissions: 0o700])
        let journal = journal ?? Self.journal(for: url)
        let temporary = folder.appendingPathComponent(".\(url.lastPathComponent).\(UUID().uuidString).tmp")
        let intent = try record(Intent(op: "replace", target: url.path, temporary: temporary.path, length: data.count, sha256: hash(data)), in: journal)
        if crashAfter == .intentWritten { throw Crash(stage: .intentWritten) }
        do {
            let fd = open(temporary.path, O_WRONLY | O_CREAT | O_EXCL | O_NOFOLLOW | O_CLOEXEC, permissions)
            guard fd >= 0 else { throw CocoaError(.fileWriteNoPermission, userInfo: [NSFilePathErrorKey: temporary.path]) }
            let handle = FileHandle(fileDescriptor: fd, closeOnDealloc: true)
            if crashAfter == .dataWritten {
                // Part of the bytes, as a write cut off by a kill would leave.
                try handle.write(contentsOf: data.prefix(max(1, data.count / 2)))
                try? handle.close()
                throw Crash(stage: .dataWritten)
            }
            try handle.write(contentsOf: data)
            try handle.synchronize()
            try handle.close()
            if crashAfter == .dataSynced { throw Crash(stage: .dataSynced) }
            guard rename(temporary.path, url.path) == 0 else { throw CocoaError(.fileWriteUnknown, userInfo: [NSFilePathErrorKey: url.path]) }
            syncFolder(folder)
            if crashAfter == .renamed { throw Crash(stage: .renamed) }
        } catch let crash as Crash {
            throw crash
        } catch {
            unlink(temporary.path)
            try? fm.removeItem(at: intent)
            throw error
        }
        try? fm.removeItem(at: intent)
        rmdir(intent.deletingLastPathComponent().path)
    }

    /// Adds `data` to the end of `url` (made if missing), durably; a torn
    /// append is cut back at recovery.
    public static func append(_ data: Data, to url: URL, journal: URL? = nil, crashAfter: Stage? = nil) throws {
        let fm = FileManager.default
        if !fm.fileExists(atPath: url.path) {
            try fm.createDirectory(at: url.deletingLastPathComponent(), withIntermediateDirectories: true)
            guard fm.createFile(atPath: url.path, contents: nil, attributes: [.posixPermissions: 0o600]) else {
                throw CocoaError(.fileWriteUnknown, userInfo: [NSFilePathErrorKey: url.path])
            }
        }
        let length = ((try? fm.attributesOfItem(atPath: url.path))?[.size] as? Int) ?? 0
        let intent = try record(Intent(op: "append", target: url.path, length: length, added: data.count, sha256: hash(data)),
                                in: journal ?? Self.journal(for: url))
        if crashAfter == .intentWritten { throw Crash(stage: .intentWritten) }
        let handle = try FileHandle(forWritingTo: url)
        do {
            try handle.seek(toOffset: UInt64(length))
            if crashAfter == .dataWritten {
                // Half the bytes, as a write cut off by a kill would leave.
                try handle.write(contentsOf: data.prefix(max(1, data.count / 2)))
                try? handle.close()
                throw Crash(stage: .dataWritten)
            }
            try handle.write(contentsOf: data)
            try handle.synchronize()
            try handle.close()
            if crashAfter == .dataSynced || crashAfter == .renamed { throw Crash(stage: crashAfter!) }
        } catch let crash as Crash {
            throw crash
        } catch {
            try? handle.close()
            // Put the file back as it was.
            truncate(url.path, off_t(length))
            try? fm.removeItem(at: intent)
            throw error
        }
        try? fm.removeItem(at: intent)
        rmdir(intent.deletingLastPathComponent().path)
    }

    /// Writes an intent so it's either whole or absent, and returns its file.
    private static func record(_ intent: Intent, in journal: URL) throws -> URL {
        try FileManager.default.createDirectory(at: journal, withIntermediateDirectories: true, attributes: [.posixPermissions: 0o700])
        let name = UUID().uuidString
        let partial = journal.appendingPathComponent("\(name).partial")
        let final = journal.appendingPathComponent("\(name).intent")
        let data = try JSONEncoder().encode(intent)
        let fd = open(partial.path, O_WRONLY | O_CREAT | O_EXCL | O_NOFOLLOW | O_CLOEXEC, 0o600)
        guard fd >= 0 else { throw CocoaError(.fileWriteNoPermission, userInfo: [NSFilePathErrorKey: partial.path]) }
        let handle = FileHandle(fileDescriptor: fd, closeOnDealloc: true)
        try handle.write(contentsOf: data)
        try handle.synchronize()
        try handle.close()
        guard rename(partial.path, final.path) == 0 else { throw CocoaError(.fileWriteUnknown, userInfo: [NSFilePathErrorKey: final.path]) }
        syncFolder(journal)
        return final
    }

    static func syncFolder(_ folder: URL) {
        let fd = open(folder.path, O_RDONLY)
        guard fd >= 0 else { return }
        _ = fsync(fd)
        close(fd)
    }

    // MARK: Recovery

    /// Finishes or rolls back every write `journal` says was under way, and
    /// removes temporary files a killed write left. Safe to run any time no
    /// write is under way (when a store opens).
    @discardableResult
    public static func recover(journal: URL) -> Recovery {
        let fm = FileManager.default
        var result = Recovery()
        let entries = (try? fm.contentsOfDirectory(at: journal, includingPropertiesForKeys: nil)) ?? []
        for entry in entries {
            if entry.pathExtension == "partial" {
                // An intent cut short: its write never began.
                try? fm.removeItem(at: entry)
                continue
            }
            guard entry.pathExtension == "intent" else { continue }
            defer { try? fm.removeItem(at: entry) }
            guard let data = try? Data(contentsOf: entry), let intent = try? JSONDecoder().decode(Intent.self, from: data) else {
                result.strays += 1
                continue
            }
            let target = URL(fileURLWithPath: intent.target)
            switch intent.op {
            case "replace":
                guard let temporary = intent.temporary.map({ URL(fileURLWithPath: $0) }) else { continue }
                if let bytes = try? Data(contentsOf: temporary) {
                    if bytes.count == intent.length, hash(bytes) == intent.sha256, rename(temporary.path, target.path) == 0 {
                        syncFolder(target.deletingLastPathComponent())
                        result.finished += 1
                    } else {
                        try? fm.removeItem(at: temporary)
                        result.rolledBack += 1
                    }
                } else if let bytes = try? Data(contentsOf: target), hash(bytes) == intent.sha256 {
                    // Renamed already; only the intent was left.
                    result.finished += 1
                } else {
                    result.rolledBack += 1
                }
            case "append":
                guard let handle = try? FileHandle(forUpdating: target) else { continue }
                defer { try? handle.close() }
                let size = (try? handle.seekToEnd()).map(Int.init) ?? 0
                let added = intent.added ?? 0
                if size > intent.length {
                    try? handle.seek(toOffset: UInt64(intent.length))
                    let tail = (try? handle.read(upToCount: added)) ?? Data()
                    if size == intent.length + added, tail.count == added, hash(tail) == intent.sha256 {
                        result.finished += 1
                    } else {
                        try? handle.truncate(atOffset: UInt64(intent.length))
                        try? handle.synchronize()
                        result.rolledBack += 1
                    }
                } else {
                    result.rolledBack += size == intent.length ? 1 : 0
                }
            default:
                result.strays += 1
            }
        }
        rmdir(journal.path)
        return result
    }

    /// Recovers the journal beside `folder`'s files and removes temporary
    /// files there that no journal names (a write killed before its intent
    /// was recorded never got that far, so they can only be leftovers).
    @discardableResult
    public static func recover(folder: URL) -> Recovery {
        var result = recover(journal: folder.appendingPathComponent(folderName, isDirectory: true))
        let fm = FileManager.default
        for file in (try? fm.contentsOfDirectory(atPath: folder.path)) ?? [] where file.hasPrefix(".") && file.hasSuffix(".tmp") {
            try? fm.removeItem(at: folder.appendingPathComponent(file))
            result.strays += 1
        }
        return result
    }
}
