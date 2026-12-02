# Notes editor

Lima 6 replaces the Notes editor's contenteditable area and `document.execCommand` with a structured editor. This document records open decision 1 of the [Lima 6 brief](lima-6-brief.md), the decision between ProseMirror and Lexical. It also describes how the new editor maps onto the stored note format and the evidence for the [validation checklist](lima-6-validation.md) §4.

The new editor ships behind **Settings → Notes → Advanced → "Use the new editor"** (page pref `notesEditor` = `structured`). The setting is off by default for this release. When it is off, notes open in the classic editor and the page never loads ProseMirror.

## Decision: ProseMirror

Both editors were bundled with esbuild 0.28.2 from npm on 2 December 2026. Each bundle held the set of modules that the Notes editor needs: rich text, lists, tables, history, links, Markdown input and clipboard handling.

| | Minified | Minified + gzip | Unminified | Unminified + gzip |
|---|---:|---:|---:|---:|
| ProseMirror: model, state, view, transform, commands, keymap, history, inputrules, schema-list, tables, dropcursor and gapcursor | 272 KB | 85 KB | 574 KB | 134 KB |
| Lexical 0.54.0: lexical and @lexical/rich-text, list, table, history, link, markdown, utils, selection, clipboard and html | 576 KB | 190 KB | 896 KB | 232 KB |

The Lexical row covers only the modules a vanilla setup needs. Lexical renders custom blocks through `DecoratorNode`, which is built around React. Without React, each of the 14 interactive block kinds would need its own mount and unmount code. Lexical does not win on bundle size, which was the brief's condition for choosing it.

ProseMirror fits the existing note format for these reasons:

- **Interactive blocks.** `rich-content.js` already builds each block, value chip and embed as a DOM element. A ProseMirror `NodeView` hosts that element unchanged. Lexical would need wrapper code for each block.
- **Exact round trips.** ProseMirror documents are immutable and share unchanged nodes between versions. The serializer can therefore detect an untouched block by identity and write back its original bytes (see below). Lexical's mutable node tree would need dirty tracking for each node.
- **A schema that can express the format's limits.** The format cannot nest inline formatting, so each mark sets `excludes: "_"`. Quotes hold a single run of text. The schema therefore contains only structures that the format can store.

### Vendored build

`browser/overlay/lima/ui/vendor/prosemirror.js` is a single classic script that defines `LimaProseMirror`. `note-editor.js` loads it from `resource://lima-ui/` the first time a note opens with the setting on. It is not part of `bundle.js`. `bundle_ui.py` cannot bundle ProseMirror's packages, which import one another, and leaving it out keeps the classic path unchanged.

| Package | Version | License |
|---|---|---|
| prosemirror-model | 1.25.13 | MIT |
| prosemirror-state | 1.4.4 | MIT |
| prosemirror-view | 1.42.9 | MIT |
| prosemirror-transform | 1.12.6 | MIT |
| prosemirror-commands | 1.7.2 | MIT |
| prosemirror-keymap | 1.2.3 | MIT |
| prosemirror-history | 1.5.1 | MIT |
| prosemirror-inputrules | 1.6.0 | MIT |
| prosemirror-schema-list | 1.6.0 | MIT |
| prosemirror-tables | 1.8.5 | MIT |
| prosemirror-dropcursor | 1.8.4 | MIT |
| prosemirror-gapcursor | 1.4.1 | MIT |
| orderedmap | 2.1.1 | MIT |
| rope-sequence | 1.3.4 | MIT |
| w3c-keyname | 2.2.8 | MIT |

Each version is the newest release published at least two weeks before the build. `browser/vendor/prosemirror/package.json` pins the versions with overrides, and `package-lock.json` records their integrity hashes. Copyright © Marijn Haverbeke and others; the full MIT notices head the vendored file.

- Rebuild the file with `browser/scripts/vendor_prosemirror.sh`, which a developer runs when updating ProseMirror. It runs `npm ci --ignore-scripts` against the lockfile and fails if any package is not MIT licensed. It writes the bundle unminified so changes can be reviewed.
- The repack never fetches anything. It copies the file with the overlay and checks its SHA-256 against `browser/vendor-assets.json`, which must be updated after every rebuild.

The app grows by 613 KB for the vendored file (136 KB gzipped), plus about 86 KB of Lima source in `bundle.js` (`note-format.sys.mjs` and `note-editor.js`, 25 KB gzipped).

## Format mapping

`note-format.sys.mjs` is pure, so Node tests can load it. It holds the schema spec, a parser that follows `lib.js` `markdown()` rule for rule, and a writer that follows `notes.js` `toMarkdown()`.

