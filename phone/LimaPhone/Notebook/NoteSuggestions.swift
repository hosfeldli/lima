import CryptoKit
import Foundation

/// A task or an alarm a note's text seems to ask for, found by rules (below)
/// and shown under the text. Nothing is applied until you tap it.
struct NoteSuggestion: Identifiable, Equatable, Sendable {
    enum Kind: Equatable, Sendable {
        /// "Add as task": the sentence becomes a `- [ ]` line with this text.
        case task(String)
        /// "Set alarm": a one-off alarm at this time.
        case alarm(Date)
    }

    var kind: Kind
    /// The sentence as it is in the text.
    var sentence: String
    /// What to call the alarm, or the task's text.
    var label: String
    /// Stays the same for the same sentence, so a dismissed one stays away.
    var id: String

    /// "from 'remind me at 7 tomorrow'"
    var because: String {
        let quoted = sentence.count > 60 ? String(sentence.prefix(59)) + "…" : sentence
        return "from \u{201C}\(quoted)\u{201D}"
    }

    var isTask: Bool { if case .task = kind { true } else { false } }
}

/// Finds tasks and times in a note's text, with rules you can read here:
///
/// - **A task** is a sentence that starts (after "also", "and", "oh", "ok",
///   "so" or "then") with "I/we need to", "I/we have to", "I/we've got to",
///   "I gotta", "need to", "remember to", "don't forget to", "make sure to",
///   "remind me to", "note to self", "todo" / "to do" / "to-do" or "task:". The
///   task's text is what follows, without its time ("Remind me to call mom at 7"
///   is "Call mom").
/// - **A time** is "in 20 minutes" / "in an hour" / "in half an hour"; "at 7",
///   "at 7:30", "7 pm", "noon", "midnight"; with "today", "tonight",
///   "tomorrow", a weekday ("Friday", "on Friday", "next Friday") and "morning",
///   "afternoon", "evening" or "night". An hour said without am or pm is
///   morning from 7 to 11 and afternoon from 12 to 6, unless the words say
///   otherwise ("tonight", "evening"), and the next time it comes. A day without
///   a time is 9 AM (morning), 2 PM (afternoon), 6 PM (evening), 8 PM (tonight).
///   Dates these rules don't read ("March 3 at 4 pm") come from Foundation's
///   NSDataDetector.
/// - **An alarm** is suggested for a time in a task's sentence, or in one that
///   says "remind me", "reminder", "alarm", "wake me", "remember", "don't
///   forget", "appointment", "meeting", "deadline" or "due". A time on its own
///   ("Dinner was Friday at 3") suggests nothing.
///
/// Lines already ticked off or on a checklist, headings and code are skipped.
enum NoteSuggestions {
    static let leadIn = #"^(?:(?:also|and|oh|ok|okay|so|then|plus)[,\s]+)*"#
    static let taskCues = [
        #"(?:i|we)\s+(?:really\s+|still\s+|also\s+)?(?:need to|have to|'ve got to|’ve got to|have got to|got to|gotta)\s+"#,
        #"need to\s+"#,
        #"(?:remember to|don't forget to|don’t forget to|do not forget to|make sure to|make sure (?:i|we)\s+|remind me to|note to self[:,]?\s*(?:to\s+)?|to-?do[:,]?\s+|to do[:,]?\s+|task:\s*)"#,
    ]
    static let alarmCue = #"\b(?:remind me|reminder|alarm|wake me|wake up|remember|don't forget|don’t forget|appointment|meeting|deadline|due)\b"#

    struct Found: Equatable, Sendable {
        var date: Date
        /// Where the time was said in the sentence.
        var range: Range<String.Index>
    }

    // MARK: Finding them

