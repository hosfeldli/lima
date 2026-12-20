import Foundation

/// What each part of Lima teaches the models and asks of them.
extension LearningEngine {
    // MARK: Folder placement (Cleanup)

    /// You filed a tab into `folder`. When it came out of a folder Lima had
    /// placed it in (`wrong`), that's a correction: the wrong folder loses
    /// what the tab's features had given it.
    @discardableResult
    public func fileTab(url: String, title: String, folder: String, folderName: String, wrong: String? = nil) -> LearningEvent? {
        let features = Features.tab(url: url, title: title)
        var changes = features.map { (context: $0.key, label: folder, amount: 1.0) }
        if let wrong, wrong != folder { changes += features.map { (context: $0.key, label: wrong, amount: -1.0) } }
        let what = title.isEmpty ? Features.host(url) : title
        return learn(.placement, kind: wrong == nil ? .taught : .corrected,
                     summary: wrong == nil ? "Filed “\(what)” in \(folderName)" : "Moved “\(what)” to \(folderName) instead of \(name("placement:\(wrong!)") ?? "another folder")",
                     changes, names: ["placement:\(folder)": folderName])
    }

    /// You undid a Cleanup that filed this tab into `folder` by what Lima
    /// learned: the folder loses what the tab's features had given it.
    @discardableResult
    public func unfileTab(url: String, title: String, folder: String) -> LearningEvent? {
        let features = Features.tab(url: url, title: title)
        let what = title.isEmpty ? Features.host(url) : title
        return learn(.placement, kind: .corrected, summary: "Undid filing “\(what)” in \(name("placement:\(folder)") ?? "a folder")",
                     features.map { (context: $0.key, label: folder, amount: -1.0) })
    }

    /// The folder each tab belongs in, among `folders` (id → name), for the
    /// tabs Lima is confident about. Others are left to the rules.
    public func placements(_ tabs: [(id: String, url: String, title: String)], folders: [String: String]) -> [String: Placement] {
        guard enabled, !folders.isEmpty else { return [:] }
        // Placements learned on another Mac name their folder ("@Name"):
        // they count for this Mac's folder of that name (RecordSync.swift).
        var byName: [String: String] = [:]
        for (id, name) in folders where !name.isEmpty { byName["@" + name.lowercased()] = byName["@" + name.lowercased()] ?? id }
        var out: [String: Placement] = [:]
        for tab in tabs {
            guard var placement = predict(.placement, Features.tab(url: tab.url, title: tab.title), allowed: Set(folders.keys).union(byName.keys)) else { continue }
            if let id = byName[placement.label] { placement.label = id }
            out[tab.id] = placement
        }
        return out
    }

    // MARK: Search and commands

    /// You chose `key` (titled `title`) after typing `query`.
    @discardableResult
    public func chooseResult(query: String, key: String, title: String = "") -> LearningEvent? {
        let words = Features.query(query)
        guard !words.isEmpty, key.count <= 512 else { return nil }
        return learn(.search, summary: "Chose “\(title.isEmpty ? key : title)” for “\(words)”", [(context: words, label: key, amount: 1)],
                     names: title.isEmpty ? [:] : ["search:\(key)": title])
    }

    /// How much a result rises for these query words (the same scale the
    /// search ranking always used: log(1 + n) × 6).
    public func searchBoost(words: String, key: String) -> Double {
        guard enabled else { return 0 }
        let weight = weight(.search, words, key)
        return weight > 0 ? log1p(weight) * 6 : 0
    }

    /// Every learned boost for these words whose key starts with `prefix`.
    public func searchBoosts(words: String, prefix: String) -> [String: Double] {
        guard enabled else { return [:] }
        var out: [String: Double] = [:]
        for (label, weight) in labels(.search, words) where label.hasPrefix(prefix) {
            out[String(label.dropFirst(prefix.count))] = log1p(weight) * 6
        }
        return out
    }

    /// You ran command `id` after typing `query` in ⌘K.
    @discardableResult
    public func chooseCommand(query: String, id: String, title: String = "") -> LearningEvent? {
        let typed = String(query.lowercased().trimmingCharacters(in: .whitespaces).prefix(32))
        guard !typed.isEmpty, id.count <= 200 else { return nil }
        return learn(.command, summary: "Chose \(title.isEmpty ? id : title) for “\(typed)”", [(context: typed, label: id, amount: 1)],
                     names: title.isEmpty ? [:] : ["command:\(id)": title])
    }

