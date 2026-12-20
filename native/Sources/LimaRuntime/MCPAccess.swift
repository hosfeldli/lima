import Foundation
import LimaNotes
import LimaProtocol
import LimaStorage

/// What an app connected to Lima (an inbound MCP connection) can be granted.
/// A grant is one connection, one capability and one scope, for once, this
/// session or always (docs/architecture/lima-6-brief.md, "Trust and permissions").
///
/// Apps read and create (decided 2026-12-04): they read tab titles and
/// addresses, notes, bookmarks, history and Rewind (never what a page holds,
/// decided 2026-12-08), and create or edit notes, canvases
/// and research boards. Since 2026-12-18 they may also arrange, under their
/// own switch in Settings → Integrations (off by default): the Notebook's
/// folders, the sidebar's tab folders, and files inside folders on the Mac
/// you choose (`arrange.folders`, `arrange.files`), each change with Undo.
/// The same switch's sibling lets apps read a page's key sentences
/// (`pages.summary`, an extractive summary: no text generated).
/// Nothing here opens, closes, switches or reloads a tab, runs Cleanup,
/// Clear All or an automation, deletes a file, or changes a setting. Grants
/// for the kinds Lima 6.0 had (`tabs.manage`, `navigation`, `organize`) are
/// dropped when Lima loads them.
enum MCPCapability: String, Codable, CaseIterable, Sendable {
    case tabsRead = "tabs.read"
    case notesRead = "notes.read"
    case notesWrite = "notes.write"
    case bookmarks
    case history
    case clipboard = "clipboard.read"
    case utilities
    /// Arranging (2026-12-18), each off until you turn on its switch.
    case arrangeFolders = "arrange.folders"
    case arrangeFiles = "arrange.files"
    /// A page's key sentences, picked on the Mac (never generated).
    case pageSummary = "pages.summary"

    /// Read: looks at data and changes nothing. Create: makes or edits your
    /// notes, canvases and research boards, each change one undoable step.
    /// Arrange: moves, renames and makes folders and files (and puts files
    /// in the Trash), each change one undoable step with a toast.
    enum Kind: String, Codable, Sendable { case read, create, arrange }

    var kind: Kind {
        switch self {
        case .notesWrite: .create
        case .arrangeFolders, .arrangeFiles: .arrange
        default: .read
        }
    }

    /// Kinds with their own switch in Settings → Integrations, off until
    /// you turn it on; per-app limits and presets don't cover them.
    static let ownSwitch: [MCPCapability] = [.arrangeFolders, .arrangeFiles, .pageSummary]

    /// Grant kinds earlier versions stored that Lima no longer offers.
    /// `page.read` went on 2026-12-08: apps no longer see page contents.
    static let retired: Set<String> = ["tabs.manage", "navigation", "organize", "page.read"]

    /// How Settings names it: "Claude can …".
    var label: String {
        switch self {
        case .tabsRead: "See your open tabs and tab folders"
        case .notesRead: "Read notes, canvases and research boards"
        case .notesWrite: "Create and edit notes, canvases and research boards"
        case .bookmarks: "Search bookmarks"
        case .history: "Search history and Browsing Rewind"
        case .clipboard: "Search clipboard history"
        case .utilities: "Use calculators and formatters"
        case .arrangeFolders: "Arrange Notebook folders and sidebar tab folders"
        case .arrangeFiles: "Arrange files in folders you choose"
        case .pageSummary: "Read a page's key sentences"
        }
    }

    /// Utilities stay allowed even when an app is limited.
    var allowedByDefault: Bool { self == .utilities }

    /// What the disclaimer and Advanced list, in the order people read it.
    static let signOffOrder: [MCPCapability] = [.tabsRead, .notesRead, .notesWrite, .bookmarks, .history, .clipboard]

