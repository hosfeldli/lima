import Foundation

/// The three first-class CLI providers (spec §4.4). There is no direct
/// model-API backend.
public enum CLIProvider: String, Codable, Sendable, CaseIterable {
    case codex, claude, opencode

    public var executableName: String { rawValue }

    /// Protocol each adapter will drive once implemented, following Orca:
    /// Claude via `--output-format stream-json`, Codex via its app-server,
    /// OpenCode via its JSON/ACP server.
    public var structuredTransport: String {
        switch self {
        case .claude: "stream-json"
        case .codex: "app-server"
        case .opencode: "json-events"
        }
    }
}

public enum CLIStatus: String, Codable, Sendable {
    case available
    case notInstalled = "not_installed"
    case versionProbeFailed = "version_probe_failed"
}

/// Capability manifest generated from the CLI actually installed, never
/// assumed (spec §4.4). Feature flags are filled in by per-provider probes
/// as adapters land; discovery only establishes identity.
public struct CLICapabilityManifest: Codable, Equatable, Sendable {
    public var provider: CLIProvider
    public var status: CLIStatus
    public var executablePath: String?
    public var version: String?
    public var structuredTransport: String
    public var diagnostic: String?
    public var installations: [CLIInstallation]? = nil
}

/// Whether an installed CLI can run a model: with a saved sign-in, or with a
/// provider set up in its own configuration (OpenCode gateways need no sign-in).
public enum CLIReadiness: String, Codable, Sendable {
    case signedIn = "signed_in"
    case configured
    case notFound = "not_found"
}

public struct CLIInstallation: Codable, Equatable, Sendable {
    public var path: String
    public var resolvedPath: String
}

public struct CLIDiscovery: Sendable {
    public var searchPaths: [String]
    public var probeTimeout: TimeInterval

    public init(searchPaths: [String]? = nil, probeTimeout: TimeInterval = 5) {
        self.searchPaths = searchPaths ?? CLIDiscovery.defaultSearchPaths()
        self.probeTimeout = probeTimeout
    }

    /// GUI apps launched from Finder get a minimal PATH, so include the
    /// usual install locations for npm, Homebrew, bun and the vendor installers.
    public static func defaultSearchPaths(environment: [String: String] = ProcessInfo.processInfo.environment) -> [String] {
        let home = environment["HOME"].flatMap { $0.hasPrefix("/") ? $0 : nil } ?? NSHomeDirectory()
        let fromEnvironment = (environment["PATH"] ?? "").split(separator: ":").map(String.init)
        let locations = [(environment["BUN_INSTALL"] ?? "\(home)/.bun") + "/bin",
                         (environment["NPM_CONFIG_PREFIX"] ?? "\(home)/.npm-global") + "/bin",
                         (environment["VOLTA_HOME"] ?? "\(home)/.volta") + "/bin"]
        let common = [locations[0], "\(home)/.local/bin", "\(home)/.claude/local", "\(home)/.opencode/bin",
                      locations[1], locations[2], "/opt/homebrew/bin", "/usr/local/bin", "/usr/bin", "/bin"]
        var seen = Set<String>()
        return (fromEnvironment + common).filter { $0.hasPrefix("/") && seen.insert($0).inserted }
    }

    public func locate(_ provider: CLIProvider) -> String? {
        installations(named: provider.executableName).first?.path
    }

    public func installations(named name: String) -> [CLIInstallation] {
        searchPaths.compactMap { directory in
            let candidate = URL(fileURLWithPath: directory).appendingPathComponent(name)
            var isDirectory: ObjCBool = false
            guard FileManager.default.fileExists(atPath: candidate.path, isDirectory: &isDirectory), !isDirectory.boolValue,
                  FileManager.default.isExecutableFile(atPath: candidate.path) else { return nil }
            return CLIInstallation(path: candidate.path, resolvedPath: candidate.resolvingSymlinksInPath().path)
        }
    }

    public func discover(_ provider: CLIProvider) async -> CLICapabilityManifest {
        let installations = installations(named: provider.executableName)
        guard let path = installations.first?.path else {
            return CLICapabilityManifest(
                provider: provider, status: .notInstalled, executablePath: nil, version: nil,
                structuredTransport: provider.structuredTransport,
                diagnostic: "\(provider.executableName) not found in \(searchPaths.count) search paths", installations: []
            )
        }
        do {
            let output = try await ProcessProbe.run(path, arguments: ["--version"], timeout: probeTimeout, path: searchPaths)
            return CLICapabilityManifest(
                provider: provider, status: .available, executablePath: path,
                version: Self.parseVersion(output), structuredTransport: provider.structuredTransport, diagnostic: nil, installations: installations
            )
        } catch {
            return CLICapabilityManifest(
                provider: provider, status: .versionProbeFailed, executablePath: path, version: nil,
                structuredTransport: provider.structuredTransport, diagnostic: "Could not run \(provider.executableName) --version", installations: installations
            )
        }
    }