    /// Boosts for commands when you've typed `query`: what you chose after
    /// typing this, or something this starts or continues.
    public func commandBoosts(query: String) -> [String: Double] {
        guard enabled else { return [:] }
        let typed = query.lowercased().trimmingCharacters(in: .whitespaces)
        guard !typed.isEmpty else { return [:] }
        var sums: [String: Double] = [:]
        for (context, label, weight, _) in associations(.command) where context.hasPrefix(typed) || typed.hasPrefix(context) {
            sums[label, default: 0] += context == typed ? weight : weight * 0.5
        }
        return sums.mapValues { (log1p($0) * 8 * 10).rounded() / 10 }
    }

    // MARK: Tab revisits (adaptive unloading)

    /// You came back to a tab from this site after leaving it in the background.
    @discardableResult
    public func revisited(url: String) -> LearningEvent? {
        let host = Features.host(url)
        guard !host.isEmpty else { return nil }
        return learn(.revisit, summary: "Came back to \(host)", [(context: "site:\(host)", label: "revisit", amount: 1)])
    }

    /// For each address, how likely you are to come back to it (0–1). The
    /// least likely unload first; nothing is ever closed.
    public func revisitScores(_ urls: [String]) -> [String: Double] {
        guard enabled else { return [:] }
        var out: [String: Double] = [:]
        for url in urls {
            let host = Features.host(url)
            guard !host.isEmpty else { continue }
            let value = strength(.revisit, "site:\(host)", "revisit")
            if value > 0 { out[url] = (value * 1000).rounded() / 1000 }
        }
        return out
    }

    // MARK: Browsing Rewind

    /// You brought these pages back from Browsing Rewind.
    @discardableResult
    public func restored(urls: [String]) -> LearningEvent? {
        let hosts = Array(Set(urls.map(Features.host).filter { !$0.isEmpty })).sorted().prefix(30)
        guard !hosts.isEmpty else { return nil }
        return learn(.session, summary: hosts.count == 1 ? "Brought back \(hosts[0])" : "Brought back \(hosts.count) sites",
                     hosts.map { (context: "site:\($0)", label: "restored", amount: 1) })
    }

    /// How much a Rewind session's sites are ones you bring back (0–1).
    public func sessionRelevance(hosts: [String]) -> Double {
        guard enabled else { return 0 }
        let values = Set(hosts).map { strength(.session, "site:\($0)", "restored", scale: 2) }.sorted(by: >)
        guard let top = values.first else { return 0 }
        // The strongest site, a little more when others in it are too.
        let rest = values.dropFirst().prefix(3).reduce(0, +) / 6
        return (min(1, top + rest) * 1000).rounded() / 1000
    }

    // MARK: Notes

    @discardableResult
    public func fileNote(title: String, body: String, folder: String) -> LearningEvent? {
        let features = Features.note(title: title, body: body)
        return learn(.noteFolder, summary: "Filed “\(title.isEmpty ? "a note" : title)” in \(folder)",
                     features.map { (context: $0.key, label: folder, amount: 1.0) })
    }

    @discardableResult
    public func tagNote(title: String, body: String, tag: String) -> LearningEvent? {
        let clean = String(tag.trimmingCharacters(in: .whitespaces).prefix(60))
        guard !clean.isEmpty else { return nil }
        return learn(.noteTag, summary: "Tagged “\(title.isEmpty ? "a note" : title)” \(clean)",
                     Features.note(title: title, body: body).map { (context: $0.key, label: clean, amount: 1.0) })
    }

    /// A folder and tags for a note, when Lima is confident.
    public func noteSuggestions(title: String, body: String, folder current: String?, tags: [String]) -> (folder: Placement?, tags: [Placement]) {
        guard enabled else { return (nil, []) }
        let features = Features.note(title: title, body: body)
        var folder = predict(.noteFolder, features, evidence: 1.2, confidence: 0.55)
        if folder?.label == current { folder = nil }
        let have = Set(tags.map { $0.lowercased() })
        return (folder, suggestions(.noteTag, features, minimum: 1.2).filter { !have.contains($0.label.lowercased()) })
    }

    // MARK: Mini Lima: Quick or Kept

    /// The least evidence (two choices) and share a Mini Lima mode needs
    /// before Lima opens a page that way.
    public static let miniModeEvidence = 1.8
    public static let miniModeConfidence = 0.7

