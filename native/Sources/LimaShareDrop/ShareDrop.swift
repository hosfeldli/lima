import CryptoKit
import Foundation

// "Save to Lima" from other apps' Share menus. The share extension
// (native/Extensions/LimaShare, sandboxed) can't reach Lima's runtime, so it
// seals each shared item to Lima's public key and leaves it in a folder its
// sandbox may write to. Lima's runtime opens the drops into the Notebook's
// Inbox when it starts, and while it runs it notices new ones (no polling,
// nothing running while Lima is closed). This module imports nothing of
// Lima's so the extension's build can compile it on its own.

/// One thing you shared.
public struct ShareDrop: Codable, Equatable, Sendable {
    public enum Kind: String, Codable, Sendable { case url, text, file }
    public var kind: Kind
    public var title: String?
    public var url: String?
    public var text: String?
    public var fileName: String?
    /// The file's type, as a uniform type identifier.
    public var fileType: String?
    public var data: Data?
    /// The app it came from, when macOS says.
    public var source: String?
    public var createdAt: Double

    public init(kind: Kind, title: String? = nil, url: String? = nil, text: String? = nil, fileName: String? = nil,
                fileType: String? = nil, data: Data? = nil, source: String? = nil, createdAt: Double = Date().timeIntervalSince1970 * 1000) {
        self.kind = kind
        self.title = title
        self.url = url
        self.text = text
        self.fileName = fileName
        self.fileType = fileType
        self.data = data
        self.source = source
        self.createdAt = createdAt
    }
}

public enum ShareDropError: Error, Equatable, CustomStringConvertible {
    case noKey, tooLarge, unreadable

    public var description: String {
        switch self {
        case .noKey: "Open Lima once, then share again."
        case .tooLarge: "That's larger than 25 MB."
        case .unreadable: "Lima couldn't read that shared item."
        }
    }
}

/// The folder drops wait in, and how they're sealed.
public enum ShareDropFolder {
    public static let maxBytes = 25_000_000
    public static let publicKeyName = "key.pub"
    public static let fileExtension = "limadrop"
    static let info = Data("lima-share-drop-v1".utf8)

    /// `~/Library/Application Support/Lima Browser/Shared Items`. From the
    /// user's real home folder, also inside the extension's sandbox (whose
    /// home is its container); the extension's entitlements allow exactly
    /// this folder.
    public static var defaultDirectory: URL {
        var home = FileManager.default.homeDirectoryForCurrentUser.path
        if let entry = getpwuid(getuid()), let directory = entry.pointee.pw_dir { home = String(cString: directory) }
        return URL(fileURLWithPath: home).appendingPathComponent("Library/Application Support/Lima Browser/Shared Items", isDirectory: true)
    }

    /// The sealed form: `{"v":1,"enc":…,"ct":…}` (HPKE, X25519 + ChaCha20-Poly1305).
    struct Sealed: Codable {
        var v: Int
        var enc: Data
        var ct: Data
    }

    public static func seal(_ drop: ShareDrop, to publicKey: Curve25519.KeyAgreement.PublicKey) throws -> Data {
        let plain = try JSONEncoder().encode(drop)
        guard plain.count <= maxBytes * 4 / 3 + 1_000_000 else { throw ShareDropError.tooLarge }
        var sender = try HPKE.Sender(recipientKey: publicKey, ciphersuite: .Curve25519_SHA256_ChachaPoly, info: info)
        let ciphertext = try sender.seal(plain)
        return try JSONEncoder().encode(Sealed(v: 1, enc: sender.encapsulatedKey, ct: ciphertext))
    }

    public static func open(_ sealed: Data, with privateKey: Curve25519.KeyAgreement.PrivateKey) throws -> ShareDrop {
        guard let box = try? JSONDecoder().decode(Sealed.self, from: sealed), box.v == 1 else { throw ShareDropError.unreadable }
        do {
            var recipient = try HPKE.Recipient(privateKey: privateKey, ciphersuite: .Curve25519_SHA256_ChachaPoly, info: info, encapsulatedKey: box.enc)
            return try JSONDecoder().decode(ShareDrop.self, from: try recipient.open(box.ct))
        } catch {
            throw ShareDropError.unreadable
        }
    }

    /// The extension's side: seals `drop` to the key Lima left in
    /// `directory` and writes it there in one step.
    @discardableResult
    public static func write(_ drop: ShareDrop, to directory: URL = defaultDirectory) throws -> URL {
        if let data = drop.data, data.count > maxBytes { throw ShareDropError.tooLarge }
        guard let raw = try? Data(contentsOf: directory.appendingPathComponent(publicKeyName)),
              let key = try? Curve25519.KeyAgreement.PublicKey(rawRepresentation: raw) else { throw ShareDropError.noKey }
        let sealed = try seal(drop, to: key)
        let name = String(format: "%013.0f-", drop.createdAt) + UUID().uuidString + "." + fileExtension
        let destination = directory.appendingPathComponent(name)
        // Written beside it under a hidden name, then renamed, so Lima never
        // reads half a drop.
        let partial = directory.appendingPathComponent("." + name + ".partial")
        guard FileManager.default.createFile(atPath: partial.path, contents: sealed, attributes: [.posixPermissions: 0o600]) else {
            throw ShareDropError.unreadable
        }
        try FileManager.default.moveItem(at: partial, to: destination)
        return destination
    }

    /// Drops waiting in `directory`, oldest first.
    public static func pending(in directory: URL) -> [URL] {
        let names = (try? FileManager.default.contentsOfDirectory(atPath: directory.path)) ?? []
        return names.filter { !$0.hasPrefix(".") && $0.hasSuffix("." + fileExtension) }.sorted()
            .map { directory.appendingPathComponent($0) }
    }
}
