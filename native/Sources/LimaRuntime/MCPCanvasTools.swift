import Foundation
import ImageIO
import LimaNotes
import LimaProtocol

/// Canvas and research-board tools: enough for an app to build a whole
/// board (frames, shapes, sticky notes, text, images, research cards and
/// connectors in Lima's palette), lay it out, restack, edit, delete and read
/// it back. Every call is one undoable note edit, listed in the activity log
/// with Undo. Canvases are notes, so they need the notes grants.
extension MCPTools {
    static let canvasTypes = ["text", "sticky", "shape", "frame", "image", "card", "code", "connector"]
    static let canvasColors = CanvasStyle.colors
    static let canvasLimit = 2000
    static let canvasWrap: Double = 1440

    static let canvasStyleProperties: [String: JSONValue] = [
        "color": string("A colour from Lima's palette, drawn to suit light and dark mode. Sticky notes default to yellow; shapes to blue; frames to grey.", canvasColors),
        "shape": string("For shape items.", CanvasStyle.Shape.allCases.map(\.rawValue), default: "rounded"),
        "font_size": .object(["type": .string("number"), "minimum": .number(10), "maximum": .number(96), "description": .string("Text size in points (default 14; 28–48 for headings).")]),
        "align": string("Text alignment.", CanvasStyle.Align.allCases.map(\.rawValue)),
        "bold": .object(["type": .string("boolean"), "description": .string("Bold text.")]),
    ]
    static let canvasGeometry: [String: JSONValue] = [
        "x": .object(["type": .string("number"), "description": .string("Left edge in canvas pixels. Leave x and y out to place the item automatically.")]),
        "y": .object(["type": .string("number"), "description": .string("Top edge in canvas pixels.")]),
        "width": .object(["type": .string("number"), "minimum": .number(24), "maximum": .number(4000)]),
        "height": .object(["type": .string("number"), "minimum": .number(24), "maximum": .number(4000)]),
    ]
    static let cardSchema: JSONValue = .object([
        "type": .string("object"),
        "description": .string("A research card: kind and title, plus what the kind uses (url and excerpt for sources; price and attributes for products; columns and rows for comparisons; values for charts; body for notes and conclusions; done for tasks and questions; sources to cite other card ids or addresses)."),
        "properties": .object([
            "kind": string("Card kind.", ResearchBoard.Kind.allCases.map(\.rawValue)), "title": string("Card title.", maxLength: 200),
            "body": string("Markdown."), "url": string("http or https address."), "excerpt": string("A quote from the source."),
            "price": string("Price as shown."), "image": string("An https image address."),
            "attributes": .object(["type": .string("array"), "items": out(["name": type("string"), "value": type("string")], required: ["name", "value"])]),
            "columns": array(type("string")), "rows": array(array(type("string"))),
            "values": .object(["type": .string("array"), "items": out(["label": type("string"), "value": type("number")], required: ["label", "value"])]),
            "sources": array(type("string")), "done": type("boolean"),
        ]),
        "required": .array([.string("kind"), .string("title")]),
    ])

    static let canvasItemOutput = out([
        "id": type("string"), "type": type("string"), "x": type("number"), "y": type("number"), "width": type("number"), "height": type("number"),
        "z": type("integer"), "text": type("string"), "color": type("string", nullable: true), "shape": type("string", nullable: true),
        "frame": .object(["type": .array([.string("string"), .string("null")]), "description": .string("The frame this item sits in.")]),
        "card": .object(["type": .array([.string("object"), .string("null")])]),
    ], required: ["id", "type", "x", "y", "width", "height", "z", "text"])
    static let connectorOutput = out(["id": type("string"), "from": type("string"), "to": type("string"), "label": type("string", nullable: true),
                                      "color": type("string", nullable: true), "dashed": type("boolean"), "arrow": type("string")],
                                     required: ["id", "from", "to"])