    static func miniFeatures(app: String?, url: String) -> [Feature] {
        var out: [Feature] = []
        if let app, !app.isEmpty { out.append(Feature("app:\(String(app.prefix(120)))", 1)) }
        let host = Features.host(url)
        if !host.isEmpty { out.append(Feature("site:\(host)", 1)) }
        return out
    }

    /// You chose Quick or Kept for a Mini Lima page (Keep, or Quick after
    /// it opened Kept), or put a Quick page away with Esc (`amount` 0.25).
    /// `corrected`: Lima had opened it the other way because of what it
    /// learned, so that way loses what this page's app and site gave it.
    @discardableResult
    public func chooseMiniMode(app: String?, appName: String?, url: String, mode: String, amount: Double = 1, corrected: Bool = false) -> LearningEvent? {
        guard mode == "quick" || mode == "kept" else { return nil }
        let features = Self.miniFeatures(app: app, url: url)
        guard !features.isEmpty else { return nil }
        let other = mode == "kept" ? "quick" : "kept"
        var changes = features.map { (context: $0.key, label: mode, amount: max(0.1, min(amount, 1))) }
        if corrected { changes += features.map { (context: $0.key, label: other, amount: -1.0) } }
        let source = appName.flatMap { $0.isEmpty ? nil : $0 } ?? Features.host(url)
        var names: [String: String] = [:]
        if let app, !app.isEmpty, let appName, !appName.isEmpty { names["app:\(String(app.prefix(120)))"] = appName }
        let summary = mode == "kept" ? "Kept a Mini Lima page from \(source)" : "Let a Mini Lima page from \(source) go"
        return learn(.miniMode, kind: corrected ? .corrected : .taught, summary: summary, changes, names: names)
    }

    /// How to open a Mini Lima page from `app` (bundle id) at `url`: "kept"
    /// or "quick", when Lima is confident; nil means "your setting".
    public func miniMode(app: String?, url: String) -> Placement? {
        guard enabled else { return nil }
        return predict(.miniMode, Self.miniFeatures(app: app, url: url), evidence: Self.miniModeEvidence, confidence: Self.miniModeConfidence)
    }

    // MARK: Where links open (routing)

    /// What each routing label reads as.
    public static let routeNames = ["glance": "Glance", "mini": "Mini Lima", "tab": "a full tab"]
    public static let routeEvidence = 1.8
    public static let routeConfidence = 0.65

    /// You read a page from this site in Glance (and closed it there), kept
    /// or saved it in Mini Lima, or made it a full tab (a Glance opened as a
    /// tab, Open in Lima from Mini Lima). `from`: where it was before you
    /// moved it, which loses what this site gave it.
    @discardableResult
    public func routed(url: String, to: String, from: String? = nil) -> LearningEvent? {
        let host = Features.host(url)
        guard !host.isEmpty, Self.routeNames[to] != nil else { return nil }
        var changes = [(context: "site:\(host)", label: to, amount: 1.0)]
        let moved = from.flatMap { Self.routeNames[$0] != nil && $0 != to ? $0 : nil }
        if let moved { changes.append((context: "site:\(host)", label: moved, amount: -1.0)) }
        let summary = moved == nil ? "Read \(host) in \(Self.routeNames[to]!)" : "Moved \(host) from \(Self.routeNames[moved!]!) to \(Self.routeNames[to]!)"
        return learn(.routing, kind: moved == nil ? .taught : .corrected, summary: summary, changes)
    }

    /// Where you usually read this site's links, when Lima is confident.
    public func route(url: String) -> Placement? {
        guard enabled else { return nil }
        let host = Features.host(url)
        guard !host.isEmpty else { return nil }
        return predict(.routing, [Feature("site:\(host)", 1)], evidence: Self.routeEvidence, confidence: Self.routeConfidence)
    }

    // MARK: Earlier versions

    /// Search selection counts saved before learning was a choice. They're
    /// kept (encrypted, as before) but count only while learning is on.
    public func seedSearch(_ selections: [String: Int]) {
        let time = Date().timeIntervalSince1970
        var changes: [(String, String, Double)] = []
        for (bucket, count) in selections {
            let parts = bucket.split(separator: "\u{1F}", maxSplits: 1).map(String.init)
            guard parts.count == 2, !parts[0].isEmpty, count > 0 else { continue }
            changes.append((parts[0], parts[1], Double(min(count, 50))))
        }
        seed(.search, changes, at: time)
    }
}
