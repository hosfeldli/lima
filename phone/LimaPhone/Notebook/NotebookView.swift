import SwiftUI

struct NotebookView: View {
    var body: some View {
        NavigationStack {
            ContentUnavailableView("No notes yet", systemImage: "note.text",
                                   description: Text("Notes from your Macs show here once this phone is paired."))
                .navigationTitle("Notebook")
        }
    }
}