    static let canvasTools: [MCPToolDefinition] = [
        MCPToolDefinition(
            name: "canvas_create", grant: .notesWrite, title: "Create a canvas or research board",
            description: "Create an empty canvas (a freeform board for diagrams, designs and plans) or a research board (a canvas of research cards with a Document view) in the user's Notebook. Then add everything with canvas_add in as few calls as you can. The user can undo it.",
            properties: ["title": string("The canvas title.", maxLength: 200),
                         "kind": string("canvas for a freeform design; research for a research board.", ["canvas", "research"], default: "canvas"),
                         "objective": string("For a research board: what the research is for. Becomes its first card."),
                         "template": string("For a research board: Lima's layout, which names its four columns so boards look the same whoever built them. "
                                            + ResearchBoard.Template.allCases.map { "\($0.rawValue): \($0.purpose) (\($0.lanes.joined(separator: " · ")))" }.joined(separator: "; ") + ".",
                                            ResearchBoard.Template.allCases.map(\.rawValue), default: "explore"),
                         "folder": string("Folder path inside Notes.", examples: ["Research", "Work/Clients"])],
            required: ["title"], hints: .change,
            output: out(["id": type("string"), "title": type("string"), "kind": type("string"), "folder": type("string"), "revision": type("integer")],
                        required: ["id", "title", "kind", "revision"])
        ) { call in
            let title = String((call.string("title") ?? "").prefix(200))
            let research = call.string("kind") == "research"
            let folder = call.string("folder").map { "Notes/" + insideNotes($0.trimmingCharacters(in: CharacterSet(charactersIn: "/ "))) } ?? "Notes"
            let folderPath = folder == "Notes/" ? "Notes" : folder
            call.target = (research ? "research board " : "canvas ") + quoted(title)
            try await call.require(.notesWrite, scope: MCPScope.folder(folderPath), "add the canvas \(quoted(title))")
            var note = try await call.runtime.notes.create(title: title, kind: .canvas)
            if research {
                let template = call.string("template").flatMap(ResearchBoard.Template.init(rawValue:)) ?? .explore
                var edits: [NoteEdit] = [.setTags([ResearchBoard.tag, template.tag])]
                if let objective = call.string("objective") {
                    edits += ResearchBoard.add(.init(kind: .objective, title: title, body: String(objective.prefix(4000))), to: note, author: "agent")
                }
                note = try await call.runtime.notes.apply(edits, to: note.id, author: author(call))
            }
            if folderPath != "Notes" { _ = try? await call.browser("notesOrganize", ["noteId": .string(note.id), "folder": .string(insideNotes(folderPath))]) }
            call.undo = .object(["kind": .string("noteCreate"), "id": .string(note.id), "revision": .number(Double(note.revision))])
            return MCPResult("Created the \(research ? "research board" : "canvas") \(quoted(note.title)) (id \(note.id)). Add items with canvas_add.",
                             ["id": .string(note.id), "title": .string(note.title), "kind": .string(research ? "research" : "canvas"),
                              "folder": .string(folderPath), "revision": .number(Double(note.revision))])
        },
        MCPToolDefinition(
            name: "canvas_read", grant: .notesRead, title: "Read a canvas",
            description: "Every item on a canvas or research board (id, type, position, size, stacking order, text, colour, shape, frame, research card) and every connector, plus the bounds of the content. Use it to check a board you built, or to find ids before canvas_update, canvas_delete, canvas_arrange or canvas_order. format=document returns a research board as a Markdown report.",
            properties: ["id": string("A canvas note id from canvas_create, notes_list or notes_search."),
                         "format": string("structure (items and connectors) or document (Markdown, research boards).", ["structure", "document"], default: "structure")],
            required: ["id"], hints: .read,
            output: out(["id": type("string"), "title": type("string"), "kind": type("string"), "revision": type("integer"),
                         "bounds": out(["x": type("number"), "y": type("number"), "width": type("number"), "height": type("number")], required: ["x", "y", "width", "height"]),
                         "items": array(canvasItemOutput), "connectors": array(connectorOutput),
                         "document": type("string", nullable: true),
                         "template": type("string"),
                         "lanes": array(out(["name": type("string"), "x": type("number"), "width": type("number")], required: ["name", "x", "width"]))],
                        required: ["id", "title", "kind", "revision", "bounds", "items", "connectors"])
        ) { call in
            let note = try await canvas(call, .notesRead)
            let document = call.string("format") == "document" ? ResearchBoard.document(note) : nil
            let structure = describe(note)
            var summary = "\(quoted(note.title)): \(plural(note.blocks.count, "item")), \(plural(note.connections.count, "connector")), revision \(note.revision)."
            let counts = Dictionary(grouping: note.blocks, by: \.type.rawValue).map { "\($0.value.count) \($0.key)" }.sorted()
            if !counts.isEmpty { summary += " " + counts.joined(separator: ", ") + "." }
            var fields = structure
            fields["document"] = document.map(JSONValue.string) ?? .null
            return MCPResult(summary, fields, body: document)
        },
        MCPToolDefinition(
            name: "canvas_add", grant: .notesWrite, title: "Add to a canvas",
            description: "Add up to 200 items to a canvas or research board in one undoable step: text, sticky notes, shapes, frames, images, research cards, code and connectors. Give items a ref so later connectors and frame fields in the same call can point at them; leave out x and y to place items automatically (inside their frame, if any). Colours come from Lima's palette.",
            properties: ["id": string("The canvas note id."),
                         "items": .object(["type": .string("array"), "minItems": .number(1), "maxItems": .number(200),
                                           "description": .string("Items to add, in order: frames first, then what goes in them, then connectors. text is Markdown; sticky is a coloured note; shape is a rectangle, rounded, ellipse, diamond or pill with a label; frame is a titled area (other items join it with frame); image takes image_url (https) or image_data (base64 PNG, JPEG, GIF or WebP); card is a research card; connector is an arrow from one item to another."),
                                           "items": .object(["type": .string("object"), "required": .array([.string("type")]),
                                                             "properties": .object(canvasStyleProperties.merging(canvasGeometry) { $1 }.merging([
                                                                "type": string("What to add.", canvasTypes),
                                                                "ref": string("Your own name for this item, so later items in this call can refer to it.", maxLength: 80),
                                                                "text": string("The item's text: Markdown for text and sticky, a label for shape, the title for frame, code for code."),
                                                                "frame": string("A frame's id or ref: the item goes inside it."),
                                                                "image_url": string("For image: an https image address."),
                                                                "image_data": string("For image: base64 image bytes (up to 2 MB)."),
                                                                "alt": string("For image: what it shows."),
                                                                "card": cardSchema,
                                                                "from": string("For connector: the id or ref it starts from."),
                                                                "to": string("For connector: the id or ref it points to."),
                                                                "label": string("For connector: a short label.", maxLength: 80),
                                                                "dashed": .object(["type": .string("boolean")]),
                                                                "arrow": string("For connector: where arrowheads go.", CanvasConnection.Arrow.allCases.map(\.rawValue), default: "end"),
                                                             ]) { $1 })])])],
            required: ["id", "items"], hints: .change,
            output: out(["id": type("string"), "revision": type("integer"),
                         "created": array(out(["ref": type("string", nullable: true), "id": type("string"), "type": type("string"),
                                               "x": type("number"), "y": type("number"), "width": type("number"), "height": type("number")],
                                              required: ["id", "type"]))], required: ["id", "revision", "created"])
        ) { call in
            let note = try await canvas(call, .notesWrite)
            let items = call.arguments["items"]?.arrayValue ?? []
            guard note.blocks.count + items.count <= canvasLimit else {
                throw BridgeError(.badRequest, "A canvas holds at most \(canvasLimit) items; this one has \(note.blocks.count).")
            }
            let (edits, created) = try await addEdits(call, note: note, items: items)
            let updated = try await commit(call, note: note, edits: edits)
            let made = created.map { $0["type"]?.stringValue ?? "" }
            let counts = Dictionary(grouping: made, by: { $0 }).map { plural($0.value.count, $0.key) }.sorted().joined(separator: ", ")
            return MCPResult("Added \(counts) to \(quoted(note.title)), revision \(updated.revision). Check it with canvas_read.",
                             ["id": .string(note.id), "revision": .number(Double(updated.revision)), "created": .array(created)])
        },
        MCPToolDefinition(
            name: "canvas_update", grant: .notesWrite, title: "Change canvas items",
            description: "Change items or connectors on a canvas in one undoable step: text, position, size, colour, shape, text style, frame, or a research card. Only the fields you pass change. On a research board, a card the user edited keeps their version and shows yours as a suggestion.",
            properties: ["id": string("The canvas note id."),
                         "items": .object(["type": .string("array"), "minItems": .number(1), "maxItems": .number(200),
                                           "description": .string("The changes, one per item or connector id."),
                                           "items": .object(["type": .string("object"), "required": .array([.string("id")]),
                                                             "properties": .object(canvasStyleProperties.merging(canvasGeometry) { $1 }.merging([
                                                                "id": string("An item or connector id from canvas_read or canvas_add."),
                                                                "text": string("New text."), "frame": .object(["type": .array([.string("string"), .string("null")]), "description": .string("A frame id to put it in; null to take it out.")]),
                                                                "card": cardSchema, "label": string("Connector label.", maxLength: 80),
                                                                "dashed": .object(["type": .string("boolean")]),
                                                                "arrow": string("Connector arrowheads.", CanvasConnection.Arrow.allCases.map(\.rawValue)),
                                                             ]) { $1 })])])],
            required: ["id", "items"], hints: .changeAgain,
            output: out(["id": type("string"), "revision": type("integer"), "updated": type("integer"),
                         "proposed": .object(["type": .string("array"), "items": type("string"), "description": .string("Card ids whose change waits for the user's review.")])],
                        required: ["id", "revision", "updated"])
        ) { call in
            let original = try await canvas(call, .notesWrite)
            var note = original
            var edits: [NoteEdit] = []
            var proposed: [String] = []
            for item in call.arguments["items"]?.arrayValue ?? [] {
                // Each item's edits apply to the draft, so later ones see them.
                let before = edits.count
                defer { if let next = try? note.applying(Array(edits[before...])) { note = next } }
                let id = item["id"]?.stringValue ?? ""
                if let connection = note.connections.first(where: { $0.id == id }) {
                    var next = connection
                    if let label = item["label"] { next.label = label.stringValue.map { String($0.prefix(80)) } }
                    if let color = item["color"]?.stringValue { next.color = canvasColors.contains(color) ? color : nil }
                    if let dashed = item["dashed"]?.boolValue { next.dashed = dashed }
                    if let arrow = item["arrow"]?.stringValue { next.arrow = CanvasConnection.Arrow(rawValue: arrow) }
                    edits.append(.updateConnection(next))
                    continue
                }
                guard let block = note.blocks.first(where: { $0.id == id }) else {
                    throw BridgeError(.badRequest, "No item or connector with id \(id.prefix(80)) on this canvas. Call canvas_read for current ids.")
                }
                if let card = item["card"], block.type == .card {
                    let change = try card.decode(as: ResearchBoard.Card.self)
                    switch try ResearchBoard.update(card: id, in: note, with: change, author: author(call).label) {
                    case .applied(let more): edits += more
                    case .proposed(let more): edits += more; proposed.append(id)
                    }
                } else if let text = item["text"]?.stringValue {
                    edits.append(.updateBlockContent(id: id, content: String(text.prefix(20_000))))
                }
                let x = item["x"]?.doubleValue ?? block.x, y = item["y"]?.doubleValue ?? block.y
                let width = item["width"]?.doubleValue ?? block.width, height = item["height"]?.doubleValue ?? block.height
                if (x, y, width, height) != (block.x, block.y, block.width, block.height) {
                    edits.append(.moveBlock(id: id, x: snap(x), y: snap(y), width: snap(width), height: snap(height)))
                }
                let style = mergedStyle(block.style, item)
                if style != block.style { edits.append(.setBlockStyle(id: id, style: style)) }
                if let frame = item["frame"] {
                    let target = frame.stringValue
                    if let target, !note.blocks.contains(where: { $0.id == target && $0.type == .frame }) {
                        throw BridgeError(.badRequest, "No frame with id \(target.prefix(80)). Call canvas_read for frame ids.")
                    }
                    if target != block.groupID {
                        let current = (try? note.applying(Array(edits[before...]))) ?? note
                        edits += regroup(current, id: id, frame: target)
                    }
                }
            }
            let updated = try await commit(call, note: original, edits: edits)
            let count = Set((call.arguments["items"]?.arrayValue ?? []).compactMap { $0["id"]?.stringValue }).count
            var summary = "Changed \(plural(count, "item")) on \(quoted(note.title)), revision \(updated.revision)."
            if !proposed.isEmpty { summary += " The user edited \(plural(proposed.count, "card")), so your change waits for their review." }
            return MCPResult(summary, ["id": .string(note.id), "revision": .number(Double(updated.revision)), "updated": .number(Double(count)),
                                       "proposed": .array(proposed.map(JSONValue.string))])
        },
        MCPToolDefinition(
            name: "canvas_delete", grant: .notesWrite, title: "Delete canvas items",
            description: "Delete items or connectors from a canvas in one undoable step. Connectors attached to a deleted item go with it. Deleting a frame keeps what's in it unless with_contents is true.",
            properties: ["id": string("The canvas note id."), "ids": list("Item or connector ids from canvas_read.", maxItems: 500),
                         "with_contents": boolean("Also delete the items inside deleted frames.", default: false)],
            required: ["id", "ids"], hints: .remove,
            output: out(["id": type("string"), "revision": type("integer"), "deleted": type("integer")], required: ["id", "revision", "deleted"])
        ) { call in
            let note = try await canvas(call, .notesWrite)
            var ids = call.strings("ids")
            if call.bool("with_contents", false) {
                let frames = Set(ids.filter { id in note.blocks.contains { $0.id == id && $0.type == .frame } })
                ids += note.blocks.filter { $0.groupID.map(frames.contains) == true }.map(\.id)
            }
            var edits: [NoteEdit] = []
            var seen: Set<String> = []
            for id in ids where seen.insert(id).inserted {
                if note.connections.contains(where: { $0.id == id }) { edits.insert(.disconnect(id: id), at: 0) }
                else if note.blocks.contains(where: { $0.id == id }) {
                    // What sat in a deleted frame stays, out of the frame.
                    for inside in note.blocks where inside.groupID == id && !ids.contains(inside.id) { edits += regroup(note, id: inside.id, frame: nil) }
                    edits.append(.removeBlock(id: id))
                } else { throw BridgeError(.badRequest, "No item or connector with id \(id.prefix(80)) on this canvas. Call canvas_read for current ids.") }
            }
            let updated = try await commit(call, note: note, edits: edits)
            return MCPResult("Deleted \(plural(seen.count, "item")) from \(quoted(note.title)). The user can undo it.",
                             ["id": .string(note.id), "revision": .number(Double(updated.revision)), "deleted": .number(Double(seen.count))])
        },
        MCPToolDefinition(
            name: "canvas_arrange", grant: .notesWrite, title: "Arrange a canvas",
            description: "Lay items out in one undoable step. grid: rows and columns; row or column: in a line; flow: left to right along the connectors (for diagrams); research: research cards in columns by kind; tidy: snap to the grid and pull overlapping items apart. Pass ids to arrange only those, or frame to arrange what's in a frame (the frame grows to fit).",
            properties: ["id": string("The canvas note id."),
                         "layout": string("How to lay them out.", ["grid", "row", "column", "flow", "research", "tidy"], default: "grid"),
                         "ids": list("Only these items (default: everything not in a frame).", maxItems: 500),
                         "frame": string("Arrange the items in this frame."),
                         "columns": integer("Columns for grid.", minimum: 1, maximum: 20, default: 4),
                         "gap": integer("Space between items in pixels.", minimum: 0, maximum: 400, default: 32)],
            required: ["id"], hints: .changeAgain,
            output: out(["id": type("string"), "revision": type("integer"), "moved": type("integer")], required: ["id", "revision", "moved"])
        ) { call in
            let note = try await canvas(call, .notesWrite)
            let edits = try arrangeEdits(call, note: note)
            let updated = edits.isEmpty ? note : try await commit(call, note: note, edits: edits)
            return MCPResult(edits.isEmpty ? "Nothing needed to move." : "Moved \(plural(edits.count, "item")) on \(quoted(note.title)).",
                             ["id": .string(note.id), "revision": .number(Double(updated.revision)), "moved": .number(Double(edits.count))])
        },
        MCPToolDefinition(
            name: "canvas_order", grant: .notesWrite, title: "Restack canvas items",
            description: "Bring items to the front or send them to the back (z-order), in one undoable step. Frames normally sit behind what's in them.",
            properties: ["id": string("The canvas note id."), "ids": list("Item ids, in the order to stack them.", maxItems: 500),
                         "to": string("Where they go.", ["front", "back", "forward", "backward"])],
            required: ["id", "ids", "to"], hints: .changeAgain,
            output: out(["id": type("string"), "revision": type("integer")], required: ["id", "revision"])
        ) { call in
            let note = try await canvas(call, .notesWrite)
            let ids = call.strings("ids").filter { id in note.blocks.contains { $0.id == id } }
            guard !ids.isEmpty else { throw BridgeError(.badRequest, "None of those ids are items on this canvas. Call canvas_read for current ids.") }
            let top = note.blocks.map(\.z).max() ?? 0, bottom = note.blocks.map(\.z).min() ?? 0
            var edits: [NoteEdit] = []
            for (index, id) in ids.enumerated() {
                let z = note.blocks.first { $0.id == id }!.z
                let next = switch call.string("to") {
                case "front": top + 1 + index
                case "back": bottom - ids.count + index
                case "forward": z + 1
                default: z - 1
                }
                edits.append(.setBlockZ(id: id, z: next))
            }
            let updated = try await commit(call, note: note, edits: edits)
            return MCPResult("Restacked \(plural(ids.count, "item")).", ["id": .string(note.id), "revision": .number(Double(updated.revision))])
        },
    ]

