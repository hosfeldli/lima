import Foundation
import LimaProtocol
@testable import LimaRuntime
import Testing

@Test func mcpEndpointsRequireHTTPSExceptOnLoopback() throws {
    #expect(try MCPConnection.endpoint("https://example.com/mcp").host == "example.com")
    #expect(try MCPConnection.endpoint("http://127.0.0.1:5123/mcp").port == 5123)
    for address in ["http://example.com/mcp", "file:///tmp/mcp", "https://secret@example.com",
                    "https://example.com/mcp#fragment", "http://localhost.example.com/mcp"] {
        #expect(throws: BridgeError.self) { try MCPConnection.endpoint(address) }
    }
}

@Test func stdioRequiresAnExplicitExecutableAndRejectsShells() throws {
    #expect(try MCPStdio.executable("/usr/bin/true").lastPathComponent == "true")
    for path in ["/bin/sh", "/bin/zsh", "/usr/bin/env", "relative", "/no/such/executable"] {
        #expect(throws: BridgeError.self) { try MCPStdio.executable(path) }
    }
}

@Test func savedMCPConnectionsRequireBrowserOriginAndCanBeRevoked() async throws {
    let (runtime, dir) = try await openRuntime()
    defer { try? FileManager.default.removeItem(at: dir) }
    let args: [String: JSONValue] = ["name": .string("Example"), "endpoint": .string("https://example.com/mcp")]
    #expect(await call(runtime, "mcp.connection.add", args, origin: .mcp).error?.code == .notAuthorized)
    let created = try #require(await call(runtime, "mcp.connection.add", args).result)
    let id = try #require(created["id"])
    #expect(created["authenticated"] == .bool(false))
    #expect(await call(runtime, "mcp.connection.list").result?.arrayValue?.count == 1)
    #expect(await call(runtime, "mcp.connection.remove", ["id": id]).ok)
    #expect(await call(runtime, "mcp.connection.inspect", ["id": id]).error?.code == .badRequest)
    #expect(await call(runtime, "mcp.connection.list").result?.arrayValue == [])
}
