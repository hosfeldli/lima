import Foundation
import Testing
@testable import LimaAuthorization
@testable import LimaProtocol
@testable import LimaRuntime
@testable import LimaSearch

func openRuntime() async throws -> (Runtime, URL) {
    let dir = TestEnvironment.freshDirectory()
    let runtime = try await Runtime.open(paths: RuntimePaths(data: dir, socket: dir.appendingPathComponent("s").path, lock: dir.appendingPathComponent("l").path))
    return (runtime, dir)
}

// H1: one manifest drives every entry point.
@Test func manifestIsTheOnlySourceForSearchRailAndMCP() async throws {
    let (runtime, dir) = try await openRuntime()
    defer { try? FileManager.default.removeItem(at: dir) }
    let ids = runtime.capabilities.definitions.map(\.id)
    #expect(Set(ids).count == ids.count, "capability IDs must be unique")
    for capability in runtime.capabilities.definitions where capability.surfaces.search {
        let response = await runtime.search.search(capability.title, mode: .tools)
        #expect(response.results.contains { $0.key == "tool:\(capability.id)" }, "\(capability.id) not reachable from Search")
    }
    // Apps reach commands only as the light utilities in the MCP catalog.
    let mcp = await runtime.handle(BridgeRequest(id: "1", method: "capabilities.list"), context: CallContext(client: nil, origin: .mcp))
    #expect(mcp.error?.code == .notAuthorized)
    let utilities = MCPTools.catalog.map(\.name).filter { $0.hasPrefix("utils_") }
    #expect(Set(utilities) == ["utils_calculate", "utils_format_json", "utils_generate_uuid", "utils_world_time", "utils_transform_text"])
    let capture = await call(runtime, "capabilities.run", ["id": .string("screenshot.region")], origin: .mcp)
    #expect(capture.error?.code == .notAuthorized)
    // The sidebar replaced the rail: nothing points at a dashboard any more.
    #expect(runtime.capabilities.definitions.filter(\.surfaces.rail).isEmpty)
    #expect(!runtime.capabilities.definitions.contains {
        ["open.home", "open.workspaces", "open.agents", "open.chat", "open.schedules", "open.context", "open.studio", "report.generate"].contains($0.id)
    })
}

// H2: commands run from Lima's own windows, where the gesture is the
// approval. No other caller runs one directly; apps reach the light
// utilities through the MCP gate, which allows them by default.
@Test(.timeLimit(.minutes(1))) func commandsRunOnlyFromLimaOrThroughTheMCPGate() async throws {
    let (runtime, dir) = try await openRuntime()
    defer { try? FileManager.default.removeItem(at: dir) }
    let capture = runtime.capabilities.definition("screenshot.region")!
    #expect((try? runtime.capabilities.authorize(capture, context: CallContext(client: nil, origin: .browser))) != nil)
    for origin in [ActionOrigin.mcp, .chat, .automation, .terminal, .search] {
        #expect(throws: BridgeError.self) { try runtime.capabilities.authorize(capture, context: CallContext(client: nil, origin: origin)) }
        let run = await call(runtime, "capabilities.run", ["id": .string("calc"), "input": .string("6*7")], origin: origin)
        #expect(run.error?.code == .notAuthorized, "\(origin)")
    }
    let app = try await TestApp.connect(runtime)
    let (calculated, sheet) = try await app.quiet("utils_calculate", ["input": .string("6*7")])
    #expect(sheet == nil, "utilities are allowed by default")
    #expect(TestApp.text(calculated).contains("42"))
    #expect(runtime.capabilities.recentRuns().first?.origin == "mcp")
}

// H3: every run is observable.
@Test func runsAreRecorded() async throws {
    let (runtime, dir) = try await openRuntime()
    defer { try? FileManager.default.removeItem(at: dir) }
    let result = try await runtime.capabilities.run("calc", input: "6*7", runtime: runtime, context: CallContext(client: nil, origin: .browser))
    #expect(result["text"]?.stringValue == "42")
    await #expect(throws: BridgeError.self) {
        try await runtime.capabilities.run("json.format", input: "{nope", runtime: runtime, context: CallContext(client: nil, origin: .browser))
    }
    let runs = runtime.capabilities.recentRuns()
    #expect(runs.map(\.capability) == ["json.format", "calc"])
    #expect(runs[0].ok == false && runs[1].ok == true)
    let created = try await runtime.capabilities.run("note.new", input: "From a capability", runtime: runtime, context: CallContext(client: nil, origin: .browser))
    #expect(created["url"]?.stringValue?.hasPrefix("about:lima?note=") == true)
}

