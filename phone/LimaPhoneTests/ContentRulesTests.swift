import Foundation
import Testing
import WebKit
@testable import Lima

/// The lists phone/scripts/content_rules.py put in the app compile in WebKit
/// itself (one bad url-filter would make a whole list fail).
@MainActor
struct ContentRulesTests {
    @Test func bundledListsCompileUnderWebKitsLimit() async throws {
        let manifest = try #require(ContentBlocker.manifest)
        #expect(!manifest.lists.isEmpty)
        let folder = FileManager.default.temporaryDirectory.appendingPathComponent(UUID().uuidString)
        try FileManager.default.createDirectory(at: folder, withIntermediateDirectories: true)
        defer { try? FileManager.default.removeItem(at: folder) }
        let store = try #require(WKContentRuleListStore(url: folder))
        for entry in manifest.lists {
            #expect(entry.rules <= 150_000)
            let json = try String(contentsOf: ContentBlocker.folder!.appendingPathComponent(entry.file), encoding: .utf8)
            let list = try await store.compileContentRuleList(forIdentifier: entry.id, encodedContentRuleList: json)
            #expect(list != nil, "\(entry.id) didn't compile")
        }
    }
}