    /// Suggestions for `text`, the newest (lowest in the note) first, at most `limit`,
    /// without the ones whose id is in `dismissed`.
    static func find(in text: String, now: Date = Date(), calendar: Calendar = .current,
                     dismissed: Set<String> = [], limit: Int = 3) -> [NoteSuggestion] {
        var out: [NoteSuggestion] = []
        for sentence in sentences(in: text).reversed() {
            for suggestion in suggestions(for: sentence, now: now, calendar: calendar) where !dismissed.contains(suggestion.id) {
                out.append(suggestion)
            }
            if out.count >= limit { break }
        }
        return Array(out.prefix(limit))
    }

    /// The sentences of the note's ordinary lines (not checklists, headings or code).
    static func sentences(in text: String) -> [String] {
        var out: [String] = []
        var inCode = false
        for raw in text.components(separatedBy: "\n") {
            let line = raw.trimmingCharacters(in: .whitespaces)
            if line.hasPrefix("```") { inCode.toggle(); continue }
            if inCode || line.isEmpty || line.hasPrefix("#") { continue }
            if line.range(of: #"^[-*+]\s+\[[ xX]\]"#, options: .regularExpression) != nil { continue }
            let body = line.replacingOccurrences(of: #"^(?:[-*+]\s+|\d+\.\s+|>\s*)"#, with: "", options: .regularExpression)
            let ns = body as NSString
            ns.enumerateSubstrings(in: NSRange(location: 0, length: ns.length), options: [.bySentences, .localized]) { sentence, _, _, _ in
                if let sentence = sentence?.trimmingCharacters(in: .whitespacesAndNewlines), !sentence.isEmpty { out.append(sentence) }
            }
        }
        return out
    }

    static func suggestions(for sentence: String, now: Date, calendar: Calendar) -> [NoteSuggestion] {
        let bare = sentence.trimmingCharacters(in: CharacterSet(charactersIn: ".!?,; "))
        let rest = taskText(bare)
        let cued = bare.range(of: alarmCue, options: [.regularExpression, .caseInsensitive]) != nil
        // Only a task's or a reminder's sentence is read for a time.
        guard rest != nil || cued else { return [] }
        let time = findTime(in: bare, now: now, calendar: calendar)
        var out: [NoteSuggestion] = []
        var task: String?
        if let rest {
            var text = rest
            if let time, let inRest = text.range(of: String(bare[time.range]), options: .caseInsensitive) {
                text.removeSubrange(inRest)
            }
            text = tidy(text)
            if !text.isEmpty {
                task = text
                out.append(NoteSuggestion(kind: .task(text), sentence: bare, label: text, id: key("task", bare)))
            }
        }
        if let time, time.date > now {
            var label = task ?? tidy(String(bare.replacingCharacters(in: time.range, with: ""))
                .replacingOccurrences(of: #"(?i)^(?:please\s+)?(?:remind me|set an? alarm|alarm|wake me(?: up)?)\b\s*"#, with: "", options: .regularExpression))
            if label.isEmpty || label.count < 3 { label = "Reminder from your note" }
            out.append(NoteSuggestion(kind: .alarm(time.date), sentence: bare, label: label, id: key("alarm", bare)))
        }
        return out
    }

    /// What follows a task's cue, or nil when the sentence isn't a task.
    static func taskText(_ sentence: String) -> String? {
        for cue in taskCues {
            let pattern = leadIn + cue
            if let found = sentence.range(of: pattern, options: [.regularExpression, .caseInsensitive]) {
                let rest = String(sentence[found.upperBound...])
                return rest.isEmpty ? nil : rest
            }
        }
        return nil
    }

    /// "call the plumber at" is "Call the plumber".
    static func tidy(_ text: String) -> String {
        var out = text.trimmingCharacters(in: .whitespacesAndNewlines.union(CharacterSet(charactersIn: ".,;:!?")))
        out = out.replacingOccurrences(of: #"\s{2,}"#, with: " ", options: .regularExpression)
        while let dangling = out.range(of: #"(?i)\s+(?:at|on|by|in|for|before|around|this|next|,)$"#, options: .regularExpression) {
            out.removeSubrange(dangling)
        }
        out = out.trimmingCharacters(in: .whitespacesAndNewlines.union(CharacterSet(charactersIn: ".,;:!?")))
        if let first = out.first { out = first.uppercased() + out.dropFirst() }
        return out
    }

    static func key(_ kind: String, _ sentence: String) -> String {
        let normal = sentence.lowercased().replacingOccurrences(of: #"\s+"#, with: " ", options: .regularExpression)
        let digest = SHA256.hash(data: Data("\(kind)|\(normal)".utf8))
        return kind + "-" + digest.prefix(12).map { String(format: "%02x", $0) }.joined()
    }

    // MARK: Times

    static let numbers: [String: Int] = [
        "a": 1, "an": 1, "one": 1, "two": 2, "three": 3, "four": 4, "five": 5, "six": 6, "seven": 7, "eight": 8, "nine": 9,
        "ten": 10, "eleven": 11, "twelve": 12, "fifteen": 15, "twenty": 20, "thirty": 30, "forty": 40, "forty-five": 45,
        "fifty": 50, "sixty": 60, "ninety": 90,
    ]
    static let weekdays = ["sunday", "monday", "tuesday", "wednesday", "thursday", "friday", "saturday"]
    private static let numberPattern = #"(\d{1,3}|a|an|one|two|three|four|five|six|seven|eight|nine|ten|eleven|twelve|fifteen|twenty|thirty|forty|forty-five|fifty|sixty|ninety)"#
    private static let hourPattern = #"(\d{1,2}|one|two|three|four|five|six|seven|eight|nine|ten|eleven|twelve)"#

    /// The first time `sentence` names that's still to come, by Lima's rules, then NSDataDetector's.
    static func findTime(in sentence: String, now: Date, calendar: Calendar) -> Found? {
        let options: String.CompareOptions = [.regularExpression, .caseInsensitive]
        // A date by the calendar ("March 3", "3/14") is NSDataDetector's to read.
        if sentence.range(of: #"\b(?:jan|feb|mar|apr|may|jun|jul|aug|sep|oct|nov|dec)[a-z]*\.?\s+\d{1,2}\b|\b\d{1,2}(?:st|nd|rd|th)?\s+of\s+[a-z]+|\b\d{1,2}/\d{1,2}\b"#, options: options) != nil,
           let found = detected(in: sentence, now: now) {
            return found
        }
        // "in 20 minutes", "in an hour", "in half an hour"
        if let found = sentence.range(of: #"\bin half an hour\b"#, options: options) {
            return Found(date: now.addingTimeInterval(1800), range: found)
        }
        if let found = sentence.range(of: #"\bin "# + numberPattern + #" (minutes?|mins?|hours?|hrs?)\b"#, options: options) {
            let words = sentence[found].lowercased().split(separator: " ")
            if words.count >= 3, let amount = Int(words[1]) ?? numbers[String(words[1])] {
                let unit: TimeInterval = words[2].hasPrefix("h") ? 3600 : 60
                return Found(date: now.addingTimeInterval(TimeInterval(amount) * unit), range: found)
            }
        }

        var ranges: [Range<String.Index>] = []
        // The day.
        var day: Date?
        var part: String?
        let lower = sentence.lowercased()
        if let found = sentence.range(of: #"\b(today|tonight|tomorrow)\b"#, options: options) {
            ranges.append(found)
            let word = lower[found]
            day = calendar.startOfDay(for: word == "tomorrow" ? calendar.date(byAdding: .day, value: 1, to: now)! : now)
            if word == "tonight" { part = "night" }
        } else if let found = sentence.range(of: #"\b(?:on |next |this )?(sunday|monday|tuesday|wednesday|thursday|friday|saturday)s?\b"#, options: options) {
            ranges.append(found)
            let name = weekdays.first { lower[found].contains($0) }!
            let target = weekdays.firstIndex(of: name)! + 1
            let today = calendar.component(.weekday, from: now)
            let ahead = (target - today + 7) % 7
            day = calendar.startOfDay(for: calendar.date(byAdding: .day, value: ahead, to: now)!)
            // "next Friday" said on a Friday is a week away; so is "Friday" once its time has passed (below).
            if ahead == 0, lower[found].hasPrefix("next") { day = calendar.date(byAdding: .day, value: 7, to: day!) }
        }
        if let found = sentence.range(of: #"\b(?:in the |this |tomorrow |tonight )?(morning|afternoon|evening|night)\b"#, options: options) {
            ranges.append(found)
            part = part ?? lower[found].split(separator: " ").last.map(String.init)
            if lower[found].hasPrefix("this") || lower[found].hasPrefix("tonight"), day == nil { day = calendar.startOfDay(for: now) }
        }

        // The time of day.
        var hour: Int?
        var minute = 0
        var meridiem: String?
        if let found = sentence.range(of: #"\b(noon|midday|midnight)\b"#, options: options) {
            ranges.append(found)
            hour = lower[found] == "midnight" ? 0 : 12
            meridiem = "set"
            if hour == 0, day == nil { day = calendar.startOfDay(for: calendar.date(byAdding: .day, value: 1, to: now)!) }
        } else if let said = said(clockIn: sentence) {
            ranges.append(said.range)
            hour = said.hour
            minute = said.minute
            meridiem = said.meridiem
        }

        guard day != nil || hour != nil else { return detected(in: sentence, now: now) }

        var date: Date
        if var hour {
            if meridiem == nil || meridiem == "o'clock" {
                // An hour without am or pm.
                if let part, part != "morning", hour < 12 { hour += 12 }
                else if part == nil, hour >= 1, hour <= 6 { hour += 12 }
            } else if meridiem == "pm", hour < 12 { hour += 12 }
            else if meridiem == "am", hour == 12 { hour = 0 }
            let base = day ?? calendar.startOfDay(for: now)
            date = calendar.date(bySettingHour: min(hour, 23), minute: minute, second: 0, of: base) ?? base
            if date <= now {
                if day == nil {
                    // "at 8" said at 10 am is 8 pm; at 9 pm it's tomorrow at 8.
                    let later = date.addingTimeInterval(12 * 3600)
                    if meridiem == nil, hour < 12, calendar.isDate(later, inSameDayAs: now), later > now { date = later }
                    else { date = calendar.date(byAdding: .day, value: 1, to: date)! }
                } else if sentence.range(of: #"\b(sunday|monday|tuesday|wednesday|thursday|friday|saturday)"#, options: options) != nil {
                    date = calendar.date(byAdding: .day, value: 7, to: date)!
                }
            }
        } else {
            let defaultHour = ["morning": 9, "afternoon": 14, "evening": 18, "night": 20][part ?? ""] ?? 9
            date = calendar.date(bySettingHour: defaultHour, minute: 0, second: 0, of: day!) ?? day!
        }
        let range = ranges.dropFirst().reduce(ranges[0]) { min($0.lowerBound, $1.lowerBound)..<max($0.upperBound, $1.upperBound) }
        return Found(date: date, range: range)
    }

    private static let clockExpression = try! NSRegularExpression(
        pattern: #"\b(at |by |around )?"# + hourPattern + #"(?::(\d{2}))?\s?(a\.?m\.?|p\.?m\.?|o'clock|o’clock)?(?=$|[\s,.;!?])"#,
        options: [.caseInsensitive])

    /// The first time of day said: "at 7", "7:30", "7 pm", "seven o'clock". A bare
    /// number ("buy 2 eggs") isn't one: it needs "at", "by" or "around", minutes,
    /// or am, pm or o'clock.
    static func said(clockIn sentence: String) -> (range: Range<String.Index>, hour: Int, minute: Int, meridiem: String?)? {
        let ns = sentence as NSString
        for match in clockExpression.matches(in: sentence, range: NSRange(location: 0, length: ns.length)) {
            func group(_ index: Int) -> String? {
                let range = match.range(at: index)
                return range.location == NSNotFound ? nil : ns.substring(with: range).lowercased()
            }
            guard let hourText = group(2), let hour = Int(hourText) ?? numbers[hourText], hour < 24,
                  let range = Range(match.range, in: sentence) else { continue }
            let minute = group(3).flatMap { Int($0) } ?? 0
            var meridiem: String?
            if let unit = group(4) { meridiem = unit.hasPrefix("a") ? "am" : unit.hasPrefix("p") ? "pm" : "o'clock" }
            if hour > 12 { meridiem = "24h" }
            guard minute < 60, group(1) != nil || group(3) != nil || meridiem != nil else { continue }
            if Int(hourText) == nil, group(1) == nil, meridiem == nil { continue }
            return (range, hour, minute, meridiem)
        }
        return nil
    }

    /// A date Lima's rules don't read, from Foundation's NSDataDetector, if it's to come.
    static func detected(in sentence: String, now: Date) -> Found? {
        guard let detector = try? NSDataDetector(types: NSTextCheckingResult.CheckingType.date.rawValue) else { return nil }
        let ns = sentence as NSString
        for match in detector.matches(in: sentence, range: NSRange(location: 0, length: ns.length)) {
            guard var date = match.date, let range = Range(match.range, in: sentence) else { continue }
            let said = sentence[range].lowercased()
            if said.range(of: #"\d:\d|\d\s?(am|pm|a\.m|p\.m)|o'clock|noon|midnight"#, options: .regularExpression) == nil {
                date = Calendar.current.date(bySettingHour: 9, minute: 0, second: 0, of: date) ?? date
            }
            if date > now { return Found(date: date, range: range) }
        }
        return nil
    }

    // MARK: Applying

    /// The text with `suggestion`'s sentence made a checklist line: the line itself
    /// when it's the whole line, otherwise a new line after it. nil when the
    /// sentence isn't in the text any more.
    static func addTask(_ suggestion: NoteSuggestion, to text: String) -> String? {
        guard case .task(let task) = suggestion.kind,
              let found = text.range(of: suggestion.sentence, options: [.backwards, .caseInsensitive]) else { return nil }
        let ns = text as NSString
        let sentence = NSRange(found, in: text)
        var line = ns.lineRange(for: sentence)
        var lineText = ns.substring(with: line)
        let hasNewline = lineText.hasSuffix("\n")
        if hasNewline {
            line.length -= 1
            lineText.removeLast()
        }
        let indent = String(lineText.prefix { $0 == " " || $0 == "\t" })
        let body = lineText.dropFirst(indent.count).replacingOccurrences(of: #"^(?:[-*+]\s+|\d+\.\s+)"#, with: "", options: .regularExpression)
        let item = indent + "- [ ] " + task
        let rest = (body as NSString).replacingOccurrences(of: suggestion.sentence, with: "", options: [.caseInsensitive],
                                                           range: NSRange(location: 0, length: (body as NSString).length))
        if rest.trimmingCharacters(in: CharacterSet.whitespaces.union(CharacterSet(charactersIn: ".!?,;"))).isEmpty {
            return ns.replacingCharacters(in: line, with: item)
        }
        // The sentence leaves its line and goes under it as the task.
        var local = NSRange(location: sentence.location - line.location, length: sentence.length)
        // With its full stop and the space after it.
        let lineNS = lineText as NSString
        while NSMaxRange(local) < lineNS.length, ".!?;, ".contains(lineNS.substring(with: NSRange(location: NSMaxRange(local), length: 1))) {
            local.length += 1
        }
        var kept = (lineText as NSString).replacingCharacters(in: local, with: "")
        kept = kept.replacingOccurrences(of: #"\s{2,}"#, with: " ", options: .regularExpression)
            .replacingOccurrences(of: #"\s+$"#, with: "", options: .regularExpression)
        return ns.replacingCharacters(in: line, with: kept + "\n" + item)
    }
}
