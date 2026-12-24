import Foundation
import Testing
@testable import Lima

/// The bridge to Lima's own modules: they load unchanged, calls carry JSON both ways.
@MainActor
struct ModuleHostTests {
    @Test func callsAnExportedFunctionOfALimaModuleWithJSON() async throws {
        let text = try await ModuleHost.shared.call("recipe.sys.mjs", "durationText", [75])
        #expect(text == "1 h 15 min")
    }

    @Test func modulesImportEachOther() async throws {
        // search-teach imports search-ranking; cookbook imports recipe and its drawings.
        let words = try await ModuleHost.shared.call("search-teach.sys.mjs", "lessonWords", ["The Taxes for 2026"])
        #expect(words == ["taxes", "2026"])
        let drawing = try await ModuleHost.shared.call("cookbook.sys.mjs", "pickDrawing", [["title": "Sourdough loaf", "ingredients": [["name": "bread flour"]]]])
        #expect(drawing.string?.isEmpty == false)
    }

    @Test func objectsAndArraysComeBackIntact() async throws {
        let parsed = try await ModuleHost.shared.call("recipe.sys.mjs", "parseIngredient", ["2 1/2 cups (300 g) flour, sifted"])
        #expect(parsed["quantity"].number == 2.5)
        #expect(parsed["unit"].string == "cup")
        #expect(parsed["name"].string == "flour")
        #expect(parsed["grams"].number == 300)
    }

    @Test func aMissingFunctionIsAnErrorNotACrash() async throws {
        await #expect(throws: ModuleHost.Failure.self) {
            _ = try await ModuleHost.shared.call("recipe.sys.mjs", "noSuchFunction")
        }
        // And the host keeps working after it.
        #expect(try await ModuleHost.shared.call("recipe.sys.mjs", "durationText", [30]) == "30 min")
    }

    @Test func onlyTheHostPageGlueAndSharedModulesAreServed() {
        #expect(ModuleScheme.resource(for: "/host.html") != nil)
        #expect(ModuleScheme.resource(for: "/phone-host.js") != nil)
        #expect(ModuleScheme.resource(for: "/shared/recipe.sys.mjs") != nil)
        #expect(ModuleScheme.resource(for: "/shared/vendor/prosemirror.js") != nil)
        #expect(ModuleScheme.resource(for: "/shared/../Info.plist") == nil)
        #expect(ModuleScheme.resource(for: "/Info.plist") == nil)
    }
}
