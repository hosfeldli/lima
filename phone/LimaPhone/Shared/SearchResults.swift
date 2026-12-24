import Observation
import SwiftUI

/// Your own things that match a search: notes, recipes, pages on your Macs and YouTube.
/// Shown above the web results in Search and browse. Ranking is Lima's own
/// search-ranking, and Teach Search (search-teach) is learned on this phone only.
struct SearchResults: View {
    let query: String
    var open: (URL) -> Void

    @State private var model = SearchModel()
    @State private var teaching = false
    @State private var taught: String?

    var body: some View {
        let text = query.trimmingCharacters(in: .whitespacesAndNewlines)
        Group {
            if text.isEmpty {
                ContentUnavailableView(
                    "Search the web and your own things",
                    systemImage: "magnifyingglass",
                    description: Text("Notes, recipes, pages on your Macs and YouTube, together with the web."))
            } else {
                results(text)
            }
        }
        .task(id: query) { await model.search(text) }
        // Search opens first, so Lima's modules start as soon as it's on screen.
        .task { try? await ModuleHost.shared.start() }
        .sheet(isPresented: $teaching) {
            TeachSheet(query: text) { said in
                taught = said
                Task { await model.search(text, force: true) }
            }
        }
    }

    private func results(_ text: String) -> some View {
        List {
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
                        NavigationLink {
                            if let recipe = RecipeModel(id: row.id) { RecipeView(model: recipe) }
                        } label: {
                            ResultLabel(row: row, symbol: "fork.knife",
                                        detail: CookbookStore.shared.record(row.id)?["recipe"]["source"]["site"].string ?? "")
                        }
                        .contextMenu { notThis(row, text) }
                    }
                }
            }
            // TODO(sync): "Pages on your Macs" goes here: tabs in your linked containers,
            // ranked with the rest through search-ranking (kind "tab"), once the phone pairs.
            // TODO(youtube): "YouTube" goes here: videos matching the search, from the
            // YouTube section's own search, once it offers one.
            SwiftUI.Section {
                Button {
                    if let url = Self.webSearch(text) { open(url) }
                } label: {
                    Label { Text("Search the web for “\(text)”").foregroundStyle(.primary) } icon: { Image(systemName: "globe") }
                }
            } footer: {
                if model.offerTeach && model.hasAnything {
                    Button("Not what you're looking for? Teach Lima") { teaching = true }
                        .font(.footnote.weight(.medium))
                        .padding(.top, 6)
                }
            }
            if let taught {
                Text(taught).font(.footnote).foregroundStyle(.secondary).listRowBackground(Color.clear)
            }
        }
        .listStyle(.insetGrouped)
        .animation(.default, value: model.notes.map(\.id) + model.recipes.map(\.id))
    }

    @ViewBuilder
    private func notThis(_ row: SearchModel.Row, _ text: String) -> some View {
        if row.teachable {
            Button("Not This for “\(text)”", systemImage: "hand.thumbsdown") {
                Task {
                    if let said = await SearchLessons.shared.teach(query: text, kind: row.kind, id: row.id, lesson: "not") { taught = said }
                    await model.search(text, force: true)
                }
            }
        }
    }

    /// Google's results for `text`, as on the Mac.
    static func webSearch(_ text: String) -> URL? {
        var parts = URLComponents(string: "https://www.google.com/search")!
        parts.queryItems = [URLQueryItem(name: "q", value: text)]
        return parts.url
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
    }

    private(set) var notes: [Row] = []
    private(set) var recipes: [Row] = []
    private(set) var offerTeach = false
    @ObservationIgnored private var last = ""

    var hasAnything: Bool { !NotebookStore.shared.list.isEmpty || !CookbookStore.shared.newestFirst.isEmpty }

    func search(_ text: String, force: Bool = false) async {
        guard force || text != last else { return }
        last = text
        guard !text.isEmpty else { notes = []; recipes = []; offerTeach = false; return }
        try? await Task.sleep(for: .milliseconds(90))
        if Task.isCancelled { return }
        guard let result = try? await ModuleHost.shared.call("phone-search.js", "rank", [Self.request(text)]) else { return }
        if Task.isCancelled { return }
        notes = (try? result["notes"].decode([Row].self)) ?? []
        recipes = (try? result["recipes"].decode([Row].self)) ?? []
        offerTeach = result["offerTeach"].bool ?? false
    }

    static func request(_ text: String) -> JSON {
        let notes = NotebookStore.shared.list.filter { $0.kind == .classic }.map { note -> JSON in
            ["id": .string(note.id), "title": .string(note.title), "text": .string(note.isLocked ? "" : note.markdown), "modifiedAt": .number(note.modifiedAt)]
        }
        return ["query": .string(text), "notes": .array(notes), "recipes": .array(CookbookStore.shared.newestFirst),
                "lessons": .array(SearchLessons.shared.lessons), "now": .number(LocalFiles.now())]
    }
}

/// What you've taught Search on this phone (search-teach lessons), in
/// Application Support/Lima/Search/lessons.json. Learned here only; never sent.
@MainActor
final class SearchLessons {
    static let shared = SearchLessons(file: LocalFiles.root.appendingPathComponent("Search/lessons.json"))
    let file: URL
    private(set) var lessons: [JSON]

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
            List {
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
