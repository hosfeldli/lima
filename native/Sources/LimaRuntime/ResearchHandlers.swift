import Foundation
import LimaContext
import LimaLearning
import LimaNotes
import LimaProtocol

/// Research boards (LimaNotes/ResearchBoard): canvas notes of cards that an
/// agent fills while it researches and you edit freely. Every change is an
/// undoable note edit; an agent's change to a card you edited waits for your
/// review. Writing requires notes:write, as for any note.
extension Runtime {
    func registerResearch() {
        register("research.create") { [unowned self] params, context in
            try await self.requireNotesWrite(context)
            let title = params.optionalString("title").map { String($0.prefix(120)) } ?? "Research"
            var note = try await self.notes.create(title: title.isEmpty ? "Research" : title, kind: .canvas)
            let author = self.researchAuthor(params, context)
            var edits: [NoteEdit] = [.setTags([ResearchBoard.tag])]
            if let objective = params.optionalString("objective"), !objective.trimmingCharacters(in: .whitespaces).isEmpty {
                edits += ResearchBoard.add(.init(kind: .objective, title: title, body: String(objective.prefix(4000))), to: note, author: author.label)
            }
            note = try await self.notes.apply(edits, to: note.id, author: author)
            return try JSONValue.from(note)
        }
        register("research.addCard") { [unowned self] params, context in
            try await self.requireNotesWrite(context)
            let note = try await self.researchBoard(params)
            let card = try params.decode("card", as: ResearchBoard.Card.self)
            let id = UUID().uuidString
            let author = self.researchAuthor(params, context)
            var edits = ResearchBoard.add(card, to: note, id: id, author: author.label)
            // Dropped or double-clicked at a spot on the board: the card goes there, in the same undoable step.
            if let x = params?["x"]?.doubleValue, let y = params?["y"]?.doubleValue, case .addBlock(var block) = edits.first {
                block.x = max(0, (x / 8).rounded() * 8)
                block.y = max(0, (y / 8).rounded() * 8)
                edits[0] = .addBlock(block)
            }
            let updated = try await self.notes.apply(edits, to: note.id, author: author)
            return .object(["id": .string(id), "revision": .number(Double(updated.revision))])
        }
        register("research.updateCard") { [unowned self] params, context in
            try await self.requireNotesWrite(context)
            let note = try await self.researchBoard(params)
            let author = self.researchAuthor(params, context)
            let result = try ResearchBoard.update(card: try params.string("cardId"), in: note, with: try params.decode("card", as: ResearchBoard.Card.self), author: author.label)
            switch result {
            case .applied(let edits):
                _ = try await self.notes.apply(edits, to: note.id, author: author)
                return .object(["status": .string("updated")])
            case .proposed(let edits):
                _ = try await self.notes.apply(edits, to: note.id, author: author)
                return .object(["status": .string("proposed"), "message": .string("The user edited this card, so your change is waiting for their review.")])
            }
        }
        register("research.resolveProposal") { [unowned self] params, context in
            // Accepting an agent's change is the user's decision.
            guard context.origin == .browser else { throw BridgeError(.notAuthorized, "only the user can accept or dismiss a proposed change") }
            let note = try await self.researchBoard(params)
            let accept = params?["accept"]?.boolValue == true
            let edits = try ResearchBoard.resolveProposal(card: try params.string("cardId"), in: note, accept: accept)
            return try JSONValue.from(try await self.notes.apply(edits, to: note.id, author: .user))
        }
        register("research.connect") { [unowned self] params, context in
            try await self.requireNotesWrite(context)
            let note = try await self.researchBoard(params)
            let from = try params.string("from"), to = try params.string("to")
            guard note.blocks.contains(where: { $0.id == from }), note.blocks.contains(where: { $0.id == to }) else {
                throw BridgeError(.badRequest, "both cards must be on this board")
            }
            let label = params.optionalString("label").map { String($0.prefix(60)) }
            let updated = try await self.notes.apply([.connect(CanvasConnection(from: from, to: to, label: label))], to: note.id, author: self.researchAuthor(params, context))
            return .object(["revision": .number(Double(updated.revision))])
        }
        register("research.arrange") { [unowned self] params, context in
            try await self.requireNotesWrite(context)
            let note = try await self.researchBoard(params)
            let edits = ResearchBoard.arrange(note)
            guard !edits.isEmpty else { return try JSONValue.from(note) }
            return try JSONValue.from(try await self.notes.apply(edits, to: note.id, author: self.researchAuthor(params, context)))
        }
        register("research.compare") { [unowned self] params, context in
            try await self.requireNotesWrite(context)
            let note = try await self.researchBoard(params)
            let ids = (params?["cardIds"]?.arrayValue ?? []).compactMap(\.stringValue)
            guard let card = ResearchBoard.compare(ids, in: note) else { throw BridgeError(.badRequest, "choose two or more cards to compare") }
            let id = UUID().uuidString
            let author = self.researchAuthor(params, context)
            _ = try await self.notes.apply(ResearchBoard.add(card, to: note, id: id, author: author.label), to: note.id, author: author)
            return .object(["id": .string(id)])
        }
        register("research.document") { [unowned self] params, _ in
            .string(ResearchBoard.document(try await self.researchBoard(params)))
        }
    }

    func researchBoard(_ params: JSONValue?) async throws -> Note {
        let note = try await notes.get(try params.string("boardId"))
        guard ResearchBoard.isBoard(note) else { throw BridgeError(.badRequest, "that note isn't a research board") }
        return note
    }

