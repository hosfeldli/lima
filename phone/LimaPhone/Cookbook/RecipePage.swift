import SwiftUI
import UIKit
import WebKit

/// A recipe on the phone is the Mac's own Cookbook page: cookbook.js, recipe-view.js
/// and cookbook.css, copied unchanged by phone/scripts/shared_js.py and shown in a web
/// view from `lima-module://lima/cookbook.html` (ModuleScheme). Its `window.lima`
/// calls are answered by `RecipePageBridge`, and phone-cookbook.css lays it out for a
/// phone. Around it, only what iOS needs: the navigation bar, Share, Save to Cookbook
/// for a recipe found on a page, the shopping list, and asking before a delete.
///
/// Cook along is the Mac's too, one step at a time, large; while it's on, the bars
/// navigation bar steps aside and the screen stays on. (The tab bar stays: hiding
/// it from a pushed view made the tab view lose its place.)
struct RecipePage: View {
    enum Source: Equatable {
        /// A recipe in the Cookbook.
        case saved(String)
        /// A recipe found on a page (recipe.sys.mjs `recipeFrom`), maybe saved already.
        case found(JSON)
    }

    let source: Source
    /// Called once the recipe has been deleted.
    var onDelete: (() -> Void)?

    @State private var page: RecipePageController?
    @State private var failure: String?
    @Environment(\.dismiss) private var dismiss

    var body: some View {
        Group {
            if let page {
                RecipePageContent(page: page, onDelete: { if let onDelete { onDelete() } else { dismiss() } })
            } else if let failure {
                ContentUnavailableView("This recipe didn't open", systemImage: "exclamationmark.triangle", description: Text(failure))
            } else {
                ProgressView().frame(maxWidth: .infinity, maxHeight: .infinity)
            }
        }
        .task {
            guard page == nil else { return }
            do { page = try await RecipePageController.open(source) } catch { failure = error.localizedDescription }
        }
    }
}

private struct RecipePageContent: View {
    let page: RecipePageController
    var onDelete: () -> Void
    private let store = CookbookStore.shared

    var body: some View {
        @Bindable var page = page
        // The page runs under the home indicator (phone-cookbook.css pads it).
        WebViewHost(view: page.webView)
            .ignoresSafeArea(.container, edges: .bottom)
            .background(Color(uiColor: .systemBackground))
            .navigationTitle(page.cooking ? "" : page.title)
            .navigationBarTitleDisplayMode(.inline)
            .toolbar(page.cooking ? .hidden : .automatic, for: .navigationBar)
            .animation(.easeInOut(duration: 0.25), value: page.cooking)
            .toolbar { toolbar }
            .onChange(of: page.cooking) { _, cooking in
                // The screen stays on while you cook.
                UIApplication.shared.isIdleTimerDisabled = cooking
            }
            .onAppear { page.appeared() }
            .onDisappear {
                UIApplication.shared.isIdleTimerDisabled = false
                page.leave()
            }
            .onChange(of: page.removed) { _, removed in if removed { onDelete() } }
            .confirmationDialog("Delete this recipe from the Cookbook?", isPresented: $page.askingDelete, titleVisibility: .visible) {
                Button("Delete Recipe", role: .destructive) { page.answerDelete(true) }
                Button("Cancel", role: .cancel) { page.answerDelete(false) }
            }
            .onChange(of: page.askingDelete) { _, asking in if !asking { page.answerDelete(false) } }
            .alert("The recipe wasn't saved", isPresented: .constant(page.saveError != nil), presenting: page.saveError) { _ in
                Button("OK") { page.saveError = nil }
            } message: { Text($0) }
    }

