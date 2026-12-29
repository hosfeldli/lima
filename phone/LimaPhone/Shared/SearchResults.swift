import Observation
import SwiftUI

/// Your own things that match a search: notes, recipes and pages open on your
/// Macs, grouped like ⌘K on the Mac and shown above the web results in Search
/// and browse. Only what's already on the phone is searched; nothing is sent.
/// Ranking is Lima's own search-ranking, and Teach Search (search-teach) is
/// learned on this phone only. With nothing typed, it offers Continue from
/// your Mac: the page a Mac had in front in the last few minutes.
struct SearchResults: View {
    let query: String
    var open: (URL) -> Void
    /// Continue from your Mac was tapped (PhoneTabs opens the page itself).
    var continued: () -> Void = {}
    /// Searching from a private page: no Continue from your Mac, and nothing
    /// taught (Teach Search keeps the words you typed).
    var isPrivate = false
    /// Pages open here that match, first in the list; `show` brings one to front.
    var openPages: [BrowserTab] = []
    var show: (BrowserTab) -> Void = { _ in }
    /// Opens a page that's on one of your Macs.
    var openMac: (URL) -> Void = { _ in }

    @State private var model = SearchModel()
    @State private var teaching = false
    @State private var taught: String?

    var body: some View {
        let text = query.trimmingCharacters(in: .whitespacesAndNewlines)
        Group {
            if text.isEmpty, isPrivate {
                ContentUnavailableView(
                    "Private Page",
                    systemImage: "hand.raised.fill",
                    description: Text("Lima won't keep the pages you visit here, what you search for or your sign-ins, and they stay off your Macs. Close the page to forget them."))
                .accessibilityIdentifier("private-intro")
            } else if text.isEmpty {
                VStack(spacing: 0) {
                    ContinueCardView(continued: continued)
                    ContentUnavailableView(
                        "Search the web and your own things",
                        systemImage: "magnifyingglass",
                        description: Text("Notes, recipes and pages on your Macs, together with the web."))
                }
            } else {
                results(text)
            }
        }
        .task(id: query) { await model.search(text) }
        // Search opens first, so Lima's modules start as soon as it's on screen,
        // and your notes and recipes are in Search's index before the first letter.
        .task {
            try? await ModuleHost.shared.start()
            await SearchIndex.shared.prime()
            Speed.mark("search ready")
        }
        .sheet(isPresented: $teaching) {
            TeachSheet(query: text) { said in
                taught = said
                Task { await model.search(text, force: true) }
            }
        }
    }

    private func results(_ text: String) -> some View {
        LimaList {
            if !openPages.isEmpty {
                SwiftUI.Section("On this iPhone") {
                    ForEach(openPages) { tab in
                        Button { show(tab) } label: {
                            Label {
                                PageRow(title: tab.displayTitle, detail: AddressInput.displayHost(tab.url))
                            } icon: {
                                Image(systemName: tab.isPrivate ? "hand.raised.fill" : "square.on.square").foregroundStyle(.secondary)
                            }
                        }
                    }
                }
            }
            if !model.notes.isEmpty {
                SwiftUI.Section("Your notes") {
                    ForEach(model.notes) { row in
                        NavigationLink { NoteEditorView(id: row.id) } label: {
                            ResultLabel(row: row, symbol: NotebookStore.shared.note(row.id)?.isLocked == true ? "lock" : "note.text",
                                        detail: NotebookStore.shared.note(row.id).map { $0.preview } ?? "")
                        }
                        .contextMenu { notThis(row, text) }
                    }
                }
            }
            if !model.recipes.isEmpty {
                SwiftUI.Section("Your recipes") {
                    ForEach(model.recipes) { row in
                        // The recipe's page in the Cookbook's book, as its link opens it.
                        Button {
                            AppRouter.shared.open(.recipe(row.id))
                        } label: {
                            ResultLabel(row: row, symbol: "fork.knife",
                                        detail: CookbookStore.shared.record(row.id)?["recipe"]["source"]["site"].string ?? "")
                        }
                        .contextMenu { notThis(row, text) }
                    }
                }
            }
            if !model.pages.isEmpty {
                SwiftUI.Section("On your Macs") {
                    ForEach(model.pages) { row in
                        Button {
                            if let url = row.url.flatMap(URL.init(string:)) { openMac(url) }
                        } label: {
                            ResultLabel(row: row, symbol: "laptopcomputer",
                                        detail: [row.mac ?? "", MacPages.site(row.url ?? "")].filter { !$0.isEmpty }.joined(separator: " · "))
                        }
                    }
                }
            }
            // TODO(youtube): "YouTube" goes here: videos matching the search, from the
            // YouTube section's own search, once it offers one.
            SwiftUI.Section {
                Button {
                    if let url = Self.webSearch(text) { open(url) }
                } label: {
                    Label { Text("Search the web for “\(text)”").foregroundStyle(.primary) } icon: { Image(systemName: "globe") }
                }
            } footer: {
                if model.offerTeach && model.hasAnything && !isPrivate {
                    Button("Not what you're looking for? Teach Lima") { teaching = true }
                        .font(.footnote.weight(.medium))
                        .padding(.top, 6)
                }
            }
            if let taught {
                Text(taught).font(.footnote).foregroundStyle(.secondary).listRowBackground(Color.clear)
            }
        }
        .animation(.default, value: model.notes.map(\.id) + model.recipes.map(\.id) + model.pages.map(\.id))
    }

