import CryptoKit
import Foundation
import LimaRelay
import Observation
import WebKit

/// The phone's open pages as a linked container on your Macs: each Mac shows
/// them in an "iPhone" container, both ways and live (docs/architecture/phone.md).
/// No new kind of sync: exactly what a linked container between two Macs uses.
///
///  - **The tree** (`containerTabs` records on the relay's "records" channel,
///    sealed with the records key, as RecordSync.swift seals): the pages open in
///    Search and browse, in order, on the phone's own channel ("c:␂phone␁" and
///    its relay handle, sync-kinds `phoneChannel`). Lists merge as the Mac's
///    do: the newer list's pages in its order, then the older's it neither has
///    nor removed. A page a Mac opens in its iPhone container opens here
///    (unloaded) the next time Lima is open; one a Mac closes closes here.
///  - **Which page is in front** (the "tabs" state, sealed with the live key):
///    a Mac opening it follows it view only and live (the "view" state: scroll
///    position and fields you changed, never a password, a card's details or a
///    one-time code: tab-elsewhere `liveFieldAllowed`, run in the page by
///    LivePages), and its first click takes it over ("message": Take Over).
///    The same holds the other way: a page a Mac holds is view only here.
///
/// Never sent: the bottled YouTube (it isn't one of these pages: not its
/// address, its player or what you watch), pages that aren't http or https,
/// and anything while "Show iPhone tabs on your Mac" is off. The phone's tree
/// goes in its own log on the relay (its handle for `<device>.tabs`), so it
/// never shares a log with other records the phone sends.
@Observable
@MainActor
final class PhoneTabs {
    static let shared = PhoneTabs(sync: .shared, file: LocalFiles.root.appendingPathComponent("Sync/tabs.json"))

    static let kind = "containerTabs"
    /// The relay keeps a tabs state this long; each publish renews it.
    static let presenceTTL = 6 * 3600
    static let viewTTL = 600
    static let viewEvery: Duration = .milliseconds(300)
    static let answerWait: Duration = .seconds(8)
    static let compactAfter = 1_000_000
    static let removedLimit = 500

    /// A page here a Mac holds: who, and what its bar says.
    struct Held: Equatable {
        var device: String
        var name: String
        var phase: String
        var reason = ""
        var title = ""
        var detail = ""
        var action = ""
        var busy = false
    }

    /// "Show iPhone tabs on your Mac" (on by default once paired).
    private(set) var on: Bool
    /// The pages here a Mac holds, by page key.
    private(set) var held: [String: Held] = [:]

    @ObservationIgnored let sync: PhoneSync
    @ObservationIgnored weak var browser: Browser?
    @ObservationIgnored private let file: URL
    @ObservationIgnored private var saved: JSON
    /// Search and browse is on screen with Lima in front.
    @ObservationIgnored private(set) var visible = false
    /// Your Macs' `tabs` states (each with its `device` and whether it's
    /// `connected`), read whenever the phone is paired: Continue from your Mac,
    /// Search's pages on your Macs and Pages read them. Phones' are left in;
    /// MacPages leaves them out.
    private(set) var macs: [JSON] = []
    /// Continue from your Mac cards you opened or closed (`MacPages.Card.id`).
    private(set) var continued: Set<String> = []
    /// Pages sent to your Macs (Send to Mac): in the tree, so each Mac opens
    /// them in its iPhone container, but not open here. `{ url, title, at, published }`.
    private(set) var sentToMac: [JSON] = []
    /// When a card next goes stale, so Search hides it then (one timer, nothing polls).
    private(set) var continueTick = 0
    @ObservationIgnored private var front: (tab: UUID?, key: String?, since: Double) = (nil, nil, 0)
    @ObservationIgnored private var handedOff: [String: (at: Double, device: String, name: String)] = [:]
    @ObservationIgnored private var took: [String: Double] = [:]
    @ObservationIgnored private var detached: Set<UUID> = []
    @ObservationIgnored private var sentPresence = ""
    @ObservationIgnored private var presenceTask: Task<Void, Never>?
    @ObservationIgnored private var presenceDue = Date.distantFuture
    @ObservationIgnored private var treeTask: Task<Void, Never>?
    @ObservationIgnored private var pulling: Task<Void, Never>?
    @ObservationIgnored private var applying = false
    private struct Watch {
        var tab: UUID
        var key: String
        var seq = 0
        var state: JSON?
        var sentAt = Date.distantPast
        var task: Task<Void, Never>?
    }
    @ObservationIgnored private var watch: Watch?
    @ObservationIgnored private var frontHeld: String?
    @ObservationIgnored private var applied: [String: (at: Double, seq: Double)] = [:]
    @ObservationIgnored private var waiting: [String: CheckedContinuation<JSON?, Never>] = [:]
    @ObservationIgnored private var delivered: Set<String> = []
    /// A page opened from Continue from your Mac waiting to load, and where the Mac had it scrolled.
    @ObservationIgnored private var pendingScroll: [UUID: JSON] = [:]
    @ObservationIgnored private var expiry: Task<Void, Never>?
    /// What happened, for the tests.
    @ObservationIgnored private(set) var log: [String] = [] {
        didSet {
            #if DEBUG
            if let last = log.last { NSLog("LimaTabs %@", last) }
            #endif
        }
    }

    init(sync: PhoneSync, file: URL) {
        self.sync = sync
        self.file = file
        saved = LocalFiles.read(file) ?? [:]
        on = saved["on"].bool ?? true
        if saved["device"].string != sync.device { saved = ["on": .bool(on)] }
        continued = Set(saved["continued"].items.compactMap(\.string))
        sentToMac = saved["sentToMac"].items
        sync.listeners.append { [weak self] name in await self?.heard(name) }
        sync.beforeTurnOff.append { [weak self] in await self?.unpaired() }
        LivePages.shared.onState = { [weak self] view, state in self?.viewChanged(view, state) }
        LivePages.shared.onActivate = { [weak self] view in self?.activate(view) }
        LivePages.shared.onReady = { [weak self] view in self?.pageReady(view) }
    }

