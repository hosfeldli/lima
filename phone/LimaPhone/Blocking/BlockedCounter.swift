import Foundation
import WebKit

/// Counts what Lima blocked on each page. WebKit doesn't say which loads its
/// content rules stopped, so each frame reports the loads that failed
/// (blocked-count.js) and the ones to a blocked host are counted.
@MainActor
final class BlockedCounter: NSObject, WKScriptMessageHandler {
    static let shared = BlockedCounter()
    static let handlerName = "limaBlocked"

    private final class Page {
        var urls: Set<String> = []
        var onChange: ((Int) -> Void)?
    }

    private let pages = NSMapTable<WKWebView, Page>.weakToStrongObjects()
    private var hosts: Set<String>?
    private var loadingHosts: Task<Set<String>, Never>?

    /// Tells `onChange` the count for `view`'s page whenever it changes.
    func observe(_ view: WKWebView, onChange: @escaping (Int) -> Void) {
        page(for: view).onChange = onChange
    }

    func count(for view: WKWebView) -> Int { pages.object(forKey: view)?.urls.count ?? 0 }

    /// A new page started in `view`.
    func reset(_ view: WKWebView) {
        let page = page(for: view)
        guard !page.urls.isEmpty else { return }
        page.urls = []
        page.onChange?(0)
    }

    private func page(for view: WKWebView) -> Page {
        if let page = pages.object(forKey: view) { return page }
        let page = Page()
        pages.setObject(page, forKey: view)
        return page
    }

    func userContentController(_ controller: WKUserContentController, didReceive message: WKScriptMessage) {
        guard let view = message.webView, let urls = message.body as? [String], !urls.isEmpty else { return }
        Task {
            let hosts = await blockedHosts()
            let page = page(for: view)
            let before = page.urls.count
            for text in urls.prefix(200) {
                guard let host = URL(string: text)?.host()?.lowercased(), Self.matches(host, in: hosts) else { continue }
                page.urls.insert(text)
            }
            if page.urls.count != before { page.onChange?(page.urls.count) }
        }
    }

    /// Whether `host` or a domain it's under is in `hosts`.
    nonisolated static func matches(_ host: String, in hosts: Set<String>) -> Bool {
        var name = Substring(host)
        while true {
            if hosts.contains(String(name)) { return true }
            guard let dot = name.firstIndex(of: ".") else { return false }
            name = name[name.index(after: dot)...]
            if !name.contains(".") { return false }
        }
    }

    private func blockedHosts() async -> Set<String> {
        if let hosts { return hosts }
        let task = loadingHosts ?? Task.detached(priority: .utility) {
            guard let url = ContentBlocker.folder?.appendingPathComponent("hosts.txt"),
                  let text = try? String(contentsOf: url, encoding: .utf8) else { return Set<String>() }
            return Set(text.split(separator: "\n").map(String.init))
        }
        loadingHosts = task
        let loaded = await task.value
        hosts = loaded
        return loaded
    }
}
