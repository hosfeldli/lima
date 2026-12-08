import Foundation
import Testing
import LimaNotes
@testable import LimaProtocol
@testable import LimaRuntime

private let pixel = "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNk+M9QDwADhgGAWjR9awAAAABJRU5ErkJggg=="

private func signedOffApp() async throws -> (Runtime, TestApp, URL) {
    let (runtime, dir) = try await openRuntime()
    FakeBrowser().install(on: runtime)
    let app = try await TestApp.connect(runtime)
    return (runtime, app, dir)
}

private func data(_ response: BridgeResponse) -> JSONValue {
    #expect(response.ok, "\(response.error?.message ?? "")")
    return response.result?["structuredContent"] ?? .null
}

private func item(_ fields: [String: JSONValue]) -> JSONValue { .object(fields) }

@Test(.timeLimit(.minutes(1))) func anAppBuildsAWholeCanvasDesignInOneCall() async throws {
    let (runtime, app, dir) = try await signedOffApp()
    defer { try? FileManager.default.removeItem(at: dir) }
    let made = data(try await app.quiet("canvas_create", ["title": .string("Launch plan")]).0)
    let id = try #require(made["id"]?.stringValue)
    #expect(made["kind"]?.stringValue == "canvas")

    let items: [JSONValue] = [
        item(["type": .string("text"), "ref": .string("title"), "text": .string("# Launch plan"), "font_size": .number(32), "bold": .bool(true)]),
        item(["type": .string("frame"), "ref": .string("ideas"), "text": .string("Ideas"), "color": .string("purple")]),
        item(["type": .string("sticky"), "ref": .string("s1"), "text": .string("Beta list"), "frame": .string("ideas")]),
        item(["type": .string("sticky"), "ref": .string("s2"), "text": .string("Press kit"), "frame": .string("ideas"), "color": .string("pink")]),
        item(["type": .string("sticky"), "ref": .string("s3"), "text": .string("Pricing page"), "frame": .string("ideas"), "color": .string("green")]),
        item(["type": .string("sticky"), "ref": .string("s4"), "text": .string("Launch video"), "frame": .string("ideas"), "color": .string("orange")]),
        item(["type": .string("shape"), "ref": .string("start"), "text": .string("Start"), "shape": .string("pill"), "color": .string("lime")]),
        item(["type": .string("shape"), "ref": .string("decide"), "text": .string("Ready?"), "shape": .string("diamond")]),
        item(["type": .string("shape"), "ref": .string("ship"), "text": .string("Ship"), "shape": .string("ellipse"), "color": .string("teal")]),
        item(["type": .string("text"), "text": .string("Notes for the team"), "x": .number(40), "y": .number(1400), "align": .string("center")]),
        item(["type": .string("image"), "ref": .string("logo"), "image_data": .string(pixel), "alt": .string("Logo")]),
        item(["type": .string("code"), "text": .string("launch --at 9am")]),
        item(["type": .string("card"), "card": .object(["kind": .string("product"), "title": .string("Lima Pro"), "price": .string("$9")])]),
        item(["type": .string("connector"), "from": .string("start"), "to": .string("decide")]),
        item(["type": .string("connector"), "from": .string("decide"), "to": .string("ship"), "label": .string("yes"), "color": .string("green")]),
        item(["type": .string("connector"), "from": .string("decide"), "to": .string("s1"), "label": .string("no"), "dashed": .bool(true), "arrow": .string("both")]),
    ]
    let added = data(try await app.quiet("canvas_add", ["id": .string(id), "items": .array(items)]).0)
    let created = try #require(added["created"]?.arrayValue)
    #expect(created.count == 16)
    let ids = Dictionary(uniqueKeysWithValues: created.compactMap { entry in entry["ref"]?.stringValue.map { ($0, entry["id"]?.stringValue ?? "") } })

    let read = data(try await app.quiet("canvas_read", ["id": .string(id)]).0)
    let blocks = try #require(read["items"]?.arrayValue)
    #expect(blocks.count == 13 && read["connectors"]?.arrayValue?.count == 3)
    let byID = Dictionary(uniqueKeysWithValues: blocks.map { ($0["id"]?.stringValue ?? "", $0) })
    let frame = try #require(byID[ids["ideas"]!])
    // Sticky notes sit inside their frame, which sits behind everything.
    for ref in ["s1", "s2", "s3", "s4"] {
        let sticky = try #require(byID[ids[ref]!])
        #expect(sticky["frame"]?.stringValue == ids["ideas"])
        #expect(sticky["x"]!.doubleValue! >= frame["x"]!.doubleValue! && sticky["y"]!.doubleValue! >= frame["y"]!.doubleValue!)
        #expect(sticky["x"]!.doubleValue! + sticky["width"]!.doubleValue! <= frame["x"]!.doubleValue! + frame["width"]!.doubleValue!)
        #expect(sticky["z"]!.intValue! > frame["z"]!.intValue!)
    }
    #expect(byID[ids["s1"]!]?["color"]?.stringValue == "yellow", "sticky notes default to yellow")
    #expect(byID[ids["decide"]!]?["shape"]?.stringValue == "diamond" && byID[ids["ship"]!]?["color"]?.stringValue == "teal")
    #expect(byID[ids["logo"]!]?["type"]?.stringValue == "image" && byID[ids["logo"]!]?["text"]?.stringValue == "Logo")
    #expect(blocks.contains { $0["card"]?["title"]?.stringValue == "Lima Pro" })
    // Items placed automatically don't overlap.
    let note = try await runtime.notes.get(id)
    let loose = note.blocks.filter { $0.groupID == nil }
    for (index, a) in loose.enumerated() {
        for b in loose[(index + 1)...] {
            let overlap = a.x < b.x + b.width && b.x < a.x + a.width && a.y < b.y + b.height && b.y < a.y + a.height
            #expect(!overlap, "\(a.type) overlaps \(b.type)")
        }
    }
    let attachment = try #require(note.blocks.first { $0.type == .image }?.content)
    let stored = try await runtime.store.attachment(id: attachment)
    #expect(stored != nil)

    // Edit, restack, arrange and delete, each one undoable step.
    let connector = try #require(read["connectors"]?.arrayValue?.first { $0["label"]?.stringValue == "yes" }?["id"]?.stringValue)
    let changed = data(try await app.quiet("canvas_update", ["id": .string(id), "items": .array([
        item(["id": .string(ids["s2"]!), "text": .string("Press kit v2"), "color": .string("blue")]),
        item(["id": .string(ids["start"]!), "x": .number(800), "y": .number(1200)]),
        item(["id": .string(connector), "label": .string("ship it"), "dashed": .bool(true)]),
        item(["id": .string(ids["s4"]!), "frame": .null]),
    ])]).0)
    #expect(changed["updated"]?.intValue == 4)
    var after = try await runtime.notes.get(id)
    #expect(after.blocks.first { $0.id == ids["s2"] }?.content == "Press kit v2" && after.blocks.first { $0.id == ids["s2"] }?.style?.color == "blue")
    #expect(after.blocks.first { $0.id == ids["start"] }?.x == 800 && after.blocks.first { $0.id == ids["s4"] }?.groupID == nil)
    #expect(after.connections.first { $0.id == connector }?.label == "ship it" && after.connections.count == 3)
    _ = data(try await app.quiet("canvas_order", ["id": .string(id), "ids": .array([.string(ids["ideas"]!)]), "to": .string("front")]).0)
    after = try await runtime.notes.get(id)
    #expect(after.blocks.first { $0.id == ids["ideas"] }?.z == after.blocks.map(\.z).max())
    _ = data(try await app.quiet("canvas_arrange", ["id": .string(id), "layout": .string("grid"), "frame": .string(ids["ideas"]!), "columns": .number(3)]).0)
    let deleted = data(try await app.quiet("canvas_delete", ["id": .string(id), "ids": .array([.string(ids["ideas"]!), .string(ids["decide"]!)])]).0)
    #expect(deleted["deleted"]?.intValue == 2)
    after = try await runtime.notes.get(id)
    #expect(after.blocks.count == 11 && after.connections.count == 0, "connectors go with what they attach to")
    #expect(after.blocks.first { $0.id == ids["s1"] }?.groupID == nil, "a deleted frame's contents stay")

    // A bad reference changes nothing; a text note isn't a canvas.
    let bad = await app.tool("canvas_add", ["id": .string(id), "items": .array([item(["type": .string("connector"), "from": .string("nope"), "to": .string("ship")])])])
    let unchanged = try await runtime.notes.get(id).revision
    #expect(bad.error?.code == .badRequest && unchanged == after.revision)
    let plain = try await runtime.notes.create(title: "Words", kind: .classic)
    #expect(await app.tool("canvas_read", ["id": .string(plain.id)]).error?.code == .badRequest)
    #expect(await app.tool("canvas_add", ["id": .string(id), "items": .array([.string("sticky")])]).error?.code == .badRequest)

    // The activity log puts the delete back.
    let log = try #require(await call(runtime, "mcp.access.activity", ["connection": .string("test-client")]).result?.arrayValue)
    let entry = try #require(log.first { $0["tool"]?.stringValue == "canvas_delete" })
    #expect(entry["canUndo"]?.boolValue == true)
    #expect(await call(runtime, "mcp.access.undo", ["id": entry["id"] ?? .null]).ok)
    after = try await runtime.notes.get(id)
    #expect(after.blocks.count == 13 && after.connections.count == 3)
}

