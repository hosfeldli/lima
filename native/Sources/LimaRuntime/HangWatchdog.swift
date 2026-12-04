import Darwin
import Foundation
import LimaProtocol

/// A local hang watchdog. While a Lima window is connected, the runtime pings
/// the browser every 2 seconds; the browser answers from its main thread. If
/// 10 seconds pass without an answer, the runtime saves a hang report on
/// this Mac: versions, how long, what the browser process was doing (CPU,
/// memory, threads), how often windows reconnected (a restart loop), and the
/// last things Lima did. When the browser answers again it adds what it can
/// see from inside: the Lima work that was running, with its JavaScript
/// stack, and the main thread's sampled stack if freeze sampling is on.
///
/// Reports live in ~/Library/Logs/Lima/Hangs, are listed in Settings → Help,
/// and are never uploaded. They hold method and command names, never page
/// addresses, titles or contents.
final class HangWatchdog: @unchecked Sendable {
    let interval: TimeInterval
    let threshold: TimeInterval
    static let keep = 10

    struct Breadcrumb: Codable, Sendable, Equatable {
        var at: Date
        var kind: String
        var name: String
    }

    private final class Watch {
        let client: ClientConnection
        var lastAnswer = Date()
        var report: String?
        var sequence = 0
        /// The browser process, to tell a crash from a relay restart.
        let browser: Int32?
        init(client: ClientConnection) {
            self.client = client
            browser = client.peerPID.flatMap(HangWatchdog.parentPID)
        }
    }

    private let lock = NSLock()
    private var watches: [UUID: Watch] = [:]
    private var breadcrumbs: [Breadcrumb] = []
    private var connects: [Date] = []
    private var timer: DispatchSourceTimer?
    private var lastTick = Date()
    let folder: URL
    /// Called with each ping; the runtime sends it to that browser.
    var send: (@Sendable (ClientConnection, JSONValue) -> Void)?
    /// The last 30 minutes of what Lima did, flushed into each report.
    var journal: OperationsJournal?

    /// Every 2 seconds; a report after 10 without an answer (LIMA_HANG_SECONDS for tests).
    init(folder: URL = Support.logs.appendingPathComponent("Hangs", isDirectory: true), interval: TimeInterval = 2,
         threshold: TimeInterval = ProcessInfo.processInfo.environment["LIMA_HANG_SECONDS"].flatMap(Double.init) ?? 10) {
        self.interval = interval
        self.threshold = threshold
        self.folder = folder
    }

    // MARK: Watching

    func watch(_ client: ClientConnection) {
        lock.withLock {
            watches[client.id] = Watch(client: client)
            let now = Date()
            connects = connects.filter { now.timeIntervalSince($0) < 600 } + [now]
            if timer == nil {
                let source = DispatchSource.makeTimerSource(queue: .global(qos: .utility))
                source.schedule(deadline: .now() + interval, repeating: interval, leeway: .milliseconds(200))
                source.setEventHandler { [weak self] in self?.tick() }
                source.resume()
                timer = source
                lastTick = now
            }
        }
    }

    func unwatch(_ client: ClientConnection) {
        let watch = lock.withLock { () -> Watch? in
            let watch = watches.removeValue(forKey: client.id)
            // Nothing to watch: no timer runs (the runtime never polls in the background).
            if watches.isEmpty { timer?.cancel(); timer = nil }
            return watch
        }
        // The browser went away without saying it was quitting. If its
        // process is gone a moment later, Lima ended unexpectedly: the last
        // 30 minutes of what it did go into a report (nothing else is kept).
        guard let watch, let journal, !journal.saidClosing(client.id), let browser = watch.browser else { return }
        DispatchQueue.global(qos: .utility).asyncAfter(deadline: .now() + 1.5) { [weak self] in
            guard let self, kill(browser, 0) != 0 else { return }
            _ = self.saveEnded()
        }
    }

    /// A report for a browser that ended without quitting (a crash).
    @discardableResult
    func saveEnded() -> String? {
        let id = "hang-\(DateFormatter.snapshotStamp.string(from: Date()))"
        let crumbs = lock.withLock { breadcrumbs }
        let report: [String: JSONValue] = [
            "id": .string(id),
            "createdAt": .string(ISO8601DateFormatter().string(from: Date())),
            "state": .string("ended"),
            "lima": .string(limaRuntimeVersion),
            "build": .string(RuntimeBuild.id),
            "macOS": .string(ProcessInfo.processInfo.operatingSystemVersionString),
            "mac": .string(Self.model()),
            "lastActions": Self.encode(crumbs.suffix(30)),
            "operations": journal?.encoded() ?? .array([]),
        ]
        do {
            try FileManager.default.createDirectory(at: folder, withIntermediateDirectories: true, attributes: [.posixPermissions: 0o700])
            try write(id, report)
            prune()
            Support.record("crash: the browser ended without quitting; saved \(id)")
            return id
        } catch {
            return nil
        }
    }

