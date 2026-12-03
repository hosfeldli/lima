# Roadmap review, 2026-12-03 (condensed)

A source-level review of the 6.0.0 code. Status words: **Improve** (exists, refine), **Complete** (foundation exists, work or validation outstanding), **Add** (new). Each line is one item from the review.

## 1. Release reliability (release-critical)
- Complete: CI config (remove deleted AI tests, run current suites); camera/mic on physical Macs; screen sharing across macOS versions; call recovery after sleep, device loss, permission changes; browser parity tests for downloads, extensions, media, error pages; legacy migration against 20 profiles; performance benchmarks on the M1 Air
- Improve: block publishing on failed regression tests; documentation consistency; Zen adapter against upstream

## 2. Browser and navigation
- Improve: Glance promotion and navigation; Mini Lima positioning, resizing, always on top, multi-monitor; distraction-free (compact mode); split views; site preferences from the address field; close peek; quick website actions; external links; new-tab experience; Picture-in-Picture; Find everywhere; session restoration; downloads
- Add: synchronized scrolling in split view; tab hover previews from cached thumbnails; website shortcuts (aliases)
- Complete: extension compatibility on packaged builds

## 3. Tab management
- Improve: Clear All feedback and animation; protection policy (optional unsaved-form protection); persistent Undo after restart; Cleanup accuracy; review UI; duplicate detection; grouping precision; Folder Rules conflicts and ordering; temporary groups distinct from folders; nested folders; folder link sharing (Markdown); unloading; persistent tab names; title shortening; multi-select; archive search; one Undo per operation; animations; drag and drop
- Add: remembered grouping → Folder Rules; folder suggestions; folder duplication; tab snoozing
- Complete: cross-window organization

## 4. Browsing Rewind
- Improve: timeline navigation; visual search; session restore; retention settings; sensitive exclusions; history integration
- Add: restoration preview; restore into folder; selective restore; saved sessions
- Complete: recovery after crashes and updates

## 5. Sidebar and interface
- Improve: hierarchy; Essentials; pinned vs temporary distinction; utility bar; adaptive sidebar; contextual controls; context menus; loading ring; call shelf; accessibility; Reduce Motion; empty states; token consolidation
- Complete: dark-mode menu icons; animations on physical Macs
- Preserve: right side clear; Pip only in Welcome, About, What's New

## 6. Notes
- Core: instant creation; Quick Notes (optional floating window); global Quick Note (Add); inbox; nested folders; pinned notes; autosave (Complete); rich text; Markdown transitions; toolbar; slash commands; block drag; tables; checklists; code blocks; attachments; find; outline; table of contents (Add); version history; trash; templates; daily notes; secure notes (Add); PDF export (Complete); focus mode (Add); optional sync (later); backups
- Interactive: calculations, variables, sliders, inputs, dropdowns, toggles, table formulas, outputs, charts, conditional formatting (Add), dates, interactive templates (Add), formula builder, dependency errors, shared calculator engine, export, undo (Complete)
- Canvas: navigation, connected cards, flowcharts, mind maps, alignment, grouping, snapping, drawing, blocks; export and large-canvas performance (Complete)
- Relationships: [[links]], backlinks, tags, related notes; relationship graph, broken links, note merging (Add); smart collections

## 7. Browser to Notes
- Improve: clipping, source data, quick capture, Append to Note, screenshot capture, PDF clipping, code capture, tab collections, note split view
- Add: web highlights, annotations, persistent highlights, open note links as a group, CSV import, linked website notes, capture deduplication; Expand: page snapshots

## 8. Search and commands
- Improve: ranking, exact matches first, fuzzy, stable selection, aliases, engine keywords, open-tab detection, note excerpts, clipboard search, app launcher, settings search, pinning, aliases, MCP tool search, scopes, shortcut conflicts, result actions, privacy
- Add: Spotlight file search; global search shortcut
- Complete: performance benchmarks; every action in ⌘K

## 9. Reading and research
- Add: reading list, reading progress, link collection, read aloud
- Improve: reader mode, clean links, comparison, archiving, sources, selection tools, PDF reading, search-page cleanup; Expand: page outline, reading history
- Complete: search-page cleanup compatibility

## 10. MCP
- Improve: server coverage, client, setup for more apps, diagnostics, protocol compatibility, recovery, forms, discovery, resources, pinned tools, results, saving results, history, browser access, notebook access, screenshots, utilities, permissions, history, previews, isolation
- Complete: OAuth; trusted discovery; cancellation; file access
- Add: config import; live MCP note blocks; Expand: presets, organization tools, canvas access, undo
- Preserve: revocation, Keychain credentials, private-window isolation, hard denials

## 11. Native macOS
- Add: Apple Shortcuts (App Intents, high priority), Share extension, Spotlight indexing, Calendar and Reminders, Touch ID; Expand: Finder, notifications
- Improve: drag and drop, multi-monitor, windows, dictionary, passwords, default browser; Complete: text replacement; Explore: Handoff

