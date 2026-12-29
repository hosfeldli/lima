import SwiftUI
import UIKit

/// What the note's view (NoteEditorView) asks of its text view: edits that go
/// into the text view's own undo, dictation at the cursor, Find.
@MainActor
final class NoteTextController {
    fileprivate weak var view: UITextView?
    /// The bar's microphone.
    var onDictate: (() -> Void)?

    var selection: NSRange { view?.selectedRange ?? NSRange(location: 0, length: 0) }
    var isEditing: Bool { view?.isFirstResponder == true }

    /// Replaces `range` with `string` as one undoable edit; returns the new text's range.
    @discardableResult
    func replace(_ range: NSRange, with string: String, select: Bool = false) -> NSRange? {
        guard let view, let start = view.position(from: view.beginningOfDocument, offset: range.location),
              let end = view.position(from: start, offset: range.length),
              let textRange = view.textRange(from: start, to: end) else { return nil }
        view.replace(textRange, withText: string)
        (view.delegate as? MarkdownTextView.Coordinator)?.caughtUp(view)
        let inserted = NSRange(location: range.location, length: (string as NSString).length)
        view.selectedRange = select ? inserted : NSRange(location: NSMaxRange(inserted), length: 0)
        view.scrollRangeToVisible(view.selectedRange)
        return inserted
    }

    /// Makes the text `new` with the smallest undoable edit.
    func change(to new: String) {
        guard let view else { return }
        let edit = NoteEditing.difference(from: view.text, to: new)
        replace(edit.range, with: edit.replacement)
    }

    func find() {
        view?.findInteraction?.presentFindNavigator(showingReplace: false)
    }
}

/// The note editor's text: Lima's note format as you type it, with headings,
/// lists, checklists, quotes, code and emphasis styled in place. The text is the
/// note's Markdown exactly, so what's stored is what you wrote. Tapping a
/// checklist item's box ticks it; Return continues a list. Marks (#, **, a link's
/// address) show only on the lines you're on.
struct MarkdownTextView: UIViewRepresentable {
    @Binding var text: String
    var focusOnAppear = false
    /// Where to start: the cursor, on screen.
    var place: Int?
    var controller: NoteTextController?

    func makeCoordinator() -> Coordinator { Coordinator(text: $text) }

