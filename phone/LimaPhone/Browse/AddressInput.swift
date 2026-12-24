import Foundation

/// What the address and search box does with what you typed: an address opens
/// directly, anything else searches Google (as on the Mac).
enum AddressInput {
    static func destination(for text: String) -> URL? {
        let trimmed = text.trimmingCharacters(in: .whitespacesAndNewlines)
        guard !trimmed.isEmpty else { return nil }
        if let url = address(trimmed) { return url }
        return search(trimmed)
    }

    /// Google's results for `query`.
    static func search(_ query: String) -> URL {
        var parts = URLComponents(string: "https://www.google.com/search")!
        parts.queryItems = [URLQueryItem(name: "q", value: query)]
        // URLComponents leaves "+" alone, and Google reads it as a space ("c++").
        parts.percentEncodedQuery = parts.percentEncodedQuery?.replacingOccurrences(of: "+", with: "%2B")
        return parts.url!
    }

    /// The URL in `text`, if it is one.
    static func address(_ text: String) -> URL? {
        if text.rangeOfCharacter(from: .whitespacesAndNewlines) != nil { return nil }
        let lower = text.lowercased()
        if lower.hasPrefix("http://") || lower.hasPrefix("https://") {
            guard let url = URL(string: text), url.host?.isEmpty == false else { return nil }
            return url
        }
        if lower.hasPrefix("about:") || lower.hasPrefix("mailto:") || lower.hasPrefix("tel:") {
            return URL(string: text)
        }
        if lower.range(of: #"^[a-z][a-z0-9+.-]*://"#, options: .regularExpression) != nil {
            return nil // Another app's scheme: search for it rather than leave Lima.
        }
        // localhost and IP addresses, with or without a port, are usually plain http.
        if lower.range(of: #"^(localhost|\d{1,3}(\.\d{1,3}){3})(:\d+)?([/?#].*)?$"#, options: .regularExpression) != nil {
            return URL(string: "http://\(text)")
        }
        // A host name: labels, a dot and a top-level domain of letters ("lima.dev",
        // "en.wikipedia.org/wiki/Lime"), optionally a port and a path.
        let host = #"^([a-z0-9]([a-z0-9-]*[a-z0-9])?\.)+([a-z]{2,63}|xn--[a-z0-9-]+)\.?(:\d+)?([/?#].*)?$"#
        if lower.range(of: host, options: .regularExpression) != nil,
           let url = URL(string: "https://\(text)"), url.host != nil {
            return url
        }
        return nil
    }

    /// What the address box shows for a page: the host, without "www.".
    static func displayHost(_ url: URL?) -> String {
        guard let host = url?.host(), !host.isEmpty else { return url?.absoluteString ?? "" }
        return host.hasPrefix("www.") ? String(host.dropFirst(4)) : host
    }
}
