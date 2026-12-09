import Foundation

/// Templates with variables (browser/overlay/lima/ui/note-templates.sys.mjs
/// reads the same syntax): `{date}`, `{weekday}`, `{time}`, `{title}`,
/// `{date+7}`, and questions asked when the template is used:
/// `{ask:Client}`, `{ask:Owner=Me}`, `{ask:Priority|High|Low}`.
public enum NoteTemplates {
    public struct Variable: Codable, Equatable, Sendable {
        public var name: String
        public var `default`: String
        public var choices: [String]
    }

    public struct Template: Codable, Equatable, Sendable {
        /// A built-in's name (`meeting`) or a template note's id.
        public var id: String
        public var name: String
        /// builtin or note
        public var source: String
        public var markdown: String
        public var variables: [Variable]
    }

    /// Lima's own templates, as the Notebook offers them (notebook.sys.mjs TEMPLATES).
    public static let builtIn: [(id: String, name: String, markdown: String)] = [
        ("meeting", "Meeting", "## Attendees\n\n- \n\n## Agenda\n\n1. \n\n## Notes\n\n\n## Actions\n\n- [ ] "),
        ("project", "Project plan", "## Goal\n\n\n## Milestones\n\n- [ ] \n- [ ] \n\n## Risks\n\n- \n\n## Progress\n\n{{done / tasks as progress}}"),
        ("reading", "Reading notes", "## Source\n\n\n## Key ideas\n\n- \n\n## Quotes\n\n> \n\n## What I think\n"),
        ("budget", "Budget", "Income {{income := 4200 as $}} · Savings goal {{goal := 15 in 0..50 as %}}\n\n| Item | Amount |\n| --- | ---: |\n| Rent | 1500 |\n| Food | 600 |\n| Transport | 180 |\n| Fun | 250 |\n\nSpent {{spent = amount_sum as $}} · Saved {{saved = income - spent as $ | red < 0 | green >= income * goal / 100}}\n\nSaved {{saved / income as progress}} of what you earn.\n\n```chart\n{\"title\": \"Where it goes\", \"type\": \"pie\", \"values\": [{\"label\": \"Spent\", \"formula\": \"spent\"}, {\"label\": \"Saved\", \"formula\": \"max(saved, 0)\"}]}\n```"),
        ("comparison", "Comparison", "Weights: price {{w_price := 3 in 0..5}} · quality {{w_quality := 4 in 0..5}} · support {{w_support := 2 in 0..5}}\n\n| Option | Price | Quality | Support |\n| --- | ---: | ---: | ---: |\n| A | 4 | 3 | 5 |\n| B | 3 | 5 | 2 |\n\nScore A {{a = (4 * w_price + 3 * w_quality + 5 * w_support) / (w_price + w_quality + w_support) as 0.0}} · Score B {{b = (3 * w_price + 5 * w_quality + 2 * w_support) / (w_price + w_quality + w_support) as 0.0}}\n\nBest: {{if(a >= b, 1, 2) as int | green >= 1}} (1 is A, 2 is B)"),
        ("kickoff", "Client kickoff", "# {ask:Client} kickoff\n\nDate: {date} · Owner: {ask:Owner=Me}\n\n## Goals\n\n- \n\n## Next steps\n\n- [ ] Send the summary to {ask:Client} 📅 {date+2}"),
        ("planning", "Planning", "Starts {{start := 2026-12-07}} · Deadline {{deadline := 2027-01-29}}\n\nDays left {{deadline - today as int | red < 7 | amber < 21}} · Weeks of work {{(deadline - start) / 7 as 0.0}}\n\n## Steps\n\n- [ ] Plan\n- [ ] Build\n- [ ] Review\n- [ ] Ship\n\n{{done / tasks as progress}} done"),
    ]

    static let pattern = #"\{(ask:[^{}\n]{1,80}|date[+-]\d{1,4}|date|weekday|time|title)\}"#

