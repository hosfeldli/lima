import Foundation
import LimaNotes
import LimaProtocol
import LimaStorage

/// The fields needed for a plain Markdown export of a saved conversation.
private struct ArchivedConversation: Decodable {
    let id: String
    let title: String
    let createdAt: Double
    let workspaceID: String?
    let workingDirectory: String?
    let messages: [Message]

    struct Message: Decodable {
        let role: String
        let text: String
        let createdAt: Double
        let attachments: [Attachment]?
        let steps: [Step]?
    }

    struct Attachment: Decodable {
        let name: String
        let path: String
    }

    struct Step: Decodable {
        let images: [String]?
    }
}

enum LegacyConversationExport {
    static let collection = "conversations"

    static func write(store: EncryptedStore, data: URL, to root: URL) async throws -> Int {
        let fm = FileManager.default
        guard !fm.fileExists(atPath: root.path) else { throw BridgeError(.badRequest, "Choose a new folder for the export.") }
        let read = try await store.allReadable(ArchivedConversation.self, collection: collection)
        let records = read.values.sorted { ($0.createdAt, $0.id) < ($1.createdAt, $1.id) }
        let staging = root.deletingLastPathComponent().appendingPathComponent(".lima-export-" + UUID().uuidString, isDirectory: true)
        try fm.createDirectory(at: staging, withIntermediateDirectories: false, attributes: [.posixPermissions: 0o700])
        defer { try? fm.removeItem(at: staging) }
        for (index, record) in records.enumerated() {
            try write(record, index: index + 1, in: staging, mediaRoot: data.appendingPathComponent("chat-media"))
        }
        // A conversation saved in a shape this export doesn't know is kept
        // as its JSON, so nothing is left behind.
        let raw = read.unreadable.compactMap(\.json)
        for (offset, json) in raw.enumerated() {
            try json.write(to: staging.appendingPathComponent("Conversation \(records.count + offset + 1).json"), options: .withoutOverwriting)
        }
        try fm.moveItem(at: staging, to: root)
        return records.count + raw.count
    }

    private static func write(_ record: ArchivedConversation, index: Int, in output: URL, mediaRoot: URL) throws {
        let media = UUID(uuidString: record.id).map { _ in mediaRoot.appendingPathComponent(record.id) }
        let files = if let workingDirectory = record.workingDirectory, record.workspaceID != nil, !workingDirectory.isEmpty {
            URL(fileURLWithPath: workingDirectory).resolvingSymlinksInPath().appendingPathComponent(".lima-attachments")
        } else { media?.appendingPathComponent("attachments") }
        var lines = ["# " + record.title, ""]
        var sequence = 0
        for message in record.messages {
            let name = message.role == "user" ? "You" : "Assistant"
            let time = Date(timeIntervalSince1970: message.createdAt / 1000).ISO8601Format()
            lines += ["## " + name, "", time, "", message.text, ""]
            for attachment in message.attachments ?? [] {
                sequence += 1
                let source = URL(fileURLWithPath: attachment.path)
                let label = attachment.name.replacingOccurrences(of: #"[\\\[\]\r\n]"#, with: "-", options: .regularExpression)
                if let link = try copy(source, inside: files, maxBytes: 50 * 1024 * 1024, to: output,
                                       relative: "Attachments/\(index)-\(sequence)") {
                    lines.append("- [\(label)](\(MarkdownLink.target(link)))")
                } else {
                    lines.append("- \(label) (attachment unavailable)")
                }
            }
            var seen = Set<String>()
            for id in (message.steps ?? []).flatMap({ $0.images ?? [] }) {
                guard let media, seen.insert(id).inserted,
                      id.range(of: #"^[0-9a-fA-F-]{36}\.(png|jpg|gif|webp)$"#, options: .regularExpression) != nil else { continue }
                sequence += 1
                if let link = try copy(media.appendingPathComponent(id), inside: media, maxBytes: 12_000_000, to: output,
                                       relative: "Attachments/\(index)-\(sequence)") {
                    lines.append("![Saved image](\(MarkdownLink.target(link)))")
                }
            }
            lines.append("")
        }
        try Data(lines.joined(separator: "\n").utf8).write(to: output.appendingPathComponent("Conversation \(index).md"),
                                                             options: .withoutOverwriting)
    }

    private static func copy(_ input: URL, inside directory: URL?, maxBytes: Int, to output: URL, relative: String) throws -> String? {
        guard let directory, directory.resolvingSymlinksInPath().path == directory.path else { return nil }
        let source = input.resolvingSymlinksInPath()
        guard source.path.hasPrefix(directory.path + "/"), !source.lastPathComponent.hasPrefix("."),
              let properties = try? source.resourceValues(forKeys: [.isRegularFileKey, .fileSizeKey]),
              properties.isRegularFile == true, let size = properties.fileSize, size <= maxBytes else { return nil }
        let folder = output.appendingPathComponent(relative, isDirectory: true)
        try FileManager.default.createDirectory(at: folder, withIntermediateDirectories: true, attributes: [.posixPermissions: 0o700])
        let filename = source.lastPathComponent
        try FileManager.default.copyItem(at: source, to: folder.appendingPathComponent(filename))
        let escaped = filename.addingPercentEncoding(withAllowedCharacters: .alphanumerics) ?? ""
        return relative + "/" + escaped
    }
}
