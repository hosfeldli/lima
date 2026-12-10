import Foundation
import LimaProtocol

/// Link previews for embeds in Notes. Most sites refuse to be framed
/// (X-Frame-Options, frame-ancestors), so Lima reads the page's own
/// metadata natively instead: title, description, site name and preview
/// image. No cookies are sent and the image is returned as a data URL, so
/// the note never loads remote content itself. The runtime fetches (no
/// cookies, 1 MB, local addresses only when asked for) and the isolated
/// helper (`Isolated.metadata`) parses the page.
actor LinkPreviews {
    static let shared = LinkPreviews()

    private var cache: [String: (at: Date, value: JSONValue)] = [:]
    private let session: URLSession = {
        let configuration = URLSessionConfiguration.ephemeral
        configuration.httpCookieAcceptPolicy = .never
        configuration.httpShouldSetCookies = false
        configuration.timeoutIntervalForRequest = 8
        configuration.timeoutIntervalForResource = 12
        configuration.httpAdditionalHeaders = [
            "User-Agent": "Mozilla/5.0 (Macintosh; Intel Mac OS X 15_0) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/18.0 Safari/605.1.15",
            "Accept": "text/html,application/xhtml+xml;q=0.9,*/*;q=0.5",
        ]
        return URLSession(configuration: configuration)
    }()

    static func allowed(_ url: URL) -> Bool {
        guard url.user == nil, url.password == nil, let host = url.host?.lowercased() else { return false }
        if url.scheme == "https" { return true }
        return url.scheme == "http" && ["localhost", "127.0.0.1", "::1", "[::1]"].contains(host)
    }

    // MARK: Where a fetch may go

    /// A name for something on this Mac or its network: localhost, .local,
    /// .internal, .lan, a single-label name, or a private, loopback,
    /// link-local, shared or multicast address.
    static func isLocal(_ host: String) -> Bool {
        let name = host.lowercased().trimmingCharacters(in: CharacterSet(charactersIn: "[]."))
        if name.isEmpty || name == "localhost" || !name.contains(".") && !name.contains(":") { return true }
        for suffix in [".localhost", ".local", ".internal", ".lan", ".home.arpa"] where name.hasSuffix(suffix) { return true }
        return isLocalAddress(name)
    }

    /// A numeric address on this Mac or its network (an IPv4-mapped IPv6
    /// address counts as its IPv4 one).
    static func isLocalAddress(_ text: String) -> Bool {
        let address = String(text.split(separator: "%", maxSplits: 1).first ?? "")
        var v4 = in_addr()
        if inet_pton(AF_INET, address, &v4) == 1 { return local(ipv4: withUnsafeBytes(of: v4.s_addr) { Array($0) }) }
        var v6 = in6_addr()
        guard inet_pton(AF_INET6, address, &v6) == 1 else { return false }
        let b = withUnsafeBytes(of: v6) { Array($0) }
        if b[0..<10].allSatisfy({ $0 == 0 }) && b[10] == 0xff && b[11] == 0xff { return local(ipv4: Array(b[12..<16])) }
        if b[0..<15].allSatisfy({ $0 == 0 }) && (b[15] == 0 || b[15] == 1) { return true }
        return b[0] & 0xfe == 0xfc || (b[0] == 0xfe && b[1] & 0xc0 == 0x80) || b[0] == 0xff
    }

    private static func local(ipv4 b: [UInt8]) -> Bool {
        b[0] == 0 || b[0] == 10 || b[0] == 127 || (b[0] == 169 && b[1] == 254) || (b[0] == 172 && (16...31).contains(b[1]))
            || (b[0] == 192 && b[1] == 168) || (b[0] == 100 && (64...127).contains(b[1])) || b[0] >= 224
    }

    /// Whether any address `host` resolves to is local (or it doesn't
    /// resolve): catches names that point at 127.0.0.1 and the numeric forms
    /// (2130706433, 0x7f.1) the resolver accepts.
    static func resolvesLocal(_ host: String) async -> Bool {
        await Task.detached { () -> Bool in
            var hints = addrinfo()
            hints.ai_socktype = SOCK_STREAM
            var result: UnsafeMutablePointer<addrinfo>?
            guard getaddrinfo(host, nil, &hints, &result) == 0, let first = result else { return true }
            defer { freeaddrinfo(first) }
            var node: UnsafeMutablePointer<addrinfo>? = first
            while let entry = node {
                if let address = entry.pointee.ai_addr {
                    var buffer = [CChar](repeating: 0, count: Int(NI_MAXHOST))
                    guard getnameinfo(address, entry.pointee.ai_addrlen, &buffer, socklen_t(buffer.count), nil, 0, NI_NUMERICHOST) == 0 else { return true }
                    if isLocalAddress(String(cString: buffer)) { return true }
                }
                node = entry.pointee.ai_next
            }
            return false
        }.value
    }

    /// Lima may fetch `url` (the first address, each redirect, a page's
    /// preview image). Something on this Mac or its network is fetched only
    /// when you asked for a local address yourself (`localAllowed`), never
    /// because a remote page or redirect pointed there.
    static func permits(_ url: URL, localAllowed: Bool) async -> Bool {
        guard allowed(url), let host = url.host else { return false }
        if localAllowed { return true }
        if isLocal(host) { return false }
        return !(await resolvesLocal(host.trimmingCharacters(in: CharacterSet(charactersIn: "[]"))))
    }

    /// Checks every redirect the way the first address was checked.
    final class RedirectGuard: NSObject, URLSessionTaskDelegate, @unchecked Sendable {
        let localAllowed: Bool
        init(localAllowed: Bool) { self.localAllowed = localAllowed }
        func urlSession(_ session: URLSession, task: URLSessionTask, willPerformHTTPRedirection response: HTTPURLResponse,
                        newRequest request: URLRequest) async -> URLRequest? {
            guard let url = request.url, await LinkPreviews.permits(url, localAllowed: localAllowed) else { return nil }
            return request
        }
    }

    /// The message a local address is refused with when nobody asked for
    /// it; the Notebook shows "Load Preview" when it sees it.
    static let localRefusal = "Lima doesn't fetch addresses on this Mac or its network unless you ask for one."

    /// `local`: you asked for this address yourself (Load Preview on an
    /// embed). Without it, an embed pointing at this Mac or its network (one
    /// an app could have written into a note) isn't fetched.
    func preview(_ address: String, local: Bool = false) async throws -> JSONValue {
        guard let url = URL(string: address), Self.allowed(url) else {
            throw BridgeError(.badRequest, "Lima previews HTTPS pages and local previews only.")
        }
        let localAllowed = local && Self.isLocal(url.host ?? "")
        if let hit = cache[url.absoluteString], Date().timeIntervalSince(hit.at) < 1800, localAllowed || !Self.isLocal(url.host ?? "") {
            return hit.value
        }
        let (data, response) = try await fetch(url, limit: 1_000_000, localAllowed: localAllowed)
        let final = response.url ?? url
        let type = (response as? HTTPURLResponse)?.value(forHTTPHeaderField: "Content-Type")?.lowercased() ?? ""
        var result: [String: JSONValue] = ["url": .string(url.absoluteString), "site": .string(final.host ?? url.host ?? "")]
        if type.hasPrefix("image/") {
            result["title"] = .string(final.lastPathComponent)
            result["image"] = .string("data:\(type.split(separator: ";").first ?? "image/png");base64,\(data.base64EncodedString())")
        } else {
            // Fetched here with limits; parsed in the isolated helper.
            let meta: [String: String]
            do { meta = try await Isolated.metadata(data) } catch let failure as Isolated.Failure { throw failure.bridge }
            result["title"] = .string(meta["og:title"] ?? meta["twitter:title"] ?? meta["title"] ?? final.host ?? "")
            if let description = meta["og:description"] ?? meta["twitter:description"] ?? meta["description"] {
                result["description"] = .string(String(description.prefix(400)))
            }
            if let site = meta["og:site_name"] { result["site"] = .string(site) }
            if let image = meta["og:image"] ?? meta["og:image:url"] ?? meta["twitter:image"],
               let imageURL = URL(string: image, relativeTo: final)?.absoluteURL, Self.allowed(imageURL),
               let (bytes, imageResponse) = try? await fetch(imageURL, limit: 1_500_000, localAllowed: localAllowed),
               let mime = (imageResponse as? HTTPURLResponse)?.value(forHTTPHeaderField: "Content-Type")?.split(separator: ";").first,
               mime.hasPrefix("image/"), mime != "image/svg+xml" {
                result["image"] = .string("data:\(mime);base64,\(bytes.base64EncodedString())")
            }
        }
        let value = JSONValue.object(result)
        cache[url.absoluteString] = (Date(), value)
        if cache.count > 200 { cache.removeAll() }
        return value
    }

    /// The same cookie-less fetch, for note images and PDFs. A local address
    /// is fetched only when it's the one you asked for (`local`); anything an
    /// app connected over MCP asks for passes false, so neither the address
    /// nor a redirect may reach this Mac or its network.
    func fetchData(_ url: URL, limit: Int, local: Bool) async throws -> (Data, URLResponse) {
        try await fetch(url, limit: limit, localAllowed: local && Self.isLocal(url.host ?? ""))
    }

    private func fetch(_ url: URL, limit: Int, localAllowed: Bool) async throws -> (Data, URLResponse) {
        guard await Self.permits(url, localAllowed: localAllowed) else {
            throw BridgeError(.badRequest, Self.localRefusal)
        }
        let (bytes, response) = try await session.bytes(from: url, delegate: RedirectGuard(localAllowed: localAllowed))
        // A refused redirect ends here as its own 3xx answer.
        if let status = (response as? HTTPURLResponse)?.statusCode, !(200..<300).contains(status) {
            throw BridgeError(.badRequest, "The site answered with HTTP \(status).")
        }
        var data = Data()
        for try await byte in bytes {
            data.append(byte)
            if data.count >= limit { break }
        }
        return (data, response)
    }

    /// `<title>` and `<meta name|property=… content=…>` values, decoded.
    static func metadata(_ html: String) -> [String: String] {
        let head = String((html.range(of: "</head>", options: .caseInsensitive).map { html[..<$0.lowerBound] } ?? html[...]).prefix(400_000))
        var values: [String: String] = [:]
        if let title = head.range(of: #"<title[^>]*>([\s\S]*?)</title>"#, options: [.regularExpression, .caseInsensitive]) {
            let inner = head[title].replacingOccurrences(of: #"<[^>]+>"#, with: "", options: .regularExpression)
            values["title"] = decode(inner)
        }
        guard let tag = try? NSRegularExpression(pattern: #"<meta\s+[^>]*>"#, options: .caseInsensitive),
              let attribute = try? NSRegularExpression(pattern: #"([a-zA-Z:-]+)\s*=\s*("[^"]*"|'[^']*'|[^\s>]+)"#) else { return values }
        let range = NSRange(head.startIndex..., in: head)
        for match in tag.matches(in: head, range: range) {
            guard let tagRange = Range(match.range, in: head) else { continue }
            let text = String(head[tagRange])
            var attributes: [String: String] = [:]
            for pair in attribute.matches(in: text, range: NSRange(text.startIndex..., in: text)) {
                guard let key = Range(pair.range(at: 1), in: text), let raw = Range(pair.range(at: 2), in: text) else { continue }
                attributes[text[key].lowercased()] = String(text[raw]).trimmingCharacters(in: CharacterSet(charactersIn: "\"'"))
            }
            guard let name = (attributes["property"] ?? attributes["name"])?.lowercased(), let content = attributes["content"],
                  values[name] == nil else { continue }
            values[name] = decode(content)
        }
        return values
    }

    static func decode(_ text: String) -> String {
        var value = text
        for (entity, character) in [("&amp;", "&"), ("&quot;", "\""), ("&#39;", "'"), ("&apos;", "'"), ("&lt;", "<"), ("&gt;", ">"), ("&nbsp;", " ")] {
            value = value.replacingOccurrences(of: entity, with: character)
        }
        if let numeric = try? NSRegularExpression(pattern: #"&#(x?)([0-9a-fA-F]+);"#) {
            for match in numeric.matches(in: value, range: NSRange(value.startIndex..., in: value)).reversed() {
                guard let whole = Range(match.range, in: value), let digits = Range(match.range(at: 2), in: value) else { continue }
                let hex = Range(match.range(at: 1), in: value).map { !value[$0].isEmpty } ?? false
                if let code = UInt32(value[digits], radix: hex ? 16 : 10), let scalar = Unicode.Scalar(code) {
                    value.replaceSubrange(whole, with: String(Character(scalar)))
                }
            }
        }
        return value.split(whereSeparator: \.isWhitespace).joined(separator: " ")
    }
}
