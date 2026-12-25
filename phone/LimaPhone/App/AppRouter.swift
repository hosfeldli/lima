import Observation
import SwiftUI

/// What the app shows from outside its screens: the quick note sheet, and a
/// section to switch to. Set it from anywhere (a widget's deep link, the tab
/// bar's long press, the mini player); RootView presents it.
///
///     AppRouter.shared.newQuickNote()   // opens the quick note sheet
///
/// See docs/architecture/phone.md, "Quick note".
@Observable
@MainActor
final class AppRouter {
    static let shared = AppRouter()

    /// The quick note sheet is showing.
    var showQuickNote = false
    /// A section to switch to; RootView switches and clears it.
    var goTo: Section?

    /// Opens the quick note sheet over whatever is showing.
    func newQuickNote() { showQuickNote = true }
}
