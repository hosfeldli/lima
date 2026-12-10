import Foundation

/// Research boards: canvas notes (tagged `research`) whose blocks are cards
/// an agent or you fill while researching — the objective, sources, products,
/// comparisons, charts, conclusions, open questions and follow-up tasks.
///
/// A card is a `.card` block whose content is a `ResearchCard` as JSON. Every
/// change is an ordinary undoable note edit. An agent never overwrites a card
/// you edited: its change waits on the card as a proposal you accept or
/// dismiss.
public enum ResearchBoard {
    public static let tag = "research"

    public enum Kind: String, Codable, Sendable, CaseIterable {
        case objective, source, image, product, comparison, chart, conclusion, question, task, note, file
    }

    /// Where each kind of card goes on a fresh board: one column per role,
    /// reading left to right from the question to the answer.
    static let columns: [Kind: Int] = [
        .objective: 0, .question: 0, .task: 0,
        .source: 1, .image: 1, .file: 1,
        .product: 2, .comparison: 2, .chart: 2,
        .conclusion: 3, .note: 3,
    ]
    static let columnWidth: Double = 300
    static let columnGap: Double = 32
    static let top: Double = 48
    static let left: Double = 48

    public static func isBoard(_ note: Note) -> Bool { note.kind == .canvas && note.tags.contains(tag) }

    // MARK: Templates

    /// Lima's layouts for research boards, so a board looks the same and
    /// reads left to right whichever app (or person) built it. A template
    /// names the board's four columns; cards still go to the column for
    /// their kind (`columns`). It's kept as a `board:<id>` tag.
    public enum Template: String, Codable, Sendable, CaseIterable {
        case explore, compare, decide, review, plan

        /// The four column headings, left to right.
        public var lanes: [String] {
            switch self {
            case .explore: ["Question", "Sources", "Evidence", "Answer"]
            case .compare: ["Brief", "Sources", "Options", "Verdict"]
            case .decide: ["Decision", "Inputs", "Options", "Recommendation"]
            case .review: ["Question", "Papers", "Findings", "Synthesis"]
            case .plan: ["Goal", "References", "Plan", "Next steps"]
            }
        }

        /// What it's for, for apps choosing one.
        public var purpose: String {
            switch self {
            case .explore: "Open research: a question, what you read, what it shows, the answer"
            case .compare: "Comparing products or options side by side"
            case .decide: "Making a decision: inputs, options and a recommendation"
            case .review: "A literature review: papers, findings and a synthesis"
            case .plan: "Planning a trip or project: references, the plan and next steps"
            }
        }

        public var tag: String { "board:\(rawValue)" }
    }

    /// The board's template (`explore` when it has none).
    public static func template(of note: Note) -> Template {
        note.tags.lazy.compactMap { $0.hasPrefix("board:") ? Template(rawValue: String($0.dropFirst(6))) : nil }.first ?? .explore
    }

    /// Where a column's heading sits (its left edge, and the line above the cards).
    public static func lane(_ index: Int) -> (x: Double, y: Double, width: Double) {
        (left + Double(index) * (columnWidth + columnGap), top - 32, columnWidth)
    }

    // MARK: Cards

    /// One card. Only `kind` and `title` are required.
    public struct Card: Codable, Equatable, Sendable {
        public var kind: Kind
        public var title: String
        /// Markdown (notes, conclusions, objective details, excerpts).
        public var body: String?
        public var url: String?
        public var excerpt: String?
        /// ISO date the source was read.
        public var retrieved: String?
        /// Image attachment ID or HTTPS image address.
        public var image: String?
        public var price: String?
        /// Product specifications or comparison attributes, in order.
        public var attributes: [Attribute]?
        /// A comparison's table.
        public var columns: [String]?
        public var rows: [[String]]?
        /// A chart's values.
        public var values: [ChartValue]?
        /// Cards (by ID) or addresses this card's claims rest on.
        public var sources: [String]?
        /// Task and question state.
        public var done: Bool?
        /// "agent" or "user": who wrote it last.
        public var author: String?
        /// Set once you change a card; agents then propose instead of replacing.
        public var edited: Bool?
        /// An agent's change waiting for your review.
        public var proposed: Proposal?

