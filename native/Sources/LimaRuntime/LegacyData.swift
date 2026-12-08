import AppKit
import Foundation
import LimaContext
import LimaProtocol
import LimaStorage

/// Data that earlier versions of Lima kept for features Lima 6 removed: the
/// activity recorder and weekly reports, built-in AI conversations and AI
/// workspaces. Lima reads these records directly, offers exports, and never
/// changes them except to delete stored activity once you've seen the notice.
/// Workspace project folders on disk are never touched.
extension Runtime {
    func registerLegacyData() {
        @Sendable func browserOnly(_ context: CallContext) throws {
            guard context.origin == .browser else { throw BridgeError(.notAuthorized, "Only Lima's own windows can do this.") }
        }
        // What's left from earlier versions, so the browser can show its
        // one-time notices.
        register("legacy.status") { [unowned self] _, context in
            try browserOnly(context)
            let activity = try await LegacyActivity.summary(store: self.store)
            let conversations = try await self.store.count(collection: LegacyConversationExport.collection)
            let workspaces = try await self.store.count(collection: LegacyWorkspaces.collection)
            return .object([
                "activity": .object(["events": .number(Double(activity.events)), "reports": .number(Double(activity.reports))]),
                "conversations": .number(Double(conversations)),
                "workspaces": .number(Double(workspaces)),
            ])
        }
        // Activity history and weekly reports as Markdown, in a new folder.
        register("legacy.exportActivity") { [unowned self] params, context in
            try browserOnly(context)
            let root = URL(fileURLWithPath: try params.string("path"))
            let summary: LegacyActivity.Summary
            do {
                summary = try await LegacyActivity.export(store: self.store, to: root)
            } catch let error as LegacyActivity.ExportError {
                throw BridgeError(.badRequest, error.description)
            }
            if params?["reveal"]?.boolValue == true { await MainActor.run { NSWorkspace.shared.activateFileViewerSelecting([root]) } }
            return .object(["path": .string(root.path), "events": .number(Double(summary.events)), "reports": .number(Double(summary.reports))])
        }
        // Image Studio was removed in Lima 6. Its documents stay where they
        // were; this shows one (or the folder that holds them) in Finder.
        register("legacy.revealStudio") { [unowned self] params, context in
            try browserOnly(context)
            let folders = LegacyStudio.folders(data: self.paths.data)
            var target = folders.first { FileManager.default.fileExists(atPath: $0.path) } ?? self.paths.data
            if let id = params.optionalString("document"), UUID(uuidString: id)?.uuidString == id,
               let found = folders.map({ $0.appendingPathComponent(id, isDirectory: true) }).first(where: { FileManager.default.fileExists(atPath: $0.path) }) {
                target = found
            }
            await MainActor.run { NSWorkspace.shared.activateFileViewerSelecting([target]) }
            return .object(["path": .string(target.path)])
        }
        register("legacy.deleteActivity") { [unowned self] _, context in
            try browserOnly(context)
            let removed = try await LegacyActivity.delete(store: self.store)
            return .object(["events": .number(Double(removed.events)), "reports": .number(Double(removed.reports))])
        }
    }
}

/// Where Lima 5's Image Studio kept its documents (each a folder of PNG or
/// SVG revisions). Lima 6 leaves them in place.
enum LegacyStudio {
    static func folders(data: URL) -> [URL] {
        ["image-documents", "vector-documents", "animation-documents", "studio-files"].map {
            data.appendingPathComponent($0, isDirectory: true)
        }
    }
}

/// The parts of a Lima 5 AI workspace the browser's sidebar migration reads.
/// Unknown and missing fields are ignored, and nothing is written back.
struct LegacyWorkspace: Decodable, Sendable {
    struct Tab: Codable, Sendable, Equatable {
        var url: String
        var title: String
        var folder: String?
        var icon: String?
        var label: String?
    }
    struct TabFolderStyle: Codable, Sendable, Equatable {
        var path: String
        var icon: String?
        var collapsed: Bool?
    }
    struct Bookmark: Codable, Sendable, Equatable {
        var url: String
        var title: String
        var folder: String
    }

    var id: String
    var name: String
    var parentID: String?
    var tabs: [Tab]
    var tabFolderStyles: [TabFolderStyle]?
    var bookmarks: [Bookmark]
    var createdAt: Double

    private enum CodingKeys: String, CodingKey { case id, name, parentID, tabs, tabFolderStyles, bookmarks, createdAt }

    /// Lenient: a workspace from an early Lima 5 build without tabs,
    /// bookmarks or a date still migrates, and one unreadable tab, folder
    /// style or bookmark is dropped instead of the whole workspace.
    init(from decoder: Decoder) throws {
        let container = try decoder.container(keyedBy: CodingKeys.self)
        id = try container.decode(String.self, forKey: .id)
        let rawName = (try? container.decodeIfPresent(String.self, forKey: .name)) ?? nil
        name = rawName.flatMap { $0.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty ? nil : $0 } ?? "Workspace"
        parentID = (try? container.decodeIfPresent(String.self, forKey: .parentID)) ?? nil
        tabs = Self.lossy(Tab.self, container, .tabs).filter { !$0.url.isEmpty }
        let styles = Self.lossy(TabFolderStyle.self, container, .tabFolderStyles)
        tabFolderStyles = styles.isEmpty ? nil : styles
        bookmarks = Self.lossy(Bookmark.self, container, .bookmarks).filter { !$0.url.isEmpty }
        createdAt = (try? container.decodeIfPresent(Double.self, forKey: .createdAt)) ?? nil ?? 0
    }

