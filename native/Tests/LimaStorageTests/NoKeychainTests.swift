import Foundation
import Testing

/// Lima never reads or writes the macOS Keychain (docs/architecture/
/// secrets.md). The exceptions: the one-time move of what earlier versions
/// kept there (`KeychainMigration.swift` and the legacy data key's
/// read-and-delete at the end of `KeyProvider.swift`), and the store's and
/// secrets' keys in the silent Data Protection keychain
/// (`DataProtectionKeychain.swift`, finding L-2), checked on its own below.
/// Any new Keychain call anywhere else in the native code fails this test.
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
            if relative == "Sources/LimaStorage/DataProtectionKeychain.swift" { continue }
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

/// The one keychain Lima uses can never prompt: every query goes through one
/// builder that names the Data Protection keychain, Lima's access group,
/// "this device only", no sync, and a context that forbids interaction;
/// items are only read and added (never changed, deleted, or gated by
/// Touch ID or a password); and only the helper's `key-store` runs it.
@Test func theDataProtectionKeychainIsSilentAndOnlyHoldsLimasKeys() throws {
    let native = URL(fileURLWithPath: #filePath).deletingLastPathComponent().deletingLastPathComponent().deletingLastPathComponent()
    let text = try String(contentsOf: native.appendingPathComponent("Sources/LimaStorage/DataProtectionKeychain.swift"), encoding: .utf8)
    let code = text.components(separatedBy: "\n").map { $0.components(separatedBy: "//").first ?? $0 }.joined(separator: "\n")
    for required in ["kSecUseDataProtectionKeychain as String: true", "kSecAttrAccessGroup as String: accessGroup",
                     "kSecAttrSynchronizable as String: false", "kSecAttrAccessibleAfterFirstUnlockThisDeviceOnly",
                     "context.interactionNotAllowed = true", "kSecUseAuthenticationContext as String: context"] {
        #expect(code.contains(required), "missing \(required)")
    }
    for forbidden in ["SecItemUpdate", "SecItemDelete", "SecAccessControl", "kSecClassInternetPassword", "kSecClassKey",
                      "kSecAttrSynchronizable as String: true", "SecKeychain", "kSecUseAuthenticationUI", "evaluatePolicy"] {
        #expect(!code.contains(forbidden), "\(forbidden) in DataProtectionKeychain.swift")
    }
    // Both calls take a query from the one builder.
    let calls = try NSRegularExpression(pattern: #"SecItem(CopyMatching|Add)\((\w+) as CFDictionary"#)
    let found = calls.matches(in: code, range: NSRange(code.startIndex..., in: code))
    #expect(found.count == 2)
    for match in found {
        let name = String(code[Range(match.range(at: 2), in: code)!])
        #expect(code.contains("var \(name) = query(account)"), "\(name) comes from query(_:)")
    }
    // Only the helper's key-store command and its tests construct it.
    var users: [String] = []
    for folder in ["Sources", "Extensions"] {
        guard let files = FileManager.default.enumerator(at: native.appendingPathComponent(folder), includingPropertiesForKeys: nil) else { continue }
        for case let file as URL in files where file.pathExtension == "swift" && file.lastPathComponent != "DataProtectionKeychain.swift" {
            let source = try String(contentsOf: file, encoding: .utf8).components(separatedBy: "\n")
                .map { $0.components(separatedBy: "//").first ?? $0 }.joined(separator: "\n")
            if source.contains("DataProtectionKeychain.") || source.contains("DataProtectionKeychain(") { users.append(file.lastPathComponent) }
        }
    }
    #expect(users == ["KeyStoreHelper.swift"])
}