@Test(.timeLimit(.minutes(1))) func anAppBuildsAResearchBoard() async throws {
    let (runtime, app, dir) = try await signedOffApp()
    defer { try? FileManager.default.removeItem(at: dir) }
    let made = data(try await app.quiet("canvas_create", ["title": .string("Standing desks"), "kind": .string("research"),
                                                         "objective": .string("Pick a desk under $600")]).0)
    let id = try #require(made["id"]?.stringValue)
    #expect(made["kind"]?.stringValue == "research")
    let cards: [JSONValue] = [
        item(["type": .string("card"), "ref": .string("src"), "card": .object(["kind": .string("source"), "title": .string("Review"),
                                                                          "url": .string("https://example.com/review"), "excerpt": .string("Sturdy.")])]),
        item(["type": .string("card"), "ref": .string("a"), "card": .object(["kind": .string("product"), "title": .string("Desk A"), "price": .string("$499")])]),
        item(["type": .string("card"), "card": .object(["kind": .string("conclusion"), "title": .string("Desk A"), "body": .string("Best value.")])]),
        item(["type": .string("sticky"), "text": .string("Check the warranty")]),
        item(["type": .string("connector"), "from": .string("src"), "to": .string("a")]),
    ]
    _ = data(try await app.quiet("canvas_add", ["id": .string(id), "items": .array(cards)]).0)
    let note = try await runtime.notes.get(id)
    #expect(ResearchBoard.isBoard(note) && note.blocks.count == 5)
    // Cards land in their kind's column: sources left of products left of conclusions.
    let x = { (kind: String) in note.blocks.first { ResearchBoard.card(in: $0)?.kind.rawValue == kind }?.x ?? -1 }
    #expect(x("objective") < x("source") && x("source") < x("product") && x("product") < x("conclusion"))
    let document = try await app.quiet("canvas_read", ["id": .string(id), "format": .string("document")]).0
    let text = data(document)["document"]?.stringValue ?? ""
    #expect(text.contains("## Objective") && text.contains("## Conclusions") && text.contains("https://example.com/review"))
    _ = data(try await app.quiet("canvas_arrange", ["id": .string(id), "layout": .string("research")]).0)
    // Without a template a board is laid out as Explore; reading it says so.
    let structure = data(try await app.quiet("canvas_read", ["id": .string(id)]).0)
    #expect(structure["template"]?.stringValue == "explore")
    #expect(structure["lanes"]?.arrayValue?.compactMap { $0.objectValue?["name"]?.stringValue } == ["Question", "Sources", "Evidence", "Answer"])
}

