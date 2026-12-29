import SwiftUI
import WebKit

/// One open page in Search and browse: its web view and what the bars show about it.
@MainActor
@Observable
final class BrowserTab: NSObject, Identifiable {
    let id = UUID()
    /// A private page: its own in-memory website data store, no live pages, and
    /// never saved, synced or remembered (Browser keeps it apart).
    let isPrivate: Bool
    /// The private pages' shared store (`nil` for an ordinary page).
    @ObservationIgnored private let privateStore: WKWebsiteDataStore?
    /// The pages it belongs with: those opened from it, or the one it was opened from.
    var group = UUID()
    private(set) var webView: WKWebView?
    /// Where the page is, or will be once its web view exists (a restored page
    /// loads only when you open it).
    private(set) var url: URL?
    private(set) var title = ""
    private(set) var progress = 0.0
    private(set) var isLoading = false
    private(set) var canGoBack = false
    private(set) var canGoForward = false
    private(set) var blocked = 0
    /// Why the page couldn't load, in iOS's words; nil once another load starts.
    private(set) var failure: String?
    var snapshot: UIImage?
    /// The title a page had before it loaded here (a restored page, or one a Mac opened).
    @ObservationIgnored private var givenTitle = ""
    /// The address a Mac gave this page, and where that came to rest here: a site
    /// that sends the phone on to its mobile address hasn't been browsed, so
    /// your Macs aren't sent it (nor sent back and forth).
    @ObservationIgnored private var given: URL?
    @ObservationIgnored private var landed: URL?
    @ObservationIgnored private var landedAt = Date.distantPast
    /// A script that sends a page on does so this soon after it loads: still where it came to rest.
    private static let settle: TimeInterval = 1.5
    /// When this page was last in front (milliseconds), for your Macs and Clean Up.
    @ObservationIgnored private(set) var lastUsed = 0.0

    /// Opens a link in a new page; set by `Browser`.
    @ObservationIgnored var openInNewTab: ((URLRequest?, WKWebViewConfiguration?) -> WKWebView?)?
    @ObservationIgnored var onClose: (() -> Void)?
    @ObservationIgnored var onChange: (() -> Void)?
    @ObservationIgnored private var observations: [NSKeyValueObservation] = []
    @ObservationIgnored private var creating = false

    /// `used`: when it was last in front; a new page counts from now.
    init(url: URL?, title: String = "", used: Double? = nil) {
        isPrivate = false
        privateStore = nil
        self.url = url
        givenTitle = title
        lastUsed = used ?? (Date().timeIntervalSince1970 * 1000).rounded()
        super.init()
    }

    /// The page is using the camera or microphone (a call): Clean Up leaves it.
    var inCall: Bool {
        guard let webView else { return false }
        return webView.cameraCaptureState != .none || webView.microphoneCaptureState != .none
    }

    /// A new private page using `privateStore` (non-persistent).
    init(url: URL?, privateStore: WKWebsiteDataStore) {
        isPrivate = true
        self.privateStore = privateStore
        self.url = url
        lastUsed = (Date().timeIntervalSince1970 * 1000).rounded()
        super.init()
    }

    /// A page WebKit opened for a link (target=_blank, window.open); private
    /// when its opener is (the view's configuration has the private store).
    init(child view: WKWebView, isPrivate: Bool = false) {
        self.isPrivate = isPrivate
        privateStore = isPrivate ? view.configuration.websiteDataStore : nil
        super.init()
        attach(view)
    }

    var hasPage: Bool { url != nil || webView?.url != nil }
    var displayTitle: String { title.isEmpty ? (givenTitle.isEmpty ? AddressInput.displayHost(url) : givenTitle) : title }
    /// Its title as your Macs show it: the page's, else the one it came with.
    var syncTitle: String { String((title.isEmpty ? givenTitle : title).prefix(300)) }

    /// Its address as your Macs know it: the one a Mac gave it until you go to another page.
    var syncURL: URL? {
        guard let given else { return url }
        return landed == nil || Self.samePage(url, landed) || Self.samePage(url, given) ? given : url
    }

    private static func samePage(_ a: URL?, _ b: URL?) -> Bool { PhoneTabs.pageKey(a) == PhoneTabs.pageKey(b) }

    /// A Mac opened this page, or went on to `destination` in it.
    func follow(_ destination: URL, title: String) {
        given = destination
        landed = nil
        givenTitle = title
        self.title = ""
        url = destination
        webView?.load(URLRequest(url: destination))
    }

    func used() { lastUsed = (Date().timeIntervalSince1970 * 1000).rounded() }

