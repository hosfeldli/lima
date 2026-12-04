import Foundation
import Testing
import LimaAuthorization
@testable import LimaProtocol
@testable import LimaRuntime

@Test(.timeLimit(.minutes(1))) func googleTokensAreKeptForTheBrowserOnly() async throws {
    GoogleTokens.storeForTests = true
    let (runtime, dir) = try await openRuntime()
    defer { try? FileManager.default.removeItem(at: dir) }
    #expect(await call(runtime, "google.tokens.get").result == .null)
    let saved = #"{"refreshToken":"1//r","accessToken":"ya29.a","expiresAt":1}"#
    #expect(await call(runtime, "google.tokens.set", ["value": .string(saved)]).ok)
    #expect(await call(runtime, "google.tokens.get").result == .string(saved))
    // Apps connected over MCP can't reach them, by any name.
    #expect(MCPHardDenial.forMethod("google.tokens.get") == .passwords)
    for origin in [ActionOrigin.mcp, .chat] {
        #expect(await call(runtime, "google.tokens.get", origin: origin).error?.code == .notAuthorized)
    }
    #expect(await call(runtime, "google.tokens.set", ["value": .string(String(repeating: "x", count: 20_000))]).error?.code == .badRequest)
    #expect(await call(runtime, "google.tokens.delete").ok)
    #expect(await call(runtime, "google.tokens.get").result == .null)
}
