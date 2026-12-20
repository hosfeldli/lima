import AppKit
import ApplicationServices
import Carbon
import Foundation
import LimaProtocol

/// Lima's grammar checker (docs/architecture/grammar.md): Harper, an open
/// source, rule-based checker (Apache-2.0, no model, nothing generated),
/// running on this Mac from the helper bundle
/// (`lima-helper.app/Contents/Resources/grammar/harper-ls`). Lima talks to it
/// over the Language Server Protocol on stdio, starts it on the first check
/// and stops it after five idle minutes. Text never leaves the Mac.
///
/// Offsets are UTF-16 code units, as both LSP and the browser count them.
struct GrammarIssue: Codable, Sendable, Equatable {
    var start: Int
    var length: Int
    var message: String
    /// Harper's rule kind ("Spelling", "Agreement", "Repetition"…), if any.
    var kind: String
    var replacements: [String]
}

/// Anything that can check text: Harper over LSP, or a test double.
protocol GrammarEngine: Sendable {
    func check(_ text: String) async throws -> [GrammarIssue]
    func stop() async
}

enum GrammarEngineLocator {
    static let name = "harper-ls"

    /// `LIMA_HARPER_LS` (tests, development), then the helper bundle's copy,
    /// then Lima.app's Resources.
    static func path(environment: [String: String] = ProcessInfo.processInfo.environment) -> String? {
        var candidates: [String] = []
        if let override = environment["LIMA_HARPER_LS"], !override.isEmpty { candidates.append(override) }
        candidates.append(CodeTrust.helperBundle + "/Contents/Resources/grammar/" + name)
        if let contents = CodeTrust.bundleContents { candidates.append(contents.appendingPathComponent("Resources/grammar/" + name).path) }
        return candidates.first { FileManager.default.isExecutableFile(atPath: $0) }
    }
}

/// UTF-16 line starts, to turn LSP positions into offsets and back.
struct LineIndex: Sendable {
    let starts: [Int]
    let length: Int

    init(_ text: String) {
        let units = Array(text.utf16)
        var starts = [0]
        var index = 0
        while index < units.count {
            if units[index] == 13 {  // \r, or \r\n
                if index + 1 < units.count, units[index + 1] == 10 { index += 1 }
                starts.append(index + 1)
            } else if units[index] == 10 { starts.append(index + 1) }
            index += 1
        }
        self.starts = starts
        self.length = units.count
    }

    func offset(_ position: JSONValue?) -> Int {
        let line = max(0, position?["line"]?.intValue ?? 0), character = max(0, position?["character"]?.intValue ?? 0)
        guard line < starts.count else { return length }
        return min(length, starts[line] + character)
    }

    func position(_ offset: Int) -> JSONValue {
        let clamped = max(0, min(offset, length))
        let line = (starts.lastIndex { $0 <= clamped }) ?? 0
        return .object(["line": .number(Double(line)), "character": .number(Double(clamped - starts[line]))])
    }
}