    // MARK: Helpers

    static func author(_ call: MCPCall) -> EditAuthor { .agent("mcp:\(call.connection.id)") }

    static func snap(_ value: Double) -> Double { (value / 8).rounded() * 8 }

    /// A canvas the app may read or change.
    static func canvas(_ call: MCPCall, _ capability: MCPCapability) async throws -> Note {
        let (note, _) = try await requireNote(call, capability, id: call.string("id") ?? "")
        guard note.kind == .canvas else {
            throw BridgeError(.badRequest, "\(quoted(note.title)) is a text note, not a canvas. Use notes_get and notes_update, or create a canvas with canvas_create.")
        }
        return note
    }

    /// Applies `edits` as one transaction and records how to undo it.
    static func commit(_ call: MCPCall, note: Note, edits: [NoteEdit]) async throws -> Note {
        guard !edits.isEmpty else { return note }
        let inverse: [NoteEdit]
        do { inverse = try note.inverse(of: edits) } catch let error as NoteEditError { throw BridgeError(.badRequest, error.description) }
        let updated: Note
        do { updated = try await call.runtime.notes.apply(edits, to: note.id, author: author(call), baseRevision: note.revision) }
        catch let error as NoteEditError { throw BridgeError(.badRequest, error.description + ". Call canvas_read and try again.") }
        call.undo = .object(["kind": .string("canvas"), "id": .string(note.id), "revision": .number(Double(updated.revision)),
                             "inverse": (try? JSONValue.from(inverse)) ?? .array([])])
        return updated
    }

