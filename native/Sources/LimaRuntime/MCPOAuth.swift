import CryptoKit
import Darwin
import Foundation
import LimaProtocol
import LimaStorage
import Security

/// Signing in to a remote MCP server Lima already connects to (connections
/// saved before Lima 6.1, used from ⌘K and Automations), with OAuth 2.1 and
/// PKCE as the MCP authorization spec asks:
///
/// 1. **Discovery.** The server's protected-resource metadata (RFC 9728),
///    from its `WWW-Authenticate` header or `/.well-known/oauth-protected-resource`,
///    names its authorization server; that server's metadata (RFC 8414, or
///    OpenID discovery) gives the endpoints. Only HTTPS endpoints are
///    trusted, and the authorization server must support S256 PKCE.
/// 2. **Registration.** A server that offers dynamic client registration
///    (RFC 7591) gets Lima registered as a public client; otherwise Lima uses
///    the client id you gave.
/// 3. **Authorization.** Lima opens the sign-in page in a tab, with a fresh
///    PKCE verifier, `state` and the `resource` indicator (RFC 8707). The
///    answer comes back to a one-time listener on 127.0.0.1 (RFC 8252), open
///    only while you sign in (at most ten minutes).
/// 4. **Tokens.** The code is exchanged for tokens, kept in Lima's secrets
///    store (a sealed file of its own, never the Keychain), and refreshed when they expire.
enum MCPOAuth {
    typealias Fetch = @Sendable (URLRequest) async throws -> (Data, HTTPURLResponse)

    struct Metadata: Codable, Sendable, Equatable {
        var issuer: String
        var authorizationEndpoint: URL
        var tokenEndpoint: URL
        var registrationEndpoint: URL?
        var scopes: [String]
    }

    /// What the secrets store keeps for a signed-in connection.
    struct Tokens: Codable, Sendable, Equatable {
        var accessToken: String
        var refreshToken: String?
        var expiresAt: Double?
        var clientID: String
        var tokenEndpoint: URL
        var resource: String
        var scope: String?

        func fresh(now: Date = Date()) -> Bool {
            guard let expiresAt else { return true }
            return expiresAt - 60_000 > now.timeIntervalSince1970 * 1000
        }
    }

    /// A sign-in waiting for its answer.
    struct Pending: Sendable {
        var connection: String
        var verifier: String
        var state: String
        var clientID: String
        var redirect: String
        var metadata: Metadata
        var resource: String
        var started: Date
    }

    static let pendingFor: TimeInterval = 600

    // MARK: PKCE

    static func base64URL(_ data: Data) -> String {
        data.base64EncodedString().replacingOccurrences(of: "+", with: "-").replacingOccurrences(of: "/", with: "_")
            .replacingOccurrences(of: "=", with: "")
    }

    static func randomToken(bytes: Int = 32) -> String {
        var data = Data(count: bytes)
        _ = data.withUnsafeMutableBytes { SecRandomCopyBytes(kSecRandomDefault, bytes, $0.baseAddress!) }
        return base64URL(data)
    }

    /// The S256 challenge for a verifier (RFC 7636).
    static func challenge(_ verifier: String) -> String {
        base64URL(Data(SHA256.hash(data: Data(verifier.utf8))))
    }

    // MARK: Discovery

    static func secure(_ text: String?) -> URL? {
        guard let text, let url = URL(string: text), url.scheme == "https", url.host?.isEmpty == false, url.user == nil else { return nil }
        return url
    }

