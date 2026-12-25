import SwiftUI

/// The Notebook: it opens to the list of notes.
struct NotebookView: View {
    private let store = NotebookStore.shared
    @Bindable private var router = AppRouter.shared
    @State private var path: [NoteRoute] = []
    @State private var query = ""

    var body: some View {
        let notes = filtered
        NavigationStack(path: $path) {
            Group {
                if store.list.isEmpty {
                    ContentUnavailableView {
                        Label("No notes yet", systemImage: "note.text")
                    } description: {
                        Text("Write one here. Notes from your Macs show up once this iPhone is paired.")
                    } actions: {
                        Button("New Note") { newNote() }.buttonStyle(.borderedProminent)
                    }
                } else {
                    List {
                        ForEach(notes) { note in
                            NavigationLink(value: NoteRoute(id: note.id)) { NoteRow(note: note) }
                                .swipeActions(edge: .trailing) {
                                    Button("Delete", systemImage: "trash", role: .destructive) { store.trash(note.id) }
                                }
                                .swipeActions(edge: .leading) {
                                    Button(note.pinned ? "Unpin" : "Pin", systemImage: note.pinned ? "pin.slash" : "pin") {
                                        store.setPinned(note.id, !note.pinned)
                                    }
                                    .tint(Theme.accent)
                                }
                        }
                        if notes.isEmpty { ContentUnavailableView.search(text: query) }
                    }
                    .listStyle(.plain)
                    .searchable(text: $query, prompt: "Search notes")
                    .animation(.default, value: notes.map(\.id))
                }
            }
            .navigationTitle("Notebook")
            .navigationDestination(for: NoteRoute.self) { route in
                NoteEditorView(id: route.id, isNew: route.isNew)
            }
            // `lima://note/<id>` (the Recent Notes widget): that note, on top of the list.
            .onChange(of: router.note, initial: true) { _, id in
                guard let id else { return }
                router.note = nil
                if store.note(id) != nil { path = [NoteRoute(id: id)] }
            }
            .toolbar {
                ToolbarItem(placement: .topBarTrailing) {
                    Button("New Note", systemImage: "square.and.pencil") { newNote() }
                }
            }
        }
    }

    private var filtered: [Note] {
        let words = query.lowercased().split(separator: " ")
        guard !words.isEmpty else { return store.list }
        return store.list.filter { note in
            let text = "\(note.title) \(note.isLocked ? "" : note.markdown)".lowercased()
            return words.allSatisfy { text.contains($0) }
        }
    }

    private func newNote() {
        guard let note = try? store.create() else { return }
        path.append(NoteRoute(id: note.id, isNew: true))
    }
}

struct NoteRoute: Hashable {
    let id: String
    var isNew = false
}

struct NoteRow: View {
    let note: Note

    var body: some View {
        VStack(alignment: .leading, spacing: 4) {
            HStack(spacing: 6) {
                if note.pinned { Image(systemName: "pin.fill").font(.caption).foregroundStyle(.secondary) }
                if note.isLocked { Image(systemName: "lock.fill").font(.caption).foregroundStyle(.secondary) }
                Text(note.title).font(.headline).lineLimit(1)
            }
            HStack(spacing: 6) {
                Text(note.modified, format: .relative(presentation: .named))
                Text(note.preview).lineLimit(1)
            }
            .font(.subheadline)
            .foregroundStyle(.secondary)
        }
        .padding(.vertical, 4)
        .accessibilityElement(children: .combine)
    }
}