    public func discoverAll() async -> [CLICapabilityManifest] {
        await withTaskGroup(of: CLICapabilityManifest.self) { group in
            for provider in CLIProvider.allCases { group.addTask { await discover(provider) } }
            var results: [CLICapabilityManifest] = []
            for await manifest in group { results.append(manifest) }
            return results.sorted { $0.provider.rawValue < $1.provider.rawValue }
        }
    }

    public func isConfigured(_ provider: CLIProvider) async -> Bool {
        await readiness(provider) != .notFound
    }

    public func readiness(_ provider: CLIProvider, environment: [String: String] = ProcessInfo.processInfo.environment) async -> CLIReadiness {
        guard let executable = locate(provider) else { return .notFound }
        if await isSignedIn(provider, executable: executable, environment: environment) { return .signedIn }
        guard provider == .opencode else { return .notFound }
        return await hasUsableOpenCodeProvider(executable, environment: environment) ? .configured : .notFound
    }

    public func readinessByProvider() async -> [String: CLIReadiness] {
        await withTaskGroup(of: (CLIProvider, CLIReadiness).self) { group in
            for provider in CLIProvider.allCases { group.addTask { (provider, await readiness(provider)) } }
            var states: [String: CLIReadiness] = [:]
            for await (provider, state) in group { states[provider.rawValue] = state }
            return states
        }
    }

    /// OpenCode resolves its own configuration when it lists models. Its free
    /// `opencode/` models are listed for everyone, so they prove nothing, and
    /// a gateway is listed even when it's down, so its address is checked.
    /// `--standalone` works when OpenCode's background service can't start,
    /// which also makes `auth list` fail; OpenCode 1 doesn't know the flag.
    private func hasUsableOpenCodeProvider(_ executable: String, environment: [String: String]) async -> Bool {
        let timeout = max(probeTimeout, 15)
        var output = try? await ProcessProbe.run(executable, arguments: ["models", "--standalone"], timeout: timeout, path: searchPaths, separateStandardError: true)
        if output == nil {
            output = try? await ProcessProbe.run(executable, arguments: ["models"], timeout: timeout, path: searchPaths, separateStandardError: true)
        }
        let listed = Self.openCodeProviders(inModels: output ?? "")
        guard !listed.isEmpty else { return false }
        let addresses = Self.openCodeBaseURLs(environment: environment)
        // No address of its own: a hosted provider OpenCode has a key for.
        if listed.contains(where: { addresses[$0] == nil }) { return true }
        return await withTaskGroup(of: Bool.self) { group in
            for url in Set(listed.compactMap { addresses[$0] }) { group.addTask { await Self.answers(url) } }
            for await reachable in group where reachable {
                group.cancelAll()
                return true
            }
            return false
        }
    }

    static func openCodeProviders(inModels output: String) -> Set<String> {
        Set(output.split(whereSeparator: \.isNewline).compactMap { line in
            guard line.wholeMatch(of: /[A-Za-z0-9._-]+\/\S+/) != nil, let id = line.split(separator: "/").first, id != "opencode" else { return nil }
            return String(id)
        })
    }

    /// The base URL of each provider in OpenCode's global configuration
    /// (`provider` in version 1, `providers` in version 2). API keys aren't used.
    static func openCodeBaseURLs(environment: [String: String]) -> [String: URL] {
        let home = environment["HOME"] ?? NSHomeDirectory()
        let folder = URL(fileURLWithPath: environment["XDG_CONFIG_HOME"] ?? home + "/.config").appendingPathComponent("opencode")
        var files = ["config.json", "opencode.json", "opencode.jsonc"].map { folder.appendingPathComponent($0) }
        if let custom = environment["OPENCODE_CONFIG"], !custom.isEmpty { files.append(URL(fileURLWithPath: custom)) }
        var addresses: [String: URL] = [:]
        for file in files {
            guard let data = try? Data(contentsOf: file),
                  let json = (try? JSONSerialization.jsonObject(with: data, options: [.json5Allowed])) as? [String: Any] else { continue }
            for key in ["provider", "providers"] {
                for (id, value) in json[key] as? [String: Any] ?? [:] {
                    guard let options = (value as? [String: Any])?["options"] as? [String: Any], var text = options["baseURL"] as? String else { continue }
                    for match in text.matches(of: /\{env:([A-Za-z0-9_]+)\}/).reversed() {
                        text.replaceSubrange(match.range, with: environment[String(match.1)] ?? "")
                    }
                    if let url = URL(string: text), ["http", "https"].contains(url.scheme?.lowercased()), url.host != nil { addresses[id] = url }
                }
            }
        }
        return addresses
    }