/// A minimal LSP client for harper-ls: initialize, then per check didOpen,
/// wait for publishDiagnostics, ask for quick fixes, didClose.
actor HarperEngine: GrammarEngine {
    private let executable: String
    private var process: Process?
    private var input: FileHandle?
    private var nextID = 1
    private var pending: [Int: CheckedContinuation<JSONValue, Error>] = [:]
    private var diagnostics: [String: CheckedContinuation<[JSONValue], Never>] = [:]
    private var early: [String: [JSONValue]] = [:]
    private var buffer = Data()
    private var documents = 0
    private var ready = false

    init(executable: String) { self.executable = executable }

    private func start() async throws {
        if ready, process?.isRunning == true { return }
        let task = Process()
        task.executableURL = URL(fileURLWithPath: executable)
        task.arguments = ["--stdio"]
        let stdin = Pipe(), stdout = Pipe()
        task.standardInput = stdin
        task.standardOutput = stdout
        task.standardError = FileHandle.nullDevice
        stdout.fileHandleForReading.readabilityHandler = { [weak self] handle in
            let data = handle.availableData
            guard let self else { return }
            Task { await self.receive(data) }
        }
        task.terminationHandler = { [weak self] _ in Task { await self?.ended() } }
        try task.run()
        process = task
        input = stdin.fileHandleForWriting
        _ = try await request("initialize", [
            "processId": .number(Double(ProcessInfo.processInfo.processIdentifier)), "rootUri": .null, "clientInfo": .object(["name": .string("Lima")]),
            "capabilities": .object(["textDocument": .object([
                "publishDiagnostics": .object([:]),
                "codeAction": .object(["codeActionLiteralSupport": .object(["codeActionKind": .object(["valueSet": .array([.string("quickfix")])])])]),
            ])]),
        ])
        notify("initialized", [:])
        ready = true
    }

    func stop() async {
        if let process, process.isRunning {
            _ = try? await withTimeout(1) { try await self.request("shutdown", nil) }
            notify("exit", nil)
            process.terminate()
        }
        ended()
    }

    private func ended() {
        ready = false
        process = nil
        input = nil
        for continuation in pending.values { continuation.resume(throwing: BridgeError(.internalError, "The grammar engine stopped.")) }
        pending = [:]
        for continuation in diagnostics.values { continuation.resume(returning: []) }
        diagnostics = [:]
    }

    func check(_ text: String) async throws -> [GrammarIssue] {
        try await start()
        documents += 1
        let uri = "untitled:lima-\(documents).txt"
        let lines = LineIndex(text)
        notify("textDocument/didOpen", ["textDocument": .object(["uri": .string(uri), "languageId": .string("plaintext"),
                                                                 "version": .number(1), "text": .string(text)])])
        defer { notify("textDocument/didClose", ["textDocument": .object(["uri": .string(uri)])]) }
        let found = await waitForDiagnostics(uri)
        guard !found.isEmpty else { return [] }
        // Quick fixes for the whole document, matched to each diagnostic by range.
        let actions = (try? await request("textDocument/codeAction", [
            "textDocument": .object(["uri": .string(uri)]),
            "range": .object(["start": lines.position(0), "end": lines.position(lines.length)]),
            "context": .object(["diagnostics": .array(found), "only": .array([.string("quickfix")])]),
        ]))?.arrayValue ?? []
        var fixes: [String: [String]] = [:]
        for action in actions {
            for edit in action["edit"]?["changes"]?[uri]?.arrayValue ?? [] {
                let start = lines.offset(edit["range"]?["start"]), end = lines.offset(edit["range"]?["end"])
                guard let replacement = edit["newText"]?.stringValue else { continue }
                let key = "\(start):\(end)"
                if !(fixes[key] ?? []).contains(replacement) { fixes[key, default: []].append(replacement) }
            }
        }
        return found.map { diagnostic in
            let start = lines.offset(diagnostic["range"]?["start"]), end = lines.offset(diagnostic["range"]?["end"])
            let code = diagnostic["code"]?.stringValue ?? diagnostic["code"]?.intValue.map(String.init) ?? ""
            return GrammarIssue(start: start, length: max(0, end - start), message: diagnostic["message"]?.stringValue ?? "",
                                kind: code, replacements: Array((fixes["\(start):\(end)"] ?? []).prefix(5)))
        }.sorted { $0.start < $1.start }
    }

    private func waitForDiagnostics(_ uri: String) async -> [JSONValue] {
        if let found = early.removeValue(forKey: uri) { return found }
        return await withCheckedContinuation { continuation in
            diagnostics[uri] = continuation
            Task {
                try? await Task.sleep(for: .seconds(5))
                self.timeOut(uri)
            }
        }
    }

    private func timeOut(_ uri: String) { diagnostics.removeValue(forKey: uri)?.resume(returning: []) }

    // MARK: Wire

    private func send(_ message: [String: JSONValue]) {
        guard let input, let body = try? JSONEncoder().encode(JSONValue.object(message.merging(["jsonrpc": .string("2.0")]) { $1 })) else { return }
        try? input.write(contentsOf: Data("Content-Length: \(body.count)\r\n\r\n".utf8) + body)
    }

    private func notify(_ method: String, _ params: [String: JSONValue]?) {
        var message: [String: JSONValue] = ["method": .string(method)]
        if let params { message["params"] = .object(params) }
        send(message)
    }

    private func request(_ method: String, _ params: [String: JSONValue]?) async throws -> JSONValue {
        let id = nextID
        nextID += 1
        var message: [String: JSONValue] = ["id": .number(Double(id)), "method": .string(method)]
        if let params { message["params"] = .object(params) }
        return try await withCheckedThrowingContinuation { continuation in
            pending[id] = continuation
            send(message)
        }
    }

    private func receive(_ data: Data) {
        guard !data.isEmpty else { return }
        buffer.append(data)
        while let header = buffer.range(of: Data("\r\n\r\n".utf8)) {
            let head = String(decoding: buffer[buffer.startIndex..<header.lowerBound], as: UTF8.self)
            guard let length = head.split(separator: "\r\n").compactMap({ line -> Int? in
                let parts = line.split(separator: ":", maxSplits: 1)
                return parts.count == 2 && parts[0].lowercased() == "content-length" ? Int(parts[1].trimmingCharacters(in: .whitespaces)) : nil
            }).first else { buffer.removeAll(); return }
            guard buffer.distance(from: header.upperBound, to: buffer.endIndex) >= length else { return }
            let end = buffer.index(header.upperBound, offsetBy: length)
            let body = buffer[header.upperBound..<end]
            buffer = Data(buffer[end...])
            if let message = try? JSONDecoder().decode(JSONValue.self, from: body) { handle(message) }
        }
    }

    private func handle(_ message: JSONValue) {
        let method = message["method"]?.stringValue
        if let id = message["id"]?.intValue, method == nil {
            guard let continuation = pending.removeValue(forKey: id) else { return }
            if let error = message["error"] { continuation.resume(throwing: BridgeError(.internalError, error["message"]?.stringValue ?? "grammar engine error")) }
            else { continuation.resume(returning: message["result"] ?? .null) }
            return
        }
        if method == "textDocument/publishDiagnostics", let uri = message["params"]?["uri"]?.stringValue {
            let found = message["params"]?["diagnostics"]?.arrayValue ?? []
            if let waiting = diagnostics.removeValue(forKey: uri) { waiting.resume(returning: found) } else { early[uri] = found }
            return
        }
        // Requests from the server (configuration, registrations): answer so it carries on.
        if let id = message["id"] {
            let result: JSONValue = method == "workspace/configuration"
                ? .array((message["params"]?["items"]?.arrayValue ?? []).map { _ in .object([:]) }) : .null
            send(["id": id, "result": result])
        }
    }
}

