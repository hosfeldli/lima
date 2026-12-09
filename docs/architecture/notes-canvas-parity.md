# Notes and canvases by hand

Round 7 asked that a person can do with notes and canvases everything an AI app can do over MCP, and more easily. This table lists every MCP tool that creates or changes notes, canvases and research boards, the way a person does the same thing in Lima, how many steps it takes, and what was missing before round 7 (the gap) and how it was closed. "Clicks" counts pointer presses and keys from the open note or board; typing the content itself isn't counted.

Where both paths make something, they make the same thing: the page asks the runtime for the edits the tool makes (`notes.canvasArrange`, `notes.canvasOrder`), and new items take the sizes and colours `canvas_add` gives them (`ui/canvas-input.sys.mjs`: sticky notes yellow and 200 × 200, shapes blue and 200 × 112, frames grey and 640 × 440 behind everything, pictures at most 320 px wide). `browser/tests/canvas_hands.py` performs each human path with real pointer and key events and compares the result with the tool's; `MCPCanvasTests.aPersonsArrangeAndRestackMakeTheSameEditsAsTheAppsTools` checks the shared edits.

## Notes

| AI action (MCP) | Human path | Clicks | Gap before round 7 → now |
| --- | --- | --- | --- |
| `notes_create` (Markdown, optional folder) | Notebook → New Note, ⌘K → New Note, or Quick Note (⌥⌘N) anywhere; drag it onto a folder | 1 | None |
| `notes_append` | Click at the end of the note and type | 1 | None |
| `notes_update` (replace the whole note) | Edit in the note; ⌘A and type to replace | 1–2 | None |
| `notes_organize` (move to a folder path) | Drag the note's row onto a folder in the Notebook, or the folder menu under the note's title | 1 drag | None |
| `notes_archive` / `notes_unarchive` | Archive under the title (Restore from archive to undo), or select rows → Archive | 1 | None |
| `notes_link` (a relation between two notes) | Type `[[` and choose from the suggestions; or Related → Link a note… with how they relate; or `/` → Link to Note | 2–3 | None |
| `notes_search`, `notes_list`, `notes_get`, `notes_related`, `notes_folders` (read) | The Notebook's filter, Lima Search, Related and Graph | 1 | None |

## Notes: round 8 (December 9)

Round 8 added the Notebook's editing features and, with each one, its MCP side, so the rule holds both ways: everything a person can do in a note an app can do through MCP, and everything an app can do a person can. Both write the same Markdown (note-nodes.sys.mjs; `NoteStructure.swift` and `NoteMarkdownBuilder.swift` in the runtime), so a construct made by either opens, saves, syncs and searches the same. `MCPNoteBlockTests` makes each construct through the tools and reads it back; `notes_blocks.py` makes each by hand in the editor and checks the saved Markdown.

