import CryptoKit
import Foundation
import LimaProtocol
import LimaStorage

// Round 8 reliability, the runtime's half:
// - signed files beside the update feed (the remote switch, known site
//   fixes, the rollout), verified with the update key pinned in Lima.app and
//   fetched only with update checks (`SignedFeedFiles`);
// - the rollout's state, and builds that must not be installed again
//   (`RolloutState`, `BlockedBuilds`);
// - putting the previous version back when an update fails to start or
//   keeps freezing (`AutoRollback`);
// - snapshots of the store, folders and session before every update or data
//   migration, the last three kept (`SafetySnapshots`);
// - sharing which site fix worked, with permission (`SiteFixShare`);
// - crashed threads' frames in crash notes, for symbolication (`CrashFrames`).

// MARK: Signed files beside the feed

/// `stable/<name>` and `stable/<name>.sig` (Ed25519 over the exact bytes),
/// written by `release.sh switch | rollout | site-fixes`.
enum SignedFeedFile: String, CaseIterable, Sendable {
    case switches = "switches.json"
    case siteFixes = "site-fixes.json"
    case rollout = "rollout.json"
}

enum SignedFeedFiles {
    static let maximumBytes = 256 * 1024

    /// The JSON object if `signature` is the pinned key's over `data` and it
    /// is one of these files: schemaVersion 1 and an integer serial.
    static func verify(_ data: Data, signature: Data, key: Curve25519.Signing.PublicKey) -> [String: JSONValue]? {
        guard data.count <= maximumBytes else { return nil }
        let decoded = Data(base64Encoded: String(decoding: signature, as: UTF8.self).trimmingCharacters(in: .whitespacesAndNewlines)) ?? Data()
        guard key.isValidSignature(decoded, for: data),
              let object = (try? JSONDecoder().decode(JSONValue.self, from: data))?.objectValue,
              object["schemaVersion"]?.doubleValue == 1, let serial = object["serial"]?.doubleValue, serial == serial.rounded(), serial >= 0
        else { return nil }
        return object
    }

    static func folder(_ updates: URL) -> URL { updates.appendingPathComponent("signed", isDirectory: true) }

    /// The kept copy, verified again as it's read (a file changed on disk is ignored).
    static func cached(_ file: SignedFeedFile, in updates: URL, key: Curve25519.Signing.PublicKey) -> [String: JSONValue]? {
        let base = folder(updates).appendingPathComponent(file.rawValue)
        guard let data = try? Data(contentsOf: base), let signature = try? Data(contentsOf: base.appendingPathExtension("sig")) else { return nil }
        return verify(data, signature: signature, key: key)
    }

    /// Keeps a verified file unless the one kept has a higher serial (an
    /// older file replayed can't undo a newer switch). True if kept.
    @discardableResult
    static func accept(_ data: Data, signature: Data, as file: SignedFeedFile, in updates: URL, key: Curve25519.Signing.PublicKey) -> Bool {
        guard let object = verify(data, signature: signature, key: key) else { return false }
        if let current = cached(file, in: updates, key: key),
           (current["serial"]?.doubleValue ?? 0) > (object["serial"]?.doubleValue ?? 0) { return false }
        let base = folder(updates).appendingPathComponent(file.rawValue)
        do {
            try FileManager.default.createDirectory(at: folder(updates), withIntermediateDirectories: true, attributes: [.posixPermissions: 0o700])
            try data.write(to: base, options: .atomic)
            try signature.write(to: base.appendingPathExtension("sig"), options: .atomic)
            return true
        } catch { return false }
    }

