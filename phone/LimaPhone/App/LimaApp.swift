import SwiftUI

/// Lima for iPhone: search and browse, YouTube without Shorts or ads, the Notebook,
/// the Cookbook and pages from your Macs. See docs/architecture/phone.md.
@main
struct LimaApp: App {
    @Environment(\.scenePhase) private var phase

    var body: some Scene {
        WindowGroup {
            RootView()
                .tint(Theme.accent)
        }
        .onChange(of: phase, initial: true) { _, now in
            // Your Notebook, Cookbook and recipe timers from your Macs: read on
            // launch and on coming back, heard live while Lima is in front (iOS
            // stops it in the background). Nothing polls.
            let timers = CookTimers.shared
            let notebook = PhoneNotebookSync.shared, records = PhoneRecordSync.shared
            switch now {
            case .active:
                timers.load()
                Task {
                    await records.syncNow()
                    await notebook.pull()
                    await timers.pull()
                }
                PhoneSync.shared.startListening()
                // Search and browse's pages as your Macs' iPhone container (PhoneTabs).
                let tabs = PhoneTabs.shared
                if tabs.browser == nil { tabs.attach(Browser.shared) } else { Task { await tabs.everything() } }
            case .background:
                PhoneSync.shared.stopListening()
            default:
                break
            }
        }
    }
}

enum Section: String, CaseIterable, Identifiable {
    case search, youtube, notebook, cookbook, pages
    var id: String { rawValue }

    var title: String {
        switch self {
        case .search: "Search"
        case .youtube: "YouTube"
        case .notebook: "Notebook"
        case .cookbook: "Cookbook"
        case .pages: "Pages"
        }
    }

    var symbol: String {
        switch self {
        case .search: "magnifyingglass"
        case .youtube: "play.rectangle"
        case .notebook: "note.text"
        case .cookbook: "frying.pan"
        case .pages: "macbook.and.iphone"
        }
    }
}

struct RootView: View {
    @SceneStorage("section") private var section: Section = .search

    var body: some View {
        TabView(selection: $section) {
            ForEach(Section.allCases) { item in
                Tab(item.title, systemImage: item.symbol, value: item) {
                    screen(for: item)
                }
            }
        }
    }

    @ViewBuilder
    private func screen(for item: Section) -> some View {
        switch item {
        case .search: BrowseView()
        case .youtube: YouTubeView()
        case .notebook: NotebookView()
        case .cookbook: CookbookView()
        case .pages: PagesView()
        }
    }
}