| Construct | Human path | MCP | Notes |
| --- | --- | --- | --- |
| Move, copy, duplicate a block | Drag the handle (⌥ to copy), ⌘D, ⌥⇧↑/↓, the handle's menu | `notes_update` with the blocks reordered | By design: an app rewrites the text; there's no "move" tool |
| Columns | Drop a block at another's side; / → Two columns | `blocks` `columns`, or `:::columns` in Markdown | `notes_get` `structure.columns` |
| Block id and live embed | Handle → Copy Embed Link; / → Embed a block… (adds the id in the other note) | `blocks` with `anchor`; `blocks` `embed`; `notes_outline` lists ids | Editing the embed edits the source note (person); an app edits the source note itself |
| Math | `$x^2$` and a space; `$$` and Return; / → Math | `blocks` `math`, or `$…$` / `$$` in Markdown | `structure.math` |
| Code with a language | ``` and a language; the language menu | `blocks` `code` with `language` | Highlighting, line numbers and Copy are the editor's |
| Typed columns, sort, filter, CSV | The table bar: Columns, Sort, Filter, CSV | `blocks` `table` (`columns` types, `filter`); sorted rows in `rows`; CSV by writing rows | `structure.tables` has columns, types, rows, view and filter |
| List, board, calendar views | The table bar's view buttons; / → Board, / → Calendar | `blocks` `table` with `view` | Dragging a card or day writes the cell; an app writes the cell |
| @-mention a tab, folder or note | Type @ and choose | `blocks` `mention`, or `[@Title](lima-tab:ID)` | Ids from `tabs_list`, `folders_list`, `notes_list`; only the person's click opens a tab |
| Go to a note (⌘P) | ⌘P, type a few letters | `notes_search`, `notes_list` | — |
| Outline | Outline pane (⌃⌘O) | `notes_outline`, `structure.outline` | — |
| Backlinks | Outline pane → Backlinks; Linked from | `notes_backlinks` (links, embeds, mentions, with context) | — |
| Revision diff | Version History… | `notes_revisions` (with `revision`: numbered changes) | Same changes (NoteRevisions.swift) |
| Restore one paragraph | Version History → Restore Paragraph / Remove | `notes_restore_paragraph` | One undoable edit either way |
| Focus Mode, typewriter, status line | ⇧⌘F; the line under the note | — | By design: how the editor looks, nothing in the note |
| Template with questions | From Template…, / → a template; asked in a sheet | `notes_templates`, `notes_create` `template` + `variables` | Same syntax (note-templates.sys.mjs, NoteTemplates.swift) |
| Task with a due date | / → Due date…, the date chip, `📅 2026-12-12` | `blocks` `task` with `due`/`time`; `notes_tasks` | — |
| Today's due list | Today → Due (Done ticks it) | `notes_tasks` with `due_before` | — |
| Send a task to Reminders | The date chip → Send to Reminders | — | By design: Reminders is the user's Mac; MCP never sends reminders (no control outside notes) |
| Script blocks (S15) | Code blocks | Read and written as code blocks | Text either way |

## Canvases

| AI action (MCP) | Human path | Clicks | Gap before round 7 → now |
| --- | --- | --- | --- |
| `canvas_create` kind canvas | Notebook → New Canvas, or ⌘K → New Canvas | 1 | None |
| `canvas_add` text | Double-click empty space and type; or T and click; or Return with nothing selected | 2 | Double-click and Return did nothing; new text started as the word "Text" → write straight away, and an empty text you leave goes away |
| `canvas_add` sticky, shape, frame | S, R or F and click; the toolbar; Insert or right-click on the board → Sticky Note, Shape, Frame | 2 | Sizes and colours differed from the app's → the same |
| `canvas_add` image (`image_url`, `image_data`) | Paste a picture (⌘V), drop one from Finder or a page, or Insert → Image… | 1 | No way to put a picture on a canvas → paste, drop, Insert |
| `canvas_add` text with a link | Paste an address, drag a tab from the sidebar, drag a link from a page, or Insert → Link… | 1 | None (only an embedded page preview) → a link with the page's title |
| `canvas_add` text with `[[a note]]` | Drag notes from the Notebook onto the canvas, or Insert → Note… and pick one | 1 drag | None → a link that opens the note |
| `canvas_add` code | Insert → Code | 2 | Not offered → Insert → Code |
| `canvas_add` card (a research card on a canvas) | Research boards (below); on a plain canvas, a sticky note or text | — | By design: a person uses a research board for cards |
| `canvas_add` connector (`from`, `to`) | Drag from a dot on a block's edge to another block; or the Connector tool (C) | 1 drag | Only the Connector tool, which had to be chosen first → dots on every block's edges; dropping on empty space makes a new connected block there |
| `canvas_update` text | Double-click the block, or select it and press Return | 2 | None |
| `canvas_update` x, y, width, height | Drag to move (snaps, ⌥ to move freely), arrow keys to nudge; drag the corner to resize (⇧ keeps the proportions) | 1 drag | None |
| `canvas_update` colour, shape, font size, bold, align | Right-click → the colour swatches, the shape, A− A+ B and the alignment buttons; ⌘B for bold | 2 | No way at all → the menu |
| `canvas_update` frame (put in, take out) | Drag a block into or out of a frame; ⌘G groups the selection in a new frame; right-click → Take Out of Frame | 1 drag | Taking one block out of a frame needed a drag only → also from the menu |
| `canvas_update` connector label, colour, dashed, arrows | Click a connector to select it (it turns the accent colour); double-click or Return for the label; right-click → colour, Dashed, Arrow at the End, Arrows at Both Ends, No Arrows | 2 | Connectors couldn't be clicked at all → select, label and style them |
| `canvas_delete` items | Select and press ⌫; right-click → Delete. A toast says what went, with Undo; ⌘Z works too | 1 | No Undo shown → Undo in the toast |
| `canvas_delete` connectors | Click the connector and press ⌫; right-click → Delete Connector | 2 | Impossible → as for blocks |
| `canvas_delete` a frame, `with_contents` | Delete the frame: what's in it stays (as the tool does); select the frame and its contents (drag a box) to delete everything | 1–2 | None |
| `canvas_arrange` grid, row, column, flow, tidy | Arrange → Tidy Up, Grid, Row, Column, Flow; right-click the board for the same; with several selected, right-click → Arrange in a Grid, Row or Column; a selected frame → Arrange What's Inside | 2 | Only Clean Up (tidy) → every layout, with the tool's exact edits and an Undo toast |
| `canvas_order` front, back, forward, backward | Right-click → Bring to Front, Bring Forward, Send Backward, Send to Back; ⌥⌘], ⌘], ⌘[, ⌥⌘[ | 1 | No way at all → the menu and keys, with the tool's exact edits |
| `canvas_read` | The canvas itself; Fit (⇧1); Export as SVG, PNG or PDF | — | None |
| (selection, which the tools don't need) | Click; ⇧- or ⌘-click to add; drag a box (it takes everything it touches); ⌘A | 1 | The box took only blocks wholly inside it → anything it touches, as in Freeform |
| (copy and paste) | ⌘C, ⌘X, ⌘V, ⌘D; the copy keeps its connectors and frame | 1 | ⌘C and ⌘V did nothing → copy, cut, paste, also into another canvas |
| (zoom and pan) | Pinch or ⌘-scroll to zoom, two fingers to pan; Space-drag or ⌥-drag; the arrow keys with nothing selected | — | Arrow keys didn't pan → they do |

## Research boards

| AI action (MCP) | Human path | Clicks | Gap before round 7 → now |
| --- | --- | --- | --- |
| `canvas_create` kind research, template | Notebook → New Board, or ⌘K → New Research Board; the layout menu picks the template | 1 | Not in the Notebook → New Board |
| `canvas_add` card (any kind) | + Card; right-click the board → any card kind, placed where you clicked; double-click empty space for a note card there | 2 | Cards always landed in their column → where you click (`research.addCard` takes `x`, `y`) |
| `canvas_add` card from a link, text, note or picture | Paste or drop: an address or a tab becomes a source card with its title, text a note card, a note from the Notebook a note card linking to it, a picture an image card | 1 | No paste or drop → all four |
| `canvas_add` connector | Drag from the dot on a card's right edge to another card; or Connect, then click the other card; or right-click → Connect to… | 1 drag | Only Connect then click → drag from the dot |
| `canvas_update` card | Double-click a card (or Return) to edit its fields; tick a task or question | 2 | None |
| `canvas_update` connector label | Click a connector, double-click or Return, type | 2 | Connectors couldn't be selected → they can |
| `canvas_delete` cards and connectors | Select and ⌫, or right-click → Delete Card, Delete Connector; Undo in the toast or ⌘Z | 1 | Connectors couldn't be deleted; no Undo shown → both |
| `canvas_arrange` research | Arrange (cards into their columns), or right-click the board → Arrange in Columns | 1 | None |
| `canvas_read` format document | Document | 1 | None |

## Discoverability

An empty canvas says "Double-click to write" and how to paste, drop, connect and find the menu. Every block shows its connection dots when you point at it or select it. Right-click works on the board, a block, a selection and a connector, and ⇧F10 (or the menu key) opens the same menu from the keyboard, where the arrow keys and Return choose. Toolbar buttons name their shortcuts. The toolbar fits on one row at an ordinary window width (Dec 8): short words (Sticky, Connect), the shape picker only while placing shapes, Insert, Arrange (with Snap to Grid) and Export as menus, and Undo and Redo as icons. Insert and Arrange replace the toolbar's Embed, Clean Up and Diagram from Text buttons, which are in them.

## What only a person can check

- A tab dragged from Zen's sidebar onto a canvas: the test drops the same data (`text/x-moz-url`) the sidebar gives a page, but not a real drag across the window.
- A real trackpad pinch: the test sends the wheel events with ⌃ that macOS turns a pinch into.
- Pictures dragged from Finder and pasted from Preview or Photos: the test pastes and drops a PNG file.
