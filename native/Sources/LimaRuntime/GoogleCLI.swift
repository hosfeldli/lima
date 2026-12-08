import CryptoKit
import Foundation
import LimaProtocol
import LimaStorage

/// Google through `gws` (Google Workspace CLI, Apache-2.0), run entirely by
/// Lima: Settings → Integrations → Google → Sign in with Google.
///
/// - Lima ships a pinned `gws` inside the app (Contents/Resources/gws). A
///   build without it downloads the same pinned release on first use, checks
///   its SHA-256, and keeps it in Lima's data folder.
/// - Sign-in runs `gws auth login` with read-only Gmail and Calendar scopes;
///   the browser opens Google's page in a Lima tab and `gws`'s own loopback
///   listener receives the answer. Sign Out runs `gws auth logout`.
/// - Only the fixed, read-only commands below ever run, with parameters
///   Lima builds itself. Nothing from a page or a connected app reaches them.
/// - `gws` never touches the Keychain. Its files (the OAuth client, the
///   sign-in and the token cache) live in Lima's secrets store
///   (`SecretStore`, under `gws/`). For each command Lima writes them to a
///   private folder (0700, files 0600) in its data folder, runs gws there
///   with `GOOGLE_WORKSPACE_CLI_CONFIG_DIR` pointing at it and
///   `GOOGLE_WORKSPACE_CLI_KEYRING_BACKEND=file`, keeps what gws changed and
///   removes the folder. A standalone gws in ~/.config/gws is left alone;
///   Lima only copies its OAuth client the first time, so you sign in once.
actor GoogleCLI {
    static let version = "0.22.5"
    static let releases = "https://github.com/googleworkspace/cli/releases/download/v\(version)/"
    static let archives: [String: (name: String, sha256: String)] = [
        "arm64": ("google-workspace-cli-aarch64-apple-darwin.tar.gz", "1d2a9ffd5bc9b2c2c4b48630daf082fad13d9e57d741988a2c248eed562f7dac"),
        "x86_64": ("google-workspace-cli-x86_64-apple-darwin.tar.gz", "51f9bd731404d4bba26c36e2e30dd68c56dccd1f834c01252cb0b14d6a6544b2"),
    ]
    static let scopes = "https://www.googleapis.com/auth/gmail.readonly,https://www.googleapis.com/auth/calendar.readonly"

    /// The read-only commands Lima runs. Nothing else is ever passed to gws.
    enum Command: Sendable {
        case inbox, recentMail, message(String), events(from: Date, to: Date)

        var arguments: [String] {
            switch self {
            case .inbox: ["gmail", "users", "labels", "get"]
            case .recentMail: ["gmail", "users", "messages", "list"]
            case .message: ["gmail", "users", "messages", "get"]
            case .events: ["calendar", "events", "list"]
            }
        }

        var params: [String: JSONValue] {
            let me: JSONValue = .string("me")
            switch self {
            case .inbox: return ["userId": me, "id": .string("INBOX"), "fields": .string("id,messagesUnread")]
            case .recentMail: return ["userId": me, "labelIds": .array([.string("INBOX")]), "maxResults": .number(8), "fields": .string("messages(id)")]
            case .message(let id): return ["userId": me, "id": .string(id), "format": .string("metadata"),
                                           "metadataHeaders": .array([.string("From"), .string("Subject")]),
                                           "fields": .string("id,threadId,internalDate,labelIds,payload(headers)")]
            case .events(let from, let to): return ["calendarId": .string("primary"), "singleEvents": .bool(true), "orderBy": .string("startTime"),
                                                    "maxResults": .number(30), "timeMin": .string(from.ISO8601Format()), "timeMax": .string(to.ISO8601Format())]
            }
        }
    }

    struct Failure: Error, Sendable { var message: String; var signedOut = false; var noClient = false }

    private let managedRoot: URL
    private var login: Process?
    private var installing: Task<URL, Error>?

    private let override: URL?
    let secrets: SecretStore
    /// Where a standalone gws keeps its OAuth client, copied once.
    private let importFrom: URL?

    /// `executable` is for unit tests only; release builds run the bundled,
    /// signature-checked gws or the one Lima downloaded and checked.
    init(data: URL, secrets: SecretStore, executable: URL? = nil, importFrom: URL? = GoogleCLI.standaloneConfig) {
        managedRoot = data.appendingPathComponent("gws", isDirectory: true)
        override = executable
        self.secrets = secrets
        self.importFrom = importFrom
        // Folders a command left behind (Lima quit mid-command) go.
        try? FileManager.default.removeItem(at: managedRoot.appendingPathComponent("run", isDirectory: true))
    }

    /// A standalone gws's folder: GOOGLE_WORKSPACE_CLI_CONFIG_DIR, or ~/.config/gws.
    static var standaloneConfig: URL {
        if let path = ProcessInfo.processInfo.environment["GOOGLE_WORKSPACE_CLI_CONFIG_DIR"], !path.isEmpty {
            return URL(fileURLWithPath: path, isDirectory: true)
        }
        return FileManager.default.homeDirectoryForCurrentUser.appendingPathComponent(".config/gws", isDirectory: true)
    }

    // MARK: Finding and installing gws

    /// The copy in Lima.app (signed like Lima), or the one Lima downloaded
    /// and checked. LIMA_GWS_PATH works only in debug builds.
    nonisolated func executable() -> (url: URL, source: String)? {
        let fm = FileManager.default
        if let override { return (override, "override") }
        #if DEBUG
        if let path = ProcessInfo.processInfo.environment["LIMA_GWS_PATH"], fm.isExecutableFile(atPath: path) {
            return (URL(fileURLWithPath: path), "override")
        }
        #endif
        if let bundled = CodeTrust.bundleContents?.appendingPathComponent("Resources/gws/gws"), fm.isExecutableFile(atPath: bundled.path),
           CodeTrust.isSignedLikeSelf(path: bundled.path) {
            return (bundled, "bundled")
        }
        let managed = managedRoot.appendingPathComponent("\(Self.version)/gws")
        return fm.isExecutableFile(atPath: managed.path) ? (managed, "managed") : nil
    }

    static var architecture: String {
        var info = utsname()
        uname(&info)
        let machine = withUnsafeBytes(of: &info.machine) { String(decoding: $0.prefix(while: { $0 != 0 }), as: UTF8.self) }
        return machine.hasPrefix("arm64") ? "arm64" : "x86_64"
    }

    /// Downloads the pinned release, checks it, and unpacks it. `progress`
    /// gets (received, total) bytes.
    func install(progress: @escaping @Sendable (Int64, Int64) -> Void) async throws -> URL {
        if let found = executable() { return found.url }
        if let installing { return try await installing.value }
        let root = managedRoot
        let task = Task<URL, Error> {
            guard let archive = Self.archives[Self.architecture], let url = URL(string: Self.releases + archive.name) else {
                throw Failure(message: "This Mac can't run Google's tool.")
            }
            let (bytes, response) = try await URLSession.shared.bytes(from: url)
            guard (response as? HTTPURLResponse)?.statusCode == 200 else { throw Failure(message: "Lima couldn't download Google's tool. Check your connection.") }
            let total = response.expectedContentLength
            var data = Data()
            data.reserveCapacity(max(0, Int(total)))
            var last = Date.distantPast
            for try await byte in bytes {
                data.append(byte)
                if Date().timeIntervalSince(last) > 0.1 { last = Date(); progress(Int64(data.count), total) }
            }
            progress(Int64(data.count), total)
            let digest = SHA256.hash(data: data).map { String(format: "%02x", $0) }.joined()
            guard digest == archive.sha256 else { throw Failure(message: "Google's tool didn't match its checksum, so Lima didn't install it.") }
            let folder = root.appendingPathComponent(Self.version, isDirectory: true)
            try? FileManager.default.removeItem(at: folder)
            try FileManager.default.createDirectory(at: folder, withIntermediateDirectories: true, attributes: [.posixPermissions: 0o700])
            let file = folder.appendingPathComponent(archive.name)
            try data.write(to: file)
            let untar = try await Self.run(URL(fileURLWithPath: "/usr/bin/tar"), ["-xzf", file.path, "-C", folder.path], timeout: 60)
            try? FileManager.default.removeItem(at: file)
            let binary = folder.appendingPathComponent("gws")
            guard untar.status == 0, FileManager.default.fileExists(atPath: binary.path) else { throw Failure(message: "Lima couldn't unpack Google's tool.") }
            chmod(binary.path, 0o755)
            // Lima quarantines what it writes; this one matched its pinned
            // checksum, so it runs without Gatekeeper's download prompt.
            UpdateApplier.releaseFromQuarantine(folder)
            // Older versions Lima downloaded go.
            for name in (try? FileManager.default.contentsOfDirectory(atPath: root.path)) ?? [] where name != Self.version {
                try? FileManager.default.removeItem(at: root.appendingPathComponent(name))
            }
            return binary
        }
        installing = task
        defer { installing = nil }
        return try await task.value
    }

    // MARK: Running it

    struct Output: Sendable { var status: Int32; var stdout: String; var stderr: String }

    /// Runs `executable` with output in files (no pipe to fill), and a timeout.
    static func run(_ executable: URL, _ arguments: [String], timeout: TimeInterval, environment: [String: String]? = nil) async throws -> Output {
        let folder = FileManager.default.temporaryDirectory.appendingPathComponent("lima-gws-\(UUID().uuidString)")
        try FileManager.default.createDirectory(at: folder, withIntermediateDirectories: true, attributes: [.posixPermissions: 0o700])
        defer { try? FileManager.default.removeItem(at: folder) }
        let out = folder.appendingPathComponent("out"), err = folder.appendingPathComponent("err")
        FileManager.default.createFile(atPath: out.path, contents: nil)
        FileManager.default.createFile(atPath: err.path, contents: nil)
        let process = Process()
        process.executableURL = executable
        process.arguments = arguments
        if let environment { process.environment = environment }
        process.standardInput = FileHandle.nullDevice
        process.standardOutput = try FileHandle(forWritingTo: out)
        process.standardError = try FileHandle(forWritingTo: err)
        let status: Int32 = try await withCheckedThrowingContinuation { continuation in
            process.terminationHandler = { continuation.resume(returning: $0.terminationStatus) }
            do { try process.run() } catch { process.terminationHandler = nil; continuation.resume(throwing: error); return }
            DispatchQueue.global().asyncAfter(deadline: .now() + timeout) { if process.isRunning { process.terminate() } }
        }
        return Output(status: status, stdout: (try? String(contentsOf: out, encoding: .utf8)) ?? "", stderr: (try? String(contentsOf: err, encoding: .utf8)) ?? "")
    }

    static func failure(_ output: Output) -> Failure {
        let text = (output.stderr + "\n" + output.stdout).lowercased()
        if text.contains("no oauth client") {
            return Failure(message: "Google's tool has no sign-in client on this Mac yet.", noClient: true)
        }
        if output.status == 2 || ["invalid_grant", "unauthenticated", "not logged in", "no credentials", "401", "credentials missing"].contains(where: text.contains) {
            return Failure(message: "Signed out of Google. Sign in again.", signedOut: true)
        }
        if ["accessnotconfigured", "service_disabled", "api has not been used", "api is disabled"].contains(where: text.contains) {
            return Failure(message: "Gmail or Calendar isn't turned on for this Google client.")
        }
        return Failure(message: "Google didn't answer. Lima will try again later.")
    }

    /// One read-only command; its JSON answer.
    func read(_ command: Command) async throws -> JSONValue {
        guard let gws = executable()?.url else { throw Failure(message: "Google's tool isn't installed.") }
        let params = String(decoding: try JSONEncoder().encode(JSONValue.object(command.params)), as: UTF8.self)
        let output = try await gwsRun(gws, command.arguments + ["--params", params], timeout: 15)
        guard output.status == 0, let value = try? JSONDecoder().decode(JSONValue.self, from: Data(output.stdout.utf8)) else { throw Self.failure(output) }
        if value["error"] != nil { throw Self.failure(Output(status: 1, stdout: output.stdout, stderr: "")) }
        return value
    }

    /// Unread count, the newest messages' headers and the next two days'
    /// events, in Google's own shapes (ui/google-account.sys.mjs reads them).
    func reading(now: Date = Date()) async throws -> JSONValue {
        async let label = read(.inbox)
        async let list = read(.recentMail)
        let horizon = Calendar.current.date(byAdding: .day, value: 2, to: Calendar.current.startOfDay(for: now)) ?? now.addingTimeInterval(172_800)
        async let events = read(.events(from: now, to: horizon))
        let ids = ((try? await list)?["messages"]?.arrayValue ?? []).compactMap { $0["id"]?.stringValue }
            .filter { $0.range(of: #"^[A-Za-z0-9_-]{1,64}$"#, options: .regularExpression) != nil }.prefix(8)
        var messages: [JSONValue] = []
        for id in ids { if let message = try? await read(.message(id)) { messages.append(message) } }
        let mail = try? await label
        let calendar = try? await events
        if mail == nil && calendar == nil {
            // Both failed: say why (signed out, no client, offline).
            _ = try await label
        }
        return .object(["label": mail ?? .null, "messages": .array(messages), "events": calendar ?? .null])
    }

    /// `gws auth status`, tolerant of its exact fields.
    func status() async -> JSONValue {
        guard let found = executable() else { return .object(["installed": .bool(false), "version": .string(Self.version)]) }
        var state: [String: JSONValue] = ["installed": .bool(true), "source": .string(found.source), "version": .string(Self.version),
                                          "signingIn": .bool(login?.isRunning == true)]
        if let output = try? await gwsRun(found.url, ["auth", "status"], timeout: 10),
           let value = try? JSONDecoder().decode(JSONValue.self, from: Data(output.stdout.utf8)) {
            let valid = value["token_valid"]?.boolValue == true || value["has_refresh_token"]?.boolValue == true
            state["signedIn"] = .bool(valid)
            state["account"] = value["user"] ?? value["email"] ?? .null
            state["clientConfigured"] = .bool(value["client_config_exists"]?.boolValue == true
                || value["environment_variables"]?["GOOGLE_WORKSPACE_CLI_CLIENT_ID"] != nil || valid)
        } else {
            state["signedIn"] = .bool(false)
        }
        return .object(state)
    }

    /// Starts `gws auth login`; returns Google's address once gws prints it.
    /// `finished` gets nil on success or the failure.
    func signIn(finished: @escaping @Sendable (Failure?) -> Void) async throws -> String {
        guard let gws = executable()?.url else { throw Failure(message: "Google's tool isn't installed.") }
        login?.terminate()
        let files = try prepareFiles()
        let process = Process()
        process.executableURL = gws
        process.arguments = ["auth", "login", "--scopes", Self.scopes]
        process.environment = files.environment
        process.standardInput = FileHandle.nullDevice
        let out = Pipe(), err = Pipe()
        process.standardOutput = out
        process.standardError = err
        let found = AddressFinder()
        let secrets = self.secrets
        process.terminationHandler = { process in
            files.keep(in: secrets)
            let text = found.text
            finished(process.terminationStatus == 0 ? nil : process.terminationReason == .uncaughtSignal
                ? Failure(message: "Sign-in was cancelled.") : Self.failure(Output(status: process.terminationStatus, stdout: text, stderr: "")))
            found.finish()
        }
        for pipe in [out, err] {
            pipe.fileHandleForReading.readabilityHandler = { handle in
                let data = handle.availableData
                if data.isEmpty { handle.readabilityHandler = nil; return }
                found.append(String(decoding: data, as: UTF8.self))
            }
        }
        do { try process.run() } catch { files.remove(); throw error }
        login = process
        // gws prints "Open this URL in your browser to authenticate:" and the address.
        guard let address = await found.address(timeout: 20) else {
            process.terminate()
            throw Self.failure(Output(status: 1, stdout: found.text, stderr: ""))
        }
        return address
    }

    func cancel() { login?.terminate(); login = nil }

    // MARK: gws's files

    /// Runs one gws command with its files from the secrets store.
    func gwsRun(_ gws: URL, _ arguments: [String], timeout: TimeInterval) async throws -> Output {
        let files = try prepareFiles()
        defer { files.keep(in: secrets) }
        return try await Self.run(gws, arguments, timeout: timeout, environment: files.environment)
    }

    /// gws's files in a new private folder, for one command.
    func prepareFiles() throws -> GWSFiles {
        importClientOnce()
        return try GWSFiles.write(secrets: secrets, root: managedRoot)
    }

    /// The OAuth client a standalone gws set up (`gws auth setup`), copied
    /// once so Sign in with Google works. Its sign-in isn't copied: that
    /// sits behind gws's own Keychain key, which Lima never reads.
    private func importClientOnce() {
        guard let importFrom, (try? secrets.get(GWSFiles.client)) == nil,
              let data = try? Data(contentsOf: importFrom.appendingPathComponent("client_secret.json")),
              data.count <= GWSFiles.maximumBytes else { return }
        try? secrets.set(data, for: GWSFiles.client)
    }

    func signOut() async throws {
        cancel()
        guard let gws = executable()?.url else { return }
        let output = try await gwsRun(gws, ["auth", "logout"], timeout: 15)
        guard output.status == 0 else { throw Self.failure(output) }
        // Whatever gws left behind goes; the client stays, so signing in
        // again is one click.
        try? secrets.update { values in
            for name in values.keys where name.hasPrefix(GWSFiles.prefix) && name != GWSFiles.client { values[name] = nil }
        }
    }
}

/// gws's config folder for one command: written from the secrets store,
/// then read back and removed. Only files gws changed are kept, so two
/// commands at once can't put back an older sign-in.
struct GWSFiles: Sendable {
    static let prefix = "gws/"
    static let client = prefix + "client_secret.json"
    static let maximumBytes = 262_144
    /// gws's discovery cache isn't secret and saves a download each command.
    static let cacheName = "cache"

    let folder: URL
    /// What each file held when the command started.
    let written: [String: Data]

    var environment: [String: String] {
        var environment = ProcessInfo.processInfo.environment.filter { !$0.key.hasPrefix("GOOGLE_WORKSPACE_CLI_") }
        environment["GOOGLE_WORKSPACE_CLI_CONFIG_DIR"] = folder.path
        // gws's file backend: its key file sits in this folder, so it lives
        // in Lima's secrets store with the rest. Never the Keychain.
        environment["GOOGLE_WORKSPACE_CLI_KEYRING_BACKEND"] = "file"
        return environment
    }

    static func write(secrets: SecretStore, root: URL) throws -> GWSFiles {
        let fm = FileManager.default
        let run = root.appendingPathComponent("run", isDirectory: true)
        let folder = run.appendingPathComponent(UUID().uuidString, isDirectory: true)
        try fm.createDirectory(at: folder, withIntermediateDirectories: true, attributes: [.posixPermissions: 0o700])
        chmod(run.path, 0o700)
        chmod(root.path, 0o700)
        let cache = root.appendingPathComponent(cacheName, isDirectory: true)
        try? fm.createDirectory(at: cache, withIntermediateDirectories: true, attributes: [.posixPermissions: 0o700])
        try? fm.createSymbolicLink(at: folder.appendingPathComponent(cacheName), withDestinationURL: cache)
        var written: [String: Data] = [:]
        do {
            for name in try secrets.names(prefix: prefix) {
                let file = String(name.dropFirst(prefix.count))
                guard safe(file), let data = try secrets.get(name) else { continue }
                try PrivateFile.write(data, to: folder.appendingPathComponent(file))
                written[file] = data
            }
        } catch {
            try? fm.removeItem(at: folder)
            throw error
        }
        return GWSFiles(folder: folder, written: written)
    }

    static func safe(_ name: String) -> Bool {
        !name.isEmpty && name != cacheName && !name.contains("/") && name != "." && name != ".." && name.utf8.count <= 128
    }

    /// Keeps what gws wrote, changed or removed, then removes the folder.
    func keep(in secrets: SecretStore) {
        defer { remove() }
        let fm = FileManager.default
        var now: [String: Data] = [:]
        for name in (try? fm.contentsOfDirectory(atPath: folder.path)) ?? [] where Self.safe(name) && !name.hasSuffix(".tmp") {
            let url = folder.appendingPathComponent(name)
            guard let values = try? url.resourceValues(forKeys: [.isRegularFileKey, .fileSizeKey]), values.isRegularFile == true,
                  (values.fileSize ?? 0) <= Self.maximumBytes, let data = try? Data(contentsOf: url) else { continue }
            now[name] = data
        }
        let changed = now.filter { written[$0.key] != $0.value }
        let removed = written.keys.filter { now[$0] == nil }
        guard !changed.isEmpty || !removed.isEmpty else { return }
        try? secrets.update { values in
            for (name, data) in changed { values[Self.prefix + name] = data }
            for name in removed { values[Self.prefix + name] = nil }
        }
    }

    func remove() { try? FileManager.default.removeItem(at: folder) }
}

/// Collects gws's output until Google's sign-in address shows up.
final class AddressFinder: @unchecked Sendable {
    private let lock = NSLock()
    private var buffer = ""
    private var done = false

    var text: String { lock.withLock { buffer } }

    func append(_ text: String) { lock.withLock { buffer += text } }
    func finish() { lock.withLock { done = true } }

    /// The first https://accounts.google.com/… address gws printed.
    static func address(in text: String) -> String? {
        guard let range = text.range(of: #"https://accounts\.google\.com/[^\s"'<>]+"#, options: .regularExpression) else { return nil }
        return String(text[range])
    }

    func address(timeout: TimeInterval) async -> String? {
        let end = Date().addingTimeInterval(timeout)
        while Date() < end {
            let (text, finished) = lock.withLock { (buffer, done) }
            if let found = Self.address(in: text) { return found }
            if finished { return nil }
            try? await Task.sleep(for: .milliseconds(100))
        }
        return nil
    }
}

extension Runtime {
    func registerGoogleCLI() {
        register("google.cli.status") { [unowned self] _, context in
            try Runtime.requireLocalSettings(context)
            return await googleCLI.status()
        }
        register("google.cli.install") { [unowned self] _, context in
            try Runtime.requireLocalSettings(context)
            do {
                _ = try await googleCLI.install { [weak self] received, total in
                    self?.broadcast("google.cli.progress", .object(["received": .number(Double(received)), "total": .number(Double(total))]))
                }
            } catch let failure as GoogleCLI.Failure { throw BridgeError(.internalError, failure.message) }
            return await googleCLI.status()
        }
        register("google.cli.signIn") { [unowned self] _, context in
            try Runtime.requireLocalSettings(context)
            do {
                let address = try await googleCLI.signIn { [weak self] failure in
                    guard let self else { return }
                    Task {
                        var result = await self.googleCLI.status().objectValue ?? [:]
                        if let failure { result["error"] = .string(failure.message); result["noClient"] = .bool(failure.noClient) }
                        self.broadcast("google.cli.signedIn", .object(result))
                    }
                }
                return .object(["url": .string(address)])
            } catch let failure as GoogleCLI.Failure {
                throw BridgeError(failure.noClient ? .confirmationRequired : .internalError, failure.message)
            }
        }
        register("google.cli.cancel") { [unowned self] _, context in
            try Runtime.requireLocalSettings(context)
            await googleCLI.cancel()
            return .null
        }
        register("google.cli.signOut") { [unowned self] _, context in
            try Runtime.requireLocalSettings(context)
            do { try await googleCLI.signOut() } catch let failure as GoogleCLI.Failure { throw BridgeError(.internalError, failure.message) }
            return await googleCLI.status()
        }
        register("google.cli.read") { [unowned self] _, context in
            try Runtime.requireLocalSettings(context)
            do { return try await googleCLI.reading() } catch let failure as GoogleCLI.Failure {
                throw BridgeError(failure.signedOut ? .notAuthorized : .internalError, failure.message)
            }
        }
    }
}