    /// The browser answered a ping. Returns the report it should add to, if
    /// this answer ends a hang.
    func answered(_ client: ClientConnection) -> String? {
        lock.withLock {
            guard let watch = watches[client.id] else { return nil }
            let hung = Date().timeIntervalSince(watch.lastAnswer)
            watch.lastAnswer = Date()
            guard let id = watch.report else { return nil }
            watch.report = nil
            // What arrived once the browser could send again (a command
            // started just before the freeze) belongs in the report too.
            let actions = Self.encode(breadcrumbs.suffix(30))
            let operations = journal?.encoded()
            update(id) {
                $0["recoveredAfter"] = .number((hung * 10).rounded() / 10)
                $0["state"] = .string("recovered")
                $0["lastActions"] = actions
                if let operations { $0["operations"] = operations }
            }
            return id
        }
    }

    func note(_ kind: String, _ name: String) {
        let crumb = Breadcrumb(at: Date(), kind: String(kind.prefix(24)), name: String(name.prefix(80)))
        lock.withLock {
            breadcrumbs.append(crumb)
            if breadcrumbs.count > 40 { breadcrumbs.removeFirst(breadcrumbs.count - 40) }
        }
    }

    private func tick() {
        let now = Date()
        var due: [(ClientConnection, Int)] = []
        var hung: [Watch] = []
        lock.withLock {
            // The Mac slept (or the runtime was paused): nobody was there to
            // answer, so the wait starts over instead of reading as a hang.
            if now.timeIntervalSince(lastTick) > max(interval * 3, threshold) {
                for watch in watches.values { watch.lastAnswer = now }
            }
            lastTick = now
            for watch in watches.values {
                watch.sequence += 1
                due.append((watch.client, watch.sequence))
                if watch.report == nil, now.timeIntervalSince(watch.lastAnswer) >= threshold { hung.append(watch) }
            }
        }
        for (client, sequence) in due {
            send?(client, .object(["seq": .number(Double(sequence)), "at": .number(now.timeIntervalSince1970 * 1000)]))
        }
        for watch in hung {
            let id = save(for: watch.client, since: watch.lastAnswer)
            lock.withLock { watch.report = id }
        }
    }

    // MARK: Reports

    private func save(for client: ClientConnection, since: Date) -> String? {
        let id = "hang-\(DateFormatter.snapshotStamp.string(from: Date()))"
        let browser = client.peerPID.flatMap(Self.parentPID)
        let (crumbs, reconnects) = lock.withLock { (breadcrumbs, connects.count) }
        var report: [String: JSONValue] = [
            "id": .string(id),
            "createdAt": .string(ISO8601DateFormatter().string(from: Date())),
            "state": .string("frozen"),
            "unansweredFor": .number((Date().timeIntervalSince(since) * 10).rounded() / 10),
            "lima": .string(limaRuntimeVersion),
            "build": .string(RuntimeBuild.id),
            "macOS": .string(ProcessInfo.processInfo.operatingSystemVersionString),
            "mac": .string(Self.model()),
            "windowsConnectedLast10Minutes": .number(Double(reconnects)),
            "lastActions": Self.encode(crumbs.suffix(30)),
        ]
        journal?.add("freeze", "the browser didn't answer for \(Int(threshold)) s")
        if let operations = journal?.encoded() { report["operations"] = operations }
        if let browser { report["browserProcess"] = Self.processSnapshot(browser) }
        do {
            try FileManager.default.createDirectory(at: folder, withIntermediateDirectories: true, attributes: [.posixPermissions: 0o700])
            try write(id, report)
            prune()
            Support.record("hang: the browser didn't answer for \(Int(threshold)) s; saved \(id)")
            return id
        } catch {
            return nil
        }
    }

