import Foundation
import Testing
@testable import LimaProtocol
@testable import LimaRuntime

/// A stand-in for `gws` that records every command it was given and answers
/// like the real one, so nothing here signs in to Google.
private func fakeGWS(in folder: URL) throws -> URL {
    let script = folder.appendingPathComponent("gws")
    let log = folder.appendingPathComponent("calls.log").path
    let signedIn = folder.appendingPathComponent("signed-in").path
    try """
    #!/bin/sh
    echo "$*" >> '\(log)'
    case "$1 $2" in
      "auth status")
        if [ -f '\(signedIn)' ]; then echo '{"token_valid": true, "user": "ana@example.com", "client_config_exists": true}';
        else echo '{"token_valid": false, "client_config_exists": true}'; fi ;;
      "auth login")
        echo "Open this URL in your browser to authenticate:"
        echo "  https://accounts.google.com/o/oauth2/auth?client_id=x&redirect_uri=http%3A%2F%2F127.0.0.1%3A5555&scope=gmail"
        sleep 1; touch '\(signedIn)' ;;
      "auth logout") rm -f '\(signedIn)'; echo '{"status": "success"}' ;;
      "gmail users")
        [ -f '\(signedIn)' ] || { echo '{"error": {"code": 401, "message": "invalid_grant"}}'; exit 2; }
        case "$3 $4" in
          "labels get") echo '{"id": "INBOX", "messagesUnread": 3}' ;;
          "messages list") echo '{"messages": [{"id": "m1"}, {"id": "../bad"}]}' ;;
          "messages get") echo '{"id": "m1", "threadId": "t1", "internalDate": "1764800000000", "payload": {"headers": [{"name": "From", "value": "Ben <ben@example.com>"}, {"name": "Subject", "value": "Lunch"}]}}' ;;
        esac ;;
      "calendar events")
        [ -f '\(signedIn)' ] || { echo '{"error": {"code": 401}}'; exit 2; }
        echo '{"kind": "calendar#events", "items": []}' ;;
      *) echo "unexpected" >&2; exit 9 ;;
    esac
    """.write(to: script, atomically: true, encoding: .utf8)
    chmod(script.path, 0o755)
    return script
}

@Test(.timeLimit(.minutes(1))) func googleRunsOnlyFixedReadOnlyGWSCommands() async throws {
    let folder = TestEnvironment.freshDirectory()
    defer { try? FileManager.default.removeItem(at: folder) }
    try FileManager.default.createDirectory(at: folder, withIntermediateDirectories: true)
    let cli = GoogleCLI(data: folder, executable: try fakeGWS(in: folder))

    let before = await cli.status()
    #expect(before["installed"]?.boolValue == true && before["signedIn"]?.boolValue == false)
    // Signed out: reading says so.
    await #expect(throws: GoogleCLI.Failure.self) { try await cli.reading() }

    // Sign in: Lima gets Google's address to open in a tab, then gws finishes.
    let finished = AsyncStream<GoogleCLI.Failure?>.makeStream()
    let address = try await cli.signIn { finished.continuation.yield($0) }
    #expect(address.hasPrefix("https://accounts.google.com/o/oauth2/auth?"))
    var iterator = finished.stream.makeAsyncIterator()
    let outcome = await iterator.next()
    #expect(outcome != nil && outcome! == nil)
    let after = await cli.status()
    #expect(after["signedIn"]?.boolValue == true && after["account"]?.stringValue == "ana@example.com")

    let reading = try await cli.reading()
    #expect(reading["label"]?["messagesUnread"]?.doubleValue == 3)
    #expect(reading["messages"]?.arrayValue?.count == 1)
    #expect(reading["events"]?["kind"]?.stringValue == "calendar#events")

    try await cli.signOut()
    #expect(await cli.status()["signedIn"]?.boolValue == false)

    // Every command was one of Lima's fixed, read-only ones.
    let calls = try String(contentsOf: folder.appendingPathComponent("calls.log"), encoding: .utf8).split(separator: "\n")
    let allowed = ["auth status", "auth login --scopes \(GoogleCLI.scopes)", "auth logout",
                   "gmail users labels get", "gmail users messages list", "gmail users messages get", "calendar events list"]
    for call in calls { #expect(allowed.contains { call.hasPrefix($0) }, "unexpected gws call: \(call)") }
    #expect(!calls.contains { $0.contains("../bad") }, "a message id that isn't one was passed on")
    #expect(GoogleCLI.scopes.split(separator: ",").allSatisfy { $0.hasSuffix(".readonly") })
}

@Test func gwsFailuresSayWhatToDo() {
    #expect(GoogleCLI.failure(.init(status: 1, stdout: "", stderr: "No OAuth client configured.\n 1. Run gws auth setup")).noClient)
    #expect(GoogleCLI.failure(.init(status: 2, stdout: "", stderr: "credentials missing")).signedOut)
    #expect(AddressFinder.address(in: "Open this URL:\n  https://accounts.google.com/o/oauth2/auth?a=b&c=d\nWaiting") == "https://accounts.google.com/o/oauth2/auth?a=b&c=d")
    #expect(AddressFinder.address(in: "https://evil.example/accounts.google.com/") == nil)
}

/// The bundled gws (lima.lock.json, bundle_gws.sh) and the one the runtime
/// downloads when it isn't bundled are the same release, checked the same way.
@Test func bundledAndDownloadedGWSAreTheSamePinnedRelease() throws {
    let lock = URL(fileURLWithPath: #filePath).deletingLastPathComponent().appendingPathComponent("../../../browser/lima.lock.json")
    let pins = try #require(try JSONDecoder().decode(JSONValue.self, from: Data(contentsOf: lock))["gws"])
    #expect(pins["version"]?.stringValue == GoogleCLI.version)
    #expect(pins["sha256"]?["aarch64"]?.stringValue == GoogleCLI.archives["arm64"]?.sha256)
    #expect(pins["sha256"]?["x86_64"]?.stringValue == GoogleCLI.archives["x86_64"]?.sha256)
}