    /// Any HTTP answer counts, even 401 or 404. Nothing but the request
    /// itself is sent: no key, no cookies, and redirects aren't followed.
    static func answers(_ url: URL, timeout: TimeInterval = 4) async -> Bool {
        let configuration = URLSessionConfiguration.ephemeral
        configuration.timeoutIntervalForRequest = timeout
        configuration.timeoutIntervalForResource = timeout
        configuration.httpShouldSetCookies = false
        configuration.urlCredentialStorage = nil
        let session = URLSession(configuration: configuration, delegate: NoRedirects(), delegateQueue: nil)
        defer { session.invalidateAndCancel() }
        var request = URLRequest(url: url)
        request.httpMethod = "HEAD"
        return (try? await session.data(for: request))?.1 is HTTPURLResponse
    }

    private func isSignedIn(_ provider: CLIProvider, executable: String, environment: [String: String]) async -> Bool {
        let keys: [String]
        let command: [String]
        switch provider {
        case .claude: keys = ["ANTHROPIC_API_KEY", "ANTHROPIC_AUTH_TOKEN"]; command = ["auth", "status", "--json"]
        case .codex: keys = ["CODEX_API_KEY"]; command = ["login", "status"]
        // Without --standalone, OpenCode 2 starts its background service,
        // which then keeps running.
        case .opencode: keys = ["ANTHROPIC_API_KEY", "OPENAI_API_KEY", "OPENROUTER_API_KEY", "GEMINI_API_KEY"]; command = ["auth", "list", "--format", "json", "--standalone"]
        }
        if keys.contains(where: { environment[$0]?.isEmpty == false }) { return true }
        guard let output = try? await ProcessProbe.run(executable, arguments: command, timeout: probeTimeout, path: searchPaths) else {
            // OpenCode 1 stores provider credentials in its data directory.
            if provider == .opencode {
                let root = environment["XDG_DATA_HOME"] ?? NSHomeDirectory() + "/.local/share"
                let path = URL(fileURLWithPath: root).appendingPathComponent("opencode/auth.json")
                if let data = try? Data(contentsOf: path), let auth = (try? JSONSerialization.jsonObject(with: data)) as? [String: Any] { return !auth.isEmpty }
            }
            return false
        }
        if provider == .codex { return true }
        guard let json = try? JSONSerialization.jsonObject(with: Data(output.utf8)) else { return false }
        if provider == .claude { return (json as? [String: Any])?["loggedIn"] as? Bool == true }
        if let entries = json as? [Any] { return !entries.isEmpty }
        if let entries = json as? [String: Any] {
            return ["credentials", "providers", "accounts"].contains { key in
                (entries[key] as? [Any])?.isEmpty == false || (entries[key] as? [String: Any])?.isEmpty == false
            }
        }
        return false
    }

    public func configuredProviders() async -> [CLIProvider] {
        await withTaskGroup(of: CLIProvider?.self) { group in
            for provider in CLIProvider.allCases {
                group.addTask { await isConfigured(provider) ? provider : nil }
            }
            var configured = Set<CLIProvider>()
            for await item in group { if let item { configured.insert(item) } }
            return CLIProvider.allCases.filter { configured.contains($0) }
        }
    }

    /// Extract the first dotted version number, e.g. "2.1.4 (Claude Code)" → "2.1.4".
    public static func parseVersion(_ output: String) -> String? {
        guard let range = output.range(of: #"\d+\.\d+(\.\d+)?([-+][0-9A-Za-z.\-]+)?"#, options: .regularExpression) else {
            let trimmed = output.trimmingCharacters(in: .whitespacesAndNewlines)
            return trimmed.isEmpty ? nil : String(trimmed.prefix(80))
        }
        return String(output[range])
    }
}

