import Foundation
import Testing
@testable import LimaProtocol
@testable import LimaRuntime

@Test(.timeLimit(.minutes(1))) func aQRCodeIsAPNGAndTooMuchTextIsRefused() async throws {
    let (runtime, dir) = try await openRuntime()
    defer { try? FileManager.default.removeItem(at: dir) }
    let response = await call(runtime, "tools.qr", ["text": .string("https://example.com/page")])
    let png = try #require(response.result?["png"]?.stringValue.flatMap { Data(base64Encoded: $0) })
    #expect(png.starts(with: [0x89, 0x50, 0x4E, 0x47]))
    #expect(await call(runtime, "tools.qr", ["text": .string(String(repeating: "x", count: 3000))]).error != nil)
}

@Test func sentRemindersAndEventsCarryTheirSourceAndOnlyYouSendThem() async throws {
    #expect(Runtime.sentNotes("Read this", url: "https://example.com/") == "Read this\n\nhttps://example.com/")
    #expect(Runtime.sentNotes(nil, url: nil) == nil)
    #expect(Runtime.webURL("javascript:alert(1)") == nil && Runtime.webURL("https://example.com/")?.host == "example.com")
    let (runtime, dir) = try await openRuntime()
    defer { try? FileManager.default.removeItem(at: dir) }
    for method in ["reminders.add", "calendar.addEvent"] {
        let response = await call(runtime, method, ["title": .string("x"), "start": .number(1)], origin: .mcp)
        #expect(response.error?.code == .notAuthorized, "\(method)")
    }
    #expect(await call(runtime, "calendar.addEvent", ["title": .string("No time")]).error?.code == .badRequest)
}
