import AppKit
import Foundation
import LimaAuthorization
import LimaProtocol
import LimaRuntime
import LimaShortcuts

/// Lima's helper app as Apple Shortcuts sees it. macOS starts
/// lima-helper.app (no arguments) when a Shortcut runs one of Lima's
/// actions; this runs the App Intents in `LimaShortcuts` against Lima's
/// runtime with the `shortcuts` origin, and quits when idle. An action
/// that needs a window opens Lima first: you ran the Shortcut, so that's
/// asked for. The helper never shows a window or a Dock icon.
enum ShortcutsHost {
    /// Actions where Lima comes forward, because they open something.
    static let opening: Set<String> = ["openURL", "openFolder", "openNote"]
    /// Opens Spotlight results (NSApplication keeps its delegate weakly).
    @MainActor static let delegate = HelperAppDelegate()

    static let activity = Activity()

    final class Activity: @unchecked Sendable {
        private let lock = NSLock()
        private var last = Date()
        private var running = 0
        func begin() { lock.withLock { running += 1; last = Date() } }
        func end() { lock.withLock { running -= 1; last = Date() } }
        var idle: TimeInterval { lock.withLock { running > 0 ? 0 : Date().timeIntervalSince(last) } }
    }

    /// The bundle's main lima-host, so the runtime always starts from it
    /// (not from this helper's copy).
    static var mainHost: String {
        let bundle = Bundle.main.bundleURL
        if bundle.pathExtension == "app", bundle.lastPathComponent == "lima-helper.app" {
            return bundle.deletingLastPathComponent().appendingPathComponent("lima-host").path
        }
        return CommandLine.arguments[0]
    }

    /// Lima.app, two levels up from Contents/MacOS/lima-helper.app.
    static var limaApp: URL? {
        let bundle = Bundle.main.bundleURL
        guard bundle.lastPathComponent == "lima-helper.app" else { return nil }
        return bundle.deletingLastPathComponent().deletingLastPathComponent().deletingLastPathComponent()
    }

    static func install() {
        LimaShortcutsBridge.handler = { request in
            activity.begin()
            defer { activity.end() }
            return try await perform(request.action, request.values)
        }
    }

    static func perform(_ action: String, _ values: [String: String]) async throws -> ShortcutReply {
        var params: [String: JSONValue] = values.mapValues(JSONValue.string)
        params["action"] = .string(action)
        do {
            return reply(action, try await call(params))
        } catch let error as BridgeError where error.message.hasPrefix("noWindow") {
            guard let app = limaApp else { throw ShortcutFailure(message: "Open Lima to run this Shortcut.") }
            let configuration = NSWorkspace.OpenConfiguration()
            configuration.activates = opening.contains(action)
            _ = try? await NSWorkspace.shared.openApplication(at: app, configuration: configuration)
            // A window connects to the runtime within a few seconds.
            for _ in 0..<60 {
                try await Task.sleep(for: .milliseconds(500))
                do { return reply(action, try await call(params)) }
                catch let error as BridgeError where error.message.hasPrefix("noWindow") { continue }
                catch { throw failure(error) }
            }
            throw ShortcutFailure(message: "Lima didn't open a window in time. Open Lima and try again.")
        } catch {
            throw failure(error)
        }
    }

    static func call(_ params: [String: JSONValue]) async throws -> JSONValue {
        try await Task.detached {
            let client = try RuntimeClient.connect(executable: mainHost, origin: .shortcuts)
            defer { client.disconnect() }
            return try client.call("shortcuts.run", params: .object(params))
        }.value
    }

    /// The runtime's answer as Shortcuts output: a sentence, or a list.
    static func reply(_ action: String, _ result: JSONValue) -> ShortcutReply {
        switch action {
        case "folders": return ShortcutReply(message: "", items: (result["message"]?.arrayValue ?? []).compactMap(\.stringValue))
        case "automations": return ShortcutReply(message: "", items: (result["names"]?.arrayValue ?? []).compactMap(\.stringValue))
        case "searchNotes":
            let notes = result["notes"]?.arrayValue ?? []
            return ShortcutReply(message: result["message"]?.stringValue ?? "",
                                 items: notes.map { "# \($0["title"]?.stringValue ?? "")\n\n\($0["text"]?.stringValue ?? "")" })
        case "notes":
            let notes = (result["notes"]?.arrayValue ?? []).compactMap { note -> ShortcutNote? in
                guard let id = note["id"]?.stringValue else { return nil }
                return ShortcutNote(id: id, title: note["title"]?.stringValue ?? "Untitled")
            }
            return ShortcutReply(message: result["message"]?.stringValue ?? "", notes: notes)
        default: return ShortcutReply(message: result["message"]?.stringValue ?? "Done")
        }
    }

    static func failure(_ error: Error) -> ShortcutFailure {
        if let failure = error as? ShortcutFailure { return failure }
        guard let bridge = error as? BridgeError else { return ShortcutFailure(message: String(describing: error)) }
        return ShortcutFailure(message: bridge.message.replacingOccurrences(of: "noWindow: ", with: ""))
    }

    /// Runs as the helper app until it has been idle for two minutes.
    static func runApp() -> Never {
        install()
        // Called from the top of main.swift, on the main thread.
        MainActor.assumeIsolated {
            let app = NSApplication.shared
            app.delegate = delegate
            Timer.scheduledTimer(withTimeInterval: 15, repeats: true) { _ in
                if activity.idle > 120 { exit(0) }
            }
            app.run()
        }
        exit(0)
    }

    /// `lima-host shortcut <action> ['{"key":"value"}']`: the same path as
    /// a Shortcut, for tests and for scripts.
    static func runCommand(_ arguments: [String]) async -> Never {
        guard let action = arguments.first else {
            FileHandle.standardError.write(Data("usage: lima-host shortcut <action> [json]\n".utf8)); exit(64)
        }
        var values: [String: String] = [:]
        if arguments.count > 1, let object = try? JSONDecoder().decode([String: String].self, from: Data(arguments[1].utf8)) { values = object }
        do {
            let answer = try await perform(action, values)
            if !answer.notes.isEmpty {
                print(answer.notes.map { "\($0.id)\t\($0.title)" }.joined(separator: "\n"))
            } else {
                print(answer.items.isEmpty ? answer.message : answer.items.joined(separator: "\n"))
            }
            exit(0)
        } catch {
            FileHandle.standardError.write(Data("\(failure(error).message)\n".utf8))
            exit(1)
        }
    }
}
