import Foundation
import LimaLearning
import LimaProtocol
import LimaSearch
import LimaStorage

/// Settings → Privacy → "Learn from how I organize" (off until you turn it
/// on). The models live in LimaLearning; this keeps them in the encrypted
/// store and answers the browser. Only Lima's own windows reach these
/// methods (SecurityPolicy), and the browser never sends anything from a
/// private window. Every method runs because you did something or a screen
/// asked: there's no timer and nothing runs while Lima is closed.
extension Runtime {
    static let learningCollection = "learning"
    static let learningID = "model"

    /// The saved models, or a fresh state when there are none or they can't
    /// be read (they're only ever an aid; losing them loses nothing else).
    static func openLearning(_ store: EncryptedStore) async -> LearningEngine {
        let saved = (try? await store.get(LearningState.self, collection: learningCollection, id: learningID)) ?? nil
        let engine = LearningEngine(state: saved ?? LearningState())
        // Search selections earlier versions counted move into the search
        // model once, and count only while learning is on.
        if let selections = (try? await store.get([String: Int].self, collection: "settings", id: "search.selections")) ?? nil {
            engine.seedSearch(selections)
            try? await store.put(engine.current, collection: learningCollection, id: learningID)
            try? await store.delete(collection: "settings", id: "search.selections")
        }
        return engine
    }

    func saveLearning() async throws {
        try await store.put(learning.current, collection: Self.learningCollection, id: Self.learningID)
    }

    private func learningState() throws -> JSONValue {
        try JSONValue.from(learning.snapshot())
    }

