# Roadmap review status

Each stream appends its own section: every item in its review sections as
**done**, **verified** (already good, proven by a test or measurement) or
**needs a person** (built as far as possible; needs a physical Mac or a person).

## Search, reading, formatter and calculator (sections 8, 9, 14, 15)

### 8. Search and commands
- Ranking — **done**: history matches every word in any order (`likeTerms`); notes add trigram matches inside words and one-slip matches, fused by reciprocal rank fusion below BM25 hits (`SearchIndex.query`, `wordsInsideWordsAndOneSlipStillFindNotes`).
- Exact matches first — **verified**: `exactMatchesRankAboveFallbacks` (Swift) and `search-ranking.test.mjs`; fallbacks only fill when BM25 finds fewer than the limit.
- Fuzzy typo tolerance — **done** for notes (trigram candidates + one-edit check, Swift test); **verified** for tabs/history titles (`nearly`, search-ranking tests).
- Stable selection while async results arrive — **verified**: `ResultSet.freeze` tests in `search-ranking.test.mjs`.
- Performance benchmark — **verified**: `search-bench.mjs` p95 50 ms (budget 75); `fallbackSearchStaysFastWithAThousandNotes` (5 fuzzy queries over 1,000 notes < 1 s, measured 0.13 s); formatter on 1.4 MB JSON < 1.5 s.
- Website aliases / user-defined aliases — **done**: Settings → Universal Search "Website shortcuts", ⌘K → Add Website Shortcut…, Best Match row (`search_reading.py`).
- Engine keywords — **done**: search engine aliases (@wikipedia) and bookmark keywords in Best Match (`shortcutMatch` tests).
- Open tab detection — **verified**: `openTabMatch` tests; questions no longer switch to a tab by title (`classifyIntent`).
- Note excerpts with highlighted matches — **verified**: native `excerpt` + `highlights` (existing search-ranking tests, `rankingPrefersTitlePrefixAndLearnsSelections`).
- Clipboard search — **verified** (@clipboard, existing); **done**: clipboard items offer the formatter tools that suit them.
- App launcher — **verified**: @apps / native AppCatalog (existing `manifestIsTheOnlySourceForSearchRailAndMCP`).
- Spotlight file search (opt-in) — **verified**: `lima.search.sources.files` defaults off; @files always searches (settings_controls.py).
- Settings search coverage — **done**: every Search preference Settings writes is findable from Search (`search-commands.test.mjs`), adding suggestion count, dimming and website shortcuts.
- Every action in ⌘K — **done**: test enumerates sidebar, page and folder menu labels from source and requires a ⌘K command (`search-commands.test.mjs`); added Copy Link, Save Tabs to Notebook, Save Readable Article, Move Tab to Folder…, Edit Folder Rules…, Clean Up This Folder…, Undo Last Cleanup, Undo Tab Grouping, Sidebar Settings. Folder-only items (Flatten, Folder Color…) are listed with reasons.
- Pinned / recent commands — **verified**: `commands.test.mjs`, command_palette.py.
- MCP tool discoverability — **verified** (@mcp, connection tools in ⌘K); **done**: `utils_transform_text` and a fuller `utils_calculate` description.
- Scope clarity — **verified**: scope chip and @ completion (command_palette.py "@ shows the scopes"); added @reading.
- Shortcut conflict detection — **verified** for automations (`shortcutOwner`); **done**: test that no two commands or Lima keys share a shortcut and that shown shortcuts match the keys.
- Inline result actions (copy, save to note, open) — **done**: Save to note on calculator and tool answers (with the expression); Mark as Read on Reading List rows.
- Search privacy — **verified**: private windows get no history/notes/reading rows, no rates fetch, no progress kept (code paths guarded; search_reading.py checks regular windows).
- Global search shortcut — **verified** (⌘Space, earlier round); physical check **needs a person**.
- Temporal queries ("yesterday", "last week") — **done**: `parseTimeFilter`, history and notes in that range (search_reading.py finds yesterday's visit, not a 20-day-old one).
- Query intent without generative AI — **done**: `classifyIntent` (navigate, calculate, command, question, lookup).

### 9. Reading and research
- Reading list — **done**: Read Later (⌘K, page right-click) saves to a "Reading List" bookmarks folder (reuses Safari's imported one) and closes the tab with Undo; @reading / Open Reading List; Mark as Read.
- Reading progress — **done**: where you got to in long pages, offered back as Continue Reading; kept on Read Later and pagehide; never for private windows; cleared with history.
- Reader mode typography — **verified**: Firefox Reader View's own type, width, spacing and theme controls; **done**: ⌘K → Reader View.
- Page outline — **done**: ⌘K → Go to Heading….
- Link collection from a selection — **done**: ⌘K → Copy Links in Selection (Open All, Save to Notebook).
- Clean link copying — **done**: ⇧⌘C copies without utm_/fbclid/gclid… (card says "tracking removed"); Remove Tracking from Link tool. Copy as Markdown still uses Zen's link.
- Article archiving offline — **verified**: Save Readable Article stores the article in the encrypted Notebook; now also in ⌘K.
- Source references — **verified**: Save to Notebook keeps the title, link and description (`#capture`, notebook_capture.py).
- Reading history filter — **done**: @reading lists pages you're partway through; time phrases filter history.
- Read aloud — **done**: ⌘K → Read Aloud / Stop Reading Aloud (Mac voices via Web Speech); the packaged test queues 26 utterances. **Needs a person** to hear it (headless reports not speaking).
- Text selection tools — **done**: selection in pages and notes leads ⌘K with Save Selection, the best two text tools, Copy Links, Look Up in Dictionary, Read Aloud, Calculator.
- PDF reading capture — **verified**: Save PDF to Notebook in the page menu (existing captureFromMenu `pdf`).
- Search-page cleanup compatibility — **done**: `search_page_cleanup.py` with five engine fixtures; it found four engines hiding real results (results titled "AI Answer", labels "Copilot", "Summarizer", "AI Mode") and DuckDuckGo leaving an Assist frame; fixed (`RESULT_ITEMS`, `aiBlock` fallback).

### 14. Formatter and text utilities
- JSON (format, validate with line/column, minify, collapsible inspector), XML (validated), HTML, SQL (never run), JSON↔YAML, CSV as a filterable table, text diff, case (camel, Pascal, snake, kebab, constant, dot, title, sentence), whitespace, sort, dedupe, regex tester (worker, 2 s limit, 500 matches), Base64, URL inspect/encode/decode, hashes (text and file: SHA-256, SHA-1, MD5), QR codes, text statistics, timestamps — **done**: `ui/formatter.sys.mjs`, `formatter.test.mjs` (15 tests incl. published hash vectors), `search_reading.py` (runaway regex stopped in 2.0 s, file hash, MCP). QR codes decode with Apple Vision at versions 1–40 (checked when written).
- Quick transformations / reachable from ⌘K and selection — **done**: every transform is a ⌘K command; selected text runs it at once; Search keywords (`sha256 …`, `base64 …`, `snake case …`, `unix …`).
- One shared engine — **done**: ⌘K, Search, clipboard history, notes (selection context in about:lima), MCP (`utils_transform_text`, browser-answered; Swift test checks the transform list matches).

### 15. Calculator
- Presentation — **verified** (existing tests); precision — **done**: safe integers shown exactly (2^53 − 1), float noise rounded (`calculator.test.mjs`).
- Percentages, units, dates — **verified**: new and existing tests.
- Time zones (DST) — **verified**: New York and London in January and July, and across the November change.
- Currency rate timestamp and offline — **done**: answer shows the rate's date; offline before rates load says so instead of nothing.
- Colours, copy — **verified** (existing tests).
- History — **verified** (existing); chained results — **done**: `+ 5`, `× 2`, `ans` in the calculator.
- Save to note with expression — **done**: → on an answer or recent calculation.
- Shared engine with Notes/MCP — **done**: `utils_calculate` uses the browser calculator when a window is open (units, dates, zones), arithmetic otherwise.
- Reusable calculators (Expand) — **verified**: Notebook calculator blocks (existing).
