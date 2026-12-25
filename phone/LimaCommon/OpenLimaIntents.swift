import AppIntents
import Foundation

extension LimaPage: AppEnum {
    static let typeDisplayRepresentation: TypeDisplayRepresentation = "Page"
    static let caseDisplayRepresentations: [LimaPage: DisplayRepresentation] = [
        .search: DisplayRepresentation(title: "Search", image: .init(systemName: "magnifyingglass")),
        .youtube: DisplayRepresentation(title: "YouTube", image: .init(systemName: "play.rectangle")),
        .notebook: DisplayRepresentation(title: "Notebook", image: .init(systemName: "note.text")),
        .cookbook: DisplayRepresentation(title: "Cookbook", image: .init(systemName: "frying.pan")),
        .pages: DisplayRepresentation(title: "Pages", image: .init(systemName: "macbook.and.iphone")),
    ]
}

/// The Open in Lima widget's setting: which page it opens.
struct OpenPageConfiguration: WidgetConfigurationIntent {
    static let title: LocalizedStringResource = "Open in Lima"
    static let description = IntentDescription("Opens Lima on the page you choose.")

    @Parameter(title: "Page", default: .search) var page: LimaPage

    init() {}
    init(page: LimaPage) { self.page = page }
}

/// Control Center's Quick Note: opens Lima's Notebook with a new quick note.
struct QuickNoteIntent: AppIntent {
    static let title: LocalizedStringResource = "Quick Note"
    static let description = IntentDescription("Opens a new quick note in Lima's Notebook.")

    init() {}

    func perform() async throws -> some IntentResult & OpensIntent {
        .result(opensIntent: OpenURLIntent(LimaLink.newNote.url))
    }
}