        public init(kind: Kind, title: String, body: String? = nil, url: String? = nil, excerpt: String? = nil, retrieved: String? = nil,
                    image: String? = nil, price: String? = nil, attributes: [Attribute]? = nil, columns: [String]? = nil,
                    rows: [[String]]? = nil, values: [ChartValue]? = nil, sources: [String]? = nil, done: Bool? = nil,
                    author: String? = nil, edited: Bool? = nil, proposed: Proposal? = nil) {
            self.kind = kind; self.title = title; self.body = body; self.url = url; self.excerpt = excerpt; self.retrieved = retrieved
            self.image = image; self.price = price; self.attributes = attributes; self.columns = columns; self.rows = rows
            self.values = values; self.sources = sources; self.done = done; self.author = author; self.edited = edited; self.proposed = proposed
        }
    }

    public struct Attribute: Codable, Equatable, Sendable {
        public var name: String
        public var value: String
        public init(name: String, value: String) { self.name = name; self.value = value }
    }

    public struct ChartValue: Codable, Equatable, Sendable {
        public var label: String
        public var value: Double
        public init(label: String, value: Double) { self.label = label; self.value = value }
    }

    /// The fields of a card an agent wants to change, and who asked.
    public struct Proposal: Codable, Equatable, Sendable {
        /// The proposed card, as JSON (a card can't contain a card).
        public var content: String
        public var by: String
        public var at: Double
        public var card: Card? { content.data(using: .utf8).flatMap { try? JSONDecoder().decode(Card.self, from: $0) } }
    }

    public static func card(in block: CanvasBlock) -> Card? {
        guard block.type == .card, let data = block.content.data(using: .utf8) else { return nil }
        return try? JSONDecoder().decode(Card.self, from: data)
    }

    static func encode(_ card: Card) -> String {
        let encoder = JSONEncoder()
        encoder.outputFormatting = [.sortedKeys]
        return (try? encoder.encode(sanitized(card))).flatMap { String(data: $0, encoding: .utf8) } ?? "{}"
    }

    /// Bounded, web-only links: what any card may hold.
    static func sanitized(_ card: Card) -> Card {
        var card = card
        func clip(_ text: String?, _ limit: Int) -> String? { text.map { String($0.prefix(limit)) }.flatMap { $0.isEmpty ? nil : $0 } }
        card.title = String(card.title.prefix(200))
        card.body = clip(card.body, 20_000)
        card.excerpt = clip(card.excerpt, 2_000)
        card.url = card.url.flatMap(webAddress)
        card.image = card.image.flatMap { $0.hasPrefix("https://") ? webAddress($0) : clip($0, 80) }
        card.price = clip(card.price, 40)
        card.retrieved = clip(card.retrieved, 32)
        card.attributes = card.attributes.map { Array($0.prefix(40)).map { Attribute(name: String($0.name.prefix(60)), value: String($0.value.prefix(200))) } }
        card.columns = card.columns.map { Array($0.prefix(12)).map { String($0.prefix(60)) } }
        card.rows = card.rows.map { Array($0.prefix(60)).map { Array($0.prefix(12)).map { String($0.prefix(200)) } } }
        card.values = card.values.map { Array($0.prefix(40)).filter { $0.value.isFinite } }
        card.sources = card.sources.map { Array($0.prefix(30)).compactMap { $0.contains("://") ? webAddress($0) : String($0.prefix(64)) } }
        return card
    }

    static func webAddress(_ text: String) -> String? {
        guard let url = URL(string: text.trimmingCharacters(in: .whitespaces)), ["https", "http"].contains(url.scheme?.lowercased() ?? ""),
              url.host != nil, url.user == nil, url.password == nil, text.count <= 2048 else { return nil }
        return url.absoluteString
    }

    public static func size(for kind: Kind) -> (width: Double, height: Double) {
        switch kind {
        case .objective: (280, 150)
        case .comparison: (560, 240)
        case .chart: (360, 220)
        case .product: (280, 220)
        case .image: (280, 220)
        case .conclusion: (300, 180)
        case .question, .task: (280, 96)
        default: (280, 160)
        }
    }