    /// Fetches each file beside the feed. A missing file, a network error or
    /// a bad signature leaves what's kept; nothing is retried.
    static func refresh(feedURL: URL, updates: URL, key: Curve25519.Signing.PublicKey, session: URLSession) async {
        let base = feedURL.deletingLastPathComponent()
        for file in SignedFeedFile.allCases {
            let url = base.appendingPathComponent(file.rawValue)
            guard let (data, response) = try? await session.data(from: url), (response as? HTTPURLResponse)?.statusCode == 200,
                  let (signature, signed) = try? await session.data(from: url.appendingPathExtension("sig")),
                  (signed as? HTTPURLResponse)?.statusCode == 200 else { continue }
            if !accept(data, signature: signature, as: file, in: updates, key: key) {
                Support.record("update: ignored \(file.rawValue) (signature, format or an older serial)")
            }
        }
    }
}

/// The rollout of one build, from the signed rollout.json the rollout guard
/// (`.github/workflows/rollout-guard.yml`) widens or pauses.
struct RolloutState: Sendable, Equatable {
    var build: Int
    var percent: Double
    var paused: Bool

    init(build: Int, percent: Double, paused: Bool) {
        self.build = build
        self.percent = min(100, max(0, percent))
        self.paused = paused
    }

    init?(_ object: [String: JSONValue]?) {
        guard let object, let build = object["build"]?.doubleValue, let percent = object["percent"]?.doubleValue else { return nil }
        self.init(build: Int(build), percent: percent, paused: object["paused"]?.boolValue == true)
    }
}

/// Builds that failed here and went back (AutoRollback): never installed again.
enum BlockedBuilds {
    static func file(_ updates: URL) -> URL { updates.appendingPathComponent("blocked-builds.json") }

    static func list(_ updates: URL) -> [Int] {
        (try? JSONDecoder().decode([Int].self, from: Data(contentsOf: file(updates)))) ?? []
    }

    static func contains(_ build: Int, in updates: URL) -> Bool { list(updates).contains(build) }

    static func add(_ build: Int, in updates: URL) {
        let all = Array(Set(list(updates) + [build])).sorted().suffix(20)
        try? FileManager.default.createDirectory(at: updates, withIntermediateDirectories: true)
        try? JSONEncoder().encode(Array(all)).write(to: file(updates), options: .atomic)
    }
}

// MARK: Putting the previous version back

enum AutoRollback {
    /// Launches in a row that failed to start (LimaSafeStart counts them).
    static let failedStarts = 2
    /// Freezes or crashes since the update.
    static let freezes = 3
    /// Only this soon after the update installed.
    static let window: TimeInterval = 3 * 86_400

    /// Why this build should go back, or nil. Only a build an update
    /// installed here, recently, with an older copy kept to go back to.
    static func reason(failures: Int, freezes: Int, lastInstall: [String: JSONValue]?, currentBuild: Int,
                       previousBuild: Int?, now: Date = Date()) -> String? {
        guard let lastInstall, lastInstall["kind"]?.stringValue == "update", lastInstall["ok"]?.boolValue == true,
              Int(lastInstall["build"]?.doubleValue ?? 0) == currentBuild,
              let at = lastInstall["at"]?.doubleValue, now.timeIntervalSince1970 * 1000 - at < window * 1000,
              let previousBuild, previousBuild < currentBuild else { return nil }
        if failures >= failedStarts { return "start" }
        if freezes >= Self.freezes { return "freezes" }
        return nil
    }

    /// Freeze and crash reports saved since `since` (ms).
    static func freezes(in reports: [[String: JSONValue]], since: Double) -> Int {
        let parse = ISO8601DateFormatter()
        return reports.filter { report in
            guard let text = report["createdAt"]?.stringValue, let date = parse.date(from: text) else { return false }
            return date.timeIntervalSince1970 * 1000 >= since && ["frozen", "recovered", "ended"].contains(report["state"]?.stringValue ?? "")
        }.count
    }
}

// MARK: Snapshots before updates and migrations

enum SafetySnapshots {
    static let keep = 3
    /// The browser's files that hold Zen's tabs, folders, Spaces and containers.
    static let sessionFiles = ["sessionstore.jsonlz4", "zen-sessions.jsonlz4", "sessionstore-backups/recovery.jsonlz4",
                               "sessionstore-backups/recovery.baklz4", "sessionstore-backups/previous.jsonlz4", "containers.json"]

