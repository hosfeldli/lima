import Foundation

/// Structured canvas operations for AI and users (spec v1 §6.3). Each
/// returns edits for preview; nothing is applied until the caller commits
/// them through NotesService.apply, which makes them undoable.
public enum CanvasTools {
    public static let grid: Double = 8
    public static let gap: Double = 24

    public struct CleanupReport: Codable, Equatable, Sendable {
        public var overlaps: [[String]]
        public var duplicates: [[String]]
        public var disconnected: [String]
        public var misaligned: [String]
        public var edits: [NoteEdit]
    }

    /// Detects overlaps, duplicates, off-grid blocks and disconnected flow
    /// nodes, and proposes moves that snap to the grid and resolve overlaps
    /// by pushing blocks down in reading order.
    public static func cleanupLayout(_ note: Note) -> CleanupReport {
        var overlaps: [[String]] = []
        for (i, a) in note.blocks.enumerated() {
            for b in note.blocks[(i + 1)...] where a.overlaps(b) { overlaps.append([a.id, b.id]) }
        }

        var seen: [String: String] = [:]
        var duplicates: [[String]] = []
        for block in note.blocks {
            let key = "\(block.type.rawValue):\(block.content.trimmingCharacters(in: .whitespacesAndNewlines).lowercased())"
            guard !block.content.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty else { continue }
            if let first = seen[key] { duplicates.append([first, block.id]) } else { seen[key] = block.id }
        }

        let connected = Set(note.connections.flatMap { [$0.from, $0.to] })
        let hasFlow = !note.connections.isEmpty
        let disconnected = hasFlow ? note.blocks.filter { $0.type == .flow && !connected.contains($0.id) }.map(\.id) : []

        let misaligned = note.blocks.filter { snap($0.x) != $0.x || snap($0.y) != $0.y }.map(\.id)

        // Proposed layout: snap, then sweep in reading order pushing down.
        var placed: [CanvasBlock] = []
        var edits: [NoteEdit] = []
        for block in note.blocks.sorted(by: { ($0.y, $0.x) < ($1.y, $1.x) }) {
            var candidate = block
            candidate.x = snap(block.x)
            candidate.y = snap(block.y)
            while let blocker = placed.first(where: { $0.overlaps(candidate) }) {
                candidate.y = snap(blocker.y + blocker.height + gap)
            }
            placed.append(candidate)
            if candidate.x != block.x || candidate.y != block.y {
                edits.append(.moveBlock(id: block.id, x: candidate.x, y: candidate.y, width: block.width, height: block.height))
            }
        }
        return CleanupReport(overlaps: overlaps, duplicates: duplicates, disconnected: disconnected, misaligned: misaligned, edits: edits)
    }

    /// Builds a flow diagram from lines like `A -> B -> C` or `A -> B: label`.
    /// Nodes are laid out left-to-right by depth, starting below existing content.
    public static func generateDiagram(_ spec: String, below note: Note) -> [NoteEdit] {
        var order: [String] = []
        var edges: [(String, String, String?)] = []
        for rawLine in spec.split(whereSeparator: \.isNewline) {
            var line = String(rawLine)
            var label: String?
            if let colon = line.lastIndex(of: ":"), line[..<colon].contains("->") {
                label = line[line.index(after: colon)...].trimmingCharacters(in: .whitespaces)
                line = String(line[..<colon])
            }
            let nodes = line.components(separatedBy: "->").map { $0.trimmingCharacters(in: .whitespaces) }.filter { !$0.isEmpty }
            for node in nodes where !order.contains(node) { order.append(node) }
            for (a, b) in zip(nodes, nodes.dropFirst()) { edges.append((a, b, label)) }
        }
        guard !order.isEmpty else { return [] }

        var depth: [String: Int] = Dictionary(uniqueKeysWithValues: order.map { ($0, 0) })
        for _ in order { for (a, b, _) in edges where depth[b]! <= depth[a]! && a != b { depth[b] = depth[a]! + 1 } }
        let maxDepth = depth.values.max() ?? 0
        if maxDepth >= order.count { depth = Dictionary(uniqueKeysWithValues: order.enumerated().map { ($1, $0) }) } // cycle fallback

        let top = snap((note.blocks.map { $0.y + $0.height }.max() ?? 0) + (note.blocks.isEmpty ? 0 : gap * 2))
        var rowsUsed: [Int: Int] = [:]
        var ids: [String: String] = [:]
        var edits: [NoteEdit] = []
        for node in order {
            let column = depth[node]!
            let row = rowsUsed[column, default: 0]
            rowsUsed[column] = row + 1
            let block = CanvasBlock(type: .flow, x: Double(column) * (200 + gap * 2), y: top + Double(row) * (72 + gap), width: 200, height: 72, content: node)
            ids[node] = block.id
            edits.append(.addBlock(block))
        }
        for (a, b, label) in edges { edits.append(.connect(CanvasConnection(from: ids[a]!, to: ids[b]!, label: label))) }
        return edits
    }

    static func snap(_ value: Double) -> Double { (value / grid).rounded() * grid }

    public struct ArrangeError: Error, CustomStringConvertible, Sendable {
        public let description: String
    }

    /// The layouts a canvas can be put in, by a person (the canvas's Arrange
    /// menu) or an app (canvas_arrange): the same edits either way. grid,
    /// row, column, flow (along the connectors), research (cards in their
    /// columns) or tidy (snap and pull overlaps apart). `ids` limits it to
    /// those items; `frame` arranges what's in a frame and grows it to fit.
    public static let layouts = ["grid", "row", "column", "flow", "research", "tidy"]

    public static func arrange(_ note: Note, layout: String = "grid", ids: [String] = [], frame frameID: String? = nil,
                               columns: Int? = nil, gap: Double = 32) throws -> [NoteEdit] {
        if layout == "research" { return ResearchBoard.arrange(note) }
        if layout == "tidy" { return cleanupLayout(note).edits }
        var frame: CanvasBlock?
        var targets: [CanvasBlock]
        if let frameID {
            guard let found = note.blocks.first(where: { $0.id == frameID && $0.type == .frame }) else {
                throw ArrangeError(description: "No frame with id \(frameID.prefix(80)). Call canvas_read for frame ids.")
            }
            frame = found
            targets = note.blocks.filter { $0.groupID == frameID }
        } else if !ids.isEmpty {
            let wanted = Set(ids)
            targets = note.blocks.filter { wanted.contains($0.id) }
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
            let inside = Set(targets.map(\.id))
            var depth = Dictionary(uniqueKeysWithValues: targets.map { ($0.id, 0) })
            let edges = note.connections.filter { inside.contains($0.from) && inside.contains($0.to) && $0.from != $0.to }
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
            let columns = max(1, min(columns ?? Int(Double(targets.count).squareRoot().rounded(.up)), targets.count))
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

    /// Restacking, by a person (Bring to Front and the rest) or an app
    /// (canvas_order): front, back, forward or backward, in `ids` order.
    public static func restack(_ note: Note, ids: [String], to: String) -> [NoteEdit] {
        let ids = ids.filter { id in note.blocks.contains { $0.id == id } }
        let top = note.blocks.map(\.z).max() ?? 0, bottom = note.blocks.map(\.z).min() ?? 0
        return ids.enumerated().map { index, id in
            let z = note.blocks.first { $0.id == id }!.z
            let next = switch to {
            case "front": top + 1 + index
            case "back": bottom - ids.count + index
            case "forward": z + 1
            default: z - 1
            }
            return .setBlockZ(id: id, z: next)
        }
    }
}