    func registerLearning() {
        search.index.semantic = SentenceEncoder.shared
        @Sendable func browserOnly(_ context: CallContext) throws {
            guard context.origin == .browser else { throw BridgeError(.notAuthorized, "Only Lima's own windows use what Lima learned.") }
        }
        @Sendable func tabs(_ params: JSONValue?) -> [(id: String, url: String, title: String)] {
            (params?["tabs"]?.arrayValue ?? []).prefix(500).compactMap { tab in
                guard let id = tab["id"]?.stringValue, let url = tab["url"]?.stringValue else { return nil }
                return (id, url, tab["title"]?.stringValue ?? "")
            }
        }

        register("learning.snapshot") { [unowned self] _, context in
            try browserOnly(context)
            return try self.learningState()
        }
        register("learning.setEnabled") { [unowned self] params, context in
            try browserOnly(context)
            self.learning.setEnabled(params.bool("enabled", default: false))
            try await self.saveLearning()
            return try self.learningState()
        }
        // One explicit action. Ignored (nil) while learning is off.
        register("learning.record") { [unowned self] params, context in
            try browserOnly(context)
            let engine = self.learning
            guard engine.enabled else { return .object(["learned": .bool(false)]) }
            var event: LearningEvent?
            switch try params.string("kind") {
            case "filed":
                for tab in tabs(params) {
                    let folder = try params.string("folder")
                    event = engine.fileTab(url: tab.url, title: tab.title, folder: folder, folderName: params.optionalString("folderName") ?? "a folder",
                                           wrong: params.optionalString("wrong")) ?? event
                }
            case "unfiled":
                for tab in tabs(params) { event = engine.unfileTab(url: tab.url, title: tab.title, folder: try params.string("folder")) ?? event }
            case "command":
                event = engine.chooseCommand(query: try params.string("query"), id: try params.string("id"), title: params.optionalString("title") ?? "")
            case "revisit":
                event = engine.revisited(url: try params.string("url"))
            case "miniMode":
                event = engine.chooseMiniMode(app: params.optionalString("app"), appName: params.optionalString("appName"), url: try params.string("url"),
                                              mode: try params.string("mode"), amount: params?["amount"]?.doubleValue ?? 1,
                                              corrected: params?["corrected"]?.boolValue == true)
            case "routed":
                event = engine.routed(url: try params.string("url"), to: try params.string("to"), from: params.optionalString("from"))
            case "restored":
                event = engine.restored(urls: (params?["urls"]?.arrayValue ?? []).prefix(500).compactMap(\.stringValue))
            case "noteFiled", "noteTagged":
                let note = try await self.notes.get(try params.string("noteId"))
                let body = String(note.searchableText.prefix(1_200))
                event = params.optionalString("kind") == "noteFiled"
                    ? engine.fileNote(title: note.title, body: body, folder: try params.string("folder"))
                    : engine.tagNote(title: note.title, body: body, tag: try params.string("tag"))
            default:
                throw BridgeError(.badRequest, "Lima doesn't learn from that.")
            }
            guard let event else { return .object(["learned": .bool(false)]) }
            try await self.saveLearning()
            return .object(["learned": .bool(true), "event": .number(Double(event.id)), "summary": .string(event.summary)])
        }
        // Cleanup: where each loose tab belongs among `folders` ([{ id, label }]),
        // for the tabs Lima is confident about. Rules are applied first, by the browser.
        register("learning.placements") { [unowned self] params, context in
            try browserOnly(context)
            var folders: [String: String] = [:]
            for folder in params?["folders"]?.arrayValue ?? [] {
                if let id = folder["id"]?.stringValue { folders[id] = folder["label"]?.stringValue ?? "" }
            }
            let found = self.learning.placements(tabs(params), folders: folders)
            return .object(found.mapValues { placement in
                .object(["folder": .string(placement.label), "confidence": .number(placement.confidence), "evidence": .number(placement.evidence),
                         "because": .string(Features.readable(placement.because))])
            })
        }
        // Mini Lima: how to open a page from `app` at `url` ("kept" or
        // "quick"), or null for your setting.
        register("learning.miniMode") { [unowned self] params, context in
            try browserOnly(context)
            guard let found = self.learning.miniMode(app: params.optionalString("app"), url: try params.string("url")) else { return .null }
            return .object(["mode": .string(found.label), "confidence": .number(found.confidence), "evidence": .number(found.evidence),
                            "because": .string(found.because.hasPrefix("app:") ? "app" : "site")])
        }
        // Where you usually read this site's links ("glance", "mini", "tab"), or null.
        register("learning.route") { [unowned self] params, context in
            try browserOnly(context)
            guard let found = self.learning.route(url: try params.string("url")) else { return .null }
            return .object(["to": .string(found.label), "confidence": .number(found.confidence), "evidence": .number(found.evidence)])
        }
        register("learning.commandBoosts") { [unowned self] params, context in
            try browserOnly(context)
            return .object(self.learning.commandBoosts(query: params.optionalString("query") ?? "").mapValues { .number($0) })
        }
        register("learning.revisitScores") { [unowned self] params, context in
            try browserOnly(context)
            let urls = (params?["urls"]?.arrayValue ?? []).prefix(2_000).compactMap(\.stringValue)
            return .object(self.learning.revisitScores(urls).mapValues { .number($0) })
        }
        // Rewind: [{ key, hosts }] → { key: 0–1 }.
        register("learning.sessionRelevance") { [unowned self] params, context in
            try browserOnly(context)
            var out: [String: JSONValue] = [:]
            for session in (params?["sessions"]?.arrayValue ?? []).prefix(2_000) {
                guard let key = session["key"]?.stringValue else { continue }
                let value = self.learning.sessionRelevance(hosts: (session["hosts"]?.arrayValue ?? []).prefix(50).compactMap(\.stringValue))
                if value > 0 { out[key] = .number(value) }
            }
            return .object(out)
        }
        register("learning.noteSuggestions") { [unowned self] params, context in
            try browserOnly(context)
            let note = try await self.notes.get(try params.string("noteId"))
            let found = self.learning.noteSuggestions(title: note.title, body: String(note.searchableText.prefix(1_200)),
                                                      folder: params.optionalString("folder"), tags: note.tags)
            return .object(["folder": found.folder.map { .object(["name": .string($0.label), "confidence": .number($0.confidence)]) } ?? .null,
                            "tags": .array(found.tags.map { .object(["name": .string($0.label), "confidence": .number($0.confidence)]) })])
        }
        // Lima Search: what you taught it on purpose ("Not what you're
        // looking for?" → Teach Lima, or Not This). An instruction, not a
        // weight: it's kept whether or not learning is on, never decays, and
        // the browser applies it (ui/search-teach.sys.mjs).
        @Sendable func lessonJSON(_ lesson: SearchLesson) throws -> JSONValue {
            guard case .object(var fields) = try JSONValue.from(lesson) else { return .null }
            fields["text"] = .string(lesson.text)
            return .object(fields)
        }
        register("learning.teach") { [unowned self] params, context in
            try browserOnly(context)
            guard let kind = SearchLesson.Kind(rawValue: params.optionalString("kind") ?? "first") else { throw BridgeError(.badRequest, "Teach first or not.") }
            let lesson = SearchLesson(kind: kind, query: try params.string("query"), target: try params.string("target"),
                                      title: params.optionalString("title") ?? "", place: params.optionalString("place") ?? "",
                                      source: params.optionalString("source") ?? "page")
            guard let taught = self.learning.teach(lesson) else { throw BridgeError(.badRequest, "Lima can't teach Search that.") }
            try await self.saveLearning()
            return .object(["lesson": try lessonJSON(taught.lesson), "replaced": .array(try taught.replaced.map(lessonJSON))])
        }
        register("learning.lessons") { [unowned self] _, context in
            try browserOnly(context)
            return .array(try self.learning.lessons().map(lessonJSON))
        }
        // Forgets one lesson; `restore` puts back what it replaced (Undo).
        register("learning.unteach") { [unowned self] params, context in
            try browserOnly(context)
            if let id = params?["id"]?.intValue { self.learning.unteach(id: id) }
            if params?["restore"] != nil { self.learning.restore(try params.decode("restore", as: [SearchLesson].self)) }
            try await self.saveLearning()
            return .array(try self.learning.lessons().map(lessonJSON))
        }
        register("learning.forget") { [unowned self] params, context in
            try browserOnly(context)
            // A lesson you taught Search (Settings and Today list them too).
            if let lesson = params?["lesson"]?.intValue {
                self.learning.unteach(id: lesson)
                try await self.saveLearning()
                return try self.learningState()
            }
            guard let model = LearningModel(rawValue: try params.string("model")) else { throw BridgeError(.badRequest, "No such model.") }
            if let context = params.optionalString("context") {
                self.learning.forget(model, context: context, label: params.optionalString("label"))
            } else {
                self.learning.forget(model, label: try params.string("label"))
            }
            try await self.saveLearning()
            return try self.learningState()
        }
        // Takes back your last actions (or one by `id`), newest first.
        register("learning.rollback") { [unowned self] params, context in
            try browserOnly(context)
            if let id = params?["id"]?.intValue { self.learning.rollback(event: id) }
            else { self.learning.rollback(params.limit("count", default: 1, maximum: LearningEngine.journalLimit)) }
            try await self.saveLearning()
            return try self.learningState()
        }
        register("learning.reset") { [unowned self] _, context in
            try browserOnly(context)
            self.learning.reset()
            try await self.saveLearning()
            return try self.learningState()
        }

        // Hybrid search: Search is opening, so get the sentence model ready
        // and make vectors for notes it hasn't seen. Let go when idle.
        register("search.prepare") { [unowned self] _, context in
            try browserOnly(context)
            let encoder = SentenceEncoder.shared
            let index = self.search.index
            // Up to two seconds of vectors, in the background, a few
            // milliseconds at a time: enough for a Notebook of ~800 notes.
            encoder.prepare { index.warmSemantic(budget: 2) }
            return .object(["ready": .bool(encoder.isReady)])
        }
        // Words near the typed ones in meaning, for history titles that use
        // other words. Empty until the model is ready.
        register("search.related") { params, context in
            try browserOnly(context)
            return .array(SentenceEncoder.shared.relatedWords(try params.string("query")).map { .string($0) })
        }
    }
}
