import SwiftUI

/// The Notebook: it opens to the list of notes.
struct NotebookView: View {
    private let store = NotebookStore.shared
    @Bindable private var router = AppRouter.shared
    @State private var path: [NoteRoute] = []
    @State private var query = ""
    @State private var locked = LockedNotes.shared
    @State private var lockMessage: String?

    var body: some View {
        let all = filtered
        let notes = all.filter { !$0.isLocked }
        let lockedNotes = all.filter(\.isLocked)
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
                        if !lockedNotes.isEmpty { lockedSection(lockedNotes) }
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
                        if all.isEmpty { ContentUnavailableView.search(text: query) }
                    }
                    .listStyle(.plain)
                    .searchable(text: $query, prompt: "Search notes")
                    .animation(.default, value: notes.map(\.id))
                    .animation(.default, value: locked.isOpen)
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
                ToolbarItem(placement: .topBarTrailing) {
                    // A note in a moment, in a small sheet (as from the tab's long press).
                    Button("Quick Note", systemImage: "plus") { AppRouter.shared.newQuickNote() }
                        .accessibilityIdentifier("quick-note")
                }
            }
        }
    }

    /// Locked notes behind one row: one Face ID opens them all until Lima leaves the front.
    @ViewBuilder
    private func lockedSection(_ notes: [Note]) -> some View {
        SwiftUI.Section {
            if locked.isOpen {
                ForEach(notes) { note in
                    NavigationLink(value: NoteRoute(id: note.id)) { NoteRow(note: note) }
                }
                Button("Lock Them Again", systemImage: "lock") { locked.close() }
                    .foregroundStyle(Theme.accent)
            } else {
                Button {
                    lockMessage = nil
                    Task {
                        do { try await locked.open() }
                        catch let error as NoteLockError where error == .cancelled {}
                        catch { lockMessage = error.localizedDescription }
                    }
                } label: {
                    HStack(spacing: 12) {
                        Image(systemName: "lock.fill").font(.title3).foregroundStyle(.secondary).frame(width: 28)
                        VStack(alignment: .leading, spacing: 2) {
                            Text(notes.count == 1 ? "1 locked note" : "\(notes.count) locked notes").font(.headline).foregroundStyle(.primary)
                            Text(lockMessage ?? "Open with Face ID").font(.subheadline).foregroundStyle(.secondary)
                        }
                        Spacer(minLength: 0)
                        if locked.opening { ProgressView() } else { Image(systemName: "faceid").foregroundStyle(.secondary) }
                    }
                    .padding(.vertical, 6)
                    .contentShape(Rectangle())
                }
                .buttonStyle(.plain)
                .disabled(locked.opening)
                .accessibilityIdentifier("locked-notes")
            }
        } header: {
            if locked.isOpen { Text("Locked, open until you leave Lima") }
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
