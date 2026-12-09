import Foundation

/// Classic and canvas notes are two views over one document model
/// (spec v1 §6.1–6.2). Timestamps are epoch milliseconds so they cross the
/// browser bridge without date-format negotiation.
public struct Note: Codable, Equatable, Sendable {
    public enum Kind: String, Codable, Sendable { case classic, canvas }

    public var id: String
    public var title: String
    /// New untitled classic notes use their first line until explicitly named.
    public var automaticTitle: Bool?
    public var kind: Kind
    /// Body of a classic note; for canvas notes, an optional caption.
    public var markdown: String
    public var blocks: [CanvasBlock]
    public var connections: [CanvasConnection]
    public var tags: [String]
    public var pinned: Bool
    public var favorite: Bool
    public var createdAt: Double
    public var modifiedAt: Double
    /// Incremented by every committed transaction; used for optimistic
    /// concurrency between the editor, agents and MCP clients.
    public var revision: Int
    /// Original Lima 4.x note ID when migrated.
    public var legacyID: String?
    /// Set when the note's bookmark was deleted. Trashed notes keep their
    /// encrypted content and can be restored; only an explicit purge
    /// removes them.
    public var trashedAt: Double?
    /// A locked note (SecureNotes.swift): `markdown` is empty and `sealed`
    /// holds the text under the note's own key, which `wrappedKey` holds
    /// for the Secure Enclave key that needs Touch ID or your password.
    public var secured: Bool?
    public var sealed: Data?
    public var wrappedKey: Data?

    public init(id: String = UUID().uuidString, title: String, kind: Kind, markdown: String = "", now: Double = Note.now()) {
        self.id = id
        self.title = title
        self.kind = kind
        self.markdown = markdown
        self.blocks = []
        self.connections = []
        self.tags = []
        self.pinned = false
        self.favorite = false
        self.createdAt = now
        self.modifiedAt = now
        self.revision = 0
        self.legacyID = nil
        self.trashedAt = nil
    }

    static func titleFromMarkdown(_ markdown: String) -> String {
        for line in markdown.split(whereSeparator: \.isNewline) {
            let text = line.trimmingCharacters(in: .whitespaces)
            guard !text.isEmpty else { continue }
            let words = text.replacingOccurrences(of: #"^(?:#{1,6}\s+|>\s*|[-*+]\s+(?:\[[ xX]\]\s+)?|\d+\.\s+)"#, with: "", options: .regularExpression)
            if !words.isEmpty { return String(words.prefix(120)) }
        }
        return "Untitled"
    }

    public static func now() -> Double { (Date().timeIntervalSince1970 * 1000).rounded() }

    /// Plain text used for search indexing.
    public var searchableText: String {
        // The words people see: a typed table's line, a mention's address
        // and block ids aren't (NoteStructure.searchText).
        ([NoteStructure.searchText(markdown)] + blocks.map(\.content)).joined(separator: "\n")
    }
}

public struct CanvasBlock: Codable, Equatable, Sendable {
    public enum BlockType: String, Codable, Sendable, CaseIterable {
        case text, image, table, drawing, flow, code, webpage, liveData, automation, linkedNote, card
        /// A filled shape with a label (`style.shape`), a sticky note, and a
        /// frame: a titled area other blocks sit in.
        case shape, sticky, frame
    }

    public var id: String
    public var type: BlockType
    public var x: Double
    public var y: Double
    public var width: Double
    public var height: Double
    public var z: Int
    /// Text, Markdown, code, URL, attachment ID or linked note ID by type.
    public var content: String
    public var groupID: String?
    /// Colour, shape and text style. Absent on blocks from before Lima 6.1.
    public var style: CanvasStyle?

    public init(id: String = UUID().uuidString, type: BlockType, x: Double, y: Double, width: Double = 240, height: Double = 120, z: Int = 0, content: String, groupID: String? = nil, style: CanvasStyle? = nil) {
        self.id = id
        self.type = type
        self.x = x
        self.y = y
        self.width = width
        self.height = height
        self.z = z
        self.content = content
        self.groupID = groupID
        self.style = style
    }

    var frame: (minX: Double, minY: Double, maxX: Double, maxY: Double) { (x, y, x + width, y + height) }

    func overlaps(_ other: CanvasBlock) -> Bool {
        let a = frame, b = other.frame
        return a.minX < b.maxX && b.minX < a.maxX && a.minY < b.maxY && b.minY < a.maxY
    }
}

public struct CanvasConnection: Codable, Equatable, Sendable {
    public enum Arrow: String, Codable, Sendable, CaseIterable { case end, both, none }