    func makeUIView(context: Context) -> UITextView {
        let view = NoteTextView.make()
        view.delegate = context.coordinator
        view.font = MarkdownStyle.body
        view.textColor = Theme.inkText
        view.backgroundColor = .clear
        view.alwaysBounceVertical = true
        view.keyboardDismissMode = .interactive
        view.textContainerInset = UIEdgeInsets(top: 12, left: 16, bottom: 40, right: 16)
        view.adjustsFontForContentSizeCategory = true
        view.smartDashesType = .no
        view.smartQuotesType = .default
        view.autocapitalizationType = .sentences
        view.autocorrectionType = .yes
        view.spellCheckingType = .yes
        view.inlinePredictionType = .yes
        view.dataDetectorTypes = []
        view.isFindInteractionEnabled = true
        view.accessibilityIdentifier = "note-text"
        // Long notes: lay out only what's on screen.
        view.layoutManager.allowsNonContiguousLayout = true
        view.text = text
        MarkdownStyle.apply(to: view)
        context.coordinator.view = view
        context.coordinator.controller = controller
        controller?.view = view
        view.inputAccessoryView = context.coordinator.accessory(for: view)
        context.coordinator.placeholder(in: view)

        let tap = UITapGestureRecognizer(target: context.coordinator, action: #selector(Coordinator.tapped(_:)))
        tap.delegate = context.coordinator
        view.boxTap = tap
        view.addGestureRecognizer(tap)

        if focusOnAppear || place != nil {
            let place = place.map { min(max($0, 0), (text as NSString).length) }, focus = focusOnAppear
            DispatchQueue.main.async { [weak view] in
                guard let view else { return }
                if let place { view.selectedRange = NSRange(location: place, length: 0) }
                if focus { view.becomeFirstResponder() }
                guard let place, place > 0 else { return }
                view.layoutIfNeeded()
                view.scrollRangeToVisible(view.selectedRange)
                // Again above the keyboard, once it's up.
                DispatchQueue.main.asyncAfter(deadline: .now() + 0.4) { [weak view] in
                    guard let view, view.selectedRange.location == place else { return }
                    view.scrollRangeToVisible(view.selectedRange)
                }
            }
        }
        return view
    }

    func updateUIView(_ view: UITextView, context: Context) {
        context.coordinator.controller = controller
        controller?.view = view
        if view.text != text {
            // Another device's edit merged in: the cursor stays by the words it was at.
            let cursor = NoteEditing.moved(view.selectedRange.location, by: NoteEditing.difference(from: view.text, to: text))
            view.text = text
            MarkdownStyle.apply(to: view)
            view.selectedRange = NSRange(location: min(cursor, (text as NSString).length), length: 0)
            context.coordinator.showMarks(view)
            context.coordinator.updatePlaceholder()
        }
    }

    final class Coordinator: NSObject, UITextViewDelegate, UIGestureRecognizerDelegate {
        var text: Binding<String>
        weak var view: UITextView?
        weak var controller: NoteTextController?
        private weak var placeholderLabel: UILabel?
        private weak var undoButton: UIButton?
        private weak var redoButton: UIButton?
        /// The characters an edit touched, restyled after it (not the whole note).
        private var edited: NSRange?

        init(text: Binding<String>) { self.text = text }

        func textViewDidChange(_ view: UITextView) {
            if view.markedTextRange == nil {
                if let edited { MarkdownStyle.apply(to: view, around: edited) } else { MarkdownStyle.apply(to: view) }
                edited = nil
            }
            text.wrappedValue = view.text
            updatePlaceholder()
            updateUndo()
        }

        func textViewDidChangeSelection(_ view: UITextView) {
            // The next letter looks as the ones around it do: a title's is a title's.
            if view.markedTextRange == nil {
                MarkdownStyle.setTyping(view)
                showMarks(view)
            }
            updateUndo()
        }

        func textViewDidBeginEditing(_ view: UITextView) { showMarks(view) }
        func textViewDidEndEditing(_ view: UITextView) { showMarks(view) }

        /// The marks on the lines you're on; without the keyboard, on none.
        func showMarks(_ view: UITextView) {
            guard let layout = view.layoutManager as? NoteLayoutManager else { return }
            layout.reveal(view.isFirstResponder ? (view.textStorage.string as NSString).lineRange(for: view.selectedRange) : nil)
        }

        func textView(_ view: UITextView, shouldChangeTextIn range: NSRange, replacementText replacement: String) -> Bool {
            let changed = NSRange(location: range.location, length: (replacement as NSString).length)
            edited = edited.map { NSUnionRange($0, changed) } ?? changed
            // Return continues a list; Return on an empty item ends it.
            guard replacement == "\n", range.length == 0, let edit = NoteEditing.returnKey(in: view.text, cursor: range.location) else { return true }
            edited = NSRange(location: edit.range.location, length: (edit.replacement as NSString).length)
            replace(in: view, edit.range, with: edit.replacement)
            return false
        }

        private func replace(in view: UITextView, _ range: NSRange, with string: String) {
            guard let start = view.position(from: view.beginningOfDocument, offset: range.location),
                  let end = view.position(from: start, offset: range.length),
                  let textRange = view.textRange(from: start, to: end) else { return }
            edited = edited.map { NSUnionRange($0, NSRange(location: range.location, length: (string as NSString).length)) }
                ?? NSRange(location: range.location, length: (string as NSString).length)
            view.replace(textRange, withText: string)
            caughtUp(view)
        }

        /// After an edit made in code: the binding and the styling follow it, if
        /// the text view didn't already say it changed.
        func caughtUp(_ view: UITextView) {
            if text.wrappedValue != view.text { textViewDidChange(view) }
        }

        // MARK: Ticking a box

        private func offset(of gesture: UIGestureRecognizer, in view: UITextView) -> Int? {
            let point = gesture.location(in: view)
            guard let position = view.closestPosition(to: point) else { return nil }
            // A tap past a short line's end lands on the line, not the box.
            let caret = view.caretRect(for: position)
            guard abs(caret.midY - point.y) < max(caret.height, 22) else { return nil }
            return view.offset(from: view.beginningOfDocument, to: position)
        }

        func gestureRecognizerShouldBegin(_ gesture: UIGestureRecognizer) -> Bool {
            guard let view, let offset = offset(of: gesture, in: view) else { return false }
            return NoteEditing.tapTicks(in: view.text, at: offset)
        }

        func gestureRecognizer(_ gesture: UIGestureRecognizer, shouldRecognizeSimultaneouslyWith other: UIGestureRecognizer) -> Bool { false }

        @objc func tapped(_ gesture: UITapGestureRecognizer) {
            guard let view, let offset = offset(of: gesture, in: view),
                  let edit = NoteEditing.toggleCheckbox(in: view.text, near: offset) else { return }
            let selection = view.selectedRange
            edited = edit.range
            replace(in: view, edit.range, with: edit.replacement)
            view.selectedRange = selection
            UISelectionFeedbackGenerator().selectionChanged()
        }

        // MARK: Empty note

        func placeholder(in view: UITextView) {
            let label = UILabel()
            label.text = "Title"
            label.font = MarkdownStyle.titleFont
            label.textColor = .placeholderText
            label.adjustsFontForContentSizeCategory = true
            label.translatesAutoresizingMaskIntoConstraints = false
            label.isAccessibilityElement = false
            view.addSubview(label)
            NSLayoutConstraint.activate([
                label.leadingAnchor.constraint(equalTo: view.leadingAnchor, constant: view.textContainerInset.left + view.textContainer.lineFragmentPadding),
                label.topAnchor.constraint(equalTo: view.topAnchor, constant: view.textContainerInset.top),
            ])
            placeholderLabel = label
            updatePlaceholder()
        }

        func updatePlaceholder() {
            placeholderLabel?.isHidden = !(view?.text.isEmpty ?? true)
        }

        // MARK: The bar above the keyboard

        private func updateUndo() {
            undoButton?.isEnabled = view?.undoManager?.canUndo == true
            redoButton?.isEnabled = view?.undoManager?.canRedo == true
        }

        func accessory(for view: UITextView) -> UIView {
            let bar = UIInputView(frame: CGRect(x: 0, y: 0, width: 320, height: 46), inputViewStyle: .keyboard)
            bar.allowsSelfSizing = true
            func button(_ symbol: String, _ label: String, _ identifier: String? = nil, _ action: @escaping (UITextView) -> Void) -> UIButton {
                var configuration = UIButton.Configuration.plain()
                configuration.image = UIImage(systemName: symbol, withConfiguration: UIImage.SymbolConfiguration(pointSize: 17, weight: .regular))
                configuration.baseForegroundColor = UIColor(Theme.accent)
                configuration.contentInsets = NSDirectionalEdgeInsets(top: 8, leading: 10, bottom: 8, trailing: 10)
                let button = UIButton(configuration: configuration, primaryAction: UIAction { [weak view] _ in
                    guard let view else { return }
                    action(view)
                })
                button.accessibilityLabel = label
                button.accessibilityIdentifier = identifier
                button.widthAnchor.constraint(greaterThanOrEqualToConstant: 44).isActive = true
                return button
            }
            let undo = button("arrow.uturn.backward", "Undo", "editor-undo") { [weak self] view in
                view.undoManager?.undo()
                self?.restyle(view)
            }
            let redo = button("arrow.uturn.forward", "Redo", "editor-redo") { [weak self] view in
                view.undoManager?.redo()
                self?.restyle(view)
            }
            undoButton = undo
            redoButton = redo
            let tools: [UIView] = [
                undo,
                button("checklist", "Checklist", "editor-checklist") { [weak self] in self?.toggleCheck($0) },
                button("list.bullet", "List") { [weak self] in self?.cycleLine($0, ["- ", ""]) },
                button("textformat.size", "Heading") { [weak self] in self?.cycleLine($0, ["# ", "## ", "### ", ""]) },
                button("bold", "Bold") { [weak self] in self?.wrap($0, "**") },
                button("list.number", "Numbered List") { [weak self] in self?.cycleLine($0, ["1. ", ""]) },
                button("italic", "Italic") { [weak self] in self?.wrap($0, "*") },
                button("strikethrough", "Strikethrough") { [weak self] in self?.wrap($0, "~~") },
                button("text.quote", "Quote") { [weak self] in self?.cycleLine($0, ["> ", ""]) },
                button("chevron.left.forwardslash.chevron.right", "Code") { [weak self] in self?.wrap($0, "`") },
                button("increase.indent", "Indent") { [weak self] in self?.indent($0, by: 1) },
                button("decrease.indent", "Outdent") { [weak self] in self?.indent($0, by: -1) },
                redo,
            ]
            let stack = UIStackView(arrangedSubviews: tools)
            stack.axis = .horizontal
            stack.spacing = 0
            stack.translatesAutoresizingMaskIntoConstraints = false
            let scroll = UIScrollView()
            scroll.showsHorizontalScrollIndicator = false
            scroll.translatesAutoresizingMaskIntoConstraints = false
            scroll.addSubview(stack)

            let dictate = button("mic", "Dictate", "editor-dictate") { [weak self] _ in self?.controller?.onDictate?() }
            let hide = button("keyboard.chevron.compact.down", "Hide Keyboard") { $0.resignFirstResponder() }
            let trailing = UIStackView(arrangedSubviews: [dictate, hide])
            trailing.axis = .horizontal
            trailing.translatesAutoresizingMaskIntoConstraints = false
            let divider = UIView()
            divider.backgroundColor = .separator
            divider.translatesAutoresizingMaskIntoConstraints = false

            bar.addSubview(scroll)
            bar.addSubview(divider)
            bar.addSubview(trailing)
            NSLayoutConstraint.activate([
                scroll.leadingAnchor.constraint(equalTo: bar.leadingAnchor, constant: 4),
                scroll.topAnchor.constraint(equalTo: bar.topAnchor),
                scroll.bottomAnchor.constraint(equalTo: bar.bottomAnchor),
                scroll.trailingAnchor.constraint(equalTo: divider.leadingAnchor),
                stack.leadingAnchor.constraint(equalTo: scroll.contentLayoutGuide.leadingAnchor),
                stack.trailingAnchor.constraint(equalTo: scroll.contentLayoutGuide.trailingAnchor),
                stack.topAnchor.constraint(equalTo: scroll.contentLayoutGuide.topAnchor),
                stack.bottomAnchor.constraint(equalTo: scroll.contentLayoutGuide.bottomAnchor),
                stack.heightAnchor.constraint(equalTo: scroll.frameLayoutGuide.heightAnchor),
                divider.widthAnchor.constraint(equalToConstant: 1 / UIScreen.main.scale),
                divider.topAnchor.constraint(equalTo: bar.topAnchor, constant: 10),
                divider.bottomAnchor.constraint(equalTo: bar.bottomAnchor, constant: -10),
                divider.trailingAnchor.constraint(equalTo: trailing.leadingAnchor, constant: -2),
                trailing.trailingAnchor.constraint(equalTo: bar.trailingAnchor, constant: -4),
                trailing.centerYAnchor.constraint(equalTo: bar.centerYAnchor),
                bar.heightAnchor.constraint(equalToConstant: 46),
            ])
            updateUndo()
            return bar
        }

        private func restyle(_ view: UITextView) {
            MarkdownStyle.apply(to: view)
            text.wrappedValue = view.text
            updatePlaceholder()
            updateUndo()
        }

        private static let lineMarker = #"^(?:#{1,6} |[-*+] \[[ xX]\] |[-*+] |\d+\. |> )"#

        /// Puts the next of `markers` at the start of the line the cursor is on.
        private func cycleLine(_ view: UITextView, _ markers: [String]) {
            let source = view.text as NSString
            let line = source.lineRange(for: view.selectedRange)
            let text = source.substring(with: line)
            let indent = String(text.prefix { $0 == " " || $0 == "\t" })
            let body = String(text.dropFirst(indent.count))
            let current = body.range(of: Self.lineMarker, options: .regularExpression).map { String(body[$0]) } ?? ""
            let next = markers.firstIndex(of: current).map { markers[($0 + 1) % markers.count] } ?? markers[0]
            let cursor = view.selectedRange
            let start = line.location + (indent as NSString).length
            replace(in: view, NSRange(location: start, length: (current as NSString).length), with: next)
            let shift = (next as NSString).length - (current as NSString).length
            view.selectedRange = NSRange(location: max(start, cursor.location + shift), length: cursor.length)
        }

        /// A checklist item: none, then open, then ticked, then open again.
        private func toggleCheck(_ view: UITextView) {
            let source = view.text as NSString
            let text = source.substring(with: source.lineRange(for: view.selectedRange)).trimmingCharacters(in: .whitespaces)
            if text.hasPrefix("- [ ] ") { cycleLine(view, ["- [ ] ", "- [x] "]) }
            else if text.hasPrefix("- [x] ") || text.hasPrefix("- [X] ") { cycleLine(view, ["- [x] ", "- [ ] "]) }
            else { cycleLine(view, ["- [ ] "]) }
        }

        private func indent(_ view: UITextView, by step: Int) {
            let source = view.text as NSString
            let line = source.lineRange(for: NSRange(location: view.selectedRange.location, length: 0))
            let cursor = view.selectedRange
            if step > 0 {
                replace(in: view, NSRange(location: line.location, length: 0), with: "  ")
                view.selectedRange = NSRange(location: cursor.location + 2, length: cursor.length)
            } else {
                let text = source.substring(with: line)
                let spaces = min(2, text.prefix { $0 == " " }.count)
                guard spaces > 0 else { return }
                replace(in: view, NSRange(location: line.location, length: spaces), with: "")
                view.selectedRange = NSRange(location: max(line.location, cursor.location - spaces), length: cursor.length)
            }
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

/// The note's text view: a tap on a checklist box ticks it without moving the
/// cursor or bringing up the keyboard, so the text view's own taps wait for
/// the box's to fail (it fails at once anywhere else).
final class NoteTextView: UITextView {
    /// With the layout that draws a checklist's boxes.
    static func make() -> NoteTextView {
        let storage = NSTextStorage(), layout = NoteLayoutManager()
        let container = NSTextContainer(size: CGSize(width: 0, height: CGFloat.greatestFiniteMagnitude))
        container.widthTracksTextView = true
        storage.addLayoutManager(layout)
        layout.addTextContainer(container)
        return NoteTextView(frame: .zero, textContainer: container)
    }

    weak var boxTap: UITapGestureRecognizer? {
        didSet { gestureRecognizers?.forEach(wait) }
    }

    override func addGestureRecognizer(_ gesture: UIGestureRecognizer) {
        super.addGestureRecognizer(gesture)
        wait(gesture)
    }

    private func wait(_ gesture: UIGestureRecognizer) {
        guard let boxTap, gesture !== boxTap, let tap = gesture as? UITapGestureRecognizer, tap.numberOfTapsRequired == 1 else { return }
        tap.require(toFail: boxTap)
    }
}

/// Draws a box where a checklist item's "- [ ]" is. The characters stay in the text,
/// clear, so what's stored, copied and synced is the note's Markdown as before.
///
/// It also leaves the marks (MarkdownStyle.mark) undrawn, taking no room, except on
/// the lines you're on (`revealed`). That's only how the text is laid out: neither
/// the text nor its attributes change, so typing, corrections, undo and copying
/// see every character, and moving the cursor lays out two lines again at most.
final class NoteLayoutManager: NSLayoutManager {
    /// The lines whose marks show; nil for none.
    private(set) var revealed: NSRange?

    func reveal(_ lines: NSRange?) {
        guard lines != revealed else { return }
        let changed = [revealed, lines].compactMap(\.self)
        revealed = lines
        guard let storage = textStorage else { return }
        for lines in changed {
            let range = NSIntersectionRange(lines, NSRange(location: 0, length: storage.length))
            var marked = false
            storage.enumerateAttribute(MarkdownStyle.mark, in: range) { value, _, stop in
                if value != nil { marked = true; stop.pointee = true }
            }
            guard marked else { continue }
            invalidateGlyphs(forCharacterRange: range, changeInLength: 0, actualCharacterRange: nil)
            invalidateLayout(forCharacterRange: range, actualCharacterRange: nil)
            invalidateDisplay(forCharacterRange: range)
        }
    }

    /// An edit keeps its line's marks showing until the cursor says where it is.
    override func processEditing(for storage: NSTextStorage, edited: NSTextStorage.EditActions, range: NSRange,
                                 changeInLength delta: Int, invalidatedRange: NSRange) {
        if edited.contains(.editedCharacters), let lines = revealed {
            let line = (storage.string as NSString).lineRange(for: range)
            let start = min(lines.location, line.location)
            let end = min(max(NSMaxRange(lines) + max(delta, 0), NSMaxRange(line)), storage.length)
            revealed = NSRange(location: min(start, end), length: max(end - start, 0))
        }
        super.processEditing(for: storage, edited: edited, range: range, changeInLength: delta, invalidatedRange: invalidatedRange)
    }

    override func setGlyphs(_ glyphs: UnsafePointer<CGGlyph>, properties: UnsafePointer<NSLayoutManager.GlyphProperty>,
                            characterIndexes: UnsafePointer<Int>, font: UIFont, forGlyphRange range: NSRange) {
        guard range.length > 0, let storage = textStorage else {
            return super.setGlyphs(glyphs, properties: properties, characterIndexes: characterIndexes, font: font, forGlyphRange: range)
        }
        let first = characterIndexes[0], last = min(characterIndexes[range.length - 1], storage.length - 1)
        var hidden = IndexSet()
        if first <= last {
            storage.enumerateAttribute(MarkdownStyle.mark, in: NSRange(location: first, length: last - first + 1)) { value, marks, _ in
                guard value != nil, let marks = Range(marks) else { return }
                hidden.insert(integersIn: marks)
            }
            if let revealed = revealed.flatMap(Range.init) { hidden.remove(integersIn: revealed) }
        }
        guard !hidden.isEmpty else {
            return super.setGlyphs(glyphs, properties: properties, characterIndexes: characterIndexes, font: font, forGlyphRange: range)
        }
        let shown = (0..<range.length).map { hidden.contains(characterIndexes[$0]) ? .null : properties[$0] }
        super.setGlyphs(glyphs, properties: shown, characterIndexes: characterIndexes, font: font, forGlyphRange: range)
    }

    override func drawGlyphs(forGlyphRange glyphs: NSRange, at origin: CGPoint) {
        super.drawGlyphs(forGlyphRange: glyphs, at: origin)
        guard let storage = textStorage, let container = textContainers.first else { return }
        let characters = characterRange(forGlyphRange: glyphs, actualGlyphRange: nil)
        storage.enumerateAttribute(MarkdownStyle.box, in: characters) { value, range, _ in
            guard let ticked = value as? Bool else { return }
            let marker = glyphRange(forCharacterRange: range, actualCharacterRange: nil)
            let place = boundingRect(forGlyphRange: marker, in: container)
            let size = MarkdownStyle.body.pointSize
            let color = ticked ? UIColor(Theme.accent) : UIColor.secondaryLabel
            guard let image = UIImage(systemName: ticked ? "checkmark.square.fill" : "square",
                                      withConfiguration: UIImage.SymbolConfiguration(pointSize: size, weight: .regular))?
                .withTintColor(color.resolvedColor(with: .current), renderingMode: .alwaysOriginal) else { return }
            // Level with the words: the middle of the line's capitals.
            let line = lineFragmentRect(forGlyphAt: marker.location, effectiveRange: nil)
            let baseline = line.minY + location(forGlyphAt: marker.location).y
            image.draw(at: CGPoint(x: origin.x + place.minX, y: origin.y + baseline - MarkdownStyle.body.capHeight / 2 - image.size.height / 2))
        }
    }
}

/// How the editor shows Lima's Markdown. Only attributes change; the text never does.
@MainActor
enum MarkdownStyle {
    /// A checklist item's marker: true when it's ticked.
    nonisolated static let box = NSAttributedString.Key("LimaChecklistBox")
    /// A mark that shows only while you're on its line (NoteLayoutManager).
    nonisolated static let mark = NSAttributedString.Key("LimaMark")
    static var body: UIFont { UIFont.preferredFont(forTextStyle: .body) }
    /// A note's first line is its title (Note.title(from:)), so it looks like one.
    static var titleFont: UIFont { font(.title2, .traitBold) }
    private static var mono: UIFont {
        UIFontMetrics(forTextStyle: .body).scaledFont(for: .monospacedSystemFont(ofSize: 15, weight: .regular))
    }

    private static func font(_ style: UIFont.TextStyle, _ traits: UIFontDescriptor.SymbolicTraits) -> UIFont {
        let base = UIFont.preferredFont(forTextStyle: style)
        guard let descriptor = base.fontDescriptor.withSymbolicTraits(base.fontDescriptor.symbolicTraits.union(traits)) else { return base }
        return UIFont(descriptor: descriptor, size: 0)
    }

    private static let fence = try! NSRegularExpression(pattern: #"^```"#, options: [.anchorsMatchLines])
    private static let codeBlock = try! NSRegularExpression(pattern: #"^```[^\n]*\n[\s\S]*?(?:^```\s*$|\z)"#, options: [.anchorsMatchLines])

    private static let rules: [(NSRegularExpression, (NSTextCheckingResult, NSMutableAttributedString) -> Void)] = {
        func re(_ pattern: String) -> NSRegularExpression { try! NSRegularExpression(pattern: pattern, options: [.anchorsMatchLines]) }
        let dim: [NSAttributedString.Key: Any] = [.foregroundColor: UIColor.tertiaryLabel]
        // Dimmed while you're on their line, and gone while you aren't.
        let hides = dim.merging([mark: true]) { $1 }
        return [
            // Headings: bigger the fewer the #s.
            (re(#"^(#{1,6}) +(.*)$"#), { match, text in
                let level = match.range(at: 1).length
                let style: UIFont.TextStyle = level == 1 ? .title1 : level == 2 ? .title2 : level == 3 ? .title3 : .headline
                text.addAttribute(.font, value: font(style, .traitBold), range: match.range)
                let words = match.range(at: 2)
                text.addAttributes(words.length > 0 ? hides : dim, range: NSRange(location: match.range.location, length: words.location - match.range.location))
            }),
            // List markers.
            (re(#"^\s*([-*+]|\d+\.) "#), { match, text in text.addAttributes([.foregroundColor: UIColor.secondaryLabel], range: match.range(at: 1)) }),
            // Checklists; a ticked item is crossed out.
            // Its marker is there but clear, and drawn as a box (NoteLayoutManager).
            (re(#"^\s*([-*+] \[([ xX])\]) (.*)$"#), { match, text in
                let ticked = (text.string as NSString).substring(with: match.range(at: 2)) != " "
                text.addAttributes([.foregroundColor: UIColor.clear, .font: mono, .kern: -3, box: ticked], range: match.range(at: 1))
                if ticked {
                    text.addAttributes([.strikethroughStyle: NSUnderlineStyle.single.rawValue, .foregroundColor: UIColor.secondaryLabel], range: match.range(at: 3))
                }
            }),
            // Quotes.
            (re(#"^> ?(.*)$"#), { match, text in
                text.addAttributes([.foregroundColor: UIColor.secondaryLabel, .font: font(.body, .traitItalic)], range: match.range)
            }),
            // Bold, italic, strikethrough, code, links.
            (re(#"(\*\*|__)(?=\S)(.+?)(?<=\S)\1"#), { match, text in
                text.addAttribute(.font, value: font(.body, .traitBold), range: match.range(at: 2))
                markers(match, text, dim, hides)
            }),
            (re(#"(?<![*\w])([*_])(?=\S)([^*_\n]+?)(?<=\S)\1(?![*\w])"#), { match, text in
                text.addAttribute(.font, value: font(.body, .traitItalic), range: match.range(at: 2))
                markers(match, text, dim, hides)
            }),
            (re(#"(\*\*\*)(?=\S)([^*\n]+?)(?<=\S)\*\*\*"#), { match, text in
                text.addAttribute(.font, value: font(.body, [.traitBold, .traitItalic]), range: match.range(at: 2))
                markers(match, text, dim, hides)
            }),
            (re(#"(~~)(?=\S)(.+?)(?<=\S)~~"#), { match, text in
                text.addAttribute(.strikethroughStyle, value: NSUnderlineStyle.single.rawValue, range: match.range(at: 2))
                markers(match, text, dim, hides)
            }),
            (re(#"(`)([^`\n]+)`"#), { match, text in
                text.addAttributes([.font: mono, .backgroundColor: UIColor.tertiarySystemFill], range: match.range(at: 2))
                // What looks like a mark in code is code.
                text.removeAttribute(mark, range: match.range(at: 2))
                markers(match, text, dim, hides)
            }),
            // A link, or a picture by its name.
            (re(#"!?\[([^\]\n]+)\]\(([^)\s]+)\)"#), { match, text in
                let words = match.range(at: 1), end = NSMaxRange(words)
                text.addAttribute(mark, value: true, range: NSRange(location: match.range.location, length: words.location - match.range.location))
                text.addAttribute(mark, value: true, range: NSRange(location: end, length: NSMaxRange(match.range) - end))
                text.addAttributes([.foregroundColor: UIColor(Theme.accent), .underlineStyle: NSUnderlineStyle.single.rawValue], range: match.range(at: 1))
                text.addAttributes(dim, range: match.range(at: 2))
            }),
        ]
    }()

    /// The opening and closing marks of an inline span, dimmed. An underscore stays:
    /// Lima's format reads only stars as emphasis, so it's one of the words.
    private static func markers(_ match: NSTextCheckingResult, _ text: NSMutableAttributedString, _ dim: [NSAttributedString.Key: Any],
                                _ hides: [NSAttributedString.Key: Any]) {
        let whole = match.range, inner = match.range(at: 2)
        let dim = (text.string as NSString).character(at: whole.location) == 0x5F ? dim : hides
        text.addAttributes(dim, range: NSRange(location: whole.location, length: inner.location - whole.location))
        text.addAttributes(dim, range: NSRange(location: NSMaxRange(inner), length: NSMaxRange(whole) - NSMaxRange(inner)))
    }

    private static var paragraph: NSParagraphStyle {
        let paragraph = NSMutableParagraphStyle()
        paragraph.lineSpacing = 3
        paragraph.paragraphSpacing = 6
        return paragraph
    }

    /// Styles the whole note.
    static func apply(to view: UITextView) {
        style(view, NSRange(location: 0, length: view.textStorage.length))
    }

    /// Styles only the lines an edit touched, so typing in a long note stays
    /// quick. An edit on a code fence's line restyles the whole note, since
    /// it can change where every block after it starts and ends.
    static func apply(to view: UITextView, around edited: NSRange) {
        let storage = view.textStorage
        let string = storage.string as NSString
        let location = min(edited.location, string.length)
        let lines = string.lineRange(for: NSRange(location: location, length: min(edited.length, string.length - location)))
        // The first line is the title: an edit near it restyles from the top.
        let range = lines.location <= string.lineRange(for: NSRange(location: 0, length: 0)).length ? NSUnionRange(NSRange(location: 0, length: 0), lines) : lines
        if fence.firstMatch(in: storage.string, range: range) != nil || string.length < 4000 {
            style(view, NSRange(location: 0, length: string.length))
        } else {
            style(view, range)
        }
    }

    private static func style(_ view: UITextView, _ range: NSRange) {
        // Worked out on a copy, and only what looks different is changed in the text
        // view: touching text that's already right, on every letter, takes away iOS's
        // corrections and predictions and lays the note out again.
        let storage = NSMutableAttributedString(attributedString: view.textStorage)
        let all = NSRange(location: 0, length: storage.length)
        let paragraph = self.paragraph
        storage.setAttributes([.font: body, .foregroundColor: Theme.inkText, .paragraphStyle: paragraph], range: range)
        // The title line, unless it's already a heading or a list.
        let first = (storage.string as NSString).lineRange(for: NSRange(location: 0, length: 0))
        if NSIntersectionRange(first, range).length > 0 || range.location == 0 {
            let line = (storage.string as NSString).substring(with: first)
            if !line.isEmpty, NoteEditing.listMarker(line) == nil, !line.hasPrefix("#"), !line.hasPrefix("```") {
                storage.addAttribute(.font, value: titleFont, range: first)
            }
        }
        for (expression, style) in rules {
            for match in expression.matches(in: storage.string, range: range) { style(match, storage) }
        }
        // Fenced code, last so nothing inside it is styled as Markdown. Found in the
        // whole note (a block can start above the edit) and drawn where it meets it.
        for match in codeBlock.matches(in: storage.string, range: all) {
            let inside = NSIntersectionRange(match.range, range)
            if inside.length > 0 {
                storage.setAttributes([.font: mono, .foregroundColor: Theme.inkText, .backgroundColor: UIColor.secondarySystemFill,
                                       .paragraphStyle: paragraph], range: inside)
            }
        }
        copy(storage, to: view.textStorage, in: range)
        setTyping(view)
    }

    private static let keys: [NSAttributedString.Key] = [.font, .foregroundColor, .backgroundColor, .paragraphStyle, .strikethroughStyle, .underlineStyle, .kern, box, mark]

    private static func copy(_ styled: NSAttributedString, to storage: NSTextStorage, in range: NSRange) {
        var changes: [(NSRange, [NSAttributedString.Key: Any])] = []
        var at = range.location
        while at < NSMaxRange(range) {
            var a = NSRange(), b = NSRange()
            let wanted = styled.attributes(at: at, effectiveRange: &a)
            let now = storage.attributes(at: at, effectiveRange: &b)
            let end = min(NSMaxRange(a), NSMaxRange(b), NSMaxRange(range))
            let same = keys.allSatisfy { key in
                // iOS draws an emoji in its own font and keeps the one it was given beside it.
                let shown = key == .font ? now[NSAttributedString.Key("NSOriginalFont")] ?? now[key] : now[key]
                return (wanted[key] as? NSObject) == (shown as? NSObject)
            }
            if !same { changes.append((NSRange(location: at, length: end - at), wanted)) }
            at = end
        }
        guard !changes.isEmpty else { return }
        storage.beginEditing()
        for (range, attributes) in changes { storage.setAttributes(attributes, range: range) }
        storage.endEditing()
    }

    /// How the next letter typed looks: as the title on the first line, as the
    /// heading on a heading's, else as body text.
    static func setTyping(_ view: UITextView) {
        let source = view.textStorage.string as NSString
        let line = source.lineRange(for: NSRange(location: min(view.selectedRange.location, source.length), length: 0))
        let text = source.substring(with: line)
        var font = body
        if let marks = text.range(of: #"^#{1,6} "#, options: .regularExpression) {
            let level = text.distance(from: marks.lowerBound, to: marks.upperBound) - 1
            font = Self.font(level == 1 ? .title1 : level == 2 ? .title2 : level == 3 ? .title3 : .headline, .traitBold)
        } else if line.location == 0, NoteEditing.listMarker(text) == nil, !text.hasPrefix("#"), !text.hasPrefix("```") {
            font = titleFont
        }
        view.typingAttributes = [.font: font, .foregroundColor: Theme.inkText, .paragraphStyle: paragraph]
    }
}
