import SwiftUI

/// A quick note, from the Quick Note widget or control (`lima://note/new`): a
/// sheet over the Notebook with the keyboard up. Done keeps it as a new note;
/// Cancel, or nothing typed, keeps nothing. Deliberately small: the Notebook's
/// own quick-note screen can replace it (see AppRouter).
struct QuickNoteSheet: View {
    @Environment(\.dismiss) private var dismiss
    @State private var text = ""
    @FocusState private var focused: Bool

    var body: some View {
        NavigationStack {
            TextEditor(text: $text)
                .focused($focused)
                .padding(.horizontal, 12)
                .accessibilityIdentifier("quick-note-text")
                .navigationTitle("Quick Note")
                .navigationBarTitleDisplayMode(.inline)
                .toolbar {
                    ToolbarItem(placement: .cancellationAction) { Button("Cancel") { dismiss() } }
                    ToolbarItem(placement: .confirmationAction) {
                        Button("Done") {
                            let words = text.trimmingCharacters(in: .whitespacesAndNewlines)
                            if !words.isEmpty { _ = try? NotebookStore.shared.create(markdown: text) }
                            dismiss()
                        }
                        .accessibilityIdentifier("quick-note-done")
                    }
                }
                .onAppear { focused = true }
        }
        .presentationDetents([.medium, .large])
    }
}
