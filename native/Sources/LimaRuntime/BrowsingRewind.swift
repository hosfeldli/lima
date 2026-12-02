import Foundation
import LimaProtocol
import LimaStorage

/// Browsing Rewind: pages you closed (or Lima closed for you in a cleanup),
/// with the space and folder they were in, so they can come back where they
/// were. Recorded by the browser from its own session events, never from
/// private windows; kept encrypted for 30 days (3,000 pages).
struct BrowsingEntry: Codable, Equatable, Sendable {
    var id: String
    var url: String
    var title: String
    var icon: String?
    /// A small JPEG of the page when you last saw it (optional).
    var thumbnail: String?
    var at: Double
    var space: String?
    var spaceName: String?
    var folder: String?
    var folderId: String?
    var workspaceId: String?
    /// closed, cleanup, dismissed (Mini Lima), folder (a closed folder), agent.
    var reason: String
    /// Pages closed together (a folder, a cleanup) share one.
    var groupId: String?
    var restoredAt: Double?
    var recovery: JSONValue?
}

extension Runtime {
    static let browsingCollection = "browsingRewind"

    @Sendable static func browsingOwner(_ context: CallContext) throws {
        guard context.origin == .browser else { throw BridgeError(.notAuthorized, "only you can see what you browsed") }
    }

    func registerBrowsingRewind() {
        let browserOnly = Self.browsingOwner
        register("browsing.record") { [unowned self] params, context in
            try browserOnly(context)
            let raw = try params.decode("entries", as: [BrowsingEntry].self)
            for var entry in raw.prefix(200) {
                guard let url = URL(string: entry.url), ["http", "https"].contains(url.scheme?.lowercased() ?? ""), url.user == nil, entry.url.count <= 4096 else { continue }
                entry.title = String(entry.title.prefix(300))
                entry.icon = entry.icon.flatMap { $0.count <= 8000 && ($0.hasPrefix("data:image/") || $0.hasPrefix("https://")) ? $0 : nil }
                entry.thumbnail = entry.thumbnail.flatMap { $0.count <= 60_000 && $0.hasPrefix("data:image/jpeg;base64,") ? $0 : nil }
                if entry.reason != "clear" || (try? JSONEncoder().encode(entry.recovery))?.count ?? Int.max > 196_608 {
                    entry.recovery = nil
                }
                try await self.store.put(entry, collection: Self.browsingCollection, id: entry.id)
            }
            // 30 days and 3,000 pages.
            let all = try await self.store.all(BrowsingEntry.self, collection: Self.browsingCollection).sorted { $0.at > $1.at }
            let oldest = Date().timeIntervalSince1970 * 1000 - 30 * 86_400_000
            for (index, entry) in all.enumerated() where index >= 3000 || entry.at < oldest {
                try await self.store.delete(collection: Self.browsingCollection, id: entry.id)
            }
            self.broadcast("browsing.changed", .object([:]))
            return .null
        }
        register("browsing.list") { [unowned self] params, context in
            try browserOnly(context)
            var all = try await self.store.all(BrowsingEntry.self, collection: Self.browsingCollection)
            let terms = (params.optionalString("query") ?? "").lowercased().split(separator: " ").map(String.init)
            if !terms.isEmpty { all = all.filter { entry in terms.allSatisfy { entry.title.lowercased().contains($0) || entry.url.lowercased().contains($0) } } }
            if let group = params.optionalString("groupId") { all = all.filter { $0.groupId == group } }
            if let since = params?["since"]?.doubleValue { all = all.filter { $0.at >= since } }
            let limit = min(max(params?["limit"]?.intValue ?? 500, 1), 3000)
            return try JSONValue.from(all.sorted { $0.at > $1.at }.prefix(limit).map { entry in
                var summary = entry
                summary.recovery = nil
                return summary
            })
        }
        register("browsing.recovery") { [unowned self] params, context in
            try browserOnly(context)
            return try await self.store.get(BrowsingEntry.self, collection: Self.browsingCollection, id: params.string("id"))?.recovery ?? .null
        }
        register("browsing.markRestored") { [unowned self] params, context in
            try browserOnly(context)
            for id in (params?["ids"]?.arrayValue ?? []).compactMap(\.stringValue) {
                guard var entry = try await self.store.get(BrowsingEntry.self, collection: Self.browsingCollection, id: id) else { continue }
                entry.restoredAt = Date().timeIntervalSince1970 * 1000
                try await self.store.put(entry, collection: Self.browsingCollection, id: id)
            }
            return .null
        }
        // Surface cleanup through the regular browser window after approval.
        register("tabs.analyze") { [unowned self] _, context in
            guard context.origin != .browser else { throw BridgeError(.badRequest, "use the cleanup page") }
            _ = try await self.approveAction(context, question: "Allow this MCP connection to analyze tabs in your current browser window?",
                facts: [.init(label: "Shares", value: "Tab titles and addresses, to suggest a cleanup")], risk: "access", allowTask: true, autonomy: false)
            return try await self.browserCalls.call(self, kind: "tabsAnalyze")
        }
        register("tabs.proposeCleanup") { [unowned self] _, context in
            guard context.origin != .browser else { throw BridgeError(.badRequest, "use the cleanup page") }
            return try await self.browserCalls.call(self, kind: "tabsProposeCleanup")
        }
        register("browsing.delete") { [unowned self] params, context in
            try browserOnly(context)
            if params?["all"]?.boolValue == true {
                for entry in try await self.store.all(BrowsingEntry.self, collection: Self.browsingCollection) { try await self.store.delete(collection: Self.browsingCollection, id: entry.id) }
            } else { try await self.store.delete(collection: Self.browsingCollection, id: try params.string("id")) }
            return .null
        }
    }
}

