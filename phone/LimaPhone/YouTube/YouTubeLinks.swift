import Foundation

/// YouTube's addresses, as Lima's bottled YouTube treats them.
enum YouTubeLinks {
    static let home = URL(string: "https://m.youtube.com/")!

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