// Search runs a command, then its result tab shows it: one execution only.
@Test func commandsExecuteOncePerInvocation() async throws {
    let (runtime, dir) = try await openRuntime()
    defer { try? FileManager.default.removeItem(at: dir) }
    let browser = CallContext(client: nil, origin: .browser)
    let first = try await runtime.capabilities.run("uuid.generate", input: "", runtime: runtime, context: browser, executionID: "exec-1")
    let again = try await runtime.capabilities.run("uuid.generate", input: "", runtime: runtime, context: browser, executionID: "exec-1")
    #expect(first == again)
    #expect(runtime.capabilities.recentRuns().filter { $0.capability == "uuid.generate" }.count == 1)

    let shown = await runtime.capabilities.execution("exec-1", origin: .browser)
    #expect(shown?["status"]?.stringValue == "completed")
    #expect(shown?["result"] == first)
    #expect(runtime.capabilities.recentRuns().filter { $0.capability == "uuid.generate" }.count == 1)
    // Other origins can't read it, and an ID can't be reused for another command.
    #expect(await runtime.capabilities.execution("exec-1", origin: .mcp) == nil)
    await #expect(throws: BridgeError.self) {
        try await runtime.capabilities.run("calc", input: "1+1", runtime: runtime, context: browser, executionID: "exec-1")
    }

    await #expect(throws: BridgeError.self) {
        try await runtime.capabilities.run("json.format", input: "{nope", runtime: runtime, context: browser, executionID: "exec-2")
    }
    let failed = await runtime.capabilities.execution("exec-2", origin: .browser)
    #expect(failed?["status"]?.stringValue == "failed")
    #expect(failed?["error"]?.stringValue?.isEmpty == false)
    #expect(runtime.capabilities.recentRuns().filter { $0.capability == "json.format" }.count == 1)
    #expect(await runtime.capabilities.execution("unknown", origin: .browser) == nil)
}

// H5: local search stays within the spec's interactive budget.
@Test func searchStaysFastAtScale() async {
    let service = SearchService()
    for i in 0..<2000 {
        service.index.upsert(SearchDocument(source: "note", id: "\(i)", title: "Note \(i) about project \(i % 37)",
                                            body: String(repeating: "lorem ipsum planning roadmap ", count: 20), action: SearchAction("openNote")))
    }
    // Each query's best of three: this runs beside the whole suite on shared
    // CI machines, where one pass can stall on scheduling, not on search.
    var timings: [Double] = []
    for query in ["proj", "roadmap", "note 1", "planning", "xyz"] + Array(repeating: "lorem", count: 15) {
        var best = Double.infinity
        for _ in 0..<3 {
            let start = Date()
            _ = await service.search(query)
            best = min(best, Date().timeIntervalSince(start) * 1000)
        }
        timings.append(best)
    }
    let p95 = timings.sorted()[Int(Double(timings.count) * 0.95) - 1]
    #expect(p95 < 75, "p95 \(p95) ms")
}

@Test func linkPreviewsReadPageMetadata() {
    let html = """
    <html><head><title>Fallback &amp; title</title>
    <meta property="og:title" content="Lima &#8211; Notes">
    <meta name='description' content='A browser &quot;first&quot;'>
    <META property=og:site_name content=Example></head><body>ignored</body></html>
    """
    let meta = LinkPreviews.metadata(html)
    #expect(meta["og:title"] == "Lima – Notes")
    #expect(meta["title"] == "Fallback & title")
    #expect(meta["description"] == "A browser \"first\"")
    #expect(meta["og:site_name"] == "Example")
    #expect(LinkPreviews.allowed(URL(string: "https://example.com")!))
    #expect(LinkPreviews.allowed(URL(string: "http://localhost:3000")!))
    #expect(!LinkPreviews.allowed(URL(string: "http://example.com")!))
    #expect(!LinkPreviews.allowed(URL(string: "file:///etc/passwd")!))
}

