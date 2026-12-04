import Carbon
import Foundation
import Testing
import LimaStorage
@testable import LimaRuntime

struct ClipboardTests {
    @Test func secretsAreNeverKept() {
        for secret in ["sk-proj-abcdefghijklmnopqrstuvwx", "ghp_abcdefghijklmnopqrstuvwxyz0123456789", "AKIAABCDEFGHIJKLMNOP",
                       "eyJhbGciOiJIUzI1NiJ9.eyJzdWIiOiIxMjM0NTY3ODkwIn0.dozjgNryP4J3jVmNHl0w5N_XgL0n3I9PlFUP0THsR8U",
                       "-----BEGIN OPENSSH PRIVATE KEY-----\nabc\n-----END OPENSSH PRIVATE KEY-----", "Xk9fQ2LmP7vR4tY8wZ1nB6cD3eF0gH5jK2"] {
            #expect(ClipboardRules.looksSecret(secret), "\(secret.prefix(12))")
        }
        for ordinary in ["Review the updated release notes", "https://lima.liamhosfeld.com", "npm run build", "#6586A6", "550e8400e29b41d4a716446655440000"] {
            #expect(!ClipboardRules.looksSecret(ordinary), "\(ordinary)")
        }
        #expect(ClipboardRules.neverRecord.contains("com.1password.1password"))
        #expect(ClipboardRules.concealedTypes.contains("org.nspasteboard.ConcealedType"))
    }

    @Test func entriesAreSortedByKind() {
        #expect(ClipboardRules.kind(of: "https://lima.liamhosfeld.com") == .link)
        #expect(ClipboardRules.kind(of: "#6586A6") == .color)
        #expect(ClipboardRules.kind(of: "npm run build") == .code)
        #expect(ClipboardRules.kind(of: "func hello() {\n  print(1)\n}") == .code)
        #expect(ClipboardRules.kind(of: "Review the updated release notes") == .text)
    }

    @Test func limitsAgeOutUnpinnedItemsOnly() async throws {
        let dir = TestEnvironment.freshDirectory()
        defer { try? FileManager.default.removeItem(at: dir) }
        let store = try EncryptedStore(directory: dir, keyProvider: FileKeyProvider(url: URL(fileURLWithPath: ProcessInfo.processInfo.environment["LIMA_KEY_FILE"]!)))
        let history = ClipboardHistory(store: store)
        var settings = ClipboardSettings()
        settings.enabled = true
        settings.paused = true
        try await history.update(settings)
        let now = Date().timeIntervalSince1970 * 1000
        for (id, age, pinned) in [("new", 0.0, false), ("old", 10.0, false), ("pinned", 30.0, true)] {
            try await store.put(ClipboardEntry(id: id, kind: .text, text: id, rich: false, image: nil, app: "Notes", bundleId: "com.apple.Notes",
                                               at: now - age * 86_400_000, pinned: pinned, bytes: 3), collection: ClipboardHistory.collection, id: id)
        }
        try await history.prune(now: now)
        #expect(try await history.entries().map(\.id) == ["pinned", "new"], "pinned first, the 10-day-old item is gone")
        #expect(try await history.entries(query: "new").map(\.id) == ["new"])
        // Turning history off erases it, pins and all.
        settings.enabled = false
        try await history.update(settings)
        #expect(try await history.entries().isEmpty)
    }

    @MainActor @Test func shortcutsNeedCommandOrControl() {
        #expect(ClipboardShortcut.parse("cmd+shift+2") != nil)
        #expect(ClipboardShortcut.parse("ctrl+cmd+e") != nil)
        #expect(ClipboardShortcut.parse("shift+e") == nil, "plain typing is never a global shortcut")
        #expect(ClipboardShortcut.parse("cmd+shift") == nil)
        #expect(ClipboardShortcut.parse("cmd+a+b") == nil, "one key per shortcut")
    }