    static func question(_ text: String) -> Variable {
        let parts = text.split(separator: "|", omittingEmptySubsequences: false).map { $0.trimmingCharacters(in: .whitespaces) }
        let head = parts.first ?? ""
        let choices = parts.dropFirst().filter { !$0.isEmpty }
        if let equals = head.firstIndex(of: "=") {
            return Variable(name: head[..<equals].trimmingCharacters(in: .whitespaces), default: head[head.index(after: equals)...].trimmingCharacters(in: .whitespaces), choices: Array(choices))
        }
        return Variable(name: head, default: choices.first ?? "", choices: Array(choices))
    }

    /// The questions a template asks, in order, each once.
    public static func variables(_ markdown: String) -> [Variable] {
        var out: [Variable] = []
        for found in NoteStructure.all(pattern, markdown) {
            guard let key = found[1], key.hasPrefix("ask:") else { continue }
            let variable = question(String(key.dropFirst(4)))
            if !variable.name.isEmpty, !out.contains(where: { $0.name.caseInsensitiveCompare(variable.name) == .orderedSame }) { out.append(variable) }
        }
        return out
    }

    /// The template with everything filled in; unanswered questions take
    /// their default.
    public static func fill(_ markdown: String, values: [String: String] = [:], title: String = "", now: Date = Date(),
                            locale: Locale = .current, timeZone: TimeZone = .current) -> String {
        let answers = Dictionary(values.map { ($0.key.trimmingCharacters(in: .whitespaces).lowercased(), $0.value) }, uniquingKeysWith: { first, _ in first })
        guard let regex = try? NSRegularExpression(pattern: pattern) else { return markdown }
        var calendar = Calendar(identifier: .gregorian)
        calendar.timeZone = timeZone
        func format(_ style: String) -> String {
            let formatter = DateFormatter()
            formatter.locale = locale
            formatter.timeZone = timeZone
            formatter.setLocalizedDateFormatFromTemplate(style)
            return formatter.string(from: now)
        }
        var out = ""
        var last = markdown.startIndex
        for match in regex.matches(in: markdown, range: NSRange(markdown.startIndex..., in: markdown)) {
            guard let range = Range(match.range, in: markdown), let keyRange = Range(match.range(at: 1), in: markdown) else { continue }
            out += markdown[last..<range.lowerBound]
            let key = String(markdown[keyRange])
            if key.hasPrefix("ask:") {
                let variable = question(String(key.dropFirst(4)))
                out += answers[variable.name.lowercased()] ?? variable.default
            } else if key == "title" { out += title }
            else if key == "weekday" { out += format("EEEE") }
            else if key == "time" { out += format("jmm") }
            else if key == "date" { out += format("MMMMdyyyy") }
            else {
                let days = Int(key.dropFirst(4)) ?? 0
                let day = calendar.date(byAdding: .day, value: days, to: now) ?? now
                let parts = calendar.dateComponents([.year, .month, .day], from: day)
                out += String(format: "%04d-%02d-%02d", parts.year ?? 0, parts.month ?? 0, parts.day ?? 0)
            }
            last = range.upperBound
        }
        out += markdown[last...]
        return out
    }

    /// Every template: Lima's own, then notes tagged `template`.
    public static func all(notes: [Note]) -> [Template] {
        builtIn.map { Template(id: $0.id, name: $0.name, source: "builtin", markdown: $0.markdown, variables: variables($0.markdown)) }
            + notes.filter { $0.trashedAt == nil && $0.secured != true && $0.kind == .classic && $0.tags.contains("template") }
                .sorted { $0.title.localizedCaseInsensitiveCompare($1.title) == .orderedAscending }
                .map { Template(id: $0.id, name: $0.title.replacingOccurrences(of: #"\s+template$"#, with: "", options: [.regularExpression, .caseInsensitive]),
                                source: "note", markdown: $0.markdown, variables: variables($0.markdown)) }
    }
}
