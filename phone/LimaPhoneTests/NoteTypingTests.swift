import SwiftUI
import Testing
import UIKit
@testable import Lima

/// Typing in a note: each letter looks right at once, and text that already looks
/// right is left alone, so iOS's corrections and predictions stay.
@MainActor
struct NoteTypingTests {
    private final class Box { var text = "" }

    private func editor(_ text: String) -> (NoteTextView, MarkdownTextView.Coordinator) {
        let box = Box()
        box.text = text
        let coordinator = MarkdownTextView.Coordinator(text: Binding(get: { box.text }, set: { box.text = $0 }))
        let view = NoteTextView.make()
        view.frame = CGRect(x: 0, y: 0, width: 390, height: 600)
        view.delegate = coordinator
        view.text = text
        MarkdownStyle.apply(to: view)
        coordinator.view = view
        return (view, coordinator)
    }

    /// Counts changes to how text looks that come with no change to the text.
    private final class Counter: NSObject, NSTextStorageDelegate {
        nonisolated(unsafe) var count = 0
        nonisolated func textStorage(_ storage: NSTextStorage, didProcessEditing edited: NSTextStorage.EditActions,
                                     range: NSRange, changeInLength delta: Int) {
            if edited == .editedAttributes { count += 1 }
        }
    }

    private func restyles(_ view: UITextView, while work: () -> Void) -> Int {
        let counter = Counter()
        view.textStorage.delegate = counter
        work()
        view.textStorage.delegate = nil
        return counter.count
    }

    @Test func typingPlainTextRestylesNothing() {
        let (view, coordinator) = editor("Title\nSome text with **bold** and 🙂 in it.\n- [ ] A task\nEnd")
        view.selectedRange = NSRange(location: view.textStorage.length, length: 0)
        let count = restyles(view) {
            for letter in " of a plain line" { view.insertText(String(letter)); coordinator.textViewDidChange(view) }
        }
        #expect(view.text.hasSuffix("End of a plain line"))
        #expect(count == 0, "\(count) restyles for plain typing")
    }

    @Test func aTitlesLettersStartAsTheTitlesAndTheNextLinesAsBody() {
        let (view, coordinator) = editor("")
        MarkdownStyle.setTyping(view)
        #expect(view.typingAttributes[.font] as? UIFont == MarkdownStyle.titleFont)
        for letter in "Trip" { view.insertText(String(letter)); coordinator.textViewDidChange(view) }
        #expect(view.typingAttributes[.font] as? UIFont == MarkdownStyle.titleFont)
        view.insertText("\n"); coordinator.textViewDidChange(view)
        #expect(view.typingAttributes[.font] as? UIFont == MarkdownStyle.body)
    }

    @Test func aChecklistItemShowsABoxAndKeepsItsMarkdown() {
        let source = "Title\n- [ ] milk\n- [x] eggs\n- plain"
        let (view, _) = editor(source)
        let boxAt = { (at: Int) in view.textStorage.attribute(MarkdownStyle.box, at: at, effectiveRange: nil) as? Bool }
        #expect(view.text == source)
        #expect(boxAt(6) == false && boxAt(10) == false)
        #expect(boxAt(17) == true)
        #expect(boxAt(11) == nil && boxAt(12) == nil && boxAt(28) == nil, "only the marker is a box")
        #expect(view.layoutManager is NoteLayoutManager)
    }

    @Test func finishingBoldStillStylesIt() {
        let (view, coordinator) = editor("Title\nA **word*")
        view.selectedRange = NSRange(location: view.textStorage.length, length: 0)
        view.insertText("*"); coordinator.textViewDidChange(view)
        #expect(restyles(view) { view.textStorage.addAttribute(.kern, value: 1, range: NSRange(location: 0, length: 2)) } == 1, "the count sees a restyle")
        let font = view.textStorage.attribute(.font, at: 11, effectiveRange: nil) as? UIFont
        #expect(font?.fontDescriptor.symbolicTraits.contains(.traitBold) == true)
    }

    @Test func theCursorStaysByItsWordsWhenAnotherDevicesEditArrives() {
        let old = "Title\nmine", new = "Title\nfrom the Mac\nmine"
        let edit = NoteEditing.difference(from: old, to: new)
        #expect(NoteEditing.moved((old as NSString).length, by: edit) == (new as NSString).length)
        #expect(NoteEditing.moved(3, by: edit) == 3)
    }
}
