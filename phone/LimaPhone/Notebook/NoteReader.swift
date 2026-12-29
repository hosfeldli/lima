import SwiftUI
import UIKit
import WebKit

/// Opens another note over this one (the Notebook pushes it); elsewhere, in the Notebook.
private struct OpenNoteKey: EnvironmentKey {
    static let defaultValue: @MainActor @Sendable (String) -> Void = { AppRouter.shared.open(.note($0)) }
}

extension EnvironmentValues {
    var openNote: @MainActor @Sendable (String) -> Void {
        get { self[OpenNoteKey.self] }
        set { self[OpenNoteKey.self] = newValue }
    }
}

/// A note as it looks: the Mac's own drawing code in a web view, from
/// `lima-module://lima/note.html` (ModuleScheme, phone-note-page.js). It's only ever
/// given the note's Markdown, and hands back edits of it: a ticked box, a value set.
/// It loads nothing from the network, and nothing in a note runs.
@MainActor
final class NoteReader: NSObject {
    /// A change made on the page: at `at` in the Markdown (UTF-16), `before` becomes `after`.
    struct Edit: Equatable {
        var at: Int
        var before: String
        var after: String

        /// The note with it made, or nil if the note has changed there meanwhile.
        func applied(to text: String) -> String? {
            let source = text as NSString
            let range = NSRange(location: at, length: (before as NSString).length)
            guard at >= 0, NSMaxRange(range) <= source.length, source.substring(with: range) == before else { return nil }
            return source.replacingCharacters(in: range, with: after)
        }
    }

    /// One page kept ready, so a note opens drawn. It holds no note while it waits.
    private static var spare: NoteReader?

    static func prepare() {
        if spare == nil { spare = NoteReader() }
    }

    static func take() -> NoteReader {
        defer { spare = nil }
        return spare ?? NoteReader()
    }

    let webView: WKWebView
    var onEdit: ((Edit) -> Void)?
    /// The text was tapped, at this place in the Markdown.
    var onWrite: ((Int) -> Void)?
    var onOpenNote: ((String) -> Void)?
    private let store: NotebookStore
    private var ready = false
    private var shown: (id: String, markdown: String)?
    /// Where to scroll to with the next show.
    private var place: Int?

    init(store: NotebookStore = .shared) {
        self.store = store
        let config = WKWebViewConfiguration()
        config.setURLSchemeHandler(ModuleScheme(), forURLScheme: ModuleHost.scheme)
        config.websiteDataStore = .nonPersistent()
        config.defaultWebpagePreferences.preferredContentMode = .mobile
        if let script = Bundle.main.url(forResource: "phone-bridge", withExtension: "js").flatMap({ try? String(contentsOf: $0, encoding: .utf8) }) {
            config.userContentController.addUserScript(WKUserScript(source: script, injectionTime: .atDocumentStart, forMainFrameOnly: true, in: .page))
        }
        let view = WKWebView(frame: CGRect(x: 0, y: 0, width: 390, height: 700), configuration: config)
        view.isOpaque = false
        view.backgroundColor = .clear
        view.scrollView.backgroundColor = .clear
        view.scrollView.alwaysBounceVertical = true
        view.allowsLinkPreview = false
        view.isFindInteractionEnabled = true
        view.accessibilityIdentifier = "note-view"
        #if DEBUG
        view.isInspectable = true
        #endif
        webView = view
        super.init()
        let messages = NoteReaderMessages(reader: self)
        config.userContentController.add(messages, name: "limaNote")
        config.userContentController.addScriptMessageHandler(messages, contentWorld: .page, name: "lima")
        view.navigationDelegate = self
        view.uiDelegate = self
        load()
    }

    private func load() {
        webView.load(URLRequest(url: URL(string: "\(ModuleHost.scheme)://lima/note.html")!))
    }

    /// Shows a note. The same one again redraws only what changed; `place` scrolls to
    /// there (coming back from the editor).
    func show(id: String, markdown: String, place: Int? = nil) {
        if let place { self.place = place }
        guard shown?.id != id || shown?.markdown != markdown || place != nil else { return }
        shown = (id, markdown)
        draw()
    }

