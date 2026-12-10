import CryptoKit
import Foundation
import LimaNotes
import LimaProtocol
import LimaShareDrop
import LimaStorage
import PDFKit
import UniformTypeIdentifiers

/// "Save to Lima" from other apps' Share menus, the runtime's side. The
/// share extension seals what you shared to this runtime's key
/// (`LimaShareDrop`) and leaves it in the Shared Items folder; this opens
/// each drop into a note in the Notebook's Inbox and deletes the drop. It
/// runs when the runtime starts and when a drop arrives while it runs (a
/// folder watch, not polling).
actor ShareInbox {
    static let keyID = "share.key"
    nonisolated let directory: URL
    private var key: Curve25519.KeyAgreement.PrivateKey?
    private var watch: DispatchSourceFileSystemObject?
    private var importing = false
    private var again = false

    init(directory: URL) {
        self.directory = directory
    }

    /// Beside the runtime's data (`Lima Browser/Shared Items`), or inside a
    /// test's own data folder.
    static func defaultDirectory(_ paths: RuntimePaths) -> URL {
        if paths.data.standardizedFileURL == RuntimePaths.resolve(environment: [:]).data.standardizedFileURL {
            return ShareDropFolder.defaultDirectory
        }
        return paths.data.appendingPathComponent("Shared Items", isDirectory: true)
    }

    /// Makes the folder and this Mac's share key, and leaves the public half
    /// where the extension reads it. The private half stays in Lima's
    /// encrypted store.
    func prepare(_ store: EncryptedStore) async throws {
        try FileManager.default.createDirectory(at: directory, withIntermediateDirectories: true, attributes: [.posixPermissions: 0o700])
        chmod(directory.path, 0o700)
        let privateKey: Curve25519.KeyAgreement.PrivateKey
        if let saved = try await store.get(Data.self, collection: "settings", id: Self.keyID),
           let existing = try? Curve25519.KeyAgreement.PrivateKey(rawRepresentation: saved) {
            privateKey = existing
        } else {
            privateKey = Curve25519.KeyAgreement.PrivateKey()
            try await store.put(privateKey.rawRepresentation, collection: "settings", id: Self.keyID)
        }
        key = privateKey
        let file = directory.appendingPathComponent(ShareDropFolder.publicKeyName)
        let raw = privateKey.publicKey.rawRepresentation
        if (try? Data(contentsOf: file)) != raw { try raw.write(to: file, options: [.atomic]) }
    }

    /// Opens every waiting drop into a note. Returns the notes made.
    @discardableResult
    func importPending(into runtime: Runtime) async -> [Note] {
        guard let key else { return [] }
        if importing { again = true; return [] }
        importing = true
        defer { importing = false }
        var made: [Note] = []
        repeat {
            again = false
            for file in ShareDropFolder.pending(in: directory) {
                // A drop that's too large, damaged or sealed to an earlier key
                // can't be opened by anyone; it goes. One that failed to save
                // stays for next time.
                guard let sealed = try? Data(contentsOf: file), sealed.count <= ShareDropFolder.maxBytes * 2,
                      let drop = try? ShareDropFolder.open(sealed, with: key) else {
                    try? FileManager.default.removeItem(at: file)
                    continue
                }
                do {
                    if let note = try await Self.note(for: drop, runtime: runtime) { made.append(note) }
                    try? FileManager.default.removeItem(at: file)
                } catch {
                    continue
                }
            }
        } while again
        if !made.isEmpty {
            runtime.broadcast("share.imported", .object(["count": .number(Double(made.count)),
                                                         "ids": .array(made.map { .string($0.id) })]))
        }
        return made
    }

    /// Notices drops arriving while the runtime runs.
    func startWatching(_ runtime: Runtime) {
        guard watch == nil else { return }
        let descriptor = Darwin.open(directory.path, O_EVTONLY)
        guard descriptor >= 0 else { return }
        let source = DispatchSource.makeFileSystemObjectSource(fileDescriptor: descriptor, eventMask: [.write, .rename], queue: .global(qos: .utility))
        source.setEventHandler { [weak runtime, weak self] in
            guard let runtime, let self else { return }
            Task { await self.importPending(into: runtime) }
        }
        source.setCancelHandler { close(descriptor) }
        source.resume()
        watch = source
    }

    /// The note one drop becomes.
    static func note(for drop: ShareDrop, runtime: Runtime) async throws -> Note? {
        func clean(_ text: String?, _ limit: Int) -> String {
            String((text ?? "").trimmingCharacters(in: .whitespacesAndNewlines).prefix(limit))
        }
        let from = clean(drop.source, 80)
        var title = clean(drop.title, 120)
        var body: String
        switch drop.kind {
        case .url:
            guard let address = URL(string: clean(drop.url, 4000)), let scheme = address.scheme?.lowercased(),
                  ["http", "https"].contains(scheme) else { return nil }
            if title.isEmpty { title = address.host ?? address.absoluteString }
            // Any local process can drop here: the address is percent-encoded
            // so it can't close the link and add Markdown of its own.
            body = MarkdownLink.link(title, address.absoluteString)
            let quote = clean(drop.text, 20_000)
            if !quote.isEmpty, quote != address.absoluteString, quote != title {
                body += "\n\n" + quote.split(separator: "\n", omittingEmptySubsequences: false).map { "> " + $0 }.joined(separator: "\n")
            }
        case .text:
            body = clean(drop.text, 200_000)
            guard !body.isEmpty else { return nil }
        case .file:
            guard let data = drop.data, data.count <= ShareDropFolder.maxBytes else { return nil }
            let name = clean(drop.fileName, 200).isEmpty ? "Shared file" : clean(drop.fileName, 200)
            if title.isEmpty { title = (name as NSString).deletingPathExtension }
            let type = drop.fileType.flatMap(UTType.init) ?? UTType(filenameExtension: (name as NSString).pathExtension) ?? .data
            if type.conforms(to: .image) {
                guard let png = await NoteImages.normalized(data) else { return nil }
                let id = UUID().uuidString
                try await runtime.store.putAttachment(png, id: id)
                let alt = name.replacingOccurrences(of: "]", with: "").replacingOccurrences(of: "|", with: "").prefix(200)
                body = "![\(alt)](lima-attachment:\(id))"
            } else if type.conforms(to: .pdf) {
                // PDFKit reads the file in the isolated helper.
                guard let read = try? await Isolated.run("pdf.text", data: data), let whole = read["text"]?.stringValue else { return nil }
                let text = String(whole.prefix(200_000)).trimmingCharacters(in: .whitespacesAndNewlines)
                body = text.isEmpty ? "*\(name) has no text Lima can read.*" : text
            } else if type.conforms(to: .text), let text = String(data: data, encoding: .utf8) {
                body = String(text.prefix(200_000))
            } else {
                return nil
            }
        }
        if !from.isEmpty { body += "\n\n*Shared from \(from)*" }
        return try await runtime.notes.create(title: title, kind: .classic, markdown: body)
    }
}

extension Runtime {
    func registerShareInbox() {
        let inbox = shareInbox
        Task { [weak self, store] in
            do { try await inbox.prepare(store) } catch { return }
            guard let self else { return }
            await inbox.importPending(into: self)
            await inbox.startWatching(self)
        }
    }
}
