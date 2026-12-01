import AppKit
import Carbon

/// ⌘G's rules for what counts as selected text. They touch no app and no
/// clipboard, so the tests cover them directly.
enum GrammarSelection {
    static let limit = 8000

    static func usable(_ text: String?) -> String? {
        guard let text, text.count <= limit, !text.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty else { return nil }
        return text
    }

    /// The selection a temporary ⌘C found, or nil. An unchanged clipboard means
    /// nothing was selected. With nothing selected, some editors copy the whole
    /// line, so one line ending in a line break isn't taken as a selection.
    static func copied(_ text: String?, before: Int, after: Int, types: [String], editorData: String? = nil) -> String? {
        guard after != before, let text = usable(text),
              !types.contains(where: { ClipboardRules.concealedTypes.contains($0) }),
              editorData?.contains("\"isFromEmptySelection\":true") != true else { return nil }
        let body = text.hasSuffix("\r\n") || text.hasSuffix("\n") || text.hasSuffix("\r") ? String(text.dropLast()) : nil
        if let body, !body.contains(where: \.isNewline) { return nil }
        return text
    }

    /// The old clipboard goes back only over our own copy, never a newer one.
    static func mayRestore(current: Int, captured: Int) -> Bool { current == captured }

    enum Style: String, CaseIterable, Sendable {
        case grammar, rewrite, shorten, tone

        var title: String {
            switch self {
            case .grammar: "Grammar"
            case .rewrite: "Rewrite"
            case .shorten: "Shorten"
            case .tone: "Change Tone"
            }
        }

        var instruction: String {
            switch self {
            case .grammar: "Correct only spelling, punctuation, and grammar in the JSON string below. Keep the language, meaning, formatting and tone."
            case .rewrite: "Rewrite the JSON string below so it reads clearly and naturally. Keep the language, meaning, facts and formatting."
            case .shorten: "Shorten the JSON string below. Keep the language, every important fact, the formatting and the tone."
            case .tone: "Rewrite the JSON string below in a warm, professional tone. Keep the language, meaning, facts and formatting."
            }
        }
    }

    /// The shortcuts Settings offers.
    enum Shortcut: String, CaseIterable, Sendable {
        case commandG, controlOptionG, optionCommandG

        var carbonModifiers: UInt32 {
            switch self {
            case .commandG: UInt32(cmdKey)
            case .controlOptionG: UInt32(controlKey | optionKey)
            case .optionCommandG: UInt32(optionKey | cmdKey)
            }
        }

        var flags: CGEventFlags {
            switch self {
            case .commandG: .maskCommand
            case .controlOptionG: [.maskControl, .maskAlternate]
            case .optionCommandG: [.maskAlternate, .maskCommand]
            }
        }
    }
}

/// Reads the selection with a temporary ⌘C, for apps that don't share it with
/// Accessibility, then puts the clipboard back.
@MainActor
enum SelectionCopy {
    private static let maxSavedBytes = 32_000_000
    private static let editorType = NSPasteboard.PasteboardType("vscode-editor-data")

    /// Every item in full, or nil when it couldn't all be put back.
    private static func save(_ board: NSPasteboard) -> [[(NSPasteboard.PasteboardType, Data)]]? {
        var total = 0
        var saved: [[(NSPasteboard.PasteboardType, Data)]] = []
        for item in board.pasteboardItems ?? [] {
            var contents: [(NSPasteboard.PasteboardType, Data)] = []
            for type in item.types {
                guard let data = item.data(forType: type) else { return nil }
                total += data.count
                guard total <= maxSavedBytes else { return nil }
                contents.append((type, data))
            }
            saved.append(contents)
        }
        return saved
    }

    static func press(_ key: Int, _ flags: CGEventFlags, pid: pid_t) {
        let source = CGEventSource(stateID: .privateState)
        for down in [true, false] {
            let event = CGEvent(keyboardEventSource: source, virtualKey: CGKeyCode(key), keyDown: down)
            event?.flags = flags
            // Straight to the app, so Lima's own shortcut doesn't catch it.
            event?.postToPid(pid)
        }
    }

    /// `hold` pauses clipboard history (false: leave the clipboard alone), and
    /// `release` gives it the changes that were Lima's.
    static func read(from pid: pid_t, hold: () async -> Bool, release: (Set<Int>) async -> Void) async -> String? {
        func allowed() -> Bool {
            !IsSecureEventInputEnabled() && NSWorkspace.shared.frontmostApplication?.processIdentifier == pid
                && !ClipboardRules.neverRecord.contains(NSWorkspace.shared.frontmostApplication?.bundleIdentifier ?? "")
        }
        guard AXIsProcessTrusted(), allowed(), await hold() else { return nil }
        let board = NSPasteboard.general
        let before = board.changeCount
        // Checked again: the app may have changed while history paused.
        guard let saved = save(board), board.changeCount == before, allowed() else { await release([]); return nil }
        press(kVK_ANSI_C, .maskCommand, pid: pid)
        for _ in 0..<40 where board.changeCount == before { try? await Task.sleep(for: .milliseconds(25)) }
        let captured = board.changeCount
        guard captured != before else { await release([]); return nil }
        let text = GrammarSelection.copied(board.string(forType: .string), before: before, after: captured,
                                           types: (board.types ?? []).map(\.rawValue), editorData: board.string(forType: editorType))
        // Two changes means something else was copied too: keep the newest.
        var ours: Set<Int> = []
        let alone = captured == before + 1
        if alone {
            ours.insert(captured)
            if GrammarSelection.mayRestore(current: board.changeCount, captured: captured) {
                board.clearContents()
                let items = saved.map { contents in
                    let item = NSPasteboardItem()
                    for (type, data) in contents { item.setData(data, forType: type) }
                    return item
                }
                if !items.isEmpty { board.writeObjects(items) }
                ours.insert(board.changeCount)
            }
        }
        await release(ours)
        return alone && allowed() ? text : nil
    }
}
