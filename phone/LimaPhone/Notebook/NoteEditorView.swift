import CryptoKit
import SwiftUI

/// One note. It opens as it looks (NoteReader); Edit, or a tap on its text, opens its
/// Markdown in Lima's format, kept as you type. A new note starts in the editor. A
/// locked note opens with Face ID, and closes again when you leave it or Lima goes to
/// the background.
struct NoteEditorView: View {
    let id: String
    var isNew = false

    private let store = NotebookStore.shared
    @Environment(\.dismiss) private var dismiss
    @Environment(\.scenePhase) private var scenePhase
    @Environment(\.openNote) private var openNote
    @Environment(\.accessibilityReduceMotion) private var reduceMotion
    @State private var text = ""
    @State private var loaded = false
    @State private var opened: NotebookStore.Opened?
    @State private var opening = false
    @State private var lockError: String?
    @State private var saveTask: Task<Void, Never>?
    @State private var confirmDelete = false
    @State private var lastSaved = ""
    @State private var controller = NoteTextController()
    @State private var dictation = Dictation()
    @State private var assist = NoteAssist()
    /// The editor, rather than the note as it looks.
    @State private var writing = false
    @State private var reader: NoteReader?
    /// Where in the Markdown the next of the two starts.
    @State private var place: Int?
    /// The editor starts with the keyboard up.
    @State private var typing = false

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
                page
                    .safeAreaInset(edge: .bottom, spacing: 0) {
                        bottomBar.onGeometryChange(for: CGFloat.self) { $0.size.height } action: { LimaToast.shared.lift = $0 }
                    }
                    .transition(.opacity)
            } else {
                lockedCover
                    .transition(.opacity)
            }
        }
        .frame(maxWidth: .infinity, maxHeight: .infinity)
        .background(Theme.page)
        .animation(reduceMotion ? .easeInOut(duration: 0.2) : .smooth, value: showingText)
        .navigationTitle(showingText ? (note?.title ?? "") : "Locked Note")
        .navigationBarTitleDisplayMode(.inline)
        .toolbar { menu }
        .toolbar(.hidden, for: .tabBar)
        .alert("The note wasn't locked", isPresented: Binding(get: { lockError != nil && !locked }, set: { if !$0 { lockError = nil } })) {
            Button("OK") { lockError = nil }
        } message: { Text(lockError ?? "") }
        .onAppear {
            guard let note else { return }
            if !loaded || !note.isLocked {
                // Back from a note this one links to, too: it may have changed there.
                text = note.markdown
                lastSaved = note.markdown
            }
            if !loaded {
                typing = isNew
                if note.isLocked { unlock() } else { writing = isNew || Self.isBlank(text) }
            }
            // Back to a locked note from one it links to: its key may still be here.
            else if note.isLocked, opened == nil, LockedNotes.shared.key(for: id) != nil { unlock() }
            loaded = true
            if !note.isLocked {
                assist.refresh(text, delay: .zero)
                read()
            }
            controller.onDictate = { startDictation() }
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
            // Suggestions wait for a real pause, so nothing moves under your thumbs.
            if showingText { assist.refresh(value, delay: .milliseconds(1500)) }
            saveTask?.cancel()
            saveTask = Task {
                try? await Task.sleep(for: .milliseconds(400))
                if !Task.isCancelled { save(value) }
            }
        }
        .onDisappear {
            LimaToast.shared.lift = 0
            dictation.cancel()
            saveTask?.cancel()
            save(text)
            store.flushers[id] = nil
            putReaderAway()
            close()
        }
        .onChange(of: scenePhase) { _, phase in
            if phase != .active {
                saveTask?.cancel()
                save(text)
            }
            // A locked note doesn't stay open behind the app switcher.
            if phase == .background {
                dictation.cancel()
                close()
            }
        }
        .confirmationDialog("Delete this note?", isPresented: $confirmDelete, titleVisibility: .visible) {
            Button("Delete Note", role: .destructive) {
                saveTask?.cancel()
                save(text)
                if let before = store.trash(id) {
                    LimaToast.shared.show("Moved to Recently Deleted") { store.restore(before) }
                }
                dismiss()
            }
        } message: { Text("It moves to Recently Deleted.") }
    }

    @ViewBuilder
    private var page: some View {
        if writing {
            MarkdownTextView(text: $text, focusOnAppear: typing, place: place, controller: controller)
        } else if let reader {
            NoteReaderView(reader: reader)
                .id(ObjectIdentifier(reader))
                .ignoresSafeArea(.container, edges: .bottom)
                .onChange(of: text, initial: true) { _, value in
                    reader.show(id: id, markdown: value, place: place)
                    place = nil
                }
        } else {
            Color.clear
        }
    }

    private static func isBlank(_ text: String) -> Bool { text.allSatisfy(\.isWhitespace) }

    /// The page the note is shown on, while it isn't being written.
    private func read() {
        guard !writing, reader == nil else { return }
        let page = NoteReader.take()
        page.onEdit = { edit in
            if let next = edit.applied(to: text) { text = next }
        }
        page.onWrite = { write(at: $0) }
        page.onOpenNote = { note in
            guard note != id else { return }
            Task {
                // Back from it, this note is where it was.
                place = await page.placeOnScreen()
                openNote(note)
            }
        }
        reader = page
        // A page for a note this one links to.
        if text.contains("[[") { Task { try? await Task.sleep(for: .seconds(1)); NoteReader.prepare() } }
    }

    private func putReaderAway() {
        reader?.finish(locked: locked)
        reader = nil
    }

    private func write(at offset: Int, keyboard: Bool = true) {
        guard showingText, !writing else { return }
        place = offset
        typing = keyboard
        writing = true
        putReaderAway()
    }

    /// View: the note as it looks, where the cursor was.
    private func view() {
        guard writing else { return }
        place = controller.selection.location
        writing = false
        read()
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
            .buttonStyle(.borderedProminent).foregroundStyle(Theme.onAccent)
            .controlSize(.large)
            .disabled(opening)
            if let lockError { Text(lockError).font(.footnote).foregroundStyle(.secondary).multilineTextAlignment(.center) }
        }
        .padding(32)
        .frame(maxWidth: .infinity, maxHeight: .infinity)
    }

    @ToolbarContentBuilder
    private var menu: some ToolbarContent {
        if showingText, note?.kind == .classic {
            ToolbarItem(placement: .topBarTrailing) {
                Button(writing ? "View" : "Edit") {
                    if writing { view() } else if let reader { Task { write(at: await reader.placeOnScreen()) } }
                }
                .disabled(writing && Self.isBlank(text))
                .accessibilityIdentifier("note-mode")
                .accessibilityHint(writing ? "Shows the note as it looks" : "Changes the note's text")
            }
        }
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
                                putReaderAway()
                                writing = false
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
                    if showingText, note.kind == .classic {
                        Button("Dictate", systemImage: "mic") { startDictation() }
                        Button("Find in Note", systemImage: "magnifyingglass") { if writing { controller.find() } else { reader?.find() } }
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

    @ViewBuilder
    private var bottomBar: some View {
        if dictation.state != .idle {
            DictationPanel(dictation: dictation)
                .transition(.move(edge: .bottom).combined(with: .opacity))
        } else {
            SuggestionsBar(assist: assist) { suggestion in
                assist.accept(suggestion, in: text, apply: { if writing { controller.change(to: $0) } else { text = $0 } }, current: { text })
            }
        }
    }

    // MARK: Dictation

    private func startDictation() {
        guard showingText, note?.kind == .classic, !dictation.isActive else { return }
        // Said at the end, where the editor shows it.
        write(at: (text as NSString).length, keyboard: false)
        dictation.start { raw in insertDictation(raw) }
    }

    /// The cleaned words go in at the cursor (or on a new line at the end when
    /// you weren't typing), and Undo on the toast brings back what you said.
    private func insertDictation(_ raw: String) {
        let length = (text as NSString).length
        var at = controller.isEditing ? controller.selection : NSRange(location: length, length: 0)
        var lead = ""
        if !controller.isEditing, length > 0, !text.hasSuffix("\n") { lead = "\n" }
        if at.location > length { at = NSRange(location: length, length: 0) }
        let starts = lead.isEmpty ? NoteEditing.startsSentence(in: text, at: at.location) : true
        DictationInsert.finish(raw, startsSentence: starts, insert: { cleaned in
            let spaced = lead + (lead.isEmpty ? NoteEditing.spaced(cleaned, in: text, replacing: at) : cleaned)
            return controller.replace(at, with: spaced) ?? {
                // No text view (it's going): straight into the text.
                text = (text as NSString).replacingCharacters(in: at, with: spaced)
                return NSRange(location: at.location, length: (spaced as NSString).length)
            }()
        }, restore: { range, cleaned, raw in
            let source = text as NSString
            guard NSMaxRange(range) <= source.length else { return }
            let current = source.substring(with: range)
            let core = current.trimmingCharacters(in: .whitespacesAndNewlines)
            guard core == cleaned.trimmingCharacters(in: .whitespacesAndNewlines), let inner = current.range(of: core) else { return }
            let restored = current.replacingCharacters(in: inner, with: raw)
            controller.replace(range, with: restored)
        })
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
                writing = Self.isBlank(text)
                opened = result
                read()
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
        assist.refreshNow("")
        putReaderAway()
        writing = false
        place = nil
        opened = nil
        lastSaved = ""
        text = ""
    }
}