    static func describe(_ note: Note) -> [String: JSONValue] {
        let items: [JSONValue] = note.blocks.sorted { ($0.z, $0.y, $0.x) < ($1.z, $1.y, $1.x) }.map { block in
            var item: [String: JSONValue] = [
                "id": .string(block.id), "type": .string(block.type.rawValue), "x": .number(block.x), "y": .number(block.y),
                "width": .number(block.width), "height": .number(block.height), "z": .number(Double(block.z)),
                "text": .string(block.type == .card || block.type == .image ? "" : block.content),
                "color": block.style?.color.map(JSONValue.string) ?? .null, "shape": block.style?.shape.map { .string($0.rawValue) } ?? .null,
                "frame": block.groupID.map(JSONValue.string) ?? .null,
                "card": ResearchBoard.card(in: block).flatMap { try? JSONValue.from($0) } ?? .null,
            ]
            if block.type == .card, let card = ResearchBoard.card(in: block) { item["text"] = .string(card.title) }
            if block.type == .image { item["text"] = .string(block.style?.alt ?? "") }
            if let size = block.style?.fontSize { item["font_size"] = .number(size) }
            return .object(item)
        }
        let connectors: [JSONValue] = note.connections.map { connection in
            .object(["id": .string(connection.id), "from": .string(connection.from), "to": .string(connection.to),
                     "label": connection.label.map(JSONValue.string) ?? .null, "color": connection.color.map(JSONValue.string) ?? .null,
                     "dashed": .bool(connection.dashed == true), "arrow": .string((connection.arrow ?? .end).rawValue)])
        }
        let minX = note.blocks.map(\.x).min() ?? 0, minY = note.blocks.map(\.y).min() ?? 0
        let maxX = note.blocks.map { $0.x + $0.width }.max() ?? 0, maxY = note.blocks.map { $0.y + $0.height }.max() ?? 0
        var snapshot: [String: JSONValue] = ["id": .string(note.id), "title": .string(note.title), "kind": .string(ResearchBoard.isBoard(note) ? "research" : "canvas"),
                "revision": .number(Double(note.revision)),
                "bounds": .object(["x": .number(minX), "y": .number(minY), "width": .number(maxX - minX), "height": .number(maxY - minY)]),
                "items": .array(items), "connectors": .array(connectors)]
        // A research board's layout: its template and column headings, left to right.
        if ResearchBoard.isBoard(note) {
            let template = ResearchBoard.template(of: note)
            snapshot["template"] = .string(template.rawValue)
            snapshot["lanes"] = .array(template.lanes.enumerated().map { index, name in
                .object(["name": .string(name), "x": .number(ResearchBoard.lane(index).x), "width": .number(ResearchBoard.lane(index).width)])
            })
        }
        return snapshot
    }

