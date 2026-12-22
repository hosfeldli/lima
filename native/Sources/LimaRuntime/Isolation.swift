import Darwin
import Foundation
import LimaProtocol

/// Risky file work (document conversion, ZIP reading, picture decoding,
/// web-page metadata and text recognition) runs in a separate `lima-host
/// isolate` process that locks itself into a macOS sandbox before it reads
/// a byte of the file: no network, no files except macOS's own read-only
/// libraries and Lima's code, no child processes, no writing anywhere, and
/// limits on time, CPU and memory. The runtime hands it the one file as a
/// descriptor (its standard input) and reads one JSON answer back; a parse
/// that crashes, hangs or balloons is killed and reported as an error,
/// and the runtime carries on.
///
/// From the browser (Gecko's Subprocess can't pass a descriptor), the
/// helper opens the one path named by `--path` itself, before it enters
/// the sandbox, so the parser never has a way to open anything else.
public enum IsolatedWorker {
    /// Exit statuses the client maps to plain errors.
    static let exitMemory: Int32 = 70
    static let exitTime: Int32 = 71
    static let exitSandbox: Int32 = 72

    public struct Limits: Sendable {
        public var seconds: Double
        public var memoryBytes: UInt64
        public var inputBytes: Int
        public init(seconds: Double = 30, memoryBytes: UInt64 = 1_500_000_000, inputBytes: Int = 200_000_000) {
            self.seconds = seconds
            self.memoryBytes = memoryBytes
            self.inputBytes = inputBytes
        }
    }

    /// The sandbox a job runs in. `strict` allows nothing but reading
    /// macOS's libraries and fonts; `vision` adds the GPU (any accelerator) and Neural Engine
    /// that macOS text recognition needs; `media` adds the GPU and macOS's
    /// own sandboxed video decoder, which HEIC pictures need (still no
    /// network or user files). `visionCache` is `vision` that may also fill
    /// Vision's model cache (see `VisionCache`); only the warm-up job, which
    /// reads no input, uses it.
    public enum Profile: String, Sendable { case strict, vision, visionCache, media }

    /// Vision since macOS 27 compiles its text-recognition models into
    /// `~/Library/Caches/<bundle identifier>/com.apple.e5rt.e5bundlecache`
    /// and fails ("nilError") when it can't read them. That one folder is
    /// readable by every Vision job and writable only by the warm-up job.
    static var visionCacheFolder: String? {
        guard let entry = getpwuid(getuid()), let directory = entry.pointee.pw_dir else { return nil }
        let name = Bundle.main.bundleIdentifier ?? ProcessInfo.processInfo.processName
        return URL(fileURLWithPath: String(cString: directory)).appendingPathComponent("Library/Caches")
            .appendingPathComponent(name).appendingPathComponent("com.apple.e5rt.e5bundlecache").path
    }

