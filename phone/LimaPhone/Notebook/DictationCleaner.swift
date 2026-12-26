import Foundation

/// Cleans a dictation's transcript before it goes into a note, by rules you can
/// read here. Nothing is generated or rewritten by a model: every change is one
/// of these, in this order.
///
/// 1. **Spoken punctuation and structure.** "comma", "period" (or "full stop"),
///    "question mark", "exclamation mark/point", "colon", "semicolon" become the
///    mark; "new line" / "next line" a line break; "new paragraph" / "next
///    paragraph" a blank line; "bullet point", "new bullet", or "bullet" at the
///    start of a sentence or on a line that's already a list item ("bullet eggs
///    bullet milk"), a new `- ` list item. A command word right after
///    "the", "a", "this", "my" and the like is meant as a word ("a new line of
///    shoes", "the comma"), and so is "period" after "trial", "grace", "waiting"
///    and the few other words listed in `periodNouns`.
/// 2. **Fillers.** "um", "uh", "er", "erm", "hmm", "mm", "ah" go (not an
///    upper-case "ER"). "you know" and "like" go only when commas set them off
///    (", you know,", "like, " at the start of a sentence), so "you know the
///    way" and "I like it" stay. "I mean," at the start of a sentence goes.
/// 3. **Repeats and stutters.** A word said twice in a row ("the the") or a
///    phrase of two or three words said twice ("I want I want") is said once,
///    except words that are often doubled on purpose (`keepDoubled`: "had had",
///    "that that", "very very", numbers). A cut-off start ("w- want") goes.
/// 4. **Self-corrections.** "scratch that" (or "delete that", "strike that")
///    takes away the phrase before it, back to the last comma, sentence end or
///    line break. "X, no, Y" and "X, actually Y", "X, sorry, Y", "X, I mean Y",
///    "X, make that Y", "X, or rather Y", "X, no wait, Y" keep only Y when X and
///    Y are the same kind of thing: both numbers or times, both days of the
///    week, both months, or both of today/tomorrow/tonight ("at 5, no, 6 pm" is
///    "at 6 pm"; the old "pm" carries over when the new one has none). With
///    "sorry", "I mean", "make that" and "or rather", two names (capitalized
///    words mid-sentence) count too ("call Sarah, I mean Sam"). Anything else is
///    left as said.
/// 5. **Spacing and capitals.** One space between words, none before a mark,
///    doubled marks made one; a sentence's first letter (and a list item's) is a
///    capital, and "i" is "I".
struct DictationCleaner: Sendable {
    struct Result: Equatable, Sendable {
        var text: String
        var raw: String
        var fillers = 0
        var repeats = 0
        var corrections = 0
        var spoken = 0

        var changed: Bool { text != raw }

        /// "Took out 2 fillers and a repeat", for the toast.
        var summary: String? {
            func count(_ n: Int, _ one: String, _ many: String) -> String? {
                n == 0 ? nil : n == 1 ? "a \(one)" : "\(n) \(many)"
            }
            let parts = [count(fillers, "filler", "fillers"), count(repeats, "repeat", "repeats"),
                         count(corrections, "correction", "corrections")].compactMap { $0 }
            var lines: [String] = []
            if !parts.isEmpty {
                let joined = parts.count == 1 ? parts[0] : parts.dropLast().joined(separator: ", ") + " and " + parts.last!
                lines.append(fillers + repeats > 0 ? "Took out \(joined)" : "Applied \(joined)")
            }
            if spoken > 0 { lines.append(spoken == 1 ? "1 spoken mark" : "\(spoken) spoken marks") }
            return lines.isEmpty ? nil : lines.joined(separator: " · ")
        }
    }

    enum Token: Equatable, Sendable {
        case word(String)
        case mark(Character)
        case lineBreak
        case paragraph
        case bullet

        var word: String? { if case .word(let w) = self { w } else { nil } }
        var lower: String? { word.map(DictationCleaner.normal) }
        var isMark: Bool { if case .mark = self { true } else { false } }
        /// A mark, line or item that ends what came before.
        var endsClause: Bool {
            switch self {
            case .mark(let m): ".?!".contains(m)
            case .lineBreak, .paragraph, .bullet: true
            case .word: false
            }
        }
    }

    // MARK: Word lists