    public var id: String
    public var from: String
    public var to: String
    public var label: String?
    /// A palette colour name (CanvasStyle.colors); nil is the ink colour.
    public var color: String?
    public var dashed: Bool?
    /// Where arrowheads go; nil is `end`.
    public var arrow: Arrow?

    public init(id: String = UUID().uuidString, from: String, to: String, label: String? = nil, color: String? = nil,
                dashed: Bool? = nil, arrow: Arrow? = nil) {
        self.id = id
        self.from = from
        self.to = to
        self.label = label
        self.color = color
        self.dashed = dashed
        self.arrow = arrow
    }
}

/// How a canvas block looks. Colours are names from Lima's palette, so the
/// Notebook draws them in light and dark from its own tokens.
public struct CanvasStyle: Codable, Equatable, Sendable {
    public static let colors = ["grey", "red", "orange", "yellow", "green", "teal", "blue", "purple", "pink", "lime"]
    public enum Shape: String, Codable, Sendable, CaseIterable { case rectangle, rounded, ellipse, diamond, pill }
    public enum Align: String, Codable, Sendable, CaseIterable { case left, center, right }

    public var color: String?
    public var shape: Shape?
    /// Text size in points, 10–96.
    public var fontSize: Double?
    public var align: Align?
    public var bold: Bool?
    /// An image's description.
    public var alt: String?

    public init(color: String? = nil, shape: Shape? = nil, fontSize: Double? = nil, align: Align? = nil, bold: Bool? = nil, alt: String? = nil) {
        self.color = color
        self.shape = shape
        self.fontSize = fontSize
        self.align = align
        self.bold = bold
        self.alt = alt
    }

    /// Known colours only, sizes in range, a short description; nil when empty.
    public var sanitized: CanvasStyle? {
        var style = self
        if let color, !Self.colors.contains(color) { style.color = nil }
        style.fontSize = fontSize.map { min(96, max(10, $0.isFinite ? $0 : 14)) }
        style.alt = alt.map { String($0.prefix(300)) }.flatMap { $0.isEmpty ? nil : $0 }
        return style == CanvasStyle() ? nil : style
    }
}

/// Atomic edit operations. Every edit has an exact inverse, which is what
/// makes undo transactional instead of view-state replay.
public enum NoteEdit: Codable, Equatable, Sendable {
    case setTitle(String)
    case restoreTitle(String, automatic: Bool?)
    case setMarkdown(String)
    case setTags([String])
    case setPinned(Bool)
    case setFavorite(Bool)
    case addBlock(CanvasBlock)
    case removeBlock(id: String)
    case updateBlockContent(id: String, content: String)
    case moveBlock(id: String, x: Double, y: Double, width: Double, height: Double)
    case connect(CanvasConnection)
    case disconnect(id: String)
    case setBlockStyle(id: String, style: CanvasStyle?)
    /// Stacking order: higher draws on top.
    case setBlockZ(id: String, z: Int)
    /// Puts a block in a frame (a frame block's id) or takes it out (nil).
    case setBlockGroup(id: String, group: String?)
    /// Changes a connection's label, colour or arrows (not its ends).
    case updateConnection(CanvasConnection)
}

public enum NoteEditError: Error, Equatable, CustomStringConvertible {
    case blockNotFound(String)
    case connectionNotFound(String)
    case duplicateBlock(String)
    case danglingConnection(String)
    case revisionConflict(expected: Int, actual: Int)
    case noteNotFound(String)
    case nothingToUndo
    case undoNoLongerApplicable(String)