private final class NoRedirects: NSObject, URLSessionTaskDelegate, @unchecked Sendable {
    func urlSession(_ session: URLSession, task: URLSessionTask, willPerformHTTPRedirection response: HTTPURLResponse,
                    newRequest request: URLRequest, completionHandler: @escaping @Sendable (URLRequest?) -> Void) {
        completionHandler(nil)
    }
}

enum ProcessProbeError: Error, CustomStringConvertible {
    case timedOut(TimeInterval)
    case nonZeroExit(Int32, String)

    var description: String {
        switch self {
        case .timedOut(let seconds): "timed out after \(Int(seconds))s"
        case .nonZeroExit(let code, let output): "exited \(code): \(output.prefix(200))"
        }
    }
}

public enum ProcessProbe {
    public static func run(_ executable: String, arguments: [String], timeout: TimeInterval, path: [String], separateStandardError: Bool = false,
                           onLine: (@Sendable (String) -> Void)? = nil) async throws -> String {
        let process = Process()
        process.executableURL = URL(fileURLWithPath: executable)
        process.arguments = arguments
        var environment = ProcessInfo.processInfo.environment
        environment["PATH"] = path.joined(separator: ":")
        environment["NO_COLOR"] = "1"
        process.environment = environment
        let pipe = Pipe()
        process.standardOutput = pipe
        let diagnostic = separateStandardError ? Pipe() : nil
        process.standardError = diagnostic ?? pipe
        process.standardInput = FileHandle.nullDevice

        return try await withCheckedThrowingContinuation { continuation in
            let state = ProbeState()
            let errors = ProbeState()
            let reader = DispatchGroup()
            reader.enter()
            if diagnostic != nil { reader.enter() }
            process.terminationHandler = { finished in
                reader.notify(queue: .global(qos: .utility)) {
                    let output = state.output()
                    if finished.terminationStatus == 0 {
                        state.resume(continuation, .success(output))
                    } else {
                        state.resume(continuation, .failure(ProcessProbeError.nonZeroExit(finished.terminationStatus, output + "\n" + errors.output())))
                    }
                }
            }
            do {
                try process.run()
            } catch {
                reader.leave()
                if diagnostic != nil { reader.leave() }
                state.resume(continuation, .failure(error))
                return
            }
            if let diagnostic {
                DispatchQueue.global(qos: .utility).async {
                    defer { reader.leave() }
                    drain(diagnostic.fileHandleForReading, errors, onLine)
                }
            }
            DispatchQueue.global(qos: .utility).async {
                defer { reader.leave() }
                drain(pipe.fileHandleForReading, state, onLine)
            }
            DispatchQueue.global().asyncAfter(deadline: .now() + timeout) {
                if process.isRunning { process.terminate() }
                state.resume(continuation, .failure(ProcessProbeError.timedOut(timeout)))
            }
        }
    }
    private static func drain(_ handle: FileHandle, _ state: ProbeState, _ onLine: (@Sendable (String) -> Void)?) {
        var buffer = [UInt8](repeating: 0, count: 16 * 1024)
        var line = Data()
        while true {
            let count = buffer.withUnsafeMutableBytes { read(handle.fileDescriptor, $0.baseAddress, $0.count) }
            if count < 0 && errno == EINTR { continue }
            if count <= 0 { break }
            state.append(buffer.prefix(count))
            if let onLine {
                for byte in buffer.prefix(count) {
                    if byte == 10 {
                        onLine(String(decoding: line, as: UTF8.self))
                        line.removeAll(keepingCapacity: true)
                    } else if line.count < 32768 { line.append(byte) }
                }
            }
        }
        if !line.isEmpty { onLine?(String(decoding: line, as: UTF8.self)) }
    }

}

/// Guarantees the continuation resumes exactly once across the timeout and
/// termination paths.
private final class ProbeState: @unchecked Sendable {
    private let lock = NSLock()
    private var resumed = false
    private var bytes = Data()

    func append(_ data: ArraySlice<UInt8>) {
        lock.withLock { bytes.append(contentsOf: data.prefix(max(0, 512 * 1024 - bytes.count))) }
    }

    func output() -> String { lock.withLock { String(decoding: bytes, as: UTF8.self) } }

    func resume(_ continuation: CheckedContinuation<String, Error>, _ result: Result<String, Error>) {
        lock.lock()
        defer { lock.unlock() }
        guard !resumed else { return }
        resumed = true
        continuation.resume(with: result)
    }
}
