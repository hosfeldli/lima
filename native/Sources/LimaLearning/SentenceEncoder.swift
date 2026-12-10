import Foundation
import Accelerate
import NaturalLanguage

/// Meaning vectors from the Mac's own NaturalLanguage models, for hybrid
/// search: notes are found by what they're about as well as by their words.
///
/// A text's vector joins two parts, each centred on a varied background so
/// what every text shares drops out (the same trick Cleanup's TabSimilarity
/// uses): the average of its word embeddings (title and the start of the
/// text; cheap, and carries the topic) and the sentence embedding of its
/// title or the query (carries the phrasing). Their dot product weighs the
/// two 0.65 / 0.35.
///
/// Loaded only when Search asks (opening its panel gets it ready) and let
/// go once unused for `releaseAfter`, with every vector made, so an idle
/// Lima holds none of it. Nothing is generated, stored or sent.
public final class SentenceEncoder: @unchecked Sendable {
    public static let shared = SentenceEncoder()

    struct Models {
        var word: NLEmbedding
        var sentence: NLEmbedding
        var wordMean: [Double]
        var sentenceMean: [Double]
    }

    private let lock = NSLock()
    private var models: Models?
    private var unavailable = false
    private var loading = false
    private var lastUse = Date.distantPast
    private var releaseScheduled = false
    /// key → (when the document last changed, unit vector).
    private var vectors: [String: (Int, [Float])] = [:]
    public var releaseAfter: TimeInterval = 45
    static let vectorLimit = 5_000
    static let wordTextLimit = 600
    static let sentenceTextLimit = 140
    static let wordShare = 0.65

    /// Varied titles, for the average every vector is centred on.
    static let background = [
        "Weather forecast for the week", "Football scores and results", "Pasta recipe with tomato sauce",
        "Cheap flights and hotel deals", "Stock market news today", "Learn Python programming tutorial",
        "Running shoes for women", "Movie reviews and trailers", "Home workout routine", "Election results live",
        "Guitar chords for beginners", "Mortgage rates calculator", "Gardening tips for spring", "Photography camera review",
        "Job openings in marketing", "Science news about space", "Kids birthday party ideas", "Car insurance quotes",
        "Modern furniture for the living room", "Podcast episode about history",
    ]

    public init() {}

    /// Ready to compare now, without waiting for the models to load.
    public var isReady: Bool { lock.withLock { models != nil } }
    public var vectorCount: Int { lock.withLock { vectors.count } }

    /// Loads the models in the background (Search is opening), then calls
    /// `then` (to make vectors for what's there).
    public func prepare(then: (@Sendable () -> Void)? = nil) {
        let start = lock.withLock { () -> Bool in
            lastUse = Date()
            guard models == nil, !unavailable, !loading else { return false }
            loading = true
            return true
        }
        guard start else {
            if isReady, let then { DispatchQueue.global(qos: .utility).async(execute: then) }
            return
        }
        DispatchQueue.global(qos: .userInitiated).async { [self] in
            if load() { then?() }
        }
    }

    /// Loads the models now (tests, and callers that can wait).
    @discardableResult
    public func load() -> Bool {
        lock.lock()
        if models != nil { lastUse = Date(); lock.unlock(); return true }
        if unavailable { lock.unlock(); return false }
        lock.unlock()
        var made: Models?
        if let word = NLEmbedding.wordEmbedding(for: .english), let sentence = NLEmbedding.sentenceEmbedding(for: .english) {
            let words = Self.background.map { Self.wordAverage($0, word) }.filter { !$0.isEmpty }
            let sentences = Self.background.compactMap { sentence.vector(for: $0) }
            made = Models(word: word, sentence: sentence, wordMean: Self.mean(words, word.dimension), sentenceMean: Self.mean(sentences, sentence.dimension))
        }
        lock.lock()
        defer { lock.unlock() }
        loading = false
        lastUse = Date()
        guard let made else { unavailable = true; return false }
        if models == nil { models = made }
        scheduleReleaseLocked()
        return true
    }

    private func scheduleReleaseLocked() {
        guard !releaseScheduled else { return }
        releaseScheduled = true
        DispatchQueue.global(qos: .utility).asyncAfter(deadline: .now() + releaseAfter) { [weak self] in self?.releaseIfIdle() }
    }

