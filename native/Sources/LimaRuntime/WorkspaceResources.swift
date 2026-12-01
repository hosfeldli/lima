import CryptoKit
import Foundation
import LimaNotes
import LimaProtocol
import LimaStorage

/// Something that belongs to a workspace without living in it. The note or
/// page stays where it is, in one copy, and can be linked to any number of
/// workspaces. Links are their own records, so workspaces saved by earlier
/// versions of Lima are never rewritten, and those versions ignore them.
public struct ResourceAssociation: Codable, Equatable, Sendable {
    public enum Kind: String, Codable, Sendable { case note, page }
    public enum Source: String, Codable, Sendable { case user, agent, migration, workspace }

    public var id: String
    public var workspaceID: String
    public var kind: Kind
    /// A note's id, or a page's address.
    public var reference: String
    public var title: String?
    public var pinned: Bool
    public var source: Source
    public var createdAt: Double

    /// The same workspace and resource always give the same id, so linking
    /// twice can't make two records.
    static func id(workspace: String, kind: Kind, reference: String) -> String {
        let parts = [workspace, kind.rawValue, reference].joined(separator: "\u{1F}")
        return SHA256.hash(data: Data(parts.utf8)).prefix(16).map { String(format: "%02x", $0) }.joined()
    }
}

public actor WorkspaceResources {
    static let collection = "resource-associations"
    private static let migrated = "resources.migratedWorkspaces"

    private let store: EncryptedStore
    private var links: [String: ResourceAssociation] = [:]
    /// Workspaces whose notes have been linked.
    private var done: Set<String>
    private var unsaved = false
    private var failing = false
    /// For tests: the next new link isn't saved.
    func failNextLink() { failing = true }
    private var saving: Task<Void, Error>?

    init(store: EncryptedStore) async throws {
        self.store = store
        done = Set(try await store.get([String].self, collection: "settings", id: Self.migrated) ?? [])
        for link in try await store.all(ResourceAssociation.self, collection: Self.collection) { links[link.id] = link }
    }

    /// The note a tab's address opens, or nil.
    static func noteID(_ url: String) -> String? {
        guard url.hasPrefix("about:lima?"), let items = URLComponents(string: url)?.queryItems,
              let id = items.first(where: { $0.name == "note" })?.value, !id.isEmpty else { return nil }
        // A fragment isn't part of the id.
        return id.split(separator: "#").first.map(String.init)
    }

    /// Pinned first, then newest.
    func list(workspace: String? = nil, kind: ResourceAssociation.Kind? = nil, reference: String? = nil) -> [ResourceAssociation] {
        links.values.filter { link in
            (workspace == nil || link.workspaceID == workspace) && (kind == nil || link.kind == kind)
                && (reference == nil || link.reference == reference)
        }.sorted { ($0.pinned ? 1 : 0, $0.createdAt, $0.id) > ($1.pinned ? 1 : 0, $1.createdAt, $1.id) }
    }

    /// Links it, or returns the link that's already there unchanged.
    @discardableResult
    func link(workspace: String, kind: ResourceAssociation.Kind, reference: String, title: String? = nil,
              source: ResourceAssociation.Source) async throws -> ResourceAssociation {
        let id = ResourceAssociation.id(workspace: workspace, kind: kind, reference: reference)
        if let existing = links[id] { return existing }
        let link = ResourceAssociation(id: id, workspaceID: workspace, kind: kind, reference: reference, title: title,
                                       pinned: false, source: source, createdAt: Date().timeIntervalSince1970 * 1000)
        links[id] = link
        do {
            if failing { failing = false; throw BridgeError(.internalError, "test failure") }
            try await store.put(link, collection: Self.collection, id: id)
        } catch { links[id] = nil; throw error }
        return link
    }

    func unlink(workspace: String, kind: ResourceAssociation.Kind, reference: String) async throws {
        let id = ResourceAssociation.id(workspace: workspace, kind: kind, reference: reference)
        guard links[id] != nil else { return }
        try await store.delete(collection: Self.collection, id: id)
        links[id] = nil
    }

    func pin(workspace: String, kind: ResourceAssociation.Kind, reference: String, pinned: Bool) async throws -> ResourceAssociation {
        let id = ResourceAssociation.id(workspace: workspace, kind: kind, reference: reference)
        guard var link = links[id] else { throw BridgeError(.badRequest, "That isn't linked to this workspace.") }
        link.pinned = pinned
        try await store.put(link, collection: Self.collection, id: id)
        // It may have been unlinked while this was saving.
        guard links[id] != nil else {
            try await store.delete(collection: Self.collection, id: id)
            throw BridgeError(.badRequest, "That isn't linked to this workspace any more.")
        }
        links[id] = link
        return link
    }

    /// A permanently deleted note leaves every workspace.
    func forget(kind: ResourceAssociation.Kind, reference: String) async throws {
        for link in links.values where link.kind == kind && link.reference == reference {
            try await store.delete(collection: Self.collection, id: link.id)
            links[link.id] = nil
        }
    }

    func ids(ofWorkspaces ids: Set<String>) -> [String] { links.values.filter { ids.contains($0.workspaceID) }.map(\.id) }

    /// Their records were deleted along with their workspaces.
    func dropped(_ ids: [String]) { for id in ids { links[id] = nil } }

    /// Links each earlier workspace's notes once, so a note you unlink later
    /// isn't linked again at the next start. Links only add records, so if
    /// this fails Lima still opens, and the rest are tried next time.
    func migrate(_ workspaces: [Workspace]) async {
        for workspace in workspaces where !done.contains(workspace.id) {
            do {
                for tab in workspace.tabs {
                    guard let note = Self.noteID(tab.url) else { continue }
                    try await link(workspace: workspace.parentID ?? workspace.id, kind: .note, reference: note, source: .migration)
                }
                try await finish(workspace.id)
            } catch {
                FileHandle.standardError.write(Data("linking workspace \(workspace.id) postponed: \(error)\n".utf8))
            }
        }
    }

    /// A workspace made now is linked as it's saved, so it has nothing to migrate.
    func startedFresh(_ id: String) async throws { try await finish(id) }

    /// The set is kept in memory and changed before anything waits, so two
    /// workspaces finishing together both stay in it.
    private func finish(_ id: String) async throws {
        guard done.insert(id).inserted else { return }
        try await saveDone()
    }

    /// One writer at a time: an older list can't be saved over a newer one.
    private func saveDone() async throws {
        unsaved = true
        if let saving { return try await saving.value }
        let task = Task {
            defer { saving = nil }
            while unsaved {
                unsaved = false
                do { try await store.put(done.sorted(), collection: "settings", id: Self.migrated) }
                catch { unsaved = true; throw error }
            }
        }
        saving = task
        try await task.value
    }
}

