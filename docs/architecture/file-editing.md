# Editing files and the code editor

Lima's document viewers (`LimaDocuments.sys.mjs`, `ui/viewer.js`) show many
kinds of file. Four kinds can also be edited and saved back: Markdown, plain
text, code, and CSV/TSV (`editableKind` in `ui/documents.sys.mjs`).

## Pieces

- `ui/text-editing.sys.mjs`: the editing core, pure and tested in
  `browser/tests/text-editing.test.mjs`. Language detection (name, `#!`
  line, then what the text looks like), word and symbol completion from the
  file itself (ranked by exact case, how often a word appears and how near
  it is, then the language's keywords), Return's indent, ⌘/ comments, indent
  unit, line endings, CSV/TSV writing that quotes only where needed and keeps
  the delimiter, line ending, trailing newline and byte-order mark, a
  snapshot undo history for table reshapes, and Markdown highlighting.
- `ui/text-editor.js`: the editor. A plain `<textarea>` carries the text, so
  typing, ⌘Z, spelling, selection, input methods and VoiceOver are the
  system's own; a `<pre>` behind it in the same font and padding shows the
  same text coloured by `codeTokens` (note-extras.js) or `markdownTokens`,
  moved with the textarea's scroll. Edits Lima makes (a completion, an
  indent, a comment) go through `execCommand("insertText")` so they undo
  like typing. Code doesn't wrap and has line numbers; Markdown and text
  wrap like prose. Completion appears only for code.
- `ui/viewer.js`: `editingSession` owns saving: Edited in the bar, Save and
  ⌘S, Undo in the save's toast (writes the previous text back, if the file
  hasn't changed again), the card for a file another app changed (Save Mine,
  Open Theirs), reload on return when you have no changes, and the close
  card. CSV cells are `contenteditable="plaintext-only"`; row and column
  changes are snapshots with ⌘Z and a toast with Undo. Sorting a column only
  sorts the view; the file keeps its order.
- `LimaDocuments.sys.mjs`: `render` adds `version` (modification time and
  size), `editable` and the text's line ending. `write` saves only an
  editable kind, only when the file is still `version` (unless the page
  says Save Mine), by writing a temporary file beside it and renaming it
  over the original, keeping its permissions; a symlink saves through to its
  target. Text that wasn't valid UTF-8 opens read-only, so Lima never
  rewrites bytes it couldn't read. `saveAs` writes what you see to a file
  you pick. `dirty` and `close` drive the close card.

## What a page may reach

The page names no files: `LimaParent` accepts a `document` request only from
`about:lima?view=document&path=…` and only for the path in its own address,
so a viewer can read and save its own file and nothing else
(`documents.py` checks a page asking to write another path is refused).
Saving is plain text written by the browser; no parsing happens, so it
doesn't need the isolated helper that risky parsing uses (`file_isolation.py`).
The new file gets the old one's permissions and, by name, its quarantine,
Finder tags, Finder info and "Where from" (Gecko can't list attributes, so others are lost).

## Why no third-party editor

CodeMirror 6 (MIT) or Monaco (MIT) would be MPL-compatible, but they add
hundreds of kilobytes to the one bundle every Lima page loads (Monaco is
several megabytes) and their own keyboard, undo and accessibility models.
Lima's editor is two small modules (about 500 lines together) on the
textarea the system already provides, and reuses the Notes highlighter.
What it gives up: multiple cursors, folding, very large files with
highlighting (over 50,000 characters show uncoloured), and language
servers. If those are wanted later, CodeMirror 6 is the one to take, loaded
only by the editor tab, not the shared bundle.