    private func draw() {
        guard ready, let shown else { return }
        var note: [String: Any] = ["id": shown.id, "markdown": shown.markdown]
        if let place { note["at"] = place }
        place = nil
        webView.callAsyncJavaScript("limaNote.show(note)", arguments: ["note": note], in: nil, in: .page)
    }

    /// Where Edit starts: the end of what's on screen.
    func placeOnScreen() async -> Int {
        guard ready else { return 0 }
        return (try? await webView.callAsyncJavaScript("return limaNote.place()", contentWorld: .page) as? Int) ?? 0
    }

    func find() { webView.findInteraction?.presentFindNavigator(showingReplace: false) }

    /// Takes the note off the page: it's closing. The page waits for the next one, unless
    /// the note was locked, whose words go with it.
    func finish(locked: Bool) {
        onEdit = nil
        onWrite = nil
        onOpenNote = nil
        shown = nil
        place = nil
        webView.findInteraction?.dismissFindNavigator()
        if ready { webView.evaluateJavaScript("limaNote.clear()", completionHandler: nil) }
        if locked { webView.load(URLRequest(url: URL(string: "about:blank")!)) } else if ready, Self.spare == nil { Self.spare = self }
    }

    // MARK: What the page says

    fileprivate func pageSaid(_ body: Any) {
        guard let message = body as? [String: Any] else { return }
        #if DEBUG
        if let error = message["error"] as? String { NSLog("Note page: %@", error) }
        #endif
        if message["ready"] as? Bool == true {
            ready = true
            draw()
        }
        if let edit = message["edit"] as? [String: Any], edit["id"] as? String == shown?.id, let shown,
           let at = edit["at"] as? Int, let before = edit["before"] as? String, let after = edit["after"] as? String {
            let edit = Edit(at: at, before: before, after: after)
            if let next = edit.applied(to: shown.markdown) {
                // The page shows it already.
                self.shown = (shown.id, next)
                onEdit?(edit)
            } else {
                draw()
            }
        }
        if let at = message["write"] as? Int { onWrite?(at) }
        if let words = message["say"] as? String { LimaToast.shared.show(words) }
    }

    /// The page's `window.lima` calls (the Mac's code makes them), from the phone's own notes.
    func answer(kind: String, name: String, params: JSON) throws -> JSON {
        switch (kind, name) {
        case ("request", "notes.list"):
            return .array(store.list.map { note in
                ["id": .string(note.id), "title": .string(note.title), "trashed": false, "secured": .bool(note.isLocked)]
            })
        case ("request", "notes.get"):
            guard let note = store.note(params["id"].string ?? "") else { throw RecipePageBridge.Failure.invalid("That note isn't on this iPhone.") }
            return Self.json(note)
        case ("request", "notes.apply"):
            // Only "Add to shopping list" (lib.js) writes another note this way.
            guard let id = params["id"].string, let note = store.note(id), !note.isLocked,
                  let markdown = params["edits"].array?.first?["setMarkdown"]["_0"].string else {
                throw RecipePageBridge.Failure.invalid("That note can't be changed here.")
            }
            try store.save(id, markdown: markdown)
            return store.note(id).map(Self.json) ?? .null
        case ("browser", "createNote"):
            let note = try store.create(markdown: params["title"].string ?? "")
            return Self.json(note)
        case ("browser", "noteFolders"):
            return ["folders": []]
        case ("request", "notes.linkPreview"):
            // The Mac fetches the page's title; a note on the phone asks the web for nothing.
            guard let url = params["url"].string.flatMap(URL.init(string:)), let host = url.host() else { return .null }
            return ["title": .string(host.hasPrefix("www.") ? String(host.dropFirst(4)) : host), "description": .string(url.absoluteString), "site": ""]
        case ("phone", "openTab"):
            if let url = params["url"].string.flatMap(URL.init(string:)) { open(url) }
            return .null
        case ("phone", "copy"):
            UIPasteboard.general.string = params["text"].string
            return .null
        default:
            throw RecipePageBridge.Failure.invalid("That's on your Mac.")
        }
    }

    private static func json(_ note: Note) -> JSON {
        ["id": .string(note.id), "title": .string(note.title), "markdown": .string(note.markdown),
         "revision": .number(Double(note.revision)), "secured": .bool(note.isLocked), "trashed": .bool(note.trashedAt != nil)]
    }

