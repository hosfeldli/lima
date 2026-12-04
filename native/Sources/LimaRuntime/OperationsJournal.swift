import Foundation
import LimaAuthorization
import LimaProtocol

/// The last 30 minutes of what Lima did, in memory only, for Report Issue.
///
/// Each entry is a time, a kind and a short line: a command and how it went,
/// Cleanup, Clear All and Undo, tabs opened, closed and switched to (named
/// by site only), downloads (site only), runtime requests that failed or
/// were slow, errors in Lima's own code, window reconnects, update checks,
/// connected apps' calls (tool and app), sync, backups and freezes.
///
/// Nothing here is written to disk except into a report: a problem report
/// you preview and send, or a freeze or crash report (the last 30 minutes
/// before it). Private windows never feed it. It isn't kept across restarts.
final class OperationsJournal: @unchecked Sendable {
    struct Entry: Codable, Sendable, Equatable {
        var at: Date
        var kind: String
        var detail: String
        var outcome: String?
        var ms: Int?

        /// About what it costs in memory.
        var size: Int { 64 + kind.utf8.count + detail.utf8.count + (outcome?.utf8.count ?? 0) }
    }

    static let window: TimeInterval = 30 * 60
    let span: TimeInterval
    let maxEntries: Int
    let maxBytes: Int
    private let clock: @Sendable () -> Date
    private let lock = NSLock()
    private var entries: [Entry] = []
    private var bytes = 0
    /// Browser connections that said they're quitting (a clean quit, not a crash).
    private var closing: Set<UUID> = []

    init(span: TimeInterval = OperationsJournal.window, maxEntries: Int = 5_000, maxBytes: Int = 1_000_000,
         clock: @escaping @Sendable () -> Date = { Date() }) {
        self.span = span
        self.maxEntries = maxEntries
        self.maxBytes = maxBytes
        self.clock = clock
    }

    // MARK: Adding

    /// Adds one entry. `isPrivate` entries are dropped: private windows never
    /// feed the journal. The line is reduced to site names and redacted.
    func add(_ kind: String, _ detail: String, outcome: String? = nil, ms: Int? = nil, at: Date? = nil, isPrivate: Bool = false) {
        guard !isPrivate else { return }
        let now = clock()
        // A time from the browser may be a little off; never in the future,
        // never older than the window.
        var when = at ?? now
        if when > now { when = now }
        guard now.timeIntervalSince(when) < span else { return }
        let entry = Entry(at: when, kind: Self.clean(kind, limit: 24), detail: String(Support.scrub(String(detail.prefix(400))).prefix(240)),
                          outcome: outcome.map { Self.clean($0, limit: 24) }, ms: ms.map { max(0, min($0, 86_400_000)) })
        lock.withLock {
            // Usually in order; a late batch goes where it belongs.
            if let last = entries.last, last.at > entry.at {
                let index = entries.firstIndex { $0.at > entry.at } ?? entries.endIndex
                entries.insert(entry, at: index)
            } else {
                entries.append(entry)
            }
            bytes += entry.size
            trim(now)
        }
    }

    /// A batch from the browser (`diagnostics.ops`): `entries` of
    /// `{ at (ms), kind, detail, outcome?, ms?, private? }`, at most 500.
    func add(fromBrowser params: JSONValue?) {
        for item in (params?["entries"]?.arrayValue ?? []).prefix(500) {
            guard let kind = item["kind"]?.stringValue, let detail = item["detail"]?.stringValue else { continue }
            add(kind, detail, outcome: item["outcome"]?.stringValue, ms: item["ms"]?.intValue,
                at: item["at"]?.doubleValue.map { Date(timeIntervalSince1970: $0 / 1000) },
                isPrivate: item["private"]?.boolValue == true)
        }
    }

    private func trim(_ now: Date) {
        var drop = 0
        while drop < entries.count, now.timeIntervalSince(entries[drop].at) >= span { drop += 1 }
        while entries.count - drop > maxEntries { drop += 1 }
        var total = bytes
        for index in 0..<drop { total -= entries[index].size }
        while total > maxBytes, drop < entries.count { total -= entries[drop].size; drop += 1 }
        if drop > 0 { entries.removeFirst(drop) }
        bytes = total
    }

    private static func clean(_ text: String, limit: Int) -> String {
        String(text.unicodeScalars.filter { CharacterSet.alphanumerics.contains($0) || "-_. ".unicodeScalars.contains($0) }.prefix(limit))
    }

    // MARK: Reading

    /// The last 30 minutes, oldest first.
    func snapshot() -> [Entry] {
        lock.withLock {
            trim(clock())
            return entries
        }
    }

    var count: Int { lock.withLock { entries.count } }
    var byteCount: Int { lock.withLock { bytes } }

    func clear() { lock.withLock { entries.removeAll(); bytes = 0 } }

