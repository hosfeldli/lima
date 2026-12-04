import Foundation
import LimaNotes
import LimaProtocol
import LimaStorage

/// What an app connected to Lima (an inbound MCP connection) can be granted.
/// A grant is one connection, one capability and one scope, for once, this
/// session or always (docs/architecture/lima-6-brief.md, "Trust and permissions").
///
/// Apps only read and create (decided 2026-12-04): they read tabs, pages,
/// notes, bookmarks, history and Rewind, and create or edit notes, canvases
/// and research boards. Nothing here opens, closes, moves, switches or
/// reloads a tab, organizes folders, runs Cleanup, Clear All or an
/// automation, or changes a setting. Grants for the kinds Lima 6.0 had
/// (`tabs.manage`, `navigation`, `organize`) are dropped when Lima loads them.
enum MCPCapability: String, Codable, CaseIterable, Sendable {
    case tabsRead = "tabs.read"
    case pageRead = "page.read"
    case notesRead = "notes.read"
    case notesWrite = "notes.write"
    case bookmarks
    case history
    case clipboard = "clipboard.read"
    case utilities

    /// Read: looks at data and changes nothing. Create: makes or edits your
    /// notes, canvases and research boards, each change one undoable step.
    enum Kind: String, Codable, Sendable { case read, create }

    var kind: Kind { self == .notesWrite ? .create : .read }

    /// Grant kinds earlier versions stored that Lima no longer offers.
    static let retired: Set<String> = ["tabs.manage", "navigation", "organize"]

    /// How Settings names it: "Claude can …".
    var label: String {
        switch self {
        case .tabsRead: "See your open tabs and tab folders"
        case .pageRead: "Read the pages in your tabs"
        case .notesRead: "Read notes, canvases and research boards"
        case .notesWrite: "Create and edit notes, canvases and research boards"
        case .bookmarks: "Search bookmarks"
        case .history: "Search history and Browsing Rewind"
        case .clipboard: "Search clipboard history"
        case .utilities: "Use calculators and formatters"
        }
    }

    /// Utilities need no sign-off; everything else comes with it.
    var allowedByDefault: Bool { self == .utilities }

    /// What the sign-off sheet lists, in the order people read it.
    static let signOffOrder: [MCPCapability] = [.tabsRead, .pageRead, .notesRead, .notesWrite, .bookmarks, .history, .clipboard]

    /// What "Allow for This …" covers: a site for pages, a folder for notes,
    /// and the whole capability otherwise.
    var scopeKind: MCPScope.Kind {
        switch self {
        case .pageRead: .site
        case .notesRead, .notesWrite: .folder
        default: .all
        }
    }
}

/// A grant's reach: everything (`*`), a site (`site:github.com`) or a note
/// folder and the folders inside it (`folder:Notes/Recipes`). Directory
/// scopes (`dir:/path`) are reserved for file access.
enum MCPScope {
    enum Kind { case all, site, folder }
    static let all = "*"

    static func site(_ host: String) -> String { "site:" + normalizedHost(host) }
    static func folder(_ path: String) -> String { "folder:" + path }

    static func normalizedHost(_ host: String) -> String {
        let lower = host.lowercased()
        return lower.hasPrefix("www.") ? String(lower.dropFirst(4)) : lower
    }

    /// Whether a grant for `granted` covers `requested`.
    static func covers(_ granted: String, _ requested: String) -> Bool {
        if granted == all || granted == requested { return true }
        if granted.hasPrefix("site:"), requested.hasPrefix("site:") {
            return requested.hasSuffix("." + granted.dropFirst(5))
        }
        if granted.hasPrefix("folder:"), requested.hasPrefix("folder:") {
            return requested.hasPrefix(granted + "/")
        }
        return false
    }

    /// "github.com", "Notes/Recipes", "Everything".
    static func label(_ scope: String) -> String {
        if scope == all { return "Everywhere" }
        if let colon = scope.firstIndex(of: ":") { return String(scope[scope.index(after: colon)...]) }
        return scope
    }
}

/// What no app gets, however it asks: no prompt, setting or automation can
/// grant these. Enforced here, before anything reaches the browser.
enum MCPHardDenial: String, CaseIterable, Sendable {
    case passwords, cookies
    case privateWindows = "private windows"
    case shellCommands = "shell commands"
    case settings = "Lima settings"
    case updates

    var message: String {
        "Apps connected to Lima can never use \(rawValue). Lima doesn't offer this to any app."
    }

    var error: BridgeError { BridgeError(.notAuthorized, message) }

