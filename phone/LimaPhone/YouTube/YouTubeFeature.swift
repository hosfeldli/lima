import WebKit

/// The scripts that bottle YouTube, each in its own file so it's easy to update
/// when YouTube changes: youtube-move.js, youtube-browse.js, youtube-shorts.js, youtube-ads.js, youtube-feed.js,
/// youtube-look.js, youtube-numbers.js and youtube-player.js.
/// Installed only in the YouTube web view, on top of `PageFeatures.all`.
struct YouTubeFeature: PageFeature {
    static let scripts = ["youtube-shorts", "youtube-ads", "youtube-feed", "youtube-player", "youtube-move", "youtube-look", "youtube-numbers"]
    /// The page beside the video: it finds things and plays nothing.
    static let browsingScripts = ["youtube-shorts", "youtube-ads", "youtube-browse", "youtube-move", "youtube-look", "youtube-numbers"]
    static let handlerName = "limaYouTube"

    /// Hears from the page (Now Playing, sponsor segments, skips).
    let handler: any WKScriptMessageHandlerWithReply
    var browsing = false

    func install(into config: WKWebViewConfiguration) async {
        let controller = config.userContentController
        #if DEBUG
        // The Simulator says it plays AV1 and VP9 and then decodes neither: H.264 for the car's checks.
        if UserDefaults.standard.bool(forKey: "LimaCarDriver") {
            controller.addUserScript(WKUserScript(source: """
            for (const media of [window.ManagedMediaSource, window.MediaSource]) {
              if (!media) continue;
              const can = media.isTypeSupported.bind(media);
              media.isTypeSupported = type => !/av01|vp0?[89]/.test(type) && can(type);
            }
            """, injectionTime: .atDocumentStart, forMainFrameOnly: true, in: .page))
        }
        #endif
        for name in browsing ? Self.browsingScripts : Self.scripts {
            #if DEBUG
            // -LimaSkip <names>: leaves scripts or the content rules out, for finding what breaks a page.
            if (UserDefaults.standard.string(forKey: "LimaSkip") ?? "").split(separator: ",").contains(Substring(name)) { continue }
            #endif
            guard let url = Bundle.main.url(forResource: name, withExtension: "js"),
                  let source = try? String(contentsOf: url, encoding: .utf8) else { continue }
            // Main frame only: YouTube's own page, not the frames inside it.
            controller.addUserScript(WKUserScript(source: source, injectionTime: .atDocumentStart,
                                                  forMainFrameOnly: true, in: .page))
        }
        controller.addScriptMessageHandler(WeakReplyHandler(handler), contentWorld: .page, name: Self.handlerName)
    }
}

/// WKUserContentController keeps its handlers alive; this keeps only a weak hold.
final class WeakReplyHandler: NSObject, WKScriptMessageHandlerWithReply {
    weak var target: (any WKScriptMessageHandlerWithReply)?

    init(_ target: any WKScriptMessageHandlerWithReply) { self.target = target }

    @MainActor
    /// Straight on, so messages stay in the order the page sent them.
    func userContentController(_ controller: WKUserContentController, didReceive message: WKScriptMessage,
                               replyHandler: @escaping @MainActor @Sendable (Any?, String?) -> Void) {
        guard let target else { return replyHandler(nil, nil) }
        target.userContentController(controller, didReceive: message, replyHandler: replyHandler)
    }
}
