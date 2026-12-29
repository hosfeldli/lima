import SwiftUI

/// The Notebook: it opens to the list of notes.
struct NotebookView: View {
    private let store = NotebookStore.shared
    @Bindable private var router = AppRouter.shared
    @State private var path: [NoteRoute] = []
    @State private var query = ""
    @State private var locked = LockedNotes.shared
    @State private var lockMessage: String?
    #if DEBUG
    private static var seeded = false
    #endif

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
                        Text("Write or dictate one here, or hold the Notebook tab for a quick note. Notes from your Macs show up once this iPhone is paired.")
                    } actions: {
                        Button("New Note") { newNote() }.buttonStyle(.borderedProminent).foregroundStyle(Theme.onAccent).tint(Theme.accent)
                        Button("Quick Note", systemImage: "plus") { AppRouter.shared.newQuickNote() }
                            .tint(Theme.accent)
                    }
                } else {
                    LimaList(plain: true) {
                        if !lockedNotes.isEmpty { lockedSection(lockedNotes) }
                        let pinned = notes.filter(\.pinned)
                        if pinned.isEmpty {
                            rows(notes)
                        } else {
                            SwiftUI.Section("Pinned") { rows(pinned) }
                            SwiftUI.Section("Notes") { rows(notes.filter { !$0.pinned }) }
                        }
                        if all.isEmpty { ContentUnavailableView.search(text: query) }
                    }
                    .searchable(text: $query, prompt: "Search notes")
                    .animation(.default, value: notes.map(\.id))
                    .animation(.default, value: locked.isOpen)
                }
            }
            .navigationTitle("Notebook")
            .navigationDestination(for: NoteRoute.self) { route in
                NoteEditorView(id: route.id, isNew: route.isNew)
                    .environment(\.openNote) { path.append(NoteRoute(id: $0)) }
            }
            // `lima://note/<id>` (the Recent Notes widget): that note, on top of the list.
            .onChange(of: router.note, initial: true) { _, id in
                guard let id else { return }
                router.note = nil
                if store.note(id) != nil { path = [NoteRoute(id: id)] }
            }
            // The page a note opens on, ready before you tap one.
            .task {
                #if DEBUG
                // For the UI tests: notes to start with, one after another.
                if !Self.seeded, let notes = ProcessInfo.processInfo.environment["LIMA_NOTES"] {
                    Self.seeded = true
                    for note in notes.split(separator: "\u{1E}") { _ = try? store.create(markdown: String(note)) }
                }
                #endif
                if !store.list.isEmpty { NoteReader.prepare() }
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

    private func rows(_ notes: [Note]) -> some View {
        ForEach(notes) { note in
            NavigationLink(value: NoteRoute(id: note.id)) { NoteRow(note: note, query: query) }
                .swipeActions(edge: .trailing) {
                    Button("Delete", systemImage: "trash", role: .destructive) { delete(note) }
                }
                .swipeActions(edge: .leading) {
                    Button(note.pinned ? "Unpin" : "Pin", systemImage: note.pinned ? "pin.slash" : "pin") {
                        store.setPinned(note.id, !note.pinned)
                    }
                    .tint(Theme.accent)
                }
                .contextMenu {
                    Button(note.pinned ? "Unpin" : "Pin", systemImage: note.pinned ? "pin.slash" : "pin") {
                        store.setPinned(note.id, !note.pinned)
                    }
                    Button("Delete", systemImage: "trash", role: .destructive) { delete(note) }
                }
        }
    }

    /// To Recently Deleted, with Undo.
    private func delete(_ note: Note) {
        guard let before = store.trash(note.id) else { return }
        LimaToast.shared.show("Moved to Recently Deleted") { store.restore(before) }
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

    private var filtered: [Note] { store.matching(query) }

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
    var query = ""

    /// While searching, the line that matched instead of the first lines.
    private var preview: String {
        let words = query.lowercased().split(separator: " ")
        guard let first = words.first, !note.isLocked else { return note.preview }
        for line in note.markdown.split(separator: "\n").dropFirst() where line.localizedCaseInsensitiveContains(first) {
            let text = line.replacingOccurrences(of: #"^(?:#{1,6}\s+|>\s*|\s*[-*+]\s+(?:\[[ xX]\]\s+)?|\d+\.\s+)"#, with: "", options: .regularExpression)
            guard let at = text.range(of: first, options: .caseInsensitive) else { return text }
            // A little before the match, so it shows.
            let start = text.index(at.lowerBound, offsetBy: -min(24, text.distance(from: text.startIndex, to: at.lowerBound)))
            return (start == text.startIndex ? "" : "…") + text[start...]
        }
        return note.preview
    }

    var body: some View {
        VStack(alignment: .leading, spacing: 4) {
            HStack(spacing: 6) {
                if note.pinned { Image(systemName: "pin.fill").font(.caption).foregroundStyle(.secondary) }
                if note.isLocked { Image(systemName: "lock.fill").font(.caption).foregroundStyle(.secondary) }
                Text(note.title).font(.headline).lineLimit(1)
            }
            HStack(spacing: 6) {
                Text(note.modified, format: .relative(presentation: .named))
                Text(preview).lineLimit(1)
            }
            .font(.subheadline)
            .foregroundStyle(.secondary)
        }
        .padding(.vertical, 4)
        .accessibilityElement(children: .combine)
    }
}