    @Test func clipboardHistoryIsControlCommandV() {
        let keys = ClipboardShortcut.parse(ClipboardShortcut.clipboardSpec)
        #expect(keys?.0 == UInt32(kVK_ANSI_V) && keys?.1 == UInt32(cmdKey | controlKey), "⌃⌘V, not Zen's ⌥⌘V or plain-text ⇧⌘V")
        #expect(ClipboardShortcut.isClipboardKeys("cmd+ctrl+v"))
        #expect(!ClipboardShortcut.isClipboardKeys("alt+cmd+v"))
        #expect(!ClipboardShortcut.isClipboardKeys("cmd+shift+v"))
    }

    @Test func searchShortcutAcceptsSpace() {
        #expect(ClipboardShortcut.parse("cmd+space") != nil)
        #expect(ClipboardShortcut.parse("alt+space") != nil, "⌥Space is the fallback when Spotlight keeps ⌘Space")
        #expect(ClipboardShortcut.parse("ctrl+space") != nil)
        #expect(ClipboardShortcut.parse("alt+v") == nil, "⌥ alone types characters")
        #expect(ClipboardShortcut.parse("shift+space") == nil)
        #expect(Runtime.defaultSearchShortcut == "cmd+space")
    }

    @Test func helperArgumentsListEachShortcutOnce() {
        #expect(ClipboardShortcutProcess.arguments(clipboard: true, extract: "cmd+shift+2", search: "cmd+space")
                == ["clipboard-shortcut", "--clipboard", "--extract", "cmd+shift+2", "--search", "cmd+space"])
        #expect(ClipboardShortcutProcess.arguments(clipboard: false, extract: nil, search: "bogus") == ["clipboard-shortcut"])
        #expect(ClipboardShortcutProcess.arguments(clipboard: false, extract: nil, search: nil, note: "ctrl+alt+cmd+n")
                == ["clipboard-shortcut", "--note", "ctrl+alt+cmd+n"])
    }

    @Test func spotlightConflictFollowsSymbolicHotKeys() {
        // Never customized: Spotlight has ⌘Space.
        #expect(ClipboardShortcut.spotlightOwns("cmd+space", hotKeys: nil))
        #expect(!ClipboardShortcut.spotlightOwns("alt+space", hotKeys: nil))
        let on: [String: Any] = ["64": ["enabled": true, "value": ["parameters": [32, 49, 1_048_576], "type": "standard"]]]
        let off: [String: Any] = ["64": ["enabled": false, "value": ["parameters": [32, 49, 1_048_576], "type": "standard"]]]
        let moved: [String: Any] = ["64": ["enabled": true, "value": ["parameters": [32, 49, 1_048_576 | 524_288], "type": "standard"]]]
        #expect(ClipboardShortcut.spotlightOwns("cmd+space", hotKeys: on))
        #expect(!ClipboardShortcut.spotlightOwns("cmd+space", hotKeys: off), "Spotlight's shortcut turned off frees ⌘Space")
        #expect(!ClipboardShortcut.spotlightOwns("cmd+space", hotKeys: moved))
        #expect(ClipboardShortcut.spotlightOwns("alt+cmd+space", hotKeys: moved))
    }
}

@Test func clipboardChecksSlowDownWhenYouAreAwayOrTheMacIsHot() {
    #expect(ClipboardHistory.pollInterval(thermal: .nominal, lowPower: false, idleSeconds: 2) == 700)
    #expect(ClipboardHistory.pollInterval(thermal: .nominal, lowPower: false, idleSeconds: 60) == 1500)
    #expect(ClipboardHistory.pollInterval(thermal: .nominal, lowPower: false, idleSeconds: 600) == 4000)
    #expect(ClipboardHistory.pollInterval(thermal: .nominal, lowPower: true, idleSeconds: 2) == 2000)
    #expect(ClipboardHistory.pollInterval(thermal: .serious, lowPower: false, idleSeconds: 2) == 2000)
    #expect(ClipboardHistory.pollInterval(thermal: .critical, lowPower: false, idleSeconds: 2) == 5000)
}
