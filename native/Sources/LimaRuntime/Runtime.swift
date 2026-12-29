import Foundation
import LimaAuthorization
import LimaContext
import LimaLearning
import LimaNotes
import LimaProtocol
import LimaSearch
import LimaStorage

public let limaRuntimeVersion = "6.5.13"

public struct RuntimePaths: Sendable {
    public var data: URL
    public var socket: String
    public var lock: String

    public static func resolve(environment: [String: String] = ProcessInfo.processInfo.environment) -> RuntimePaths {
        let data = environment["LIMA_DATA_DIR"].map { URL(fileURLWithPath: $0) }
            ?? FileManager.default.homeDirectoryForCurrentUser.appendingPathComponent("Library/Application Support/Lima Browser/Runtime")
        var socket = data.appendingPathComponent("run/runtime.sock").path
        if socket.utf8.count > 100 { socket = "/tmp/lima-\(getuid())/runtime.sock" }
        return RuntimePaths(data: data, socket: socket, lock: data.appendingPathComponent("runtime.lock").path)
    }

    /// Earlier versions could leave Lima's data readable by other accounts on
    /// this Mac (folders made before 0700 was enforced, files written with
    /// the default umask). Closes them to everyone but you, every launch.
    public func tightenPermissions() {
        let fm = FileManager.default
        guard let names = try? fm.subpathsOfDirectory(atPath: data.path) else { return }
        chmod(data.path, 0o700)
        for name in names {
            let path = data.appendingPathComponent(name).path
            var info = stat()
            guard lstat(path, &info) == 0, info.st_uid == getuid() else { continue }
            switch info.st_mode & S_IFMT {
            case S_IFDIR: if info.st_mode & 0o077 != 0 { chmod(path, 0o700) }
            case S_IFREG: if info.st_mode & 0o077 != 0 { chmod(path, mode_t(info.st_mode & 0o700)) }
            default: break
            }
        }
    }
}

/// Context for one call: which client, and on whose behalf.
public struct CallContext: Sendable {
    public var client: ClientConnection?
    public var origin: ActionOrigin
    /// An MCP server process (one per connected app session). Its calls use
    /// separate connections; "this session" grants end with the session.
    public var session: String? = nil
}

public typealias MethodHandler = @Sendable (JSONValue?, CallContext) async throws -> JSONValue

/// Composes every native service behind one method table (spec v2 §13).
/// Every request from outside Lima's own interface passes SecurityPolicy first.
public final class Runtime: @unchecked Sendable {
    public let paths: RuntimePaths
    public let store: EncryptedStore
    /// Universal Clipboard (off until you turn it on).
    lazy var clipboardHistory = ClipboardHistory(store: store)
    /// Lima's global shortcuts helper (clipboard, text extraction).
    lazy var shortcuts = ClipboardShortcutProcess()
    lazy var grammar = GrammarService()
    lazy var grammarTargetBox = GrammarTargetBox()
    public let notes: NotesService
    public let search: SearchService
    /// On-device learning (Settings → Privacy, off until you turn it on).
    public let learning: LearningEngine
    public let capabilities: CapabilityRegistry
    let browserCalls = BrowserCalls()
    /// Apps connected to Lima: connections, limits and their activity.
    let mcpAccess: MCPAccess
    /// Rate limits and idempotent replays for connected apps' calls.
    let mcpGuards = MCPGuards()
    let updates = UpdateService()
    /// "Require a PIN to open Lima": whether Lima is locked right now.
    let appLock = AppLock()
    /// Owner confirmations the runtime checked itself (OwnerChecks.swift).
    let ownerChecks = OwnerChecks()
    /// The vault's key while it's unlocked (Vault.swift).
    let vaultState = VaultState()
    /// Pings the browser while a window is connected and saves a report
    /// when it stops answering (HangWatchdog.swift).
    let hangWatch = HangWatchdog()
    /// The last 30 minutes of what Lima did, in memory only, for Report
    /// Issue and freeze reports (OperationsJournal.swift).
    let journal = OperationsJournal()
    /// Google through `gws`, run by Lima (GoogleCLI.swift).
    let googleCLI: GoogleCLI
    /// Sign-ins and credentials: Lima's own sealed file, never the Keychain.
    public let secrets: SecretStore
    /// The store's data key (its recovery export, and Diagnostics).
    let dataKeys: KeyProvider
    /// Locked notes' key and the addresses notes mention (NotebookHandlers).
    let notebookState = NotebookState()
    /// Notes you chose to show in Spotlight (Spotlight.swift).
    lazy var spotlightNotes = SpotlightNotes(store: store)
    /// Lima's sync relay: the transport between your Macs (SyncRelay.swift).
    lazy var syncRelay = SyncRelay.standard { [weak self] event, data in self?.broadcast(event, data) }
    /// The Notebook's CRDT journal, and sync between Macs (off until you turn it on).
    lazy var notebookSync = NotebookSync(store: store, folder: NotebookSync.defaultFolder(),
                                         journal: paths.data.appendingPathComponent("sync-journal", isDirectory: true), relay: syncRelay)
    /// The Cookbook, linked containers and, when you share them, their sign-ins and passwords between Macs (RecordSync.swift).
    lazy var recordSync = RecordSync(store: store, pairing: notebookSync, journal: paths.data.appendingPathComponent("sync-journal", isDirectory: true),
                                     openPrivate: { [paths, secrets] in try RecordSync.openPrivateStore(data: paths.data, secrets: secrets) })
    /// Items shared to Lima from other apps, waiting for the Notebook (ShareInbox.swift).
    lazy var shareInbox = ShareInbox(directory: ShareInbox.defaultDirectory(paths))
    /// Sending tabs to your other Macs, peer to peer (off until you turn it on; TabHandoff.swift).
    lazy var handoff = HandoffService(store: store) { [weak self] event, data in self?.broadcast(event, data) }
    /// Browsing Rewind's records and thumbnails.
    let browsingTimeline: BrowsingTimeline
    /// Remember what you read (Recall.swift; off until you turn it on).
    lazy var recall = RecallStore(store: store)
    public let startedAt = Date()