## 12. Screenshots (no image editor)
- Improve: region, page, clipboard, Notebook, text, shortcuts, privacy; Expand: window, full page
- Add: crop, annotation, numbered callouts, redaction; Complete: multi-monitor, fullscreen

## 13. Clipboard (opt-in)
- Improve: history, search, categories, previews, plain-text paste, expiry, sensitive filtering, ⌘⇧V, to-Notebook; Expand: pinned items
- Add: transformations, app exclusions; Complete: privacy validation

## 14. Formatter and text utilities
- JSON, XML, HTML, SQL, YAML, CSV, diff, case, whitespace, sort, dedupe, regex, Base64, URL inspector and encoding, hashes, QR codes, statistics, timestamps, quick transformations, one shared engine

## 15. Calculator
- Improve: presentation, precision tests, percentages, units, dates, time zones, currency timestamps, colours, copying, save to note, shared engine
- Add: history, chained results; Expand: reusable calculators

## 16. Utilities
- Improve: password generator, emoji, audio devices, volume, media, app launching, everything in ⌘K; Add: screen colour picker; Expand: frequent symbols

## 17. Privacy and site controls
- Improve: site panel, tracking protection, cookies, clearing site data, autoplay, notifications, blocked sites, indicators, thumbnail exclusions, MCP separation, export, deletion, backups
- Complete: global permission overview; security update pipeline
- Preserve: private browsing, local-first, no telemetry, no background recording; no containers as a concept

## 18. Automations
- Improve: interface, preview, scheduled opening, daily notes, MCP shortcuts, sequences, history, controls, failure recovery, say scheduled runs need Lima open
- Add: Shortcuts actions, download organization; Expand: scheduled archiving, simple conditions

## 19. Connecting features
- Improve: one action registry, page/screenshot/clipboard/folder/MCP/calculation/PDF to note
- Add: universal Send To, selection to calculator/formatter/calendar, note links to tabs, tab to reminder, download to Notebook, history to Notebook, note to Shortcuts, page to QR code

## 20. Performance and reliability
- Improve: tab switching, row-level sidebar updates, batch operations, incremental indexing, lazy loading, idle usage, transactional changes, dependency reduction
- Complete: search latency, note editing, large documents, 10–500 tabs, canvas, crash recovery, storage migration, release gates

## 21. Onboarding
- Improve: import and import preview, defaults, contextual discovery, commands, progressive disclosure, tooltips, help, upgrade guidance; Complete: every setting searchable
- Preserve: browse immediately; customization optional

## 22. Consolidation
- Verify: no AI, workspace, Spaces, terminal, Image Studio or dictation entry points remain
- Improve: legacy routes, docs, dependencies, shared capabilities; Complete: legacy tests out of CI

## Recommended additions (in order)
1. Persistent web highlights and annotations 2. Tab snoozing 3. Apple Shortcuts 4. Share extension 5. Selective session restore 6. Remembered grouping rules 7. Linked website notes 8. Global command palette 9. Live MCP note blocks 10. Reading list and progress 11. Notebook table formulas 12. Reminders integration

Suggested allocation: reliability 25%, Notebook and capture 25%, tabs and recovery 20%, native macOS 10%, search 10%, MCP 7%, utilities 3%.

## On-device learning proposal
Small Core ML models, never generative: a behavioural predictor (tab importance, revisit, unloading, command ranking; ~5–50K parameters), a text classifier (50–500K), and a semantic encoder (5–25M) for search, related notes and contextual grouping. Event-driven inference only, under 1 ms for the small model, no network, no daemon. Optional online learning from explicit actions (moves, Undo, selections) with rollback, confidence fallbacks, decay and a reset; explicit rules always win and models never authorize destructive actions. Private windows excluded. Would change "No built-in AI" to "No generative AI, cloud models or agents; optional on-device learning". Suggested order: search ranking, folder classification, tab revisit, adaptive unloading, command ranking, note folder/tag prediction, semantic search, session relevance. Proposed module: `native/Sources/LimaLearning`.

## Architecture proposals
Hybrid search (BM25 + embeddings + reciprocal rank fusion, FTS5 evaluation, trigram and prefix indexes), event-driven and memory/thermal-aware scheduling, virtualized lists and row-level updates, transactional organization with event sourcing, content-addressed attachments, incremental backups, W3C annotation selectors with fuzzy anchoring, reactive calculation DAG, typed capability registry shared by ⌘K, Shortcuts, Automations and MCP, MCP OAuth/idempotency/rate limits/circuit breakers, fuzz and property-based testing, performance regression gates. Budgets: idle CPU under 0.1%, idle memory under 25 MB extra, first search results under 50 ms, Cleanup of 500 tabs under 20 ms, no daemons, no external inference.