| Stored Markdown | Node or mark |
|---|---|
| Paragraph (consecutive lines join with a space) | `paragraph` |
| `#`–`######` | `heading { level }` |
| `> …` lines | `blockquote` (inline content, consecutive lines separated by `hard_break`) |
| Fenced block with an unknown language, or one whose content isn't valid | `code_block { language }` |
| Fenced block whose kind `artifactFromBlock` accepts (chart, calculator, when, checklist, quiz, details, map, recipe, form, color, timeline, diagram, document, compare) | `artifact { kind, source }`, a node view running the existing block |
| `---` / `***` | `horizontal_rule` |
| `-`/`*`/`+` and `1.` lists, nested by indent | `bullet_list`, `ordered_list`, `list_item { checked }` (`null`, or true/false for `[x]`/`[ ]`) |
| Pipe tables with alignment | `table` › `table_row` › `table_header`/`table_cell { align }` (inline content) |
| `:::columns` … `:::column` … `:::end` | `columns` › `column` (1–3) |
| `::embed URL` and `<iframe src>` | `embed { url }`, a node view showing the existing preview card |
| `**b**` `*i*` `~~s~~` `` `c` `` `[label](href)` | marks `strong`, `em`, `strike`, `code` and `link`, which never nest |
| `{{…}}` | `value { source }`, a node view running the existing value chip |
| `[[Title]]` | `note_link { title }` |
| `![alt\|width](src)`, including `lima-attachment:` and `data:` | `image { src, alt, width }` |
| `[name.pdf](lima-attachment:….pdf)` | `link` mark |

The editor keeps the format's own quirks so that a note means the same in either editor. It adds no escaping, and an empty to-do is not saved.

### Round trip

`parseNote` records the source text of each top-level block and the text between blocks. `serializeNote` writes a block that is still the same node object with its original text and spacing. It writes only the blocks that an edit touched in the canonical form. As a result:

- **Load → save is byte-for-byte identical for every note**, including CRLF line endings, odd list markers, multi-line paragraphs and trailing spaces. Opening a note never writes a revision.
- **An edit rewrites only the block it touched.** A new or moved block is separated from its neighbours by a blank line. An unclosed fence or column set reads to the end of the note, so the editor closes it once anything follows it.
- **A fresh save (`serializeNote(doc)`) of a canonically written note is byte-identical.** For other notes it is semantically identical: it reads back as the same document, ignoring spaces at the edges of a line and the last line break of a code block. Both renderers drop those. A second save is stable.

The corpus in `browser/tests/fixtures/notes/` covers every node and mark in the schema: text styles, headings 1–6, quotes, lists, tasks, tables, code with and without a language, all value kinds, all 14 block kinds and an invalid one, images, PDFs, embeds, columns, captures and legacy spellings.

| Check | Where | Result |
|---|---|---|
| Load → save equals the original byte for byte (10 notes, including a CRLF copy, an empty note and a blank one) | `node --test browser/tests/note-format.test.mjs` | Pass |
| ProseMirror's `doc.check()` and `toJSON()` match the parser's output | same | Pass |
| A fresh save of the 7 canonical notes is byte-identical; every note reads back the same | same | Pass |
| An edit rewrites only its block; others stay byte for byte | same | Pass |
| In packaged Lima, all 8 fixtures open without a new revision, save back byte for byte and keep the other blocks byte for byte when a block is added | `browser/tests/notes_editor.py` | Pass |
| A fresh save compared with what the classic editor writes after any edit | same | 3 fixtures are identical. 5 differ only where the classic editor loses content: code-block languages, line breaks within quotes, web image addresses (`[image: …]`) and non-web link addresses. The new editor keeps all of these. |

## Behaviour

