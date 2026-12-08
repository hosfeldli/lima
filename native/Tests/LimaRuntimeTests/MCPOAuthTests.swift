import Foundation
import LimaProtocol
@testable import LimaRuntime
import Testing

/// A fake MCP server and authorization server, answering Lima's requests.
final class FakeAuthServer: @unchecked Sendable {
    private let lock = NSLock()
    private(set) var requests: [URLRequest] = []
    var pkce = true
    var tokenCount = 0

    func fetch(_ request: URLRequest) async throws -> (Data, HTTPURLResponse) {
        lock.withLock { requests.append(request) }
        let url = request.url!
        func answer(_ status: Int, _ body: JSONValue, headers: [String: String] = [:]) -> (Data, HTTPURLResponse) {
            (try! JSONEncoder().encode(body), HTTPURLResponse(url: url, statusCode: status, httpVersion: nil, headerFields: headers)!)
        }
        switch (url.host!, url.path) {
        case ("mcp.example", "/mcp"):
            return answer(401, .object([:]), headers: ["WWW-Authenticate": #"Bearer resource_metadata="https://mcp.example/.well-known/oauth-protected-resource/mcp""#])
        case ("mcp.example", "/.well-known/oauth-protected-resource/mcp"):
            return answer(200, .object(["resource": .string("https://mcp.example/mcp"), "authorization_servers": .array([.string("https://auth.example")]),
                                        "scopes_supported": .array([.string("read"), .string("write")])]))
        case ("auth.example", "/.well-known/oauth-authorization-server"):
            var metadata: [String: JSONValue] = ["issuer": .string("https://auth.example"), "authorization_endpoint": .string("https://auth.example/authorize"),
                                                 "token_endpoint": .string("https://auth.example/token"), "registration_endpoint": .string("https://auth.example/register")]
            if pkce { metadata["code_challenge_methods_supported"] = .array([.string("S256")]) }
            return answer(200, .object(metadata))
        case ("auth.example", "/register"):
            return answer(201, .object(["client_id": .string("lima-client")]))
        case ("auth.example", "/token"):
            let form = String(decoding: request.httpBody ?? Data(), as: UTF8.self)
            let fields = Dictionary(uniqueKeysWithValues: form.split(separator: "&").map { pair -> (String, String) in
                let parts = pair.split(separator: "=", maxSplits: 1).map(String.init)
                return (parts[0], (parts.count > 1 ? parts[1] : "").removingPercentEncoding ?? "")
            })
            tokenCount += 1
            if fields["grant_type"] == "authorization_code" {
                guard fields["code"] == "good-code", let verifier = fields["code_verifier"], fields["resource"] == "https://mcp.example/mcp",
                      MCPOAuth.challenge(verifier) == lock.withLock({ challenge }) else {
                    return answer(400, .object(["error": .string("invalid_grant")]))
                }
                return answer(200, .object(["access_token": .string("access-1"), "token_type": .string("Bearer"), "expires_in": .number(3600),
                                            "refresh_token": .string("refresh-1")]))
            }
            guard fields["grant_type"] == "refresh_token", fields["refresh_token"] == "refresh-1" else { return answer(400, .object(["error": .string("invalid_grant")])) }
            return answer(200, .object(["access_token": .string("access-2"), "token_type": .string("bearer"), "expires_in": .number(3600)]))
        default:
            return answer(404, .object([:]))
        }
    }

    /// The challenge Lima sent with the sign-in page.
    var challenge = ""
}

private func connections(_ server: FakeAuthServer, tokens: MemoryTokenStore) async throws -> (MCPConnections, String, URL) {
    let (runtime, dir) = try await openRuntime()
    let actor = MCPConnections(store: runtime.store, secrets: runtime.secrets, tokens: tokens, fetch: { try await server.fetch($0) })
    let id = "remote"
    try await runtime.store.put(MCPConnection(id: id, name: "Remote", endpoint: URL(string: "https://mcp.example/mcp"), executable: nil,
                                              arguments: nil, authenticated: false), collection: MCPConnections.collection, id: id)
    return (actor, id, dir)
}

@Test(.timeLimit(.minutes(1))) func remoteServersSignInWithOAuthAndPKCE() async throws {
    let server = FakeAuthServer()
    let tokens = MemoryTokenStore()
    let (actor, id, dir) = try await connections(server, tokens: tokens)
    defer { try? FileManager.default.removeItem(at: dir) }
    let started = try await actor.signIn(id, listen: false)
    let page = try #require(URLComponents(string: started["authorizationURL"]?.stringValue ?? ""))
    let query = Dictionary(uniqueKeysWithValues: (page.queryItems ?? []).map { ($0.name, $0.value ?? "") })
    #expect(page.host == "auth.example" && page.path == "/authorize")
    #expect(query["response_type"] == "code" && query["client_id"] == "lima-client" && query["code_challenge_method"] == "S256")
    #expect(query["resource"] == "https://mcp.example/mcp" && query["scope"] == "read write" && query["state"] == started["state"]?.stringValue)
    // The challenge is S256 of the verifier Lima keeps, never sent here.
    let pending = try #require(await actor.pendingSignIn(query["state"]!))
    #expect(query["code_challenge"] == MCPOAuth.challenge(pending.verifier) && !page.string!.contains(pending.verifier))
    #expect(pending.verifier.count >= 43)
    server.challenge = query["code_challenge"]!
    // A wrong state is refused; the right one exchanges the code with the verifier.
    await #expect(throws: BridgeError.self) { try await actor.finishSignIn(state: "forged", code: "good-code") }
    let done = try await actor.finishSignIn(state: query["state"]!, code: "good-code")
    #expect(done["signedIn"] == .bool(true))
    #expect(tokens.read(id)?.accessToken == "access-1" && tokens.read(id)?.refreshToken == "refresh-1")
    #expect(try await actor.accessToken(id) == "access-1")
    // The state is used once.
    await #expect(throws: BridgeError.self) { try await actor.finishSignIn(state: query["state"]!, code: "good-code") }
    // An expired token is refreshed, keeping the refresh token.
    var expired = try #require(tokens.read(id))
    expired.expiresAt = Date().timeIntervalSince1970 * 1000 - 1
    try tokens.write(expired, id: id)
    #expect(try await actor.accessToken(id) == "access-2")
    #expect(tokens.read(id)?.refreshToken == "refresh-1")
    // The connection says it's signed in; signing out forgets the tokens.
    let listed = try await actor.list().arrayValue?.first
    #expect(listed?["oauth"] == .bool(true))
    try await actor.signOut(id)
    #expect(tokens.read(id) == nil)
    await #expect(throws: BridgeError.self) { try await actor.accessToken(id) }
}

@Test(.timeLimit(.minutes(1))) func signInRefusesServersWithoutPKCEOrHTTPS() async throws {
    let server = FakeAuthServer()
    server.pkce = false
    let (actor, id, dir) = try await connections(server, tokens: MemoryTokenStore())
    defer { try? FileManager.default.removeItem(at: dir) }
    do { _ = try await actor.signIn(id, listen: false); Issue.record("signed in without PKCE") }
    catch let error as BridgeError { #expect(error.message.contains("PKCE")) }
    #expect(MCPOAuth.secure("http://auth.example") == nil && MCPOAuth.secure("https://auth.example") != nil)
    #expect(MCPOAuth.resourceMetadataURL(#"Bearer resource_metadata="http://evil.example/x""#) == nil)
    #expect(MCPOAuth.wellKnown("oauth-protected-resource", for: URL(string: "https://a.example/v1/mcp?x=1")!).map(\.absoluteString)
        == ["https://a.example/.well-known/oauth-protected-resource/v1/mcp", "https://a.example/.well-known/oauth-protected-resource"])
    // S256 checked against an independent implementation (Python hashlib).
    #expect(MCPOAuth.challenge("dBjftJeZ4CVP-mJ92K9Ww4rCnVqbn8rcZKrvVVWjnF4") == "i_ktjuqszV2_YhuAX6B42YUUCiuVoCA9Qx0VqhxsH84")
}

@Test(.timeLimit(.minutes(1))) func theSignInAnswerArrivesOnLoopbackOnce() async throws {
    let listener = try MCPOAuthListener()
    defer { listener.close() }
    #expect(listener.redirect.hasPrefix("http://127.0.0.1:") && listener.port > 0)
    let waiting = Task { await listener.next() }
    let (_, miss) = try await URLSession.shared.data(from: URL(string: "http://127.0.0.1:\(listener.port)/favicon.ico")!)
    #expect((miss as? HTTPURLResponse)?.statusCode == 404)
    let (body, hit) = try await URLSession.shared.data(from: URL(string: "http://127.0.0.1:\(listener.port)/callback?code=abc&state=xyz")!)
    #expect((hit as? HTTPURLResponse)?.statusCode == 200 && String(decoding: body, as: UTF8.self).contains("go back to Lima"))
    let answer = await waiting.value
    #expect(answer?["code"] == "abc" && answer?["state"] == "xyz")
}
