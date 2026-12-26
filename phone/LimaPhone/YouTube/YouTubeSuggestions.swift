import Foundation

/// What YouTube's own search box suggests as you type. Asked without YouTube's sign-in
/// or cookies, only while you type in YouTube's bar.
enum YouTubeSuggestions {
    private static let session: URLSession = {
        let config = URLSessionConfiguration.ephemeral
        config.httpCookieStorage = nil
        config.timeoutIntervalForRequest = 4
        return URLSession(configuration: config)
    }()

    static func url(for text: String) -> URL? {
        guard let search = YouTubeLinks.search(text), let words = URLComponents(url: search, resolvingAgainstBaseURL: false)?.percentEncodedQuery else { return nil }
        return URL(string: "https://suggestqueries.google.com/complete/search?client=firefox&ds=yt&ie=utf-8&oe=utf-8&" + words.replacingOccurrences(of: "search_query=", with: "q="))
    }

    /// `["typed", ["first", "second", …], …]`; the words you typed aren't suggested back.
    static func read(_ data: Data, typed: String, limit: Int = 6) -> [String] {
        guard let answer = try? JSONSerialization.jsonObject(with: data) as? [Any], answer.count > 1, let words = answer[1] as? [String] else { return [] }
        return Array(words.filter { !$0.isEmpty && $0.caseInsensitiveCompare(typed) != .orderedSame }.prefix(limit))
    }

    static func fetch(_ text: String) async -> [String] {
        guard let url = url(for: text), let (data, _) = try? await session.data(from: url) else { return [] }
        return read(data, typed: text)
    }
}