    var paired: Bool { sync.paired }
    private var active: Bool { on && sync.paired }
    @ObservationIgnored private var appending: Task<Void, any Error>?
    var channel: String? { sync.handle.map { "c:\u{2}phone\u{1}" + $0 } }
    /// The phone's own log on the records channel.
    var logHandle: String? { sync.credentials?.handle(sync.device + ".tabs") }

    func attach(_ browser: Browser, catchUp: Bool = true) {
        #if DEBUG
        // For the UI tests, which have no Mac: LIMA_MACS holds the Macs' tabs states.
        if !sync.paired, let text = ProcessInfo.processInfo.environment["LIMA_MACS"],
           let states = try? JSONDecoder().decode(JSON.self, from: Data(text.utf8)) { macs = states.items }
        #endif
        guard self.browser !== browser else { return }
        self.browser = browser
        browser.onTabsChanged = { [weak self] front in self?.changed(front: front) }
        if catchUp { Task { await self.everything() } }
    }

    /// Search and browse came on screen (Lima in front) or left it.
    func setVisible(_ shown: Bool) {
        guard visible != shown else { return }
        visible = shown
        changed(front: true)
    }

    /// "Show iPhone tabs on your Mac".
    func setOn(_ value: Bool) async {
        guard value != on else { return }
        on = value
        saved["on"] = .bool(value)
        save()
        log.append(value ? "on" : "off")
        if value {
            sentPresence = ""
            await everything()
        } else {
            await stop()
        }
    }

    /// Everything once: what the Macs changed, then what changed here.
    func everything() async {
        // Reading your Macs' pages needs only pairing; sending the phone's needs the switch.
        guard active else { await refreshOthers(); return }
        await pull()
        await refreshOthers()
        await readInbox()
        await publishTree()
        await publishPresence()
    }

    private func heard(_ name: String) async {
        if name == "tabs" { await refreshOthers(); return }
        guard active else { return }
        switch name {
        case "*": await everything()
        case "records": await pull()
        case "view": await readViews()
        case "message": await readInbox()
        default: break
        }
    }

    /// The browser's pages changed (opened, closed, moved, a new address or
    /// title), or another came to front.
    func changed(front: Bool = false) {
        guard active, !applying else { return }
        publishPresenceSoon(fast: front)
        treeTask?.cancel()
        treeTask = Task { [weak self] in
            try? await Task.sleep(for: .milliseconds(250))
            guard !Task.isCancelled else { return }
            await self?.publishTree()
        }
        if front { Task { await mark() } }
    }

    // MARK: The tree: records on the phone's channel

    /// HKDF-SHA256 of the code with "Lima Sync v1" / "lima-records", as RecordSync.key.
    static func recordsKey(_ code: String) throws -> SymmetricKey {
        HKDF<SHA256>.deriveKey(inputKeyMaterial: SymmetricKey(data: Data(try RelayCode.normalize(code).utf8)),
                               salt: Data("Lima Sync v1".utf8), info: Data("lima-records".utf8), outputByteCount: 32)
    }

    static func frame(_ sealed: Data) -> Data {
        var length = UInt32(sealed.count).bigEndian
        return Data(bytes: &length, count: 4) + sealed
    }

    static func unframe(_ data: Data) -> [Data] {
        var position = 0, out: [Data] = []
        let bytes = [UInt8](data)
        while position + 4 <= bytes.count {
            let length = bytes[position..<position + 4].reduce(0) { $0 << 8 | Int($1) }
            guard length > 0, position + 4 + length <= bytes.count else { break }
            out.append(Data(bytes[position + 4..<position + 4 + length]))
            position += 4 + length
        }
        return out
    }

    /// Whether `a` was written after `b`: the later `t`, then the larger device id.
    static func newer(_ a: JSON, than b: JSON) -> Bool {
        let ta = a["t"].number ?? 0, tb = b["t"].number ?? 0
        return ta != tb ? ta > tb : a["d"].textValue > b["d"].textValue
    }

    /// RecordSync.merge: last writer wins (tombstones too); two lists merge.
    static func merge(_ local: JSON?, _ remote: JSON) -> JSON {
        guard let local, !local.isNull else { return remote }
        let (winner, loser) = newer(remote, than: local) ? (remote, local) : (local, remote)
        guard winner["l"].bool == true, loser["l"].bool == true, !winner["v"].isNull, !loser["v"].isNull else { return winner }
        var merged = winner
        merged["v"] = mergeLists(winner["v"], loser["v"])
        return merged
    }

    /// The newer list's items in its order, then the older list's items it
    /// neither has nor removed; items with a time `u` keep the newer copy.
    static func mergeLists(_ newer: JSON, _ older: JSON) -> JSON {
        var olderByKey: [String: JSON] = [:]
        for item in older["items"].items { if let key = item["key"].string, olderByKey[key] == nil { olderByKey[key] = item } }
        let gone = Set(newer["removed"].items.compactMap(\.string))
        var keys = Set<String>(), out: [JSON] = []
        for item in newer["items"].items {
            guard let key = item["key"].string, keys.insert(key).inserted else { continue }
            if let other = olderByKey[key], let mine = item["u"].number, let theirs = other["u"].number, theirs > mine { out.append(other) } else { out.append(item) }
        }
        for item in older["items"].items {
            guard let key = item["key"].string, !gone.contains(key), keys.insert(key).inserted else { continue }
            out.append(item)
        }
        var seen = Set<String>(), removed: [String] = []
        for key in (newer["removed"].items + older["removed"].items).compactMap(\.string) where !keys.contains(key) && seen.insert(key).inserted { removed.append(key) }
        return ["items": .array(out), "removed": .array(removed.suffix(removedLimit).map { .string($0) })]
    }

