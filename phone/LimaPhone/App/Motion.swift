import SwiftUI

/// Lima's named motions on the phone, on the Mac's own times and curves
/// (theme.css `--lima-duration-*`, `--lima-ease`), so everything moves alike. With
/// Reduce Motion on, each becomes a short fade.
enum Motion {
    /// Bars, buttons and small things arriving or leaving.
    static func quick(_ reduce: Bool) -> Animation { reduce ? fade : .timingCurve(0.2, 0.8, 0.25, 1, duration: 0.18) }
    /// Rows and cards finding a new place.
    static func settle(_ reduce: Bool) -> Animation { reduce ? fade : .timingCurve(0.2, 0.8, 0.25, 1, duration: 0.22) }
    /// A toast or card rising in: the Mac's spring, about 8% over and back.
    static func rise(_ reduce: Bool) -> Animation { reduce ? fade : .spring(response: 0.32, dampingFraction: 0.63) }
    /// What a finger let go of, going on from its speed.
    static func follow(_ reduce: Bool) -> Animation { reduce ? fade : .snappy(duration: 0.25) }
    static let fade = Animation.easeInOut(duration: 0.18)

    static func slide(_ edge: Edge, _ reduce: Bool) -> AnyTransition {
        reduce ? .opacity : .move(edge: edge).combined(with: .opacity)
    }
    static func pop(_ reduce: Bool) -> AnyTransition {
        reduce ? .opacity : .scale(scale: 0.86).combined(with: .opacity)
    }
}