    static func profile(_ kind: Profile, codeDirectory: String, temporary: String? = nil, visionHome: String? = nil) -> String {
        func quoted(_ path: String) -> String {
            "\"" + path.replacingOccurrences(of: "\\", with: "\\\\").replacingOccurrences(of: "\"", with: "\\\"") + "\""
        }
        var rules = """
        (version 1)
        (deny default)
        (allow file-read* (subpath "/System") (subpath "/usr/lib") (subpath "/usr/share") (subpath "/Library/Fonts")
          (subpath "/Library/Apple/System") (subpath "/private/var/db/timezone") (subpath "/private/var/db/dyld")
          (literal "/dev/urandom") (literal "/dev/random") (literal "/dev/null") (literal "/private/etc/localtime"))
        (allow file-read* (subpath \(quoted(codeDirectory))))
        (allow sysctl-read)
        (allow mach-lookup (global-name "com.apple.fonts") (global-name "com.apple.FontObjectsServer"))

        """
        // The helper's own empty temporary folder: Vision's CPU path checks
        // it's there and yours, then writes nothing. Readable and removable
        // only, so nothing can be left in it.
        if let temporary {
            rules += """
            (allow file-read* (literal \(quoted(temporary))) (literal \(quoted(temporary + "/"))))
            (allow file-write-unlink (literal \(quoted(temporary))))

            """
        }
        // The GPU as Apple's own profiles allow it (system.sb's
        // system-graphics): any accelerator's user clients, so Intel, AMD and
        // virtual GPUs work as well as Apple silicon's.
        let graphics = """
        (allow iokit-open-service (iokit-registry-entry-class "IOAccelerator" "IOSurfaceRoot"))
        (allow iokit-open-user-client (iokit-connection "IOAccelerator")
          (iokit-user-client-class "IOAccelerationUserClient" "IOSurfaceAcceleratorClient" "IOSurfaceRootUserClient" "IOSurfaceSendRight"))

        """
        if kind == .media {
            rules += graphics + """
            (allow iokit-open-user-client (iokit-user-client-class "IOSurfaceRootUserClient" "AGXDeviceUserClient"))
            (allow mach-lookup (xpc-service-name "com.apple.coremedia.videodecoder") (global-name "com.apple.coremedia.videodecoder"))

            """
        }
        if kind == .vision || kind == .visionCache {
            if let visionHome {
                rules += kind == .visionCache ? """
                (allow file-read* file-write* (subpath \(quoted(visionHome))))
                (allow file-issue-extension (subpath \(quoted(visionHome))))

                """ : """
                (allow file-read* (subpath \(quoted(visionHome))))

                """
            }
            rules += graphics + """
            (allow iokit-open-user-client (iokit-user-client-class "IOSurfaceRootUserClient" "AGXDeviceUserClient"
              "H1xANELoadBalancerDirectPathClient" "IOSurfaceAcceleratorClient"))
            (allow mach-lookup (global-name "com.apple.appleneuralengine") (global-name "com.apple.bsd.dirhelper")
              (global-name "com.apple.MTLCompilerService") (xpc-service-name "com.apple.MTLCompilerService"))
            (allow file-read* (regex #"^/private/var/folders/[^/]+/[^/]+/C/com\\.apple\\.metal/"))
            ; Metal (Vision's image crops, since macOS 27) checks the folders
            ; on the way to its per-app cache: their metadata, not contents.
            (allow file-read-metadata (literal "/var") (literal "/private") (literal "/private/var") (literal "/private/var/folders")
              (regex #"^/private/var/folders/[^/]+(/[^/]+(/C(/.*)?)?)?$"))

            """
        }
        return rules
    }

    @_silgen_name("sandbox_init")
    private static func sandbox_init(_ profile: UnsafePointer<CChar>, _ flags: UInt64,
                                     _ errorbuf: UnsafeMutablePointer<UnsafeMutablePointer<CChar>?>) -> Int32
    @_silgen_name("sandbox_free_error")
    private static func sandbox_free_error(_ errorbuf: UnsafeMutablePointer<CChar>)