    static let fillers: Set<String> = ["um", "umm", "uh", "uhh", "uhm", "erm", "er", "hmm", "hm", "mm", "ah", "ahh"]
    static let determiners: Set<String> = ["the", "a", "an", "this", "that", "these", "those", "each", "every", "my", "your",
                                           "his", "her", "its", "our", "their", "one", "per", "any", "some"]
    static let periodNouns: Set<String> = ["trial", "grace", "waiting", "free", "billing", "notice", "time", "cooling",
                                           "probation", "probationary", "rest", "school", "class", "lunch", "study", "reporting", "test"]
    static let keepDoubled: Set<String> = ["had", "that", "bye", "ha", "very", "really", "no", "yeah", "knock", "so"]
    static let units: Set<String> = ["am", "pm", "a.m.", "p.m.", "o'clock"]
    static let abbreviations: Set<String> = ["a.m.", "p.m.", "mr.", "mrs.", "ms.", "dr.", "st.", "e.g.", "i.e.", "etc.", "vs."]
    static let numberWords: Set<String> = ["zero", "one", "two", "three", "four", "five", "six", "seven", "eight", "nine", "ten",
                                           "eleven", "twelve", "thirteen", "fourteen", "fifteen", "sixteen", "seventeen", "eighteen",
                                           "nineteen", "twenty", "thirty", "forty", "fifty", "sixty", "hundred", "noon", "midnight"]
    static let weekdays: Set<String> = ["monday", "tuesday", "wednesday", "thursday", "friday", "saturday", "sunday"]
    static let months: Set<String> = ["january", "february", "march", "april", "may", "june", "july", "august",
                                      "september", "october", "november", "december"]
    static let relativeDays: Set<String> = ["today", "tomorrow", "tonight", "yesterday"]

    /// Correction markers; `strong` ones also correct one name with another.
    static let markers: [(words: [String], strong: Bool)] = [
        (["no", "wait"], false), (["i", "mean"], true), (["make", "that"], true), (["or", "rather"], true),
        (["sorry"], true), (["actually"], false), (["no"], false),
    ]

    /// Spoken commands, longest first, and what each becomes.
    static let commands: [(words: [String], token: Token, clauseStartOnly: Bool)] = [
        (["new", "paragraph"], .paragraph, false), (["next", "paragraph"], .paragraph, false),
        (["new", "line"], .lineBreak, false), (["next", "line"], .lineBreak, false),
        (["bullet", "point"], .bullet, false), (["new", "bullet"], .bullet, false), (["next", "bullet"], .bullet, false),
        (["question", "mark"], .mark("?"), false),
        (["exclamation", "point"], .mark("!"), false), (["exclamation", "mark"], .mark("!"), false),
        (["full", "stop"], .mark("."), false), (["period"], .mark("."), false),
        (["comma"], .mark(","), false), (["colon"], .mark(":"), false), (["semicolon"], .mark(";"), false),
        (["bullet"], .bullet, true),
    ]

    static func normal(_ word: String) -> String {
        word.lowercased().replacingOccurrences(of: "\u{2019}", with: "'")
    }

    // MARK: Cleaning

    static func clean(_ raw: String, startsSentence: Bool = true) -> Result {
        var result = Result(text: "", raw: raw)
        var tokens = tokenize(raw)
        tokens = spokenCommands(tokens, &result.spoken)
        tokens = dropFillers(tokens, &result.fillers)
        tokens = dropRepeats(tokens, &result.repeats)
        tokens = applyCorrections(tokens, &result.corrections)
        result.text = render(tokens, startsSentence: startsSentence)
        return result
    }

    /// Words and marks: "milk." is the word and the mark.
    static func tokenize(_ text: String) -> [Token] {
        var out: [Token] = []
        let paragraphs = text.replacingOccurrences(of: "\r\n", with: "\n").components(separatedBy: "\n")
        for (index, line) in paragraphs.enumerated() {
            if index > 0 { out.append(.lineBreak) }
            for chunk in line.split(whereSeparator: { $0 == " " || $0 == "\t" }) {
                var word = String(chunk)
                var leading: [Character] = []
                while let first = word.first, ",.?!:;".contains(first), word.count > 1 { leading.append(first); word.removeFirst() }
                for mark in leading { out.append(.mark(mark)) }
                if abbreviations.contains(normal(word)) {
                    out.append(.word(word))
                    continue
                }
                var trailing: [Character] = []
                while let last = word.last, ",.?!:;".contains(last) { trailing.insert(last, at: 0); word.removeLast() }
                if !word.isEmpty { out.append(.word(word)) }
                for mark in trailing { out.append(.mark(mark)) }
            }
        }
        return out
    }

    private static func clauseStart(_ out: [Token]) -> Bool {
        guard let last = out.last else { return true }
        return last.endsClause
    }

    /// A list item was started on this line ("bullet eggs bullet milk").
    private static func inList(_ out: [Token]) -> Bool {
        for token in out.reversed() {
            if token == .bullet { return true }
            if token == .lineBreak || token == .paragraph { return false }
        }
        return false
    }

