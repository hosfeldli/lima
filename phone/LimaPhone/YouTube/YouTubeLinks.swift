import Foundation

/// YouTube's addresses, as Lima's bottled YouTube treats them.
enum YouTubeLinks {
    static let home = URL(string: "https://m.youtube.com/")!

    /// Where YouTube's own tabs and menus went, in the bar's list (YouTubePanel).
    enum Place: String, CaseIterable, Identifiable {
        case home, subscriptions, you, history, later
        var id: Self { self }

        var title: String {
            switch self {
            case .home: "Home"
            case .subscriptions: "Subscriptions"
            case .you: "You"
            case .history: "History"
            case .later: "Watch Later"
            }
        }
        var symbol: String {
            switch self {
            case .home: "house"
            case .subscriptions: "rectangle.stack"
            case .you: "person.crop.circle"
            case .history: "clock.arrow.circlepath"
            case .later: "clock"
            }
        }
        var url: URL {
            switch self {
            case .home: YouTubeLinks.home
            case .subscriptions: URL(string: "https://m.youtube.com/feed/subscriptions")!
            case .you: URL(string: "https://m.youtube.com/feed/library")!
            case .history: URL(string: "https://m.youtube.com/feed/history")!
            case .later: URL(string: "https://m.youtube.com/playlist?list=WL")!
            }
        }

        /// The place an address is, if it's one of them.
        static func of(_ url: URL?) -> Place? {
            guard let url, isYouTube(url) else { return nil }
            switch url.path() {
            case "", "/": return .home
            case "/feed/subscriptions": return .subscriptions
            case "/feed/library", "/feed/you": return .you
            case "/feed/history": return .history
            case "/playlist": return query("list", in: url) == "WL" ? .later : nil
            default: return nil
            }
        }
    }

    /// YouTube's results for `text`.
    static func search(_ text: String) -> URL? {
        let words = text.trimmingCharacters(in: .whitespacesAndNewlines)
        guard !words.isEmpty, var parts = URLComponents(string: "https://m.youtube.com/results") else { return nil }
        parts.queryItems = [URLQueryItem(name: "search_query", value: words)]
        // A plus would be read as a space.
        parts.percentEncodedQuery = parts.percentEncodedQuery?.replacingOccurrences(of: "+", with: "%2B")
        return parts.url
    }

    static func query(_ name: String, in url: URL?) -> String? {
        url.flatMap { URLComponents(url: $0, resolvingAgainstBaseURL: false) }?.queryItems?.first { $0.name == name }?.value
    }

    /// What the bar says for a page: its name, and a quieter line.
    static func name(_ url: URL?, title: String, playing: (id: String, title: String, channel: String)?) -> (title: String, detail: String) {
        if let playing, !playing.title.isEmpty, videoID(url) == playing.id { return (playing.title, playing.channel.isEmpty ? "YouTube" : playing.channel) }
        if let place = Place.of(url) { return (place == .home ? "Search YouTube" : place.title, place == .home ? "Home" : "YouTube") }
        if url?.path() == "/results", let words = query("search_query", in: url) { return (words.replacingOccurrences(of: "+", with: " "), "Results in YouTube") }
        let name = title.replacingOccurrences(of: " - YouTube", with: "")
        guard isYouTube(url) else { return (name.isEmpty ? "YouTube" : name, url?.host() ?? "YouTube") }
        return (name.isEmpty ? "YouTube" : name, "YouTube")
    }

    /// Whether `url` is YouTube itself (not Google sign-in or another site).
    static func isYouTube(_ url: URL?) -> Bool {
        guard let host = url?.host()?.lowercased() else { return false }
        return host == "youtube.com" || host.hasSuffix(".youtube.com") || host == "youtu.be"
    }

    /// The ID in a Shorts address: youtube.com/shorts/ID, m.youtube.com/shorts/ID?feature=share.
    static func shortsID(_ url: URL?) -> String? {
        guard let url, isYouTube(url), url.host()?.lowercased() != "youtu.be" else { return nil }
        let parts = url.path().split(separator: "/", omittingEmptySubsequences: true)
        guard parts.count >= 2, parts[0].lowercased() == "shorts" else { return nil }
        let id = String(parts[1])
        guard id.count >= 6, id.allSatisfy({ $0.isLetter || $0.isNumber || $0 == "-" || $0 == "_" }), id.allSatisfy(\.isASCII) else { return nil }
        return id
    }

    /// A Short as the ordinary watch page; nil when `url` isn't a Short.
    static func watchURL(forShorts url: URL?) -> URL? {
        guard let id = shortsID(url) else { return nil }
        return watch(id)
    }

    /// A link as Lima's YouTube opens it: a video (youtu.be, Shorts and live links too, with
    /// its time and list), a channel, a playlist, results. Nil for what isn't the YouTube
    /// you watch: Music, Studio, sign-in, a link YouTube sends on, a player in a page.
    static func inYouTube(_ url: URL?) -> URL? {
        guard let url, let scheme = url.scheme?.lowercased(), scheme == "https" || scheme == "http", let host = url.host()?.lowercased(),
              ["youtube.com", "www.youtube.com", "m.youtube.com", "youtu.be"].contains(host) else { return nil }
        let path = url.path().split(separator: "/").map(String.init)
        let id = path.first?.lowercased() == "live" && path.count == 2 && path[1].count == 11 ? path[1] : videoID(url)
        if let id, host == "youtu.be" || ["watch", "shorts", "live"].contains(path.first?.lowercased() ?? "") {
            guard let watch = watch(id), var parts = URLComponents(url: watch, resolvingAgainstBaseURL: false) else { return nil }
            parts.queryItems? += ["list", "t"].compactMap { name in query(name, in: url).map { URLQueryItem(name: name, value: $0) } }
            return parts.url
        }
        let known = ["feed", "playlist", "results", "channel", "c", "user", "hashtag", "post", "gaming"]
        guard host != "youtu.be", path.isEmpty || path[0].hasPrefix("@") || known.contains(path[0].lowercased()),
              var parts = URLComponents(url: url, resolvingAgainstBaseURL: false) else { return nil }
        parts.scheme = "https"
        parts.host = "m.youtube.com"
        return parts.url
    }

    /// A video's watch page: m.youtube.com/watch?v=ID.
    static func watch(_ id: String) -> URL? {
        var parts = URLComponents()
        parts.scheme = "https"
        parts.host = "m.youtube.com"
        parts.path = "/watch"
        parts.queryItems = [URLQueryItem(name: "v", value: id)]
        return parts.url
    }

    /// The video ID on a watch page.
    static func videoID(_ url: URL?) -> String? {
        guard let url, isYouTube(url) else { return nil }
        if url.host()?.lowercased() == "youtu.be" {
            let id = url.path().trimmingCharacters(in: CharacterSet(charactersIn: "/"))
            return id.isEmpty ? nil : id
        }
        if let id = shortsID(url) { return id }
        return URLComponents(url: url, resolvingAgainstBaseURL: false)?.queryItems?.first { $0.name == "v" }?.value
    }
}
