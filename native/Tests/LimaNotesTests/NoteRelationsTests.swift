import Foundation
import Testing
@testable import LimaNotes

struct NoteRelationsTests {
    func note(_ title: String, _ markdown: String, tags: [String] = []) -> Note {
        var note = Note(title: title, kind: .classic, markdown: markdown)
        note.tags = tags
        return note
    }

    @Test func linkParsingHoldsOnRandomText() {
        var state: UInt64 = 99
        func next(_ n: Int) -> Int { state = state &* 6364136223846793005 &+ 1442695040888963407; return Int((state >> 33) % UInt64(n)) }
        let pieces = ["[[", "]]", "[", "]", "a", "Plan", "/", " ", "`", "```", "\n", "é", "😀", "Work/Plan", "|"]
        for _ in 0..<3000 {
            let text = (0..<next(25)).map { _ in pieces[next(pieces.count)] }.joined().replacingOccurrences(of: "\\n", with: "\n")
            let found = NoteRelations.links(in: text)
            #expect(Set(found.map { $0.lowercased() }).count == found.count, "no repeats: \(text)")
            for link in found {
                #expect(!link.contains("]]") && !link.contains("\n") && !link.isEmpty, "\(link) from \(text)")
                #expect(link.count <= 120 && !link.contains("[") && link == link.trimmingCharacters(in: .whitespaces), "\(link.debugDescription) from \(text.debugDescription)")
                let title = NoteRelations.linkTitle(link, known: [])
                #expect(!title.contains("/"), "the title part has no folder: \(title)")
            }
        }
    }

    @Test func folderQualifiedLinksCountAsLinksAndAreNeverBroken() {
        let plan = note("Plan", "Work plan")
        let other = note("Plan", "Home plan")
        let source = note("Week", "See [[Work/Plan]] and [[Inbox/Plan]] and [[A/B testing]].")
        let slashed = note("A/B testing", "A title with a slash")
        let all = [plan, other, source, slashed]
        #expect(NoteRelations.linkTitle("Work/Plan", known: ["plan", "a/b testing"]) == "plan")
        #expect(NoteRelations.linkTitle("A/B testing", known: ["plan", "a/b testing"]) == "a/b testing", "a title with a slash is matched whole first")
        #expect(NoteRelations.brokenLinks(among: all).isEmpty)
        let related = NoteRelations.related(to: source, among: all, explicit: [])
        #expect(related.contains { $0.title == "Plan" && $0.outgoing })
        #expect(related.contains { $0.title == "A/B testing" })
        #expect(NoteRelations.related(to: plan, among: all, explicit: []).contains { $0.noteId == source.id && $0.reason == "links here" })
    }

    @Test func linksAreReadOutsideCodeWithoutRepeats() {
        #expect(NoteRelations.links(in: "See [[Trip plan]] and [[trip plan]], `[[not this]]`\n```\n[[nor this]]\n```\n[[Budget]]") == ["Trip plan", "Budget"])
    }

    @Test func linksBacklinksAndSuggestionsAreKeptApart() {
        let trip = note("Trip plan", "Flights to Lisbon. Budget in [[Budget]]. https://www.example.com/hotel/")
        let budget = note("Budget", "Money for the Lisbon trip.")
        let packing = note("Packing", "Bring a hat. See [[Trip plan]].")
        let hotel = note("Hotels", "Options: https://example.com/hotel")
        let unrelated = note("Groceries", "Milk and eggs.")
        let all = [trip, budget, packing, hotel, unrelated]
        let related = NoteRelations.related(to: trip, among: all, explicit: [])
        let byTitle = Dictionary(uniqueKeysWithValues: related.map { ($0.title, $0) })
        #expect(byTitle["Budget"]?.suggested == false && byTitle["Budget"]?.outgoing == true)
        #expect(byTitle["Packing"]?.reason == "links here" && byTitle["Packing"]?.suggested == false)
        #expect(byTitle["Hotels"]?.suggested == true && byTitle["Hotels"]?.reason.contains("example.com") == true, "shared links suggest a relationship")
        #expect(byTitle["Groceries"] == nil)
        // A dismissed suggestion doesn't come back; a stated one is listed first.
        #expect(!NoteRelations.related(to: trip, among: all, explicit: [], dismissed: [hotel.id]).contains { $0.noteId == hotel.id })
        let stated = NoteRelations.Explicit(from: unrelated.id, to: trip.id, kind: .supersedes, by: "user")
        let first = NoteRelations.related(to: trip, among: all, explicit: [stated])[0]
        #expect(first.noteId == unrelated.id && first.kind == .supersedes && first.reason == "replaces this note" && !first.suggested)
    }

    @Test func notesThatLinkHereAreMarkedWithTheLineThatLinks() {
        let trip = note("Trip plan", "Packing is in [[Packing]].")
        let packing = note("Packing", "# Lists\n\n- Bring a hat. See [[trip plan]] for dates.")
        let budget = note("Budget", "Money for the trip.")
        let related = NoteRelations.related(to: trip, among: [trip, packing, budget], explicit: [])
        // Packing is linked from this note and also links here: one row, marked both ways.
        let row = related.first { $0.noteId == packing.id }
        #expect(row?.outgoing == true && row?.linksHere == true)
        #expect(row?.context == "Bring a hat. See [[trip plan]] for dates.")
        #expect(related.filter(\.linksHere).count == 1)
        #expect(NoteRelations.linkContext(in: "no link", to: "Trip plan") == nil)
    }

    @Test func sharedTopicsNeedMoreThanOneWord() {
        let a = note("Sofa research", "Comparing linen sofas: linen wears well, velvet sofas stain.")
        let b = note("Living room", "Linen curtains to match the sofa and a velvet chair.")
        let c = note("Kitchen", "A sofa? No, a kitchen table.")
        let related = NoteRelations.related(to: a, among: [a, b, c], explicit: [])
        #expect(related.map(\.title) == ["Living room"])
        #expect(related[0].reason.hasPrefix("topics:"))
    }
}
