import Darwin
import Foundation

/// Marionette and the Remote Agent let whoever launched the engine run
/// chrome-privileged script in it. A signed Lima engine started that way
/// never gets the browser origin on your runtime: `lima-host --stdio` reads
/// how its parent engine was launched and, under remote control, runs only
/// against an isolated runtime (its own data folder and key file, which is
/// what Lima's packaged tests use), never your notes, secrets or history.
///
/// This backs up the same check in `LimaBridge.sys.mjs`. Neither is a hard
/// boundary: chrome script can rewrite its own process's memory with ctypes.
/// It stops the easy path (`lima --marionette --remote-allow-system-access`).
public enum RemoteControlGuard {
    /// Engine flags and environment that turn on remote control.
    static let flags: Set<String> = ["marionette", "remote-debugging-port", "start-debugger-server"]
    static let environmentNames: Set<String> = ["MOZ_MARIONETTE"]

    /// The process's launch arguments and environment (`KERN_PROCARGS2`),
    /// or nil when they can't be read.
    public static func launch(of pid: pid_t) -> (arguments: [String], environment: [String: String])? {
        var mib: [Int32] = [CTL_KERN, KERN_PROCARGS2, pid]
        var size = 0
        guard sysctl(&mib, 3, nil, &size, nil, 0) == 0, size > MemoryLayout<Int32>.size else { return nil }
        var buffer = [UInt8](repeating: 0, count: size)
        guard sysctl(&mib, 3, &buffer, &size, nil, 0) == 0 else { return nil }
        return parse(Array(buffer[0..<size]))
    }

    /// Parses `KERN_PROCARGS2`: argc, the executable path, NUL padding,
    /// argc arguments, then the environment, all NUL-terminated.
    static func parse(_ bytes: [UInt8]) -> (arguments: [String], environment: [String: String])? {
        guard bytes.count >= 4 else { return nil }
        let argc = Int(bytes[0..<4].withUnsafeBytes { $0.loadUnaligned(as: Int32.self) })
        var index = 4
        while index < bytes.count, bytes[index] != 0 { index += 1 }   // executable path
        while index < bytes.count, bytes[index] == 0 { index += 1 }   // padding
        var strings: [String] = []
        while index < bytes.count {
            let start = index
            while index < bytes.count, bytes[index] != 0 { index += 1 }
            if index == start { break }
            strings.append(String(decoding: bytes[start..<index], as: UTF8.self))
            index += 1
        }
        guard argc >= 0, strings.count >= argc else { return nil }
        var environment: [String: String] = [:]
        for entry in strings.dropFirst(argc) {
            guard let equals = entry.firstIndex(of: "=") else { continue }
            environment[String(entry[..<equals])] = String(entry[entry.index(after: equals)...])
        }
        return (Array(strings.prefix(argc)), environment)
    }

    /// Whether these launch arguments turn on Marionette or the Remote Agent.
    public static func isRemoteControlled(arguments: [String], environment: [String: String]) -> Bool {
        if environmentNames.contains(where: { environment[$0] != nil }) { return true }
        return arguments.dropFirst().contains { argument in
            guard argument.hasPrefix("-") else { return false }
            let name = argument.drop(while: { $0 == "-" }).split(separator: "=", maxSplits: 1).first.map(String.init) ?? ""
            return flags.contains(name.lowercased())
        }
    }

    /// An isolated runtime: its own data folder (not your Lima data, nor
    /// your runtime's socket) with its own key file, so nothing of
    /// yours is reachable from it.
    public static func isIsolatedRuntime(environment: [String: String] = ProcessInfo.processInfo.environment,
                                         home: URL = FileManager.default.homeDirectoryForCurrentUser) -> Bool {
        guard let keyFile = environment["LIMA_KEY_FILE"], !keyFile.isEmpty,
              let dataDir = environment["LIMA_DATA_DIR"], dataDir.hasPrefix("/") else { return false }
        let yours = canonical(home.appendingPathComponent("Library/Application Support/Lima Browser").path)
        let data = canonical(dataDir)
        let key = canonical(keyFile)
        func within(_ path: String, _ folder: String) -> Bool { path == folder || path.hasPrefix(folder + "/") }
        if within(data, yours) || within(yours, data) || within(key, yours) { return false }
        // Long paths share one socket in /tmp; it mustn't be the one your runtime uses.
        var yourEnvironment = environment
        yourEnvironment["LIMA_DATA_DIR"] = home.appendingPathComponent("Library/Application Support/Lima Browser/Runtime").path
        return RuntimePaths.resolve(environment: environment).socket != RuntimePaths.resolve(environment: yourEnvironment).socket
    }

    /// The path with `.`/`..` removed and the symlinks of its longest
    /// existing ancestor resolved.
    static func canonical(_ path: String) -> String {
        var existing = URL(fileURLWithPath: path).standardizedFileURL
        var rest: [String] = []
        while existing.path != "/", !FileManager.default.fileExists(atPath: existing.path) {
            rest.insert(existing.lastPathComponent, at: 0)
            existing.deleteLastPathComponent()
        }
        var resolved = existing.resolvingSymlinksInPath()
        for part in rest { resolved.appendPathComponent(part) }
        return resolved.standardizedFileURL.path
    }

    /// Why the relay must refuse the browser origin, or nil when it may go
    /// ahead. Development (ad-hoc signed) builds aren't checked, like the
    /// browser's `lima.release.hardened`.
    public static func refusal(parent: pid_t = getppid(), signed: Bool? = nil,
                               environment: [String: String] = ProcessInfo.processInfo.environment) -> String? {
        guard signed ?? !CodeTrust.selfIsAdHoc else { return nil }
        // A parent whose launch can't be read (it already exited) isn't
        // refused: this is a second line of defence, never a reason to break Lima.
        guard let launch = launch(of: parent) else { return nil }
        guard isRemoteControlled(arguments: launch.arguments, environment: launch.environment) else { return nil }
        return isIsolatedRuntime(environment: environment) ? nil : "Lima’s runtime is unavailable while the browser is under remote control."
    }
}