    /// The Macs' records for the phone's channel since the last read, merged
    /// with what the phone has; a change is applied to the browser.
    func pull() async {
        // One at a time: a pull asked for meanwhile runs after the one under way.
        let previous = pulling
        let task = Task { await previous?.value; await self.pullNow() }
        pulling = task
        await task.value
    }

    private func pullNow() async {
        guard active, let credentials = sync.credentials, let code = sync.code, let channel, let key = try? Self.recordsKey(code) else { return }
        do {
            var cursors: [String: RelayCursor] = [:]
            for (device, text) in saved["cursors"].objectValue ?? [:] { if let cursor = RelayCursor(text.textValue) { cursors[device] = cursor } }
            let before = saved["record"]
            var record: JSON? = before.isNull ? nil : before
            do {
                for _ in 0..<20 {
                    let (streams, more) = try await sync.transport.read(credentials, channel: credentials.channel("records"), after: cursors)
                    for stream in streams where stream.device != logHandle {
                        for box in Self.unframe(stream.frames) {
                            guard let sealed = try? ChaChaPoly.SealedBox(combined: box), let plain = try? ChaChaPoly.open(sealed, using: key),
                                  let item = try? JSON.parse(plain), item["k"] == .string(Self.kind), item["i"] == .string(channel) else { continue }
                            record = Self.merge(record, item)
                        }
                        cursors[stream.device] = RelayCursor(generation: stream.generation, next: stream.next)
                    }
                    if !more { break }
                }
            } catch {
                log.append("pull failed: \(error)")
                return
            }
            saved["cursors"] = .object(cursors.mapValues { .string($0.text) })
            if let record, record != before {
                saved["record"] = record
                log.append("pulled \(record["v"]["items"].items.count) items")
                save()
                await apply(record["v"], before: before["v"])
            } else {
                save()
            }
        }
    }

    /// The pages here as a tree's rows: each in the folder the synced tree has
    /// it in (the phone shows no folders, and keeps them for your Macs).
    private func rows() -> (rows: [JSON], tabs: [BrowserTab?]) {
        let synced = saved["record"]["v"]["items"].items
        var paths: [String: [[JSON]]] = [:]
        for item in synced where item["folder"].bool != true { if let url = item["url"].string { paths[url, default: []].append(item["path"].items) } }
        let folders = synced.filter { $0["folder"].bool == true }
        var emitted = Set<String>(), rows: [JSON] = [], tabs: [BrowserTab?] = []
        func folder(_ path: [JSON]) {
            for depth in stride(from: 1, through: path.count, by: 1) {
                let prefix = Array(path.prefix(depth)), id = JSON.array(prefix).text
                guard !emitted.contains(id) else { continue }
                emitted.insert(id)
                let known = folders.first { $0["path"].items == prefix }
                rows.append(["folder": true, "path": .array(prefix), "collapsed": .bool(known?["collapsed"].bool == true)])
                tabs.append(nil)
            }
        }
        for tab in browser?.tabs ?? [] where !detached.contains(tab.id) {
            guard let url = tab.syncURL?.absoluteString, Self.syncable(url) else { continue }
            var path: [JSON] = []
            if var list = paths[url], !list.isEmpty { path = list.removeFirst(); paths[url] = list }
            folder(path)
            rows.append(["url": .string(url), "title": .string(tab.syncTitle), "path": .array(path)])
            tabs.append(tab)
        }
        // Pages sent to your Macs: in the tree (so the Macs open them), not open here.
        for item in sentToMac {
            guard let url = item["url"].string, Self.syncable(url) else { continue }
            var path: [JSON] = []
            if var list = paths[url], !list.isEmpty { path = list.removeFirst(); paths[url] = list }
            folder(path)
            rows.append(["url": .string(url), "title": item["title"], "path": .array(path)])
            tabs.append(nil)
        }
        // Folders with nothing in them stay, for the Macs.
        for item in folders { folder(item["path"].items) }
        return (rows, tabs)
    }

    nonisolated static func syncable(_ url: String) -> Bool {
        guard url.count <= 2048, let parts = URLComponents(string: url), let scheme = parts.scheme?.lowercased() else { return false }
        return ["http", "https"].contains(scheme) && parts.user == nil && parts.password == nil
    }

    private func tree() async -> (items: [JSON], keys: [String?], tabs: [BrowserTab?])? {
        let (rows, tabs) = rows()
        guard let made = try? await ModuleHost.shared.call("phone-tabs.js", "tree", [.array(rows)]) else { return nil }
        return (made["items"].items, made["keys"].items.map(\.string), tabs)
    }

