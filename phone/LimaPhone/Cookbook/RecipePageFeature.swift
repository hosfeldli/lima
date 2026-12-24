import SwiftUI
import UIKit
import WebKit

extension Notification.Name {
    /// Posted with the web view as its object whenever Lima looks for a recipe on a
    /// page: `userInfo["recipe"]` is the recipe (JSON, recipe.sys.mjs `recipeFrom`),
    /// or missing when the page has none. For a browser that wants its own button.
    static let limaPageRecipe = Notification.Name("LimaPageRecipe")
}

/// Finds recipes in pages with Lima's own recipe-detect, and shows a Recipe button
/// in lime (Lima found it) that opens the recipe with Save to Cookbook.
///
/// The detector is phone/scripts/recipe_bundle.py's classic-script bundle of
/// recipe-detect and its imports, unchanged inside, injected at document end into
/// Lima's own content world, so pages can't see or change it.
@MainActor
final class RecipePageFeature: NSObject, PageFeature {
    static let shared = RecipePageFeature()
    static let world = WKContentWorld.world(name: "LimaRecipes")
    static let message = "limaRecipe"

    private let installed = NSHashTable<WKUserContentController>.weakObjects()
    private var watching: [ObjectIdentifier: (view: WeakView, observation: NSKeyValueObservation)] = [:]
    private var lastPage: [ObjectIdentifier: String] = [:]
    private lazy var script: String? = SharedModules.source("recipe-page.js")

    func install(into config: WKWebViewConfiguration) async {
        let controller = config.userContentController
        guard !installed.contains(controller), let script else { return }
        installed.add(controller)
        controller.addUserScript(WKUserScript(source: script, injectionTime: .atDocumentEnd, forMainFrameOnly: true, in: Self.world))
        controller.add(Messages(feature: self), contentWorld: Self.world, name: Self.message)
    }

    fileprivate func received(_ body: Any, from webView: WKWebView?) {
        guard let webView else { return }
        watch(webView)
        let text = body as? String ?? ""
        let found = text.isEmpty ? nil : try? JSON.parse(text)
        let recipe = found?["recipe"]
        RecipeButton.show(recipe.flatMap { $0.isNull ? nil : $0 }, on: webView)
        NotificationCenter.default.post(name: .limaPageRecipe, object: webView, userInfo: recipe.map { ["recipe": $0] })
    }

    /// A page that changes its address without loading a new document (a site that
    /// routes in script) is looked at again.
    private func watch(_ webView: WKWebView) {
        let key = ObjectIdentifier(webView)
        watching = watching.filter { $0.value.view.view != nil }
        guard watching[key] == nil else { return }
        lastPage[key] = Self.pageKey(webView.url)
        let observation = webView.observe(\.url, options: [.new]) { [weak self, weak webView] _, _ in
            Task { @MainActor in
                guard let self, let webView, let page = Self.pageKey(webView.url), page != self.lastPage[key] else { return }
                self.lastPage[key] = page
                RecipeButton.show(nil, on: webView)
                try? await Task.sleep(for: .milliseconds(700))
                guard Self.pageKey(webView.url) == page else { return }
                _ = try? await webView.evaluateJavaScript("window.__limaLookForRecipe?.()", in: nil, contentWorld: Self.world)
            }
        }
        watching[key] = (WeakView(view: webView), observation)
    }

    private static func pageKey(_ url: URL?) -> String? {
        guard let url, var parts = URLComponents(url: url, resolvingAgainstBaseURL: false) else { return nil }
        parts.fragment = nil
        return parts.string
    }

    struct WeakView { weak var view: WKWebView? }
}

/// Hands the page's messages to the feature without WebKit holding it strongly.
private final class Messages: NSObject, WKScriptMessageHandler {
    weak var feature: RecipePageFeature?
    init(feature: RecipePageFeature) { self.feature = feature }

    func userContentController(_ controller: WKUserContentController, didReceive message: WKScriptMessage) {
        MainActor.assumeIsolated { feature?.received(message.body, from: message.webView) }
    }
}

