import SwiftUI
import UIKit

/// The note editor's text: Lima's note format as you type it, with headings,
/// lists, checklists, quotes, code and emphasis styled in place. The text is the
/// note's Markdown exactly, so what's stored is what you wrote.
struct MarkdownTextView: UIViewRepresentable {
    @Binding var text: String
    var focusOnAppear = false

    func makeCoordinator() -> Coordinator { Coordinator(text: $text) }

    func makeUIView(context: Context) -> UITextView {
        let view = UITextView()
        view.delegate = context.coordinator
        view.font = MarkdownStyle.body
        view.textColor = .label
        view.backgroundColor = .clear
        view.alwaysBounceVertical = true
        view.keyboardDismissMode = .interactive
        view.textContainerInset = UIEdgeInsets(top: 12, left: 16, bottom: 40, right: 16)
        view.adjustsFontForContentSizeCategory = true
        view.smartDashesType = .no
        view.smartQuotesType = .default
        view.autocapitalizationType = .sentences
        view.dataDetectorTypes = []
        view.inputAccessoryView = context.coordinator.accessory(for: view)
        view.text = text
        MarkdownStyle.apply(to: view)
        context.coordinator.view = view
        if focusOnAppear {
            DispatchQueue.main.async { view.becomeFirstResponder() }
        }
        return view
    }

    func updateUIView(_ view: UITextView, context: Context) {
        if view.text != text {
            view.text = text
            MarkdownStyle.apply(to: view)
        }
    }

    final class Coordinator: NSObject, UITextViewDelegate {
        var text: Binding<String>
        weak var view: UITextView?

        init(text: Binding<String>) { self.text = text }

        func textViewDidChange(_ view: UITextView) {
            if view.markedTextRange == nil { MarkdownStyle.apply(to: view) }
            text.wrappedValue = view.text
        }

        /// Return continues a list; Return on an empty item ends it.
        func textView(_ view: UITextView, shouldChangeTextIn range: NSRange, replacementText replacement: String) -> Bool {
            guard replacement == "\n", range.length == 0 else { return true }
            let source = view.text as NSString
            let line = source.lineRange(for: NSRange(location: range.location, length: 0))
            let current = source.substring(with: NSRange(location: line.location, length: range.location - line.location))
            guard let marker = Self.listMarker(current) else { return true }
            if current.trimmingCharacters(in: .whitespaces) == marker.trimmingCharacters(in: .whitespaces) {
                replace(in: view, NSRange(location: line.location, length: range.location - line.location), with: "")
                return false
            }
            replace(in: view, range, with: "\n" + Self.nextMarker(marker))
            return false
        }