    struct Entry: Codable, Sendable, Equatable {
        var id: String
        var reason: String
        var label: String
        var createdAt: Double
        var version: String
        var sessionFiles: Int
    }

    static func folder(_ data: URL) -> URL { data.appendingPathComponent("safety", isDirectory: true) }
    static func isID(_ id: String) -> Bool { id.range(of: #"^[0-9T-]+-(update|migration|manual)(-[0-9]+)?$"#, options: .regularExpression) != nil }

    /// A full copy of the store, and the session files from `profile` if given.
    @discardableResult
    static func take(store: EncryptedStore, data: URL, reason: String, label: String, profile: URL? = nil, now: Date = Date()) async throws -> Entry {
        let fm = FileManager.default
        let root = folder(data)
        try fm.createDirectory(at: root, withIntermediateDirectories: true, attributes: [.posixPermissions: 0o700])
        var id = "\(DateFormatter.snapshotStamp.string(from: now))-\(reason)", n = 2
        while fm.fileExists(atPath: root.appendingPathComponent(id).path) { id = "\(DateFormatter.snapshotStamp.string(from: now))-\(reason)-\(n)"; n += 1 }
        let partial = root.appendingPathComponent(".partial-\(id)", isDirectory: true)
        try? fm.removeItem(at: partial)
        try fm.createDirectory(at: partial.appendingPathComponent("store"), withIntermediateDirectories: true, attributes: [.posixPermissions: 0o700])
        do {
            try await store.snapshot(to: partial.appendingPathComponent("store/" + SnapshotChain.fullDatabase))
            let blobs = await store.attachmentDirectory
            if fm.fileExists(atPath: blobs.path) { try fm.copyItem(at: blobs, to: partial.appendingPathComponent("store/blobs")) }
            let copied = profile.map { copySession(from: $0, to: partial.appendingPathComponent("profile")) } ?? 0
            let entry = Entry(id: id, reason: reason, label: label, createdAt: (now.timeIntervalSince1970 * 1000).rounded(),
                              version: limaRuntimeVersion, sessionFiles: copied)
            try JSONEncoder().encode(entry).write(to: partial.appendingPathComponent("info.json"))
            try fm.moveItem(at: partial, to: root.appendingPathComponent(id))
            prune(data)
            Support.record("snapshot: took \(id) (\(label))")
            return entry
        } catch {
            try? fm.removeItem(at: partial)
            throw error
        }
    }

    /// Copies the session files that exist; returns how many.
    @discardableResult
    static func copySession(from profile: URL, to target: URL) -> Int {
        let fm = FileManager.default
        var copied = 0
        for name in sessionFiles {
            let source = profile.appendingPathComponent(name)
            guard fm.fileExists(atPath: source.path) else { continue }
            let destination = target.appendingPathComponent(name)
            try? fm.createDirectory(at: destination.deletingLastPathComponent(), withIntermediateDirectories: true, attributes: [.posixPermissions: 0o700])
            try? fm.removeItem(at: destination)
            if (try? fm.copyItem(at: source, to: destination)) != nil { copied += 1 }
        }
        return copied
    }

    /// The session as it is now, into an existing snapshot (an update's,
    /// taken when it downloaded, refreshed as it installs).
    static func refreshSession(_ id: String, data: URL, profile: URL) {
        guard isID(id), var entry = read(folder(data).appendingPathComponent(id)) else { return }
        entry.sessionFiles = copySession(from: profile, to: folder(data).appendingPathComponent(id + "/profile"))
        try? JSONEncoder().encode(entry).write(to: folder(data).appendingPathComponent(id + "/info.json"))
    }

    static func read(_ folder: URL) -> Entry? {
        (try? Data(contentsOf: folder.appendingPathComponent("info.json"))).flatMap { try? JSONDecoder().decode(Entry.self, from: $0) }
    }

    /// Newest first.
    static func list(_ data: URL) -> [Entry] {
        let items = (try? FileManager.default.contentsOfDirectory(at: folder(data), includingPropertiesForKeys: nil)) ?? []
        return items.filter { isID($0.lastPathComponent) }.compactMap(read).sorted { $0.createdAt > $1.createdAt }
    }

    static func prune(_ data: URL) {
        for old in list(data).dropFirst(keep) { try? FileManager.default.removeItem(at: folder(data).appendingPathComponent(old.id)) }
        // Leftovers from a snapshot cut short.
        for item in (try? FileManager.default.contentsOfDirectory(at: folder(data), includingPropertiesForKeys: nil)) ?? []
            where item.lastPathComponent.hasPrefix(".partial-") {
            try? FileManager.default.removeItem(at: item)
        }
    }

    /// Asks for the snapshot's store to replace the current one at the next
    /// start (Snapshots.applyPendingRestore). Returns its session folder, for
    /// the browser to put back as it next starts.
    static func scheduleRestore(_ id: String, data: URL) throws -> URL {
        guard isID(id), list(data).contains(where: { $0.id == id }) else { throw BridgeError(.badRequest, "That snapshot no longer exists.") }
        let store = folder(data).appendingPathComponent(id + "/store")
        guard SnapshotChain.isFull(store) else { throw BridgeError(.badRequest, "That snapshot is incomplete, so it can't be restored.") }
        try FileManager.default.createDirectory(at: Snapshots.folder(data), withIntermediateDirectories: true, attributes: [.posixPermissions: 0o700])
        try Data("safety:\(id)".utf8).write(to: Snapshots.pendingMarker(data), options: .atomic)
        return folder(data).appendingPathComponent(id + "/profile")
    }
}

// MARK: Sharing a site fix

enum SiteFixShare {
    static let fixes: Set<String> = ["adblock", "tracking", "dns", "connections"]

    /// `{ schema: 1, site, fix }`, or nil when the site or fix isn't one Lima sends.
    static func payload(site: String, fix: String) -> Data? {
        let site = site.lowercased()
        let parts = fix.split(separator: "+").map(String.init)
        guard site.count <= 253, site.range(of: #"^(?:[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?\.)+[a-z]{2,63}$"#, options: .regularExpression) != nil,
              !parts.isEmpty, parts.allSatisfy(fixes.contains), parts == parts.sorted(), Set(parts).count == parts.count, fix != "connections"
        else { return nil }
        return try? JSONSerialization.data(withJSONObject: ["schema": 1, "site": site, "fix": fix], options: [.sortedKeys])
    }

    /// The report service's site-fix address, beside its reports address.
    static func url(environment: [String: String] = ProcessInfo.processInfo.environment) throws -> URL {
        try ReportUpload.url(environment: environment).deletingLastPathComponent().appendingPathComponent("site-fixes")
    }

    static func send(site: String, fix: String) async throws {
        guard let json = payload(site: site, fix: fix) else { throw BridgeError(.badRequest, "That isn't a site fix Lima shares.") }
        let body = try Gzip.compress(json)
        let work: String = await Task.detached(priority: .utility) { ReportUpload.proof(for: body) }.value
        var request = URLRequest(url: try url(), cachePolicy: .reloadIgnoringLocalAndRemoteCacheData, timeoutInterval: 30)
        request.httpMethod = "POST"
        request.setValue("application/json", forHTTPHeaderField: "Content-Type")
        request.setValue("gzip", forHTTPHeaderField: "Content-Encoding")
        request.setValue(work, forHTTPHeaderField: "X-Lima-Proof")
        request.setValue("Lima", forHTTPHeaderField: "User-Agent")
        request.httpBody = body
        let configuration = URLSessionConfiguration.ephemeral
        configuration.httpCookieStorage = nil
        configuration.urlCache = nil
        let session = URLSession(configuration: configuration)
        defer { session.finishTasksAndInvalidate() }
        let (_, response) = try await session.data(for: request)
        guard [200, 201, 202].contains((response as? HTTPURLResponse)?.statusCode ?? 0) else {
            throw BridgeError(.internalError, "The report service didn't take the site fix.")
        }
    }
}

// MARK: Crashed threads, for symbolication

/// A macOS crash report (.ips: a JSON header line, then a JSON body) →
/// the crashed thread's frames as "lima-host+0x1a2b (UUID)", which
/// `services/symbolicate` matches to the exact build's symbols.
enum CrashFrames {
    static func frames(_ text: String, limit: Int = 30) -> [String] {
        guard let newline = text.firstIndex(of: "\n"),
              let body = (try? JSONSerialization.jsonObject(with: Data(text[text.index(after: newline)...].utf8))) as? [String: Any],
              let threads = body["threads"] as? [[String: Any]],
              let images = body["usedImages"] as? [[String: Any]] else { return [] }
        let crashed = threads.first { $0["triggered"] as? Bool == true } ?? threads.first
        let frames = (crashed?["frames"] as? [[String: Any]]) ?? []
        return frames.prefix(limit).compactMap { frame in
            guard let index = frame["imageIndex"] as? Int, images.indices.contains(index),
                  let offset = (frame["imageOffset"] as? NSNumber)?.uint64Value else { return nil }
            let image = images[index]
            // Only the characters the symbolicator reads, whatever the report holds.
            let raw = (image["name"] as? String) ?? (image["path"] as? String).map { ($0 as NSString).lastPathComponent } ?? "?"
            let name = String(raw.prefix(120).map { $0.isASCII && ($0.isLetter || $0.isNumber || "._-".contains($0)) ? $0 : "_" })
            let uuid = String(((image["uuid"] as? String) ?? "?").uppercased().prefix(36).filter { $0.isHexDigit || $0 == "-" })
            guard !name.isEmpty, !uuid.isEmpty else { return nil }
            return "\(name)+0x\(String(offset, radix: 16)) (\(uuid))"
        }
    }
}

extension Runtime {
    func registerReliability() {
        // Settings → Data → Before updates.
        register("storage.safetySnapshots") { [unowned self] _, context in
            guard context.origin == .browser else { throw BridgeError(.notAuthorized, "Only you can do this, from Lima's settings.") }
            return try JSONValue.from(SafetySnapshots.list(self.paths.data))
        }
        // One now, with the browser's session (Settings, and Lima's own tests).
        register("storage.safetySnapshotNow") { [unowned self] params, context in
            guard context.origin == .browser else { throw BridgeError(.notAuthorized, "Only you can do this, from Lima's settings.") }
            let profile = params.optionalString("profilePath").flatMap { $0.hasPrefix("/") ? URL(fileURLWithPath: $0) : nil }
            let entry = try await SafetySnapshots.take(store: self.store, data: self.paths.data, reason: "manual", label: "Taken by hand", profile: profile)
            return try JSONValue.from(entry)
        }
        register("storage.restoreSafety") { [unowned self] params, context in
            guard context.origin == .browser else { throw BridgeError(.notAuthorized, "Only you can do this, from Lima's settings.") }
            let profile = try SafetySnapshots.scheduleRestore(try params.string("id"), data: self.paths.data)
            return .object(["restartNeeded": .bool(true), "profile": .string(profile.path)])
        }
        // A safe start or a launch after an update: should this build go back?
        register("update.launchHealth") { [unowned self] params, context in
            try Self.requireLocalSettings(context)
            let failures = Int(params?["failures"]?.doubleValue ?? 0)
            return try self.updates.launchHealth(failures: failures, reports: self.hangWatch.list(),
                                                 browserPID: pid_t(params?["browserPid"]?.doubleValue ?? 0),
                                                 profilePath: params.optionalString("profilePath") ?? "")
        }
        // "Share This Fix", after you agreed: the site's name and the fix, nothing else.
        register("support.shareSiteFix") { params, context in
            try Self.requireLocalSettings(context)
            try await SiteFixShare.send(site: try params.string("site"), fix: try params.string("fix"))
            return .object(["shared": .bool(true)])
        }
    }
}