@Test func aRemotePageNeverSendsLimaToThisMacOrItsNetwork() async throws {
    for local in ["localhost", "127.0.0.1", "[::1]", "10.0.0.2", "172.20.1.1", "192.168.1.1", "169.254.169.254", "100.64.0.1",
                  "0.0.0.0", "[::ffff:127.0.0.1]", "[fe80::1]", "[fd00::1]", "printer.local", "router.lan", "nas", "db.internal"] {
        #expect(LinkPreviews.isLocal(local), "\(local)")
        #expect(await !LinkPreviews.permits(URL(string: "https://\(local)/x")!, localAllowed: false), "\(local)")
    }
    for numeric in ["2130706433", "0x7f.1", "127.1"] {
        #expect(await !LinkPreviews.permits(URL(string: "https://\(numeric)/")!, localAllowed: false), "\(numeric)")
    }
    for remote in ["8.8.8.8", "[2606:4700::1111]", "172.32.0.1", "example.com"] { #expect(!LinkPreviews.isLocal(remote), "\(remote)") }
    #expect(await LinkPreviews.permits(URL(string: "https://1.1.1.1/")!, localAllowed: false))
    // A local preview you asked for may go to localhost; a remote one may not, by any redirect.
    #expect(await LinkPreviews.permits(URL(string: "http://localhost:3000/a")!, localAllowed: true))
    let remote = LinkPreviews.RedirectGuard(localAllowed: false)
    let session = URLSession(configuration: .ephemeral)
    let task = session.dataTask(with: URL(string: "https://1.1.1.1/")!)
    let hop = HTTPURLResponse(url: URL(string: "https://1.1.1.1/")!, statusCode: 302, httpVersion: nil, headerFields: nil)!
    for target in ["http://localhost:8080/admin", "https://127.0.0.1/", "https://192.168.0.1/", "http://example.com/", "file:///etc/passwd"] {
        #expect(await remote.urlSession(session, task: task, willPerformHTTPRedirection: hop, newRequest: URLRequest(url: URL(string: target)!)) == nil, "\(target)")
    }
    #expect(await remote.urlSession(session, task: task, willPerformHTTPRedirection: hop, newRequest: URLRequest(url: URL(string: "https://1.0.0.1/")!)) != nil)
    task.cancel()
}

private final class SeenKinds: @unchecked Sendable {
    private let lock = NSLock()
    private var kinds: [String] = []
    func add(_ kind: String) { lock.withLock { kinds.append(kind) } }
    var value: [String] { lock.withLock { kinds } }
}

// The formatter and calculator for apps are the browser's, the same engine
// as ⌘K: the runtime only passes the request through and checks the name.
@Test(.timeLimit(.minutes(1))) func transformTextAndCalculateUseTheBrowserEngine() async throws {
    let (runtime, dir) = try await openRuntime()
    defer { try? FileManager.default.removeItem(at: dir) }
    let seen = SeenKinds()
    runtime.browserCalls.responder = { kind, payload in
        seen.add(kind)
        switch kind {
        case "utils.transform":
            guard payload["transform"]?.stringValue == "case", payload["options"]?["style"]?.stringValue == "snake" else { throw BridgeError(.badRequest, "wrong payload") }
            return .object(["title": .string("snake_case"), "text": .string("hello_world")])
        default: throw BridgeError(.badRequest, "unexpected \(kind)")
        }
    }
    let app = try await TestApp.connect(runtime)
    let (formatted, sheet) = try await app.quiet("utils_transform_text", ["transform": .string("case"), "input": .string("Hello world"),
                                                                       "style": .string("snake")])
    #expect(sheet == nil, "utilities are allowed by default")
    #expect(TestApp.text(formatted).hasSuffix("hello_world"))
    #expect(formatted.result?["structuredContent"]?["text"]?.stringValue == "hello_world")
    let unknown = try await app.quiet("utils_transform_text", ["transform": .string("rm -rf"), "input": .string("x")]).0
    #expect(unknown.result?["isError"]?.boolValue == true || unknown.error != nil)
    // The calculator never asks the browser: the runtime runs Search's own
    // calculator.sys.mjs in JavaScriptCore.
    let converted = try await app.quiet("utils_calculate", ["input": .string("72 F to C")]).0
    #expect(TestApp.text(converted).hasPrefix("22.2222") && TestApp.text(converted).contains("°C"))
    #expect(seen.value == ["utils.transform"])
}

// One calculator: ⌘K's Calculator capability, utils_calculate and Search's
// instant answer all run browser/overlay/lima/ui/calculator.sys.mjs.
@Test(.timeLimit(.minutes(1))) func oneCalculatorEngineAnswersEverySurface() async throws {
    let (runtime, dir) = try await openRuntime()
    defer { try? FileManager.default.removeItem(at: dir) }
    let source = try #require(Calculator.sourceURL())
    #expect(source.path.hasSuffix("browser/overlay/lima/ui/calculator.sys.mjs"))
    #expect(Calculator.answer("15% of 80") == "12")
    #expect(Calculator.answer("255 in hex") == "0xFF")
    #expect(Calculator.answer("5 km to mi")?.hasPrefix("3.106856 mi") == true)
    #expect(Calculator.answer("#ff8800")?.hasPrefix("#FF8800") == true)
    #expect(Calculator.answer("hello") == nil)
    let viaCommand = try await runtime.capabilities.run("calc", input: "15% of 80", runtime: runtime, context: CallContext(client: nil, origin: .browser))
    #expect(viaCommand["text"]?.stringValue == "12")
    let app = try await TestApp.connect(runtime)
    #expect(TestApp.text(try await app.quiet("utils_calculate", ["input": .string("15% of 80")]).0) == "12")
    #expect(InstantAnswers.answer(for: "12*(3+4)")?.title == "= 84")
}