    private static func lockDown(_ kind: Profile, limits: Limits) -> String? {
        func limit(_ resource: Int32, _ value: rlim_t) {
            var current = rlimit()
            getrlimit(resource, &current)
            var next = rlimit(rlim_cur: min(value, current.rlim_max), rlim_max: min(value, current.rlim_max))
            setrlimit(resource, &next)
        }
        signal(SIGXFSZ, SIG_IGN)
        limit(RLIMIT_CORE, 0)
        // No file can grow, except Vision's cache for the warm-up job.
        if kind != .visionCache { limit(RLIMIT_FSIZE, 0) }
        limit(RLIMIT_NOFILE, 256)
        limit(RLIMIT_CPU, rlim_t(limits.seconds.rounded(.up)) + 5)
        let code = (Bundle.main.executableURL ?? URL(fileURLWithPath: CommandLine.arguments[0])).resolvingSymlinksInPath().deletingLastPathComponent().path
        // An empty folder of the helper's own for TMPDIR, made before the
        // sandbox closes and removed as the helper answers.
        var base = [CChar](repeating: 0, count: Int(PATH_MAX))
        let root = confstr(_CS_DARWIN_USER_TEMP_DIR, &base, base.count) > 0 ? String(cString: base) : NSTemporaryDirectory()
        var template = Array((URL(fileURLWithPath: root).appendingPathComponent("lima-isolate.XXXXXX").path).utf8CString)
        if let made = mkdtemp(&template) {
            // The real path (/private/var/…): the sandbox matches that, and
            // Foundation's resolving drops the /private.
            var real = [CChar](repeating: 0, count: Int(PATH_MAX))
            let folder = realpath(made, &real) != nil ? String(cString: real) : String(cString: made)
            temporaryFolder = folder
            setenv("TMPDIR", folder + "/", 1)
        }
        // Vision's model cache, made now and matched by its real path.
        var visionHome: String?
        if kind == .vision || kind == .visionCache, let folder = visionCacheFolder {
            try? FileManager.default.createDirectory(atPath: folder, withIntermediateDirectories: true, attributes: [.posixPermissions: 0o700])
            var real = [CChar](repeating: 0, count: Int(PATH_MAX))
            if realpath(folder, &real) != nil { visionHome = String(cString: real) }
        }
        var error: UnsafeMutablePointer<CChar>?
        guard sandbox_init(profile(kind, codeDirectory: code, temporary: temporaryFolder, visionHome: visionHome), 0, &error) == 0 else {
            let message = error.map { String(cString: $0) } ?? "sandbox refused"
            if let error { sandbox_free_error(error) }
            return message
        }
        return nil
    }

    /// Stops the helper when it runs too long or uses too much memory, even
    /// if the parse never returns.
    private static func watchdog(_ limits: Limits) {
        let started = Date()
        let thread = Thread {
            while true {
                usleep(50_000)
                if Date().timeIntervalSince(started) > limits.seconds {
                    FileHandle.standardError.write(Data("lima-host isolate: out of time\n".utf8))
                    if let folder = temporaryFolder { rmdir(folder) }; _exit(exitTime)
                }
                if footprint() > limits.memoryBytes {
                    FileHandle.standardError.write(Data("lima-host isolate: out of memory\n".utf8))
                    if let folder = temporaryFolder { rmdir(folder) }; _exit(exitMemory)
                }
            }
        }
        thread.stackSize = 256 * 1024
        thread.start()
    }

    static func footprint(_ pid: pid_t = getpid()) -> UInt64 {
        var info = rusage_info_v4()
        let status = withUnsafeMutablePointer(to: &info) { pointer in
            pointer.withMemoryRebound(to: rusage_info_t?.self, capacity: 1) { proc_pid_rusage(pid, RUSAGE_INFO_V4, $0) }
        }
        return status == 0 ? info.ri_phys_footprint : 0
    }

    /// The helper's empty TMPDIR (see `lockDown`).
    nonisolated(unsafe) private static var temporaryFolder: String?