/// Stable references to Lima's resources, shared by every feature (the
/// journal, briefings, research cards, relationships, automations):
/// `lima:<type>/<id>`. Resolving one gives its title and where it opens,
/// without copying its content.
extension Runtime {
    static func resourceReference(type: String, id: String) -> String { "lima:\(type)/\(id)" }

    func resolveResource(_ reference: String) async -> JSONValue {
        guard reference.hasPrefix("lima:"), let slash = reference.firstIndex(of: "/") else { return .null }
        let type = String(reference[reference.index(reference.startIndex, offsetBy: 5)..<slash])
        let id = String(reference[reference.index(after: slash)...])
        func row(_ title: String, _ link: String?) -> JSONValue {
            .object(["reference": .string(reference), "type": .string(type), "id": .string(id), "title": .string(title), "link": link.map(JSONValue.string) ?? .null])
        }
        switch type {
        case "note":
            guard let note = try? await notes.get(id) else { return .null }
            return row(note.title, "about:lima?note=\(id)")
        case "workspace":
            guard let workspace = try? await workspaces.get(id) else { return .null }
            return row(workspace.name, workspace.conversationID.map { "about:lima?chat=\($0)" })
        case "automation":
            guard let automation = try? await store.get(Automation.self, collection: Self.automationsCollection, id: id) else { return .null }
            return row(automation.title, "about:lima?view=automations&id=\(id)")
        case "task":
            guard let task = try? await orchestrator.get(id) else { return .null }
            return row(task.title, nil)
        case "page":
            return row(id, id.hasPrefix("http") ? id : nil)
        default:
            return .null
        }
    }

    func registerResources() {
        register("resources.resolve") { [unowned self] params, context in
            if context.origin == .mcp { try await self.requireMCPScope("notes:read", context: context, action: "look up your Lima resources") }
            let references = (params?["references"]?.arrayValue ?? []).compactMap(\.stringValue).prefix(100)
            var out: [JSONValue] = []
            for reference in references { out.append(await self.resolveResource(reference)) }
            return .array(out)
        }
    }
}

extension Runtime {
    /// A live value in a note: one GET to an https address you wrote in the
    /// note and confirmed, without cookies; a number read from its JSON.
    func registerLiveValues() {
        register("notes.liveValue") { params, context in
            guard context.origin == .browser else { throw BridgeError(.notAuthorized, "only you refresh a live value") }
            guard let url = URL(string: try params.string("url")), url.scheme == "https", url.host != nil, url.user == nil else { throw BridgeError(.badRequest, "Live values come from https addresses.") }
            var request = URLRequest(url: url, timeoutInterval: 10)
            request.setValue("application/json", forHTTPHeaderField: "Accept")
            request.httpShouldHandleCookies = false
            let session = URLSession(configuration: .ephemeral)
            let (data, response) = try await session.data(for: request)
            guard (response as? HTTPURLResponse)?.statusCode == 200, data.count <= 1_000_000 else { throw BridgeError(.badRequest, "That address didn't return data.") }
            var value: Any = try JSONSerialization.jsonObject(with: data, options: [.fragmentsAllowed])
            let path = (params.optionalString("path") ?? "").replacingOccurrences(of: "[", with: ".").replacingOccurrences(of: "]", with: "")
            for key in path.split(separator: ".").map(String.init) where !key.isEmpty {
                if let object = value as? [String: Any], let next = object[key] { value = next }
                else if let array = value as? [Any], let index = Int(key), array.indices.contains(index) { value = array[index] }
                else { throw BridgeError(.badRequest, "Nothing at \(path).") }
            }
            let number = (value as? NSNumber)?.doubleValue ?? (value as? String).flatMap(Double.init)
            guard let number, number.isFinite else { throw BridgeError(.badRequest, "That isn't a number.") }
            return .object(["value": .number(number)])
        }
    }
}