    /// The hard denial a capability name falls under, if any. Every name
    /// that isn't one of MCPCapability's is refused too.
    static func forCapability(_ name: String) -> MCPHardDenial? {
        let lower = name.lowercased()
        let words: [(MCPHardDenial, [String])] = [
            (.passwords, ["password", "credential", "login", "keychain", "passkey", "secret"]),
            (.cookies, ["cookie", "storage", "session-token"]),
            (.privateWindows, ["private", "incognito"]),
            (.shellCommands, ["shell", "command", "exec", "terminal", "process"]),
            (.settings, ["setting", "pref", "config", "grant", "permission"]),
            (.updates, ["update", "install"]),
        ]
        return words.first { $0.1.contains { lower.contains($0) } }?.0
    }

    /// The hard denial an address falls under: Lima's own pages and
    /// settings, the password manager and browser internals.
    static func forURL(_ url: URL) -> MCPHardDenial? {
        let scheme = url.scheme?.lowercased() ?? ""
        let spec = url.absoluteString.lowercased()
        if spec.hasPrefix("about:logins") || spec.hasPrefix("about:keychain") { return .passwords }
        if ["about", "chrome", "resource", "moz-extension", "view-source", "jar", "moz-src"].contains(scheme) { return .settings }
        if ["javascript", "file", "data", "blob"].contains(scheme) { return .shellCommands }
        return nil
    }

    /// Runtime methods that belong to the user. An app can't call any
    /// method directly (only `mcp.tool`), but the categories name the error.
    static func forMethod(_ method: String) -> MCPHardDenial? {
        if method.hasPrefix("update.") { return .updates }
        if method == "storage.exportRecoveryKey" { return .passwords }
        if method.hasPrefix("google.") { return .passwords }
        if method.hasPrefix("system.") { return .shellCommands }
        if method.hasPrefix("pages.") || method.hasPrefix("mcp.") || method.hasPrefix("shortcuts.") { return .settings }
        return nil
    }
}

/// One app that connected to Lima, known by the name its MCP client gives.
struct MCPAppConnection: Codable, Sendable, Equatable {
    var id: String
    var name: String
    /// Off: revoked. Its grants are gone and it can't connect.
    var enabled: Bool
    var firstSeen: Double
    var lastSeen: Double
    /// When you signed off on this app: it then works without asking.
    var signedOffAt: Double? = nil
    /// The signed program that connected for it after you signed off. Later
    /// sessions must come from the same developer to use the sign-off.
    var signer: MCPCallerIdentity? = nil
}

struct MCPGrant: Codable, Sendable, Equatable {
    enum Duration: String, Codable, Sendable { case once, session, always }
    var id: String
    var connection: String
    var capability: MCPCapability
    var scope: String
    var duration: Duration
    /// The MCP session a session grant belongs to.
    var session: String?
    var at: Double
}

/// A saved set of what an app may read and create, applied to one app at a
/// time in Settings → Integrations. Lima has four; you can save more.
struct MCPPreset: Codable, Sendable, Equatable {
    var id: String
    var name: String
    var kinds: [MCPCapability]
    var builtIn = false

    static let builtIns: [MCPPreset] = [
        MCPPreset(id: "everything", name: "Read and create", kinds: MCPCapability.signOffOrder, builtIn: true),
        MCPPreset(id: "read-only", name: "Read only", kinds: MCPCapability.signOffOrder.filter { $0.kind == .read }, builtIn: true),
        MCPPreset(id: "notes", name: "Notes only", kinds: [.notesRead, .notesWrite], builtIn: true),
        MCPPreset(id: "research", name: "Research", kinds: [.tabsRead, .pageRead, .notesRead, .notesWrite, .bookmarks, .history], builtIn: true),
    ]

    var json: JSONValue {
        .object(["id": .string(id), "name": .string(name), "kinds": .array(kinds.map { .string($0.rawValue) }), "builtIn": .bool(builtIn)])
    }

    init(id: String, name: String, kinds: [MCPCapability], builtIn: Bool = false) {
        self.id = id
        self.name = name
        self.kinds = kinds
        self.builtIn = builtIn
    }

    /// Kinds Lima no longer offers are left out when a saved preset loads.
    init(from decoder: Decoder) throws {
        let container = try decoder.container(keyedBy: CodingKeys.self)
        id = try container.decode(String.self, forKey: .id)
        name = try container.decode(String.self, forKey: .name)
        kinds = try container.decode([String].self, forKey: .kinds).compactMap(MCPCapability.init(rawValue:))
        builtIn = false
    }

    /// The preset an app's lasting grants match exactly, if any.
    static func matching(_ connection: String, grants: [MCPGrant], presets: [MCPPreset]) -> String? {
        let held = Set(grants.filter { $0.connection == connection && $0.duration == .always && $0.scope == MCPScope.all }.map(\.capability))
        guard !held.isEmpty else { return nil }
        return presets.first { Set($0.kinds) == held }?.id
    }
}

/// Settings → Integrations' activity filters.
struct MCPActivityFilter: Sendable {
    var connection: String?
    var tool: String?
    /// read, create or denied.
    var kind: String?
    var since: Double?
    var until: Double?

