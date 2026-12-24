import Foundation

/// Lima's own JavaScript modules, copied unchanged from the Mac's
/// browser/overlay/lima/ui by phone/scripts/shared_js.sh at build time.
enum SharedModules {
    static var folder: URL? {
        Bundle.main.resourceURL?.appendingPathComponent("LimaShared", isDirectory: true)
    }

    static func source(_ name: String) -> String? {
        guard let url = folder?.appendingPathComponent(name) else { return nil }
        return try? String(contentsOf: url, encoding: .utf8)
    }

    static var names: [String] {
        guard let folder else { return [] }
        return ((try? FileManager.default.contentsOfDirectory(atPath: folder.path)) ?? []).sorted()
    }
}