extension Runtime {
    func registerWorkspaceResources() {
        @Sendable func userOnly(_ context: CallContext) throws {
            guard context.origin == .browser, context.workspaceID == nil else {
                throw BridgeError(.notAuthorized, "Only you can change what's linked to a workspace.")
            }
        }
        /// The user's chosen workspace, or an agent's own. Helpers' links
        /// belong to the workspace that started them.
        @Sendable func owner(_ runtime: Runtime, _ params: JSONValue?, _ context: CallContext) async throws -> String {
            let id: String
            if let bound = context.workspaceID {
                guard params.optionalString("id").map({ $0 == bound }) ?? true else { throw WorkspaceError.outsideWorkspace }
                id = bound
            } else if context.origin == .browser {
                id = try params.string("id")
            } else {
                throw BridgeError(.notAuthorized, "Only Lima and a workspace's own agent can use its links.")
            }
            let workspace = try await runtime.workspaces.get(id)
            return workspace.parentID ?? workspace.id
        }
        @Sendable func resource(_ params: JSONValue?) throws -> (ResourceAssociation.Kind, String) {
            guard let kind = ResourceAssociation.Kind(rawValue: try params.string("kind")) else { throw BridgeError(.badRequest, "Link a note or a page.") }
            let reference = try params.string("reference")
            guard (1...4096).contains(reference.utf8.count) else { throw BridgeError(.badRequest, "That reference is too long or empty.") }
            return (kind, reference)
        }

        // Ids, addresses and titles only: reading a note still needs its own permission.
        register("workspace.resources") { [unowned self] params, context in
            let id = try await owner(self, params, context)
            let kind = params.optionalString("kind").flatMap(ResourceAssociation.Kind.init(rawValue:))
            return try JSONValue.from(await self.resources.list(workspace: id, kind: kind))
        }
        register("workspace.linkResource") { [unowned self] params, context in
            let id = try await owner(self, params, context)
            let (kind, reference) = try resource(params)
            switch kind {
            case .note: _ = try await self.notes.get(reference)
            case .page:
                guard let url = URL(string: reference), ["http", "https"].contains(url.scheme?.lowercased()), url.host != nil,
                      url.user == nil, url.password == nil else { throw BridgeError(.badRequest, "Link a web page's address.") }
            }
            let link = try await self.resources.link(workspace: id, kind: kind, reference: reference,
                                                     title: params.optionalString("title").map { String($0.prefix(200)) },
                                                     source: context.workspaceID == nil ? .user : .agent)
            self.broadcast("workspace.resources", .object(["id": .string(id)]))
            return try JSONValue.from(link)
        }
        register("workspace.unlinkResource") { [unowned self] params, context in
            try userOnly(context)
            let id = try await owner(self, params, context)
            let (kind, reference) = try resource(params)
            try await self.resources.unlink(workspace: id, kind: kind, reference: reference)
            self.broadcast("workspace.resources", .object(["id": .string(id)]))
            return .null
        }
        register("workspace.pinResource") { [unowned self] params, context in
            try userOnly(context)
            let id = try await owner(self, params, context)
            let (kind, reference) = try resource(params)
            let link = try await self.resources.pin(workspace: id, kind: kind, reference: reference, pinned: params?["pinned"]?.boolValue == true)
            self.broadcast("workspace.resources", .object(["id": .string(id)]))
            return try JSONValue.from(link)
        }
        // Every note's workspaces at once, for the Notebook: { noteID: [workspaceID] }.
        register("notes.workspaces") { [unowned self] _, context in
            try userOnly(context)
            var byNote: [String: [JSONValue]] = [:]
            for link in await self.resources.list(kind: .note) { byNote[link.reference, default: []].append(.string(link.workspaceID)) }
            return .object(byNote.mapValues(JSONValue.array))
        }
    }
}