    @ToolbarContentBuilder
    private var toolbar: some ToolbarContent {
        if !page.saved {
            ToolbarItem(placement: .confirmationAction) {
                Button {
                    page.save()
                } label: {
                    Text("Save to Cookbook").bold()
                }
            }
        } else if page.foundOnPage {
            ToolbarItem(placement: .confirmationAction) {
                Image(systemName: "checkmark.circle.fill")
                    .foregroundStyle(.secondary)
                    .accessibilityLabel("In your Cookbook")
            }
        }
        ToolbarItemGroup(placement: .topBarTrailing) {
            if let url = page.sourceURL {
                ShareLink(item: url, subject: Text(page.title)) { Image(systemName: "square.and.arrow.up") }
                    .accessibilityLabel("Share")
            }
            if page.saved {
                let id = page.recipeID
                Button {
                    store.toggleShopping(id)
                } label: {
                    Image(systemName: store.isShopping(id) ? "cart.fill.badge.minus" : "cart.badge.plus")
                }
                .accessibilityLabel(store.isShopping(id) ? "Remove from Shopping List" : "Add to Shopping List")
            }
        }
    }
}

/// One recipe page: its web view, its bridge, and what the app shows around it.
@Observable
@MainActor
final class RecipePageController: NSObject {
    static func url(for id: String) -> URL {
        var parts = URLComponents(string: "\(ModuleHost.scheme)://lima/cookbook.html")!
        parts.queryItems = [URLQueryItem(name: "view", value: "cookbook"), URLQueryItem(name: "recipe", value: id)]
        return parts.url!
    }

    /// The page for a source: a saved recipe, or a found one (already saved, or held unsaved).
    static func open(_ source: RecipePage.Source, store: CookbookStore = .shared) async throws -> RecipePageController {
        switch source {
        case .saved(let id):
            guard store.record(id) != nil else { throw RecipePageBridge.Failure.invalid("That recipe isn't in the Cookbook any more.") }
            return RecipePageController(id: id, bridge: RecipePageBridge(store: store), foundOnPage: false)
        case .found(let recipe):
            if let existing = store.record(fromPage: recipe["source"]["url"].textValue), let id = existing["id"].string {
                return RecipePageController(id: id, bridge: RecipePageBridge(store: store), foundOnPage: true)
            }
            let record = try await ModuleHost.shared.call("phone-cookbook.js", "record", [recipe, .number(LocalFiles.now())])
            guard let id = record["id"].string else { throw RecipePageBridge.Failure.invalid("That recipe's id isn't valid.") }
            return RecipePageController(id: id, bridge: RecipePageBridge(store: store, pending: record), foundOnPage: true)
        }
    }

    let bridge: RecipePageBridge
    let webView: WKWebView
    private(set) var recipeID: String
    let foundOnPage: Bool
    private(set) var cooking = false
    private(set) var saved: Bool
    private(set) var removed = false
    var askingDelete = false
    var saveError: String?
    @ObservationIgnored private var deleteAnswer: CheckedContinuation<Bool, Never>?

    private init(id: String, bridge: RecipePageBridge, foundOnPage: Bool) {
        self.recipeID = id
        self.bridge = bridge
        self.foundOnPage = foundOnPage
        self.saved = bridge.isSaved
        let config = WKWebViewConfiguration()
        config.setURLSchemeHandler(ModuleScheme(), forURLScheme: ModuleHost.scheme)
        config.websiteDataStore = .nonPersistent()
        config.defaultWebpagePreferences.preferredContentMode = .mobile
        if let script = Bundle.main.url(forResource: "phone-bridge", withExtension: "js").flatMap({ try? String(contentsOf: $0, encoding: .utf8) }) {
            config.userContentController.addUserScript(WKUserScript(source: script, injectionTime: .atDocumentStart, forMainFrameOnly: true, in: .page))
        }
        config.userContentController.addScriptMessageHandler(RecipePageMessages(bridge: bridge), contentWorld: .page, name: "lima")
        let view = WKWebView(frame: .zero, configuration: config)
        view.isOpaque = false
        view.backgroundColor = .clear
        view.scrollView.backgroundColor = .clear
        view.allowsLinkPreview = false
        view.accessibilityIdentifier = "recipe-page"
        #if DEBUG
        view.isInspectable = true
        #endif
        webView = view
        super.init()
        config.userContentController.add(PageMessages(page: self), name: "limaPage")
        view.navigationDelegate = self
        view.uiDelegate = self
        bridge.emit = { [weak view] event in
            view?.evaluateJavaScript("window.limaPhoneEvent?.(\(event.text))", completionHandler: nil)
        }
        bridge.onOpen = { url in UIApplication.shared.open(url) }
        bridge.onRemoved = { [weak self] in self?.removed = true }
        bridge.confirmRemove = { [weak self] in
            guard let self else { return false }
            return await withCheckedContinuation { continuation in
                self.deleteAnswer?.resume(returning: false)
                self.deleteAnswer = continuation
                self.askingDelete = true
            }
        }
        view.load(URLRequest(url: Self.url(for: id)))
    }