    /// Makes the browser's pages match the synced tree: pages a Mac added open
    /// unloaded at the end, pages a Mac removed close (the one in front stays,
    /// and stops syncing), and the synced pages take the tree's order.
    /// What changed here and wasn't sent yet stands: a page opened here stays, and
    /// one closed here doesn't come back (`before` is the tree the phone last knew).
    private func apply(_ merged: JSON, before: JSON) async {
        guard let browser, let local = await tree() else { return }
        let (synced, unsent) = Self.keepingUnsent(merged, before: before, local: local.items)
        applying = true
        defer { applying = false }
        guard let plan = try? await ModuleHost.shared.call("phone-tabs.js", "plan", [.array(local.items), synced]) else { return }
        var byKey: [String: BrowserTab] = [:]
        for (key, tab) in zip(local.keys, local.tabs) { if let key, let tab { byKey[key] = tab } }
        // A page a Mac went on from goes there here too, in the same place.
        for pair in plan["retarget"].items {
            guard let from = pair["from"].string, let tab = byKey[from], let key = pair["to"]["key"].string,
                  let url = pair["to"]["url"].string.flatMap(URL.init(string:)) else { continue }
            tab.follow(url, title: pair["to"]["title"].textValue)
            byKey[from] = nil
            byKey[key] = tab
        }
        for key in plan["remove"].items.compactMap(\.string) {
            guard let tab = byKey[key] else { continue }
            if visible && tab.id == browser.selectedID { detached.insert(tab.id); continue }
            browser.syncClose(tab)
            byKey[key] = nil
        }
        let sentURLs = Set(sentToMac.compactMap { $0["url"].string })
        for item in plan["add"].items {
            guard let key = item["key"].string, let text = item["url"].string, let url = URL(string: text) else { continue }
            // A page you sent to your Macs stays theirs.
            if sentURLs.contains(text) { continue }
            byKey[key] = browser.syncOpen(url, title: item["title"].textValue)
        }
        let order = synced["items"].items.filter { $0["folder"].bool != true }.compactMap { $0["key"].string }.compactMap { byKey[$0]?.id }
        browser.syncOrder(order)
        // A sent page a Mac closed is done: it leaves the tree.
        let inTree = Set(synced["items"].items.compactMap { $0["url"].string })
        let kept = sentToMac.filter { $0["published"].bool != true || inTree.contains($0["url"].textValue) }
        if kept.count != sentToMac.count { sentToMac = kept; saved["sentToMac"] = .array(kept); save() }
        log.append("applied +\(plan["add"].items.count) -\(plan["remove"].items.count) ~\(plan["retarget"].items.count)")
        // Your Macs see the pages here change too (which of them are open).
        publishPresenceSoon(fast: true)
        if unsent { Task { self.changed() } }
        // What the phone has now is what it took in, unless it has news of its own.
        if let now = await tree(), now.items == synced["items"].items { saved["sent"] = .array(now.items); save() }
    }

    /// `merged` with the pages opened and closed on the phone since `before`, and
    /// whether there were any.
    nonisolated static func keepingUnsent(_ merged: JSON, before: JSON, local: [JSON]) -> (tree: JSON, unsent: Bool) {
        guard !before.isNull else { return (merged, false) }
        func keys(_ items: [JSON]) -> Set<String> { Set(items.filter { $0["folder"].bool != true }.compactMap { $0["key"].string }) }
        let known = keys(before["items"].items), here = keys(local), there = keys(merged["items"].items)
        let closed = known.subtracting(here).intersection(there), opened = here.subtracting(known).subtracting(there)
        guard !closed.isEmpty || !opened.isEmpty else { return (merged, false) }
        var out = merged
        out["items"] = .array(merged["items"].items.filter { !closed.contains($0["key"].textValue) } + local.filter { opened.contains($0["key"].textValue) })
        return (out, true)
    }

    /// Sends the phone's tree when it changed since it was last sent or taken in. What
    /// your Macs changed is read first: the later list wins, so one sent without knowing
    /// that a Mac closed a page would bring the page back.
    func publishTree(force: Bool = false) async {
        if !force, active { await pull() }
        guard active, !applying, let credentials = sync.credentials, let code = sync.code, let channel, let logHandle,
              let key = try? Self.recordsKey(code), let made = await tree(), active else { return }
        let items = made.items
        let old = saved["record"]
        if !force, saved["sent"] == .array(items) { return }
        if !force, !old.isNull, old["v"]["items"].items == items { saved["sent"] = .array(items); save(); return }
        let present = Set(items.compactMap { $0["key"].string })
        var removed: [String] = [], seen = Set<String>()
        let left = old["v"]["items"].items.compactMap { $0["key"].string }.filter { !present.contains($0) }
        for key in old["v"]["removed"].items.compactMap(\.string) + left where !present.contains(key) && seen.insert(key).inserted { removed.append(key) }
        let record: JSON = ["k": .string(Self.kind), "i": .string(channel), "v": ["items": .array(items), "removed": .array(removed.suffix(Self.removedLimit).map { .string($0) })],
                            "t": .number(max(LocalFiles.now(), (old["t"].number ?? 0) + 1)), "d": .string(sync.device), "l": true]
        do {
            try await append(record, credentials: credentials, key: key, handle: logHandle)
        } catch {
            log.append("publish failed: \(error)")
            return
        }
        saved["record"] = record
        saved["sent"] = .array(items)
        let published = Set(items.compactMap { $0["url"].string })
        sentToMac = sentToMac.map { item in
            var item = item
            if published.contains(item["url"].textValue) { item["published"] = true }
            return item
        }
        saved["sentToMac"] = .array(sentToMac)
        save()
        log.append("published \(items.count) items")
    }

    /// Appends to the phone's log; the first time, and past 1 MB, the log
    /// starts again (a new generation) with only the phone's latest record.
    /// One at a time and in order, so the empty tree sent on turning off is always
    /// the last: a tree still on its way then can't put your pages back after it.
    private func append(_ record: JSON, credentials: RelayCredentials, key: SymmetricKey, handle: String) async throws {
        let previous = appending
        let task = Task { @MainActor in
            _ = await previous?.result
            try await self.appendNow(record, credentials: credentials, key: key, handle: handle)
        }
        appending = task
        try await task.value
    }

    private func appendNow(_ record: JSON, credentials: RelayCredentials, key: SymmetricKey, handle: String) async throws {
        let frame = Self.frame(try ChaChaPoly.seal(record.data, using: key).combined)
        var generation = saved["generation"].string
        var bytes = saved["logBytes"].int ?? 0
        if generation == nil || bytes > Self.compactAfter { generation = UUID().uuidString; bytes = 0 }
        try await sync.transport.append(credentials, channel: credentials.channel("records"), device: handle, generation: generation!, frames: frame)
        saved["generation"] = .string(generation!)
        saved["logBytes"] = .number(Double(bytes + frame.count))
    }