    /// Makes the web view (with Lima's page features) and loads the page.
    func start() async {
        guard webView == nil, !creating else { return }
        creating = true
        // Live pages (LivePages) besides every page feature: followed by a Mac, or view only.
        // A private page gets the page features (ad blocking) only, in its own store.
        let blocking = AppRouter.shared.settings.blockAds
        let view = if let privateStore {
            await WebViews.make(dataStore: privateStore, blocking: blocking)
        } else {
            await WebViews.make(features: [LivePages.shared], blocking: blocking)
        }
        attach(view)
        if let url { view.load(URLRequest(url: url)) }
        creating = false
    }

    func load(_ destination: URL) {
        given = nil
        landed = nil
        url = destination
        if let webView {
            webView.load(URLRequest(url: destination))
        } else {
            Task { await start() }
        }
        onChange?()
    }

    func reloadOrStop() {
        guard let webView else { return }
        if webView.isLoading { webView.stopLoading() } else { webView.reload() }
    }

    /// Try Again on a page that couldn't load.
    func retry() {
        guard let url else { return }
        failure = nil
        load(url)
    }

    /// Back to the page that was showing before one that couldn't load.
    var canLeaveFailure: Bool { failure != nil && webView?.url != nil }
    func leaveFailure() {
        failure = nil
        if let shown = webView?.url { url = shown; onChange?() }
    }

    func findInPage() {
        webView?.findInteraction?.presentFindNavigator(showingReplace: false)
    }

    func takeSnapshot() async {
        // A page that didn't open has nothing to show.
        guard let webView, webView.window != nil, failure == nil else { return }
        let config = WKSnapshotConfiguration()
        config.snapshotWidth = 300
        snapshot = try? await webView.takeSnapshot(configuration: config)
    }

    private func attach(_ view: WKWebView) {
        webView = view
        view.navigationDelegate = self
        view.uiDelegate = self
        let refresh = UIRefreshControl()
        refresh.addAction(UIAction { [weak view] _ in view?.reload() }, for: .valueChanged)
        view.scrollView.refreshControl = refresh
        BlockedCounter.shared.observe(view) { [weak self] count in self?.blocked = count }
        observations = [
            view.observe(\.title, options: [.initial, .new]) { [weak self] view, _ in
                MainActor.assumeIsolated {
                    guard let self, self.title != view.title ?? "" else { return }
                    self.title = view.title ?? ""
                    if !self.title.isEmpty { self.onChange?() }
                }
            },
            view.observe(\.url, options: [.initial, .new]) { [weak self] view, _ in
                MainActor.assumeIsolated {
                    guard let self, let url = view.url else { return }
                    self.url = url
                    if self.landed != nil, Date().timeIntervalSince(self.landedAt) < Self.settle { self.landed = url }
                    self.onChange?()
                }
            },
            view.observe(\.estimatedProgress, options: [.initial, .new]) { [weak self] view, _ in
                MainActor.assumeIsolated { self?.progress = view.estimatedProgress }
            },
            view.observe(\.isLoading, options: [.initial, .new]) { [weak self] view, _ in
                MainActor.assumeIsolated {
                    self?.isLoading = view.isLoading
                    if !view.isLoading { view.scrollView.refreshControl?.endRefreshing() }
                }
            },
            view.observe(\.canGoBack, options: [.initial, .new]) { [weak self] view, _ in
                MainActor.assumeIsolated { self?.canGoBack = view.canGoBack }
            },
            view.observe(\.canGoForward, options: [.initial, .new]) { [weak self] view, _ in
                MainActor.assumeIsolated { self?.canGoForward = view.canGoForward }
            },
        ]
    }
}

extension BrowserTab: WKNavigationDelegate {
    func webView(_ webView: WKWebView, decidePolicyFor action: WKNavigationAction) async -> WKNavigationActionPolicy {
        guard let url = action.request.url, let scheme = url.scheme?.lowercased() else { return .allow }
        // A YouTube link tapped on another site opens in Lima's YouTube, and this page stays.
        if !isPrivate, action.navigationType == .linkActivated, action.targetFrame?.isMainFrame != false,
           !YouTubeLinks.isYouTube(webView.url), AppRouter.shared.openYouTube(url) { return .cancel }
        // You went on from a page a Mac gave: it's yours to send now, however soon.
        if action.targetFrame?.isMainFrame == true, [.linkActivated, .formSubmitted, .backForward].contains(action.navigationType) { given = nil; landed = nil }
        if ["http", "https", "about", "blob", "data", "file"].contains(scheme) { return .allow }
        // mailto:, tel:, maps and other apps' links leave Lima, as in Safari.
        if action.targetFrame?.isMainFrame != false || action.navigationType == .linkActivated {
            await UIApplication.shared.open(url)
        }
        return .cancel
    }

    func webView(_ webView: WKWebView, didStartProvisionalNavigation navigation: WKNavigation!) {
        failure = nil
    }

