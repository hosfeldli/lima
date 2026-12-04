import Foundation

/// One thing a model can learn from: a site, a word in a title, a word in an
/// address. `key` is stable ("site:github.com", "word:recipe"); `weight` is
/// how much it says compared with the others.
public struct Feature: Equatable, Sendable {
    public var key: String
    public var weight: Double

    public init(_ key: String, _ weight: Double) {
        self.key = key
        self.weight = weight
    }
}

/// Turns tabs, queries and notes into features. Deterministic and small:
/// no model, no network, just the words already on screen.
public enum Features {
    static let stop: Set<String> = Set("""
    the and for with how what why when where who your you this that from are was were new best top about into page home
    official site online free more all our its has have will can not but use using get one two three four five six seven eight nine ten
    here there out over under after before than then them they their his her him she yes off per via any each most some such only
    also just like make made way ways day days week weeks year years today now time times guide review reviews video videos watch photo
    photos news blog post posts article articles story stories read login sign signin account dashboard settings search results untitled
    tab loading inbox open view item items list lists amp com org net www html htm php index http https beginner beginners learn
    learning tutorial introduction intro help classic cheap study plan tips right need want
    """.split(whereSeparator: \.isWhitespace).map(String.init))

    /// Lowercased words of three letters or more, without filler, folded
    /// to a simple stem ("recipes" → "recipe"), in order, each once.
    public static func words(_ text: String, limit: Int = 24) -> [String] {
        var seen = Set<String>()
        var out: [String] = []
        for raw in text.lowercased().split(whereSeparator: { !$0.isLetter && !$0.isNumber }) {
            let word = stem(String(raw))
            guard word.count >= 3, word.count <= 30, !stop.contains(word), word.contains(where: \.isLetter), seen.insert(word).inserted else { continue }
            out.append(word)
            if out.count >= limit { break }
        }
        return out
    }

    static func stem(_ word: String) -> String {
        if word.count > 4, word.hasSuffix("ies") { return String(word.dropLast(3)) + "y" }
        if word.count > 3, word.hasSuffix("s"), !word.hasSuffix("ss"), !word.hasSuffix("us"), !word.hasSuffix("is") { return String(word.dropLast()) }
        return word
    }

    /// The address's host without "www.", lowercased, or "".
    public static func host(_ url: String) -> String {
        guard let parsed = URL(string: url), let scheme = parsed.scheme?.lowercased(), ["http", "https"].contains(scheme),
              var host = parsed.host?.lowercased() else { return "" }
        if host.hasPrefix("www.") { host.removeFirst(4) }
        return host
    }

    /// A tab: its site (strongest), the words of its title, and the words
    /// in its address's path (weakest). The site's own name in the title
    /// says nothing the site doesn't.
    public static func tab(url: String, title: String) -> [Feature] {
        let host = host(url)
        // Only web pages: Lima's own pages and blank tabs teach nothing.
        guard !host.isEmpty else { return [] }
        var out = [Feature("site:\(host)", 1)]
        let siteWords = Set(host.split(separator: ".").flatMap { [String($0), stem(String($0))] })
        let titleWords = words(title, limit: 8).filter { !siteWords.contains($0) }
        out += titleWords.map { Feature("word:\($0)", 0.6) }
        if let path = URL(string: url)?.path.removingPercentEncoding {
            let seen = Set(titleWords)
            out += words(path.replacingOccurrences(of: "-", with: " ").replacingOccurrences(of: "_", with: " "), limit: 6)
                .filter { !seen.contains($0) && !siteWords.contains($0) && $0.count <= 20 && !$0.contains(where: \.isNumber) }
                .map { Feature("path:\($0)", 0.3) }
        }
        return out
    }

    /// A note: words from its title count more than words from its text.
    public static func note(title: String, body: String) -> [Feature] {
        let titleWords = words(title, limit: 8)
        let seen = Set(titleWords)
        let bodyWords = words(String(body.prefix(1_200)), limit: 10).filter { !seen.contains($0) }
        return titleWords.map { Feature("word:\($0)", 0.8) } + bodyWords.map { Feature("word:\($0)", 0.3) }
    }

    /// What a search or command query is about: its words, lowercased, in
    /// order (so "GitHub " and "github" are the same query).
    public static func query(_ text: String) -> String {
        String(text.lowercased().split(whereSeparator: { !$0.isLetter && !$0.isNumber }).joined(separator: " ").prefix(256))
    }

    /// How a feature reads in "What Lima has learned".
    public static func readable(_ key: String) -> String {
        if key.hasPrefix("site:") { return String(key.dropFirst(5)) }
        if key.hasPrefix("word:") { return "“\(key.dropFirst(5))”" }
        if key.hasPrefix("path:") { return "“\(key.dropFirst(5))” in the address" }
        if key.hasPrefix("query:") { return "“\(key.dropFirst(6))”" }
        return key
    }
}
