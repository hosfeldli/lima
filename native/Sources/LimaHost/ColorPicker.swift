import AppKit
import Foundation

/// `lima-helper.app … color-pick`: macOS's own colour sampler (the
/// magnifier you point at any pixel on any display). Prints the colour as
/// sRGB hex and exits; Escape prints nothing. Started by the runtime's
/// "Pick Colour from Screen" utility, which you asked for, so the helper
/// may come forward for the moment the sampler needs.
enum ColorPicker {
    /// Called from the top of main.swift, on the main thread.
    static func run() -> Never {
        MainActor.assumeIsolated { sample() }
        exit(1)
    }

    @MainActor private static func sample() {
        let app = NSApplication.shared
        app.setActivationPolicy(.accessory)
        DispatchQueue.main.async {
            app.activate(ignoringOtherApps: true)
            NSColorSampler().show { color in
                guard let color = color?.usingColorSpace(.sRGB) else { exit(1) }
                let channels = [color.redComponent, color.greenComponent, color.blueComponent].map { Int(($0 * 255).rounded()) }
                print(String(format: "#%02X%02X%02X", channels[0], channels[1], channels[2]))
                exit(0)
            }
        }
        // Nobody picked within two minutes: give up.
        DispatchQueue.main.asyncAfter(deadline: .now() + 120) { exit(1) }
        app.run()
    }
}