        static func listMarker(_ line: String) -> String? {
            let patterns = [#"^\s*[-*+] \[[ xX]\] "#, #"^\s*[-*+] "#, #"^\s*\d+\. "#, #"^> "#]
            for pattern in patterns {
                if let found = line.range(of: pattern, options: .regularExpression) { return String(line[found]) }
            }
            return nil
        }

        static func nextMarker(_ marker: String) -> String {
            if let found = marker.range(of: #"\d+"#, options: .regularExpression), let number = Int(marker[found]) {
                return marker.replacingCharacters(in: found, with: String(number + 1))
            }
            return marker.replacingOccurrences(of: "[x]", with: "[ ]").replacingOccurrences(of: "[X]", with: "[ ]")
        }

        private func replace(in view: UITextView, _ range: NSRange, with string: String) {
            guard let start = view.position(from: view.beginningOfDocument, offset: range.location),
                  let end = view.position(from: start, offset: range.length),
                  let textRange = view.textRange(from: start, to: end) else { return }
            view.replace(textRange, withText: string)
        }

        // MARK: The bar above the keyboard

        func accessory(for view: UITextView) -> UIView {
            let bar = UIToolbar(frame: CGRect(x: 0, y: 0, width: 320, height: 44))
            func item(_ symbol: String, _ label: String, _ action: @escaping (UITextView) -> Void) -> UIBarButtonItem {
                let button = UIBarButtonItem(image: UIImage(systemName: symbol), primaryAction: UIAction { [weak view] _ in
                    guard let view else { return }
                    action(view)
                })
                button.accessibilityLabel = label
                return button
            }
            let space = { UIBarButtonItem(systemItem: .flexibleSpace) }
            bar.items = [
                item("number", "Heading") { [weak self] in self?.cycleLine($0, ["# ", "## ", "### ", ""]) },
                space(), item("bold", "Bold") { [weak self] in self?.wrap($0, "**") },
                space(), item("italic", "Italic") { [weak self] in self?.wrap($0, "*") },
                space(), item("list.bullet", "List") { [weak self] in self?.cycleLine($0, ["- ", ""]) },
                space(), item("checklist", "Checklist") { [weak self] in self?.toggleCheck($0) },
                space(), item("text.quote", "Quote") { [weak self] in self?.cycleLine($0, ["> ", ""]) },
                space(), item("chevron.left.forwardslash.chevron.right", "Code") { [weak self] in self?.wrap($0, "`") },
                space(), item("keyboard.chevron.compact.down", "Hide Keyboard") { $0.resignFirstResponder() },
            ]
            bar.sizeToFit()
            return bar
        }

        private static let lineMarker = #"^(?:#{1,6} |[-*+] \[[ xX]\] |[-*+] |\d+\. |> )"#

        /// Puts the next of `markers` at the start of the line the cursor is on.
        private func cycleLine(_ view: UITextView, _ markers: [String]) {
            let source = view.text as NSString
            let line = source.lineRange(for: view.selectedRange)
            let text = source.substring(with: line)
            let current = text.range(of: Self.lineMarker, options: .regularExpression).map { String(text[$0]) } ?? ""
            let next = markers.firstIndex(of: current).map { markers[($0 + 1) % markers.count] } ?? markers[0]
            let cursor = view.selectedRange
            replace(in: view, NSRange(location: line.location, length: (current as NSString).length), with: next)
            let shift = (next as NSString).length - (current as NSString).length
            view.selectedRange = NSRange(location: max(line.location, cursor.location + shift), length: cursor.length)
        }

        /// A checklist item: none, then open, then ticked, then open again.
        private func toggleCheck(_ view: UITextView) {
            let source = view.text as NSString
            let text = source.substring(with: source.lineRange(for: view.selectedRange))
            if text.hasPrefix("- [ ] ") { cycleLine(view, ["- [ ] ", "- [x] "]) }
            else if text.hasPrefix("- [x] ") || text.hasPrefix("- [X] ") { cycleLine(view, ["- [x] ", "- [ ] "]) }
            else { cycleLine(view, ["- [ ] "]) }
        }

        private func wrap(_ view: UITextView, _ mark: String) {
            let range = view.selectedRange
            let selected = (view.text as NSString).substring(with: range)
            replace(in: view, range, with: mark + selected + mark)
            let length = (mark as NSString).length
            view.selectedRange = NSRange(location: range.location + length, length: range.length)
        }
    }
}

/// How the editor shows Lima's Markdown. Only attributes change; the text never does.
@MainActor
enum MarkdownStyle {
    static var body: UIFont { UIFont.preferredFont(forTextStyle: .body) }
    private static var mono: UIFont {
        UIFontMetrics(forTextStyle: .body).scaledFont(for: .monospacedSystemFont(ofSize: 15, weight: .regular))
    }

    private static func font(_ style: UIFont.TextStyle, _ traits: UIFontDescriptor.SymbolicTraits) -> UIFont {
        let base = UIFont.preferredFont(forTextStyle: style)
        guard let descriptor = base.fontDescriptor.withSymbolicTraits(base.fontDescriptor.symbolicTraits.union(traits)) else { return base }
        return UIFont(descriptor: descriptor, size: 0)
    }

