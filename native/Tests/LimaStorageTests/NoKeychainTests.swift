import Foundation
import Testing

/// Lima never reads or writes the macOS Keychain (docs/architecture/
/// secrets.md). The only exception is the one-time move of what earlier
/// versions kept there: `KeychainMigration.swift` and the legacy data key's
/// read-and-delete at the end of `KeyProvider.swift`. Any new Keychain call
/// anywhere in the native code fails this test.
@Test func noNativeCodeOutsideTheOneTimeMoveTouchesTheKeychain() throws {
    let native = URL(fileURLWithPath: #filePath).deletingLastPathComponent().deletingLastPathComponent().deletingLastPathComponent()
    let forbidden = try NSRegularExpression(pattern: [
        #"\bSecItem[A-Za-z]*\b"#, #"\bSecKeychain[A-Za-z]*\b"#, #"\bkSecClass[A-Za-z]*\b"#, #"\bkSecAttrService\b"#,
        #"\bkSecAttrAccessGroup\b"#, #"\bkSecUseDataProtectionKeychain\b"#, #"\bkSecMatch[A-Za-z]*\b"#,
        #"(find|add|delete)-(generic|internet)-password"#, #"/usr/bin/security\b"#, #"\bSecTrustSettings[A-Za-z]*\b"#,
    ].joined(separator: "|"))
    var found: [String] = []
    var migrationSeen = false
    for folder in ["Sources", "Extensions"] {
        let root = native.appendingPathComponent(folder)
        guard let files = FileManager.default.enumerator(at: root, includingPropertiesForKeys: nil) else { continue }
        for case let file as URL in files where file.pathExtension == "swift" {
            let relative = file.path.replacingOccurrences(of: native.path + "/", with: "")
            var text = try String(contentsOf: file, encoding: .utf8)
            if relative == "Sources/LimaStorage/KeychainMigration.swift" { migrationSeen = true; continue }
            if relative == "Sources/LimaStorage/KeyProvider.swift", let start = text.range(of: "extension KeychainKeyProvider {") {
                // The legacy key's one read and delete; the rest of the file is checked.
                let end = text.range(of: "\n}\n", range: start.upperBound..<text.endIndex)?.upperBound ?? text.endIndex
                text.removeSubrange(start.lowerBound..<end)
            }
            for (index, line) in text.components(separatedBy: "\n").enumerated() {
                let code = line.components(separatedBy: "//").first ?? line
                if forbidden.firstMatch(in: code, range: NSRange(code.startIndex..., in: code)) != nil {
                    found.append("\(relative):\(index + 1): \(line.trimmingCharacters(in: .whitespaces))")
                }
            }
        }
    }
    #expect(migrationSeen, "the scan didn't find native/Sources")
    #expect(found.isEmpty, "Keychain use outside the one-time move:\n\(found.joined(separator: "\n"))")
}