    /// Below the last card in this kind's column.
    static func position(for kind: Kind, in note: Note, size: (width: Double, height: Double)) -> (x: Double, y: Double) {
        let column = columns[kind] ?? 3
        let x = left + Double(column) * (columnWidth + columnGap)
        let inColumn = note.blocks.filter { $0.x >= x - 1 && $0.x < x + columnWidth }
        let y = inColumn.map { $0.y + $0.height }.max().map { $0 + 24 } ?? top
        return (x, (y / CanvasTools.grid).rounded() * CanvasTools.grid)
    }

    // MARK: Edits

    /// The edit that adds `card` in its column.
    public static func add(_ card: Card, to note: Note, id: String = UUID().uuidString, author: String) -> [NoteEdit] {
        var card = card
        card.author = author.hasPrefix("agent") ? "agent" : "user"
        let size = size(for: card.kind)
        let place = position(for: card.kind, in: note, size: size)
        let block = CanvasBlock(id: id, type: .card, x: place.x, y: place.y, width: size.width, height: size.height,
                                z: (note.blocks.map(\.z).max() ?? 0) + 1, content: encode(card))
        var edits: [NoteEdit] = [.addBlock(block)]
        // A card that cites other cards on the board is connected to them.
        for source in card.sources ?? [] where note.blocks.contains(where: { $0.id == source }) {
            edits.append(.connect(CanvasConnection(from: source, to: id, label: nil)))
        }
        return edits
    }

    public enum UpdateResult: Equatable, Sendable {
        /// Applied directly.
        case applied([NoteEdit])
        /// You had edited the card, so the change waits for review.
        case proposed([NoteEdit])
    }

    /// Changes a card. Your own changes apply and mark the card edited; an
    /// agent's change to a card you edited becomes a proposal.
    public static func update(card id: String, in note: Note, with change: Card, author: String, now: Double = Date().timeIntervalSince1970 * 1000) throws -> UpdateResult {
        guard let block = note.blocks.first(where: { $0.id == id }), var current = card(in: block) else { throw NoteEditError.blockNotFound(id) }
        let agent = author.hasPrefix("agent")
        if agent && current.edited == true {
            var proposed = change
            proposed.proposed = nil
            current.proposed = Proposal(content: encode(proposed), by: author, at: now)
            return .proposed([.updateBlockContent(id: id, content: encode(current))])
        }
        var next = change
        next.author = agent ? "agent" : "user"
        next.edited = agent ? current.edited : true
        next.proposed = nil
        return .applied([.updateBlockContent(id: id, content: encode(next))])
    }

    /// Accepts (or dismisses) an agent's proposal on a card.
    public static func resolveProposal(card id: String, in note: Note, accept: Bool) throws -> [NoteEdit] {
        guard let block = note.blocks.first(where: { $0.id == id }), var current = card(in: block) else { throw NoteEditError.blockNotFound(id) }
        guard let proposal = current.proposed else { return [] }
        if accept, let card = proposal.card {
            current = card
            current.author = "agent"
            current.edited = true
        }
        current.proposed = nil
        return [.updateBlockContent(id: id, content: encode(current))]
    }

    /// Lays every card out in its kind's column, in reading order.
    public static func arrange(_ note: Note) -> [NoteEdit] {
        var placed = note
        placed.blocks = []
        var edits: [NoteEdit] = []
        let ordered = note.blocks.sorted { ($0.y, $0.x) < ($1.y, $1.x) }
        for block in ordered {
            let kind = card(in: block)?.kind ?? .note
            let place = position(for: kind, in: placed, size: (block.width, block.height))
            var moved = block
            moved.x = place.x
            moved.y = place.y
            placed.blocks.append(moved)
            if moved.x != block.x || moved.y != block.y {
                edits.append(.moveBlock(id: block.id, x: moved.x, y: moved.y, width: block.width, height: block.height))
            }
        }
        return edits
    }