    func webView(_ webView: WKWebView, didFailProvisionalNavigation navigation: WKNavigation!, withError error: any Error) {
        let error = error as NSError
        // Stopped, or handed to another app or a download: not a failure.
        if error.domain == NSURLErrorDomain, error.code == NSURLErrorCancelled { return }
        if error.domain == "WebKitErrorDomain" { return }
        if let wanted = error.userInfo[NSURLErrorFailingURLErrorKey] as? URL { url = wanted }
        failure = error.localizedDescription
    }

    func webView(_ webView: WKWebView, didCommit navigation: WKNavigation!) {
        BlockedCounter.shared.reset(webView)
    }

    func webView(_ webView: WKWebView, didFinish navigation: WKNavigation!) {
        if given != nil, landed == nil { landed = webView.url; landedAt = Date() }
    }

    func webViewWebContentProcessDidTerminate(_ webView: WKWebView) {
        webView.reload()
    }
}

extension BrowserTab: WKUIDelegate {
    func webView(_ webView: WKWebView, createWebViewWith configuration: WKWebViewConfiguration,
                 for action: WKNavigationAction, windowFeatures: WKWindowFeatures) -> WKWebView? {
        openInNewTab?(action.request, configuration)
    }

    func webViewDidClose(_ webView: WKWebView) {
        onClose?()
    }

    func webView(_ webView: WKWebView, contextMenuConfigurationFor elementInfo: WKContextMenuElementInfo) async -> UIContextMenuConfiguration? {
        guard let link = elementInfo.linkURL else { return nil }
        // Send to your Mac: it opens there in the iPhone container (PhoneTabs.send).
        let tabs = PhoneTabs.shared
        let send = !isPrivate && tabs.canSend && PhoneTabs.syncable(link.absoluteString) ? tabs.sendTitle : nil
        return UIContextMenuConfiguration(identifier: nil, previewProvider: nil) { [weak self, weak webView] _ in
            UIMenu(children: [
                UIAction(title: "Open", image: UIImage(systemName: "safari")) { _ in
                    webView?.load(URLRequest(url: link))
                },
                UIAction(title: "Open in New Page", image: UIImage(systemName: "plus.square.on.square")) { _ in
                    _ = self?.openInNewTab?(URLRequest(url: link), nil)
                },
            ] + (send.map { title in [UIAction(title: title, image: UIImage(systemName: "laptopcomputer")) { _ in
                tabs.send(link, title: "")
            }] } ?? []) + [
                UIAction(title: "Copy Link", image: UIImage(systemName: "doc.on.doc")) { _ in
                    UIPasteboard.general.url = link
                },
                UIAction(title: "Share…", image: UIImage(systemName: "square.and.arrow.up")) { _ in
                    Self.share(link, from: webView)
                },
            ])
        }
    }

    func webView(_ webView: WKWebView, contextMenuForElement elementInfo: WKContextMenuElementInfo,
                 willCommitWithAnimator animator: any UIContextMenuInteractionCommitAnimating) {
        guard let link = elementInfo.linkURL else { return }
        animator.addCompletion { webView.load(URLRequest(url: link)) }
    }

    func webView(_ webView: WKWebView, runJavaScriptAlertPanelWithMessage message: String,
                 initiatedByFrame frame: WKFrameInfo) async {
        _ = await Self.present(title: frame.request.url?.host(), message: message, from: webView, cancel: false)
    }

    func webView(_ webView: WKWebView, runJavaScriptConfirmPanelWithMessage message: String,
                 initiatedByFrame frame: WKFrameInfo) async -> Bool {
        await Self.present(title: frame.request.url?.host(), message: message, from: webView, cancel: true)
    }

    private static func present(title: String?, message: String, from view: WKWebView, cancel: Bool) async -> Bool {
        guard let presenter = view.window?.rootViewController?.topmost else { return false }
        return await withCheckedContinuation { done in
            let alert = UIAlertController(title: title, message: message, preferredStyle: .alert)
            if cancel { alert.addAction(UIAlertAction(title: "Cancel", style: .cancel) { _ in done.resume(returning: false) }) }
            alert.addAction(UIAlertAction(title: "OK", style: .default) { _ in done.resume(returning: true) })
            presenter.present(alert, animated: true)
        }
    }

    static func share(_ url: URL, from view: UIView?) {
        guard let presenter = view?.window?.rootViewController?.topmost else { return }
        let sheet = UIActivityViewController(activityItems: [url], applicationActivities: nil)
        sheet.popoverPresentationController?.sourceView = view
        presenter.present(sheet, animated: true)
    }
}

extension UIViewController {
    var topmost: UIViewController { presentedViewController?.topmost ?? self }
}