    private var handlers: [String: MethodHandler] = [:]
    private let clientsLock = NSLock()
    private var clients: Set<ClientConnection> = []
    /// Spotify and Music track changes, for the sidebar's now-playing bar.
    /// Started by the daemon; nothing about them is stored.
    var nowPlaying: NowPlayingMonitor?

    public static func open(paths: RuntimePaths = .resolve()) async throws -> Runtime {
        // The data key and the secrets key: in Lima's keychain item where
        // this build can use it, in their sealed files otherwise (L-2).
        let vault = HelperKeyVault.standard()
        let keyProvider: KeyProvider = ProcessInfo.processInfo.environment["LIMA_KEY_FILE"].map { FileKeyProvider(url: URL(fileURLWithPath: $0)) }
            ?? BoundKeyProvider(file: DeviceKeyProvider(url: paths.data.appendingPathComponent("device-key")), vault: vault)
        paths.tightenPermissions()
        Snapshots.applyPendingRestore(data: paths.data)
        // Self-repair: a damaged store is replaced by its newest whole backup (SelfRepair.swift).
        StoreRepair.run(data: paths.data)
        let store = try EncryptedStore(directory: paths.data.appendingPathComponent("store"), keyProvider: keyProvider)
        try await StoreSchema.upgrade(store, data: paths.data)
        // Attachments kept one file per id move to content-addressed files,
        // a few at a time so notes open meanwhile; safe to stop at any point.
        Task.detached(priority: .utility) {
            while ((try? await store.migrateLegacyAttachments(limit: 25)) ?? 0) > 0 { await Task.yield() }
        }
        let notes = try await NotesService(store: store)
        let learning = await openLearning(store)
        let search = SearchService()
        await search.setLearning(learning)
        // Lima no longer keeps usage statistics; earlier versions' counts go.
        try? await store.delete(collection: "settings", id: "usage")
        let secrets = SecretStore.standard(data: paths.data, vault: vault)
        await moveSecrets(into: secrets, store: store)
        return try await Runtime(paths: paths, store: store, notes: notes, search: search, learning: learning, secrets: secrets, dataKeys: keyProvider)
    }

    /// Secrets earlier versions kept elsewhere move into the secrets store
    /// once: the Keychain's (deleted there once they're safely moved) and,
    /// for test profiles, Google tokens kept in the encrypted store. Test
    /// and development profiles (`LIMA_KEY_FILE`) never look in your Keychain.
    static func moveSecrets(into secrets: SecretStore, store: EncryptedStore,
                            keychain: LegacySecretSource? = ProcessInfo.processInfo.environment["LIMA_KEY_FILE"] == nil ? LoginKeychain() : nil) async {
        if let keychain { KeychainMigration.run(into: secrets, from: keychain) }
        if let tokens = try? await store.get(String.self, collection: GoogleTokens.collection, id: GoogleTokens.account) {
            if (try? secrets.get(GoogleTokens.secret)) == nil { try? secrets.set(tokens, for: GoogleTokens.secret) }
            if (try? secrets.get(GoogleTokens.secret)) != nil { try? await store.delete(collection: GoogleTokens.collection, id: GoogleTokens.account) }
        }
    }