    /// The style `item` asks for, on top of `current`.
    static func mergedStyle(_ current: CanvasStyle?, _ item: JSONValue, defaultColor: String? = nil) -> CanvasStyle? {
        var style = current ?? CanvasStyle()
        if let color = item["color"]?.stringValue { style.color = color } else if style.color == nil { style.color = defaultColor }
        if let shape = item["shape"]?.stringValue { style.shape = CanvasStyle.Shape(rawValue: shape) }
        if let size = item["font_size"]?.doubleValue { style.fontSize = size }
        if let align = item["align"]?.stringValue { style.align = CanvasStyle.Align(rawValue: align) }
        if let bold = item["bold"]?.boolValue { style.bold = bold }
        if let alt = item["alt"]?.stringValue { style.alt = alt }
        return style.sanitized
    }

    /// Moves a block into a frame (or out of one).
    static func regroup(_ note: Note, id: String, frame: String?) -> [NoteEdit] {
        [.setBlockGroup(id: id, group: frame)]
    }

    static func defaultSize(_ type: CanvasBlock.BlockType, text: String) -> (Double, Double) {
        switch type {
        case .sticky: return (200, 200)
        case .shape: return (200, 112)
        case .frame: return (640, 440)
        case .image: return (320, 240)
        case .code: return (360, 200)
        default:
            let lines = max(1, text.split(separator: "\n", omittingEmptySubsequences: false).count)
            return (min(480, max(200, Double(text.count) * 7.5 / Double(lines) + 32)), min(480, max(48, Double(lines) * 22 + 24)))
        }
    }