    /// A comparison of the selected product (or source) cards, by their
    /// attributes: one row per attribute, one column per card. No AI.
    public static func compare(_ ids: [String], in note: Note) -> Card? {
        let cards = ids.compactMap { id in note.blocks.first { $0.id == id }.flatMap(card).map { (id, $0) } }
        guard cards.count >= 2 else { return nil }
        var names: [String] = []
        if cards.contains(where: { $0.1.price != nil }) { names.append("Price") }
        for (_, card) in cards { for attribute in card.attributes ?? [] where !names.contains(attribute.name) { names.append(attribute.name) } }
        let rows = names.map { name in
            [name] + cards.map { _, card in
                name == "Price" && !(card.attributes ?? []).contains(where: { $0.name == "Price" })
                    ? (card.price ?? "—") : (card.attributes?.first { $0.name == name }?.value ?? "—")
            }
        }
        return Card(kind: .comparison, title: "Comparison: " + cards.map(\.1.title).joined(separator: " · ").prefix(120),
                    columns: [""] + cards.map(\.1.title), rows: rows.isEmpty ? [["Source"] + cards.map { $0.1.url ?? "—" }] : rows,
                    sources: cards.map(\.0))
    }

    /// The board as a document: the same cards, read top to bottom, with
    /// their sources as numbered references.
    public static func document(_ note: Note) -> String {
        let cards = note.blocks.sorted { ($0.x, $0.y) < ($1.x, $1.y) }.compactMap { block in card(in: block).map { (block.id, $0) } }
        var references: [String] = []
        func cite(_ sources: [String]?) -> String {
            let marks = (sources ?? []).compactMap { source -> String? in
                let address = cards.first { $0.0 == source }?.1.url ?? (source.contains("://") ? source : nil)
                guard let address else { return nil }
                if !references.contains(address) { references.append(address) }
                return "[\(references.firstIndex(of: address)! + 1)]"
            }
            return marks.isEmpty ? "" : " " + marks.joined()
        }
        var out = ["# \(note.title.isEmpty ? "Research" : note.title)", ""]
        let sections: [(String, [Kind])] = [("Objective", [.objective]), ("Conclusions", [.conclusion]), ("Comparisons", [.comparison, .chart]),
                                            ("Products", [.product]), ("Sources", [.source, .image, .file]), ("Notes", [.note]),
                                            ("Open questions", [.question]), ("Follow-up", [.task])]
        for (heading, kinds) in sections {
            let group = cards.filter { kinds.contains($0.1.kind) }
            guard !group.isEmpty else { continue }
            out += ["## \(heading)", ""]
            for (id, card) in group {
                switch card.kind {
                case .question, .task:
                    out.append("- [\(card.done == true ? "x" : " ")] \(card.title)\(cite(card.sources))")
                case .comparison:
                    out.append("### \(card.title)")
                    if let columns = card.columns, let rows = card.rows, !columns.isEmpty {
                        out.append("| " + columns.map { $0.isEmpty ? " " : $0 }.joined(separator: " | ") + " |")
                        out.append("|" + String(repeating: " --- |", count: columns.count))
                        for row in rows { out.append("| " + row.map { $0.replacingOccurrences(of: "|", with: "\\|") }.joined(separator: " | ") + " |") }
                    }
                    out.append("")
                case .source:
                    let link = card.url.map { MarkdownLink.link(card.title, $0) } ?? card.title
                    out.append("- \(link)\(card.excerpt.map { ": \($0)" } ?? "")")
                    if let url = card.url, !references.contains(url) { references.append(url) }
                    _ = id
                case .product:
                    out.append("### \(card.title)\(card.price.map { " — \($0)" } ?? "")")
                    for attribute in card.attributes ?? [] { out.append("- \(attribute.name): \(attribute.value)") }
                    if let url = card.url { out.append("- [Product page](\(MarkdownLink.target(url)))") }
                    out.append("")
                default:
                    out.append("### \(card.title)\(cite(card.sources))")
                    if let body = card.body, !body.isEmpty { out.append(body) }
                    if card.kind == .chart { for value in card.values ?? [] { out.append("- \(value.label): \(value.value)") } }
                    out.append("")
                }
            }
            if out.last != "" { out.append("") }
        }
        if !references.isEmpty {
            out += ["## References", ""]
            for (index, address) in references.enumerated() { out.append("\(index + 1). \(address)") }
        }
        return out.joined(separator: "\n")
    }
}
