import Foundation
import Testing
@testable import LimaProtocol
@testable import LimaRuntime

/// A stand-in for harper-ls: speaks LSP on stdio, flags "teh" (fix: "the")
/// and "a apple" (fix: "an apple"), and asks the client for configuration
/// first, as Harper does.
private let fakeServer = #"""
#!/usr/bin/env python3
import json, re, sys
def read():
    length = 0
    while True:
        line = sys.stdin.buffer.readline()
        if not line: sys.exit(0)
        line = line.decode().strip()
        if not line: break
        if line.lower().startswith("content-length:"): length = int(line.split(":")[1])
    return json.loads(sys.stdin.buffer.read(length))
def send(message):
    body = json.dumps(dict(message, jsonrpc="2.0")).encode()
    sys.stdout.buffer.write(b"Content-Length: %d\r\n\r\n" % len(body) + body)
    sys.stdout.buffer.flush()
def position(text, offset):
    units = text.encode("utf-16-le")[: offset * 2].decode("utf-16-le")
    line = units.count("\n")
    return {"line": line, "character": len(units.split("\n")[-1].encode("utf-16-le")) // 2}
def utf16(text, index):
    return len(text[:index].encode("utf-16-le")) // 2
docs = {}
while True:
    message = read()
    method = message.get("method")
    if method == "initialize":
        send({"id": 99, "method": "workspace/configuration", "params": {"items": [{"section": "harper-ls"}]}})
        send({"id": message["id"], "result": {"capabilities": {}}})
    elif method == "textDocument/didOpen":
        doc = message["params"]["textDocument"]
        text = doc["text"]; docs[doc["uri"]] = text
        found = []
        for match, code, msg in [(m, "Spelling", "Did you mean the?") for m in re.finditer(r"\bteh\b", text)] + \
                                [(m, "AnA", "Use an before a vowel.") for m in re.finditer(r"\ba(?= apple)", text)]:
            start, end = utf16(text, match.start()), utf16(text, match.end())
            found.append({"range": {"start": position(text, start), "end": position(text, end)}, "message": msg, "code": code})
        send({"method": "textDocument/publishDiagnostics", "params": {"uri": doc["uri"], "diagnostics": found}})
    elif method == "textDocument/codeAction":
        uri = message["params"]["textDocument"]["uri"]
        actions = []
        for diagnostic in message["params"]["context"]["diagnostics"]:
            fix = "the" if diagnostic["code"] == "Spelling" else "an"
            actions.append({"title": "Replace with " + fix, "kind": "quickfix",
                            "edit": {"changes": {uri: [{"range": diagnostic["range"], "newText": fix}]}}})
        send({"id": message["id"], "result": actions})
    elif method == "shutdown":
        send({"id": message["id"], "result": None})
    elif method == "exit":
        sys.exit(0)
"""#

private func fakeHarper() throws -> String {
    let dir = URL(fileURLWithPath: NSTemporaryDirectory()).appendingPathComponent("lima-harper-\(UUID().uuidString)")
    try FileManager.default.createDirectory(at: dir, withIntermediateDirectories: true)
    let path = dir.appendingPathComponent("harper-ls").path
    try fakeServer.write(toFile: path, atomically: true, encoding: .utf8)
    try FileManager.default.setAttributes([.posixPermissions: 0o755], ofItemAtPath: path)
    return path
}

@Test func lineIndexCountsUTF16AcrossLineEndings() {
    let text = "🙂 one\r\ntwo\nthree"
    let lines = LineIndex(text)
    #expect(lines.starts == [0, 8, 12])
    #expect(lines.offset(.object(["line": .number(1), "character": .number(1)])) == 9)
    #expect(lines.position(13) == .object(["line": .number(2), "character": .number(1)]))
    #expect(lines.offset(.object(["line": .number(9), "character": .number(0)])) == lines.length)
}

@Test(.timeLimit(.minutes(1))) func harperOverLSPReturnsIssuesWithFixes() async throws {
    let path = try fakeHarper()
    defer { try? FileManager.default.removeItem(atPath: (path as NSString).deletingLastPathComponent) }
    let engine = HarperEngine(executable: path)
    let text = "🙂 I ate a apple.\nThen teh pear."
    let issues = try await engine.check(text)
    #expect(issues.count == 2)
    let units = Array(text.utf16)
    let words = issues.map { String(utf16CodeUnits: Array(units[$0.start..<($0.start + $0.length)]), count: $0.length) }
    #expect(words == ["a", "teh"])
    #expect(issues.map(\.replacements) == [["an"], ["the"]])
    #expect(issues[1].kind == "Spelling" && issues[1].message == "Did you mean the?")
    // A second check reuses the running engine.
    #expect(try await engine.check("Nothing wrong here.").isEmpty)
    await engine.stop()
}

@Test(.timeLimit(.minutes(1))) func grammarRunsOnlyForLimaAndSaysWhenTheEngineIsMissing() async throws {
    let (runtime, dir) = try await openRuntime()
    defer { try? FileManager.default.removeItem(at: dir) }
    // This test build has no engine (unless LIMA_HARPER_LS names one).
    let missing = GrammarService(make: { nil })
    #expect(await missing.available == false)
    await #expect(throws: BridgeError.self) { try await missing.check("teh") }
    #expect(await call(runtime, "grammar.check", ["text": .string("teh")], origin: .mcp).error?.code == .notAuthorized)
    // ⌘G and ⇧⌘G stay Find Next and Previous.
    for keys in ["cmd+g", "cmd+shift+g"] {
        #expect(await call(runtime, "shortcuts.grammar", ["value": .string(keys)]).error?.code == .badRequest, "\(keys)")
    }
    #expect(ClipboardShortcutProcess.arguments(clipboard: false, extract: nil, search: nil, grammar: "ctrl+cmd+g") == ["clipboard-shortcut", "--grammar", "ctrl+cmd+g"])
    #expect(ClipboardShortcut.methods[6] == "grammar.summon")
    // Too long a text is refused before the engine sees it.
    let path = try fakeHarper()
    defer { try? FileManager.default.removeItem(atPath: (path as NSString).deletingLastPathComponent) }
    let service = GrammarService(make: { HarperEngine(executable: path) })
    await #expect(throws: BridgeError.self) { try await service.check(String(repeating: "a ", count: 20_000)) }
    #expect(try await service.check("Then teh pear.").first?.replacements == ["the"])
}