    /// Places items without coordinates: left to right, wrapping, below
    /// what's on the canvas (or inside their frame).
    struct Placer {
        var x: Double
        var y: Double
        var left: Double
        var right: Double
        var row: Double = 0

        /// The next free spot, stepping past anything in the way.
        mutating func place(width: Double, height: Double, gap: Double = 32, avoiding obstacles: [CanvasBlock] = []) -> (Double, Double) {
            for _ in 0..<500 {
                if x > left, x + width > right { x = left; y += row + gap; row = 0 }
                let (cx, cy) = (x, y)
                guard let blocker = obstacles.first(where: { cx < $0.x + $0.width + gap && $0.x < cx + width + gap && cy < $0.y + $0.height + gap && $0.y < cy + height + gap })
                else { break }
                x = blocker.x + blocker.width + gap
                row = max(row, blocker.y + blocker.height - y)
            }
            defer { x += width + gap; row = max(row, height) }
            return (x, y)
        }
    }

    static func addEdits(_ call: MCPCall, note: Note, items: [JSONValue]) async throws -> ([NoteEdit], [JSONValue]) {
        var draft = note
        var edits: [NoteEdit] = []
        var created: [JSONValue] = []
        var refs: [String: String] = [:]
        let bottom = note.blocks.filter { $0.groupID == nil }.map { $0.y + $0.height }.max().map { $0 + 64 } ?? 48
        var placer = Placer(x: 48, y: snap(bottom), left: 48, right: 48 + canvasWrap)
        var framePlacers: [String: Placer] = [:]
        var top = note.blocks.map(\.z).max() ?? 0
        var back = note.blocks.map(\.z).min() ?? 0
        let research = ResearchBoard.isBoard(note)
        func resolve(_ value: String?) -> String? {
            guard let value, !value.isEmpty else { return nil }
            return refs[value] ?? (draft.blocks.contains { $0.id == value } ? value : nil)
        }
        func record(_ more: [NoteEdit]) throws {
            draft = try draft.applying(more)
            edits += more
        }
        for (index, item) in items.enumerated() {
            guard let item = item.objectValue.map(JSONValue.object), let typeName = item["type"]?.stringValue,
                  canvasTypes.contains(typeName) else {
                throw BridgeError(.badRequest, "items[\(index)] needs a type: one of \(canvasTypes.joined(separator: ", ")).")
            }
            let ref = item["ref"]?.stringValue
            if typeName == "connector" {
                guard let from = resolve(item["from"]?.stringValue), let to = resolve(item["to"]?.stringValue) else {
                    throw BridgeError(.badRequest, "items[\(index)]: a connector's from and to must be ids on the canvas or refs of earlier items in this call.")
                }
                let color = item["color"]?.stringValue.flatMap { canvasColors.contains($0) ? $0 : nil }
                let connection = CanvasConnection(from: from, to: to, label: item["label"]?.stringValue.map { String($0.prefix(80)) }, color: color,
                                                  dashed: item["dashed"]?.boolValue, arrow: item["arrow"]?.stringValue.flatMap(CanvasConnection.Arrow.init))
                try record([.connect(connection)])
                if let ref { refs[ref] = connection.id }
                created.append(.object(["ref": ref.map(JSONValue.string) ?? .null, "id": .string(connection.id), "type": .string("connector")]))
                continue
            }
            let type = CanvasBlock.BlockType(rawValue: typeName)!
            let frame: String?
            if let wanted = item["frame"]?.stringValue {
                guard let found = resolve(wanted), draft.blocks.contains(where: { $0.id == found && $0.type == .frame }) else {
                    throw BridgeError(.badRequest, "items[\(index)]: frame must be the id or ref of a frame (add the frame earlier in items).")
                }
                frame = found
            } else { frame = nil }
            let text = String((item["text"]?.stringValue ?? "").prefix(20_000))
            var content = text
            var size = defaultSize(type, text: text)
            var cardEdits: [NoteEdit]?
            let id = UUID().uuidString
            switch type {
            case .image:
                let (attachment, width, height) = try await image(call, item, index: index)
                content = attachment
                let scale = min(1, 320 / max(1, width))
                size = (max(48, (width * scale).rounded()), max(48, (height * scale).rounded()))
            case .card:
                guard let value = item["card"] else { throw BridgeError(.badRequest, "items[\(index)]: a card item needs card with at least kind and title.") }
                let card: ResearchBoard.Card
                do { card = try value.decode(as: ResearchBoard.Card.self) } catch {
                    throw BridgeError(.badRequest, "items[\(index)].card needs kind (\(ResearchBoard.Kind.allCases.map(\.rawValue).joined(separator: ", "))) and title.")
                }
                cardEdits = ResearchBoard.add(card, to: draft, id: id, author: author(call).label)
                size = ResearchBoard.size(for: card.kind)
            default: break
            }
            if let width = item["width"]?.doubleValue { size.0 = width }
            if let height = item["height"]?.doubleValue { size.1 = height }
            size = (snap(max(24, min(4000, size.0))), snap(max(24, min(4000, size.1))))
            var position: (Double, Double)
            if let x = item["x"]?.doubleValue, let y = item["y"]?.doubleValue {
                position = (x, y)
            } else if let frame, let box = draft.blocks.first(where: { $0.id == frame }) {
                var inner = framePlacers[frame] ?? {
                    let below = draft.blocks.filter { $0.groupID == frame }.map { $0.y + $0.height }.max().map { $0 + 24 } ?? box.y + 56
                    return Placer(x: box.x + 24, y: below, left: box.x + 24, right: box.x + box.width - 24)
                }()
                position = inner.place(width: size.0, height: size.1, gap: 24, avoiding: draft.blocks.filter { $0.groupID == frame })
                framePlacers[frame] = inner
            } else if type == .card, research, let placed = cardEdits?.first, case .addBlock(let block) = placed {
                position = (block.x, block.y)
            } else {
                position = placer.place(width: size.0, height: size.1, gap: type == .frame ? 64 : 32, avoiding: draft.blocks.filter { $0.groupID == nil })
            }
            let defaultColor: String? = switch type { case .sticky: "yellow"; case .shape: "blue"; case .frame: "grey"; default: nil }
            let style = mergedStyle(nil, item, defaultColor: defaultColor)
            let z: Int
            if type == .frame { back -= 1; z = back } else { top += 1; z = top }
            var block = CanvasBlock(id: id, type: type, x: snap(position.0), y: snap(position.1), width: size.0, height: size.1, z: z,
                                    content: content, groupID: frame, style: style)
            if var more = cardEdits, case .addBlock(let made) = more.first {
                block.content = made.content
                more[0] = .addBlock(block)
                try record(more)
            } else {
                try record([.addBlock(block)])
            }
            // A frame grows to hold what's put in it.
            if let frame, let box = draft.blocks.first(where: { $0.id == frame }) {
                let width = max(box.width, block.x + block.width + 24 - box.x), height = max(box.height, block.y + block.height + 24 - box.y)
                if width != box.width || height != box.height { try record([.moveBlock(id: frame, x: box.x, y: box.y, width: width, height: height)]) }
            }
            if let ref { refs[ref] = id }
            created.append(.object(["ref": ref.map(JSONValue.string) ?? .null, "id": .string(id), "type": .string(typeName),
                                    "x": .number(block.x), "y": .number(block.y), "width": .number(block.width), "height": .number(block.height)]))
        }
        return (edits, created)
    }

