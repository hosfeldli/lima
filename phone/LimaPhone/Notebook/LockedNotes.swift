import CryptoKit
import Observation
import UIKit

/// The Notebook's locked notes behind one row: one Face ID (or the passcode)
/// opens them all until Lima leaves the foreground. Only their keys are held,
/// in memory; each note's text is opened when you open the note and leaves
/// memory when you leave it (NoteEditorView). Going to the background drops
/// the keys too, so the next look asks again. Nothing is written anywhere.
@Observable
@MainActor
final class LockedNotes {
    static let shared = LockedNotes(store: .shared)

    /// The locked notes are open (one Face ID was given since Lima came to the front).
    private(set) var isOpen = false
    private(set) var opening = false
    @ObservationIgnored private var keys: [String: SymmetricKey] = [:]
    @ObservationIgnored let store: NotebookStore
    @ObservationIgnored private var observer: NSObjectProtocol?

    init(store: NotebookStore) {
        self.store = store
        observer = NotificationCenter.default.addObserver(forName: UIApplication.didEnterBackgroundNotification, object: nil, queue: .main) { [weak self] _ in
            MainActor.assumeIsolated { self?.close() }
        }
    }

    /// Asks once and opens every locked note. Throws `.cancelled` when you keep them locked.
    func open() async throws {
        guard !isOpen, !opening else { return }
        opening = true
        defer { opening = false }
        keys = try await store.openAll()
        isOpen = true
    }

    /// A locked note's key, while they're open.
    func key(for id: String) -> SymmetricKey? { isOpen ? keys[id] : nil }

    /// A note locked while they're open stays with the others.
    func adopt(_ id: String, key: SymmetricKey?) {
        guard isOpen, let key else { return }
        keys[id] = key
    }

    /// Locks them all again.
    func close() {
        keys = [:]
        isOpen = false
    }
}