    private func url(_ id: String) -> URL? {
        guard id.range(of: #"^hang-[0-9T-]+$"#, options: .regularExpression) != nil else { return nil }
        return folder.appendingPathComponent(id + ".json")
    }

    private func write(_ id: String, _ report: [String: JSONValue]) throws {
        guard let url = url(id) else { throw BridgeError(.badRequest, "Not a hang report.") }
        let encoder = JSONEncoder()
        encoder.outputFormatting = [.prettyPrinted, .sortedKeys]
        try encoder.encode(JSONValue.object(report)).write(to: url, options: .atomic)
        chmod(url.path, 0o600)
    }

    static func encode(_ crumbs: ArraySlice<Breadcrumb>) -> JSONValue {
        .array(crumbs.map { crumb in
            .object(["at": .string(ISO8601DateFormatter().string(from: crumb.at)), "kind": .string(crumb.kind), "name": .string(crumb.name)])
        })
    }

    func read(_ id: String) -> [String: JSONValue]? {
        guard let url = url(id), let data = try? Data(contentsOf: url) else { return nil }
        return (try? JSONDecoder().decode(JSONValue.self, from: data))?.objectValue
    }

    func update(_ id: String, _ change: (inout [String: JSONValue]) -> Void) {
        guard var report = read(id) else { return }
        change(&report)
        try? write(id, report)
    }

    func list() -> [[String: JSONValue]] {
        let names = (try? FileManager.default.contentsOfDirectory(atPath: folder.path)) ?? []
        return names.filter { $0.hasPrefix("hang-") && $0.hasSuffix(".json") }.sorted(by: >)
            .compactMap { read(String($0.dropLast(5))) }
    }

    func delete(_ id: String?) {
        if let id { if let url = url(id) { try? FileManager.default.removeItem(at: url) }; return }
        for report in list() { if let id = report["id"]?.stringValue, let url = url(id) { try? FileManager.default.removeItem(at: url) } }
    }

    private func prune() {
        for report in list().dropFirst(Self.keep) {
            if let id = report["id"]?.stringValue, let url = url(id) { try? FileManager.default.removeItem(at: url) }
        }
    }

    // MARK: The browser process

    static func model() -> String {
        var model = [CChar](repeating: 0, count: 256)
        var size = model.count
        sysctlbyname("hw.model", &model, &size, nil, 0)
        return String(cString: model)
    }

    /// The relay lima-host's parent: the browser.
    static func parentPID(_ pid: Int32) -> Int32? {
        var info = proc_bsdinfo()
        let size = proc_pidinfo(pid, PROC_PIDTBSDINFO, 0, &info, Int32(MemoryLayout<proc_bsdinfo>.size))
        guard size == Int32(MemoryLayout<proc_bsdinfo>.size), info.pbi_ppid > 1 else { return nil }
        return Int32(info.pbi_ppid)
    }

    /// CPU use over one second, memory and threads. A frozen main thread
    /// spinning shows near 100 %; one waiting on something shows near 0 %.
    static func processSnapshot(_ pid: Int32) -> JSONValue {
        func task() -> proc_taskinfo? {
            var info = proc_taskinfo()
            let size = proc_pidinfo(pid, PROC_PIDTASKINFO, 0, &info, Int32(MemoryLayout<proc_taskinfo>.size))
            return size == Int32(MemoryLayout<proc_taskinfo>.size) ? info : nil
        }
        guard let first = task() else { return .object(["running": .bool(kill(pid, 0) == 0)]) }
        Thread.sleep(forTimeInterval: 1)
        guard let second = task() else { return .object(["running": .bool(false)]) }
        var timebase = mach_timebase_info_data_t()
        mach_timebase_info(&timebase)
        let ticks = Double((second.pti_total_user + second.pti_total_system) &- (first.pti_total_user + first.pti_total_system))
        let nanoseconds = ticks * Double(timebase.numer) / Double(max(timebase.denom, 1))
        return .object([
            "running": .bool(true),
            "cpuPercent": .number((nanoseconds / 1e7).rounded()),
            "memoryMB": .number((Double(second.pti_resident_size) / 1_048_576).rounded()),
            "threads": .number(Double(second.pti_threadnum)),
        ])
    }
}

extension Runtime {
    func registerHangWatchdog() {
        hangWatch.journal = journal
        hangWatch.send = { client, data in
            guard let payload = try? JSONEncoder().encode(BridgeEvent(event: "host.ping", data: data)) else { return }
            client.send(payload)
        }
        // The browser's answer to a ping, from its main thread.
        register("diagnostics.pong") { [unowned self] _, context in
            try Runtime.requireLocalSettings(context)
            guard let client = context.client else { return .null }
            return .object(["report": hangWatch.answered(client).map(JSONValue.string) ?? .null])
        }
        // Something Lima did (a command, a shortcut), by name only.
        register("diagnostics.breadcrumb") { [unowned self] params, context in
            try Runtime.requireLocalSettings(context)
            hangWatch.note(params.optionalString("kind") ?? "action", try params.string("name"))
            return .null
        }
        // What the browser saw from inside, once it answers again.
        register("diagnostics.hangDetails") { [unowned self] params, context in
            try Runtime.requireLocalSettings(context)
            let id = try params.string("id")
            guard let details = params?["details"], (try? JSONEncoder().encode(details))?.count ?? .max <= 200_000 else {
                throw BridgeError(.badRequest, "Those details are too large.")
            }
            hangWatch.update(id) { $0["browser"] = details }
            return .null
        }
        // Settings → Help.
        register("diagnostics.hangs") { [unowned self] _, context in
            try Runtime.requireLocalSettings(context)
            return .array(hangWatch.list().map(JSONValue.object))
        }
        register("diagnostics.deleteHangs") { [unowned self] params, context in
            try Runtime.requireLocalSettings(context)
            hangWatch.delete(params.optionalString("id"))
            return .array(hangWatch.list().map(JSONValue.object))
        }
    }
}
