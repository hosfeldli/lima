import Foundation
import WebKit

/// Runs Lima's own JavaScript modules, unchanged, for the app: the Cookbook, the
/// note format and its CRDT, search ranking and Teach Search.
///
/// A hidden WKWebView loads a page from `lima-module://lima/`, served by
/// `ModuleScheme` from the app bundle, so the modules load as real ES modules
/// and their `import`s resolve to each other: `shared/` is the LimaShared folder
/// that phone/scripts/shared_js.sh copies from the Mac's browser/overlay/lima/ui,
/// and the phone's glue modules (Engine/JS/phone-*.js) sit at the top and import
/// from `./shared/`. Swift calls an exported function with JSON arguments and gets
/// JSON back. The web view starts the first time it's needed and stays.
@MainActor
final class ModuleHost: NSObject {
    static let shared = ModuleHost()
    static let scheme = "lima-module"
    static let origin = URL(string: "\(scheme)://lima/host.html")!

    enum Failure: LocalizedError {
        case notStarted(String)
        case script(String)
        case badResult

        var errorDescription: String? {
            switch self {
            case .notStarted(let why): "Lima's modules didn't start: \(why)"
            case .script(let message): message
            case .badResult: "Lima's modules gave an answer the app couldn't read."
            }
        }
    }

    private var webView: WKWebView?
    private var starting: Task<Void, Error>?
    private var readyWaiter: CheckedContinuation<Void, Error>?

    /// Starts the host if it isn't running; returns once the page is ready.
    func start() async throws {
        if let starting { return try await starting.value }
        let task = Task { try await self.launch() }
        starting = task
        do { try await task.value } catch {
            starting = nil
            throw error
        }
    }

    /// Calls `module`'s exported `function` with `arguments` and returns its result.
    /// `module` is a file in LimaShared ("recipe.sys.mjs") or a phone glue module
    /// ("phone-cookbook.js"). The function may be async.
    func call(_ module: String, _ function: String, _ arguments: [JSON] = []) async throws -> JSON {
        try JSON.parse(try await callText(module, function, arguments: JSON.array(arguments).text))
    }

    /// `call` with the arguments already as JSON text (an array) and the result
    /// left as JSON text, for callers that encode or decode it themselves
    /// (Search, off the main thread and straight into its rows).
    func callText(_ module: String, _ function: String, arguments: String) async throws -> String {
        try await start()
        guard let webView else { throw Failure.notStarted("no web view") }
        let value: Any?
        do {
            value = try await webView.callAsyncJavaScript(
                "return await limaCall(module, name, args)",
                arguments: ["module": module, "name": function, "args": arguments],
                contentWorld: .page)
        } catch let error as NSError {
            throw Failure.script(error.userInfo["WKJavaScriptExceptionMessage"] as? String ?? error.localizedDescription)
        }
        guard let text = value as? String else { throw Failure.badResult }
        return text
    }

    /// `call` decoded into a Swift type.
    func call<T: Decodable>(_ module: String, _ function: String, _ arguments: [JSON] = [], as type: T.Type) async throws -> T {
        try await call(module, function, arguments).decode(T.self)
    }

    private func launch() async throws {
        let config = WKWebViewConfiguration()
        config.setURLSchemeHandler(ModuleScheme(), forURLScheme: Self.scheme)
        config.websiteDataStore = .nonPersistent()
        config.userContentController.add(ReadyHandler(host: self), name: "limaReady")
        let view = WKWebView(frame: CGRect(x: 0, y: 0, width: 1, height: 1), configuration: config)
        view.navigationDelegate = self
        #if DEBUG
        view.isInspectable = true
        #endif
        webView = view
        try await withCheckedThrowingContinuation { (continuation: CheckedContinuation<Void, Error>) in
            readyWaiter = continuation
            view.load(URLRequest(url: Self.origin))
        }
    }

    fileprivate func ready(_ result: Result<Void, Error>) {
        if case .success = result { Speed.mark("modules ready") }
        readyWaiter?.resume(with: result)
        readyWaiter = nil
    }
}

extension ModuleHost: WKNavigationDelegate {
    nonisolated func webView(_ webView: WKWebView, didFail navigation: WKNavigation!, withError error: Error) {
        MainActor.assumeIsolated { ready(.failure(Failure.notStarted(error.localizedDescription))) }
    }

    nonisolated func webView(_ webView: WKWebView, didFailProvisionalNavigation navigation: WKNavigation!, withError error: Error) {
        MainActor.assumeIsolated { ready(.failure(Failure.notStarted(error.localizedDescription))) }
    }

    /// If WebKit ends the page's process, the next call starts it again.
    nonisolated func webViewWebContentProcessDidTerminate(_ webView: WKWebView) {
        MainActor.assumeIsolated {
            self.webView = nil
            starting = nil
            ready(.failure(Failure.notStarted("the page stopped")))
        }
    }
}

/// Tells the host its page has loaded. Holds the host weakly.
private final class ReadyHandler: NSObject, WKScriptMessageHandler {
    weak var host: ModuleHost?
    init(host: ModuleHost) { self.host = host }

    func userContentController(_ controller: WKUserContentController, didReceive message: WKScriptMessage) {
        MainActor.assumeIsolated { host?.ready(.success(())) }
    }
}