@Test(.timeLimit(.minutes(1))) func aBoardFromATemplateNamesItsColumnsWhoeverBuildsIt() async throws {
    let (runtime, app, dir) = try await signedOffApp()
    defer { try? FileManager.default.removeItem(at: dir) }
    let made = data(try await app.quiet("canvas_create", ["title": .string("Sofas"), "kind": .string("research"), "template": .string("compare")]).0)
    let id = try #require(made["id"]?.stringValue)
    let note = try await runtime.notes.get(id)
    #expect(ResearchBoard.template(of: note) == .compare && note.tags.contains("board:compare"))
    let structure = data(try await app.quiet("canvas_read", ["id": .string(id)]).0)
    #expect(structure["lanes"]?.arrayValue?.compactMap { $0.objectValue?["name"]?.stringValue } == ["Brief", "Sources", "Options", "Verdict"])
    #expect(ResearchBoard.Template.allCases.allSatisfy { $0.lanes.count == 4 })
}

@Test(.timeLimit(.minutes(1))) func aPersonsArrangeAndRestackMakeTheSameEditsAsTheAppsTools() async throws {
    let (runtime, app, dir) = try await signedOffApp()
    defer { try? FileManager.default.removeItem(at: dir) }
    let made = data(try await app.quiet("canvas_create", ["title": .string("Same by hand")]).0)
    let id = try #require(made["id"]?.stringValue)
    let stickies = (0..<5).map { item(["type": .string("sticky"), "text": .string("Idea \($0)"), "x": .number(Double($0 * 37)), "y": .number(Double($0 * 53))]) }
    let created = try #require(data(try await app.quiet("canvas_add", ["id": .string(id), "items": .array(stickies)]).0)["created"]?.arrayValue)
    let ids = created.compactMap { $0["id"]?.stringValue }
    let note = try await runtime.notes.get(id)
    for layout in ["grid", "row", "column", "flow", "tidy"] {
        // The page's Arrange menu asks the runtime for the edits; canvas_arrange applies the same ones.
        let response = await call(runtime, "notes.canvasArrange", ["id": .string(id), "layout": .string(layout)])
        #expect(response.ok)
        let edits = try #require(response.result).decode(as: [NoteEdit].self)
        #expect(edits == (try CanvasTools.arrange(note, layout: layout)), "\(layout)")
    }
    let order = await call(runtime, "notes.canvasOrder", ["id": .string(id), "ids": .array([.string(ids[0])]), "to": .string("front")])
    let restack = try #require(order.result).decode(as: [NoteEdit].self)
    #expect(restack == CanvasTools.restack(note, ids: [ids[0]], to: "front"))
    _ = data(try await app.quiet("canvas_order", ["id": .string(id), "ids": .array([.string(ids[0])]), "to": .string("front")]).0)
    let after = try await runtime.notes.get(id)
    #expect(try note.applying(restack).blocks.first { $0.id == ids[0] }?.z == after.blocks.first { $0.id == ids[0] }?.z)
    let missing = await call(runtime, "notes.canvasArrange", ["id": .string(id), "frame": .string("nope")])
    #expect(missing.error?.code == .badRequest)
}

@Test(.timeLimit(.minutes(1))) func aCardDroppedOnABoardLandsWhereItWasDroppedInOneStep() async throws {
    let (runtime, _, dir) = try await signedOffApp()
    defer { try? FileManager.default.removeItem(at: dir) }
    let board = await call(runtime, "research.create", ["title": .string("Sofas")])
    let id = try #require(board.result?["id"]?.stringValue)
    let before = try await runtime.notes.get(id).revision
    let added = await call(runtime, "research.addCard", ["boardId": .string(id), "x": .number(403), "y": .number(299),
                                                         "card": .object(["kind": .string("source"), "title": .string("Review"), "url": .string("https://example.com/review")])])
    let cardID = try #require(added.result?["id"]?.stringValue)
    let note = try await runtime.notes.get(id)
    let card = try #require(note.blocks.first { $0.id == cardID })
    #expect((card.x, card.y) == (400, 296), "snapped to the grid where it was dropped")
    #expect(note.revision == before + 1, "one undoable step")
}
