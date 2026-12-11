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
    /// macOS's libraries and fonts; `vision` adds the GPU and Neural Engine
    /// that macOS text recognition needs; `media` adds the GPU and macOS's
    /// own sandboxed video decoder, which HEIC pictures need (still no
    /// network or user files).
    public enum Profile: String, Sendable { case strict, vision, media }

    static func profile(_ kind: Profile, codeDirectory: String) -> String {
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
        if kind == .media {
            rules += """
            (allow iokit-open-user-client (iokit-user-client-class "IOSurfaceRootUserClient" "AGXDeviceUserClient"))
            (allow mach-lookup (xpc-service-name "com.apple.coremedia.videodecoder") (global-name "com.apple.coremedia.videodecoder"))

            """
        }
        if kind == .vision {
            rules += """
            (allow iokit-open-user-client (iokit-user-client-class "IOSurfaceRootUserClient" "AGXDeviceUserClient"
              "H1xANELoadBalancerDirectPathClient" "IOSurfaceAcceleratorClient"))
            (allow mach-lookup (global-name "com.apple.appleneuralengine") (global-name "com.apple.bsd.dirhelper")
              (global-name "com.apple.MTLCompilerService") (xpc-service-name "com.apple.MTLCompilerService"))
            (allow file-read* (regex #"^/private/var/folders/[^/]+/[^/]+/C/com\\.apple\\.metal/"))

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
        limit(RLIMIT_FSIZE, 0)
        limit(RLIMIT_NOFILE, 256)
        limit(RLIMIT_CPU, rlim_t(limits.seconds.rounded(.up)) + 5)
        let code = (Bundle.main.executableURL ?? URL(fileURLWithPath: CommandLine.arguments[0])).resolvingSymlinksInPath().deletingLastPathComponent().path
        var error: UnsafeMutablePointer<CChar>?
        guard sandbox_init(profile(kind, codeDirectory: code), 0, &error) == 0 else {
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
                    _exit(exitTime)
                }
                if footprint() > limits.memoryBytes {
                    FileHandle.standardError.write(Data("lima-host isolate: out of memory\n".utf8))
                    _exit(exitMemory)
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

    private static func reply(_ object: [String: JSONValue]) -> Never {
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
            case "--seconds": limits.seconds = min(120, max(1, Double(value) ?? limits.seconds))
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

    /// Runs `job` on bytes (passed through a pipe).
    public static func run(_ job: String, data: Data, args: JSONValue = .object([:]),
                           limits: IsolatedWorker.Limits = .init()) async throws -> JSONValue {
        let pipe = Pipe()
        let writer = pipe.fileHandleForWriting
        Task.detached {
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

    public static func run(_ job: String, input: FileHandle, args: JSONValue, limits: IsolatedWorker.Limits) async throws -> JSONValue {
        guard let helper = helperURL else { throw Failure.missingHelper }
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
        let reader = Task.detached { () -> Data in
            var data = Data()
            while let chunk = try? output.fileHandleForReading.read(upToCount: 1 << 20), !chunk.isEmpty {
                data.append(chunk)
                if data.count > 400_000_000 { break }
            }
            return data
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
        let data = await reader.value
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

extension Isolated.Failure {
    var bridge: BridgeError { BridgeError(.badRequest, description) }
}
