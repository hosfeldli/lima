import SwiftUI
import WebKit

/// Lima's web views: every one gets `PageFeatures.all` (ad blocking, recipes, ...)
/// before it loads anything, plus any features of its own (YouTube's).
@MainActor
enum WebViews {
    /// Safari's own words at the end of the user agent, so sites (Google sign-in
    /// among them) treat Lima as the mobile Safari it is underneath.
    static let applicationName = "Version/18.0 Mobile/15E148 Safari/604.1"

    static func configuration(dataStore: WKWebsiteDataStore? = nil) -> WKWebViewConfiguration {
        let config = WKWebViewConfiguration()
        config.allowsInlineMediaPlayback = true
        config.allowsPictureInPictureMediaPlayback = true
        config.allowsAirPlayForMediaPlayback = true
        config.mediaTypesRequiringUserActionForPlayback = []
        config.applicationNameForUserAgent = applicationName
        config.defaultWebpagePreferences.preferredContentMode = .mobile
        if let dataStore { config.websiteDataStore = dataStore }
        return config
    }

    /// A new web view with every page feature installed; `blocking` false leaves
    /// out the ad and tracker lists (Settings, for Search and browse's pages).
    static func make(features: [any PageFeature] = [], dataStore: WKWebsiteDataStore? = nil, blocking: Bool = true,
                     configure: (WKWebViewConfiguration) -> Void = { _ in }) async -> WKWebView {
        let config = configuration(dataStore: dataStore)
        configure(config)
        var installing = PageFeatures.all + features
        if !blocking { installing.removeAll { $0 is AdBlocking } }
        #if DEBUG
        // -LimaSkipFeatures <TypeName,...>: leave page features out, to tell their effects apart.
        let skip = Set((UserDefaults.standard.string(forKey: "LimaSkipFeatures") ?? "").split(separator: ",").map(String.init))
        installing.removeAll { skip.contains(String(describing: type(of: $0))) }
        #endif
        for feature in installing { await feature.install(into: config) }
        return prepare(WKWebView(frame: .zero, configuration: config))
    }

    /// A web view WebKit asked for (a link that opens a new page), from its opener's
    /// configuration: the features are already in it.
    static func child(of config: WKWebViewConfiguration) -> WKWebView {
        prepare(WKWebView(frame: .zero, configuration: config))
    }

    @discardableResult
    static func prepare(_ view: WKWebView) -> WKWebView {
        view.allowsBackForwardNavigationGestures = true
        view.allowsLinkPreview = true
        view.isFindInteractionEnabled = true
        view.scrollView.keyboardDismissMode = .interactive
        #if DEBUG
        view.isInspectable = true
        #endif
        return view
    }
}

/// Shows a web view that already exists, so SwiftUI redrawing never reloads a page.
struct WebViewHost: UIViewRepresentable {
    let view: WKWebView

    func makeUIView(context: Context) -> HostView { HostView() }

    func updateUIView(_ host: HostView, context: Context) { host.show(view) }

    final class HostView: UIView {
        private weak var child: UIView?

        func show(_ child: UIView) {
            self.child = child
            guard child.superview !== self else { return }
            subviews.forEach { $0.removeFromSuperview() }
            child.frame = bounds
            child.alpha = 1
            child.isUserInteractionEnabled = true
            child.autoresizingMask = [.flexibleWidth, .flexibleHeight]
            addSubview(child)
        }

        // A view parked elsewhere while this one was off screen (YouTube's, so it plays on)
        // comes back when this one is on screen again.
        override func didMoveToWindow() {
            super.didMoveToWindow()
            if window != nil, let child, child.superview !== self { show(child) }
        }
    }
}

/// A web view that shows one page. Used by Pages and anything else that needs
/// only a page and no browser around it.
struct WebView: View {
    let url: URL
    var features: [any PageFeature] = []
    var dataStore: WKWebsiteDataStore? = nil
    var configure: (WKWebViewConfiguration) -> Void = { _ in }
    /// Called once with the web view, before it loads `url`.
    var onCreate: (WKWebView) -> Void = { _ in }

    @State private var view: WKWebView?

    var body: some View {
        Group {
            if let view {
                WebViewHost(view: view)
            } else {
                Color(uiColor: .systemBackground)
            }
        }
        .task {
            guard view == nil else { return }
            let made = await WebViews.make(features: features, dataStore: dataStore, configure: configure)
            onCreate(made)
            made.load(URLRequest(url: url))
            view = made
        }
    }
}
