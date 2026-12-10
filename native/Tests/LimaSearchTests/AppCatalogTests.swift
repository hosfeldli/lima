import Foundation
import Testing
@testable import LimaSearch

@Test func onlyAppsInsideTheAppFoldersCanBeOpened() throws {
    let root = URL(fileURLWithPath: NSTemporaryDirectory()).appendingPathComponent("apps-\(UUID().uuidString)")
    defer { try? FileManager.default.removeItem(at: root) }
    let apps = root.appendingPathComponent("Applications")
    let elsewhere = root.appendingPathComponent("Downloads")
    for folder in [apps, elsewhere] {
        try FileManager.default.createDirectory(at: folder.appendingPathComponent("Tool.app/Contents"), withIntermediateDirectories: true)
        FileManager.default.createFile(atPath: folder.appendingPathComponent("Tool.app/Contents/Info.plist").path, contents: Data())
    }
    let roots = [apps.path]
    #expect(AppCatalog.isListed(apps.appendingPathComponent("Tool.app").path, roots: roots))
    #expect(!AppCatalog.isListed(elsewhere.appendingPathComponent("Tool.app").path, roots: roots))
    #expect(!AppCatalog.isListed(apps.path + "/../Downloads/Tool.app", roots: roots))
    #expect(!AppCatalog.isListed(apps.appendingPathComponent("Missing.app").path, roots: roots))
    #expect(!AppCatalog.isListed("Tool.app", roots: roots))
    #expect(!AppCatalog.isListed(apps.appendingPathComponent("Tool.app/Contents").path, roots: roots))
    #expect(AppCatalog.isListed("/System/Applications/Calculator.app"))
}