    /// The phone stops showing its tabs on your Macs: its tabs state and live
    /// view leave the relay, and an empty tree (a tombstone) takes the iPhone
    /// container away on each Mac.
    private func stop() async {
        presenceTask?.cancel()
        // The iPhone container leaves your Macs, and what you sent with it.
        sentToMac = []
        saved["sentToMac"] = .null
        treeTask?.cancel()
        stopWatching()
        for key in Array(held.keys) { setHeld(key, nil) }
        guard sync.paired, let credentials = sync.credentials, let handle = sync.handle else { return }
        try? await sync.transport.putState(credentials, channel: credentials.channel("tabs"), device: handle, data: Data(), ttl: 10)
        try? await sync.transport.putState(credentials, channel: credentials.channel("view"), device: handle, data: Data(), ttl: 10)
        sentPresence = ""
        if let code = sync.code, let key = try? Self.recordsKey(code), let channel, let logHandle {
            let old = saved["record"]
            let record: JSON = ["k": .string(Self.kind), "i": .string(channel), "t": .number(max(LocalFiles.now(), (old["t"].number ?? 0) + 1) + 1),
                                "d": .string(sync.device), "l": true]
            do {
                try await append(record, credentials: credentials, key: key, handle: logHandle)
                saved["record"] = record
                saved["sent"] = .null
                log.append("tombstone")
            } catch { log.append("tombstone failed: \(error)") }
        }
        saved["cursors"] = .null
        save()
    }

    /// Turn Off: the same, then forget what the phone knew of the Macs' trees.
    private func unpaired() async {
        if on { await stop() }
        saved = ["on": .bool(on)]
        macs = []
        sentToMac = []
        continued = []
        handedOff = [:]
        took = [:]
        save()
    }

    private func save() {
        saved["device"] = .string(sync.device)
        try? LocalFiles.write(saved, to: file)
    }

    // MARK: Which page is in front, and who holds it

    /// The phone's pages as your Macs see them: the one in front (while Search
    /// and browse is on screen) claims its page.
    private func presence() async -> [JSON] {
        guard let browser else { return [] }
        // A private page in front claims nothing: your Macs never hear of it.
        let selected = visible ? browser.frontPage : nil
        let frontKey = selected?.url.map { Self.pageKey($0) } ?? nil
        if front.tab != selected?.id || front.key != frontKey {
            for taken in took.keys where taken != frontKey { took[taken] = nil }
            front = (selected?.id, frontKey, LocalFiles.now())
        }
        var tabs: [JSON] = []
        for tab in browser.tabs where !detached.contains(tab.id) {
            guard let url = tab.url?.absoluteString else { continue }
            let isFront = tab.id == selected?.id
            let pageKey = Self.pageKey(tab.url)
            tabs.append(["url": .string(url), "title": .string(tab.syncTitle), "selected": .bool(isFront), "used": .number(tab.lastUsed),
                         "since": .number(isFront ? front.since : 0), "took": .number(isFront ? took[pageKey ?? ""] ?? 0 : 0),
                         "viewing": .bool(isFront && pageKey.map { held[$0] != nil } == true)])
        }
        let handed = handedOff.map { JSON.array([.string($0.key), ["at": .number($0.value.at), "device": .string($0.value.device), "name": .string($0.value.name)]]) }
        return (try? await ModuleHost.shared.call("phone-tabs.js", "presence", [.array(tabs), .array(handed)]).items) ?? []
    }

    /// A page's key: its address without the fragment (tab-elsewhere `presenceKey`).
    nonisolated static func pageKey(_ url: URL?) -> String? {
        guard let url, let scheme = url.scheme?.lowercased(), ["http", "https"].contains(scheme), var parts = URLComponents(url: url, resolvingAgainstBaseURL: false),
              parts.user == nil, parts.password == nil else { return nil }
        parts.fragment = nil
        guard let text = parts.url?.absoluteString, text.count <= 2048 else { return nil }
        return text
    }

    private func publishPresenceSoon(fast: Bool) {
        let due = Date().addingTimeInterval(fast ? 0.06 : 1.5)
        if presenceTask != nil, presenceDue <= due { return }
        presenceTask?.cancel()
        presenceDue = due
        presenceTask = Task { [weak self] in
            try? await Task.sleep(for: .milliseconds(fast ? 60 : 1500))
            guard !Task.isCancelled, let self else { return }
            self.presenceTask = nil
            self.presenceDue = .distantFuture
            await self.publishPresence()
        }
    }

    func publishPresence() async {
        guard active else { return }
        let tabs = await presence()
        let signature = JSON.array([.bool(visible), .array(tabs.map { [$0["key"], $0["selected"], $0["since"], $0["took"], $0["viewing"]] })]).text
        if signature != sentPresence {
            let value: JSON = ["name": .string(PhoneSync.name), "tabs": .array(tabs), "at": .number(LocalFiles.now()), "active": .bool(visible), "phone": true]
            do {
                try await sync.put(value, channel: "tabs", ttl: Self.presenceTTL)
                sentPresence = signature
                log.append("presence \(tabs.filter { $0["selected"].bool == true }.count)")
            } catch { log.append("presence failed: \(error)") }
        }
        await mark()
    }

    /// The Macs' tabs states: which pages they have in front, and which of
    /// the phone's they view.
    func refreshOthers() async {
        guard sync.paired, let credentials = sync.credentials, let me = sync.handle else { return }
        async let devices = try? sync.transport.devices(credentials)
        guard let states = try? await sync.states("tabs") else { return }
        let connected = Dictionary(((await devices) ?? []).map { ($0.device, $0.connected) }, uniquingKeysWith: { $0 || $1 })
        macs = states.filter { $0.device != me }.map { state in
            var value = state.value
            value["device"] = .string(state.device)
            value["connected"] = .bool(connected[state.device] ?? false)
            return value
        }
        scheduleExpiry()
        if active { await mark() }
    }

