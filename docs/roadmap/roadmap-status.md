# Roadmap status

Each round-4 stream adds its own section for the review sections it owns
(`roadmap-review-2026-12-03.md`). Done: built and tested. Verified: already
good, proved by a test or measurement. Needs a person: built as far as
possible, the rest needs a physical Mac or a person.

## Tabs and Browsing Rewind (review sections 3 and 4)

### 3. Tab management

- **Clear All feedback and animation** — done: one Clear All at a time (a double click clears once and keeps its Undo toast), the button dims while it works, "N with typing kept" joins "N calls kept"; the sweep motion and lock are unchanged (`tabs_organize.py`, `cleanup_actions.py`).
- **Protection policy (unsaved forms)** — done: Settings → Organization → Advanced → "Keep pages you've typed into", off to start; otherwise Clear All keeps only the current tab, its split and live calls, as decided (`tabs_organize.py`).
- **Persistent Undo after restart** — done: Undo Last Cleanup / Restore Last Clear All (broom menu, ⌘K) brings back the last Clear All of the past day after a restart, with order, groups, containers, names and page history (`tabs_organize.py`, `clear_restart.py`).
- **Cleanup accuracy, duplicate detection, grouping precision** — done: anchors ignored, app routes kept (Gmail #inbox/#sent, #/routes, pages ending in /), redirect links unwrapped (Google, Facebook, Reddit, Slack, YouTube), Docs/Notion/Figma share parameters ignored, accounts and containers never merged, web-app copies with their own state only offered in Review; fixture tables in `tab-cleanup.test.mjs`. Grouping precision was round 3's work and stays covered by `cleanup_realistic.py`.
- **Review UI (select and apply individual changes)** — verified: each change has its own tick and key, `applySuggestions` applies only the chosen keys (`cleanup_actions.py`, `cleanup-actions.test.mjs`).
- **Folder Rules conflicts, order, exclusions** — done: the narrowest rule wins (address > title > site, longer site first), equal rules file nothing and the editor names the overlapping folders; "Except" sites or words (`folder-rules.test.mjs`, `tabs_organize.py`).
- **Temporary groups distinct from folders** — verified by reading the styles, not measured: groups are Zen tab-groups below the Tabs header with their colour line and no folder icon; folders keep the folder icon above it. No change made.
- **Nested folders** — verified: each level indents 12 px, the list never scrolls sideways, held drags open folders, folder rows are drop targets (now outlined) (`tabs_organize.py`, `folder_rules.py`).
- **Folder link sharing** — done: folder menu → Copy Links: HTML list with links plus Markdown in plain text, nested by folder (`folder-links.test.mjs`, `tabs_organize.py`).
- **Unloading** — verified: unloading stays off by default; Lima's own unloads skip calls (`call_protection.py`), Review's "unload" skips current, playing and protected tabs (`tab-cleanup.test.mjs`).
- **Persistent tab names** — verified: a renamed tab keeps its name as it navigates, through Clear All and a restart (`tabs_organize.py`); duplicates and snoozes keep it too.
- **Title shortening** — verified: Review's "Clearer titles" (`tab-cleanup.test.mjs`).
- **Multi-select** — verified: selected tabs carry Zen's mark and a distinct background (`tabs_organize.py`); dragging several tabs now shows a count badge on the drop row.
- **Archive search and restore** — verified: archived tabs are in Rewind's Archived filter, searchable and restorable (`rewind_timeline.py`).
- **One Undo per operation** — verified: every Cleanup, Clear All, folder action, Duplicate and Move is one run with one Undo (`cleanup_actions.py`, `tabs_organize.py`).
- **Animations** — verified: named motions only (gather, sweep, return); Duplicate uses gather; snooze's return uses a brief accent outline that Reduce Motion removes.
- **Drag and drop** — done: count badge for multi-tab drags and folder-row outline; insertion indicator and autoscroll are Zen's and unchanged; hold-to-expand verified (`folder_rules.py`).
- **Remembered grouping → Folder Rules (Add)** — done: the existing drag offer now also follows Move to Folder from the tab menu (`folder_rules.py`, `tabs_organize.py`).
- **Folder suggestions (Add)** — done: Move to Folder lists the folder whose rule matches, then folders already holding the site, first (`tab-cleanup.test.mjs`, `tabs_organize.py`).
- **Folder duplication (Add)** — done: folder menu → More → Duplicate, nested folders included, nothing loads, one Undo (`tabs_organize.py`).
- **Tab snoozing (Add)** — done: tab menu → Snooze and ⌘K; returns as a temporary background tab with its history and a toast, never takes focus, survives restarts, not listed as closed in Rewind (`snooze.test.mjs`, `tab_snooze.py`).
- **Cross-window organization** — verified: Zen syncs folders across windows (a folder made in one is in the other, `tabs_organize.py`); Move Tab to New Window stays in the tab menu. Needs a person: dragging a folder between two windows by hand.

### 4. Browsing Rewind

- **Timeline navigation** — done: Go to day menu; arrow keys, Home/End and Esc verified (`rewind_timeline.py`).
- **Visual search** — done: search combines title, address, site, folder and dates ("swift yesterday", "monday", "dec 2", ISO dates) on cards with thumbnails (`rewind-timeline.test.mjs`).
- **Session restore** — done: whole sessions, chosen pages (⌘-click), or a preview to untick from (`rewind_sessions.py`).
- **Retention settings** — done: 1 week, 30 days, 90 days or 1 year in Settings → Privacy & Security → Advanced, kept by the runtime across restarts (`BrowsingRewindTests`, `rewind_sessions.py`).
- **Sensitive exclusions** — done: whole-word matching (no more "syntax"/"authors" false positives), account/settings/messaging/tax pages, bank and mail sites, token and code parameters, credentials in URLs (`rewind-privacy.test.mjs`).
- **History integration** — verified: History visits are in the timeline, Clear History clears Rewind for the same range or site (`rewind_timeline.py`, `BrowsingRewindTests`).
- **Restoration preview (Add)** — done: sessions over 12 pages open a sheet listing every page, all ticked (`rewind_sessions.py`).
- **Restore into folder (Add)** — done: from a session's ⋯ menu, the preview or chosen pages; you stay on your tab (`rewind_sessions.py`).
- **Selective restore (Add)** — done: ⌘-click cards, then Restore / Restore Into Folder / Save as Session (`rewind_sessions.py`).
- **Saved sessions (Add)** — done: Saved shelf, never pruned by retention, survive restarts, Forget Saved Session (`BrowsingRewindTests`, `rewind_sessions.py`).
- **Recovery after crashes and updates** — verified: Clear All records recovery before it returns and Undo resumes after a partial failure (`clear_restart.py`); restoring after a restart is now one command. Needs a person: a real crash (kill -9) and an app update between Clear All and restore on a signed build.
## Decision follow-ups (round 4)

- **MCP sign-off tied to code signature**: done. `MCPCaller` reads the Developer ID team of the program that started `lima-host mcp` (its direct parent); a lasting sign-off needs the app's developer and the one you allowed; node CLIs, shells, raw sockets and other signers get "Allow This Session". Swift tests with a fake process table; packaged `mcp_access.py` and `mcp_server.py`. Needs a person: a real Claude Desktop, Codex app and Cursor connecting to a signed build (Cursor's team ID wasn't checkable on this Mac).
- **Clipboard history on ⌃⌘V**: done. Helper hotkey plus `lima-key-clipboard`; ⌥⌘V is Zen's split view again; ⌘K, Settings → Shortcuts, Home and help updated; `keyboard_focus.py`, `settings_controls.py`. Needs a person: pressing ⌃⌘V in another app on a real Mac.
- **Google sign-in**: done. PKCE and a loopback redirect, Keychain tokens (`google.tokens.*`), refresh, revoke; read-only `gmail.metadata` and `calendar.events.readonly`; badges, the meeting reminder and Today; tab reading stays the fallback; `google_signin.py` against a fake Google, node tests. Needs a person: a real Google Cloud client and account (consent screen, test user).
- **sidebar-bench.py**: done. Rewritten as `startup_bench.py` (cold start, restored session with N tabs and folders, idle CPU); 40 tabs in 4 folders restored in about 1.3 s, idle CPU about 4% with 8 streams running.
- **Icon B**: done. App icon, Lima.icon and Assets.car, favicon mark, animated mark, site images and goldens; checked at 1024/128/32/16 px in light and dark. The Dock animation was dropped: Gecko's badge corner can't reach the lime.
# Roadmap review status

Each stream appends its own section for the review sections it owns
(`roadmap-review-2026-12-03.md`). **Done** = built and tested this round;
**verified** = already good, with the test or check that shows it;
**needs a person** = built as far as possible, but only a person on a real
Mac can finish or confirm it; **not done** = left for a later round, with why.

## MCP, native macOS, screenshots, clipboard and utilities (round 4)

Sections 10, 11, 12, 13 and 16, and the MCP architecture proposals.

### 10. MCP
- Server coverage of retained features — verified: tabs, pages, folders, Cleanup, notes, canvases, bookmarks, history, Rewind, clipboard and utilities (`everyToolIsDescribedForModels`). Not done: automations and Clear All tools (would need a new grant kind in MCPAccess, owned by the sign-off stream this round).
- Client (older outbound connections from ⌘K/Automations) — done: stateless 2026-07-28 servers via `server/discover`, legacy handshake fallback, `input_required` reported plainly (`statelessServersAreReachedWithoutAHandshake`, `otherServersAreCheckedDiagnosedAndPaused`).
- Setup for more apps — verified by the existing one-click setup for Claude Desktop, Claude Code, Codex, OpenCode and Cursor (`mcp_server.py`); the sign-off stream owns changes.
- Diagnostics — done: `mcp.connection.diagnose` (connect, version, tools, resources, prompts, each timed) and a Diagnose button on older connections.
- Protocol compatibility — done: checked against modelcontextprotocol.io (latest 2026-07-28). Server is dual-era: `server/discover`, per-request `_meta` version, `-32022` unsupported-version error, `resultType`, `ttlMs`/`cacheScope`, serverInfo in `_meta`, resource-not-found `-32602` for modern clients; `initialize` still answers 2025-11-25 down to 2024-11-05 (`serverSpeaksBothProtocolEras`, `modernClientNeedsNoHandshake`).
- Recovery — done: circuit breaker per outbound connection (3 failures → paused 1 min, doubling to 15 min; one trial call; Diagnose bypasses it) (`circuitPausesAFailingServerThenTriesAgain`).
- Forms — done: schema forms write out local `$ref`/`$defs` and show multi-select enums as checkboxes; nested objects, arrays, enums, anyOf/oneOf were already there (`schema-form.test.mjs`).
- Discovery by connection, resources, pinned tools — verified: tools register per connection with the server's name, pinned tools persist (`mcp.connection.pin`), inspect lists resources and now prompts, partial catalogs show tools with warnings.
- Results (tables, images), save results to notes — verified: `mcpResult` renders tables and images; the palette result has Save to Notebook (`command_palette.py`).
- History, organization tools with undo, notebook and canvas access — verified: 30-day activity with Undo, canvas_* tools (`MCPCanvasTests`, `mcp_access.py`).
- Browser access, screenshot privacy — verified: only `page_screenshot` of a page the app may read; no screen capture tool for apps.
- Utilities — verified: utils_calculate, utils_format_json, utils_generate_uuid, utils_world_time.
- Permissions, private-window isolation, hard denials, revocation, Keychain credentials — verified (preserved; `SecurityHardeningTests`). Code-signature sign-off belongs to the other stream.
- Previews — verified: bulk changes over five items still preview.
- Isolation of misbehaving servers — done: circuit breaker, per-call timeout (5–300 s, default 75, reported as a timeout, not a cancellation), 1 MB response cap (existing).
- OAuth — not done: Settings no longer adds connections, so there is nowhere to start a sign-in; existing bearer tokens stay in the Keychain. Needs a decision on whether older connections should ever gain OAuth.
- Trusted discovery, config import — not done (no new connections are added in 6.1).
- Cancellation, timeouts, partial results — done: modern servers are cancelled by closing the stream, legacy ones get `notifications/cancelled`; timeouts are distinct; partial catalogs.
- File access with authorized directories — not done: "files" is one of the preserved hard denials for connected apps; needs Liam's decision before it can be built.
- Live MCP note blocks — not done this round (Notebook editor work; blocks would refresh only on an explicit Refresh).
- Presets, execution history filters — not done.
- Architecture: JSON Schema validation — done (`MCPSchema`, 2020-12 subset, before the call and for `structuredContent` after); idempotency keys — done (`_meta` `dev.lima/idempotencyKey` or `idempotencyKey`, 10-minute replay, mismatch refused) (`repeatedCallsWithOneKeyActOnce`); rate limiting — done (per app, 120 burst/600 a minute, writes 40/120) (`rateLimitsSlowARunawayAppAndRefill`); circuit breakers — done; protocol negotiation — done; versioned tool contracts — verified: output schemas on every structured tool, fields stripped per negotiated version.

### 11. Native macOS
- Apple Shortcuts (App Intents) — done: 8 actions (Open Address, Open Folder, New Note, Search Notes, Save Page, Clean Up, Clear All, Run Automation) and 4 Siri phrases, in `lima-helper.app` (Lima's name and icon), metadata extracted by `browser/scripts/app_intents.sh`, a narrow `shortcuts` runtime origin, opening Lima only when a window is needed (`shortcuts_actions.py`, `shortcutsSaveAndFindNotesButNothingElse`). Needs a person: running the actions from Shortcuts.app/Siri (the CLI can't import a shortcut without a click), and confirming macOS indexes the nested helper (the runtime calls `LSRegisterURL` on start).
- Share extension — not done: an app extension must be a sandboxed `.appex` built and signed as its own target, and a sandboxed extension can't reach the runtime's socket without exceptions; needs an Xcode target and a decision on the sandbox exception.
- Spotlight indexing of chosen notes — not done: Spotlight hands a chosen item back to the indexing app as an NSUserActivity, which Lima's Gecko process can't receive; would need the helper to receive it and forward a note link.
- Finder open/capture — verified: release builds keep CFBundleDocumentTypes so Finder opens HTML and web documents in Lima; "capture from Finder" not done (needs the Share extension).
- Calendar event from selection, Reminders from tab/note/selection — done: Add Selection to Calendar (Foundation date detection) and Remind Me About This Tab (optional due time), browser origin only (`eventsComeFromTheTimeInTheText`). Needs a person: the first-run EventKit prompts.
- Touch ID — verified for opening Lima (App Lock, `app_lock.py`); per-note locks belong to the Notebook stream (secure notes). Needs a person: the real Touch ID prompt.
- Notifications — verified: results show as Lima toasts that wait until you're back (LimaFocusGuard); no macOS notifications, so nothing steals focus.
- Drag and drop, multi-monitor, window management, dictionary lookup (⌃⌘D) — unchanged Gecko/Zen behaviour; Lima overrides none of them (browser-overrides.md, `browser_parity.py` covers the shortcuts it checks). Not tested here; needs a person with real displays and apps.
- Text replacement — needs a person: Gecko doesn't apply macOS text replacements in web fields; nothing Lima can change in the overlay.
- Apple Passwords — verified as designed: works only in builds signed with Lima's provisioning profile (`LimaPasswords`); needs a person on a signed build.
- Default browser setup — verified in code: Welcome asks through Firefox's shell service; dev builds drop URL types on purpose (LIMA_DEV_LINKS=1 keeps them). Needs a person to confirm macOS's prompt on a release build.
- Handoff — explored, not built: needs NSUserActivity from the app process Gecko owns, and an iOS counterpart.

### 12. Screenshots (no image editor)
- Region, window, display (multi-monitor), fullscreen — done: ⌘K Take Screenshot of an Area / a Window / the Screen (display number), using macOS `screencapture`. Needs a person: Screen Recording permission and real multi-display/fullscreen spaces.
- Page capture, full-page scrolling capture — done: Capture Full Page draws the whole page with Gecko (no scrolling or stitching), up to ~16,000 px (`screenshot_markup.py`).
- Crop, arrow, highlight, rectangle, text, numbered callouts, redaction (permanent) — done: `ui/markup.js`; marks are flattened into the export, so redacted pixels are gone (`screenshot_markup.py` checks black pixels and crop size).
- Copy as primary action — done (image on the clipboard via `copyImage`).
- Save to Notebook, text extraction copy/save — verified (existing buttons now use the marked-up image; Copy text… unchanged).
- Shortcuts — verified: ⇧⌘2 scan text; screenshot commands are in ⌘K (no new global keys, to avoid clashing with macOS ⇧⌘3/4/5).
- Privacy — verified: captures live in the runtime's in-memory tray (last 20), never on disk unless saved.

### 13. Clipboard (opt-in)
- History UX, search, categories, previews, pinned items — verified: kinds (text, link, image, file, colour, code), filters, pinning, previews (`ClipboardTests`).
- Plain-text paste — verified (⇧⌘V, `plain-text.test.mjs`).
- Transformations — done: Copy as… (case styles, one line, sort, dedupe, JSON, URL, clean link, Base64), only those that change the text (`text-transforms.test.mjs`). The formatter stream can move them into its shared engine.
- Expiry, sensitive filtering — verified: age/count/size pruning, concealed/transient pasteboard types and secret-looking text skipped (`ClipboardTests`).
- App exclusions — verified: Settings → clipboard excluded apps list.
- ⌃⌘V access — other stream.
- Clipboard → Notebook — verified (Save to note action).
- Privacy validation — verified by tests above; needs a person for 1Password/Passwords concealed-type behaviour on a real Mac.

### 16. Utilities
- Password and passphrase generator — done: native generator now uses rejection sampling (no modulo bias); the letters-and-digits option in ⌘K too.
- Emoji, frequent symbols — done: a Symbols section (arrows, marks, maths, currency, ⌘⌥⇧⌃) in the emoji picker, searchable by name; recents existed.
- Screen colour picker — done: Pick Colour from Screen (macOS NSColorSampler in the helper; hex, RGB, HSL). Needs a person to pick a pixel.
- Audio devices, volume, media controls, app launching — verified: ⌘K commands and capabilities (`MediaTests`); real devices need a person.
- Everything in ⌘K — done for this stream's new features (screenshots, colour picker, reminders, calendar, Copy as…).
Each stream records the roadmap review items it owns (`roadmap-review-2026-12-03.md`): done, verified (proved by a test or measurement), or needs a person.

## Release reliability, performance and consolidation (§1, §20, §22)

### §1 Release reliability
- CI config — verified: `ci.yml` runs every unit suite; main's only failure is the Search benchmark (p95 138 ms on the runner), a regression `f821f24` on lima6 already fixes (154 → 64 ms locally under load).
- Camera/mic on physical Macs — needs a person: `browser/tests/hardware_session.py` walks the checklist and records the result.
- Screen sharing across macOS 14, 15, 26 — needs a person (same harness).
- Call recovery after sleep, device loss, permission changes — needs a person (same harness); simulated paths stay in `site_permissions.py` and `call_protection.py`.
- Browser parity for downloads, extensions, media, error pages — done: `browser_features.py`; found and fixed Retry failing when a site can't resume.
- Legacy migration against 20 profiles — done: `LegacyProfilesTests.swift`; found and fixed one damaged note, timeline entry or setting stopping the runtime from opening, exports failing on one odd record, older workspaces and Lima 4 notes being skipped, and the import never marking itself verified after a migrated note was edited.
- Performance benchmarks on the M1 Air — done on this Mac (`perf_budgets.py`, calibrated); the M1 Air run needs a person.
- Block publishing on failed regression tests — done: release.yml also runs `browser_features`, `crash_recovery`, `consolidation`, `perf_budgets` and the Search benchmark on the signed build.
- Documentation consistency — done: DESIGN.md describes Lima 6 (Lima 5 archived), zen-integration.md's addresses, browser-overrides.md (dictation key, duplicate ⌘Space), validation checklist, AGENTS.md test list.
- Zen adapter against upstream — verified: `zen_adapter.py` passes on the 1.25b build and runs in every Zen bump.

### §20 Performance and reliability
- Tab switching — verified: median 30–50 ms at 10–500 tabs (headless frames are 50 ms apart), budget 100.
- Row-level sidebar updates — verified: one title change touches 1 row at 500 tabs (budget 3).
- Batch operations — verified: Clear All of 500 tabs 780 ms, Undo 1.1 s (budgets 1.5 s / 3 s); the session is now saved right after each bulk change.
- Incremental indexing — verified: `IncrementalIndexTests.swift` (one note replaced or removed, no rebuild).
- Lazy loading — verified: `lazy-imports.test.mjs`; Pip's idle timer now starts only on pages that show Pip.
- Idle usage — done: removed always-on timers (Downloads 1 s, Gmail/Calendar 5 s and 3 s when off, idle-unload 2 min when off, Pip 10 s on every Lima page); idle runtime 0.0% CPU and 23.6 MB, browser 0.8% headless.
- Transactional changes — done: a note delete that fails keeps the note; `FaultInjectionTests.swift` covers failed writes, half-finished transactions and Rewind records.
- Dependency reduction — verified: no third-party Swift packages, one vendored library (ProseMirror, digest-pinned); four unused image assets removed.
- Search latency — verified: panel opens in 4–12 ms, first results under 1 ms (budgets 100 / 50); `search-bench.mjs` p95 64 ms against 76.
- Note editing and large documents — verified: `notes_editor.py` (50,000 words, typing p95 < 16 ms); paste of 5,000 words 19 ms, autosave 344 ms.
- 10–500 tabs — verified: Cleanup analysis p95 10–18 ms at 500 (budget 30; review target 20).
- Canvas — verified: 300 cards and 150 links open in ~100 ms; a move redraws every card (5–75 ms) — left to the Notes stream.
- Crash recovery — done: `crash_recovery.py` (kill during editing, after Clear All of 200 tabs, runtime killed while typing); editor now retries a failed save, and the runtime restarts however long Lima has run.
- Storage migration — verified: 20 profiles reopen with store format 2.
- Release gates — done (see §1).

### §22 Consolidation
- No AI, workspace, Spaces, terminal, Image Studio or dictation entry points — verified: `ConsolidationTests.swift` (bridge methods, capability manifest, MCP catalog, old methods answer unknown) and `consolidation.py` (⌘K, menu bar, Lima buttons).
- Legacy routes — done: Workspaces, Agents, Terminal and Screenshot Studio addresses explain where the work lives; Scheduled Tasks open Automations.
- Docs — done: Lima 5 interface archived; dead agent code removed from tab unloading and Rewind.
- Dependencies — verified (see §20).
- Shared capabilities — verified: the capability manifest drives ⌘K, Search and MCP (`CapabilityTests.swift`).
- Legacy tests out of CI — verified: no test references retired services; the stale sidebar benchmark is gone.
