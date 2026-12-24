import Foundation

/// A note, field for field as the Mac's LimaNotes `Note` (NoteModel.swift) keeps it,
/// so a note made here and one from the Mac are the same record. Times are
/// milliseconds since 1970. A locked note keeps its Markdown sealed in `sealed`
/// (AES-GCM, as SecureNotes.swift does) with its key wrapped in `wrappedKey`, and
/// `markdown` empty; its title stays readable so the list can show it.
struct Note: Codable, Equatable, Identifiable, Sendable {
    enum Kind: String, Codable, Sendable { case classic, canvas }

    var id: String
    var title: String
    var automaticTitle: Bool?
    var kind: Kind
    var markdown: String
    /// A canvas's blocks and connections. The phone shows canvases from the Mac
    /// but doesn't edit them, so these are carried as they are.
    var blocks: [JSON]
    var connections: [JSON]
    var tags: [String]
    var pinned: Bool
    var favorite: Bool
    var createdAt: Double
    var modifiedAt: Double
    var revision: Int
    var legacyID: String?
    var trashedAt: Double?
    var secured: Bool?
    var sealed: Data?
    var wrappedKey: Data?

    init(id: String = UUID().uuidString, markdown: String = "", now: Double = LocalFiles.now()) {
        self.id = id
        self.title = "Untitled"
        self.automaticTitle = true
        self.kind = .classic
        self.markdown = markdown
        self.blocks = []
        self.connections = []
        self.tags = []
        self.pinned = false
        self.favorite = false
        self.createdAt = now
        self.modifiedAt = now
        self.revision = 0
    }

    var isLocked: Bool { secured == true }
    var modified: Date { Date(timeIntervalSince1970: modifiedAt / 1000) }

    /// The note's first lines after its title, for the list.
    var preview: String {
        guard !isLocked else { return "Locked" }
        let lines = markdown.split(separator: "\n", omittingEmptySubsequences: true).dropFirst()
        let text = lines.prefix(3).map { line in
            line.replacingOccurrences(of: #"^(?:#{1,6}\s+|>\s*|[-*+]\s+(?:\[[ xX]\]\s+)?|\d+\.\s+)"#, with: "", options: .regularExpression)
                .replacingOccurrences(of: #"[*_`~]"#, with: "", options: .regularExpression)
        }.joined(separator: " ")
        return text.isEmpty ? "No more text" : text
    }

    /// The store's title rule (NoteModel.swift `titleFromMarkdown`, note-format's too).
    static func title(from markdown: String) -> String {
        for line in markdown.split(separator: "\n", omittingEmptySubsequences: false) {
            let words = line.trimmingCharacters(in: .whitespaces)
                .replacingOccurrences(of: #"^(?:#{1,6}\s+|>\s*|[-*+]\s+(?:\[[ xX]\]\s+)?|\d+\.\s+)"#, with: "", options: .regularExpression)
            if !words.isEmpty { return String(words.prefix(120)) }
        }
        return "Untitled"
    }
}

/// A note's CRDT journal, as the Mac's NotebookSync keeps it (`notes.crdt.*`):
/// `updates` (Yjs updates in base64; the saved state up to `revision`), `pending`
/// (an editor's edits not saved yet; the phone's editor saves whole text, so it
/// keeps none) and `pushed` (the state vector already sent to sync). Locked notes
/// keep none.
struct NoteJournal: Codable, Equatable, Sendable {
    var updates: [String] = []
    var pending: [String] = []
    var revision: Int = 0
    var pushed: String?
}