    private static let rules: [(NSRegularExpression, (NSTextCheckingResult, NSMutableAttributedString) -> Void)] = {
        func re(_ pattern: String) -> NSRegularExpression { try! NSRegularExpression(pattern: pattern, options: [.anchorsMatchLines]) }
        let dim: [NSAttributedString.Key: Any] = [.foregroundColor: UIColor.tertiaryLabel]
        return [
            // Headings: bigger the fewer the #s.
            (re(#"^(#{1,6}) +(.*)$"#), { match, text in
                let level = match.range(at: 1).length
                let style: UIFont.TextStyle = level == 1 ? .title1 : level == 2 ? .title2 : level == 3 ? .title3 : .headline
                text.addAttribute(.font, value: font(style, .traitBold), range: match.range)
                text.addAttributes(dim, range: match.range(at: 1))
            }),
            // List markers.
            (re(#"^\s*([-*+]|\d+\.) "#), { match, text in text.addAttributes([.foregroundColor: UIColor.secondaryLabel], range: match.range(at: 1)) }),
            // Checklists; a ticked item is crossed out.
            (re(#"^\s*[-*+] (\[[ xX]\]) (.*)$"#), { match, text in
                text.addAttributes([.foregroundColor: UIColor.secondaryLabel], range: match.range(at: 1))
                if (text.string as NSString).substring(with: match.range(at: 1)).lowercased() == "[x]" {
                    text.addAttributes([.strikethroughStyle: NSUnderlineStyle.single.rawValue, .foregroundColor: UIColor.secondaryLabel], range: match.range(at: 2))
                }
            }),
            // Quotes.
            (re(#"^> ?(.*)$"#), { match, text in
                text.addAttributes([.foregroundColor: UIColor.secondaryLabel, .font: font(.body, .traitItalic)], range: match.range)
            }),
            // Bold, italic, strikethrough, code, links.
            (re(#"(\*\*|__)(?=\S)(.+?)(?<=\S)\1"#), { match, text in
                text.addAttribute(.font, value: font(.body, .traitBold), range: match.range(at: 2))
                markers(match, text, dim)
            }),
            (re(#"(?<![*\w])([*_])(?=\S)([^*_\n]+?)(?<=\S)\1(?![*\w])"#), { match, text in
                text.addAttribute(.font, value: font(.body, .traitItalic), range: match.range(at: 2))
                markers(match, text, dim)
            }),
            (re(#"(~~)(?=\S)(.+?)(?<=\S)~~"#), { match, text in
                text.addAttribute(.strikethroughStyle, value: NSUnderlineStyle.single.rawValue, range: match.range(at: 2))
                markers(match, text, dim)
            }),
            (re(#"(`)([^`\n]+)`"#), { match, text in
                text.addAttributes([.font: mono, .backgroundColor: UIColor.tertiarySystemFill], range: match.range(at: 2))
                markers(match, text, dim)
            }),
            (re(#"\[([^\]\n]+)\]\(([^)\s]+)\)"#), { match, text in
                text.addAttributes([.foregroundColor: UIColor(Theme.accent), .underlineStyle: NSUnderlineStyle.single.rawValue], range: match.range(at: 1))
                text.addAttributes(dim, range: match.range(at: 2))
            }),
            // Fenced code, last so nothing inside it is styled as Markdown.
            (re(#"^```[^\n]*\n[\s\S]*?(?:^```\s*$|\z)"#), { match, text in
                text.setAttributes([.font: mono, .foregroundColor: UIColor.label, .backgroundColor: UIColor.secondarySystemFill], range: match.range)
            }),
        ]
    }()

    /// The opening and closing marks of an inline span, dimmed.
    private static func markers(_ match: NSTextCheckingResult, _ text: NSMutableAttributedString, _ dim: [NSAttributedString.Key: Any]) {
        let whole = match.range, inner = match.range(at: 2)
        text.addAttributes(dim, range: NSRange(location: whole.location, length: inner.location - whole.location))
        text.addAttributes(dim, range: NSRange(location: NSMaxRange(inner), length: NSMaxRange(whole) - NSMaxRange(inner)))
    }

    static func apply(to view: UITextView) {
        let storage = view.textStorage
        let all = NSRange(location: 0, length: storage.length)
        let paragraph = NSMutableParagraphStyle()
        paragraph.lineSpacing = 3
        paragraph.paragraphSpacing = 6
        storage.beginEditing()
        storage.setAttributes([.font: body, .foregroundColor: UIColor.label, .paragraphStyle: paragraph], range: all)
        for (expression, style) in rules {
            for match in expression.matches(in: storage.string, range: all) { style(match, storage) }
        }
        storage.endEditing()
        view.typingAttributes = [.font: body, .foregroundColor: UIColor.label, .paragraphStyle: paragraph]
    }
}