/// The lime Recipe button, floating over the page's lower right corner.
@MainActor
enum RecipeButton {
    private static let tag = 0x4C494D41

    private final class Button: UIButton {
        var recipe: JSON = .null
    }

    static func show(_ recipe: JSON?, on webView: WKWebView) {
        let existing = webView.subviews.first { $0.tag == tag } as? Button
        let reduceMotion = UIAccessibility.isReduceMotionEnabled
        guard let recipe else {
            guard let existing else { return }
            UIView.animate(withDuration: 0.2, animations: { existing.alpha = 0 }) { _ in existing.removeFromSuperview() }
            return
        }
        if let existing {
            existing.recipe = recipe
            return
        }
        var configuration = UIButton.Configuration.filled()
        configuration.title = "Recipe"
        configuration.image = UIImage(systemName: "fork.knife")
        configuration.imagePadding = 8
        configuration.cornerStyle = .capsule
        configuration.baseBackgroundColor = UIColor(Theme.signalFill)
        configuration.baseForegroundColor = UIColor(Theme.signal)
        configuration.contentInsets = NSDirectionalEdgeInsets(top: 12, leading: 18, bottom: 12, trailing: 20)
        configuration.titleTextAttributesTransformer = UIConfigurationTextAttributesTransformer { attributes in
            var attributes = attributes
            attributes.font = UIFont.preferredFont(forTextStyle: .headline)
            return attributes
        }
        let button = Button(configuration: configuration)
        button.recipe = recipe
        button.tag = tag
        button.accessibilityHint = "Opens this page's recipe, to cook or save to the Cookbook"
        button.layer.shadowColor = UIColor.black.cgColor
        button.layer.shadowOpacity = 0.16
        button.layer.shadowRadius = 10
        button.layer.shadowOffset = CGSize(width: 0, height: 4)
        button.translatesAutoresizingMaskIntoConstraints = false
        button.addAction(UIAction { [weak button, weak webView] _ in
            guard let button, let webView else { return }
            open(button.recipe, from: webView)
        }, for: .primaryActionTriggered)
        webView.addSubview(button)
        NSLayoutConstraint.activate([
            button.trailingAnchor.constraint(equalTo: webView.safeAreaLayoutGuide.trailingAnchor, constant: -16),
            button.bottomAnchor.constraint(equalTo: webView.safeAreaLayoutGuide.bottomAnchor, constant: -16),
        ])
        button.alpha = 0
        if !reduceMotion { button.transform = CGAffineTransform(scaleX: 0.85, y: 0.85) }
        UIView.animate(withDuration: reduceMotion ? 0.2 : 0.35, delay: 0, usingSpringWithDamping: reduceMotion ? 1 : 0.75, initialSpringVelocity: 0) {
            button.alpha = 1
            button.transform = .identity
        }
    }

    static func open(_ recipe: JSON, from webView: WKWebView) {
        guard var top = webView.window?.rootViewController else { return }
        while let next = top.presentedViewController { top = next }
        let sheet = UIHostingController(rootView: PageRecipeSheet(recipe: recipe).tint(Theme.accent))
        sheet.modalPresentationStyle = .pageSheet
        sheet.sheetPresentationController?.prefersGrabberVisible = true
        top.present(sheet, animated: true)
    }
}

/// A page's recipe on its own, with Save to Cookbook.
struct PageRecipeSheet: View {
    let recipe: JSON
    @Environment(\.dismiss) private var dismiss
    @State private var model: RecipeModel?
    @State private var failure: String?

    var body: some View {
        NavigationStack {
            Group {
                if let model {
                    RecipeView(model: model, showsSave: true)
                } else if let failure {
                    ContentUnavailableView("This recipe didn't open", systemImage: "exclamationmark.triangle", description: Text(failure))
                } else {
                    ProgressView().frame(maxWidth: .infinity, maxHeight: .infinity)
                }
            }
            .toolbar {
                ToolbarItem(placement: .cancellationAction) { Button("Close") { dismiss() } }
            }
        }
        .task {
            do { model = try await RecipeModel.fromPage(recipe: recipe) } catch { failure = error.localizedDescription }
        }
    }
}