    @ViewBuilder
    private func notThis(_ row: SearchModel.Row, _ text: String) -> some View {
        if row.teachable, !isPrivate {
            Button("Not This for “\(text)”", systemImage: "hand.thumbsdown") {
                Task {
                    if let said = await SearchLessons.shared.teach(query: text, kind: row.kind, id: row.id, lesson: "not") { taught = said }
                    await model.search(text, force: true)
                }
            }
        }
    }

    /// Your search engine's results for `text` (Google unless you chose another).
    static func webSearch(_ text: String) -> URL? {
        AddressInput.search(text, engine: AppRouter.shared.settings.searchEngine)
    }
}

/// Continue from your Mac: one card, the page a Mac had in front in the last
/// few minutes, with the Mac's name and the page's title and site. Tap to keep
/// reading here; the cross hides it.
struct ContinueCardView: View {
    var continued: () -> Void = {}
    @State private var tabs = PhoneTabs.shared
    @Environment(\.accessibilityReduceMotion) private var reduceMotion

    var body: some View {
        ZStack {
            if let card = tabs.continueCard {
                HStack(alignment: .top, spacing: 12) {
                    Button {
                        tabs.continueReading(card)
                        continued()
                    } label: {
                        HStack(alignment: .top, spacing: 12) {
                            Image(systemName: "laptopcomputer").font(.title3).foregroundStyle(.secondary).frame(width: 28, height: 28)
                            VStack(alignment: .leading, spacing: 3) {
                                Text(when(card)).font(.caption.weight(.medium)).foregroundStyle(.secondary)
                                Text(card.title).font(.headline).foregroundStyle(.primary).lineLimit(2).multilineTextAlignment(.leading)
                                Text(card.site).font(.subheadline).foregroundStyle(.secondary).lineLimit(1)
                            }
                            Spacer(minLength: 0)
                        }
                        .contentShape(Rectangle())
                    }
                    .buttonStyle(.plain)
                    .accessibilityElement(children: .combine)
                    .accessibilityHint("Opens it here")
                    .accessibilityIdentifier("continue-card")
                    Button("Hide", systemImage: "xmark") { tabs.dismissContinue(card) }
                        .labelStyle(.iconOnly)
                        .font(.footnote.weight(.semibold))
                        .foregroundStyle(.secondary)
                        .frame(width: 30, height: 30)
                        .background(.quaternary, in: .circle)
                        .accessibilityLabel("Hide \(card.title)")
                }
                .padding(14)
                .floatingCard()
                .padding(.horizontal, 14)
                .padding(.top, 8)
                .id(card.id)
                .transition(reduceMotion ? .opacity : .move(edge: .top).combined(with: .opacity))
            }
        }
        .animation(reduceMotion ? .easeInOut(duration: 0.2) : .snappy(duration: 0.3), value: tabs.continueCard?.id)
        // Fresh as Search comes on screen.
        .task { await tabs.refreshOthers() }
    }

    private func when(_ card: MacPages.Card) -> String {
        if card.now { return "On \(card.name) now" }
        let minutes = Int((LocalFiles.now() - card.at) / 60_000)
        return minutes < 1 ? "From \(card.name) · just now" : "From \(card.name) · \(minutes) min ago"
    }
}

private struct ResultLabel: View {
    let row: SearchModel.Row
    let symbol: String
    let detail: String

    var body: some View {
        Label {
            VStack(alignment: .leading, spacing: 2) {
                HStack(spacing: 6) {
                    Text(row.title).lineLimit(1).foregroundStyle(.primary)
                    if row.taught {
                        Text("Taught").font(.caption2.weight(.semibold)).foregroundStyle(.secondary)
                            .padding(.horizontal, 6).padding(.vertical, 2).background(.quaternary, in: Capsule())
                    }
                }
                if !detail.isEmpty { Text(detail).font(.footnote).foregroundStyle(.secondary).lineLimit(1) }
            }
            .opacity(row.sunk ? 0.6 : 1)
        } icon: {
            Image(systemName: symbol).foregroundStyle(.secondary)
        }
    }
}

/// Ranks your notes and recipes for a search through Lima's modules.
@Observable
@MainActor
final class SearchModel {
    struct Row: Decodable, Identifiable, Equatable {
        var key: String
        var kind: String
        var title: String
        var id: String
        var sunk: Bool
        var taught: Bool
        var teachable: Bool
        /// A Mac's page: its address and the Mac's name.
        var url: String?
        var mac: String?
    }

    private(set) var notes: [Row] = []
    private(set) var recipes: [Row] = []
    private(set) var pages: [Row] = []
    private(set) var offerTeach = false
    @ObservationIgnored private var last = ""

    var hasAnything: Bool { !NotebookStore.shared.list.isEmpty || !CookbookStore.shared.newestFirst.isEmpty }

