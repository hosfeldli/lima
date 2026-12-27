import SwiftUI
import WebKit

/// A swipe down that starts on the video, at the top of its page: it carries the video to
/// the small window. Anywhere else the page scrolls as ever, and so does a swipe up or
/// along the video, which are YouTube's (full screen, and moving through the video).
///
/// It goes on the view around the web view, not on the web view, and WebKit's own gestures
/// can't take it away (`Pan`): YouTube's player keeps every touch, so they always would.
struct SwipeDown: UIGestureRecognizerRepresentable {
    enum Moment {
        /// How far along it is, 0 to 1.
        case moved(CGFloat)
        /// Let go: far or fast enough to go through with it, or not.
        case ended(through: Bool)
    }

    let page: WKWebView
    let isEnabled: Bool
    let tell: (Moment) -> Void

    /// Whether a touch at `y` is on the video, which YouTube keeps at the page's top.
    static func onVideo(_ y: CGFloat, width: CGFloat) -> Bool { y >= 0 && y <= width * 9 / 16 }
    /// Down, not along or up.
    static func isDown(_ velocity: CGPoint) -> Bool { velocity.y > 0 && velocity.y > abs(velocity.x) * 1.4 }
    /// How far along a swipe of `distance` is, on a page this tall.
    static func share(_ distance: CGFloat, height: CGFloat) -> CGFloat { height > 0 ? min(1, max(0, distance / (height * 0.7))) : 0 }
    /// Let go here, at this speed (points a second): through with it, or back.
    static func goesThrough(_ share: CGFloat, speed: CGFloat) -> Bool { speed > 500 || (share > 0.25 && speed > -200) }

    func makeUIGestureRecognizer(context: Context) -> UIPanGestureRecognizer {
        let pan = Pan()
        pan.maximumNumberOfTouches = 1
        pan.delegate = context.coordinator
        pan.isEnabled = isEnabled
        return pan
    }

    /// It begins only on a clear swipe down (`gestureRecognizerShouldBegin`); then it's Lima's.
    final class Pan: UIPanGestureRecognizer {
        override func canBePrevented(by other: UIGestureRecognizer) -> Bool { false }
    }

    func updateUIGestureRecognizer(_ pan: UIPanGestureRecognizer, context: Context) {
        context.coordinator.page = page
        if pan.isEnabled != isEnabled { pan.isEnabled = isEnabled }
    }

    /// Measured in the window: the page itself shrinks as it's pulled.
    func handleUIGestureRecognizerAction(_ pan: UIPanGestureRecognizer, context: Context) {
        let share = Self.share(pan.translation(in: nil).y, height: page.bounds.height)
        switch pan.state {
        case .began, .changed: tell(.moved(share))
        case .ended: tell(.ended(through: Self.goesThrough(share, speed: pan.velocity(in: nil).y)))
        case .cancelled, .failed: tell(.ended(through: false))
        default: break
        }
    }

    func makeCoordinator(converter: CoordinateSpaceConverter) -> Coordinator { Coordinator(page) }

    @MainActor
    final class Coordinator: NSObject, UIGestureRecognizerDelegate {
        var page: WKWebView

        init(_ page: WKWebView) { self.page = page }

        func gestureRecognizer(_ recognizer: UIGestureRecognizer, shouldReceive touch: UITouch) -> Bool {
            SwipeDown.onVideo(touch.location(in: page).y, width: page.bounds.width)
        }

        func gestureRecognizerShouldBegin(_ recognizer: UIGestureRecognizer) -> Bool {
            guard let pan = recognizer as? UIPanGestureRecognizer else { return false }
            return SwipeDown.isDown(pan.velocity(in: nil))
        }

        /// The page waits to scroll until it's clear this isn't a swipe down.
        func gestureRecognizer(_ recognizer: UIGestureRecognizer, shouldBeRequiredToFailBy other: UIGestureRecognizer) -> Bool {
            other === page.scrollView.panGestureRecognizer
        }
    }
}