private func withTimeout<T: Sendable>(_ seconds: Double, _ body: @escaping @Sendable () async throws -> T) async throws -> T {
    try await withThrowingTaskGroup(of: T.self) { group in
        group.addTask { try await body() }
        group.addTask { try await Task.sleep(for: .seconds(seconds)); throw CancellationError() }
        let first = try await group.next()!
        group.cancelAll()
        return first
    }
}

/// Starts the engine when a check needs it and stops it when idle.
actor GrammarService {
    static let idle: Duration = .seconds(300)
    static let maxText = 20_000

    private var engine: (any GrammarEngine)?
    private let make: @Sendable () -> (any GrammarEngine)?
    private var lastUse = ContinuousClock.now
    private var idleTask: Task<Void, Never>?

    init(make: @escaping @Sendable () -> (any GrammarEngine)? = { GrammarEngineLocator.path().map { HarperEngine(executable: $0) } }) {
        self.make = make
    }

    var available: Bool { engine != nil || make() != nil }

    func check(_ text: String) async throws -> [GrammarIssue] {
        guard text.utf16.count <= Self.maxText else {
            throw BridgeError(.badRequest, "Lima checks up to 20,000 characters at a time.")
        }
        if text.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty { return [] }
        if engine == nil { engine = make() }
        guard let engine else {
            throw BridgeError(.badRequest, "Lima's grammar engine isn't installed in this build.")
        }
        lastUse = .now
        scheduleStop()
        return try await engine.check(text)
    }

    private func scheduleStop() {
        idleTask?.cancel()
        idleTask = Task { [weak self] in
            try? await Task.sleep(for: Self.idle)
            guard !Task.isCancelled else { return }
            await self?.stopIfIdle()
        }
    }

    private func stopIfIdle() async {
        guard ContinuousClock.now - lastUse >= Self.idle, let engine else { return }
        self.engine = nil
        await engine.stop()
    }
}