    /// A link in the note: another note, or the web in Lima's own pages.
    func open(_ url: URL) {
        if url.scheme == "about" {
            // about:lima?note=<id>, the Mac's address for a note.
            let query = URLComponents(string: "lima://note?" + (url.absoluteString.split(separator: "?", maxSplits: 1).dropFirst().first ?? ""))
            if let id = query?.queryItems?.first(where: { $0.name == "note" })?.value, store.note(id) != nil { onOpenNote?(id) }
            else { LimaToast.shared.show("That page is on your Mac") }
        } else {
            AppRouter.shared.openWeb(url)
        }
    }
}

/// The reader's page on screen. Unlike WebViewHost it never gives the page no size
/// (SwiftUI starts views there): every letter would be a line, and WebKit keeps its
/// scrolling from there.
struct NoteReaderView: UIViewRepresentable {
    let reader: NoteReader

    func makeUIView(context: Context) -> Host { Host(reader.webView) }
    func updateUIView(_ host: Host, context: Context) {}

    final class Host: UIView {
        private let page: WKWebView

        init(_ page: WKWebView) {
            self.page = page
            super.init(frame: .zero)
            page.autoresizingMask = []
            addSubview(page)
        }

        required init?(coder: NSCoder) { nil }

        override func layoutSubviews() {
            super.layoutSubviews()
            if !bounds.isEmpty, page.superview === self { page.frame = bounds }
        }
    }
}

extension NoteReader: WKNavigationDelegate, WKUIDelegate {
    /// Only the page itself loads here; a link opens in Lima's pages.
    func webView(_ webView: WKWebView, decidePolicyFor action: WKNavigationAction) async -> WKNavigationActionPolicy {
        guard let url = action.request.url else { return .cancel }
        if url.scheme == ModuleHost.scheme ? url.path() == "/note.html" : url.absoluteString == "about:blank" { return .allow }
        if action.navigationType == .linkActivated { open(url) }
        return .cancel
    }

    func webView(_ webView: WKWebView, createWebViewWith configuration: WKWebViewConfiguration, for action: WKNavigationAction,
                 windowFeatures: WKWindowFeatures) -> WKWebView? {
        if let url = action.request.url { open(url) }
        return nil
    }

    /// The Mac's code asks before it makes a note a link names.
    func webView(_ webView: WKWebView, runJavaScriptConfirmPanelWithMessage message: String, initiatedByFrame frame: WKFrameInfo) async -> Bool {
        guard let screen = webView.window?.rootViewController?.topmost else { return false }
        return await withCheckedContinuation { answer in
            let alert = UIAlertController(title: nil, message: message, preferredStyle: .alert)
            alert.addAction(UIAlertAction(title: "Cancel", style: .cancel) { _ in answer.resume(returning: false) })
            alert.addAction(UIAlertAction(title: "OK", style: .default) { _ in answer.resume(returning: true) })
            screen.present(alert, animated: true)
        }
    }

    /// If WebKit ends the page's process, it draws the note again.
    func webViewWebContentProcessDidTerminate(_ webView: WKWebView) {
        ready = false
        load()
    }
}

/// The page's messages. Holds the reader weakly, so the web view doesn't keep it alive.
private final class NoteReaderMessages: NSObject, WKScriptMessageHandler, WKScriptMessageHandlerWithReply {
    weak var reader: NoteReader?
    init(reader: NoteReader) { self.reader = reader }

    func userContentController(_ controller: WKUserContentController, didReceive message: WKScriptMessage) {
        MainActor.assumeIsolated { reader?.pageSaid(message.body) }
    }

    @MainActor
    func userContentController(_ controller: WKUserContentController, didReceive message: WKScriptMessage) async -> (Any?, String?) {
        guard let reader, let body = message.body as? [String: Any], let kind = body["kind"] as? String, let name = body["name"] as? String else {
            return (nil, "Lima couldn't read that request.")
        }
        do {
            return (try reader.answer(kind: kind, name: name, params: JSON.parse(body["params"] as? String ?? "null")).text, nil)
        } catch {
            return (nil, error.localizedDescription)
        }
    }
}
