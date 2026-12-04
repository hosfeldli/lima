import AppKit
import Foundation
import JavaScriptCore
import LimaAuthorization
import LimaProtocol
import LimaSearch

/// Answers computed locally as you type (calculator, unit-free math).
enum InstantAnswers {
    static func answer(for query: String) -> SearchResult? {
        let trimmed = query.trimmingCharacters(in: .whitespaces)
        guard trimmed.count >= 3, trimmed.range(of: #"^[0-9\.\s\+\-\*/\(\)%^−–×·÷]+$"#, options: .regularExpression) != nil,
              trimmed.range(of: #"[\+\-\*/%^−–×·÷]"#, options: .regularExpression) != nil,
              let value = Calculator.evaluate(trimmed), value.isFinite else { return nil }
        let formatted = value.rounded() == value && abs(value) < 1e15 ? String(Int64(value)) : String(format: "%.10g", value)
        return SearchResult(key: "calc", source: "tool", title: "= \(formatted)", subtitle: trimmed, score: 1000,
                            action: SearchAction("copyText", ["text": formatted]))
    }
}

/// Lima's one calculator. The runtime doesn't keep a second engine: it runs
/// the same file Search, ⌘K and note formulas use
/// (`browser/overlay/lima/ui/calculator.sys.mjs`) in JavaScriptCore, so
/// apps connected to Lima (`utils_calculate`), ⌘K's Calculator capability
/// and Search's instant answer give the same answer, with or without a
/// window open. The file is pure functions with no imports.
enum Calculator {
    /// Inside Lima.app the overlay is at Contents/Resources/lima; in
    /// development and tests, in the source tree.
    static func sourceURL(executable: String = CommandLine.arguments.first ?? "") -> URL? {
        let binary = URL(fileURLWithPath: (executable as NSString).resolvingSymlinksInPath)
        let packaged = binary.deletingLastPathComponent().appendingPathComponent("../Resources/lima/ui/calculator.sys.mjs").standardizedFileURL
        if FileManager.default.fileExists(atPath: packaged.path) { return packaged }
        let source = URL(fileURLWithPath: #filePath).deletingLastPathComponent()
            .appendingPathComponent("../../../browser/overlay/lima/ui/calculator.sys.mjs").standardizedFileURL
        return FileManager.default.fileExists(atPath: source.path) ? source : nil
    }

    /// One JavaScriptCore context, made on first use and used one call at a time.
    final class Engine: @unchecked Sendable {
        private let lock = NSLock()
        private var context: JSContext?
        private var tried = false

        func call(_ function: String, _ text: String) -> JSValue? {
            lock.lock(); defer { lock.unlock() }
            if !tried {
                tried = true
                context = Self.load()
            }
            guard let context, let entry = context.objectForKeyedSubscript("__limaCalculator")?.objectForKeyedSubscript(function),
                  !entry.isUndefined else { return nil }
            let result = entry.call(withArguments: [text])
            context.exception = nil
            return result
        }

        var available: Bool { call("answer", "1+1") != nil }

        private static func load() -> JSContext? {
            guard let url = Calculator.sourceURL(), let module = try? String(contentsOf: url, encoding: .utf8),
                  let context = JSContext() else { return nil }
            // The module as a script: its exports become plain declarations.
            let script = module.replacingOccurrences(of: #"(?m)^export (function|const|let|class) "#, with: "$1 ", options: .regularExpression)
            context.evaluateScript(script + "\n;globalThis.__limaCalculator = { answer, evaluate };")
            guard context.exception == nil else { return nil }
            return context
        }
    }

    static let engine = Engine()

    /// Arithmetic only (Search's instant answer): the number, or nil.
    static func evaluate(_ text: String) -> Double? {
        guard let result = engine.call("evaluate", text), result.isObject,
              let value = result.objectForKeyedSubscript("value"), value.isNumber else { return nil }
        let number = value.toDouble()
        return number.isFinite ? number : nil
    }

    /// Everything the calculator answers (sums, percentages, units, dates,
    /// time zones, colours, bases) as one line of text, or nil.
    static func answer(_ text: String) -> String? {
        guard let result = engine.call("answer", text), result.isObject,
              let line = result.objectForKeyedSubscript("text"), line.isString else { return nil }
        return line.toString()
    }
}

enum WorldClock {
    static let zones: [(String, String)] = [
        ("Local", TimeZone.current.identifier), ("UTC", "UTC"), ("San Francisco", "America/Los_Angeles"), ("New York", "America/New_York"),
        ("London", "Europe/London"), ("Berlin", "Europe/Berlin"), ("Mumbai", "Asia/Kolkata"), ("Singapore", "Asia/Singapore"),
        ("Tokyo", "Asia/Tokyo"), ("Sydney", "Australia/Sydney")
    ]

    static func rows(query: String) -> [(String, String, String)] {
        let formatter = DateFormatter()
        formatter.dateFormat = "EEE HH:mm"
        let lower = query.lowercased()
        var matches = zones.filter { lower.isEmpty || $0.0.lowercased().contains(lower) || $0.1.lowercased().contains(lower) }
        if matches.isEmpty, let zone = TimeZone.knownTimeZoneIdentifiers.first(where: { $0.lowercased().contains(lower.replacingOccurrences(of: " ", with: "_")) }) {
            matches = [(zone.split(separator: "/").last.map(String.init)?.replacingOccurrences(of: "_", with: " ") ?? zone, zone)]
        }
        return matches.compactMap { name, identifier in
            guard let zone = TimeZone(identifier: identifier) else { return nil }
            formatter.timeZone = zone
            let time = formatter.string(from: Date())
            return (time, "\(name) · \(zone.abbreviation() ?? identifier)", time)
        }
    }
}

enum EmojiCatalog {
    struct Entry { var emoji: String; var name: String; var group: String = "" }

    /// Every emoji in its group, skin-tone variants left out, for the picker.
    static var groups: JSONValue {
        var order: [String] = []
        var byGroup: [String: [JSONValue]] = [:]
        for entry in all where !entry.name.contains("skin tone") {
            if byGroup[entry.group] == nil { order.append(entry.group) }
            byGroup[entry.group, default: []].append(.array([.string(entry.emoji), .string(entry.name)]))
        }
        return .array(order.filter { $0 != "Component" }.map { .object(["name": .string($0), "emoji": .array(byGroup[$0] ?? [])]) })
    }

    static let all: [Entry] = {
        // Inside Lima.app: Contents/Resources/lima-runtime; in development: the SwiftPM bundle.
        let executable = URL(fileURLWithPath: (CommandLine.arguments[0] as NSString).resolvingSymlinksInPath)
        let packaged = executable.deletingLastPathComponent().appendingPathComponent("../Resources/lima-runtime/emoji-test.txt").standardizedFileURL
        let url = FileManager.default.fileExists(atPath: packaged.path) ? packaged : Bundle.module.url(forResource: "emoji-test", withExtension: "txt")
        guard let url, let text = try? String(contentsOf: url, encoding: .utf8) else { return [] }
        var group = ""
        return text.split(separator: "\n").compactMap { line in
            if line.hasPrefix("# group:") { group = line.dropFirst(8).trimmingCharacters(in: .whitespaces); return nil }
            guard line.contains("; fully-qualified"), let hash = line.firstIndex(of: "#") else { return nil }
            let tail = line[line.index(after: hash)...].trimmingCharacters(in: .whitespaces)
            let parts = tail.split(separator: " ", maxSplits: 2)
            guard parts.count == 3 else { return nil }
            return Entry(emoji: String(parts[0]), name: String(parts[2]), group: group)
        }
    }()

    static func search(_ query: String) -> [Entry] {
        let terms = query.lowercased().split(separator: " ")
        guard !terms.isEmpty else { return Array(all.prefix(40)) }
        return Array(all.filter { entry in terms.allSatisfy { entry.name.lowercased().contains($0) } }.prefix(40))
    }
}
