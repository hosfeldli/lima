import Foundation
import LimaProtocol
import NaturalLanguage

/// How alike tabs are, from their titles and addresses, for Cleanup's
/// grouping. It uses the Mac's own English language model
/// (NaturalLanguage's word and sentence embeddings), on this Mac only:
/// nothing is generated, stored or sent anywhere, and it runs only when
/// Cleanup asks. When the model isn't available the browser groups tabs
/// by their addresses and words alone.
enum TabSimilarity {
    /// At most this many tabs are compared at once.
    static let limit = 200
    /// The longest text looked at for one tab.
    static let textLimit = 300

    /// Varied page titles mixed into every batch before its average is taken,
    /// so a handful of tabs are compared with each other rather than only
    /// with themselves (two vectors centred on their own mean are opposite).
    static let background = [
        "Weather forecast for the week", "Football scores and results", "Pasta recipe with tomato sauce",
        "Cheap flights and hotel deals", "Stock market news today", "Learn Python programming tutorial",
        "Running shoes for women", "Movie reviews and trailers", "Home workout routine", "Election results live",
        "Guitar chords for beginners", "Mortgage rates calculator", "Gardening tips for spring", "Photography camera review",
        "Job openings in marketing", "Science news about space", "Kids birthday party ideas", "Car insurance quotes",
        "Modern furniture for the living room", "Podcast episode about history",
    ]

    /// The models, loaded when Cleanup needs them and let go two minutes
    /// after it last did, with the vectors they made, so an idle Lima holds
    /// none of it. NaturalLanguage's models aren't safe to share across
    /// threads, so one comparison runs at a time.
    private static let lock = NSLock()
    nonisolated(unsafe) private static var loaded: (word: NLEmbedding, sentence: NLEmbedding)?
    nonisolated(unsafe) private static var unavailable = false
    nonisolated(unsafe) private static var lastUse = Date.distantPast
    static let releaseAfter: TimeInterval = 120

    /// Call with `lock` held.
    private static var models: (word: NLEmbedding, sentence: NLEmbedding)? {
        lastUse = Date()
        if let loaded { return loaded }
        if unavailable { return nil }
        guard let word = NLEmbedding.wordEmbedding(for: .english),
              let sentence = NLEmbedding.sentenceEmbedding(for: .english) else { unavailable = true; return nil }
        loaded = (word, sentence)
        scheduleRelease()
        return loaded
    }

    private static func scheduleRelease() {
        DispatchQueue.global(qos: .utility).asyncAfter(deadline: .now() + releaseAfter) {
            let again = lock.withLock { () -> Bool in
                guard loaded != nil else { return false }
                if Date().timeIntervalSince(lastUse) >= releaseAfter {
                    loaded = nil
                    cache.removeAll()
                    return false
                }
                return true
            }
            if again { scheduleRelease() }
        }
    }

    /// Lets go of the models and vectors now (tests, memory pressure).
    static func release() { lock.withLock { loaded = nil; cache.removeAll() } }

    static var isLoaded: Bool { lock.withLock { loaded != nil } }

    static var available: Bool { lock.withLock { models != nil } }

    /// Each text's two vectors, kept while the models are, so the broom's
    /// next click reads only new tabs. Titles stay in memory only.
    nonisolated(unsafe) private static var cache: [String: (word: [Double], sentence: [Double])] = [:]
    private static let cacheLimit = 2000

    private static func vectors(_ text: String, _ models: (word: NLEmbedding, sentence: NLEmbedding)) -> (word: [Double], sentence: [Double]) {
        if let known = cache[text] { return known }
        let made = (wordVector(text, models.word), models.sentence.vector(for: text) ?? [])
        if cache.count >= cacheLimit { cache.removeAll(keepingCapacity: true) }
        cache[text] = made
        return made
    }

    /// Pairwise similarity, -1…1, for each i < j in row order (0-1, 0-2, …,
    /// 1-2, …), or nil when the model isn't available.
    static func scores(_ texts: [String]) -> [Double]? {
        lock.lock()
        defer { lock.unlock() }
        guard let models else { return nil }
        let all = (texts.map { String($0.prefix(textLimit)) } + background).map { vectors($0, models) }
        let word = centred(all.map(\.word))
        let sentence = centred(all.map(\.sentence))
        var result: [Double] = []
        result.reserveCapacity(texts.count * (texts.count - 1) / 2)
        for i in 0..<texts.count {
            for j in (i + 1)..<max(i + 1, texts.count) {
                // Word meanings carry the topic; the sentence model, the phrasing.
                let value = 0.65 * cosine(word[i], word[j]) + 0.35 * cosine(sentence[i], sentence[j])
                result.append((value * 1000).rounded() / 1000)
            }
        }
        return result
    }

    /// The average of a text's word vectors (words of three letters or more).
    static func wordVector(_ text: String, _ model: NLEmbedding) -> [Double] {
        var sum = [Double](repeating: 0, count: model.dimension)
        var count = 0.0
        let tokenizer = NLTokenizer(unit: .word)
        tokenizer.string = text
        tokenizer.enumerateTokens(in: text.startIndex..<text.endIndex) { range, _ in
            let word = text[range].lowercased()
            if word.count > 2, let vector = model.vector(for: word) {
                for index in vector.indices { sum[index] += vector[index] }
                count += 1
            }
            return true
        }
        return count > 0 ? sum.map { $0 / count } : []
    }

    /// Each vector less the batch's average, which takes out what every
    /// title shares and leaves what tells them apart.
    static func centred(_ vectors: [[Double]]) -> [[Double]] {
        let present = vectors.filter { !$0.isEmpty }
        guard let size = present.first?.count else { return vectors }
        var mean = [Double](repeating: 0, count: size)
        for vector in present where vector.count == size {
            for index in 0..<size { mean[index] += vector[index] / Double(present.count) }
        }
        return vectors.map { $0.count == size ? zip($0, mean).map { $0 - $1 } : [] }
    }

    static func cosine(_ a: [Double], _ b: [Double]) -> Double {
        guard !a.isEmpty, a.count == b.count else { return 0 }
        var dot = 0.0, left = 0.0, right = 0.0
        for index in a.indices {
            dot += a[index] * b[index]
            left += a[index] * a[index]
            right += b[index] * b[index]
        }
        return left > 0 && right > 0 ? dot / (left * right).squareRoot() : 0
    }
}

extension Runtime {
    func registerTabSimilarity() {
        // Browser only: Cleanup in a normal window sends its tabs' titles and
        // addresses; private windows never ask.
        register("tabs.similarity") { params, context in
            guard context.origin == .browser else { throw BridgeError(.notAuthorized, "Only Lima's Cleanup compares tabs.") }
            let texts = (params?["texts"]?.arrayValue ?? []).compactMap(\.stringValue)
            guard texts.count <= TabSimilarity.limit else { throw BridgeError(.badRequest, "Too many tabs to compare at once.") }
            // No texts: just get the model ready (the broom's pointer is on it).
            guard texts.count >= 2, let scores = TabSimilarity.scores(texts) else {
                return .object(["available": .bool(TabSimilarity.available && texts.count >= 2), "scores": .array([])])
            }
            return .object(["available": .bool(true), "scores": .array(scores.map { .number($0) })])
        }
    }
}
