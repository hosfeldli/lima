import CryptoKit
import SwiftUI

/// One note: its Markdown in Lima's format, kept as you type. A locked note opens
/// with Face ID, and closes again when you leave it or Lima goes to the background.
struct NoteEditorView: View {
    let id: String
    var isNew = false

    private let store = NotebookStore.shared
    @Environment(\.dismiss) private var dismiss
    @Environment(\.scenePhase) private var scenePhase
    @Environment(\.accessibilityReduceMotion) private var reduceMotion
    @State private var text = ""
    @State private var loaded = false
    @State private var opened: NotebookStore.Opened?
    @State private var opening = false
    @State private var lockError: String?
    @State private var saveTask: Task<Void, Never>?
    @State private var confirmDelete = false
    @State private var lastSaved = ""

    private var note: Note? { store.note(id) }
    private var locked: Bool { note?.isLocked == true }
    private var showingText: Bool { !locked || opened != nil }

    var body: some View {
        Group {
            if note == nil {
                ContentUnavailableView("This note is gone", systemImage: "note.text")
            } else if note?.kind == .canvas {
                ContentUnavailableView("A canvas", systemImage: "rectangle.on.rectangle",
                                       description: Text("Canvases open on your Mac. The phone shows their title only."))
            } else if showingText {
                MarkdownTextView(text: $text, focusOnAppear: isNew)
                    .ignoresSafeArea(.container, edges: .bottom)
                    .transition(.opacity)
            } else {
                lockedCover
                    .transition(.opacity)
            }
        }
        .animation(reduceMotion ? .easeInOut(duration: 0.2) : .smooth, value: showingText)
        .navigationTitle(showingText ? (note?.title ?? "") : "Locked Note")
        .navigationBarTitleDisplayMode(.inline)
        .toolbar { menu }
        .toolbar(.hidden, for: .tabBar)
        .alert("The note wasn't locked", isPresented: Binding(get: { lockError != nil && !locked }, set: { if !$0 { lockError = nil } })) {
            Button("OK") { lockError = nil }
        } message: { Text(lockError ?? "") }
        .onAppear {
            guard !loaded, let note else { return }
            loaded = true
            text = note.markdown
            lastSaved = note.markdown
            if note.isLocked { unlock() }
            store.flushers[id] = {
                saveTask?.cancel()
                save(text)
            }
        }
        // Another device's edit merged into this note (PhoneNotebookSync, after
        // saving what you typed here): the editor shows the merged text.
        .onChange(of: note?.markdown) { _, stored in
            guard let stored, !locked, stored != lastSaved, text == lastSaved else { return }
            lastSaved = stored
            text = stored
        }
        .onChange(of: text) { _, value in
            guard loaded else { return }
            saveTask?.cancel()
            saveTask = Task {
                try? await Task.sleep(for: .milliseconds(400))
                if !Task.isCancelled { save(value) }
            }
        }
        .onDisappear {
            saveTask?.cancel()
            save(text)
            store.flushers[id] = nil
            close()
        }
        .onChange(of: scenePhase) { _, phase in
            if phase != .active {
                saveTask?.cancel()
                save(text)
            }
            // A locked note doesn't stay open behind the app switcher.
            if phase == .background { close() }
        }
        .confirmationDialog("Delete this note?", isPresented: $confirmDelete, titleVisibility: .visible) {
            Button("Delete Note", role: .destructive) {
                saveTask?.cancel()
                store.trash(id)
                dismiss()
            }
        } message: { Text("It moves to Recently Deleted.") }
    }

    private var lockedCover: some View {
        VStack(spacing: 18) {
            Image(systemName: "lock.fill").font(.system(size: 44)).foregroundStyle(.secondary)
            Text(note?.title ?? "Locked Note").font(.title2.weight(.semibold)).multilineTextAlignment(.center)
            Text("Its text stays sealed on this iPhone until you open it.")
                .font(.subheadline).foregroundStyle(.secondary).multilineTextAlignment(.center)
            Button {
                unlock()
            } label: {
                Label("Open with Face ID", systemImage: "faceid").font(.headline).padding(.horizontal, 8)
            }
            .buttonStyle(.borderedProminent)
            .controlSize(.large)
            .disabled(opening)
            if let lockError { Text(lockError).font(.footnote).foregroundStyle(.secondary) }
        }
        .padding(32)
        .frame(maxWidth: .infinity, maxHeight: .infinity)
    }

    @ToolbarContentBuilder
    private var menu: some ToolbarContent {
        ToolbarItem(placement: .topBarTrailing) {
            Menu {
                if let note {
                    Button(note.pinned ? "Unpin" : "Pin", systemImage: note.pinned ? "pin.slash" : "pin") {
                        store.setPinned(id, !note.pinned)
                    }
                    if note.kind == .classic {
                        if !note.isLocked {
                            Button("Lock Note", systemImage: "lock") {
                                saveTask?.cancel()
                                save(text)
                                do { LockedNotes.shared.adopt(id, key: try store.lock(id)) } catch { lockError = error.localizedDescription }
                                // Locking closes it: opening again asks for Face ID.
                                opened = nil
                                lastSaved = ""
                                text = ""
                            }
                        } else if opened != nil {
                            Button("Remove Lock", systemImage: "lock.open") {
                                saveTask?.cancel()
                                try? store.removeLock(id, markdown: text)
                                opened = nil
                            }
                        }
                    }
                    if showingText {
                        ShareLink(item: text, preview: SharePreview(note.title)) { Label("Share", systemImage: "square.and.arrow.up") }
                    }
                    Divider()
                    Button("Delete Note", systemImage: "trash", role: .destructive) { confirmDelete = true }
                }
            } label: {
                Image(systemName: "ellipsis.circle")
            }
            .accessibilityLabel("More")
        }
    }

    private func save(_ value: String) {
        guard let note, value != lastSaved else { return }
        lastSaved = value
        if note.isLocked {
            guard let opened else { return }
            try? store.saveLocked(id, markdown: value, key: opened.key)
        } else {
            try? store.save(id, markdown: value)
        }
    }

    private func unlock() {
        guard !opening else { return }
        opening = true
        lockError = nil
        Task {
            do {
                // Opened with the others from the Notebook's locked notes row: no second Face ID.
                let result: NotebookStore.Opened
                if let key = LockedNotes.shared.key(for: id) { result = try store.open(id, key: key) } else { result = try await store.open(id) }
                lastSaved = result.markdown
                text = result.markdown
                opened = result
            } catch let error as NoteLockError where error == .cancelled {
                lockError = nil
            } catch {
                lockError = error.localizedDescription
            }
            opening = false
        }
    }

    /// Drops a locked note's text from memory.
    private func close() {
        guard locked, opened != nil else { return }
        opened = nil
        lastSaved = ""
        text = ""
    }
}