    /// `resource_metadata="…"` from a `WWW-Authenticate: Bearer …` header.
    static func resourceMetadataURL(_ header: String?) -> URL? {
        guard let header, let range = header.range(of: #"resource_metadata="([^"]+)""#, options: .regularExpression) else { return nil }
        let value = header[range].dropFirst("resource_metadata=\"".count).dropLast()
        return secure(String(value))
    }

    /// Well-known locations for a URL's path: path-specific first, then the root.
    static func wellKnown(_ name: String, for url: URL) -> [URL] {
        guard var parts = URLComponents(url: url, resolvingAgainstBaseURL: false) else { return [] }
        let path = parts.path == "/" ? "" : parts.path
        parts.query = nil
        parts.fragment = nil
        var found: [URL] = []
        for suffix in path.isEmpty ? [""] : [path, ""] {
            parts.path = "/.well-known/\(name)\(suffix)"
            if let url = parts.url { found.append(url) }
        }
        return found
    }

    static func json(_ url: URL, fetch: Fetch) async throws -> JSONValue? {
        var request = URLRequest(url: url, timeoutInterval: 15)
        request.setValue("application/json", forHTTPHeaderField: "Accept")
        request.httpShouldHandleCookies = false
        let (data, response) = try await fetch(request)
        guard (200...299).contains(response.statusCode), data.count <= 256_000 else { return nil }
        return try? JSONDecoder().decode(JSONValue.self, from: data)
    }

    /// Two identifiers are the same, but for one trailing slash on an empty
    /// path (`https://auth.example` and `https://auth.example/`).
    static func sameIdentifier(_ a: String, _ b: String) -> Bool {
        func normal(_ text: String) -> String {
            guard let url = URL(string: text), url.path.isEmpty || url.path == "/", url.query == nil, url.fragment == nil else { return text }
            return text.hasSuffix("/") ? String(text.dropLast()) : text
        }
        return a == b || normal(a) == normal(b)
    }

    /// Whether protected-resource metadata's `resource` is this MCP endpoint:
    /// the endpoint itself (without query or fragment), or its origin when
    /// the server names its whole host as the resource. Always HTTPS.
    static func resourceMatches(_ resource: String, endpoint: URL) -> Bool {
        guard let named = secure(resource), named.query == nil, named.fragment == nil,
              var parts = URLComponents(url: endpoint, resolvingAgainstBaseURL: false) else { return false }
        parts.query = nil
        parts.fragment = nil
        let path = parts.path
        parts.path = ""
        guard let origin = parts.string else { return false }
        let trimmed = { (text: String) in text.hasSuffix("/") ? String(text.dropLast()) : text }
        return [origin, origin + path].map(trimmed).contains(trimmed(resource))
    }

    /// Finds the authorization server for an MCP endpoint and its metadata.
    static func discover(endpoint: URL, fetch: Fetch) async throws -> (Metadata, resource: String) {
        // Ask the server without a token: a 401 names its resource metadata.
        var probe = URLRequest(url: endpoint, timeoutInterval: 15)
        probe.httpMethod = "POST"
        probe.setValue("application/json", forHTTPHeaderField: "Content-Type")
        probe.setValue("application/json, text/event-stream", forHTTPHeaderField: "Accept")
        probe.httpBody = Data(#"{"jsonrpc":"2.0","id":"lima-probe","method":"ping"}"#.utf8)
        let named = (try? await fetch(probe)).flatMap { resourceMetadataURL($0.1.value(forHTTPHeaderField: "WWW-Authenticate")) }
        var resourceMetadata: JSONValue?
        for url in (named.map { [$0] } ?? []) + wellKnown("oauth-protected-resource", for: endpoint) {
            if let found = try await json(url, fetch: fetch), found["authorization_servers"] != nil { resourceMetadata = found; break }
        }
        guard let resourceMetadata, let serverText = resourceMetadata["authorization_servers"]?.arrayValue?.first?.stringValue,
              let server = secure(serverText) else {
            throw BridgeError(.badRequest, "This server doesn't offer sign-in (it publishes no OAuth metadata). Use a token from the server instead.")
        }
        // RFC 9728 §3.3: the metadata must be about this server. A resource
        // naming somewhere else would have Lima ask for tokens meant for it.
        let resource = resourceMetadata["resource"]?.stringValue ?? endpoint.absoluteString
        guard resourceMatches(resource, endpoint: endpoint) else {
            throw BridgeError(.badRequest, "This server's sign-in details are for a different address, so Lima won't sign in with them.")
        }
        var metadata: JSONValue?
        for url in wellKnown("oauth-authorization-server", for: server) + wellKnown("openid-configuration", for: server) {
            if let found = try await json(url, fetch: fetch), found["token_endpoint"] != nil { metadata = found; break }
        }
        guard let metadata, let authorize = secure(metadata["authorization_endpoint"]?.stringValue),
              let token = secure(metadata["token_endpoint"]?.stringValue) else {
            throw BridgeError(.badRequest, "The server's sign-in service didn't describe itself. Try again later.")
        }
        // RFC 8414 §3.3 (and OpenID Discovery §4.3): the service must name
        // itself as the issuer Lima asked about.
        guard let issuer = metadata["issuer"]?.stringValue, sameIdentifier(issuer, serverText) else {
            throw BridgeError(.badRequest, "The server's sign-in service named itself as someone else, so Lima won't sign in with it.")
        }
        // OAuth 2.1 needs PKCE with S256; a server that doesn't say it supports
        // it isn't trusted with your sign-in.
        guard (metadata["code_challenge_methods_supported"]?.arrayValue ?? []).contains(.string("S256")) else {
            throw BridgeError(.badRequest, "The server's sign-in service doesn't support PKCE, so Lima won't sign in with it.")
        }
        let scopes = (resourceMetadata["scopes_supported"]?.arrayValue ?? metadata["scopes_supported"]?.arrayValue ?? []).compactMap(\.stringValue)
        return (Metadata(issuer: issuer, authorizationEndpoint: authorize, tokenEndpoint: token,
                         registrationEndpoint: secure(metadata["registration_endpoint"]?.stringValue), scopes: Array(scopes.prefix(20))), resource)
    }

    /// Registers Lima as a public client (RFC 7591) and returns its client id.
    static func register(_ metadata: Metadata, redirect: String, fetch: Fetch) async throws -> String {
        guard let endpoint = metadata.registrationEndpoint else {
            throw BridgeError(.badRequest, "This server needs a client id to sign in, and doesn't let apps register one.")
        }
        var request = URLRequest(url: endpoint, timeoutInterval: 15)
        request.httpMethod = "POST"
        request.setValue("application/json", forHTTPHeaderField: "Content-Type")
        request.httpBody = try JSONEncoder().encode(JSONValue.object([
            "client_name": .string("Lima"), "redirect_uris": .array([.string(redirect)]), "token_endpoint_auth_method": .string("none"),
            "grant_types": .array([.string("authorization_code"), .string("refresh_token")]), "response_types": .array([.string("code")]),
        ]))
        let (data, response) = try await fetch(request)
        guard (200...299).contains(response.statusCode), let body = try? JSONDecoder().decode(JSONValue.self, from: data),
              let client = body["client_id"]?.stringValue, !client.isEmpty else {
            throw BridgeError(.badRequest, "The server didn't register Lima for sign-in (HTTP \(response.statusCode)).")
        }
        return client
    }

    /// The sign-in page address for a pending sign-in.
    static func authorizationURL(_ pending: Pending) -> URL {
        var parts = URLComponents(url: pending.metadata.authorizationEndpoint, resolvingAgainstBaseURL: false)!
        var items = parts.queryItems ?? []
        items += [URLQueryItem(name: "response_type", value: "code"), URLQueryItem(name: "client_id", value: pending.clientID),
                  URLQueryItem(name: "redirect_uri", value: pending.redirect), URLQueryItem(name: "state", value: pending.state),
                  URLQueryItem(name: "code_challenge", value: challenge(pending.verifier)), URLQueryItem(name: "code_challenge_method", value: "S256"),
                  URLQueryItem(name: "resource", value: pending.resource)]
        if !pending.metadata.scopes.isEmpty { items.append(URLQueryItem(name: "scope", value: pending.metadata.scopes.joined(separator: " "))) }
        parts.queryItems = items
        return parts.url!
    }

    static func form(_ fields: [String: String]) -> Data {
        var allowed = CharacterSet.alphanumerics
        allowed.insert(charactersIn: "-._~")
        return Data(fields.sorted { $0.key < $1.key }.map { key, value in
            "\(key)=\(value.addingPercentEncoding(withAllowedCharacters: allowed) ?? "")"
        }.joined(separator: "&").utf8)
    }

    /// Posts to the token endpoint: a code exchange or a refresh.
    static func tokenRequest(_ endpoint: URL, fields: [String: String], previous: Tokens?, clientID: String, resource: String,
                             fetch: Fetch, now: Date = Date()) async throws -> Tokens {
        var request = URLRequest(url: endpoint, timeoutInterval: 20)
        request.httpMethod = "POST"
        request.setValue("application/x-www-form-urlencoded", forHTTPHeaderField: "Content-Type")
        request.setValue("application/json", forHTTPHeaderField: "Accept")
        request.httpBody = form(fields)
        let (data, response) = try await fetch(request)
        guard let body = try? JSONDecoder().decode(JSONValue.self, from: data) else {
            throw BridgeError(.badRequest, "The sign-in service sent an answer Lima couldn't read (HTTP \(response.statusCode)).")
        }
        guard (200...299).contains(response.statusCode), let access = body["access_token"]?.stringValue, !access.isEmpty,
              (body["token_type"]?.stringValue ?? "bearer").lowercased() == "bearer" else {
            let reason = body["error_description"]?.stringValue ?? body["error"]?.stringValue ?? "HTTP \(response.statusCode)"
            throw BridgeError(.notAuthorized, "Sign-in didn't finish: \(reason.prefix(200)).")
        }
        let expires = body["expires_in"]?.doubleValue.map { now.timeIntervalSince1970 * 1000 + $0 * 1000 }
        return Tokens(accessToken: access, refreshToken: body["refresh_token"]?.stringValue ?? previous?.refreshToken, expiresAt: expires,
                      clientID: clientID, tokenEndpoint: endpoint, resource: resource, scope: body["scope"]?.stringValue ?? previous?.scope)
    }

    static func exchange(_ pending: Pending, code: String, fetch: Fetch, now: Date = Date()) async throws -> Tokens {
        try await tokenRequest(pending.metadata.tokenEndpoint, fields: [
            "grant_type": "authorization_code", "code": code, "redirect_uri": pending.redirect, "client_id": pending.clientID,
            "code_verifier": pending.verifier, "resource": pending.resource,
        ], previous: nil, clientID: pending.clientID, resource: pending.resource, fetch: fetch, now: now)
    }

    static func refresh(_ tokens: Tokens, fetch: Fetch, now: Date = Date()) async throws -> Tokens {
        guard let refresh = tokens.refreshToken else { throw BridgeError(.notAuthorized, "Your sign-in expired. Sign in again in Settings → Integrations.") }
        return try await tokenRequest(tokens.tokenEndpoint, fields: [
            "grant_type": "refresh_token", "refresh_token": refresh, "client_id": tokens.clientID, "resource": tokens.resource,
        ], previous: tokens, clientID: tokens.clientID, resource: tokens.resource, fetch: fetch, now: now)
    }

    static let urlSessionFetch: Fetch = { request in
        let config = URLSessionConfiguration.ephemeral
        config.httpCookieStorage = nil
        config.httpShouldSetCookies = false
        config.urlCache = nil
        let (data, response) = try await URLSession(configuration: config).data(for: request)
        guard let http = response as? HTTPURLResponse else { throw BridgeError(.badRequest, "The server didn't answer over HTTP.") }
        return (data, http)
    }
}

/// Where signed-in connections' tokens live: Lima's secrets store
/// (`mcp.oauth/<id>`), beside the bearer tokens. Tests use memory.
protocol MCPTokenStore: Sendable {
    func read(_ id: String) -> MCPOAuth.Tokens?
    func write(_ tokens: MCPOAuth.Tokens, id: String) throws
    func remove(_ id: String)
}

struct SecretTokenStore: MCPTokenStore {
    static let prefix = "mcp.oauth/"
    let secrets: SecretStore

    func read(_ id: String) -> MCPOAuth.Tokens? {
        guard let data = try? secrets.get(Self.prefix + id) else { return nil }
        return try? JSONDecoder().decode(MCPOAuth.Tokens.self, from: data)
    }

    func write(_ tokens: MCPOAuth.Tokens, id: String) throws {
        do { try secrets.set(try JSONEncoder().encode(tokens), for: Self.prefix + id) }
        catch { throw BridgeError(.internalError, "Lima couldn't save your sign-in.") }
    }

    func remove(_ id: String) { try? secrets.set(nil as Data?, for: Self.prefix + id) }
}

final class MemoryTokenStore: MCPTokenStore, @unchecked Sendable {
    private let lock = NSLock()
    private var tokens: [String: MCPOAuth.Tokens] = [:]
    func read(_ id: String) -> MCPOAuth.Tokens? { lock.withLock { tokens[id] } }
    func write(_ tokens: MCPOAuth.Tokens, id: String) throws { lock.withLock { self.tokens[id] = tokens } }
    func remove(_ id: String) { lock.withLock { tokens[id] = nil } }
}

/// The one-time answer listener on 127.0.0.1: accepts the sign-in page's
/// redirect (`GET /callback?code=…&state=…`), tells the browser tab it can
/// close, and stops. Open only while a sign-in waits.
final class MCPOAuthListener: @unchecked Sendable {
    let port: UInt16
    private let socket: Int32
    private let lock = NSLock()
    private var closed = false

    init() throws {
        let fd = Darwin.socket(AF_INET, SOCK_STREAM, 0)
        guard fd >= 0 else { throw BridgeError(.internalError, "Lima couldn't wait for the sign-in.") }
        var address = sockaddr_in()
        address.sin_family = sa_family_t(AF_INET)
        address.sin_addr.s_addr = inet_addr("127.0.0.1")
        address.sin_port = 0
        let bound = withUnsafePointer(to: &address) { $0.withMemoryRebound(to: sockaddr.self, capacity: 1) { bind(fd, $0, socklen_t(MemoryLayout<sockaddr_in>.size)) } }
        guard bound == 0, listen(fd, 4) == 0 else { Darwin.close(fd); throw BridgeError(.internalError, "Lima couldn't wait for the sign-in.") }
        var length = socklen_t(MemoryLayout<sockaddr_in>.size)
        _ = withUnsafeMutablePointer(to: &address) { $0.withMemoryRebound(to: sockaddr.self, capacity: 1) { getsockname(fd, $0, &length) } }
        socket = fd
        port = UInt16(bigEndian: address.sin_port)
    }

    var redirect: String { "http://127.0.0.1:\(port)/callback" }

    func close() {
        lock.withLock {
            guard !closed else { return }
            closed = true
            shutdown(socket, SHUT_RDWR)
            Darwin.close(socket)
        }
    }

    /// Whether two strings are equal, taking the same time wherever they
    /// differ.
    static func constantTimeEqual(_ a: String, _ b: String) -> Bool {
        let left = Array(a.utf8), right = Array(b.utf8)
        var difference = UInt8(left.count == right.count ? 0 : 1)
        for index in 0..<max(left.count, right.count) {
            difference |= (index < left.count ? left[index] : 0) ^ (index < right.count ? right[index] : 0)
        }
        return difference == 0
    }

    /// Waits for the redirect carrying `state` and returns its query, or nil
    /// when closed. Any other request, a `/callback` with another state
    /// included, gets a 400 and the listener keeps waiting, so another
    /// program or a web page can't end your sign-in.
    func next(state: String) async -> [String: String]? {
        await withCheckedContinuation { continuation in
            DispatchQueue.global().async { [self] in
                while true {
                    let client = accept(socket, nil, nil)
                    guard client >= 0 else { continuation.resume(returning: nil); return }
                    var timeout = timeval(tv_sec: 5, tv_usec: 0)
                    setsockopt(client, SOL_SOCKET, SO_RCVTIMEO, &timeout, socklen_t(MemoryLayout<timeval>.size))
                    var buffer = [UInt8](repeating: 0, count: 8192)
                    let count = read(client, &buffer, buffer.count)
                    let request = count > 0 ? String(decoding: buffer[0..<count], as: UTF8.self) : ""
                    let line = request.split(separator: "\r\n").first.map(String.init) ?? ""
                    let parts = line.split(separator: " ")
                    var query: [String: String]?
                    var callback = false
                    if parts.count >= 2, parts[0] == "GET", let url = URLComponents(string: "http://127.0.0.1" + parts[1]), url.path == "/callback" {
                        callback = true
                        let items = Dictionary((url.queryItems ?? []).map { ($0.name, $0.value ?? "") }, uniquingKeysWith: { first, _ in first })
                        if Self.constantTimeEqual(items["state"] ?? "", state) { query = items }
                    }
                    let status = query != nil ? "200 OK" : callback ? "400 Bad Request" : "404 Not Found"
                    let page = query != nil ? "<!doctype html><meta charset=utf-8><title>Lima</title><body style=\"font:15px -apple-system;padding:40px\">You can close this tab and go back to Lima.</body>"
                        : callback ? "This isn't the sign-in Lima is waiting for." : "Not found"
                    let response = "HTTP/1.1 \(status)\r\nContent-Type: text/html; charset=utf-8\r\nContent-Length: \(page.utf8.count)\r\nConnection: close\r\nCache-Control: no-store\r\n\r\n\(page)"
                    _ = response.withCString { write(client, $0, strlen($0)) }
                    Darwin.close(client)
                    if let query { continuation.resume(returning: query); return }
                }
            }
        }
    }
}
