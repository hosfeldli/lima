import SwiftUI

/// A note written in a moment, from anywhere: the Notebook's +, a long press on
/// the Notebook tab, or `AppRouter.shared.newQuickNote()` (a widget's deep link).
/// Saving makes an ordinary note, which syncs to your Macs at once, and says so
/// with a toast whose Undo moves it to Recently Deleted.
struct QuickNoteSheet: View {
    @Environment(\.dismiss) private var dismiss
    @State private var text = ""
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
                .navigationTitle("Quick Note")
                .navigationBarTitleDisplayMode(.inline)
                .toolbar {
                    ToolbarItem(placement: .cancellationAction) { Button("Cancel") { dismiss() } }
                    ToolbarItem(placement: .confirmationAction) {
                        Button("Save") { save() }
                            .fontWeight(.semibold)
                            .disabled(text.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty)
                            .accessibilityIdentifier("quick-note-save")
                    }
                }
        }
        .presentationDetents([.medium, .large])
        .presentationDragIndicator(.visible)
        .onAppear { focused = true }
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