    private struct Lossy<T: Decodable>: Decodable {
        let value: T?
        init(from decoder: Decoder) throws { value = try? T(from: decoder) }
    }

    private static func lossy<T: Decodable>(_ type: T.Type, _ container: KeyedDecodingContainer<CodingKeys>, _ key: CodingKeys) -> [T] {
        ((try? container.decodeIfPresent([Lossy<T>].self, forKey: key)) ?? nil)?.compactMap(\.value) ?? []
    }

    /// A tab folder path, tidied: up to three levels of short names, or nil.
    static func tabFolder(_ raw: String?) -> String? {
        let parts = (raw ?? "").split(separator: "/").map { String($0.split(whereSeparator: \.isWhitespace).joined(separator: " ").prefix(40)) }
            .filter { !$0.isEmpty && $0 != "." && $0 != ".." }
        return parts.isEmpty ? nil : parts.prefix(3).joined(separator: "/")
    }

    /// A folder path below the workspace: a leading level named after the
    /// workspace itself is dropped (store format 2 did this on disk).
    func folderPath(_ raw: String?) -> String? {
        var parts = (raw ?? "").split(separator: "/")
            .map { $0.split(whereSeparator: \.isWhitespace).joined(separator: " ") }
            .filter { !$0.isEmpty && $0 != "." && $0 != ".." }
        let own = name.split(whereSeparator: \.isWhitespace).joined(separator: " ")
        while let first = parts.first, first.caseInsensitiveCompare(own) == .orderedSame { parts.removeFirst() }
        return Self.tabFolder(parts.joined(separator: "/"))
    }

    /// Folder paths as format 2 stored them, without rewriting the record.
    func flattened() -> LegacyWorkspace {
        var copy = self
        for index in copy.tabs.indices where copy.tabs[index].folder != nil { copy.tabs[index].folder = folderPath(copy.tabs[index].folder) }
        var merged: [TabFolderStyle] = []
        for var entry in tabFolderStyles ?? [] {
            guard let path = folderPath(entry.path) else { continue }
            entry.path = path
            if let index = merged.firstIndex(where: { $0.path == path }) {
                merged[index].icon = entry.icon ?? merged[index].icon
                merged[index].collapsed = entry.collapsed ?? merged[index].collapsed
            } else { merged.append(entry) }
        }
        copy.tabFolderStyles = merged.isEmpty ? nil : merged
        return copy
    }
}

/// A page linked to a Lima 5 workspace.
struct LegacyResourceLink: Decodable, Sendable {
    var workspaceID: String
    var kind: String
    var reference: String
    var title: String?
}

enum LegacyWorkspaces {
    static let collection = "workspaces"
    static let resourceCollection = "resource-associations"

    /// Every saved workspace, newest first, with folder paths tidied. A
    /// record that no longer decodes is skipped rather than failing them all.
    static func list(store: EncryptedStore) async throws -> [LegacyWorkspace] {
        var workspaces: [LegacyWorkspace] = []
        for info in try await store.info(collection: collection) {
            if let workspace = try? await store.get(LegacyWorkspace.self, collection: collection, id: info.id) {
                workspaces.append(workspace.flattened())
            }
        }
        return workspaces.sorted { $0.createdAt > $1.createdAt }
    }

    static func pages(store: EncryptedStore) async -> [LegacyResourceLink] {
        var links: [LegacyResourceLink] = []
        for info in (try? await store.info(collection: resourceCollection)) ?? [] {
            if let link = try? await store.get(LegacyResourceLink.self, collection: resourceCollection, id: info.id), link.kind == "page" {
                links.append(link)
            }
        }
        return links
    }
}

/// `lima-host seed-legacy-fixture`: writes records shaped like Lima 5's into
/// a test store, so packaged-browser tests can exercise the migrations. It
/// needs the store's key file (`LIMA_KEY_FILE`), which only test and
/// development profiles have; Lima's own store keeps its key sealed by the Secure Enclave.
public enum LegacyFixture {
    public static func seed(data: URL, keyFile: URL, records: JSONValue) async throws {
        guard case .object(let collections) = records else { throw BridgeError(.badRequest, "expected { collection: [ { id, value } ] }") }
        try FileManager.default.createDirectory(at: data, withIntermediateDirectories: true, attributes: [.posixPermissions: 0o700])
        let store = try EncryptedStore(directory: data.appendingPathComponent("store"), keyProvider: FileKeyProvider(url: keyFile))
        for (collection, items) in collections {
            for item in items.arrayValue ?? [] {
                guard let id = item["id"]?.stringValue, let value = item["value"] else { throw BridgeError(.badRequest, "each record needs id and value") }
                try await store.put(value, collection: collection, id: id)
            }
        }
    }
}