    /// Marks the pages here a Mac holds (view only, the bar), and watches the
    /// page in front while a Mac views it.
    private func mark() async {
        guard active else { return }
        let local = await presence()
        let handed = handedOff.map { JSON.array([.string($0.key), ["at": .number($0.value.at), "device": .string($0.value.device), "name": .string($0.value.name)]]) }
        let found = (try? await ModuleHost.shared.call("phone-tabs.js", "marks", [.array(local), .array(macs),
            ["now": .number(LocalFiles.now()), "handedOff": .array(handed), "device": .string(sync.handle ?? "")]]).items) ?? []
        var next: [String: JSON] = [:]
        for pair in found { if let key = pair[0].string { next[key] = pair[1] } }
        for key in held.keys where next[key] == nil && held[key]?.phase != "taking" { setHeld(key, nil) }
        for (key, info) in next {
            var item = held[key] ?? Held(device: "", name: "", phase: "")
            let settled = info["taken"].bool == true ? "taken" : "held"
            if !(item.device == info["device"].textValue && ["taking", "refused", "silent"].contains(item.phase)) { item.phase = settled }
            if item.device != info["device"].textValue { applied[key] = nil }
            item.device = info["device"].textValue
            item.name = info["name"].string ?? "your Mac"
            await setWords(&item)
            setHeld(key, item)
        }
        // The page in front just became one a Mac holds: it takes that Mac's view now.
        if let key = front.key, held[key] != nil, frontHeld != key { frontHeld = key; await readViews() }
        if front.key.map({ held[$0] == nil }) ?? true { frontHeld = nil }
        updateWatch()
    }

    private func setWords(_ item: inout Held) async {
        guard let words = try? await ModuleHost.shared.call("phone-tabs.js", "words", [.string(item.phase), .string(item.name), .string(item.reason)]) else { return }
        item.title = words["title"].textValue
        item.detail = words["detail"].textValue
        item.action = words["action"].textValue
        item.busy = words["busy"].bool == true
    }

    private func setHeld(_ key: String, _ item: Held?) {
        let was = held[key] != nil
        held[key] = item
        if was != (item != nil) {
            for tab in browser?.tabs ?? [] where Self.pageKey(tab.url) == key {
                if let view = tab.webView { LivePages.shared.setViewOnly(view, item != nil) }
            }
            // Viewing it (or not) changes what the phone tells the Macs.
            publishPresenceSoon(fast: true)
        }
    }

    /// A page loaded (or a frame in it): it takes its mode again.
    private func pageReady(_ view: WKWebView) {
        guard let tab = browser?.tabs.first(where: { $0.webView === view }) else { return }
        let key = Self.pageKey(tab.url)
        LivePages.shared.setViewOnly(view, key.map { held[$0] != nil } ?? false)
        // Opened from Continue from your Mac: where that Mac had it scrolled.
        if let scroll = pendingScroll.removeValue(forKey: tab.id) { LivePages.shared.apply(view, scroll) }
        if let key, held[key] != nil { applied[key] = nil; Task { await readViews() } }
        updateWatch()
    }

    // MARK: Live view: the page the phone holds, while a Mac views it

    private func updateWatch() {
        guard let browser else { return }
        let tab = browser.frontPage
        var target: (UUID, String)?
        if active, visible, let tab, let key = Self.pageKey(tab.url), held[key] == nil, tab.webView != nil {
            let watchers = macs.filter { mac in
                mac["connected"].bool != false && LocalFiles.now() - (mac["at"].number ?? 0) < 10 * 60_000
                    && mac["tabs"].items.contains { $0["key"].string == key && $0["viewing"].bool == true }
            }
            if !watchers.isEmpty { target = (tab.id, key) }
        }
        if let watch, let target, watch.tab == target.0, watch.key == target.1 { return }
        if watch != nil { stopWatching(clear: target == nil) }
        guard let target, let view = tab?.webView else { return }
        watch = Watch(tab: target.0, key: target.1)
        LivePages.shared.setWatch(view, true)
        log.append("watching \(target.1)")
    }

    private func stopWatching(clear: Bool = true) {
        guard let was = watch else { return }
        was.task?.cancel()
        watch = nil
        if let view = browser?.tabs.first(where: { $0.id == was.tab })?.webView { LivePages.shared.setWatch(view, false) }
        if clear, let credentials = sync.credentials, let handle = sync.handle {
            Task { try? await sync.transport.putState(credentials, channel: credentials.channel("view"), device: handle, data: Data(), ttl: 10) }
        }
    }

    /// The page the phone holds scrolled or a field changed (LivePages).
    private func viewChanged(_ view: WKWebView, _ state: JSON) {
        guard var current = watch, browser?.tabs.first(where: { $0.id == current.tab })?.webView === view else { return }
        current.state = state
        watch = current
        guard current.task == nil else { return }
        let wait = max(.zero, Self.viewEvery - Duration.seconds(Date().timeIntervalSince(current.sentAt)))
        watch?.task = Task { [weak self] in
            try? await Task.sleep(for: wait)
            guard !Task.isCancelled, let self else { return }
            await self.publishView()
        }
    }

    private func publishView() async {
        guard var current = watch, let state = current.state, let tab = browser?.tabs.first(where: { $0.id == current.tab }) else { watch?.task = nil; return }
        current.seq += 1
        current.sentAt = Date()
        current.task = nil
        watch = current
        let value: JSON = ["key": .string(current.key), "url": .string(String((tab.url?.absoluteString ?? "").prefix(2048))), "scroll": state["scroll"],
                           "fields": state["fields"], "seq": .number(Double(current.seq)), "at": .number(LocalFiles.now())]
        do { try await sync.put(value, channel: "view", ttl: Self.viewTTL); log.append("view \(current.seq) y=\(state["scroll"]["y"].int ?? 0)") }
        catch { log.append("view failed: \(error)") }
    }