    func matches(_ entry: MCPActivityEntry) -> Bool {
        if let connection, entry.connection != connection { return false }
        if let tool, entry.tool != tool { return false }
        if let since, entry.at < since { return false }
        if let until, entry.at >= until { return false }
        switch kind {
        case "denied": return entry.result == "denied"
        case "read", "create": return MCPTools.tool(entry.tool)?.kind.rawValue == kind
        default: return true
        }
    }
}

/// One call an app made, kept 30 days.
struct MCPActivityEntry: Codable, Sendable, Equatable {
    var id: String
    var connection: String
    var at: Double
    var tool: String
    var target: String
    /// done, denied or failed.
    var result: String
    var detail: String?
    /// How to put it back, for reversible calls.
    var undo: JSONValue?
    var undoneAt: Double?
}

/// Connections, grants, sessions and the activity log for apps that connect
/// to Lima. The single place that decides what an app may do.
actor MCPAccess {
    static let collection = "mcpAccess"
    static let activityCollection = "mcpActivity"
    static let keptActivity: Double = 30 * 86_400_000
    static let maximumActivity = 5000
    /// Closing many tabs at once previews first, even after sign-off. Note
    /// edits are undoable one by one and never preview.
    static let bulkTabs = 5
    static let bulkWindow: Double = 120_000

    private let store: EncryptedStore
    private var loaded = false
    private var connections: [String: MCPAppConnection] = [:]
    private var alwaysGrants: [MCPGrant] = []
    private var sessionGrants: [MCPGrant] = []
    /// Live MCP sessions and the socket connections each one uses.
    private var sessions: [String: String] = [:]
    private var clients: [String: [ClientConnection]] = [:]
    /// The program that started each session's `lima-host mcp`, and that
    /// process, so another process can't join the session.
    private var callers: [String: MCPCallerIdentity] = [:]
    private var peers: [String: Int32] = [:]
    /// Sessions you allowed for themselves only (the caller wasn't verified).
    private var sessionSignOffs: Set<String> = []
    /// Recent bulk-counted targets per connection and kind.
    private var recent: [String: [(target: String, at: Double)]] = [:]

    init(store: EncryptedStore) { self.store = store }

    static func now() -> Double { Date().timeIntervalSince1970 * 1000 }

    static func connectionID(_ name: String) -> String {
        let slug = name.lowercased().unicodeScalars.map { CharacterSet.alphanumerics.contains($0) ? Character($0) : "-" }
        let id = String(slug).split(separator: "-").joined(separator: "-")
        return id.isEmpty ? "unknown-app" : String(id.prefix(64))
    }

    private func load() async {
        guard !loaded else { return }
        loaded = true
        let saved = (try? await store.get([MCPAppConnection].self, collection: Self.collection, id: "connections")) ?? []
        connections = Dictionary(saved.map { ($0.id, $0) }, uniquingKeysWith: { first, _ in first })
        // Saved grants keep only known capabilities, so a hard-denied one
        // can't be planted in the store either. Kinds Lima no longer offers
        // (opening or moving tabs, organizing) are dropped, and the rest kept.
        let stored = (try? await store.get([JSONValue].self, collection: Self.collection, id: "grants")) ?? []
        alwaysGrants = Self.migrate(stored)
        alwaysGrants.removeAll { $0.duration != .always || connections[$0.connection]?.enabled != true }
        if alwaysGrants.count != stored.count { await saveGrants() }
        // Lima 5 granted scopes to every app at once; Lima 6 asks per app.
        try? await store.delete(collection: "settings", id: "mcp.grants")
        await prune()
    }

    /// Stored grants that are still offered; retired and unknown kinds go.
    static func migrate(_ stored: [JSONValue]) -> [MCPGrant] {
        stored.compactMap { value in
            guard let capability = value["capability"]?.stringValue, MCPCapability(rawValue: capability) != nil else { return nil }
            return try? value.decode(as: MCPGrant.self)
        }
    }

    private func saveConnections() async {
        try? await store.put(connections.values.sorted { $0.firstSeen < $1.firstSeen }, collection: Self.collection, id: "connections")
    }

    private func saveGrants() async {
        try? await store.put(alwaysGrants, collection: Self.collection, id: "grants")
    }

    // MARK: Connections and sessions

    /// Binds an MCP session (and one of its socket connections) to the app
    /// that opened it. A revoked app is refused. `peer` is the connecting
    /// process and `caller` the program that started it, read once per
    /// session.
    @discardableResult
    func attach(_ client: ClientConnection?, session: String, name: String?, peer: Int32? = nil,
                caller: @Sendable () -> MCPCallerIdentity? = { nil }) async throws -> MCPAppConnection {
        await load()
        let id: String
        if let bound = sessions[session] {
            if let peer, let first = peers[session], first != peer {
                throw BridgeError(.notAuthorized, "This MCP session belongs to another program.")
            }
            id = bound
        } else {
            let display = (name?.trimmingCharacters(in: .whitespacesAndNewlines)).flatMap { $0.isEmpty ? nil : String($0.prefix(60)) } ?? "Unknown app"
            id = Self.connectionID(display)
            if connections[id] == nil {
                connections[id] = MCPAppConnection(id: id, name: display, enabled: true, firstSeen: Self.now(), lastSeen: Self.now())
            }
        }
        guard var connection = connections[id], connection.enabled else {
            throw BridgeError(.notAuthorized, "\(connections[id]?.name ?? "This app")'s access to Lima is turned off in Settings → Integrations.")
        }
        if sessions[session] == nil {
            callers[session] = caller()
            peers[session] = peer
            // Connect in Settings signed off before the app first called:
            // the first verified program to connect for it is the one later
            // sessions must match.
            if connection.signedOffAt != nil, connection.signer == nil,
               case .verified(let identity) = MCPCaller.trust(app: id, name: connection.name, caller: callers[session], pinned: nil) {
                connection.signer = identity
                connections[id] = connection
                await saveConnections()
            }
        }
        // Each tool call opens a connection; "last used" needs only minutes.
        let stale = Self.now() - connection.lastSeen > 60_000 || sessions[session] == nil
        connection.lastSeen = Self.now()
        connections[id] = connection
        sessions[session] = id
        if let client { clients[session, default: []].append(client) }
        if stale { await saveConnections() }
        return connection
    }

    /// A socket closed. When a session's last one goes, the session ends
    /// and its session grants with it.
    func detach(_ client: ClientConnection) {
        for (session, list) in clients where list.contains(client) {
            let rest = list.filter { $0 != client }
            if rest.isEmpty { endSession(session) } else { clients[session] = rest }
        }
    }

    private func endSession(_ session: String) {
        clients[session] = nil
        sessions[session] = nil
        callers[session] = nil
        peers[session] = nil
        sessionSignOffs.remove(session)
        sessionGrants.removeAll { $0.session == session }
    }

    /// Whether a session's program is verified as the app (and as the one
    /// you allowed), so the app's lasting sign-off applies to it.
    func trust(_ id: String, session: String?) async -> MCPCaller.Trust {
        await load()
        let connection = connections[id]
        return MCPCaller.trust(app: id, name: connection?.name ?? id, caller: session.flatMap { callers[$0] }, pinned: connection?.signer)
    }

    func connection(session: String?) async -> MCPAppConnection? {
        await load()
        guard let session, let id = sessions[session], let connection = connections[id], connection.enabled else { return nil }
        return connection
    }

    func list() async -> [(connection: MCPAppConnection, live: Bool)] {
        await load()
        let live = Set(sessions.values)
        return connections.values.sorted { $0.lastSeen > $1.lastSeen }.map { ($0, live.contains($0.id)) }
    }

    /// Apps allowed for a live session only (their program isn't verified).
    func sessionOnly() -> Set<String> {
        Set(sessionSignOffs.compactMap { sessions[$0] })
    }

    /// The one switch: off revokes every grant and ends live sessions now;
    /// on lets the app connect again, with nothing granted.
    /// Returns the socket connections to close.
    func setEnabled(_ id: String, _ enabled: Bool) async throws -> [ClientConnection] {
        await load()
        guard var connection = connections[id] else { throw BridgeError(.badRequest, "That app isn't connected to Lima.") }
        connection.enabled = enabled
        if !enabled {
            connection.signedOffAt = nil
            connection.signer = nil
        }
        connections[id] = connection
        await saveConnections()
        guard !enabled else { return [] }
        alwaysGrants.removeAll { $0.connection == id }
        sessionGrants.removeAll { $0.connection == id }
        recent = recent.filter { !$0.key.hasPrefix(id + "|") }
        await saveGrants()
        var closing: [ClientConnection] = []
        for (session, owner) in sessions where owner == id {
            closing += clients[session] ?? []
            endSession(session)
        }
        return closing
    }

    /// Turning off "Let apps connect to Lima" ends every session.
    func endAllSessions() -> [ClientConnection] {
        let closing = clients.values.flatMap { $0 }
        for session in Array(sessions.keys) { endSession(session) }
        return closing
    }

    // MARK: Sign-off

    /// One sign-off per app: every capability, everywhere, until you turn
    /// the app off. Creates the app if it hasn't connected yet (Connect in
    /// Settings signs off before the app's first call).
    @discardableResult
    func signOff(_ id: String, name: String? = nil, signer: MCPCallerIdentity? = nil) async -> MCPAppConnection {
        await load()
        let now = Self.now()
        var connection = connections[id] ?? MCPAppConnection(id: id, name: name ?? id, enabled: true, firstSeen: now, lastSeen: now)
        connection.enabled = true
        connection.signedOffAt = now
        if let signer { connection.signer = signer }
        connections[id] = connection
        await saveConnections()
        for capability in MCPCapability.signOffOrder {
            alwaysGrants.removeAll { $0.connection == id && $0.capability == capability && $0.scope == MCPScope.all }
            alwaysGrants.append(MCPGrant(id: UUID().uuidString, connection: id, capability: capability, scope: MCPScope.all,
                                         duration: .always, session: nil, at: now))
        }
        await saveGrants()
        return connection
    }

    func signedOff(_ id: String) async -> Bool {
        await load()
        return connections[id]?.signedOffAt != nil && connections[id]?.enabled == true
    }

    /// Signed off for this session: the lasting sign-off with a verified
    /// caller, or a sign-off for this session alone.
    func signedOff(_ id: String, session: String?) async -> Bool {
        if let session, sessionSignOffs.contains(session), sessions[session] == id { return true }
        guard await signedOff(id) else { return false }
        return await trust(id, session: session).verified
    }

    /// A sign-off for one session of a caller Lima can't verify: every
    /// capability, until the session ends. It asks again next time.
    func signOffSession(_ id: String, session: String) async {
        await load()
        guard connections[id]?.enabled == true, sessions[session] == id else { return }
        sessionSignOffs.insert(session)
        let now = Self.now()
        // A preset you chose for the app holds for its unverified sessions too.
        let chosen = Set(alwaysGrants.filter { $0.connection == id && $0.scope == MCPScope.all }.map(\.capability))
        for capability in MCPCapability.signOffOrder where chosen.isEmpty || chosen.contains(capability) {
            sessionGrants.append(MCPGrant(id: UUID().uuidString, connection: id, capability: capability, scope: MCPScope.all,
                                          duration: .session, session: session, at: now))
        }
    }

    // MARK: Grants

    func allows(_ connection: String, session: String?, _ capability: MCPCapability, scope: String) async -> Bool {
        await load()
        guard connections[connection]?.enabled == true else { return false }
        if capability.allowedByDefault { return true }
        let matches: (MCPGrant) -> Bool = { $0.connection == connection && $0.capability == capability && MCPScope.covers($0.scope, scope) }
        if sessionGrants.contains(where: { matches($0) && $0.session == session }) { return true }
        // Lasting grants belong to the genuine app: a caller Lima can't
        // verify gets only what you allowed for its session.
        guard alwaysGrants.contains(where: matches) else { return false }
        return await trust(connection, session: session).verified
    }

    /// Records an answer from a permission prompt. Once needs no record.
    func grant(_ connection: String, session: String?, _ capability: MCPCapability, scope: String, duration: MCPGrant.Duration) async throws {
        await load()
        if let denial = MCPHardDenial.forCapability(capability.rawValue) { throw denial.error }
        guard connections[connection]?.enabled == true else { throw BridgeError(.notAuthorized, "This app's access to Lima is turned off.") }
        let grant = MCPGrant(id: UUID().uuidString, connection: connection, capability: capability, scope: scope,
                             duration: duration, session: duration == .session ? session : nil, at: Self.now())
        switch duration {
        case .once: return
        case .session:
            guard session != nil else { return }
            sessionGrants.append(grant)
        case .always:
            alwaysGrants.removeAll { $0.connection == connection && $0.capability == capability && $0.scope == scope }
            alwaysGrants.append(grant)
            await saveGrants()
        }
    }

    func grants() async -> [(grant: MCPGrant, name: String)] {
        await load()
        return (alwaysGrants + sessionGrants).sorted { $0.at > $1.at }.map { ($0, connections[$0.connection]?.name ?? $0.connection) }
    }

    func revokeGrant(_ id: String) async {
        await load()
        alwaysGrants.removeAll { $0.id == id }
        sessionGrants.removeAll { $0.id == id }
        await saveGrants()
    }

    // MARK: Presets

    func presets() async -> [MCPPreset] {
        let saved = (try? await store.get([MCPPreset].self, collection: Self.collection, id: "presets")) ?? []
        return MCPPreset.builtIns + saved
    }

    func savePreset(name: String, kinds: [String]) async throws -> MCPPreset {
        let title = name.trimmingCharacters(in: .whitespacesAndNewlines)
        guard (1...40).contains(title.count) else { throw BridgeError(.badRequest, "Name the preset (up to 40 characters).") }
        let chosen = MCPCapability.signOffOrder.filter { kinds.contains($0.rawValue) }
        guard !chosen.isEmpty else { throw BridgeError(.badRequest, "Choose at least one thing apps may do.") }
        var saved = (try? await store.get([MCPPreset].self, collection: Self.collection, id: "presets")) ?? []
        guard saved.count < 20 else { throw BridgeError(.badRequest, "Delete a preset before saving another.") }
        let preset = MCPPreset(id: "custom-" + UUID().uuidString.prefix(8).lowercased(), name: title, kinds: chosen)
        saved.append(preset)
        try await store.put(saved, collection: Self.collection, id: "presets")
        return preset
    }

    func deletePreset(_ id: String) async throws {
        var saved = (try? await store.get([MCPPreset].self, collection: Self.collection, id: "presets")) ?? []
        guard saved.contains(where: { $0.id == id }) else { throw BridgeError(.badRequest, "Lima's own presets can't be deleted.") }
        saved.removeAll { $0.id == id }
        try await store.put(saved, collection: Self.collection, id: "presets")
    }

    /// Sets exactly which kinds an app may use, everywhere, from now on. The
    /// app keeps its sign-off; a kind left out is refused without asking.
    func setKinds(_ id: String, _ kinds: [MCPCapability]) async throws {
        await load()
        guard connections[id]?.enabled == true, connections[id]?.signedOffAt != nil else {
            throw BridgeError(.badRequest, "Connect the app first, then choose what it may do.")
        }
        let now = Self.now()
        alwaysGrants.removeAll { $0.connection == id && $0.scope == MCPScope.all && !$0.capability.allowedByDefault }
        for capability in MCPCapability.signOffOrder where kinds.contains(capability) {
            alwaysGrants.append(MCPGrant(id: UUID().uuidString, connection: id, capability: capability, scope: MCPScope.all,
                                         duration: .always, session: nil, at: now))
        }
        sessionGrants.removeAll { $0.connection == id && !kinds.contains($0.capability) }
        await saveGrants()
    }

    // MARK: Bulk actions

    /// Counts `targets` toward a connection's recent `kind` actions and
    /// returns everything in the window when that's more than `limit`.
    func bulk(_ connection: String, kind: String, targets: [String], limit: Int) -> [String]? {
        let key = connection + "|" + kind
        let now = Self.now()
        var list = (recent[key] ?? []).filter { now - $0.at < Self.bulkWindow }
        for target in targets where !list.contains(where: { $0.target == target }) { list.append((target, now)) }
        recent[key] = list
        return list.count > limit ? list.map(\.target) : nil
    }

    /// After the user approves a preview, counting starts again.
    func resetBulk(_ connection: String, kind: String) { recent[connection + "|" + kind] = nil }

    // MARK: Activity

    func log(_ entry: MCPActivityEntry) async {
        try? await store.put(entry, collection: Self.activityCollection, id: entry.id)
    }

    func activity(connection: String?, limit: Int = 300) async -> [MCPActivityEntry] {
        await prune()
        let all = (try? await store.all(MCPActivityEntry.self, collection: Self.activityCollection)) ?? []
        return Array(all.filter { connection == nil || $0.connection == connection }.sorted { $0.at > $1.at }.prefix(limit))
    }

    func entry(_ id: String) async -> MCPActivityEntry? {
        try? await store.get(MCPActivityEntry.self, collection: Self.activityCollection, id: id)
    }

    func update(_ entry: MCPActivityEntry) async { await log(entry) }

    /// Keeps 30 days (and at most 5,000 calls).
    func prune(now: Double = MCPAccess.now()) async {
        guard let all = try? await store.all(MCPActivityEntry.self, collection: Self.activityCollection) else { return }
        for (index, entry) in all.sorted(by: { $0.at > $1.at }).enumerated()
        where index >= Self.maximumActivity || now - entry.at > Self.keptActivity {
            try? await store.delete(collection: Self.activityCollection, id: entry.id)
        }
    }
}