    private static func reply(_ object: [String: JSONValue]) -> Never {
        if let temporaryFolder { rmdir(temporaryFolder) }
        var data = (try? JSONEncoder().encode(JSONValue.object(object))) ?? Data(#"{"ok":false,"error":"unencodable"}"#.utf8)
        // One line, then out at once: frameworks' exit handlers (Vision's
        // engine, refused a file check by the sandbox) print to standard
        // output, which would spoil the answer.
        data.append(0x0A)
        FileHandle.standardOutput.write(data)
        _exit(0)
    }

    /// `lima-host isolate <job> [--path <file>] [--args <json>] [--seconds n] [--memory-mb n]`
    public static func main(_ arguments: [String]) -> Never {
        guard let name = arguments.first, let job = IsolatedJobs.job(name) else {
            reply(["ok": .bool(false), "error": .string("unknown job")])
        }
        var path: String?
        var args = JSONValue.object([:])
        var limits = Limits()
        var index = 1
        while index + 1 < arguments.count {
            let value = arguments[index + 1]
            switch arguments[index] {
            case "--path": path = value
            case "--args": args = (try? JSONDecoder().decode(JSONValue.self, from: Data(value.utf8))) ?? args
            case "--seconds": limits.seconds = min(600, max(1, Double(value) ?? limits.seconds))
            case "--memory-mb": limits.memoryBytes = UInt64(min(4096, max(64, Int(value) ?? 1500))) * 1_000_000
            default: break
            }
            index += 2
        }
        // The one file: a descriptor on standard input, or the path the
        // browser named, opened before the sandbox closes everything else.
        var descriptor: Int32 = STDIN_FILENO
        if let path {
            descriptor = open(path, O_RDONLY | O_CLOEXEC)
            guard descriptor >= 0 else { reply(["ok": .bool(false), "error": .string("Lima couldn't open that file.")]) }
        }
        watchdog(limits)
        if let failure = lockDown(job.profile, limits: limits) {
            FileHandle.standardError.write(Data("lima-host isolate: \(failure)\n".utf8))
            if let folder = temporaryFolder { rmdir(folder) }
            exit(exitSandbox)
        }
        // Everything from here on runs inside the sandbox.
        let input: Data
        if job.readsInput {
            var buffer = Data()
            let handle = FileHandle(fileDescriptor: descriptor, closeOnDealloc: false)
            while true {
                guard let chunk = try? handle.read(upToCount: 1 << 20), !chunk.isEmpty else { break }
                buffer.append(chunk)
                if buffer.count > limits.inputBytes { reply(["ok": .bool(false), "error": .string("This file is too large to open.")]) }
            }
            input = buffer
        } else { input = Data() }
        do {
            let result = try job.run(input, args)
            reply(["ok": .bool(true), "result": result])
        } catch {
            reply(["ok": .bool(false), "error": .string(String(describing: error))])
        }
    }
}

/// The runtime's side: runs a job in the helper and returns its result.
public enum Isolated {
    public enum Failure: Error, CustomStringConvertible, Equatable {
        case missingHelper, crashed(Int32), timedOut, outOfMemory, sandbox, failed(String), unreadable
        public var description: String {
            switch self {
            case .missingHelper: "Lima's file helper is missing. Reinstall Lima."
            case .crashed(let signal): "Lima stopped reading this file because its reader crashed (signal \(signal))."
            case .timedOut: "Lima stopped reading this file because it took too long."
            case .outOfMemory: "Lima stopped reading this file because it needed too much memory."
            case .sandbox: "Lima's file helper couldn't lock itself down, so it didn't read the file."
            case .failed(let message): message
            case .unreadable: "Lima's file helper gave an answer Lima couldn't read."
            }
        }
    }

    /// Where `lima-host` is: `LIMA_ISOLATION_HELPER`, this process when it
    /// is lima-host, or a lima-host beside this process or its test bundle.
    public static var helperURL: URL? {
        let fm = FileManager.default
        if let override = ProcessInfo.processInfo.environment["LIMA_ISOLATION_HELPER"], fm.isExecutableFile(atPath: override) {
            return URL(fileURLWithPath: override)
        }
        var candidates: [URL] = []
        if let main = Bundle.main.executableURL {
            if main.lastPathComponent == "lima-host" { return main }
            candidates.append(main.deletingLastPathComponent().appendingPathComponent("lima-host"))
        }
        // Tests: the .xctest bundle this code was linked into sits beside lima-host.
        let linked = Bundle(for: HelperToken.self).bundleURL
        if linked.pathExtension == "xctest" { candidates.append(linked.deletingLastPathComponent().appendingPathComponent("lima-host")) }
        return candidates.first { fm.isExecutableFile(atPath: $0.path) }
    }