    func search(_ text: String, force: Bool = false) async {
        guard force || text != last else { return }
        last = text
        guard !text.isEmpty else { notes = []; recipes = []; pages = []; offerTeach = false; return }
        // Letters typed close together search once. Your notes and recipes are
        // already in Search's index, so only the words and the Macs' pages go.
        try? await Task.sleep(for: .milliseconds(30))
        if Task.isCancelled { return }
        guard let result = try? await SearchIndex.shared.search(text, tabs: Self.macTabs()) else {
            // A search that didn't finish is tried again with the next letter.
            last = ""
            return
        }
        if Task.isCancelled { return }
        if notes != result.notes { notes = result.notes }
        if recipes != result.recipes { recipes = result.recipes }
        if pages != result.pages { pages = result.pages }
        if offerTeach != (result.offerTeach ?? false) { offerTeach = result.offerTeach ?? false }
    }

    /// The pages open on your Macs (their tabs states), less the phone's own.
    static func macTabs() -> [JSON] {
        let mine = Set(Browser.shared.tabs.compactMap { PhoneTabs.pageKey($0.url) })
        return MacPages.pages(PhoneTabs.shared.macs, excluding: mine).map { page -> JSON in
            ["device": .string(page.device), "mac": .string(page.name), "key": .string(page.key), "url": .string(page.url),
             "title": .string(page.title), "used": .number(page.used)]
        }
    }
}

/// What you've taught Search on this phone (search-teach lessons), in
/// Application Support/Lima/Search/lessons.json. Learned here only; never sent.
@MainActor
final class SearchLessons {
    static let shared = SearchLessons(file: LocalFiles.root.appendingPathComponent("Search/lessons.json"))
    let file: URL
    private(set) var lessons: [JSON] { didSet { version &+= 1 } }
    /// Goes up with every new lesson, so Search's index sends them again.
    private(set) var version = 0

    init(file: URL) {
        self.file = file
        lessons = LocalFiles.read(file)?.array ?? []
    }

    /// Teaches `query` to put a note or recipe first ("first") or never ("not").
    /// Returns the sentence that says what was taught.
    func teach(query: String, kind: String, id: String, lesson: String) async -> String? {
        let thing: JSON
        if kind == "note", let note = NotebookStore.shared.note(id) {
            thing = ["note": ["id": .string(note.id), "title": .string(note.title), "modifiedAt": .number(note.modifiedAt)]]
        } else if kind == "recipe", let record = CookbookStore.shared.record(id) {
            thing = ["recipe": record]
        } else { return nil }
        var request = thing
        request["query"] = .string(query)
        request["kind"] = .string(lesson)
        request["now"] = .number(LocalFiles.now())
        guard let made = try? await ModuleHost.shared.call("phone-search.js", "teach", [request]), !made.isNull else { return nil }
        // A new lesson for the same words and the same kind replaces the old one.
        lessons.removeAll { $0["query"] == made["query"] && $0["kind"] == made["kind"] && (lesson == "first" || $0["target"] == made["target"]) }
        lessons.append(made)
        lessons = Array(lessons.suffix(500))
        try? LocalFiles.write(.array(lessons), to: file)
        return made["said"].string
    }
}

/// Teach Lima: pick the note or recipe this search should find first.
private struct TeachSheet: View {
    let query: String
    var done: (String) -> Void
    @Environment(\.dismiss) private var dismiss
    @State private var filter = ""

    var body: some View {
        NavigationStack {
            LimaList {
                let words = filter.lowercased()
                let notes = NotebookStore.shared.list.filter { $0.kind == .classic && (words.isEmpty || $0.title.lowercased().contains(words)) }
                let recipes = CookbookStore.shared.newestFirst.filter { words.isEmpty || $0["title"].textValue.lowercased().contains(words) }
                if !notes.isEmpty {
                    SwiftUI.Section("Notes") {
                        ForEach(notes) { note in pick(note.title, "note.text") { await teach("note", note.id) } }
                    }
                }
                let teachableRecipes = recipes.filter { $0["recipe"]["source"]["url"].textValue.hasPrefix("http") }
                if !teachableRecipes.isEmpty {
                    SwiftUI.Section("Recipes") {
                        ForEach(teachableRecipes, id: \.self) { record in
                            pick(record["title"].textValue, "fork.knife") { await teach("recipe", record["id"].textValue) }
                        }
                    }
                }
            }
            .searchable(text: $filter, placement: .navigationBarDrawer(displayMode: .always), prompt: "Find a note or recipe")
            .navigationTitle("Teach “\(query)”")
            .navigationBarTitleDisplayMode(.inline)
            .toolbar { ToolbarItem(placement: .cancellationAction) { Button("Cancel") { dismiss() } } }
        }
    }

    private func pick(_ title: String, _ symbol: String, _ action: @escaping () async -> Void) -> some View {
        Button { Task { await action() } } label: { Label(title, systemImage: symbol).foregroundStyle(.primary) }
    }

    private func teach(_ kind: String, _ id: String) async {
        if let said = await SearchLessons.shared.teach(query: query, kind: kind, id: id, lesson: "first") { done(said) }
        dismiss()
    }
}
