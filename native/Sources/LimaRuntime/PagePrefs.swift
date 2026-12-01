import Foundation
import LimaProtocol
import LimaStorage

/// What Lima's pages remember: view choices, and text not sent yet. Drafts can
/// be private, so they're encrypted like the chats they're for, and changes
/// are announced by name only.
struct PagePrefs: Sendable {
    static let collection = "page-prefs"
    static let limit = 600
    static let valueLimit = 200_000

    let store: EncryptedStore

    static func check(_ key: String) throws {
        guard (1...300).contains(key.utf8.count), !key.unicodeScalars.contains(where: { $0.value < 32 || $0.value == 127 }) else {
            throw BridgeError(.badRequest, "That setting’s name isn’t valid.")
        }
    }

    /// The chat that unsent text belongs to, if it's for one.
    static func chat(_ key: String) -> String? {
        for prefix in ["draft.", "insert."] where key.hasPrefix(prefix) {
            let id = String(key.dropFirst(prefix.count))
            if UUID(uuidString: id) != nil { return id }
        }
        return nil
    }

    /// Everything saved, without unsent text from chats that were deleted,
    /// which is removed. One record that can't be read doesn't hide the rest.
    func all(chats: Set<String>) async throws -> [String: String] {
        var found: [String: String] = [:]
        for info in try await store.info(collection: Self.collection) {
            if let chat = Self.chat(info.id), !chats.contains(chat) { try await store.delete(collection: Self.collection, id: info.id) }
            // Left for its chat to take once.
            else if !info.id.hasPrefix("insert."), let value = try? await get(info.id) { found[info.id] = value }
        }
        return found
    }

    func get(_ key: String) async throws -> String? {
        try await store.get(String.self, collection: Self.collection, id: key)
    }

    /// Empty text needs no record. Past the limit, the oldest go.
    func set(_ key: String, _ value: String) async throws {
        guard !value.isEmpty else { return try await store.delete(collection: Self.collection, id: key) }
        try await store.put(value, collection: Self.collection, id: key)
        guard try await store.count(collection: Self.collection) > Self.limit else { return }
        let oldest = try await store.info(collection: Self.collection).filter { $0.id != key }.sorted { $0.updatedAt < $1.updatedAt }
        for info in oldest.prefix(oldest.count + 1 - Self.limit) { try await store.delete(collection: Self.collection, id: info.id) }
    }

    /// Reads and removes it in one step, so only one page gets it.
    func take(_ key: String) async throws -> String? {
        let box = Taken()
        try await store.transaction { store in
            box.value = try store.get(String.self, collection: Self.collection, id: key)
            try store.delete(collection: Self.collection, id: key)
        }
        return box.value
    }

    /// Written and read on either side of one transaction, never during it.
    private final class Taken: @unchecked Sendable { var value: String? }
}

extension Runtime {
    func registerPagePrefs() {
        let prefs = PagePrefs(store: store)
        @Sendable func key(_ params: JSONValue?, _ context: CallContext) throws -> String {
            guard context.origin == .browser, context.workspaceID == nil else { throw BridgeError(.notAuthorized, "Only Lima’s pages can use their settings.") }
            let key = try params.string("key")
            try PagePrefs.check(key)
            return key
        }
        register("pages.prefs") { [unowned self] _, context in
            guard context.origin == .browser, context.workspaceID == nil else { throw BridgeError(.notAuthorized, "Only Lima’s pages can use their settings.") }
            return .object(try await prefs.all(chats: Set(await self.conversations.list().map(\.id))).mapValues(JSONValue.string))
        }
        register("pages.pref") { params, context in
            try await prefs.get(try key(params, context)).map(JSONValue.string) ?? .null
        }
        register("pages.setPref") { [unowned self] params, context in
            let key = try key(params, context)
            let value = try params.string("value")
            guard value.utf8.count <= PagePrefs.valueLimit else { throw BridgeError(.badRequest, "That’s too long to save.") }
            try await prefs.set(key, value)
            // Never the value: every connected program gets this.
            self.broadcast("pages.pref", .object(["key": .string(key)]))
            return .null
        }
        register("pages.takePref") { params, context in
            try await prefs.take(try key(params, context)).map(JSONValue.string) ?? .null
        }
    }
}
