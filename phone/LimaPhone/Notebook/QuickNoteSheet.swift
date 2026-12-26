import SwiftUI

/// A note written in a moment, from anywhere: the Notebook's +, a long press on
/// the Notebook tab, or `AppRouter.shared.newQuickNote()` (a widget's deep link).
/// Saving makes an ordinary note, which syncs to your Macs at once, and says so
/// with a toast whose Undo moves it to Recently Deleted.
struct QuickNoteSheet: View {
    @Environment(\.dismiss) private var dismiss
    @State private var text = ""
    @State private var dictation = Dictation()
    @State private var assist = NoteAssist()
    @FocusState private var focused: Bool

    var body: some View {
        NavigationStack {
            TextEditor(text: $text)
                .focused($focused)
                .font(.body)
                .scrollContentBackground(.hidden)
                .padding(.horizontal, 12)
                .accessibilityIdentifier("quick-note-text")
                .overlay(alignment: .topLeading) {
                    if text.isEmpty {
                        Text("Write something…")
                            .foregroundStyle(.tertiary)
                            .padding(.horizontal, 17)
                            .padding(.vertical, 8)
                            .allowsHitTesting(false)
                    }
                }
                .safeAreaInset(edge: .bottom, spacing: 0) {
                    bottomBar.onGeometryChange(for: CGFloat.self) { $0.size.height } action: { LimaToast.shared.lift = $0 }
                }
                .navigationTitle("Quick Note")
                .navigationBarTitleDisplayMode(.inline)
                .toolbar {
                    ToolbarItem(placement: .cancellationAction) { Button("Cancel") { dismiss() } }
                    ToolbarItem(placement: .confirmationAction) {
                        Button("Save") { save() }
                            .fontWeight(.semibold)
                            .disabled(text.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty || dictation.isActive)
                            .accessibilityIdentifier("quick-note-save")
                    }
                }
                .onChange(of: text) { _, value in assist.refresh(value) }
        }
        // The sheet covers the section's toast, so it shows its own.
        .overlay(alignment: .bottom) { LimaToastView() }
        .presentationDetents([.medium, .large])
        .presentationDragIndicator(.visible)
        .onAppear { focused = true }
        .onDisappear {
            LimaToast.shared.lift = 0
            dictation.cancel()
        }
    }

    @ViewBuilder
    private var bottomBar: some View {
        if dictation.state != .idle {
            DictationPanel(dictation: dictation)
        } else {
            VStack(spacing: 0) {
                SuggestionsBar(assist: assist) { suggestion in
                    assist.accept(suggestion, in: text, apply: { text = $0 }, current: { text })
                }
                HStack {
                    Spacer()
                    Button {
                        dictation.start { raw in insertDictation(raw) }
                    } label: {
                        Label("Dictate", systemImage: "mic").font(.subheadline.weight(.semibold))
                    }
                    .buttonStyle(.bordered)
                    .tint(Theme.accent)
                    .accessibilityIdentifier("quick-note-dictate")
                }
                .padding(.horizontal, 16)
                .padding(.vertical, 8)
            }
        }
    }

    /// Dictation goes at the end of what's written.
    private func insertDictation(_ raw: String) {
        let at = NSRange(location: (text as NSString).length, length: 0)
        DictationInsert.finish(raw, startsSentence: NoteEditing.startsSentence(in: text, at: at.location), insert: { cleaned in
            let spaced = NoteEditing.spaced(cleaned, in: text, replacing: at)
            text += spaced
            return NSRange(location: at.location, length: (spaced as NSString).length)
        }, restore: { range, cleaned, raw in
            let source = text as NSString
            guard NSMaxRange(range) <= source.length else { return }
            let current = source.substring(with: range)
            let core = current.trimmingCharacters(in: .whitespacesAndNewlines)
            guard core == cleaned.trimmingCharacters(in: .whitespacesAndNewlines), let inner = current.range(of: core) else { return }
            text = source.replacingCharacters(in: range, with: current.replacingCharacters(in: inner, with: raw))
        })
    }

    private func save() {
        guard QuickNote.save(text) != nil else { return }
        dismiss()
    }
}

/// Saving a quick note: the note, then the toast with Undo.
@MainActor
enum QuickNote {
    @discardableResult
    static func save(_ text: String, store: NotebookStore = .shared, toast: LimaToast = .shared) -> Note? {
        let markdown = text.trimmingCharacters(in: .whitespacesAndNewlines)
        guard !markdown.isEmpty, let note = try? store.create(markdown: markdown) else { return nil }
        // create records the note's history, and PhoneNotebookSync sends it from there.
        let detail = PhoneSync.shared.paired && PhoneSync.shared.isOn("notebook") ? "Syncing to your Macs" : nil
        toast.show("Saved to Notebook", detail: detail) {
            store.trash(note.id)
        }
        return note
    }
}