    /// The live view a Mac sends of a page it holds that's in front here.
    func readViews() async {
        guard active, let key = front.key, let item = held[key], let tab = browser?.frontPage, let view = tab.webView,
              let states = try? await sync.states("view") else { return }
        guard let state = states.first(where: { $0.device == item.device && $0.value["key"].string == key })?.value else { return }
        let before = applied[key].map { JSON.object(["at": .number($0.at), "seq": .number($0.seq)]) } ?? .null
        guard (try? await ModuleHost.shared.call("phone-tabs.js", "newer", [state, before])) == .bool(true) else { return }
        applied[key] = (state["at"].number ?? 0, state["seq"].number ?? 0)
        LivePages.shared.apply(view, state)
    }

    // MARK: Take Over

    func readInbox() async {
        guard active, let credentials = sync.credentials, let me = sync.handle,
              let messages = try? await sync.transport.inbox(credentials, device: me) else { return }
        let transport = sync.transport
        Task.detached { for message in messages { try? await transport.acknowledge(credentials, device: me, message: message.id) } }
        for message in messages where delivered.insert(message.id).inserted {
            guard let plain = RelayLive.open(message.data, credentials), let value = try? JSON.parse(plain),
                  LocalFiles.now() - (value["at"].number ?? 0) < 10 * 60_000 else { continue }
            let key = value["body"]["key"].textValue
            if value["type"] == "takeover-request" { await handOver(value) }
            else if let resume = waiting.removeValue(forKey: key) { resume.resume(returning: value) }
        }
    }

    private func send(to device: String, type: String, body: JSON) async throws {
        guard let credentials = sync.credentials, let me = sync.handle else { return }
        let value: JSON = ["type": .string(type), "from": .string(me), "name": .string(PhoneSync.name), "body": body, "at": .number(LocalFiles.now())]
        try await sync.transport.send(credentials, to: device, data: RelayLive.seal(value.data, credentials))
    }

    /// A Mac asked for a page open here: its address and where it's scrolled
    /// to, and its live view when that Mac was following it; then the phone
    /// stops claiming it, and its copy here follows the Mac.
    private func handOver(_ message: JSON) async {
        let key = message["body"]["key"].textValue
        let tabs = browser?.tabs.filter { Self.pageKey($0.url) == key } ?? []
        let found = tabs.first { $0.id == browser?.selectedID } ?? tabs.first
        var info: JSON = .null
        if let found, let url = found.url {
            var live: JSON = .null
            var scroll = "0,0"
            if let view = found.webView, let snapshot = await LivePages.shared.snapshot(view) {
                scroll = "\(snapshot["scroll"]["x"].int ?? 0),\(snapshot["scroll"]["y"].int ?? 0)"
                if watch?.tab == found.id { live = ["scroll": snapshot["scroll"], "fields": snapshot["fields"]] }
            }
            info = ["inCall": false, "item": ["url": .string(url.absoluteString), "title": .string(found.syncTitle), "scroll": .string(scroll)], "live": live]
        }
        guard let reply = try? await ModuleHost.shared.call("phone-tabs.js", "answer", [message["body"], info]) else { return }
        do { try await send(to: message["from"].textValue, type: reply["type"].textValue, body: reply["body"]) } catch { log.append("answer failed: \(error)"); return }
        log.append("handed \(reply["type"].textValue)")
        guard reply["type"] == "takeover-state" else { return }
        handedOff[key] = (LocalFiles.now(), message["from"].textValue, message["name"].string ?? "your Mac")
        took[key] = nil
        if watch?.key == key { stopWatching(clear: false) }
        sentPresence = ""
        await publishPresence()
    }

    /// The first tap in a page a Mac holds, or the bar's button: asks that Mac
    /// to hand it over, then makes it live here where the Mac left off.
    func activate(_ view: WKWebView) {
        guard let tab = browser?.tabs.first(where: { $0.webView === view }) else { return }
        Task { await takeOver(tab) }
    }

    func takeOver(_ tab: BrowserTab) async {
        guard let key = Self.pageKey(tab.url), var item = held[key], item.phase != "taking" else { return }
        item.phase = "taking"
        await setWords(&item)
        setHeld(key, item)
        let answer: JSON? = await withCheckedContinuation { resume in
            waiting[key] = resume
            Task { [weak self] in
                do { try await self?.send(to: item.device, type: "takeover-request", body: ["key": .string(key), "url": .string(tab.url?.absoluteString ?? "")]) }
                catch { self?.waiting.removeValue(forKey: key)?.resume(returning: nil) }
                try? await Task.sleep(for: Self.answerWait)
                self?.waiting.removeValue(forKey: key)?.resume(returning: nil)
            }
        }
        log.append("take over: \(answer?["type"].textValue ?? "none")")
        if answer?["type"] == "takeover-state", let url = answer?["body"]["item"]["url"].string {
            took[key] = LocalFiles.now()
            handedOff[key] = nil
            if let view = tab.webView, applied[key] != nil, Self.pageKey(view.url) == key {
                if !answer!["body"]["live"].isNull { LivePages.shared.apply(view, answer!["body"]["live"]) }
            } else if let destination = URL(string: url) {
                tab.load(destination)
            }
            applied[key] = nil
            setHeld(key, nil)
            sentPresence = ""
            await publishPresence()
        } else {
            item.phase = answer?["type"] == "takeover-refused" ? "refused" : "silent"
            item.reason = answer?["body"]["reason"].textValue ?? ""
            await setWords(&item)
            setHeld(key, item)
        }
    }

    // MARK: Continue from your Mac

    /// The card Search shows now: the page a Mac had in front in the last few
    /// minutes, not the one in front here, not one you opened or closed.
    var continueCard: MacPages.Card? {
        _ = continueTick
        let front = browser.flatMap { $0.selected.hasPage ? Self.pageKey($0.selected.url) : nil }
        return MacPages.continueCard(macs, phoneFront: front, dismissed: continued, now: LocalFiles.now())
    }