    private static func matches(_ tokens: [Token], at index: Int, _ words: [String]) -> Bool {
        guard index + words.count <= tokens.count else { return false }
        for (offset, word) in words.enumerated() where tokens[index + offset].lower != word { return false }
        return true
    }

    static func spokenCommands(_ tokens: [Token], _ count: inout Int) -> [Token] {
        var out: [Token] = []
        var index = 0
        outer: while index < tokens.count {
            if tokens[index].word != nil {
                let previous = out.last?.lower
                for command in commands where matches(tokens, at: index, command.words) {
                    if let previous, determiners.contains(previous) { break }
                    if command.words == ["period"], let previous, periodNouns.contains(previous) { break }
                    if command.clauseStartOnly, !clauseStart(out), !inList(out) { break }
                    // A mark the recognizer put on the command word itself goes with it.
                    var next = index + command.words.count
                    while next < tokens.count, tokens[next].isMark { next += 1 }
                    if case .mark = command.token {
                        // "eggs, comma" said with the recognizer's own comma too: one mark.
                        while let last = out.last, last.isMark { out.removeLast() }
                    }
                    out.append(command.token)
                    count += 1
                    index = next
                    continue outer
                }
            }
            out.append(tokens[index])
            index += 1
        }
        return out
    }

    static func dropFillers(_ tokens: [Token], _ count: inout Int) -> [Token] {
        var out: [Token] = []
        var index = 0
        func setOff(_ length: Int) -> Bool {
            let before = out.last
            let after = index + length < tokens.count ? tokens[index + length] : nil
            let openBefore = before == nil || before == .mark(",") || before!.endsClause
            let closedAfter = after == nil || after!.isMark || after!.endsClause
            // Set off on both sides, and a comma on at least one of them.
            return openBefore && closedAfter && (before == .mark(",") || after == .mark(","))
        }
        /// "it's, you know, broken" is "it's broken": the commas around it go too.
        func drop(_ length: Int) {
            count += 1
            index += length
            let next = index < tokens.count ? tokens[index] : nil
            if next == .mark(",") {
                index += 1
                if out.last == .mark(",") { out.removeLast() }
            } else if out.last == .mark(","), next == nil || next!.isMark || next!.endsClause {
                out.removeLast()
            }
        }
        while index < tokens.count {
            let token = tokens[index]
            if let word = token.word {
                let lower = normal(word)
                if fillers.contains(lower), !(lower == "er" && word == "ER") {
                    count += 1
                    index += 1
                    if index < tokens.count, tokens[index] == .mark(","), out.last == nil || out.last == .mark(",") || out.last!.endsClause {
                        index += 1
                    } else if out.last == .mark(","), index < tokens.count, tokens[index].isMark {
                        out.removeLast()
                    }
                    continue
                }
                if matches(tokens, at: index, ["you", "know"]), setOff(2) { drop(2); continue }
                if lower == "like", setOff(1) { drop(1); continue }
                if matches(tokens, at: index, ["i", "mean"]), clauseStart(out), index + 2 < tokens.count, tokens[index + 2] == .mark(",") {
                    count += 1
                    index += 3
                    continue
                }
            }
            out.append(token)
            index += 1
        }
        return out
    }

