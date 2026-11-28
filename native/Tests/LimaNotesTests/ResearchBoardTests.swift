import Foundation
import Testing
@testable import LimaNotes

struct ResearchBoardTests {
    func board() -> Note {
        var note = Note(title: "Sofas", kind: .canvas)
        note.tags = [ResearchBoard.tag]
        return note
    }

    func applying(_ edits: [NoteEdit], to note: Note) throws -> Note {
        var note = note
        for edit in edits { _ = try note.apply(edit) }
        return note
    }

    @Test func cardsLandInTheirKindsColumnAndCitedCardsConnect() throws {
        var note = board()
        note = try applying(ResearchBoard.add(.init(kind: .objective, title: "Find a sofa"), to: note, id: "goal", author: "agent:mcp"), to: note)
        note = try applying(ResearchBoard.add(.init(kind: .source, title: "Review", url: "https://example.com/review"), to: note, id: "s1", author: "agent:mcp"), to: note)
        note = try applying(ResearchBoard.add(.init(kind: .source, title: "Second", url: "javascript:alert(1)"), to: note, id: "s2", author: "agent:mcp"), to: note)
        note = try applying(ResearchBoard.add(.init(kind: .conclusion, title: "Buy A", sources: ["s1"]), to: note, id: "c1", author: "agent:mcp"), to: note)
        let blocks = Dictionary(uniqueKeysWithValues: note.blocks.map { ($0.id, $0) })
        #expect(blocks["s1"]!.x == blocks["s2"]!.x && blocks["s2"]!.y > blocks["s1"]!.y, "sources stack in one column")
        #expect(blocks["goal"]!.x < blocks["s1"]!.x && blocks["s1"]!.x < blocks["c1"]!.x, "objective → sources → conclusions")
        #expect(ResearchBoard.card(in: blocks["s2"]!)?.url == nil, "only web addresses are kept")
        #expect(note.connections.contains { $0.from == "s1" && $0.to == "c1" })
        #expect(ResearchBoard.card(in: blocks["c1"]!)?.author == "agent")
    }

    @Test func agentChangesToCardsYouEditedWaitForReview() throws {
        var note = board()
        note = try applying(ResearchBoard.add(.init(kind: .note, title: "Draft"), to: note, id: "n", author: "agent:mcp"), to: note)
        // An agent may update its own card directly.
        guard case .applied(let first) = try ResearchBoard.update(card: "n", in: note, with: .init(kind: .note, title: "Draft 2"), author: "agent:mcp") else { Issue.record("expected applied"); return }
        note = try applying(first, to: note)
        // You edit it.
        guard case .applied(let mine) = try ResearchBoard.update(card: "n", in: note, with: .init(kind: .note, title: "My words"), author: "user") else { Issue.record("expected applied"); return }
        note = try applying(mine, to: note)
        #expect(ResearchBoard.card(in: note.blocks[0])?.edited == true)
        // Now the agent only proposes.
        guard case .proposed(let proposal) = try ResearchBoard.update(card: "n", in: note, with: .init(kind: .note, title: "Agent rewrite"), author: "agent:mcp") else { Issue.record("expected proposed"); return }
        note = try applying(proposal, to: note)
        let card = try #require(ResearchBoard.card(in: note.blocks[0]))
        #expect(card.title == "My words")
        #expect(card.proposed?.card?.title == "Agent rewrite")
        // Dismissing keeps your words; accepting takes the agent's.
        let dismissed = try applying(ResearchBoard.resolveProposal(card: "n", in: note, accept: false), to: note)
        #expect(ResearchBoard.card(in: dismissed.blocks[0])?.title == "My words")
        #expect(ResearchBoard.card(in: dismissed.blocks[0])?.proposed == nil)
        let accepted = try applying(ResearchBoard.resolveProposal(card: "n", in: note, accept: true), to: note)
        #expect(ResearchBoard.card(in: accepted.blocks[0])?.title == "Agent rewrite")
    }

    @Test func comparingProductsBuildsATableWithoutAI() throws {
        var note = board()
        note = try applying(ResearchBoard.add(.init(kind: .product, title: "Sofa A", price: "$900", attributes: [.init(name: "Width", value: "84 in")]), to: note, id: "a", author: "agent:mcp"), to: note)
        note = try applying(ResearchBoard.add(.init(kind: .product, title: "Sofa B", price: "$1,200", attributes: [.init(name: "Width", value: "90 in"), .init(name: "Fabric", value: "Linen")]), to: note, id: "b", author: "agent:mcp"), to: note)
        let comparison = try #require(ResearchBoard.compare(["a", "b"], in: note))
        #expect(comparison.columns == ["", "Sofa A", "Sofa B"])
        #expect(comparison.rows == [["Price", "$900", "$1,200"], ["Width", "84 in", "90 in"], ["Fabric", "—", "Linen"]])
        #expect(comparison.sources == ["a", "b"])
        #expect(ResearchBoard.compare(["a"], in: note) == nil)
    }

    @Test func theDocumentViewReadsTheSameCardsWithReferences() throws {
        var note = board()
        note = try applying(ResearchBoard.add(.init(kind: .source, title: "Review", url: "https://example.com/r", excerpt: "Comfy"), to: note, id: "s", author: "agent:mcp"), to: note)
        note = try applying(ResearchBoard.add(.init(kind: .conclusion, title: "Buy A", body: "It's comfy.", sources: ["s"]), to: note, id: "c", author: "agent:mcp"), to: note)
        note = try applying(ResearchBoard.add(.init(kind: .question, title: "Delivery time?"), to: note, id: "q", author: "agent:mcp"), to: note)
        let document = ResearchBoard.document(note)
        #expect(document.contains("## Conclusions\n\n### Buy A [1]\nIt's comfy."))
        #expect(document.contains("- [ ] Delivery time?"))
        #expect(document.contains("## References\n\n1. https://example.com/r"))
    }

    @Test func arrangeMovesStrayCardsBackIntoColumns() throws {
        var note = board()
        note = try applying(ResearchBoard.add(.init(kind: .source, title: "S"), to: note, id: "s", author: "user"), to: note)
        note = try applying([.moveBlock(id: "s", x: 900, y: 700, width: 280, height: 160)], to: note)
        let edits = ResearchBoard.arrange(note)
        let moved = try applying(edits, to: note)
        #expect(moved.blocks[0].x == 48 + 332 && moved.blocks[0].y == 48)
    }
}
