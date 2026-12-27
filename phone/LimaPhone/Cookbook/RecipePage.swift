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

struct RecipePageContent: View {
    let page: RecipePageController
    var onDelete: () -> Void
    /// The Cookbook's shopping list (the book's contents only).
    var onShoppingList: (() -> Void)?
    private let store = CookbookStore.shared

    var body: some View {
        @Bindable var page = page
        // A found recipe runs under the home indicator (phone-cookbook.css pads
        // it); the book sits on its desk above the tab bar.
        WebViewHost(view: page.webView)
            .ignoresSafeArea(.container, edges: page.inBook ? [] : .bottom)
            .background(page.inBook ? Theme.bookDesk : Theme.page)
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
            .onChange(of: page.removed) { _, removed in if removed && !page.inBook { onDelete() } }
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
        if page.inBook && page.view != "contents" && !page.cooking {
            // The book's ‹ Contents: back through the pages to the front.
            ToolbarItem(placement: .topBarLeading) {
                Button { page.back() } label: {
                    Label("Contents", systemImage: "chevron.backward").labelStyle(.titleAndIcon)
                }
                .accessibilityLabel("Contents")
            }
        }
        if page.inBook && page.view != "recipe", let onShoppingList {
            ToolbarItem(placement: .topBarTrailing) {
                Button(action: onShoppingList) {
                    Image(systemName: store.shopping.recipes.isEmpty ? "cart" : "cart.fill")
                }
                .accessibilityLabel("Shopping List")
            }
        }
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
            if page.saved && (!page.inBook || page.view == "recipe") {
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
    static func url(for id: String?, book: Bool = false, cook: Bool = false) -> URL {
        var parts = URLComponents(string: "\(ModuleHost.scheme)://lima/cookbook.html")!
        parts.queryItems = [URLQueryItem(name: "view", value: "cookbook")]
        if book { parts.queryItems?.append(URLQueryItem(name: "book", value: "1")) }
        if let id { parts.queryItems?.append(URLQueryItem(name: "recipe", value: id)) }
        if cook, id != nil { parts.queryItems?.append(URLQueryItem(name: "cook", value: "1")) }
        return parts.url!
    }

    /// The whole Cookbook as the Mac's book, one page at a time, for the
    /// Cookbook tab: its contents, chapters, search and recipes, turned by hand.
    static func book(opening id: String? = nil, cook: Bool = false, store: CookbookStore = .shared) -> RecipePageController {
        RecipePageController(id: id, bridge: RecipePageBridge(store: store), foundOnPage: false, inBook: true, cook: cook)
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
    /// The recipe on the page (in the book, the one open, or "" on its other pages).
    private(set) var recipeID: String
    let foundOnPage: Bool
    /// The whole book (the Cookbook tab), rather than one recipe.
    let inBook: Bool
    /// What the book shows: contents, pages (a chapter), search or recipe.
    private(set) var view = "recipe"
    private(set) var ready = false
    @ObservationIgnored private var waiting: String?
    @ObservationIgnored private var visible = false
    private(set) var cooking = false
    private(set) var saved: Bool
    private(set) var removed = false
    var askingDelete = false
    var saveError: String?
    @ObservationIgnored private var deleteAnswer: CheckedContinuation<Bool, Never>?

    private init(id: String?, bridge: RecipePageBridge, foundOnPage: Bool, inBook: Bool = false, cook: Bool = false) {
        self.recipeID = id ?? ""
        self.bridge = bridge
        self.foundOnPage = foundOnPage
        self.inBook = inBook
        if inBook { view = id == nil ? "contents" : "recipe" }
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
        // The book's pages scroll on their own; the book itself stays put.
        if inBook {
            view.scrollView.isScrollEnabled = false
            view.scrollView.bounces = false
        }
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
        view.load(URLRequest(url: Self.url(for: id, book: inBook, cook: cook)))
    }

    var record: JSON? { bridge.pending ?? (recipeID.isEmpty ? nil : bridge.store.record(recipeID)) }
    var title: String {
        if inBook && view != "recipe" { return "Cookbook" }
        return record?["title"].string ?? "Recipe"
    }
    var sourceURL: URL? {
        guard let text = record?["recipe"]["source"]["url"].string, let url = URL(string: text), url.scheme?.hasPrefix("http") == true else { return nil }
        return url
    }

    func appeared() {
        visible = true
        bridge.watch()
    }

    /// The app is leaving the page: what's left to save is saved (the page's
    /// `pagehide`), then the page stops hearing changes, unless it's back by then.
    func leave() {
        visible = false
        webView.evaluateJavaScript("window.limaPhoneLeave?.()", completionHandler: nil)
        Task { @MainActor [weak self] in
            try? await Task.sleep(for: .seconds(1))
            guard let self, !self.visible else { return }
            self.bridge.stop()
        }
    }

    /// The book's ‹ Contents: the page turns back to its contents (or out of its search).
    func back() {
        webView.evaluateJavaScript("window.limaPhoneBook?.back()", completionHandler: nil)
    }

    /// Opens a recipe in the book (a `lima://recipe/<id>` link, Search): a turn to
    /// its card when it's on the page you're on, else the book opens at it.
    func open(_ id: String) {
        guard inBook, LocalFiles.safeID(id) else { return }
        guard ready else { waiting = id; return }
        if view == "recipe" && recipeID == id { return }
        webView.evaluateJavaScript("window.limaPhoneBook?.open(\(JSON.string(id).text)) === true") { [weak self] result, _ in
            MainActor.assumeIsolated {
                guard let self, (result as? Bool) != true else { return }
                self.ready = false
                self.webView.load(URLRequest(url: Self.url(for: id, book: true)))
            }
        }
    }

    /// Opens a recipe in Cook along, whose run Siri has started. On that recipe and
    /// cooking already, the page follows the run by itself.
    func cook(_ id: String) {
        guard inBook, LocalFiles.safeID(id), !(cooking && recipeID == id) else { return }
        waiting = nil
        // The page's last changes are kept first.
        webView.evaluateJavaScript("window.limaPhoneLeave?.()") { [weak self] _, _ in
            MainActor.assumeIsolated {
                guard let self else { return }
                self.ready = false
                self.webView.load(URLRequest(url: Self.url(for: id, book: true, cook: true)))
            }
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
                webView.load(URLRequest(url: Self.url(for: id, book: inBook)))
            }
        } catch {
            saveError = error.localizedDescription
        }
    }

    fileprivate func pageSaid(_ body: Any) {
        guard let message = body as? [String: Any] else { return }
        #if DEBUG
        if let error = message["error"] as? String { NSLog("Cookbook page: %@", error) }
        #endif
        if let cooking = message["cooking"] as? Bool { self.cooking = cooking }
        // The book says what's open as you turn its pages.
        if inBook, let view = message["view"] as? String {
            self.view = view
            if view == "recipe", let id = message["recipe"] as? String, LocalFiles.safeID(id) { recipeID = id }
            else if view != "recipe" { recipeID = "" }
        }
        if message["ready"] as? Bool == true {
            ready = true
            if let id = waiting {
                waiting = nil
                open(id)
            }
        }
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
        ready = false
        // The page keeps its own address on what's open (phone-cookbook-page.js).
        let here = webView.url.flatMap { $0.scheme == ModuleHost.scheme ? $0 : nil }
        webView.load(URLRequest(url: inBook ? here ?? Self.url(for: nil, book: true) : Self.url(for: recipeID)))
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
