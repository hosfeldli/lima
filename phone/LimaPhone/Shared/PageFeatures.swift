import WebKit

/// Something Lima adds to every web page it shows: content rules, scripts, message handlers.
/// Each feature lives in its own folder and is listed in `PageFeatures.all`, so
/// `WebView` never needs to know about recipes, blocking or YouTube.
@MainActor
protocol PageFeature {
    /// Called once for each new web view's configuration, before it loads anything.
    func install(into config: WKWebViewConfiguration) async
}

@MainActor
enum PageFeatures {
    /// Every feature, in the order they install.
    static var all: [any PageFeature] = [
        AdBlocking(),              // Blocking/: Lima's lists as WebKit content rules
        RecipePageFeature.shared,  // Cookbook/RecipePageFeature.swift: recipes in pages
    ]
}
