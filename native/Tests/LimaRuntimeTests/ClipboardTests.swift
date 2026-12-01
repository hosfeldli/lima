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
    }
}

@Test func anUnchangedClipboardIsNeverTakenAsASelection() {
    #expect(GrammarSelection.copied("old text", before: 7, after: 7, types: []) == nil)
    #expect(GrammarSelection.copied("picked", before: 7, after: 8, types: []) == "picked")
    #expect(GrammarSelection.copied(nil, before: 7, after: 8, types: []) == nil)
    #expect(GrammarSelection.copied(" \n ", before: 7, after: 8, types: []) == nil)
    #expect(GrammarSelection.copied(String(repeating: "a", count: 8001), before: 7, after: 8, types: []) == nil)
}

@Test func wholeLineCopiesAndProtectedTextAreRefused() {
    for ending in ["\n", "\r\n", "\r"] {
        #expect(GrammarSelection.copied("let x = 1" + ending, before: 1, after: 2, types: []) == nil)
    }
    #expect(GrammarSelection.copied("one\ntwo\n", before: 1, after: 2, types: []) == "one\ntwo\n")
    #expect(GrammarSelection.copied("one line", before: 1, after: 2, types: [], editorData: #"{"isFromEmptySelection":true}"#) == nil)
    #expect(GrammarSelection.copied("hunter2", before: 1, after: 2, types: ["org.nspasteboard.ConcealedType"]) == nil)
}

@Test func aNewerCopyIsNeverOverwritten() {
    #expect(GrammarSelection.mayRestore(current: 8, captured: 8))
    #expect(!GrammarSelection.mayRestore(current: 9, captured: 8))
}

@Test func historySkipsOnlyBorrowedChanges() async throws {
    let dir = TestEnvironment.freshDirectory()
    defer { try? FileManager.default.removeItem(at: dir) }
    let key = FileKeyProvider(url: URL(fileURLWithPath: ProcessInfo.processInfo.environment["LIMA_KEY_FILE"]!))
    let history = ClipboardHistory(store: try EncryptedStore(directory: dir, keyProvider: key))
    #expect(await history.shouldRecord(change: 5))
    await history.hold()
    #expect(await !history.shouldRecord(change: 6), "nothing is recorded while ⌘G borrows the clipboard")
    await history.release(ignoring: [6, 7])
    #expect(await !history.shouldRecord(change: 7), "the change that put the clipboard back")
    #expect(await history.shouldRecord(change: 8), "a real copy made afterwards")

    // A real copy made during the hold is still recorded once it ends.
    await history.hold()
    #expect(await !history.shouldRecord(change: 10))
    await history.release(ignoring: [9])
    #expect(await history.shouldRecord(change: 10))

    // If ⌘G never reports back, the hold runs out.
    await history.hold()
    #expect(await history.shouldRecord(change: 11, now: Date().addingTimeInterval(4)))
}