    public var description: String {
        switch self {
        case .blockNotFound(let id): "block \(id) not found"
        case .connectionNotFound(let id): "connection \(id) not found"
        case .duplicateBlock(let id): "block \(id) already exists"
        case .danglingConnection(let id): "connection \(id) references a missing block"
        case .revisionConflict(let expected, let actual): "note changed (expected revision \(expected), found \(actual))"
        case .noteNotFound(let id): "note \(id) not found"
        case .nothingToUndo: "nothing to undo"
        case .undoNoLongerApplicable(let reason): "cannot undo: \(reason)"
        }
    }
}

extension Note {
    /// Applies one edit and returns its inverse.
    mutating func apply(_ edit: NoteEdit) throws -> NoteEdit {
        switch edit {
        case .setTitle(let value):
            defer { title = value; automaticTitle = false }
            return .restoreTitle(title, automatic: automaticTitle)
        case .restoreTitle(let value, let automatic):
            defer { title = automatic == true ? Self.titleFromMarkdown(markdown) : value; automaticTitle = automatic }
            return .restoreTitle(title, automatic: automaticTitle)
        case .setMarkdown(let value):
            defer {
                markdown = value
                if automaticTitle == true { title = Self.titleFromMarkdown(value) }
            }
            return .setMarkdown(markdown)
        case .setTags(let value):
            defer { tags = value }
            return .setTags(tags)
        case .setPinned(let value):
            defer { pinned = value }
            return .setPinned(pinned)
        case .setFavorite(let value):
            defer { favorite = value }
            return .setFavorite(favorite)
        case .addBlock(let block):
            guard !blocks.contains(where: { $0.id == block.id }) else { throw NoteEditError.duplicateBlock(block.id) }
            blocks.append(block)
            return .removeBlock(id: block.id)
        case .removeBlock(let id):
            guard let index = blocks.firstIndex(where: { $0.id == id }) else { throw NoteEditError.blockNotFound(id) }
            guard !connections.contains(where: { $0.from == id || $0.to == id }) else {
                // Callers remove attached connections first so the inverse
                // sequence restores them in the right order.
                throw NoteEditError.danglingConnection(id)
            }
            let removed = blocks.remove(at: index)
            return .addBlock(removed)
        case .updateBlockContent(let id, let content):
            guard let index = blocks.firstIndex(where: { $0.id == id }) else { throw NoteEditError.blockNotFound(id) }
            defer { blocks[index].content = content }
            return .updateBlockContent(id: id, content: blocks[index].content)
        case .moveBlock(let id, let x, let y, let width, let height):
            guard let index = blocks.firstIndex(where: { $0.id == id }) else { throw NoteEditError.blockNotFound(id) }
            let old = blocks[index]
            blocks[index].x = x; blocks[index].y = y
            blocks[index].width = max(24, width); blocks[index].height = max(24, height)
            return .moveBlock(id: id, x: old.x, y: old.y, width: old.width, height: old.height)
        case .connect(let connection):
            guard blocks.contains(where: { $0.id == connection.from }), blocks.contains(where: { $0.id == connection.to }) else {
                throw NoteEditError.danglingConnection(connection.id)
            }
            connections.append(connection)
            return .disconnect(id: connection.id)
        case .disconnect(let id):
            guard let index = connections.firstIndex(where: { $0.id == id }) else { throw NoteEditError.connectionNotFound(id) }
            return .connect(connections.remove(at: index))
        case .setBlockStyle(let id, let style):
            guard let index = blocks.firstIndex(where: { $0.id == id }) else { throw NoteEditError.blockNotFound(id) }
            defer { blocks[index].style = style }
            return .setBlockStyle(id: id, style: blocks[index].style)
        case .setBlockZ(let id, let z):
            guard let index = blocks.firstIndex(where: { $0.id == id }) else { throw NoteEditError.blockNotFound(id) }
            defer { blocks[index].z = z }
            return .setBlockZ(id: id, z: blocks[index].z)
        case .setBlockGroup(let id, let group):
            guard let index = blocks.firstIndex(where: { $0.id == id }) else { throw NoteEditError.blockNotFound(id) }
            defer { blocks[index].groupID = group }
            return .setBlockGroup(id: id, group: blocks[index].groupID)
        case .updateConnection(let connection):
            guard let index = connections.firstIndex(where: { $0.id == connection.id }) else { throw NoteEditError.connectionNotFound(connection.id) }
            let old = connections[index]
            connections[index] = CanvasConnection(id: old.id, from: old.from, to: old.to, label: connection.label,
                                                  color: connection.color, dashed: connection.dashed, arrow: connection.arrow)
            return .updateConnection(old)
        }
    }

    /// This note with `edits` applied, as NotesService would apply them.
    public func applying(_ edits: [NoteEdit]) throws -> Note {
        var copy = self
        for edit in copy.expandRemovals(edits) { _ = try copy.apply(edit) }
        return copy
    }

    /// The edits that would undo `edits`, without changing this note.
    /// Throws if any edit doesn't apply.
    public func inverse(of edits: [NoteEdit]) throws -> [NoteEdit] {
        var copy = self
        var inverse: [NoteEdit] = []
        for edit in copy.expandRemovals(edits) { inverse.insert(try copy.apply(edit), at: 0) }
        return inverse
    }

    /// Expands a block removal into connection removals + block removal.
    func expandRemovals(_ edits: [NoteEdit]) -> [NoteEdit] {
        // A connection already removed earlier in the list isn't removed twice.
        var gone: Set<String> = []
        return edits.flatMap { edit -> [NoteEdit] in
            if case .disconnect(let id) = edit { gone.insert(id) }
            if case .connect(let connection) = edit { gone.remove(connection.id) }
            guard case .removeBlock(let id) = edit else { return [edit] }
            let attached = connections.filter { ($0.from == id || $0.to == id) && !gone.contains($0.id) }
            gone.formUnion(attached.map(\.id))
            return attached.map { NoteEdit.disconnect(id: $0.id) } + [edit]
        }
    }
}
