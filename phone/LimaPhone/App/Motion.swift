import SwiftUI

/// Lima's named motions on the phone, so everything moves alike. With Reduce
/// Motion on, each becomes a short fade.
enum Motion {
    /// Bars, buttons and small things arriving or leaving.
    static func quick(_ reduce: Bool) -> Animation { reduce ? fade : .snappy(duration: 0.25) }
    /// Rows and cards finding a new place.
    static func settle(_ reduce: Bool) -> Animation { reduce ? fade : .spring(response: 0.36, dampingFraction: 0.86) }
    /// A page shrinking into its card, or growing out of it.
    static func zoom(_ reduce: Bool) -> Animation { reduce ? fade : .spring(response: 0.4, dampingFraction: 0.9) }
    static let fade = Animation.easeInOut(duration: 0.18)

    static func slide(_ edge: Edge, _ reduce: Bool) -> AnyTransition {
        reduce ? .opacity : .move(edge: edge).combined(with: .opacity)
    }
    static func pop(_ reduce: Bool) -> AnyTransition {
        reduce ? .opacity : .scale(scale: 0.86).combined(with: .opacity)
    }
}
