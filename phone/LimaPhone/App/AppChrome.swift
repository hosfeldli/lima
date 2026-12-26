import SwiftUI
import UIKit

/// What every section shows around its screen: Lima's toast, and the mini
/// player (not in YouTube itself) above the tab bar.
struct SectionChrome: ViewModifier {
    let section: Section
    var openYouTube: () -> Void

    func body(content: Content) -> some View {
        content
            .safeAreaInset(edge: .bottom, spacing: 0) {
                if section != .youtube { MiniPlayer(open: openYouTube) }
            }
            .overlay(alignment: .bottom) { LimaToastView(bar: section == .youtube ? 56 : 0) }
    }
}

extension View {
    func sectionChrome(_ section: Section, openYouTube: @escaping () -> Void) -> some View {
        modifier(SectionChrome(section: section, openYouTube: openYouTube))
    }
}

/// A long press on one of the tab bar's tabs (SwiftUI's TabView has none):
/// finds the tab bar the view sits under and listens there.
struct TabLongPress: UIViewRepresentable {
    let title: String
    var action: () -> Void

    func makeUIView(context: Context) -> Finder { Finder(title: title, action: action) }
    func updateUIView(_ view: Finder, context: Context) { view.action = action }

    final class Finder: UIView, UIGestureRecognizerDelegate {
        let title: String
        var action: () -> Void
        private weak var installed: UITabBar?

        init(title: String, action: @escaping () -> Void) {
            self.title = title
            self.action = action
            super.init(frame: .zero)
            isUserInteractionEnabled = false
            isHidden = true
        }

        required init?(coder: NSCoder) { fatalError("not used") }

        override func didMoveToWindow() {
            super.didMoveToWindow()
            install(tries: 20)
        }

        /// The tab bar is there once SwiftUI has laid the TabView out: a few tries.
        private func install(tries: Int) {
            guard installed == nil, tries > 0 else { return }
            guard let root = window?.rootViewController, let bar = Self.tabBarController(in: root)?.tabBar else {
                DispatchQueue.main.asyncAfter(deadline: .now() + 0.25) { [weak self] in self?.install(tries: tries - 1) }
                return
            }
            let press = UILongPressGestureRecognizer(target: self, action: #selector(pressed(_:)))
            press.minimumPressDuration = 0.45
            press.name = "lima-tab-long-press-\(title)"
            press.delegate = self
            bar.addGestureRecognizer(press)
            installed = bar
            #if DEBUG
            NSLog("LimaTabs long press on %@ tab installed", title)
            #endif
        }

        /// The tab bar's own gestures (tapping, dragging between tabs) keep working beside it.
        func gestureRecognizer(_ gestureRecognizer: UIGestureRecognizer,
                               shouldRecognizeSimultaneouslyWith other: UIGestureRecognizer) -> Bool { true }

        @objc private func pressed(_ press: UILongPressGestureRecognizer) {
            guard press.state == .began, let bar = press.view as? UITabBar else { return }
            let point = press.location(in: bar)
            let found = Self.tab(at: point, in: bar)
            #if DEBUG
            NSLog("LimaTabs long press at %@ on %@", NSCoder.string(for: point), found ?? "nothing")
            #endif
            guard found == title else { return }
            UIImpactFeedbackGenerator(style: .medium).impactOccurred()
            action()
        }

        /// Which tab is under `point`: by the tab's accessibility label, else by its share of the bar.
        static func tab(at point: CGPoint, in bar: UITabBar) -> String? {
            var view = bar.hitTest(point, with: nil)
            while let current = view, current !== bar {
                if let label = current.accessibilityLabel, let item = bar.items?.first(where: { $0.title == label || label.hasPrefix(($0.title ?? "") + ",") }) {
                    return item.title
                }
                view = current.superview
            }
            guard let items = bar.items, !items.isEmpty, bar.bounds.width > 0 else { return nil }
            let index = Int(point.x / (bar.bounds.width / CGFloat(items.count)))
            return items[min(max(index, 0), items.count - 1)].title
        }

        static func tabBarController(in controller: UIViewController) -> UITabBarController? {
            if let tabs = controller as? UITabBarController { return tabs }
            for child in controller.children { if let found = tabBarController(in: child) { return found } }
            if let presented = controller.presentedViewController, let found = tabBarController(in: presented) { return found }
            return nil
        }
    }
}