- **Undo.** Each note has one history covering text, formatting, blocks, interactive values and to-dos. A new word starts a new undo step, so ⌘Z takes back one word at a time.
- **Markdown as you type.** `#`–`######`, `-`/`*`/`+`, `1.`, `[]`/`[x]`, `>`, ```` ``` ```` (with a language, followed by a space or Return), `---`, `**b**`, `*i*`, `~~s~~` and `` `c` `` convert as you type. Backspace at the start undoes a conversion. ⌘/ shows the note's Markdown in a text area, and a second ⌘/ makes the edited Markdown the document as one undoable change.
- **Paste from the web.** Headings, lists, links, tables, images, bold and italic survive, and site styling, scripts and `<style>` are dropped. A table cell or quote with several paragraphs keeps them as line breaks. Images from web addresses are saved with the note through `notes.image.add`; if that fails, the address stays. Copying out puts Markdown on the plain-text clipboard.
- **Autosave.** Every change marks the note dirty, and the save runs 300 ms later in an idle callback. Saving never replaces the editor state, so the cursor and selection stay where they are. A save that conflicts offers Save a copy, as before. Serialization stays on the main thread. Lima's pages have an `about:` origin, and their `resource://` scripts cannot start a Web Worker. With untouched blocks kept as written, serializing a 50,000-word note takes 0.2 ms.
- **Find in note.** ⌘F opens a find bar that highlights matches. Enter or ⌘G goes to the next match, and ⇧Enter or ⇧⌘G to the previous one. The browser's find bar does not open. ⌘G keeps its browser meaning while the bar is closed.
- **Slash menu.** On an empty line, `/` shows Heading, Checklist, Table, Image, Code, Quote, Link to Note, Calculator and Chart, followed by the other blocks: subheadings, lists, divider, columns, the value kinds, progress, Show when, image from an address and embed. Typing after `/` searches every item.
- **First line becomes the title.** As before, the store derives an untitled note's title from its first line (`NoteModel.titleFromMarkdown`).
- **Interactive blocks.** Values, sliders, switches, choices, dates, buttons, live and linked values, formulas, calculators, charts, Show when, and the other block kinds run as node views of the existing code.
  - A change made in a block, such as a slider or Edit → Save, becomes one undoable transaction on that node.
  - A result that can't be computed shows the reason in words beside it, for example "Nothing is named “missing” in “missing * 2”".
  - A block whose source is no longer valid says so and keeps the source.
  - Formulas use the existing deterministic engine. No arbitrary code runs: link marks open only `http(s)`, `about:lima` and PDF attachments, and pasted HTML is parsed by the schema, which drops scripts and event handlers.

### Hooks for other streams

The open note's editor is `window.limaNoteEditor`. It has `focus()`, `markdown()`, `insertMarkdown(md)` (at the cursor, as one undoable change), `appendMarkdown(md)`, `find(query)` and `flush()`. Quick Note (⌥⌘N) and Save to Notebook (⌥⌘S) can use it to place the cursor or add captured content to an open note. Neither shortcut is bound in the editor. The classic editor has no handle.

## Typing latency

`browser/tests/notes_editor.py` opens a 50,156-word note in headless packaged Lima on Apple silicon (development Mac, not the reference M1 MacBook Air). With `privacy.reduceTimerPrecision` off, it types into the middle of the note with real key events. It measures from the key event's timestamp to the laid-out document, after every handler, microtask and the editor's transaction have run. The "editor" figures come from the editor's own instrumentation: key event to the applied transaction and a forced layout. The test does not include painting, because headless Gecko does not paint.

The table gives the results of two runs, each in the form median / p95 / max.

| Phase | Classic, run 1 | Classic, run 2 | New editor, run 1 | New editor, run 2 |
|---|---|---|---|---|
| 150 keys in a burst | 0.20 / 0.30 / 2.5 ms | 0.22 / 0.34 / 1.8 ms | 0.72 / 3.1 / 16.1 ms (editor: 0.68 / 1.9 / 14.5) | 0.54 / 1.6 / 4.6 ms (editor: 0.52 / 0.78 / 3.1) |
| 10 keys 400 ms apart, each autosaving | 1.7 / 2.5 / 3.2 ms | 1.6 / 1.7 / 2.0 ms | 2.7 / 3.4 / 12.8 ms (editor: 1.4 / 1.9 / 10.7) | 5.1 / 9.2 / 10.2 ms (editor: 3.0 / 5.2 / 8.4) |

With the new editor, the p95 stayed under 10 ms in every phase, within the 16 ms budget. Only one keystroke of the 320 reached 16 ms: one of the 150 burst keys in run 1 took 16.1 ms. Keys typed while a save is in flight are slower, because the save's bridge call shares the main thread. The classic editor is faster still, but it has no structure, undo grouping or find.

On this Mac, opening the 50,000-word note took 0.13 to 0.32 s with the new editor and 0.12 s with the classic one, including navigation and Marionette overhead. The first figure includes loading the library. Most notes are far smaller, but opening time has to be measured on the reference hardware before the setting becomes the default.

## Verification

```
node --test browser/tests/*.test.mjs        # includes note-format.test.mjs (round trip)
make browser
python3 browser/tests/notes_editor.py build/Lima.app [--json results.json]
python3 browser/scripts/source_smoke.py build/Lima.app
python3 browser/tests/notebook_capture.py build/Lima.app
make test
```

## Before the new editor becomes the default

- Measure typing latency and opening time on the reference M1 MacBook Air, with painting.
- Check IME composition (Japanese, Chinese), dictation, VoiceOver and spell-check suggestions by hand.
- Decide whether pasted plain text that looks like Markdown should be parsed.
- Add an image resize handle. The new editor has S/M/L/Full but no drag handle.
- Wire ⌥⌘N and ⌥⌘S to `window.limaNoteEditor` once those streams land.