    var record: JSON? { bridge.pending ?? bridge.store.record(recipeID) }
    var title: String { record?["title"].string ?? "Recipe" }
    var sourceURL: URL? {
        guard let text = record?["recipe"]["source"]["url"].string, let url = URL(string: text), url.scheme?.hasPrefix("http") == true else { return nil }
        return url
    }

    func appeared() { bridge.watch() }

    /// The app is leaving the page: what's left to save is saved (the page's
    /// `pagehide`), then the page stops hearing changes.
    func leave() {
        webView.evaluateJavaScript("window.limaPhoneLeave?.()", completionHandler: nil)
        let bridge = bridge
        Task { @MainActor in
            try? await Task.sleep(for: .seconds(1))
            bridge.stop()
        }
    }

    func answerDelete(_ yes: Bool) {
        askingDelete = false
        deleteAnswer?.resume(returning: yes)
        deleteAnswer = nil
    }

    /// Save to Cookbook: the recipe as it's been left on the page.
    func save() {
        // The page's last changes first (its own save waits 0.6 s).
        webView.evaluateJavaScript("window.limaPhoneLeave?.()") { [weak self] _, _ in
            Task { @MainActor in
                try? await Task.sleep(for: .milliseconds(300))
                self?.finishSave()
            }
        }
    }

    private func finishSave() {
        do {
            guard let kept = try bridge.save() else { return }
            saved = true
            UINotificationFeedbackGenerator().notificationOccurred(.success)
            // Already in the Cookbook under another id: show that one.
            if let id = kept["id"].string, id != recipeID {
                recipeID = id
                webView.load(URLRequest(url: Self.url(for: id)))
            }
        } catch {
            saveError = error.localizedDescription
        }
    }

    fileprivate func pageSaid(_ body: Any) {
        guard let message = body as? [String: Any] else { return }
        if let cooking = message["cooking"] as? Bool { self.cooking = cooking }
    }
}

extension RecipePageController: WKNavigationDelegate, WKUIDelegate {
    /// The page itself loads; a link out of it opens in the browser.
    func webView(_ webView: WKWebView, decidePolicyFor action: WKNavigationAction) async -> WKNavigationActionPolicy {
        guard let url = action.request.url else { return .cancel }
        if url.scheme == ModuleHost.scheme { return .allow }
        if ["http", "https"].contains(url.scheme?.lowercased() ?? "") { _ = await UIApplication.shared.open(url) }
        return .cancel
    }

    /// "Original on …" opens a new window on the Mac: here, the browser.
    func webView(_ webView: WKWebView, createWebViewWith configuration: WKWebViewConfiguration, for action: WKNavigationAction,
                 windowFeatures: WKWindowFeatures) -> WKWebView? {
        if let url = action.request.url, ["http", "https"].contains(url.scheme?.lowercased() ?? "") { UIApplication.shared.open(url) }
        return nil
    }

    /// If WebKit ends the page's process, the page opens again where it was.
    func webViewWebContentProcessDidTerminate(_ webView: WKWebView) {
        cooking = false
        webView.load(URLRequest(url: Self.url(for: recipeID)))
    }
}

/// The page's own messages (phone-cookbook-page.js): Cook along on or off.
/// Holds the page weakly, so the web view doesn't keep it alive.
private final class PageMessages: NSObject, WKScriptMessageHandler {
    weak var page: RecipePageController?
    init(page: RecipePageController) { self.page = page }

    func userContentController(_ controller: WKUserContentController, didReceive message: WKScriptMessage) {
        MainActor.assumeIsolated { page?.pageSaid(message.body) }
    }
}
