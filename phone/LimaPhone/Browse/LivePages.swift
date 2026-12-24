import WebKit

/// Live pages in Search and browse's web views, for PhoneTabs: the page the
/// phone holds tells it where it's scrolled to and the fields you changed while
/// a Mac follows it; a page a Mac holds is view only and follows that Mac; the
/// first tap there takes it over.
///
/// The page script is phone/scripts/recipe_bundle.py's classic bundle of Lima's
/// own tab-elsewhere.sys.mjs (liveFieldAllowed, viewFields, viewOnlyBlocks,
/// viewOnlyActivates, unchanged) with phone/scripts/live_page.js, the phone's
/// copy of the Mac's actors/LimaViewOnlyChild.sys.mjs. It runs in Lima's own
/// content world in every frame, from the document's start, so its listeners
/// come before the page's and the page can't see or change it. Nothing is
/// followed or kept out until PhoneTabs asks, one page at a time.
@MainActor
final class LivePages: NSObject, PageFeature {
    static let shared = LivePages()
    static let world = WKContentWorld.world(name: "LimaLive")
    static let message = "limaLive"

    var onState: ((WKWebView, JSON) -> Void)?
    var onActivate: ((WKWebView) -> Void)?
    var onReady: ((WKWebView) -> Void)?

    private struct Page {
        weak var view: WKWebView?
        var frames: [WKFrameInfo] = []
        var viewOnly = false
        var watching = false
    }

    private let installed = NSHashTable<WKUserContentController>.weakObjects()
    private var pages: [ObjectIdentifier: Page] = [:]
    private lazy var script: String? = SharedModules.source("live-page.js")

    func install(into config: WKWebViewConfiguration) async {
        let controller = config.userContentController
        guard !installed.contains(controller), let script else { return }
        installed.add(controller)
        controller.addUserScript(WKUserScript(source: script, injectionTime: .atDocumentStart, forMainFrameOnly: false, in: Self.world))
        controller.add(LiveMessages(feature: self), contentWorld: Self.world, name: Self.message)
    }

    fileprivate func received(_ body: Any, frame: WKFrameInfo, from view: WKWebView?) {
        guard let view, let text = body as? String, let message = try? JSON.parse(text) else { return }
        let id = ObjectIdentifier(view)
        pages = pages.filter { $0.value.view != nil }
        var page = pages[id] ?? Page(view: view)
        switch message["type"].textValue {
        case "hello":
            // A frame came (a page loaded, or a frame in it): it takes the page's mode.
            if frame.isMainFrame { page.frames = [] }
            page.frames.append(frame)
            if page.frames.count > 40 { page.frames.removeFirst(page.frames.count - 40) }
            pages[id] = page
            if page.viewOnly { run("window.__limaLive.set(true)", in: view, frame: frame) }
            if frame.isMainFrame {
                if page.watching { run("window.__limaLive.watch(true)", in: view, frame: frame) }
                onReady?(view)
            }
        case "state":
            pages[id] = page
            if page.watching, frame.isMainFrame { onState?(view, message["state"]) }
        case "activate":
            pages[id] = page
            if page.viewOnly { onActivate?(view) }
        default:
            pages[id] = page
        }
    }

    /// View only (a Mac holds the page) or live again.
    func setViewOnly(_ view: WKWebView, _ on: Bool) {
        let id = ObjectIdentifier(view)
        var page = pages[id] ?? Page(view: view)
        guard page.viewOnly != on else { return }
        page.viewOnly = on
        pages[id] = page
        for frame in page.frames { run("window.__limaLive.set(\(on))", in: view, frame: frame) }
        if page.frames.isEmpty { run("window.__limaLive.set(\(on))", in: view, frame: nil) }
    }

    /// Followed (a Mac views the page the phone holds) or not.
    func setWatch(_ view: WKWebView, _ on: Bool) {
        let id = ObjectIdentifier(view)
        var page = pages[id] ?? Page(view: view)
        page.watching = on
        pages[id] = page
        run("window.__limaLive.watch(\(on))", in: view, frame: nil)
    }

    /// A Mac's live view of the page: its scroll position and fields.
    func apply(_ view: WKWebView, _ state: JSON) {
        run("window.__limaLive.apply(\(JSON.string(state.text).text))", in: view, frame: nil)
    }

    /// The page as it is now ({ scroll, fields }), for a Take Over.
    func snapshot(_ view: WKWebView) async -> JSON? {
        let value = try? await view.callAsyncJavaScript("return window.__limaLive ? window.__limaLive.snapshot() : null", arguments: [:], in: nil, contentWorld: Self.world)
        return (value as? String).flatMap { try? JSON.parse($0) }
    }

    /// What the page script says about the page: { on, watching, top }.
    func state(_ view: WKWebView) async -> JSON? {
        let value = try? await view.callAsyncJavaScript("return window.__limaLive ? JSON.stringify(window.__limaLive.state()) : null", arguments: [:], in: nil, contentWorld: Self.world)
        return (value as? String).flatMap { try? JSON.parse($0) }
    }

    private func run(_ script: String, in view: WKWebView, frame: WKFrameInfo?) {
        Task {
            _ = try? await view.callAsyncJavaScript("if (window.__limaLive) { \(script); } return true", arguments: [:], in: frame, contentWorld: Self.world)
        }
    }
}

/// Hands the pages' messages to LivePages without WebKit holding it strongly.
private final class LiveMessages: NSObject, WKScriptMessageHandler {
    weak var feature: LivePages?
    init(feature: LivePages) { self.feature = feature }

    func userContentController(_ controller: WKUserContentController, didReceive message: WKScriptMessage) {
        MainActor.assumeIsolated {
            feature?.received(message.body, frame: message.frameInfo, from: message.webView)
        }
    }
}