extension MCPAccess {
    /// "Can" and "never" lists for the sign-off.
    static var signOffSummary: JSONValue {
        .object(["can": .array(MCPCapability.signOffOrder.map { .string($0.label) } + [.string(MCPCapability.utilities.label)]),
                 "never": .array(neverList.map(JSONValue.string))])
    }

    /// What no app can do, however it asks. Lima offers no tool for any of it.
    static let neverList = ["Open, close, move, switch or reload tabs", "Organize tab folders, run Cleanup or Clear All",
                            "Run automations or change Lima's settings", "See passwords, passkeys, cookies or private windows",
                            "Run shell commands, open files on your Mac or install updates"]

    /// Undo kinds Settings can still put back. Entries from Lima 6.0 for
    /// changes apps can no longer make (bookmarks, folders) stay listed
    /// without Undo; Cleanup runs keep theirs.
    static let undoKinds: Set<String> = ["cleanup", "note", "canvas", "noteCreate", "noteMove", "noteArchive", "noteUnarchive", "noteLink"]
}

// MARK: Settings

extension Runtime {
    /// Browser-only methods behind Settings → Integrations (connections and
    /// their activity) and Settings → Privacy & Security (every grant).
    func registerMCPAccess() {
        register("mcp.access.connections") { [unowned self] _, context in
            try Self.requireLocalSettings(context)
            let grants = await self.mcpAccess.grants()
            let sessionOnly = await self.mcpAccess.sessionOnly()
            let apps = await self.mcpAccess.list()
            var paused: [String: Double] = [:]
            for item in apps {
                if let until = await self.mcpGuards.pausedUntil(item.connection.id) { paused[item.connection.id] = until.timeIntervalSince1970 * 1000 }
            }
            let presets = await self.mcpAccess.presets()
            return .array(apps.map { item in
                .object(["id": .string(item.connection.id), "name": .string(item.connection.name), "enabled": .bool(item.connection.enabled),
                         "live": .bool(item.live), "sessionOnly": .bool(sessionOnly.contains(item.connection.id)), "lastSeen": .number(item.connection.lastSeen),
                         "signedOff": item.connection.signedOffAt.map(JSONValue.number) ?? .null,
                         "signer": item.connection.signer?.team.map { .string(MCPCaller.developer(team: $0)) } ?? .null,
                         "grants": .number(Double(grants.filter { $0.grant.connection == item.connection.id }.count)),
                         "kinds": .array(MCPCapability.signOffOrder.filter { capability in
                             grants.contains { $0.grant.connection == item.connection.id && $0.grant.capability == capability && $0.grant.scope == MCPScope.all }
                         }.map { .string($0.rawValue) }),
                         "preset": MCPPreset.matching(item.connection.id, grants: grants.map(\.grant), presets: presets).map(JSONValue.string) ?? .null,
                         "pausedUntil": paused[item.connection.id].map(JSONValue.number) ?? .null])
            })
        }
        // Presets: saved sets of what an app may read and create.
        register("mcp.access.presets") { [unowned self] _, context in
            try Self.requireLocalSettings(context)
            return .object([
                "kinds": .array(MCPCapability.signOffOrder.map { capability in
                    .object(["id": .string(capability.rawValue), "label": .string(capability.label), "kind": .string(capability.kind.rawValue)])
                }),
                "presets": .array(await self.mcpAccess.presets().map(\.json)),
            ])
        }
        register("mcp.access.savePreset") { [unowned self] params, context in
            try Self.requireLocalSettings(context)
            let preset = try await self.mcpAccess.savePreset(name: try params.string("name"), kinds: (params?["kinds"]?.arrayValue ?? []).compactMap(\.stringValue))
            self.broadcast("mcp.access.changed", .object([:]))
            return preset.json
        }
        register("mcp.access.deletePreset") { [unowned self] params, context in
            try Self.requireLocalSettings(context)
            try await self.mcpAccess.deletePreset(try params.string("id"))
            self.broadcast("mcp.access.changed", .object([:]))
            return .null
        }
        // Applies a preset, or a list of kinds, to one app's lasting grants.
        register("mcp.access.applyKinds") { [unowned self] params, context in
            try Self.requireLocalSettings(context)
            let id = try params.string("id")
            var kinds = (params?["kinds"]?.arrayValue ?? []).compactMap(\.stringValue)
            if let preset = params.optionalString("preset") {
                guard let found = await self.mcpAccess.presets().first(where: { $0.id == preset }) else { throw BridgeError(.badRequest, "That preset is gone.") }
                kinds = found.kinds.map(\.rawValue)
            }
            try await self.mcpAccess.setKinds(id, kinds.compactMap(MCPCapability.init(rawValue:)))
            self.broadcast("mcp.access.changed", .object(["connection": .string(id)]))
            return .null
        }
        // What an app can and can never do once you sign off: the same list
        // the sheet and Settings → Integrations show.
        register("mcp.access.signOffText") { _, context in
            try Self.requireLocalSettings(context)
            return MCPAccess.signOffSummary
        }
        // Connect in Settings: you sign off for an app before it first calls.
        register("mcp.access.signOff") { [unowned self] params, context in
            try Self.requireLocalSettings(context)
            let name = String(try params.string("name").prefix(60))
            let id = params.optionalString("id") ?? MCPAccess.connectionID(name)
            guard id == MCPAccess.connectionID(id) else { throw BridgeError(.badRequest, "That isn't an app id.") }
            await self.mcpAccess.signOff(id, name: name)
            self.broadcast("mcp.access.changed", .object(["connection": .string(id)]))
            return .object(["id": .string(id)])
        }
        register("mcp.access.setEnabled") { [unowned self] params, context in
            try Self.requireLocalSettings(context)
            let id = try params.string("id")
            let enabled = params?["enabled"]?.boolValue == true
            let closing = try await self.mcpAccess.setEnabled(id, enabled)
            // Off and on again starts the app fresh: no pause, no limits used.
            await self.mcpGuards.forget(id)
            if !enabled {
                await self.mcpApprovals.revoke(self, connection: id)
                for client in closing { client.end() }
            }
            self.broadcast("mcp.access.changed", .object(["connection": .string(id)]))
            return .null
        }
        register("mcp.access.grants") { [unowned self] _, context in
            try Self.requireLocalSettings(context)
            return .array(await self.mcpAccess.grants().map { item in
                .object(["id": .string(item.grant.id), "connection": .string(item.grant.connection), "app": .string(item.name),
                         "capability": .string(item.grant.capability.rawValue), "label": .string(item.grant.capability.label),
                         "scope": .string(MCPScope.label(item.grant.scope)), "duration": .string(item.grant.duration.rawValue),
                         "at": .number(item.grant.at)])
            })
        }
        register("mcp.access.revokeGrant") { [unowned self] params, context in
            try Self.requireLocalSettings(context)
            await self.mcpAccess.revokeGrant(try params.string("id"))
            self.broadcast("mcp.access.changed", .object([:]))
            return .null
        }
        // Activity, newest first, filtered by app, tool, kind (read, create
        // or denied) and time.
        register("mcp.access.activity") { [unowned self] params, context in
            try Self.requireLocalSettings(context)
            let filter = MCPActivityFilter(connection: params.optionalString("connection"), tool: params.optionalString("tool"),
                                           kind: params.optionalString("kind"), since: params?["since"]?.doubleValue, until: params?["until"]?.doubleValue)
            return .array(await self.mcpAccess.activity(connection: filter.connection, limit: 1000).filter(filter.matches).prefix(300).map { entry in
                .object(["id": .string(entry.id), "connection": .string(entry.connection), "at": .number(entry.at), "tool": .string(entry.tool),
                         "kind": .string(MCPTools.tool(entry.tool)?.kind.rawValue ?? "removed"),
                         "target": .string(entry.target), "result": .string(entry.result), "detail": entry.detail.map(JSONValue.string) ?? .null,
                         "canUndo": .bool(entry.undo.map { MCPAccess.undoKinds.contains($0["kind"]?.stringValue ?? "") } == true && entry.undoneAt == nil), "undoneAt": entry.undoneAt.map(JSONValue.number) ?? .null])
            })
        }
        register("mcp.access.undo") { [unowned self] params, context in
            try Self.requireLocalSettings(context)
            guard var entry = await self.mcpAccess.entry(try params.string("id")), let undo = entry.undo, entry.undoneAt == nil else {
                throw BridgeError(.badRequest, "There's nothing to undo for this.")
            }
            let result = try await self.undoMCP(undo)
            entry.undoneAt = MCPAccess.now()
            await self.mcpAccess.update(entry)
            self.broadcast("mcp.activity", .object(["connection": .string(entry.connection)]))
            return result
        }
    }