/// The field in another app that the grammar shortcut read, so Apply can
/// write the corrected text back. Kept in memory only, for one check.
final class GrammarTarget: @unchecked Sendable {
    let pid: pid_t
    let element: AXUIElement
    /// The text was the selection (Apply replaces it) or the whole field.
    let selection: Bool
    let text: String
    let app: String

    init(pid: pid_t, element: AXUIElement, selection: Bool, text: String, app: String) {
        self.pid = pid
        self.element = element
        self.selection = selection
        self.text = text
        self.app = app
    }

    /// The focused text in the front app: the selection, else the field.
    @MainActor static func front() -> GrammarTarget? {
        guard AXIsProcessTrusted(), let app = NSWorkspace.shared.frontmostApplication else { return nil }
        let owner = AXUIElementCreateApplication(app.processIdentifier)
        var focused: CFTypeRef?
        guard AXUIElementCopyAttributeValue(owner, kAXFocusedUIElementAttribute as CFString, &focused) == .success, let focused,
              CFGetTypeID(focused) == AXUIElementGetTypeID() else { return nil }
        let element = focused as! AXUIElement
        // Never a password field.
        var role: CFTypeRef?
        AXUIElementCopyAttributeValue(element, kAXSubroleAttribute as CFString, &role)
        if (role as? String) == (kAXSecureTextFieldSubrole as String) { return nil }
        var selected: CFTypeRef?
        AXUIElementCopyAttributeValue(element, kAXSelectedTextAttribute as CFString, &selected)
        if let text = selected as? String, !text.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty {
            return GrammarTarget(pid: app.processIdentifier, element: element, selection: true, text: text, app: app.localizedName ?? "")
        }
        var value: CFTypeRef?
        AXUIElementCopyAttributeValue(element, kAXValueAttribute as CFString, &value)
        guard let text = value as? String, !text.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty else { return nil }
        return GrammarTarget(pid: app.processIdentifier, element: element, selection: false, text: text, app: app.localizedName ?? "")
    }

    /// Writes `text` back where it came from, if the field still holds what
    /// was checked. Returns false when it can't (Lima copies it instead).
    @MainActor func write(_ text: String) -> Bool {
        NSRunningApplication(processIdentifier: pid)?.activate()
        if selection {
            return AXUIElementSetAttributeValue(element, kAXSelectedTextAttribute as CFString, text as CFString) == .success
        }
        var value: CFTypeRef?
        AXUIElementCopyAttributeValue(element, kAXValueAttribute as CFString, &value)
        guard (value as? String) == self.text else { return false }
        return AXUIElementSetAttributeValue(element, kAXValueAttribute as CFString, text as CFString) == .success
    }
}

extension Runtime {
    /// ⌃⌘G: ⌘G is Find Next and ⇧⌘G Find Previous (or Go to Folder) in
    /// every Mac app, so the grammar shortcut adds ⌃ (docs/architecture/grammar.md).
    static let defaultGrammarShortcut = "ctrl+cmd+g"

    /// The grammar shortcut, "" when off or when this build has no engine.
    func grammarShortcut() async -> String {
        guard await grammar.available else { return "" }
        return (try? await store.get(String.self, collection: "settings", id: "shortcuts.grammar")) ?? Self.defaultGrammarShortcut
    }