    /// The user, from Lima's pages; otherwise the calling agent.
    func researchAuthor(_ params: JSONValue?, _ context: CallContext) -> EditAuthor {
        context.origin == .browser ? .user : .agent(context.origin.rawValue)
    }
}

/// Connected notes (LimaNotes/NoteRelations): related notes for a note's
/// footer and graph, and the relationships you or an agent state. Found from
/// the notes on this Mac; nothing is sent anywhere.
extension Runtime {
    static let relationsCollection = "noteRelations"
    static let dismissedCollection = "noteRelationsDismissed"

    func registerNoteRelations() {
        register("notes.related") { [unowned self] params, context in
            let note = try await self.notes.get(try params.string("id"))
            let explicit = try await self.store.all(NoteRelations.Explicit.self, collection: Self.relationsCollection)
            let dismissed = Set(try await self.store.get([String].self, collection: Self.dismissedCollection, id: note.id) ?? [])
            let all = await self.notes.all()
            var related = NoteRelations.related(to: note, among: all, explicit: explicit, dismissed: dismissed)
            // Notes alike in meaning, from the Mac's language models, while
            // Search has them loaded: suggestions, until you accept them.
            let encoder = SentenceEncoder.shared
            if encoder.isReady {
                let known = Set(related.map(\.noteId) + [note.id]).union(dismissed)
                let others = all.filter { !known.contains($0.id) && $0.trashedAt == nil }
                let byID = Dictionary(others.map { ($0.id, $0) }, uniquingKeysWith: { first, _ in first })
                let query = note.title + "\n" + note.searchableText.prefix(300)
                for found in encoder.rank(String(query), among: others.map { (key: "note:\($0.id)", text: $0.title + "\n" + $0.searchableText.prefix(400)) },
                                          limit: 3, floor: 0.45) {
                    guard let other = byID[String(found.key.dropFirst(5))] else { continue }
                    related.append(.suggestion(other.id, title: other.title, kind: .relatedTopic, reason: "similar in meaning"))
                }
            }
            return try JSONValue.from(related)
        }
        // The graph: this note, what's related to it, and what's related to those.
        register("notes.graph") { [unowned self] params, context in
            // Without a note: the whole Notebook's links (no suggestions).
            guard let id = params.optionalString("id") else {
                let explicit = try await self.store.all(NoteRelations.Explicit.self, collection: Self.relationsCollection)
                let graph = NoteRelations.notebookGraph(await self.notes.all(), explicit: explicit)
                return .object(["nodes": try JSONValue.from(graph.nodes), "edges": try JSONValue.from(graph.edges)])
            }
            let center = try await self.notes.get(id)
            let all = await self.notes.all()
            let explicit = try await self.store.all(NoteRelations.Explicit.self, collection: Self.relationsCollection)
            var nodes: [String: String] = [center.id: center.title]
            var edges: [JSONValue] = []
            for related in NoteRelations.related(to: center, among: all, explicit: explicit, limit: 16) {
                nodes[related.noteId] = related.title
                edges.append(.object(["from": .string(center.id), "to": .string(related.noteId), "kind": .string(related.kind.rawValue), "suggested": .bool(related.suggested)]))
            }
            for (id, _) in nodes where id != center.id {
                guard let note = all.first(where: { $0.id == id }) else { continue }
                for second in NoteRelations.related(to: note, among: all, explicit: explicit, limit: 4) where !second.suggested && second.noteId != center.id {
                    if nodes[second.noteId] == nil, nodes.count >= 40 { continue }
                    nodes[second.noteId] = second.title
                    edges.append(.object(["from": .string(id), "to": .string(second.noteId), "kind": .string(second.kind.rawValue), "suggested": .bool(false)]))
                }
            }
            return .object(["center": .string(center.id), "nodes": .array(nodes.map { .object(["id": .string($0.key), "title": .string($0.value)]) }), "edges": .array(edges)])
        }
        register("notes.link") { [unowned self] params, context in
            try await self.requireNotesWrite(context)
            let from = try await self.notes.get(try params.string("from")), to = try await self.notes.get(try params.string("to"))
            guard let kind = NoteRelations.Kind(rawValue: params.optionalString("kind") ?? "relatedTopic") else { throw BridgeError(.badRequest, "unknown relationship") }
            let existing = try await self.store.all(NoteRelations.Explicit.self, collection: Self.relationsCollection)
            if let same = existing.first(where: { $0.from == from.id && $0.to == to.id && $0.kind == kind }) { return try JSONValue.from(same) }
            let relation = NoteRelations.Explicit(from: from.id, to: to.id, kind: kind, by: context.origin == .browser ? "user" : "agent:\(context.origin.rawValue)")
            try await self.store.put(relation, collection: Self.relationsCollection, id: relation.id)
            self.broadcast("notes.relationsChanged", .object(["ids": .array([.string(from.id), .string(to.id)])]))
            return try JSONValue.from(relation)
        }
        register("notes.unlink") { [unowned self] params, context in
            try await self.requireNotesWrite(context)
            try await self.store.delete(collection: Self.relationsCollection, id: try params.string("relationId"))
            self.broadcast("notes.relationsChanged", .object([:]))
            return .null
        }
        register("notes.dismissRelated") { [unowned self] params, context in
            guard context.origin == .browser else { throw BridgeError(.notAuthorized, "only you can dismiss a suggestion") }
            let id = try params.string("id"), other = try params.string("other")
            var dismissed = try await self.store.get([String].self, collection: Self.dismissedCollection, id: id) ?? []
            if !dismissed.contains(other) { dismissed.append(other) }
            try await self.store.put(Array(dismissed.suffix(500)), collection: Self.dismissedCollection, id: id)
            return .null
        }
    }
}
