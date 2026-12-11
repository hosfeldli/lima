import Darwin
import Foundation
import Testing
@testable import LimaProtocol
@testable import LimaRuntime

/// A server on 127.0.0.1 that answers every request with a 1×1 PNG and
/// counts them: a service on this Mac an app must not reach through Lima.
private final class LocalServer: @unchecked Sendable {
    static let png = Data(base64Encoded: "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNk+M9QDwADhgGAWjR9awAAAABJRU5ErkJggg==")!
    let port: Int
    private let socket: Int32
    private let lock = NSLock()
    private var count = 0
    var hits: Int { lock.withLock { count } }

    init() {
        let fd = Darwin.socket(AF_INET, SOCK_STREAM, 0)
        var address = sockaddr_in()
        address.sin_family = sa_family_t(AF_INET)
        address.sin_addr.s_addr = inet_addr("127.0.0.1")
        _ = withUnsafePointer(to: &address) { $0.withMemoryRebound(to: sockaddr.self, capacity: 1) { bind(fd, $0, socklen_t(MemoryLayout<sockaddr_in>.size)) } }
        listen(fd, 8)
        var length = socklen_t(MemoryLayout<sockaddr_in>.size)
        _ = withUnsafeMutablePointer(to: &address) { $0.withMemoryRebound(to: sockaddr.self, capacity: 1) { getsockname(fd, $0, &length) } }
        socket = fd
        port = Int(UInt16(bigEndian: address.sin_port))
        // Its own thread: a blocking accept on the shared pool waits behind a busy test run.
        Thread { [self] in
            while true {
                let client = accept(fd, nil, nil)
                guard client >= 0 else { return }
                // Each connection on its own thread: a connection opened ahead
                // and left idle mustn't hold up the request behind it.
                Thread { [self] in
                    var buffer = [UInt8](repeating: 0, count: 4096)
                    guard read(client, &buffer, buffer.count) > 0 else { Darwin.close(client); return }
                    lock.withLock { count += 1 }
                    let head = "HTTP/1.1 200 OK\r\nContent-Type: image/png\r\nContent-Length: \(Self.png.count)\r\nConnection: close\r\n\r\n"
                    var reply = Data(head.utf8)
                    reply.append(Self.png)
                    _ = reply.withUnsafeBytes { write(client, $0.baseAddress, reply.count) }
                    Darwin.close(client)
                }.start()
            }
        }.start()
    }

    func stop() {
        shutdown(socket, SHUT_RDWR)
        Darwin.close(socket)
    }
}

@Test(.timeLimit(.minutes(1))) func anAppCantMakeLimaFetchFromThisMacOrItsNetwork() async throws {
    let server = LocalServer()
    defer { server.stop() }
    let (runtime, dir) = try await openRuntime()
    defer { try? FileManager.default.removeItem(at: dir) }
    FakeBrowser().install(on: runtime)
    let app = try await TestApp.connect(runtime)
    let made = try await app.quiet("canvas_create", ["title": .string("Board")]).0
    let id = try #require(made.result?["structuredContent"]?["id"]?.stringValue)
    // canvas_add's image_url: loopback, localhost and private addresses are
    // refused before anything is fetched, http or https.
    for address in ["http://127.0.0.1:\(server.port)/x.png", "http://localhost:\(server.port)/x.png", "https://127.0.0.1:\(server.port)/x.png",
                    "https://192.168.1.1/x.png", "https://printer.local/x.png", "https://[::1]:\(server.port)/x.png"] {
        let item = JSONValue.object(["type": .string("image"), "image_url": .string(address)])
        let refused = try await app.quiet("canvas_add", ["id": .string(id), "items": .array([item])]).0
        let message = refused.error?.message ?? (refused.result?["content"]?.arrayValue?.first?["text"]?.stringValue ?? "")
        #expect(!refused.ok || refused.result?["isError"]?.boolValue == true, "\(address)")
        #expect(message.contains("image_url"), "\(address): \(message)")
    }
    // The same picture as image_data works.
    let local = JSONValue.object(["type": .string("image"), "image_data": .string(LocalServer.png.base64EncodedString())])
    #expect(try await app.quiet("canvas_add", ["id": .string(id), "items": .array([local])]).0.ok)

    // Note images an app asks for are HTTPS only and never local, even
    // where you in Lima may load a local preview.
    await #expect(throws: BridgeError.self) { try await NoteImages.load("http://127.0.0.1:\(server.port)/x.png", base: nil, local: false) }
    await #expect(throws: BridgeError.self) { try await NoteImages.load("/etc/hosts", base: nil, local: false) }
    await #expect(throws: BridgeError.self) { try await LinkPreviews.shared.fetchData(URL(string: "http://127.0.0.1:\(server.port)/x.png")!, limit: 1000, local: false) }
    #expect(server.hits == 0, "nothing reached the local server")
    // You, in Lima, still can.
    #expect(try await NoteImages.load("http://127.0.0.1:\(server.port)/x.png", base: nil, local: true) == LocalServer.png)
    #expect(server.hits == 1)
}

@Test(.timeLimit(.minutes(1))) func embedsOnThisMacLoadOnlyWhenYouAsk() async throws {
    let server = LocalServer()
    defer { server.stop() }
    let address = "http://127.0.0.1:\(server.port)/preview-\(UUID().uuidString).png"
    // An embed in a note (which an app may have written) isn't fetched by
    // itself when it points at this Mac.
    do { _ = try await LinkPreviews.shared.preview(address); Issue.record("fetched a local embed by itself") }
    catch let error as BridgeError { #expect(error.message == LinkPreviews.localRefusal) }
    #expect(server.hits == 0)
    // Load Preview asks for it.
    let shown = try await LinkPreviews.shared.preview(address, local: true)
    #expect(shown["image"]?.stringValue?.hasPrefix("data:image/png;base64,") == true && server.hits == 1)
    // A cached local preview isn't handed out without asking either.
    await #expect(throws: BridgeError.self) { try await LinkPreviews.shared.preview(address) }
}

@Test func redirectsToThisMacAreRefusedWhenLocalIsNotAllowed() async {
    let session = URLSession(configuration: .ephemeral)
    let task = session.dataTask(with: URL(string: "https://example.com/")!)
    let response = HTTPURLResponse(url: URL(string: "https://example.com/")!, statusCode: 302, httpVersion: nil, headerFields: nil)!
    let guarded = LinkPreviews.RedirectGuard(localAllowed: false)
    for target in ["http://127.0.0.1:8080/admin", "https://10.0.0.1/", "https://router.local/", "http://example.com/"] {
        let followed = await guarded.urlSession(session, task: task, willPerformHTTPRedirection: response, newRequest: URLRequest(url: URL(string: target)!))
        #expect(followed == nil, "\(target)")
    }
}

@Test(.timeLimit(.minutes(1))) func aNotesLiveValueNeverReachesThisMac() async throws {
    let server = LocalServer()
    defer { server.stop() }
    let (runtime, dir) = try await openRuntime()
    defer { try? FileManager.default.removeItem(at: dir) }
    let you = CallContext(client: nil, origin: .browser)
    for address in ["https://127.0.0.1:\(server.port)/price.json", "https://localhost:\(server.port)/price.json", "https://192.168.1.1/price.json"] {
        let answer = await runtime.handle(BridgeRequest(id: "v", method: "notes.liveValue", params: .object(["url": .string(address)])), context: you)
        #expect(answer.error != nil, "\(address) should be refused")
    }
    #expect(server.hits == 0)
}