    /// What "Allow for This …" covers: a folder for notes,
    /// and the whole capability otherwise.
    var scopeKind: MCPScope.Kind {
        switch self {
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

/// One app that connected to Lima. A verified app is known by its signature
/// (team and signing identifier, `pin`) and the name its MCP client gives;
/// an app Lima can't verify is known by its name alone and listed apart,
/// under an `unverified-` id, so it never borrows a verified app's record.
struct MCPAppConnection: Codable, Sendable, Equatable {
    var id: String
    var name: String
    /// Off: blocked. It can't connect until you unblock it.
    var enabled: Bool
    var firstSeen: Double
    var lastSeen: Double
    /// When you signed off on this app in Lima 6.1.0. Only the move to the
    /// one switch reads it.
    var signedOffAt: Double? = nil
    /// The program that last started a session for it, as Advanced shows it.
    var signer: MCPCallerIdentity? = nil
    /// What you limited it to under Advanced; nil is everything apps may do.
    var limits: [MCPCapability]? = nil
    /// The verified signature this app is tied to, `TEAM/identifier`. Nil
    /// for an app Lima can't verify, and for a record saved before Lima
    /// tied apps to signatures that no verified program has used since.
    var pin: String? = nil

    var verified: Bool { pin != nil }

    init(id: String, name: String, enabled: Bool, firstSeen: Double, lastSeen: Double, signedOffAt: Double? = nil,
         signer: MCPCallerIdentity? = nil, limits: [MCPCapability]? = nil, pin: String? = nil) {
        self.id = id
        self.name = name
        self.enabled = enabled
        self.firstSeen = firstSeen
        self.lastSeen = lastSeen
        self.signedOffAt = signedOffAt
        self.signer = signer
        self.limits = limits
        self.pin = pin
    }

    /// Kinds Lima no longer offers (`page.read`) drop out of saved limits.
    init(from decoder: Decoder) throws {
        let container = try decoder.container(keyedBy: CodingKeys.self)
        id = try container.decode(String.self, forKey: .id)
        name = try container.decode(String.self, forKey: .name)
        enabled = try container.decode(Bool.self, forKey: .enabled)
        firstSeen = try container.decode(Double.self, forKey: .firstSeen)
        lastSeen = try container.decode(Double.self, forKey: .lastSeen)
        signedOffAt = try container.decodeIfPresent(Double.self, forKey: .signedOffAt)
        signer = try container.decodeIfPresent(MCPCallerIdentity.self, forKey: .signer)
        limits = try container.decodeIfPresent([String].self, forKey: .limits)?.compactMap(MCPCapability.init(rawValue:))
        pin = try container.decodeIfPresent(String.self, forKey: .pin)
    }
}

/// A grant from Lima 6.1.0's per-app sign-offs, read once to migrate.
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
        MCPPreset(id: "research", name: "Research", kinds: [.tabsRead, .notesRead, .notesWrite, .bookmarks, .history], builtIn: true),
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

    /// The preset an app's limits match exactly, if any (no limits: "Read
    /// and create").
    static func matching(_ limits: [MCPCapability]?, presets: [MCPPreset]) -> String? {
        let held = Set(limits ?? MCPCapability.signOffOrder)
        return presets.first { Set($0.kinds) == held }?.id
    }
}

/// Settings → Integrations' activity filters.
struct MCPActivityFilter: Sendable {
    var connection: String?
    var tool: String?
    /// read, create (created or edited), created, edited or denied.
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
        case "read", "create", "arrange": return MCPTools.tool(entry.tool)?.kind.rawValue == kind
        case "created", "edited", "arranged": return entry.change == kind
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

/// Connections, the switch's migration, per-app limits, sessions and the
/// activity log for apps that connect to Lima. The single place that
/// decides what an app may do.
///
/// One switch decides (Settings → Integrations → "Let AI apps use Lima",
/// after one disclaimer): while it's on, any app may connect and use every
/// read and create capability without asking. You can block an app,
/// disconnect it, or limit it under Advanced; hard denials never change.
actor MCPAccess {
    static let collection = "mcpAccess"
    static let activityCollection = "mcpActivity"
    static let keptActivity: Double = 30 * 86_400_000
    static let maximumActivity = 5000
    /// The switch, when you last accepted the disclaimer, and whether
    /// earlier sign-offs were carried over to it.
    static let switchKey = "mcp.external.enabled"
    static let acceptedKey = "mcp.external.acceptedAt"
    static let migratedKey = "mcp.external.oneSwitch"
    /// Advanced's "Block apps Lima can't verify". Off by default.
    static let blockUnverifiedKey = "mcp.external.blockUnverified"
    /// Ids of apps Lima can't verify start with this, so they never share a
    /// record with a verified app of the same name.
    static let unverifiedPrefix = "unverified-"
    /// Arranging's own switch, the folders on the Mac apps may arrange, and
    /// page summaries' switch (Settings → Integrations → Arranging). Off and
    /// empty by default.
    static let arrangeKey = "mcp.external.arrange"
    static let fileFoldersKey = "mcp.external.fileFolders"
    static let summariesKey = "mcp.external.summaries"

    private let store: EncryptedStore
    private var loaded = false
    private var connections: [String: MCPAppConnection] = [:]
    /// Live MCP sessions and the socket connections each one uses.
    private var sessions: [String: String] = [:]
    private var clients: [String: [ClientConnection]] = [:]
    /// The connecting process of each session, so another can't join it.
    private var peers: [String: Int32] = [:]
    /// Sessions whose program Lima verified by its signature.
    private var verifiedSessions: Set<String> = []

    init(store: EncryptedStore) { self.store = store }

    static func now() -> Double { Date().timeIntervalSince1970 * 1000 }

    static func connectionID(_ name: String) -> String {
        let slug = name.lowercased().unicodeScalars.map { CharacterSet.alphanumerics.contains($0) ? Character($0) : "-" }
        let id = String(slug).split(separator: "-").joined(separator: "-")
        return id.isEmpty ? "unknown-app" : String(id.prefix(64))
    }

    /// What a verified app is tied to: its team and signing identifier.
    static func pin(_ identity: MCPCallerIdentity) -> String? {
        guard let team = identity.team else { return nil }
        return team + "/" + (identity.identifier ?? "")
    }

    /// Records saved before apps were tied to signatures: one a verified
    /// program last connected for (signed by the app's developer, when Lima
    /// knows it) is tied to that signature now. The rest stay unpinned until
    /// a verified program uses them; unverified sessions with their name
    /// still land on them, so a block or limit you set keeps holding.
    static func pinLegacy(_ connection: MCPAppConnection) -> MCPAppConnection {
        guard connection.pin == nil, !connection.id.hasPrefix(unverifiedPrefix), let signer = connection.signer,
              MCPCaller.trust(app: connection.id, name: connection.name, caller: signer, pinned: nil).verified
        else { return connection }
        var pinned = connection
        pinned.pin = pin(signer)
        return pinned
    }

    /// The record a new session belongs to. A verified session (`pin`) goes
    /// to the record tied to its signature and name, then to an unpinned
    /// record of that name saved before signatures counted, then to a new
    /// record (named after its developer if a different signature holds the
    /// name). An unverified session goes to that older unpinned record, or
    /// to its own `unverified-` record: never to a verified one.
    private func resolve(_ name: String, pin: String?, team: String?) -> String {
        let slug = Self.connectionID(name)
        let legacy = connections[slug].map { $0.pin == nil && !slug.hasPrefix(Self.unverifiedPrefix) } ?? false
        guard let pin else {
            return legacy ? slug : String((Self.unverifiedPrefix + slug).prefix(64))
        }
        if let mine = connections.values.filter({ $0.pin == pin && Self.connectionID($0.name) == slug }).min(by: { $0.firstSeen < $1.firstSeen }) {
            return mine.id
        }
        if legacy { return slug }
        // Verified ids never look like an unverified one.
        let base = slug.hasPrefix(Self.unverifiedPrefix) ? "app-" + slug : slug
        if connections[base] == nil { return base }
        let named = Self.connectionID(name + " " + (team.map(MCPCaller.developer(team:)) ?? "app"))
        var candidate = named.hasPrefix(Self.unverifiedPrefix) ? "app-" + named : named
        var index = 2
        while connections[candidate] != nil {
            candidate = "\(named)-\(index)"
            index += 1
        }
        return candidate
    }

    /// Refuses a new session that a block covers. A verified app's block
    /// covers its signature (whatever name it gives) and its name (whoever
    /// gives it); an unverified app's block covers its name for unverified
    /// sessions, so blocking an impostor never blocks the genuine app.
    private func refuseBlocked(_ name: String, pin: String?) async throws {
        if pin == nil, (try? await store.get(Bool.self, collection: "settings", id: Self.blockUnverifiedKey)) == true {
            throw BridgeError(.notAuthorized, "Lima lets only apps it can verify connect. You can change this in Settings → Integrations → Advanced.")
        }
        let slug = Self.connectionID(name)
        let blocked = connections.values.filter { !$0.enabled }.sorted { $0.firstSeen < $1.firstSeen }
        if let pin, let match = blocked.first(where: { $0.pin == pin }) {
            throw BridgeError(.notAuthorized, "\(name) runs as the same program as \(match.name), which is blocked in Lima's Settings → Integrations.")
        }
        if let match = blocked.first(where: { Self.connectionID($0.name) == slug && ($0.pin != nil || pin == nil) }) {
            throw BridgeError(.notAuthorized, "\(match.name) is blocked in Lima's Settings → Integrations.")
        }
    }

    func blockUnverified() async -> Bool {
        (try? await store.get(Bool.self, collection: "settings", id: Self.blockUnverifiedKey)) == true
    }

    /// Turning it on ends every live session Lima can't verify. Returns the
    /// sockets to close.
    func setBlockUnverified(_ value: Bool) async throws -> [ClientConnection] {
        await load()
        try await store.put(value, collection: "settings", id: Self.blockUnverifiedKey)
        guard value else { return [] }
        var closing: [ClientConnection] = []
        for session in Array(sessions.keys) where !verifiedSessions.contains(session) {
            closing += clients[session] ?? []
            endSession(session)
        }
        return closing
    }

    /// Loads connections once, carrying 6.1.0's per-app sign-offs over to
    /// the one switch first.
    func ready() async { await load() }

    private func load() async {
        guard !loaded else { return }
        loaded = true
        let saved = (try? await store.get([MCPAppConnection].self, collection: Self.collection, id: "connections")) ?? []
        connections = Dictionary(saved.map { ($0.id, $0) }, uniquingKeysWith: { first, _ in first })
        let pinned = connections.mapValues(Self.pinLegacy)
        if pinned != connections {
            connections = pinned
            await saveConnections()
        }
        let stored = (try? await store.get([JSONValue].self, collection: Self.collection, id: "grants")) ?? []
        await migrate(grants: Self.migrate(stored))
        // Grants are gone since the one switch (a planted one never loaded).
        if !stored.isEmpty { try? await store.delete(collection: Self.collection, id: "grants") }
        // Lima 5 granted scopes to every app at once.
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

    /// From per-app sign-offs (6.1.0) to one switch, once: if anything was
    /// already allowed (the switch was on, or an app was signed off or
    /// granted something before the switch was ever set), the switch starts
    /// on and its disclaimer counts as accepted. A switch you turned off
    /// stays off. An app whose lasting grants were narrower than everything
    /// (a preset) keeps that as its limit; scoped and session grants have
    /// nothing left to decide.
    private func migrate(grants: [MCPGrant]) async {
        let now = Self.now()
        var changed = false
        for (id, var connection) in connections where connection.enabled && connection.limits == nil {
            let held = Set(grants.filter { $0.connection == id && $0.duration == .always && $0.scope == MCPScope.all }.map(\.capability))
                .intersection(MCPCapability.signOffOrder)
            if !held.isEmpty, held.count < MCPCapability.signOffOrder.count {
                connection.limits = MCPCapability.signOffOrder.filter(held.contains)
                connections[id] = connection
                changed = true
            }
        }
        if changed { await saveConnections() }
        if (try? await store.get(Bool.self, collection: "settings", id: Self.migratedKey)) == nil {
            let current = try? await store.get(Bool.self, collection: "settings", id: Self.switchKey)
            let allowed = connections.values.contains { $0.enabled && $0.signedOffAt != nil }
                || grants.contains { connections[$0.connection]?.enabled == true }
            if current == true || (current == nil && allowed) {
                try? await store.put(true, collection: "settings", id: Self.switchKey)
                if (try? await store.get(Double.self, collection: "settings", id: Self.acceptedKey)) == nil {
                    try? await store.put(now, collection: "settings", id: Self.acceptedKey)
                }
            }
            try? await store.put(true, collection: "settings", id: Self.migratedKey)
        }
    }

    private func saveConnections() async {
        try? await store.put(connections.values.sorted { $0.firstSeen < $1.firstSeen }, collection: Self.collection, id: "connections")
    }

    // MARK: Connections and sessions

    /// Binds an MCP session (and one of its socket connections) to the app
    /// that opened it. A blocked app is refused. `peer` is the connecting
    /// process and `caller` the program that started it, read once per
    /// session. A caller signed by a developer (and by the app's own, when
    /// Lima knows the app) ties the session to that signature; anything else
    /// is an unverified app, listed apart and never given a verified app's
    /// record, block or signer.
    @discardableResult
    func attach(_ client: ClientConnection?, session: String, name: String?, peer: Int32? = nil,
                caller: @Sendable () -> MCPCallerIdentity? = { nil }) async throws -> MCPAppConnection {
        await load()
        let id: String
        var fresh = false
        var identity: MCPCallerIdentity?
        var pin: String?
        if let bound = sessions[session] {
            if let peer, let first = peers[session], first != peer {
                throw BridgeError(.notAuthorized, "This MCP session belongs to another program.")
            }
            id = bound
        } else {
            let display = (name?.trimmingCharacters(in: .whitespacesAndNewlines)).flatMap { $0.isEmpty ? nil : String($0.prefix(60)) } ?? "Unknown app"
            identity = caller()
            if MCPCaller.trust(app: Self.connectionID(display), name: display, caller: identity, pinned: nil).verified {
                pin = identity.flatMap(Self.pin)
            }
            try await refuseBlocked(display, pin: pin)
            id = resolve(display, pin: pin, team: identity?.team)
            if connections[id] == nil {
                connections[id] = MCPAppConnection(id: id, name: display, enabled: true, firstSeen: Self.now(), lastSeen: Self.now(), pin: pin)
                fresh = true
            }
        }
        guard var connection = connections[id], connection.enabled else {
            throw BridgeError(.notAuthorized, "\(connections[id]?.name ?? "This app") is blocked in Lima's Settings → Integrations.")
        }
        if sessions[session] == nil {
            peers[session] = peer
            // The program shown under Advanced is this session's, verified
            // or not: an unverified session never keeps an earlier signer.
            connection.signer = identity
            if let pin {
                connection.pin = pin
                verifiedSessions.insert(session)
            }
        }
        // Each tool call opens a connection; "last used" needs only minutes.
        let stale = Self.now() - connection.lastSeen > 60_000 || sessions[session] == nil
        connection.lastSeen = Self.now()
        connections[id] = connection
        sessions[session] = id
        if let client { clients[session, default: []].append(client) }
        if stale || fresh { await saveConnections() }
        return connection
    }

    /// A socket closed. When a session's last one goes, the session ends.
    func detach(_ client: ClientConnection) {
        for (session, list) in clients where list.contains(client) {
            let rest = list.filter { $0 != client }
            if rest.isEmpty { endSession(session) } else { clients[session] = rest }
        }
    }

    private func endSession(_ session: String) {
        clients[session] = nil
        sessions[session] = nil
        peers[session] = nil
        verifiedSessions.remove(session)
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

    /// Block (false) or unblock an app. Blocking ends its live sessions now
    /// and refuses it until you unblock it. Returns the sockets to close.
    func setEnabled(_ id: String, _ enabled: Bool) async throws -> [ClientConnection] {
        await load()
        guard var connection = connections[id] else { throw BridgeError(.badRequest, "That app isn't connected to Lima.") }
        connection.enabled = enabled
        connections[id] = connection
        await saveConnections()
        return enabled ? [] : closeSessions(of: id)
    }

    /// Disconnect: ends the app's live sessions and takes it off the list.
    /// It can connect again while the switch is on (block it to stop that).
    /// A blocked app stays listed, so it stays blocked.
    func disconnect(_ id: String) async -> [ClientConnection] {
        await load()
        let closing = closeSessions(of: id)
        if connections[id]?.enabled == true {
            connections[id] = nil
            await saveConnections()
        }
        return closing
    }

    private func closeSessions(of id: String) -> [ClientConnection] {
        var closing: [ClientConnection] = []
        for (session, owner) in sessions where owner == id {
            closing += clients[session] ?? []
            endSession(session)
        }
        return closing
    }

    /// Turning the switch off ends every session at once.
    func endAllSessions() -> [ClientConnection] {
        let closing = clients.values.flatMap { $0 }
        for session in Array(sessions.keys) { endSession(session) }
        return closing
    }

    // MARK: What an app may do

    /// While the switch is on, every app that isn't blocked may use every
    /// read and create capability, unless you limited it under Advanced.
    /// Nothing is scoped to a site or folder any more; `session` and `scope`
    /// stay for callers.
    func allows(_ connection: String, session: String? = nil, _ capability: MCPCapability, scope: String = MCPScope.all) async -> Bool {
        await load()
        guard let app = connections[connection], app.enabled else { return false }
        if capability.allowedByDefault { return true }
        if MCPCapability.ownSwitch.contains(capability) { return await switchedOn(capability) }
        return app.limits.map { $0.contains(capability) } ?? true
    }

    /// Whether the switch for an arranging or summary kind is on (and, for
    /// files, at least one folder is chosen).
    func switchedOn(_ capability: MCPCapability) async -> Bool {
        switch capability {
        case .arrangeFolders: return await setting(Self.arrangeKey)
        case .arrangeFiles:
            guard await setting(Self.arrangeKey) else { return false }
            return !(await fileFolders()).isEmpty
        case .pageSummary: return await setting(Self.summariesKey)
        default: return true
        }
    }

    private func setting(_ key: String) async -> Bool {
        (try? await store.get(Bool.self, collection: "settings", id: key)) == true
    }

    /// The folders on the Mac apps may arrange, as you chose them.
    func fileFolders() async -> [String] {
        (try? await store.get([String].self, collection: "settings", id: Self.fileFoldersKey)) ?? []
    }

    func setFileFolders(_ folders: [String]) async throws {
        try await store.put(folders, collection: "settings", id: Self.fileFoldersKey)
    }

    func setSwitch(_ key: String, _ value: Bool) async throws {
        try await store.put(value, collection: "settings", id: key)
    }

    /// Why an own-switch kind is refused, in words an app can pass on.
    func refusal(_ capability: MCPCapability) async -> String? {
        switch capability {
        case .arrangeFolders, .arrangeFiles:
            if !(await setting(Self.arrangeKey)) {
                return "The user hasn't let apps arrange folders and files in Lima. They can turn it on in Lima's Settings → Integrations → Arranging."
            }
            if capability == .arrangeFiles, (await fileFolders()).isEmpty {
                return "The user hasn't chosen any folders on their Mac for apps to arrange. They can add one in Lima's Settings → Integrations → Arranging."
            }
            return nil
        case .pageSummary:
            return await setting(Self.summariesKey) ? nil
                : "The user hasn't let apps read page summaries. They can turn it on in Lima's Settings → Integrations → Arranging."
        default: return nil
        }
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

    /// Limits an app to `kinds`, everywhere, from now on (Advanced). Every
    /// kind is the same as no limit. A kind left out is refused without
    /// asking.
    func setKinds(_ id: String, _ kinds: [MCPCapability]) async throws {
        await load()
        guard var connection = connections[id] else { throw BridgeError(.badRequest, "That app hasn't connected to Lima yet.") }
        let chosen = MCPCapability.signOffOrder.filter(kinds.contains)
        guard !chosen.isEmpty else { throw BridgeError(.badRequest, "Choose at least one thing it may do, or block the app instead.") }
        connection.limits = chosen.count == MCPCapability.signOffOrder.count ? nil : chosen
        connections[id] = connection
        await saveConnections()
    }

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
    /// The disclaimer the switch shows once before it turns on: what any
    /// connected app can do, and what none can ever do.
    static var disclaimer: JSONValue {
        .object(["can": .array(MCPCapability.signOffOrder.map { .string($0.label) } + [.string(MCPCapability.utilities.label)]),
                 "never": .array(neverList.map(JSONValue.string))])
    }

    /// What no app can do, however it asks. Lima offers no tool for any of it.
    static let neverList = ["See what a page holds: its text, what you selected or a picture of it",
                            "Control your browser: open, close, switch or reload tabs",
                            "Run Cleanup, Clear All or automations, or change Lima's settings",
                            "Reach files on your Mac outside the folders you choose for arranging, delete a file, run commands or install anything",
                            "See passwords, passkeys, cookies or private windows"]

    /// Undo kinds Settings can still put back. Entries from Lima 6.0 for
    /// changes apps can no longer make (bookmarks, folders) stay listed
    /// without Undo; Cleanup runs keep theirs.
    static let undoKinds: Set<String> = ["cleanup", "note", "canvas", "noteCreate", "noteMove", "noteArchive", "noteUnarchive", "noteLink",
                                         "folderCreate", "folderRename", "noteFolderMove", "noteFolderRename", "fileMove", "fileTrash", "fileFolder"]
}

// MARK: Settings

extension MCPActivityEntry {
    /// How the activity filters name it: read, created or edited (and
    /// "denied" for a refusal).
    var change: String {
        if result == "denied" { return "denied" }
        guard let tool = MCPTools.tool(tool) else { return "removed" }
        if tool.kind == .read { return "read" }
        if tool.kind == .arrange { return "arranged" }
        return MCPTools.creators.contains(tool.name) ? "created" : "edited"
    }
}

extension Runtime {
    /// Browser-only methods behind Settings → Integrations: the switch's
    /// disclaimer, connected apps, their limits (Advanced) and activity.
    func registerMCPAccess() {
        register("mcp.access.connections") { [unowned self] _, context in
            try Self.requireLocalSettings(context)
            let apps = await self.mcpAccess.list()
            var paused: [String: Double] = [:]
            for item in apps {
                if let until = await self.mcpGuards.pausedUntil(item.connection.id) { paused[item.connection.id] = until.timeIntervalSince1970 * 1000 }
            }
            let presets = await self.mcpAccess.presets()
            return .array(apps.map { item in
                let app = item.connection
                // Who signed the program that last connected for it, in words.
                var signer: JSONValue = .null
                if let caller = app.signer {
                    let trust = MCPCaller.trust(app: app.id, name: app.name, caller: caller, pinned: nil)
                    signer = .object(["program": .string(caller.program),
                                      "developer": caller.team.map { .string(MCPCaller.developer(team: $0)) } ?? .null,
                                      "verified": .bool(trust.verified),
                                      "note": { if case .unverified(let reason) = trust { return .string(reason) } else { return .null } }()])
                }
                return .object(["id": .string(app.id), "name": .string(app.name), "enabled": .bool(app.enabled),
                                "live": .bool(item.live), "lastSeen": .number(app.lastSeen), "firstSeen": .number(app.firstSeen),
                                "signer": signer, "verified": .bool(app.verified),
                                "limited": .bool(app.limits != nil),
                                "kinds": .array((app.limits ?? MCPCapability.signOffOrder).map { .string($0.rawValue) }),
                                "preset": MCPPreset.matching(app.limits, presets: presets).map(JSONValue.string) ?? .null,
                                "pausedUntil": paused[app.id].map(JSONValue.number) ?? .null])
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
        // Advanced: limits one app to a preset, or a list of kinds.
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
        // Arranging (Settings → Integrations → Arranging): its switch, the
        // summaries switch and the folders on the Mac apps may arrange.
        // {arrange, summaries, add, remove}; returns the current state.
        register("mcp.access.arrange") { [unowned self] params, context in
            try Self.requireLocalSettings(context)
            if let value = params?["arrange"]?.boolValue { try await self.mcpAccess.setSwitch(MCPAccess.arrangeKey, value) }
            if let value = params?["summaries"]?.boolValue { try await self.mcpAccess.setSwitch(MCPAccess.summariesKey, value) }
            var folders = await self.mcpAccess.fileFolders()
            if let add = params.optionalString("add") {
                let root = try FileArrange.checkRoot(add)
                if !folders.contains(root) { folders.append(root) }
                guard folders.count <= 20 else { throw BridgeError(.badRequest, "Remove a folder before adding another (20 at most).") }
            }
            if let remove = params.optionalString("remove") { folders.removeAll { $0 == remove } }
            if params?["add"] != nil || params?["remove"] != nil { try await self.mcpAccess.setFileFolders(folders) }
            if params?["arrange"] != nil || params?["summaries"] != nil || params?["add"] != nil || params?["remove"] != nil {
                self.broadcast("mcp.access.changed", .object([:]))
            }
            return .object(["arrange": .bool(await self.mcpAccess.switchedOn(.arrangeFolders)),
                            "summaries": .bool(await self.mcpAccess.switchedOn(.pageSummary)),
                            "folders": .array(await self.mcpAccess.fileFolders().map(JSONValue.string)),
                            "kinds": .array(MCPCapability.ownSwitch.map { .object(["id": .string($0.rawValue), "label": .string($0.label)]) })])
        }
        // The disclaimer the switch shows before it turns on: what any
        // connected app can do and what none can ever do.
        register("mcp.access.disclaimer") { _, context in
            try Self.requireLocalSettings(context)
            return MCPAccess.disclaimer
        }
        // Advanced: whether apps Lima can't verify by their signature may
        // connect ({block}). Turning it on ends their live sessions.
        register("mcp.access.unverified") { [unowned self] params, context in
            try Self.requireLocalSettings(context)
            if let block = params?["block"]?.boolValue {
                for client in try await self.mcpAccess.setBlockUnverified(block) { client.end() }
                self.broadcast("mcp.access.changed", .object([:]))
            }
            return .object(["block": .bool(await self.mcpAccess.blockUnverified())])
        }
        // Block (enabled: false) or unblock one app.
        register("mcp.access.setEnabled") { [unowned self] params, context in
            try Self.requireLocalSettings(context)
            let id = try params.string("id")
            let enabled = params?["enabled"]?.boolValue == true
            let closing = try await self.mcpAccess.setEnabled(id, enabled)
            // Unblocking starts the app fresh: no pause, no limits used.
            await self.mcpGuards.forget(id)
            for client in closing { client.end() }
            self.broadcast("mcp.access.changed", .object(["connection": .string(id)]))
            return .null
        }
        // Disconnect: ends the app's sessions now and takes it off the list.
        register("mcp.access.disconnect") { [unowned self] params, context in
            try Self.requireLocalSettings(context)
            let id = try params.string("id")
            for client in await self.mcpAccess.disconnect(id) { client.end() }
            await self.mcpGuards.forget(id)
            self.broadcast("mcp.access.changed", .object(["connection": .string(id)]))
            return .null
        }
        // Activity, newest first, filtered by app, tool, kind (read, create,
        // created, edited or denied) and time, at most `limit` (300).
        register("mcp.access.activity") { [unowned self] params, context in
            try Self.requireLocalSettings(context)
            let filter = MCPActivityFilter(connection: params.optionalString("connection"), tool: params.optionalString("tool"),
                                           kind: params.optionalString("kind"), since: params?["since"]?.doubleValue, until: params?["until"]?.doubleValue)
            let limit = min(300, max(1, params?["limit"]?.intValue ?? 300))
            return .array(await self.mcpAccess.activity(connection: filter.connection, limit: 1000).filter(filter.matches).prefix(limit).map { entry in
                .object(["id": .string(entry.id), "connection": .string(entry.connection), "at": .number(entry.at), "tool": .string(entry.tool),
                         "kind": .string(MCPTools.tool(entry.tool)?.kind.rawValue ?? "removed"), "change": .string(entry.change),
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
        case "folderCreate", "folderRename", "noteFolderMove", "noteFolderRename":
            return try await browserCalls.call(self, kind: "mcp.undo.arrange", payload: ["undo": undo])
        case "fileMove", "fileTrash", "fileFolder":
            return try await FileArrange.undo(undo, roots: await mcpAccess.fileFolders())
        default:
            throw BridgeError(.badRequest, "Lima can't undo this.")
        }
    }
}