    /// Puts back what an app changed, if it's still as the app left it.
    func undoMCP(_ undo: JSONValue) async throws -> JSONValue {
        let id = undo["id"]?.stringValue ?? ""
        switch undo["kind"]?.stringValue {
        case "cleanup":
            return try await browserCalls.call(self, kind: "mcp.undo.cleanup", payload: ["run": undo["run"] ?? .null])
        case "note":
            let note = try await notes.get(id)
            guard note.revision == undo["revision"]?.intValue else {
                throw BridgeError(.badRequest, "This note changed since. Open it and use Undo in the note.")
            }
            _ = try await notes.apply([.setMarkdown(undo["markdown"]?.stringValue ?? "")], to: id, author: .user, baseRevision: note.revision)
            return .object(["restored": .bool(true)])
        case "canvas":
            let note = try await notes.get(id)
            guard note.revision == undo["revision"]?.intValue else {
                throw BridgeError(.badRequest, "This canvas changed since. Open it and use Undo in the canvas.")
            }
            let inverse = try (undo["inverse"] ?? .array([])).decode(as: [NoteEdit].self)
            do { _ = try await notes.apply(inverse, to: id, author: .user, baseRevision: note.revision) }
            catch let error as NoteEditError { throw BridgeError(.badRequest, error.description) }
            return .object(["restored": .bool(true)])
        case "noteCreate":
            let note = try await notes.get(id)
            guard note.revision == undo["revision"]?.intValue else {
                throw BridgeError(.badRequest, "This note changed since, so it stays. Delete it from the Notebook.")
            }
            return try await browserCalls.call(self, kind: "mcp.notes.trash", payload: ["noteId": .string(id)])
        case "noteMove":
            return try await browserCalls.call(self, kind: "notesOrganize", payload: ["noteId": .string(id), "folder": undo["folder"] ?? .string("")])
        case "noteArchive":
            return try await browserCalls.call(self, kind: "notesArchive", payload: ["noteId": .string(id)])
        case "noteUnarchive":
            return try await browserCalls.call(self, kind: "notesUnarchive", payload: ["noteId": .string(id)])
        case "noteLink":
            try await store.delete(collection: Self.relationsCollection, id: id)
            broadcast("notes.relationsChanged", .object([:]))
            return .null
        default:
            throw BridgeError(.badRequest, "Lima can't undo this.")
        }
    }
}