    /// One line per entry, as a report shows it: "14:03:12  command  open-settings (ok, 120 ms)".
    func lines(timeZone: TimeZone = .current) -> [String] {
        let formatter = DateFormatter()
        formatter.locale = Locale(identifier: "en_US_POSIX")
        formatter.timeZone = timeZone
        formatter.dateFormat = "HH:mm:ss"
        return snapshot().map { entry in
            var extra: [String] = []
            if let outcome = entry.outcome, !outcome.isEmpty { extra.append(outcome) }
            if let ms = entry.ms { extra.append("\(ms) ms") }
            let tail = extra.isEmpty ? "" : " (\(extra.joined(separator: ", ")))"
            return "\(formatter.string(from: entry.at))  \(entry.kind)  \(entry.detail)\(tail)"
        }
    }

    /// For a freeze or crash report.
    func encoded() -> JSONValue {
        let iso = ISO8601DateFormatter()
        return .array(snapshot().map { entry in
            var object: [String: JSONValue] = ["at": .string(iso.string(from: entry.at)), "kind": .string(entry.kind), "detail": .string(entry.detail)]
            if let outcome = entry.outcome { object["outcome"] = .string(outcome) }
            if let ms = entry.ms { object["ms"] = .number(Double(ms)) }
            return .object(object)
        })
    }

    // MARK: Runtime requests

    /// A request the runtime answered: update checks, connected apps' calls,
    /// sync and backups always; anything else only when it failed or took
    /// longer than a second. Method names only, never parameters.
    func request(_ method: String, origin: ActionOrigin, ms: Int, error: BridgeError?, app: String? = nil) {
        if method.hasPrefix("diagnostics.") || method.hasPrefix("host.") || method.hasPrefix("support.") { return }
        let outcome = error.map { "failed \($0.code.rawValue)" } ?? "ok"
        if origin == .mcp, method == "mcp.tool" {
            return add("mcp", "\(app.map { "\($0): " } ?? "")tool call", outcome: outcome, ms: ms)
        }
        // Reading a status isn't an event; checking, syncing and backing up are.
        let quiet = method.hasSuffix(".status") || method.hasSuffix(".code") || method == "storage.snapshots"
        let kind = quiet ? nil
            : method.hasPrefix("updates.") ? "update"
            : method.hasPrefix("notes.sync.") ? "sync"
            : method.hasPrefix("storage.snapshot") || method == "storage.restoreSnapshot" || method == "storage.verifySnapshot" ? "backup"
            : nil
        if let kind { return add(kind, method, outcome: outcome, ms: ms) }
        if error != nil { add("request", method, outcome: outcome, ms: ms) }
        else if ms >= 1000 { add("slow", method, outcome: "slow", ms: ms) }
    }

    // MARK: Clean quits

    func markClosing(_ client: UUID) { _ = lock.withLock { closing.insert(client) } }

    /// Whether `client` said it was quitting; forgets it either way.
    func saidClosing(_ client: UUID) -> Bool { lock.withLock { closing.remove(client) != nil } }
}

extension Support {
    /// For lines that leave the Mac in a report: web addresses become their
    /// site ("github.com"), file and data addresses are dropped, then the
    /// usual redaction (emails, tokens, the home folder). Lima's own code
    /// (resource://lima/…) keeps its file and line.
    static func scrub(_ text: String) -> String {
        var out = text
        // Lima's own files: "resource://lima/LimaSidebar.sys.mjs:12" → "LimaSidebar.sys.mjs:12".
        out = out.replacingOccurrences(of: #"(?:resource|chrome)://lima(?:-ui)?/(?:[\w.-]+/)*"#, with: "", options: .regularExpression)
        out = out.replacingOccurrences(of: #"(?i)\b(?:file|data|blob|javascript|moz-extension|view-source):[^\s"'<>)]+"#, with: "<local>", options: .regularExpression)
        // Any home folder, not only this account's.
        out = redact(out).replacingOccurrences(of: #"/Users/[^/\s"']+"#, with: "~", options: .regularExpression)
        return out
    }

    /// "https://user@www.github.com:443/a/b?q#x" → "github.com".
    static func sitesOnly(_ text: String) -> String {
        guard let pattern = try? NSRegularExpression(pattern: #"(?i)\b(?:https?|wss?|ftp)://([^\s/?#"'<>]+)[^\s"'<>)]*"#) else { return text }
        var out = text
        for match in pattern.matches(in: text, range: NSRange(text.startIndex..., in: text)).reversed() {
            guard let whole = Range(match.range, in: out), let hostRange = Range(match.range(at: 1), in: text) else { continue }
            out.replaceSubrange(whole, with: site(String(text[hostRange])))
        }
        return out
    }

    /// The site of an address's authority: no user, port or "www.".
    static func site(_ authority: String) -> String {
        var host = authority.split(separator: "@").last.map(String.init) ?? authority
        if host.hasPrefix("[") { return host.split(separator: "]").first.map { $0 + "]" } ?? host }
        host = host.split(separator: ":").first.map(String.init) ?? host
        host = host.lowercased()
        if host.hasPrefix("www.") { host.removeFirst(4) }
        return host.isEmpty ? "<site>" : host
    }
}
