import Foundation
import LimaProtocol

/// A JSON Schema (2020-12, MCP's default dialect) check for what Lima sends
/// to and gets back from other MCP servers: a tool's arguments against its
/// `inputSchema` before the call, and `structuredContent` against its
/// `outputSchema` after. It covers the keywords tool schemas use (types,
/// enums, const, required, properties, additionalProperties, items, sizes,
/// patterns, formats Lima can check, anyOf/oneOf/allOf, $defs and local
/// $ref). Unknown keywords are ignored, so a schema Lima doesn't fully
/// understand never blocks a call.
enum MCPSchema {
    /// Every problem found, as "path: message", at most `limit` of them.
    static func problems(_ value: JSONValue, schema: JSONValue, limit: Int = 8) -> [String] {
        var found: [String] = []
        check(value, schema, root: schema, path: "", depth: 0, into: &found, limit: limit)
        return found
    }

    private static func check(_ value: JSONValue, _ schema: JSONValue, root: JSONValue, path: String, depth: Int,
                              into found: inout [String], limit: Int) {
        guard found.count < limit, depth < 32 else { return }
        if schema == .bool(false) { found.append(at(path, "isn't allowed")); return }
        guard let rules = schema.objectValue else { return }
        func fail(_ message: String) { if found.count < limit { found.append(at(path, message)) } }

        if let reference = rules["$ref"]?.stringValue, let target = resolve(reference, in: root) {
            check(value, target, root: root, path: path, depth: depth + 1, into: &found, limit: limit)
        }
        if let types = rules["type"].map({ $0.arrayValue?.compactMap(\.stringValue) ?? [$0.stringValue].compactMap { $0 } }), !types.isEmpty,
           !types.contains(where: { matches(value, type: $0) }) {
            fail("must be \(types.map(article).joined(separator: " or "))")
            return
        }
        if let choices = rules["enum"]?.arrayValue, !choices.contains(value) {
            fail("must be one of \(choices.prefix(12).map(describe).joined(separator: ", "))")
        }
        if let constant = rules["const"], constant != value { fail("must be \(describe(constant))") }

        switch value {
        case .string(let text):
            let length = text.count
            if let minimum = rules["minLength"]?.doubleValue, Double(length) < minimum { fail("must be at least \(Int(minimum)) characters") }
            if let maximum = rules["maxLength"]?.doubleValue, Double(length) > maximum { fail("must be at most \(Int(maximum)) characters") }
            if let pattern = rules["pattern"]?.stringValue, let expression = try? NSRegularExpression(pattern: pattern),
               expression.firstMatch(in: text, range: NSRange(text.startIndex..., in: text)) == nil {
                fail("doesn't match the pattern \(pattern)")
            }
            if let format = rules["format"]?.stringValue, !formatMatches(text, format) { fail("must be a valid \(format)") }
        case .number(let number):
            if let minimum = rules["minimum"]?.doubleValue, number < minimum { fail("must be at least \(clean(minimum))") }
            if let maximum = rules["maximum"]?.doubleValue, number > maximum { fail("must be at most \(clean(maximum))") }
            if let minimum = rules["exclusiveMinimum"]?.doubleValue, number <= minimum { fail("must be more than \(clean(minimum))") }
            if let maximum = rules["exclusiveMaximum"]?.doubleValue, number >= maximum { fail("must be less than \(clean(maximum))") }
            if let step = rules["multipleOf"]?.doubleValue, step > 0, (number / step).rounded() != number / step { fail("must be a multiple of \(clean(step))") }
        case .array(let items):
            if let minimum = rules["minItems"]?.doubleValue, Double(items.count) < minimum { fail("needs at least \(Int(minimum)) items") }
            if let maximum = rules["maxItems"]?.doubleValue, Double(items.count) > maximum { fail("allows at most \(Int(maximum)) items") }
            if rules["uniqueItems"]?.boolValue == true, Set(items.map(describe)).count != items.count { fail("must not repeat items") }
            let prefix = rules["prefixItems"]?.arrayValue ?? []
            for (index, item) in items.enumerated() {
                let itemSchema = index < prefix.count ? prefix[index] : rules["items"]
                if let itemSchema { check(item, itemSchema, root: root, path: path + "[\(index)]", depth: depth + 1, into: &found, limit: limit) }
            }
        case .object(let fields):
            for name in rules["required"]?.arrayValue?.compactMap(\.stringValue) ?? [] where fields[name] == nil {
                fail("needs “\(name)”")
            }
            let properties = rules["properties"]?.objectValue ?? [:]
            for (name, field) in fields.sorted(by: { $0.key < $1.key }) {
                let child = path.isEmpty ? name : path + "." + name
                if let property = properties[name] {
                    check(field, property, root: root, path: child, depth: depth + 1, into: &found, limit: limit)
                } else if let extra = rules["additionalProperties"] {
                    if extra == .bool(false) { fail("has an unexpected field “\(name)”") }
                    else { check(field, extra, root: root, path: child, depth: depth + 1, into: &found, limit: limit) }
                }
            }
            if let minimum = rules["minProperties"]?.doubleValue, Double(fields.count) < minimum { fail("needs at least \(Int(minimum)) fields") }
        default: break
        }

        for part in rules["allOf"]?.arrayValue ?? [] { check(value, part, root: root, path: path, depth: depth + 1, into: &found, limit: limit) }
        if let options = rules["anyOf"]?.arrayValue, !options.isEmpty,
           !options.contains(where: { problems(value, $0, root: root, depth: depth).isEmpty }) {
            fail("doesn't match any of the allowed shapes")
        }
        if let options = rules["oneOf"]?.arrayValue, !options.isEmpty,
           options.filter({ problems(value, $0, root: root, depth: depth).isEmpty }).count != 1 {
            fail("must match exactly one of the allowed shapes")
        }
        if let excluded = rules["not"], problems(value, excluded, root: root, depth: depth).isEmpty { fail("isn't allowed") }
    }

