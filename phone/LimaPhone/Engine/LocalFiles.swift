import Foundation

/// Where the phone keeps your things: Application Support/Lima, every file written
/// atomically with complete file protection, so it can't be read while the phone
/// is locked. Nothing here is backed up to a server or sent anywhere.
enum LocalFiles {
    /// The app's own folder. Tests pass a temporary folder to the stores instead.
    static var root: URL {
        let base = FileManager.default.urls(for: .applicationSupportDirectory, in: .userDomainMask)[0]
        return base.appendingPathComponent("Lima", isDirectory: true)
    }

    /// A folder under `root`, made if it isn't there.
    @discardableResult
    static func folder(_ url: URL) throws -> URL {
        try FileManager.default.createDirectory(at: url, withIntermediateDirectories: true,
                                                attributes: [.protectionKey: FileProtectionType.complete])
        return url
    }

    static func write(_ data: Data, to url: URL) throws {
        try folder(url.deletingLastPathComponent())
        try data.write(to: url, options: [.atomic, .completeFileProtection])
    }

    static func write(_ value: JSON, to url: URL) throws { try write(value.data, to: url) }

    static func read(_ url: URL) -> JSON? {
        guard let data = try? Data(contentsOf: url) else { return nil }
        return try? JSON.parse(data)
    }

    /// The JSON files in a folder.
    static func files(in folder: URL) -> [URL] {
        ((try? FileManager.default.contentsOfDirectory(at: folder, includingPropertiesForKeys: nil)) ?? [])
            .filter { $0.pathExtension == "json" }
    }

    static func remove(_ url: URL) {
        try? FileManager.default.removeItem(at: url)
    }

    /// Milliseconds since 1970, as Lima's records keep time.
    static func now() -> Double { (Date().timeIntervalSince1970 * 1000).rounded() }

    /// An id is safe as a file name: letters, digits, "-" and "_", as the Mac's stores check.
    static func safeID(_ id: String) -> Bool {
        (1...80).contains(id.utf8.count) && id.unicodeScalars.allSatisfy {
            CharacterSet.alphanumerics.contains($0) || $0 == "-" || $0 == "_"
        }
    }
}