    /// One timer, for when the card on show goes stale (nothing polls the relay).
    private func scheduleExpiry() {
        expiry?.cancel()
        guard let card = MacPages.continueCard(macs, dismissed: continued, now: LocalFiles.now()), card.expires.isFinite else { return }
        let wait = max(1, (card.expires - LocalFiles.now()) / 1000 + 1)
        expiry = Task { [weak self] in
            try? await Task.sleep(for: .seconds(wait))
            guard !Task.isCancelled, let self else { return }
            self.continueTick += 1
            self.scheduleExpiry()
        }
    }

    /// Hides a card without opening it.
    func dismissContinue(_ card: MacPages.Card) {
        continued.insert(card.id)
        saved["continued"] = .array(continued.sorted().suffix(100).map { .string($0) })
        save()
    }

    /// Opens the page a Mac had in front, here and at once: in the page that
    /// has it already, else in the empty page in front, else in a new one.
    /// The phone takes the page over (so it isn't view only here), and when
    /// that Mac is listening it hands over where it was scrolled to, as Take
    /// Over does; the Mac's copy then follows the phone.
    @discardableResult
    func continueReading(_ card: MacPages.Card) -> BrowserTab? {
        guard let browser, let url = URL(string: card.url) else { return nil }
        dismissContinue(card)
        let tab: BrowserTab
        if let open = browser.tabs.first(where: { Self.pageKey($0.url) == card.key }) {
            tab = open
            browser.select(open)
        } else if let front = browser.frontPage, !front.hasPage {
            tab = front
            tab.load(url)
        } else {
            tab = browser.newTab(url: url, select: true)
        }
        log.append("continue \(card.key) from \(card.name)")
        guard active else { return tab }
        // Yours from now: the later Take Over holds the page (tab-elsewhere holdsOver).
        took[card.key] = LocalFiles.now()
        handedOff[card.key] = nil
        if held[card.key] != nil { setHeld(card.key, nil) }
        sentPresence = ""
        Task { await publishPresence() }
        let mac = macs.first { $0["device"].string == card.device }
        guard mac?["connected"].bool == true else { return tab }
        Task { await askForScroll(card, tab: tab) }
        return tab
    }

    /// Asks the Mac for the page (Take Over's request) and puts the phone's copy
    /// where the Mac had it: now if it's loaded, else once it is.
    private func askForScroll(_ card: MacPages.Card, tab: BrowserTab) async {
        let key = card.key
        let answer: JSON? = await withCheckedContinuation { resume in
            waiting[key] = resume
            Task { [weak self] in
                do { try await self?.send(to: card.device, type: "takeover-request", body: ["key": .string(key), "url": .string(card.url)]) }
                catch { self?.waiting.removeValue(forKey: key)?.resume(returning: nil) }
                try? await Task.sleep(for: Self.answerWait)
                self?.waiting.removeValue(forKey: key)?.resume(returning: nil)
            }
        }
        log.append("continue answer: \(answer?["type"].textValue ?? "none")")
        guard answer?["type"] == "takeover-state" else { return }
        took[key] = LocalFiles.now()
        let live = answer!["body"]["live"]
        guard let scroll = live.isNull ? MacPages.scroll(answer!["body"]["item"]["scroll"].string) : live else { return }
        if let view = tab.webView, Self.pageKey(view.url) == key, !view.isLoading { LivePages.shared.apply(view, scroll) }
        else { pendingScroll[tab.id] = scroll }
        sentPresence = ""
        await publishPresence()
    }

    // MARK: Send to your Mac

    /// Your Macs' names, for "Send to …": from their tabs states, else their records.
    var macNames: [String] {
        var names: [String] = []
        for mac in macs where mac["phone"].bool != true {
            if let name = mac["name"].string, !name.isEmpty, !names.contains(name) { names.append(name) }
        }
        if names.isEmpty {
            for value in PhoneRecordSync.shared.devices.values {
                if let name = value["name"]?.stringValue, !name.isEmpty, value["device"]?.stringValue != "iPhone", !names.contains(name) { names.append(name) }
            }
        }
        return names.sorted()
    }

    /// Whether Send to Mac can be offered: paired, with "Show iPhone tabs on your Mac" on.
    var canSend: Bool { active }

    /// What "Send to …" says: the Mac's name, or "Your Macs" with more than one
    /// (each Mac shows the iPhone container, so a sent page is on all of them).
    var sendTitle: String {
        let names = macNames
        return names.count == 1 ? "Send to \(names[0])" : "Send to Your Macs"
    }

    /// Sends a page to your Macs: it joins the phone's synced tree, so each Mac
    /// opens it, unloaded, in its iPhone container; the phone doesn't keep it
    /// open (`closing`, a page here, closes). Says so, with Undo.
    func send(_ url: URL, title: String, closing tab: BrowserTab? = nil) {
        guard active, Self.syncable(url.absoluteString), let browser else { return }
        let text = url.absoluteString
        if sentToMac.contains(where: { $0["url"].string == text }) { return }
        let item: JSON = ["url": .string(text), "title": .string(String(title.prefix(300))), "at": .number(LocalFiles.now())]
        sentToMac.append(item)
        saved["sentToMac"] = .array(sentToMac)
        save()
        var closed: [(BrowserTab, Int)] = []
        if let tab, let index = browser.tabs.firstIndex(where: { $0.id == tab.id }) {
            closed = [(tab, index)]
            browser.putAway([tab.id])
        } else {
            changed()
        }
        log.append("sent \(text)")
        let words = sendTitle.replacingOccurrences(of: "Send to ", with: "Sent to ")
        LimaToast.shared.show(words, detail: title.isEmpty ? MacPages.site(text) : title) { [weak self] in
            guard let self else { return }
            self.sentToMac.removeAll { $0["url"].string == text }
            self.saved["sentToMac"] = .array(self.sentToMac)
            self.save()
            if closed.isEmpty { self.changed() } else { browser.putBack(closed) }
        }
    }
}