    private func releaseIfIdle() {
        lock.lock()
        defer { lock.unlock() }
        releaseScheduled = false
        guard models != nil else { return }
        if Date().timeIntervalSince(lastUse) >= releaseAfter {
            models = nil
            vectors.removeAll()
        } else {
            scheduleReleaseLocked()
        }
    }

    /// Lets go of the models and every vector now.
    public func release() {
        lock.withLock { models = nil; vectors.removeAll() }
    }

    // MARK: Vectors

    static func mean(_ vectors: [[Double]], _ size: Int) -> [Double] {
        var mean = [Double](repeating: 0, count: size)
        let present = vectors.filter { $0.count == size }
        for vector in present { for index in 0..<size { mean[index] += vector[index] / Double(present.count) } }
        return mean
    }

    static func wordAverage(_ text: String, _ model: NLEmbedding) -> [Double] {
        var sum = [Double](repeating: 0, count: model.dimension)
        var count = 0.0
        for raw in text.lowercased().split(whereSeparator: { !$0.isLetter }) where raw.count > 2 {
            guard let vector = model.vector(for: String(raw)) else { continue }
            for index in vector.indices { sum[index] += vector[index] }
            count += 1
        }
        return count > 0 ? sum.map { $0 / count } : []
    }

    /// `part` less `mean`, scaled to length √share (or empty).
    static func centred(_ part: [Double], _ mean: [Double], share: Double) -> [Float] {
        guard part.count == mean.count, !part.isEmpty else { return [] }
        let centred = zip(part, mean).map { $0 - $1 }
        let norm = centred.reduce(0) { $0 + $1 * $1 }.squareRoot()
        guard norm > 0 else { return [] }
        let scale = share.squareRoot() / norm
        return centred.map { Float($0 * scale) }
    }

    /// The joined vector for `words` (topic) and `phrase` (sentence), or
    /// nil when neither part says anything. Call with `lock` held.
    private static func vector(words: String, phrase: String, _ models: Models) -> [Float]? {
        var word = centred(wordAverage(String(words.prefix(wordTextLimit)), models.word), models.wordMean, share: wordShare)
        var sentence = models.sentence.vector(for: String(phrase.prefix(sentenceTextLimit)))
            .map { centred($0, models.sentenceMean, share: 1 - wordShare) } ?? []
        guard !word.isEmpty || !sentence.isEmpty else { return nil }
        if word.isEmpty { word = [Float](repeating: 0, count: models.word.dimension) }
        if sentence.isEmpty { sentence = [Float](repeating: 0, count: models.sentence.dimension) }
        return word + sentence
    }

    static func dot(_ a: [Float], _ b: [Float]) -> Float {
        guard a.count == b.count, !a.isEmpty else { return 0 }
        var sum: Float = 0
        vDSP_dotpr(a, 1, b, 1, &sum, vDSP_Length(a.count))
        return sum
    }

    /// Splits a document's text into its title (the first line or
    /// sentence) and the rest, for the two parts of its vector.
    static func parts(_ text: String) -> (words: String, phrase: String) {
        let title = text.split(separator: "\n", maxSplits: 1).first.map(String.init) ?? text
        let phrase = title.components(separatedBy: ". ").first ?? title
        return (text, phrase)
    }

    // MARK: Ranking

    /// Documents most like `query` by meaning, best first, above `floor`.
    /// Uses vectors it already has and makes new ones for at most `budget`
    /// seconds (the rest wait for later), so a search never stalls. Empty
    /// when the models aren't loaded.
    public func rank(_ query: String, among documents: [(key: String, text: String)], limit: Int = 20,
                     floor: Float = 0.3, budget: TimeInterval = 0.012) -> [(key: String, score: Double)] {
        let texts = Dictionary(documents.map { ($0.key, $0.text) }, uniquingKeysWith: { first, _ in first })
        return rank(query, keys: documents.map { (key: $0.key, stamp: $0.text.hashValue) }, text: { texts[$0] ?? "" },
                    limit: limit, floor: floor, budget: budget)
    }

