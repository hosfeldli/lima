import SwiftUI

/// Lima's colours: graphite for actions, lime only where Lima acts
/// (docs/architecture/design-system.md).
enum Theme {
    static let accent = Color(light: 0x2C2F34, dark: 0xE8E9EC)
    /// Text on a filled button (`--lima-accent-contrast`): iOS's white is lost on dark's pale accent.
    static let onAccent = Color(light: 0xFFFFFF, dark: 0x1C1D1F)
    // Surfaces, lines and text, as theme.css has them on the Mac.
    /// A page's own background (`--lima-bg`).
    static let page = Color(light: 0xFFFFFF, dark: 0x1C1D1F)
    /// Bars and the lists you go places from: the Mac's sidebar (`--lima-sidebar`).
    static let side = Color(light: 0xF2F3F5, dark: 0x202124)
    /// Cards, toasts and a list's rows, on `side`.
    static let card = Color(light: 0xFFFFFF, dark: 0x26282B)
    /// Fields and grey buttons (`--lima-elevated`).
    static let raised = Color(light: 0xE6E9EE, dark: 0x313338)
    static let line = Color(light: 0xE2E4E8, dark: 0x3A3D42)
    static let ink = Color(light: 0x222428, dark: 0xECEDEF)
    /// `ink` for UIKit's text.
    static let inkText = UIColor(ink)
    static let secondary = Color(light: 0x4F545C, dark: 0xC3C6CC)
    static let muted = Color(light: 0x666B73, dark: 0xA2A6AE)
    static let error = Color(light: 0xC0504D, dark: 0xE3807C)
    /// The row you're on: white in light, ink at 10% in dark.
    static let selected = Color(light: 0xFFFFFF, dark: 0x36373A)
    /// The row under a finger.
    static let pressed = ink.opacity(0.1)

    /// The Mac's corners. Its 8 px rows and controls are 10 here, on rows half as tall again.
    enum Radius {
        static let inner: CGFloat = 6
        static let control: CGFloat = 10
        static let card: CGFloat = 12
        static let panel: CGFloat = 14
    }
    static let signal = Color(light: 0x4A601A, dark: 0xCFE08F)
    static let signalFill = Color(light: 0xE5EDCF, dark: 0x3A4524)
    /// The desk under the Cookbook (theme.css `--lima-book-desk`).
    static let bookDesk = Color(light: 0xE8DFCF, dark: 0x1B1A18)
    /// The bars around a private page: graphite in light and dark, drawn dark.
    static let privateChrome = Color(light: 0x2C2F34, dark: 0x2C2F34)
}

extension Color {
    init(light: UInt32, dark: UInt32) {
        self.init(uiColor: UIColor { traits in
            let hex = traits.userInterfaceStyle == .dark ? dark : light
            return UIColor(
                red: CGFloat((hex >> 16) & 0xFF) / 255,
                green: CGFloat((hex >> 8) & 0xFF) / 255,
                blue: CGFloat(hex & 0xFF) / 255,
                alpha: 1)
        })
    }
}

extension View {
    /// Primary, secondary and tertiary text as the Mac's. Not on a whole screen: it
    /// would draw the tab bar's and toolbars' symbols in three shades.
    func limaText() -> some View { foregroundStyle(Theme.ink, Theme.muted, Theme.muted.opacity(0.6)) }

    /// A screen with a bar at its foot: the page's colour behind the clock, the bar's
    /// behind the tab bar.
    func barScreen(isPrivate: Bool = false) -> some View {
        background {
            VStack(spacing: 0) {
                isPrivate ? Theme.privateChrome : Theme.page
                isPrivate ? Theme.privateChrome : Theme.side
            }
            .ignoresSafeArea()
        }
    }

    /// The bar at the foot of a screen: the sidebar's grey under a hairline.
    func limaBar(isPrivate: Bool = false) -> some View {
        frame(height: 56)
            .background { (isPrivate ? Theme.privateChrome : Theme.side).ignoresSafeArea(edges: .horizontal) }
            .overlay(alignment: .top) { if !isPrivate { Theme.line.frame(height: 0.5) } }
    }

    /// The field in a bar, or its name at rest.
    func barField(isPrivate: Bool = false) -> some View {
        frame(maxWidth: .infinity)
            .frame(height: 44)
            .background(isPrivate ? Color.white.opacity(0.12) : Theme.raised, in: .rect(cornerRadius: Theme.Radius.control))
    }

    /// A list standing on the bar.
    func panelShape() -> some View {
        limaText()
            .background(Theme.side)
            .clipShape(.rect(topLeadingRadius: Theme.Radius.panel, topTrailingRadius: Theme.Radius.panel))
            .shadow(color: .black.opacity(0.14), radius: 16, y: -2)
    }

    /// Something floating over a screen: a toast, the mini player.
    func floatingCard() -> some View {
        limaText()
            .background(Theme.card, in: .rect(cornerRadius: Theme.Radius.card))
            .overlay { RoundedRectangle(cornerRadius: Theme.Radius.card).strokeBorder(Theme.line, lineWidth: 0.5) }
            .shadow(color: .black.opacity(0.14), radius: 12, y: 4)
    }
}

/// A list in Lima's colours, used for every one: cards on the sidebar's grey, or
/// (`plain`) rows straight on the page.
struct LimaList<Content: View>: View {
    var plain = false
    @ViewBuilder var content: Content

    var body: some View {
        styled
            .scrollContentBackground(.hidden)
            .background(plain ? Theme.page : Theme.side)
    }

    @ViewBuilder
    private var styled: some View {
        let rows = List {
            Group { content }
                .limaText()
                .listRowBackground(plain ? Theme.page : Theme.card)
                .listRowSeparatorTint(Theme.line)
        }
        if plain { rows.listStyle(.plain) } else { rows.listStyle(.insetGrouped) }
    }
}