    private static func isNumber(_ word: String) -> Bool {
        let lower = normal(word)
        if numberWords.contains(lower) { return true }
        return lower.range(of: #"^\d{1,4}(?::\d{2})?(?:st|nd|rd|th)?$"#, options: .regularExpression) != nil
    }

    static func dropRepeats(_ tokens: [Token], _ count: inout Int) -> [Token] {
        var out: [Token] = []
        var index = 0
        while index < tokens.count {
            let token = tokens[index]
            if let word = token.word {
                let lower = normal(word)
                // "w- want": a cut-off start of the next word.
                if lower.hasSuffix("-"), lower.count > 1, index + 1 < tokens.count, let next = tokens[index + 1].lower,
                   next.hasPrefix(String(lower.dropLast())) {
                    count += 1
                    index += 1
                    continue
                }
                // Phrases of three, then two words said twice.
                var dropped = false
                for length in [3, 2] where out.count >= length && index + length <= tokens.count {
                    let said = out.suffix(length).map(\.lower)
                    let again = tokens[index..<index + length].map(\.lower)
                    if !said.contains(nil), said == again {
                        count += 1
                        index += length
                        dropped = true
                        break
                    }
                }
                if dropped { continue }
                if let previous = out.last?.lower, previous == lower, !keepDoubled.contains(lower), !isNumber(lower) {
                    count += 1
                    index += 1
                    continue
                }
            }
            out.append(token)
            index += 1
        }
        return out
    }

    enum Kind: Equatable { case number, weekday, month, day }

    static func kind(_ word: String) -> Kind? {
        let lower = normal(word)
        if isNumber(lower) { return .number }
        if weekdays.contains(lower) { return .weekday }
        if months.contains(lower) { return .month }
        if relativeDays.contains(lower) { return .day }
        return nil
    }

    private static func isName(_ word: String) -> Bool {
        guard let first = word.first, first.isUppercase, word != "I", word.count > 1 else { return false }
        return word.dropFirst().allSatisfy { $0.isLowercase || $0 == "'" || $0 == "-" }
    }

    static func applyCorrections(_ input: [Token], _ count: inout Int) -> [Token] {
        var tokens = input
        var index = 0
        while index < tokens.count {
            // "scratch that": the phrase before it goes.
            if ["scratch", "delete", "strike"].contains(tokens[index].lower ?? ""), index + 1 < tokens.count, tokens[index + 1].lower == "that" {
                var start = index
                var endMark: Character?
                while start > 0, case .mark(let m) = tokens[start - 1] { endMark = endMark ?? m; start -= 1 }
                while start > 0, tokens[start - 1].word != nil { start -= 1 }
                var end = index + 2
                while end < tokens.count, tokens[end].isMark { end += 1 }
                tokens.removeSubrange(start..<end)
                // "eggs, milk. Scratch that." ends with "eggs." rather than "eggs,".
                if let endMark, ".?!".contains(endMark), start > 0, tokens[start - 1] == .mark(",") {
                    tokens[start - 1] = .mark(endMark)
                }
                count += 1
                index = start
                continue
            }
            var corrected = false
            for marker in markers where matches(tokens, at: index, marker.words) {
                // The old value: the word before (past a mark and a unit like "pm").
                var old = index - 1
                while old >= 0, tokens[old].isMark { old -= 1 }
                var unit: Token?
                if old >= 0, let lower = tokens[old].lower, units.contains(lower) { unit = tokens[old]; old -= 1 }
                var new = index + marker.words.count
                while new < tokens.count, tokens[new].isMark { new += 1 }
                guard old >= 0, new < tokens.count, let oldWord = tokens[old].word, let newWord = tokens[new].word else { break }
                let sameKind = kind(oldWord).map { $0 == kind(newWord) } ?? false
                let oldMidSentence = old > 0 && !tokens[old - 1].endsClause
                let names = marker.strong && oldMidSentence && isName(oldWord) && isName(newWord)
                guard sameKind || names else { break }
                // A unit said with the old value and not the new one carries over.
                let newHasUnit = new + 1 < tokens.count && tokens[new + 1].lower.map(units.contains) == true
                tokens.removeSubrange(old..<new)
                if let unit, !newHasUnit, kind(newWord) == .number { tokens.insert(unit, at: old + 1) }
                count += 1
                index = old
                corrected = true
                break
            }
            if !corrected { index += 1 }
        }
        return tokens
    }

    // MARK: Writing it out

    static func render(_ tokens: [Token], startsSentence: Bool) -> String {
        var out = ""
        var capitalizeNext = startsSentence
        func trimSpaces() { while out.last == " " { out.removeLast() } }
        for token in tokens {
            switch token {
            case .word(var word):
                if ["i", "i'm", "i'll", "i've", "i'd"].contains(normal(word)) { word = "I" + word.dropFirst() }
                if capitalizeNext, let first = word.first { word = first.uppercased() + word.dropFirst() }
                capitalizeNext = false
                if let last = out.last, last != " ", last != "\n" { out.append(" ") }
                out.append(word)
            case .mark(let mark):
                trimSpaces()
                guard let last = out.last, last != "\n", !out.hasSuffix("- ") else { continue }
                if ",.?!:;".contains(last) {
                    if last == mark || ".?!".contains(last) { continue }
                    // ",." is "."
                    out.removeLast()
                }
                out.append(mark)
                if ".?!".contains(mark) { capitalizeNext = true }
            case .lineBreak, .paragraph:
                trimSpaces()
                // At most a blank line between paragraphs.
                let have = out.reversed().prefix { $0 == "\n" }.count
                let wanted = min(2, have + (token == .paragraph ? 2 : 1))
                out.append(String(repeating: "\n", count: max(0, wanted - have)))
                capitalizeNext = true
            case .bullet:
                trimSpaces()
                if out.hasSuffix("- ") { continue }
                if !out.isEmpty, !out.hasSuffix("\n") { out.append("\n") }
                out.append("- ")
                capitalizeNext = true
            }
        }
        trimSpaces()
        return out
    }
}