    func registerGrammar() {
        let service = grammar
        // Whether this build has the engine, and the shortcut.
        register("grammar.status") { [unowned self] _, context in
            guard context.origin == .browser else { throw BridgeError(.notAuthorized, "Only Lima checks grammar.") }
            return .object(["available": .bool(await service.available), "engine": .string("Harper"),
                            "shortcut": .string(await self.grammarShortcut()),
                            "asYouType": .bool((try? await self.store.get(Bool.self, collection: "settings", id: "grammar.asYouType")) ?? true)])
        }
        // Underlines while you type, in Lima (on unless you turn it off).
        register("grammar.settings") { [unowned self] params, context in
            try Self.clipboardOwner(context)
            if let value = params?["asYouType"]?.boolValue {
                try await self.store.put(value, collection: "settings", id: "grammar.asYouType")
                self.broadcast("grammar.changed", .object(["asYouType": .bool(value)]))
            }
            return .object(["asYouType": .bool((try? await self.store.get(Bool.self, collection: "settings", id: "grammar.asYouType")) ?? true)])
        }
        // {text} → issues with UTF-16 offsets and fixes. Lima's own windows only.
        register("grammar.check") { params, context in
            guard context.origin == .browser else { throw BridgeError(.notAuthorized, "Only Lima checks grammar.") }
            let started = ContinuousClock.now
            let issues = try await service.check(try params.string("text"))
            let elapsed = ContinuousClock.now - started
            return .object(["issues": try JSONValue.from(issues),
                            "ms": .number(Double(elapsed.components.seconds) * 1000 + Double(elapsed.components.attoseconds) / 1e15)])
        }
        // The system-wide shortcut: read it, or change it ("" turns it off).
        register("shortcuts.grammar") { [unowned self] params, context in
            try Self.clipboardOwner(context)
            if let value = params.optionalString("value") {
                guard value.isEmpty || ClipboardShortcut.parse(value) != nil else { throw BridgeError(.badRequest, "A shortcut needs ⌘ or ⌃ and one letter or number.") }
                guard !ClipboardShortcut.isClipboardKeys(value) else { throw BridgeError(.badRequest, "⌃⌘V opens clipboard history. Choose other keys.") }
                guard ClipboardShortcut.parse(value).map({ $0 != ClipboardShortcut.parse("cmd+g")! && $0 != ClipboardShortcut.parse("cmd+shift+g")! }) ?? true else {
                    throw BridgeError(.badRequest, "⌘G and ⇧⌘G find text in every app. Choose other keys, such as ⌃⌘G.")
                }
                try await self.store.put(value, collection: "settings", id: "shortcuts.grammar")
                await self.shortcuts.configure(grammar: .some(value.isEmpty ? nil : await self.grammarShortcut()))
            }
            return .string(await self.grammarShortcut())
        }
        // Pressed anywhere: the selection (or the field) in the front app is
        // checked, and Lima comes forward with the issues and their fixes.
        // Pressed in Lima, Lima checks the field you're in.
        register("grammar.summon") { [unowned self] _, context in
            try Self.clipboardOwner(context)
            if await Self.limaIsFrontmost() {
                self.broadcast("ui.grammarHere", .object([:]))
                return .null
            }
            guard let target = await GrammarTarget.front() else {
                await Self.bringLimaForward()
                self.broadcast("ui.grammarOpen", .object(["error": .string(AXIsProcessTrusted()
                    ? "Select some text, or click into a text field, then press the shortcut again."
                    : "Lima needs Accessibility (System Settings → Privacy & Security → Accessibility) to read the text you're writing in other apps.")]))
                return .null
            }
            let text = String(target.text.utf16.prefix(GrammarService.maxText)) ?? target.text
            let issues = (try? await service.check(text)) ?? []
            await self.grammarTargetBox.set(target)
            await Self.bringLimaForward()
            self.broadcast("ui.grammarOpen", .object(["text": .string(text), "app": .string(target.app), "selection": .bool(target.selection),
                                                      "issues": try JSONValue.from(issues)]))
            return .null
        }
        // Apply: the corrected text goes back into the other app's field.
        register("grammar.apply") { [unowned self] params, context in
            try Self.clipboardOwner(context)
            let text = try params.string("text")
            guard let target = await self.grammarTargetBox.take() else { throw BridgeError(.badRequest, "That text isn't waiting any more.") }
            let written = await target.write(text)
            if !written {
                await MainActor.run {
                    NSPasteboard.general.clearContents()
                    NSPasteboard.general.setString(text, forType: .string)
                }
            }
            return .object(["written": .bool(written), "app": .string(target.app)])
        }
    }
}

/// The one field waiting for Apply.
actor GrammarTargetBox {
    private var target: GrammarTarget?
    func set(_ target: GrammarTarget) { self.target = target }
    func take() -> GrammarTarget? { defer { target = nil }; return target }
}
