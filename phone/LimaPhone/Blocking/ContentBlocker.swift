import Foundation
import WebKit
import os

/// Lima's ad and tracker blocking on the phone: uBlock Origin's lists (the ones
/// the Mac uses), compiled at build time into WebKit content rules by
/// phone/scripts/content_rules.py and into WebKit's own form here, once.
@MainActor
final class ContentBlocker {
    static let shared = ContentBlocker()
    private static let log = Logger(subsystem: "dev.lima.phone", category: "blocking")

    struct Manifest: Decodable {
        struct Entry: Decodable { let id: String; let file: String; let rules: Int; let hash: String }
        let format: Int
        let source: String
        let lists: [Entry]
    }

    private var loading: Task<[WKContentRuleList], Never>?

    nonisolated static var folder: URL? { Bundle.main.resourceURL?.appendingPathComponent("ContentRules", isDirectory: true) }

    static var manifest: Manifest? {
        guard let url = folder?.appendingPathComponent("manifest.json"),
              let data = try? Data(contentsOf: url) else { return nil }
        return try? JSONDecoder().decode(Manifest.self, from: data)
    }

    /// The compiled lists. The first call after an install or update compiles them
    /// (a few seconds); after that WebKit's store hands them back at once.
    func ruleLists() async -> [WKContentRuleList] {
        if let loading { return await loading.value }
        let task = Task { await Self.load() }
        loading = task
        return await task.value
    }

    private static func load() async -> [WKContentRuleList] {
        guard let manifest, let folder, let store = WKContentRuleListStore.default() else {
            log.error("no content rules in the app")
            return []
        }
        var lists: [WKContentRuleList] = []
        var keep: Set<String> = []
        for entry in manifest.lists {
            let identifier = "lima-\(entry.id)-\(entry.hash)"
            keep.insert(identifier)
            if let list = try? await store.contentRuleList(forIdentifier: identifier) {
                lists.append(list)
                continue
            }
            let started = Date()
            do {
                let json = try String(contentsOf: folder.appendingPathComponent(entry.file), encoding: .utf8)
                if let list = try await store.compileContentRuleList(forIdentifier: identifier, encodedContentRuleList: json) {
                    lists.append(list)
                    log.notice("compiled \(entry.id, privacy: .public): \(entry.rules) rules in \(Date().timeIntervalSince(started), format: .fixed(precision: 1))s")
                }
            } catch {
                log.error("\(entry.id, privacy: .public) didn't compile: \(error.localizedDescription, privacy: .public)")
            }
        }
        // Lists from an older build of Lima.
        for old in (await store.availableIdentifiers() ?? []) where old.hasPrefix("lima-") && !keep.contains(old) {
            try? await store.removeContentRuleList(forIdentifier: old)
        }
        return lists
    }
}

/// Ad blocking for every page: the content rules, and a quiet count of what they stopped.
struct AdBlocking: PageFeature {
    func install(into config: WKWebViewConfiguration) async {
        let controller = config.userContentController
        for list in await ContentBlocker.shared.ruleLists() { controller.add(list) }
        if let source = Bundle.main.url(forResource: "blocked-count", withExtension: "js")
            .flatMap({ try? String(contentsOf: $0, encoding: .utf8) }) {
            controller.addUserScript(WKUserScript(source: source, injectionTime: .atDocumentStart,
                                                  forMainFrameOnly: false, in: .defaultClient))
            controller.add(BlockedCounter.shared, contentWorld: .defaultClient, name: BlockedCounter.handlerName)
        }
    }
}
