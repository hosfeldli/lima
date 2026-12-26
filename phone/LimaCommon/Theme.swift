import SwiftUI

/// Lima's colours: graphite for actions, lime only where Lima acts
/// (docs/architecture/design-system.md).
enum Theme {
    static let accent = Color(light: 0x2C2F34, dark: 0xE8E9EC)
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