    private init(paths: RuntimePaths, store: EncryptedStore, notes: NotesService, search: SearchService, learning: LearningEngine,
                 secrets: SecretStore, dataKeys: KeyProvider) async throws {
        self.paths = paths
        self.dataKeys = dataKeys
        self.learning = learning
        self.store = store
        self.notes = notes
        self.search = search
        self.capabilities = CapabilityRegistry()
        self.mcpAccess = MCPAccess(store: store)
        self.browsingTimeline = BrowsingTimeline(store: store, directory: paths.data.appendingPathComponent("rewind-thumbnails"))
        self.secrets = secrets
        self.googleCLI = GoogleCLI(data: paths.data, secrets: secrets)

        registerCore()
        registerBrowserCalls()
        registerLegacyBrowserMigration()
        registerLegacyData()
        registerNotes()
        registerNoteImages()
        registerPagePrefs()
        registerCookbook()
        registerPageSnapshots()
        registerSupport()
        registerFileSearch()
        registerSearch()
        registerSystem()
        registerMCPConnections()
        registerMCPTools()
        registerMCPAccess()
        registerKeySentences()
        registerGrammar()
        registerGoogleTokens()
        registerResearch()
        registerNoteRelations()
        registerNotebook()
        registerNotebookSync()
        registerClipboard()
        registerExtraction()
        registerBrowsingRewind()
        registerAutomations()
        registerShortcutActions()
        registerDataControls()
        registerSendTo()
        registerSpotlight()
        registerShareInbox()
        registerCalendar()
        registerLiveValues()
        registerSystemSettings()
        registerFrontApps()
        registerPower()
        registerTabSimilarity()
        registerLearning()
        registerUpdates()
        registerAppLock()
        registerUnlockCard()
        registerVault()
        registerKeyStore()
        registerHangWatchdog()
        registerReportIssue()
        registerGoogleCLI()
        registerNoteBlocks()
        registerNetworkInfo()
        registerNoteScripts()
        registerPageWatches()
        registerHandoff()
        registerRecall()
        await relockIfPINSet()
        registerRecordSync()
        registerSyncLive()
        registerSelfRepair()
        registerAutoCleanup()
        await buildSearchIndex()
        await selfRepairAfterOpen()
        await notes.onChange { [weak self] note, id in self?.noteChanged(note, id: id) }
    }

    // MARK: Routing

    public func register(_ method: String, _ handler: @escaping MethodHandler) { handlers[method] = handler }
    /// A registered method, called from inside the runtime (after the
    /// checks the caller already did).
    func handler(_ method: String) -> MethodHandler? { handlers[method] }
    public var methods: [String] { handlers.keys.sorted() }

    public func handle(_ request: BridgeRequest, context: CallContext) async -> BridgeResponse {
        guard request.v == limaBridgeProtocolVersion else {
            return .failure(id: request.id, BridgeError(.unsupportedProtocolVersion, "runtime speaks v\(limaBridgeProtocolVersion), got v\(request.v)"))
        }
        guard let handler = handlers[request.method] else {
            return .failure(id: request.id, BridgeError(.unknownMethod, request.method))
        }
        let started = DispatchTime.now()
        // The operations journal: update checks, apps' calls, sync and
        // backups, and anything that failed or was slow (names only).
        let journal = { (error: BridgeError?) async in
            let ms = Int((DispatchTime.now().uptimeNanoseconds - started.uptimeNanoseconds) / 1_000_000)
            let app = context.origin == .mcp && request.method == "mcp.tool" ? await self.mcpAccess.connection(session: context.session)?.name : nil
            self.journal.request(request.method, origin: context.origin, ms: ms, error: error, app: app)
        }
        do {
            try await SecurityPolicy.check(request.method, context: context, runtime: self)
            let result = try await handler(request.params, context)
            await journal(nil)
            return .success(id: request.id, result)
        } catch let error as BridgeError {
            await journal(error)
            return .failure(id: request.id, error)
        } catch {
            let wrapped = BridgeError(.internalError, String(describing: error))
            await journal(wrapped)
            return .failure(id: request.id, wrapped)
        }
    }

    // MARK: Clients & events

    public func connect(_ client: ClientConnection) {
        clientsLock.lock(); clients.insert(client); clientsLock.unlock()
    }

    /// Returns true when `client` was a browser connection.
    @discardableResult
    public func disconnect(_ client: ClientConnection) -> Bool {
        clientsLock.lock(); defer { clientsLock.unlock() }
        return clients.remove(client) != nil
    }

    public var hasBrowserClients: Bool {
        clientsLock.lock(); defer { clientsLock.unlock() }
        return !clients.isEmpty
    }

    public func broadcast(_ event: String, _ data: JSONValue) {
        guard let payload = try? JSONEncoder().encode(BridgeEvent(event: event, data: data)) else { return }
        clientsLock.lock(); let targets = clients; clientsLock.unlock()
        for client in targets { client.send(payload) }
    }

    // MARK: Search index maintenance

    private func buildSearchIndex() async {
        let index = search.index
        for note in await notes.all() { index.upsert(Self.document(for: note)) }
        for capability in capabilities.definitions where capability.surfaces.search { index.upsert(capability.searchDocument) }
        Task.detached { for app in AppCatalog.scan() { index.upsert(app) } }
    }

    static func document(for note: Note) -> SearchDocument {
        SearchDocument(source: "note", id: note.id, title: note.title, body: note.searchableText + " " + note.tags.joined(separator: " "),
                       subtitle: note.kind == .canvas ? "Canvas note" : "Note", timestamp: note.modifiedAt,
                       action: SearchAction("openNote", ["id": note.id]))
    }

    private func noteChanged(_ note: Note?, id: String) {
        if let note {
            search.index.upsert(Self.document(for: note))
            broadcast("notes.changed", (try? JSONValue.from(note)) ?? .null)
        } else {
            search.index.remove(source: "note", id: id)
            broadcast("notes.deleted", .object(["id": .string(id)]))
        }
    }
}