    /// Runs `job` on bytes (passed through a pipe). A Vision job that fails
    /// before Vision's cache is filled for this macOS fills it and tries again.
    public static func run(_ job: String, data: Data, args: JSONValue = .object([:]),
                           limits: IsolatedWorker.Limits = .init()) async throws -> JSONValue {
        do {
            return try await runOnce(job, data: data, args: args, limits: limits)
        } catch let failure as Failure {
            guard case .failed = failure, IsolatedJobs.job(job)?.profile == .vision, await VisionCache.shared.warm() else { throw failure }
            return try await runOnce(job, data: data, args: args, limits: limits)
        }
    }

    private static func runOnce(_ job: String, data: Data, args: JSONValue, limits: IsolatedWorker.Limits) async throws -> JSONValue {
        let pipe = Pipe()
        let writer = pipe.fileHandleForWriting
        // Blocking writes stay off Swift's shared task threads.
        DispatchQueue.global(qos: .utility).async {
            try? writer.write(contentsOf: data)
            try? writer.close()
        }
        return try await run(job, input: pipe.fileHandleForReading, args: args, limits: limits)
    }

    /// Runs `job` on the file at `url`, handing the helper only its descriptor.
    public static func run(_ job: String, file url: URL, args: JSONValue = .object([:]),
                           limits: IsolatedWorker.Limits = .init()) async throws -> JSONValue {
        let descriptor = open(url.path, O_RDONLY | O_CLOEXEC)
        guard descriptor >= 0 else { throw Failure.failed("Lima couldn't open that file.") }
        let handle = FileHandle(fileDescriptor: descriptor, closeOnDealloc: true)
        return try await run(job, input: handle, args: args, limits: limits)
    }

    /// Once per process: removes empty temporary folders that helpers which
    /// crashed or were stopped couldn't remove themselves.
    private static let tidied: Void = {
        var base = [CChar](repeating: 0, count: Int(PATH_MAX))
        guard confstr(_CS_DARWIN_USER_TEMP_DIR, &base, base.count) > 0 else { return }
        let root = URL(fileURLWithPath: String(cString: base))
        let old = Date().addingTimeInterval(-600)
        for name in (try? FileManager.default.contentsOfDirectory(atPath: root.path)) ?? [] where name.hasPrefix("lima-isolate.") {
            let folder = root.appendingPathComponent(name)
            if let made = (try? FileManager.default.attributesOfItem(atPath: folder.path))?[.creationDate] as? Date, made < old {
                rmdir(folder.path) // only ever empty; rmdir leaves anything else
            }
        }
    }()

