import Foundation
import Security

extension CapabilityRegistry {
    /// A random password without bias: bytes outside the largest multiple
    /// of the alphabet's size are thrown away (rejection sampling).
    static func password(length: Int, alphabet: String = "abcdefghijkmnopqrstuvwxyzABCDEFGHJKLMNPQRSTUVWXYZ23456789-_!@#%+=") -> String {
        let characters = Array(alphabet)
        let limit = 256 - (256 % characters.count)
        var out: [Character] = []
        while out.count < length {
            var bytes = [UInt8](repeating: 0, count: length * 2)
            guard SecRandomCopyBytes(kSecRandomDefault, bytes.count, &bytes) == errSecSuccess else { continue }
            for byte in bytes where Int(byte) < limit && out.count < length { out.append(characters[Int(byte) % characters.count]) }
        }
        return String(out)
    }

    /// Runs macOS's colour sampler in Lima's helper app: the hex picked, or
    /// nil when you pressed Escape.
    static func pickColor() async throws -> String? {
        let process = Process()
        process.executableURL = URL(fileURLWithPath: CodeTrust.helperExecutable ?? CodeTrust.selfExecutable)
        process.arguments = ["color-pick"]
        let output = Pipe()
        process.standardOutput = output
        process.standardError = FileHandle.nullDevice
        try process.run()
        await withCheckedContinuation { (continuation: CheckedContinuation<Void, Never>) in
            process.terminationHandler = { _ in continuation.resume() }
        }
        let text = String(decoding: output.fileHandleForReading.readDataToEndOfFile(), as: UTF8.self).trimmingCharacters(in: .whitespacesAndNewlines)
        return text.range(of: "^#[0-9A-F]{6}$", options: .regularExpression) != nil ? text : nil
    }

    /// "#3A7BD5" with its RGB and HSL, one per line (the first line is copied).
    static func describeColor(_ hex: String) -> String {
        let value = Int(hex.dropFirst(), radix: 16) ?? 0
        let (r, g, b) = (Double((value >> 16) & 255) / 255, Double((value >> 8) & 255) / 255, Double(value & 255) / 255)
        let high = max(r, g, b), low = min(r, g, b), lightness = (high + low) / 2
        var hue = 0.0, saturation = 0.0
        if high != low {
            let delta = high - low
            saturation = lightness > 0.5 ? delta / (2 - high - low) : delta / (high + low)
            hue = high == r ? (g - b) / delta + (g < b ? 6 : 0) : high == g ? (b - r) / delta + 2 : (r - g) / delta + 4
            hue *= 60
        }
        let rgb = "rgb(\(Int((r * 255).rounded())), \(Int((g * 255).rounded())), \(Int((b * 255).rounded())))"
        return "\(hex)\n\(rgb)\nhsl(\(Int(hue.rounded())), \(Int((saturation * 100).rounded()))%, \(Int((lightness * 100).rounded()))%)"
    }
}