    /// An image from an https address or base64 data, kept as an encrypted
    /// note attachment: its id and size in pixels.
    static func image(_ call: MCPCall, _ item: JSONValue, index: Int) async throws -> (String, Double, Double) {
        let raw: Data
        if let data = item["image_data"]?.stringValue {
            let base64 = data.range(of: ";base64,").map { String(data[$0.upperBound...]) } ?? data
            guard let decoded = Data(base64Encoded: base64, options: .ignoreUnknownCharacters), decoded.count <= 2_000_000 else {
                throw BridgeError(.badRequest, "items[\(index)].image_data must be base64 image bytes, at most 2 MB.")
            }
            raw = decoded
        } else if let address = item["image_url"]?.stringValue {
            let url = try webURL(address)
            guard url.scheme == "https" || url.host == "127.0.0.1" || url.host == "localhost" else {
                throw BridgeError(.badRequest, "items[\(index)].image_url must be an https address.")
            }
            raw = try await NoteImages.load(url.absoluteString, base: nil)
        } else {
            throw BridgeError(.badRequest, "items[\(index)]: an image needs image_url or image_data.")
        }
        guard let png = NoteImages.normalized(raw), let source = CGImageSourceCreateWithData(png as CFData, nil),
              let properties = CGImageSourceCopyPropertiesAtIndex(source, 0, nil) as? [CFString: Any] else {
            throw BridgeError(.badRequest, "items[\(index)] isn't an image Lima can read.")
        }
        let id = UUID().uuidString
        try await call.runtime.store.putAttachment(png, id: id)
        let width = (properties[kCGImagePropertyPixelWidth] as? NSNumber)?.doubleValue ?? 320
        let height = (properties[kCGImagePropertyPixelHeight] as? NSNumber)?.doubleValue ?? 240
        return (id, width, height)
    }