    private static func problems(_ value: JSONValue, _ schema: JSONValue, root: JSONValue, depth: Int) -> [String] {
        var found: [String] = []
        check(value, schema, root: root, path: "", depth: depth + 1, into: &found, limit: 1)
        return found
    }

    /// `#/$defs/name` and `#/definitions/name` (and deeper local pointers).
    private static func resolve(_ reference: String, in root: JSONValue) -> JSONValue? {
        guard reference.hasPrefix("#") else { return nil }
        var node: JSONValue? = root
        for token in reference.dropFirst().split(separator: "/") {
            let key = token.replacingOccurrences(of: "~1", with: "/").replacingOccurrences(of: "~0", with: "~")
            if let index = Int(key), let list = node?.arrayValue { node = list.indices.contains(index) ? list[index] : nil }
            else { node = node?[key] }
        }
        return node
    }

    static func matches(_ value: JSONValue, type: String) -> Bool {
        switch (type, value) {
        case ("string", .string), ("boolean", .bool), ("null", .null), ("array", .array), ("object", .object), ("number", .number): return true
        case ("integer", .number(let number)): return number.isFinite && number.rounded() == number
        default: return false
        }
    }

    private static func formatMatches(_ text: String, _ format: String) -> Bool {
        switch format {
        case "uri", "url": return URL(string: text)?.scheme != nil
        case "email": return text.range(of: #"^[^@\s]+@[^@\s]+\.[^@\s]+$"#, options: .regularExpression) != nil
        case "date": return text.range(of: #"^\d{4}-\d{2}-\d{2}$"#, options: .regularExpression) != nil
        case "date-time": return MCPTools.time(text) != nil
        case "uuid": return UUID(uuidString: text) != nil
        default: return true
        }
    }

    private static func at(_ path: String, _ message: String) -> String { path.isEmpty ? "The value " + message : path + " " + message }
    private static func article(_ type: String) -> String {
        ["integer": "a whole number", "array": "a list", "object": "an object", "null": "empty", "boolean": "true or false"][type] ?? "a " + type
    }
    private static func clean(_ number: Double) -> String { number.rounded() == number && abs(number) < 1e15 ? String(Int64(number)) : String(number) }
    static func describe(_ value: JSONValue) -> String {
        if let text = value.stringValue { return "“\(text)”" }
        let encoder = JSONEncoder()
        encoder.outputFormatting = [.sortedKeys]
        return (try? encoder.encode(value)).map { String(decoding: $0, as: UTF8.self) } ?? "?"
    }
}