    /// The same, for callers that know when a document last changed
    /// (`stamp`), so its text is read only when its vector has to be made.
    public func rank(_ query: String, keys: [(key: String, stamp: Int)], text: (String) -> String, limit: Int = 20,
                     floor: Float = 0.3, budget: TimeInterval = 0.012) -> [(key: String, score: Double)] {
        lock.lock()
        defer { lock.unlock() }
        guard let models else { return [] }
        lastUse = Date()
        guard query.count >= 3, let q = Self.vector(words: query, phrase: query, models) else { return [] }
        let deadline = Date().addingTimeInterval(budget)
        var scored: [(String, Double)] = []
        for (key, stamp) in keys {
            let vector: [Float]
            if let known = vectors[key], known.0 == stamp {
                vector = known.1
            } else {
                guard Date() < deadline else { continue }
                let (words, phrase) = Self.parts(text(key))
                guard let made = Self.vector(words: words, phrase: phrase, models) else { continue }
                vector = made
                if vectors.count >= Self.vectorLimit { vectors.removeAll(keepingCapacity: true) }
                vectors[key] = (stamp, vector)
            }
            let score = Self.dot(q, vector)
            if score >= floor { scored.append((key, Double(score))) }
        }
        return scored.sorted { $0.1 > $1.1 }.prefix(limit).map { (key: $0.0, score: $0.1) }
    }

    /// Makes vectors for documents it hasn't seen, for up to `budget`
    /// seconds in all, a few milliseconds at a time so a search typed
    /// meanwhile never waits for it.
    public func warm(_ keys: [(key: String, stamp: Int)], text: (String) -> String, budget: TimeInterval = 0.25) {
        let deadline = Date().addingTimeInterval(budget)
        var index = keys.startIndex
        while index < keys.endIndex, Date() < deadline {
            lock.lock()
            guard let models else { lock.unlock(); return }
            let slice = Date().addingTimeInterval(0.02)
            while index < keys.endIndex, Date() < slice {
                let (key, stamp) = keys[index]
                index += 1
                if vectors[key]?.0 == stamp { continue }
                let (words, phrase) = Self.parts(text(key))
                if let made = Self.vector(words: words, phrase: phrase, models) { vectors[key] = (stamp, made) }
            }
            lock.unlock()
        }
    }

    public func forget(key: String) { lock.withLock { _ = vectors.removeValue(forKey: key) } }

    // MARK: Passages (Remember what you read)

    /// A unit vector for one passage of a page you read, its title as the
    /// phrase. Loads the models if they aren't (they're let go again after
    /// `releaseAfter` unused). Nil when this Mac has no models or the text
    /// says nothing. Never cached here: Recall keeps its own, sealed.
    public func embed(_ text: String, title: String) -> [Float]? {
        guard load() else { return nil }
        lock.lock()
        defer { lock.unlock() }
        guard let models else { return nil }
        lastUse = Date()
        let phrase = title.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty ? String(text.prefix(Self.sentenceTextLimit)) : title
        return Self.vector(words: title + "\n" + text, phrase: phrase, models)
    }

    /// The vector a query is compared by, made the way `rank` makes it.
    public func embedQuery(_ query: String) -> [Float]? {
        guard query.count >= 3, load() else { return nil }
        lock.lock()
        defer { lock.unlock() }
        guard let models else { return nil }
        lastUse = Date()
        return Self.vector(words: query, phrase: query, models)
    }

    /// Words near each typed word in meaning ("car" → "vehicle"), for
    /// finding history whose titles use other words. Only while the models
    /// are loaded; empty otherwise.
    public func relatedWords(_ query: String, perWord: Int = 3) -> [String] {
        lock.lock()
        defer { lock.unlock() }
        guard let models else { return [] }
        lastUse = Date()
        let typed = Features.words(query, limit: 4)
        var out: [String] = []
        for word in typed {
            var added = 0
            for (neighbour, distance) in models.word.neighbors(for: word, maximumCount: perWord + 4) where distance < 0.95 && added < perWord {
                let clean = neighbour.lowercased()
                guard clean.count >= 3, clean.allSatisfy(\.isLetter), !typed.contains(clean), !out.contains(clean),
                      Features.stem(clean) != word, !clean.hasPrefix(word), !word.hasPrefix(clean) else { continue }
                out.append(clean)
                added += 1
            }
        }
        return Array(out.prefix(8))
    }
}