    static func arrangeEdits(_ call: MCPCall, note: Note) throws -> [NoteEdit] {
        let layout = call.string("layout") ?? "grid"
        if layout == "research" { return ResearchBoard.arrange(note) }
        if layout == "tidy" { return CanvasTools.cleanupLayout(note).edits }
        let gap = Double(call.int("gap", 32))
        var frame: CanvasBlock?
        var targets: [CanvasBlock]
        if let frameID = call.string("frame") {
            guard let found = note.blocks.first(where: { $0.id == frameID && $0.type == .frame }) else {
                throw BridgeError(.badRequest, "No frame with id \(frameID.prefix(80)). Call canvas_read for frame ids.")
            }
            frame = found
            targets = note.blocks.filter { $0.groupID == frameID }
        } else if !call.strings("ids").isEmpty {
            let ids = Set(call.strings("ids"))
            targets = note.blocks.filter { ids.contains($0.id) }
        } else {
            targets = note.blocks.filter { $0.groupID == nil }
        }
        guard !targets.isEmpty else { return [] }
        targets.sort { ($0.y, $0.x) < ($1.y, $1.x) }
        let originX = frame.map { $0.x + 24 } ?? targets.map(\.x).min()!
        let originY = frame.map { $0.y + 56 } ?? targets.map(\.y).min()!
        var spots: [String: (Double, Double)] = [:]
        switch layout {
        case "row":
            var x = originX
            for block in targets { spots[block.id] = (x, originY); x += block.width + gap }
        case "column":
            var y = originY
            for block in targets { spots[block.id] = (originX, y); y += block.height + gap }
        case "flow":
            let ids = Set(targets.map(\.id))
            var depth = Dictionary(uniqueKeysWithValues: targets.map { ($0.id, 0) })
            let edges = note.connections.filter { ids.contains($0.from) && ids.contains($0.to) && $0.from != $0.to }
            for _ in targets { for edge in edges where depth[edge.to]! <= depth[edge.from]! { depth[edge.to] = min(targets.count, depth[edge.from]! + 1) } }
            var x = originX
            for column in 0...(depth.values.max() ?? 0) {
                let blocks = targets.filter { depth[$0.id] == column }
                guard !blocks.isEmpty else { continue }
                var y = originY
                for block in blocks { spots[block.id] = (x, y); y += block.height + gap }
                x += (blocks.map(\.width).max() ?? 0) + gap * 2
            }
        default:
            let columns = max(1, min(call.int("columns", Int(Double(targets.count).squareRoot().rounded(.up))), targets.count))
            let cellWidth = targets.map(\.width).max()!
            // Columns as wide as the widest item; rows as tall as their tallest.
            var y = originY
            for start in stride(from: 0, to: targets.count, by: columns) {
                let chunk = Array(targets[start..<min(start + columns, targets.count)])
                for (column, block) in chunk.enumerated() { spots[block.id] = (originX + Double(column) * (cellWidth + gap), y) }
                y += (chunk.map(\.height).max() ?? 0) + gap
            }
        }
        var edits: [NoteEdit] = []
        // Frames carry what's in them.
        for block in targets {
            guard let spot = spots[block.id] else { continue }
            let (dx, dy) = (snap(spot.0) - block.x, snap(spot.1) - block.y)
            guard dx != 0 || dy != 0 else { continue }
            edits.append(.moveBlock(id: block.id, x: block.x + dx, y: block.y + dy, width: block.width, height: block.height))
            if block.type == .frame {
                for inside in note.blocks where inside.groupID == block.id {
                    edits.append(.moveBlock(id: inside.id, x: inside.x + dx, y: inside.y + dy, width: inside.width, height: inside.height))
                }
            }
        }
        if let frame {
            let moved = targets.map { block -> (Double, Double) in
                let spot = spots[block.id].map { (snap($0.0), snap($0.1)) } ?? (block.x, block.y)
                return (spot.0 + block.width, spot.1 + block.height)
            }
            let width = max(frame.width, (moved.map(\.0).max() ?? 0) + 24 - frame.x), height = max(frame.height, (moved.map(\.1).max() ?? 0) + 24 - frame.y)
            if width != frame.width || height != frame.height { edits.append(.moveBlock(id: frame.id, x: frame.x, y: frame.y, width: width, height: height)) }
        }
        return edits
    }
}