/// Serves the module host's page: `host.html`, the phone's glue modules at the top
/// and Lima's shared modules under `shared/`, all from the app bundle. It also
/// serves `cookbook.html`, the Mac's Cookbook page as the phone shows it
/// (Cookbook/RecipePage.swift): the Mac's cookbook.js and stylesheets from
/// `shared/`, then the phone's own layer, phone-cookbook.css; and `note.html`, a
/// note as it looks, the same way (Notebook/NoteReader.swift).
final class ModuleScheme: NSObject, WKURLSchemeHandler {
    nonisolated static let page = """
    <!doctype html><meta charset="utf-8"><title>Lima modules</title>
    <script type="module" src="phone-host.js"></script>
    """

    /// The Mac's app.html for the Cookbook, on a phone: the same stylesheets in
    /// the same order, with the phone's layer last, and the page's own entry
    /// (phone-cookbook-page.js) in place of the Mac's bundle.
    nonisolated static let cookbookPage = """
    <!doctype html>
    <html lang="en" data-lima-page>
    <head>
      <meta charset="utf-8">
      <meta name="viewport" content="width=device-width, initial-scale=1, viewport-fit=cover">
      <meta http-equiv="Content-Security-Policy" content="default-src 'none'; script-src lima-module:; style-src lima-module: 'unsafe-inline'; img-src lima-module: data: blob:; connect-src 'none'; frame-src 'none'; object-src 'none'; base-uri 'none'; form-action 'none'">
      <meta name="color-scheme" content="light dark">
      <title>Cookbook</title>
      <link rel="icon" id="favicon" href="data:,">
      <link rel="stylesheet" href="shared/theme.css">
      <link rel="stylesheet" href="shared/cookbook.css">
      <link rel="stylesheet" href="phone-cookbook.css">
      <script type="module" src="phone-cookbook-page.js"></script>
    </head>
    <body>
      <main id="app" aria-live="polite"></main>
    </body>
    </html>
    """

    /// A note as it looks (Notebook/NoteReader.swift): the Mac's stylesheets for notes,
    /// the phone's layer last, and phone-note-page.js. Nothing loads from the network.
    nonisolated static let notePage = """
    <!doctype html>
    <html lang="en" data-lima-page>
    <head>
      <meta charset="utf-8">
      <meta name="viewport" content="width=device-width, initial-scale=1, viewport-fit=cover">
      <meta http-equiv="Content-Security-Policy" content="default-src 'none'; script-src lima-module:; style-src lima-module: 'unsafe-inline'; img-src lima-module: data: blob:; connect-src 'none'; frame-src 'none'; object-src 'none'; base-uri 'none'; form-action 'none'">
      <meta name="color-scheme" content="light dark">
      <title>Note</title>
      <link rel="stylesheet" href="shared/theme.css">
      <link rel="stylesheet" href="shared/prism.css">
      <link rel="stylesheet" href="shared/note-blocks.css">
      <link rel="stylesheet" href="phone-note.css">
      <script type="module" src="phone-note-page.js"></script>
    </head>
    <body>
      <main id="note" class="page-body pm-note"></main>
    </body>
    </html>
    """

    func webView(_ webView: WKWebView, start task: any WKURLSchemeTask) {
        guard let url = task.request.url, let (data, type) = Self.resource(for: url.path) else {
            task.didFailWithError(URLError(.fileDoesNotExist))
            return
        }
        let response = HTTPURLResponse(url: url, statusCode: 200, httpVersion: "HTTP/1.1", headerFields: [
            "Content-Type": type, "Content-Length": String(data.count), "Access-Control-Allow-Origin": "*",
        ])!
        task.didReceive(response)
        task.didReceive(data)
        task.didFinish()
    }

    func webView(_ webView: WKWebView, stop task: any WKURLSchemeTask) {}

    /// The file for a path, and its type. Only the three pages, the phone's glue
    /// modules and stylesheet, and the LimaShared folder are served.
    nonisolated static func resource(for path: String) -> (Data, String)? {
        let parts = path.split(separator: "/").map(String.init)
        guard !parts.isEmpty, !parts.contains(where: { $0 == ".." || $0.hasPrefix(".") }) else { return nil }
        if parts == ["host.html"] { return (Data(page.utf8), "text/html; charset=utf-8") }
        if parts == ["note.html"] { return (Data(notePage.utf8), "text/html; charset=utf-8") }
        if parts == ["cookbook.html"] { return (Data(cookbookPage.utf8), "text/html; charset=utf-8") }
        let file: URL?
        if parts.first == "shared" {
            file = SharedModules.folder?.appendingPathComponent(parts.dropFirst().joined(separator: "/"))
        } else if parts.count == 1, parts[0].hasPrefix("phone-"), let dot = parts[0].lastIndex(of: "."),
                  ["js", "css"].contains(parts[0][parts[0].index(after: dot)...]) {
            file = Bundle.main.url(forResource: String(parts[0][..<dot]), withExtension: String(parts[0][parts[0].index(after: dot)...]))
        } else {
            file = nil
        }
        guard let file, let data = try? Data(contentsOf: file) else { return nil }
        let types = ["css": "text/css; charset=utf-8", "svg": "image/svg+xml"]
        return (data, types[file.pathExtension] ?? "text/javascript; charset=utf-8")
    }
}