    public static func run(_ job: String, input: FileHandle, args: JSONValue, limits: IsolatedWorker.Limits) async throws -> JSONValue {
        guard let helper = helperURL else { throw Failure.missingHelper }
        _ = tidied
        let process = Process()
        process.executableURL = helper
        let argsText = String(decoding: (try? JSONEncoder().encode(args)) ?? Data("{}".utf8), as: UTF8.self)
        process.arguments = ["isolate", job, "--args", argsText, "--seconds", String(Int(limits.seconds.rounded(.up))),
                             "--memory-mb", String(limits.memoryBytes / 1_000_000)]
        process.environment = ["PATH": "/usr/bin:/bin", "TMPDIR": "/private/var/empty"]
        process.standardInput = input
        let output = Pipe()
        process.standardOutput = output
        process.standardError = FileHandle.nullDevice
        let finished = AsyncStream<Void>.makeStream()
        process.terminationHandler = { _ in finished.continuation.yield(); finished.continuation.finish() }
        try process.run()
        try? input.close()
        // Read the answer while it runs (a full pipe would block the helper).
        // Read on a dispatch thread: a blocking read inside a Task would hold
        // one of Swift's few shared threads for as long as the helper runs.
        let reading = AsyncStream<Data>.makeStream()
        DispatchQueue.global(qos: .utility).async {
            var data = Data()
            while let chunk = try? output.fileHandleForReading.read(upToCount: 1 << 20), !chunk.isEmpty {
                data.append(chunk)
                if data.count > 400_000_000 { break }
            }
            reading.continuation.yield(data)
            reading.continuation.finish()
        }
        // The helper stops itself; this is the backstop if it can't.
        let pid = process.processIdentifier
        let killer = Task.detached { () -> Failure? in
            let deadline = Date().addingTimeInterval(limits.seconds + 5)
            while Date() < deadline {
                try? await Task.sleep(nanoseconds: 100_000_000)
                if Task.isCancelled { return nil }
                if IsolatedWorker.footprint(pid) > limits.memoryBytes + 200_000_000 { kill(pid, SIGKILL); return .outOfMemory }
            }
            kill(pid, SIGKILL)
            return .timedOut
        }
        for await _ in finished.stream {}
        killer.cancel()
        let killed = await killer.value
        var data = Data()
        for await read in reading.stream { data = read }
        if process.terminationReason == .uncaughtSignal {
            if let killed { throw killed }
            throw Failure.crashed(process.terminationStatus)
        }
        switch process.terminationStatus {
        case 0: break
        case IsolatedWorker.exitMemory: throw Failure.outOfMemory
        case IsolatedWorker.exitTime: throw Failure.timedOut
        case IsolatedWorker.exitSandbox: throw Failure.sandbox
        default: throw Failure.crashed(process.terminationStatus)
        }
        // The answer is the first line; anything after it isn't the helper's.
        let answer = data.firstIndex(of: 0x0A).map { data[..<$0] } ?? data[...]
        guard let reply = try? JSONDecoder().decode(JSONValue.self, from: Data(answer)), case .object(let object) = reply else { throw Failure.unreadable }
        if case .bool(true) = object["ok"] { return object["result"] ?? .null }
        throw Failure.failed(object["error"]?.stringValue ?? "Lima couldn't read this file.")
    }
}

private final class HelperToken {}

/// Vision's model cache for the helper (see `IsolatedWorker.visionCacheFolder`).
/// Filled once per macOS version by "vision.warm", which recognizes a
/// picture of its own and never sees a file: about a minute on an M1 the
/// first time, then every Vision job reads the cache in a fraction of a second.
actor VisionCache {
    static let shared = VisionCache()

    /// Where the runtime notes the macOS it filled the cache for: `~/Library/Caches/Lima/vision`.
    nonisolated static let home: URL? = {
        guard let caches = FileManager.default.urls(for: .cachesDirectory, in: .userDomainMask).first else { return nil }
        let folder = caches.appendingPathComponent("Lima/vision", isDirectory: true)
        try? FileManager.default.createDirectory(at: folder, withIntermediateDirectories: true, attributes: [.posixPermissions: 0o700])
        return FileManager.default.fileExists(atPath: folder.path) ? folder.resolvingSymlinksInPath() : nil
    }()

    private var warming: Task<Bool, Never>?

    /// Fills the cache unless it was filled for this macOS; true when it did now.
    func warm() async -> Bool {
        if let warming { return await warming.value }
        guard let home = Self.home else { return false }
        let marker = home.appendingPathComponent("warmed")
        let system = ProcessInfo.processInfo.operatingSystemVersionString
        if (try? String(contentsOf: marker, encoding: .utf8)) == system { return false }
        let task = Task<Bool, Never> {
            guard (try? await Isolated.run("vision.warm", data: Data(), limits: .init(seconds: 600, memoryBytes: 3_000_000_000))) != nil else { return false }
            try? Data(system.utf8).write(to: marker, options: .atomic)
            return true
        }
        warming = task
        let warmed = await task.value
        warming = nil
        return warmed
    }
}

extension Isolated.Failure {
    var bridge: BridgeError { BridgeError(.badRequest, description) }
}
