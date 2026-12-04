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
- **Temporary groups distinct from folders** — verified, measured (round 5, `group_folder_contrast.py`): a folder row has its glyph, 13 px label and sits above the Tabs header; a group has no glyph, an 11 px section label and sits below it. Label contrast on the sidebar: folder 14.0:1 light / 13.7:1 dark, group 4.83:1 light / 6.59:1 dark (AA); folder vs group label 2.9:1 light / 2.1:1 dark. Screenshots light and dark looked at. No change needed.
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
Updated in round 5 (MCP stream) for the 2026-12-04 decision: apps read and create, never control the browser.
- Scope: read and create only — **done**: removed `tabs_open`, `tabs_close`, `tabs_switch`, `tabs_move`, `tabs_navigate`, `folders_create`, `folders_rename`, `cleanup_apply`, `bookmarks_add`, `timeline_reopen` and the `tabs.manage`, `navigation` and `organize` grant kinds; removed and Lima 5 names answer `-32602` with `data.removed` and are logged as refused; stored grants for retired kinds are dropped on load; `folders_list` and `cleanup_preview` stay as read-only under `tabs.read`; prompts rewritten to plan, not act; browser handlers that changed tabs, folders or bookmarks deleted (`noToolCanChangeTheBrowser`, `removedToolsAreRefusedCleanly`, `storedGrantsForRemovedKindsAreDropped`, `mcp-reach.test.mjs`, `mcp_access.py`, `mcp_server.py`).
- Server coverage of retained features — verified: tabs, pages, folders (read), Cleanup (preview), notes, canvases, bookmarks (search), history, Rewind (search), clipboard and utilities (`everyToolIsDescribedForModels`). Automations and Clear All stay out of reach by the decision.
- Client (older outbound connections from ⌘K/Automations) — done (round 4): stateless 2026-07-28 servers via `server/discover`, legacy handshake fallback (`mcp_client.py`).
- Setup for more apps — verified by the one-click setup for Claude Desktop, Claude Code, Codex, OpenCode and Cursor (`mcp_server.py`).
- Diagnostics — done (round 4): `mcp.connection.diagnose` with a Diagnose button on older connections.
- Protocol compatibility — done (round 4): dual-era server, 2026-07-28 down to 2024-11-05.
- Recovery — done: outbound circuit breaker (round 4); **round 5** adds an inbound one: 12 failures in a row (unknown/removed tools, invalid arguments, rate-limit refusals, bad ids) pause the app 30 s, doubling to 15 min, then one trial call; Settings shows "paused until"; off and on clears it (`aClientThatKeepsFailingIsPausedThenTriedAgain`, `misbehavingAppsArePausedAtTheGate`).
- Forms — done (round 4).
- Discovery by connection, resources, pinned tools — verified (round 4).
- Results (tables, images), save results to notes — verified (`command_palette.py`).
- History — done: activity filters by app, tool, kind (reads, creates and edits, not allowed) and date, per app and in "All activity"; tool titles from the registry; removed tools labelled "No longer offered" (`activityFiltersByAppToolKindAndDate`, `mcp_access.py`).
- Organization tools with undo — n/a by decision (apps can't organize); note and canvas edits keep Undo; a 6.0 Cleanup run in the log keeps its Undo (your click).
- Notebook and canvas access — verified (`MCPCanvasTests`, `mcp_server.py` 16-item board while minimized).
- Browser access, screenshot privacy — verified: only `page_screenshot` of a page the app may read; no screen capture of other apps.
- Utilities — done: `utils_calculate` now runs Search's `calculator.sys.mjs` (`answer()`) in JavaScriptCore inside the runtime, so ⌘K's Calculator command, Search's instant answer, notes and apps share one engine, window or not (`oneCalculatorEngineAnswersEverySurface`, `calculator.test.mjs`).
- Permissions, private-window isolation, hard denials, revocation, Keychain credentials — verified (preserved; `SecurityHardeningTests`, `privateWindowsAreInvisibleToApps`, `mcp_access.py`).
- Previews — n/a now: no tool closes tabs, so the bulk-close preview has nothing left to guard; removed with the tools.
- Isolation of misbehaving servers and clients — done: outbound breaker, timeouts and caps (round 4), inbound breaker (round 5).
- OAuth — done: Lima still connects out to remote servers saved before 6.1 (`MCPConnections`, used by ⌘K and Automations), so older HTTPS connections get **Sign In…**: OAuth 2.1 with S256 PKCE, RFC 9728/8414 discovery, dynamic registration, `resource` indicator and a one-time 127.0.0.1 listener; Keychain tokens refreshed on use; Sign Out (`MCPOAuth.swift`, `remoteServersSignInWithOAuthAndPKCE`, `signInRefusesServersWithoutPKCEOrHTTPS`, `theSignInAnswerArrivesOnLoopbackOnce`). Needs a person: signing in to a real OAuth-protected MCP server in a browser tab.
- Trusted discovery, config import — not applicable: Lima no longer adds outbound connections (Settings has no Add, `mcp.connection.add` is only reached by the test fixture), so there is nothing to discover or import into; discovery for sign-in only trusts HTTPS metadata.
- Cancellation, timeouts, partial results — done (round 4).
- File access with authorized directories — n/a by decision: "no files on the Mac" stays a hard denial.
- Live MCP note blocks — done: fenced `lima` blocks (open tabs, tabs in a folder, notes matching, history for a site, bookmarks, tabs you closed) from Insert and the / menu; they run one **read** capability from the registry via `capabilities.read`, only on Refresh (and once on insert), and keep the last result on this Mac, not in the note (`live-data.test.mjs`, `mcp_presets_live.py`; screenshots `mcp-live-block-{light,dark}.png`).
- Presets — done: Read and create, Read only, Notes only, Research, and your own (Save as Preset…), in Settings → Integrations → What it may do; a left-out kind is refused without asking, unverified sessions get the same kinds (`presetsSetWhatAnAppMayReadAndCreate`, `mcp_presets_live.py`; screenshots `mcp-presets-{light,dark}.png`).
- Architecture: typed capability registry — done: every `MCPToolDefinition` declares its grant, so its kind (read/create) and schemas are one description; read tools can't ask for `notes.write`, and every tool reaches the browser only through allow-listed read requests (`browserReads`) or, for create tools, note moves; `capabilities.typed` lists it for Lima's windows; ⌘K registers `history_search`, `timeline_search` and `bookmarks_search` from it ("Lima data"), live blocks run from it. `LimaCommands` unchanged otherwise (`commands.test.mjs`, `command_palette.py`). Apple Shortcuts can't read it: App Intents are compiled into the helper at build time.
- Architecture: idempotency keys — done (round 4) and now documented in the server instructions for create/edit retries (`repeatedCallsWithOneKeyActOnce`); rate limits — done (writes counted by kind `create`); circuit breakers — done (both directions); JSON Schema validation, protocol negotiation, versioned contracts — done/verified (round 4).

### 11. Native macOS
(Round 5, Native macOS stream: the Shortcuts, Share extension, Spotlight, Finder and Handoff lines are updated in place.)
- Apple Shortcuts (App Intents) — done: 10 actions (Open Address, Open Folder, New Note, Find Notes, Append to Note, Search Notes, Save Page, Clean Up, Clear All, Run Automation) and 5 Siri phrases, in `lima-helper.app` (Lima's name and icon), metadata extracted by `browser/scripts/app_intents.sh`, a narrow `shortcuts` runtime origin, opening Lima only when a window is needed. Round 5 added a `Lima Note` App Entity so Find Notes hands notes to Append to Note; locked, trashed and archived notes are never offered (`shortcuts_actions.py`, `shortcutsFindAndAppendToNotesButNotLockedOnes`). Needs a person: running the actions from Shortcuts.app/Siri (the CLI can't import a shortcut without a click), and confirming macOS indexes the nested helper (the runtime calls `LSRegisterURL` on start).
- Share extension — done: `Contents/PlugIns/LimaShare.appex` (`dev.lima.browser.share`), built with swiftc by `browser/scripts/share_extension.sh` (no Xcode project), sandboxed with one temporary exception (read-write `~/Library/Application Support/Lima Browser/Shared Items/`), signed by `lima_codesign.py` before the app; `verify` fails the build if it's missing, unsigned or its NSExtension plist is wrong. Shared items (a web page, text, images, PDFs, text files up to 25 MB) are sealed with HPKE to the runtime's key (`LimaShareDrop`) and become Inbox notes when the runtime starts or the folder changes (a kqueue watch, no polling; nothing runs while Lima is closed) (`sharedItemsBecomeInboxNotesAndTheirDropsGo`, `dropsAreSealedToThisMacsKey`, `native_mac.py`). Checked on this Mac: `pluginkit -a` registers it, and once enabled "Lima" is in `NSSharingService.sharingServices` for a URL. Needs a person: sharing from Safari, Finder and Notes on a signed build and seeing the note appear, and whether macOS enables it by default or it must be turned on under Edit Extensions.
- Spotlight indexing of chosen notes — done: a note's ⋯ → Show in Spotlight / Remove from Spotlight (`notes.spotlight`, browser only). The title, text and tags go into the Core Spotlight index owned by `lima-helper.app` (`lima-host spotlight`, run briefly per batch; edits gathered for 3 s); removed when unmarked, locked, trashed or deleted, resynced at each runtime start; locked notes and canvases refused. Opening a result starts the helper, whose app delegate forwards it to `openNote`, and Lima opens `about:lima?note=<id>` (`onlyChosenUnlockedNotesReachSpotlight`, `spotlightChoiceIsTheUsersAlone`, `native_mac.py`, openNote in `shortcuts_actions.py`). Needs a person: finding the note in Spotlight and opening it on a signed build.
- Finder open/capture — verified: release builds keep CFBundleDocumentTypes so Finder opens HTML and web documents in Lima; done: capture from Finder through Share → Lima (images, PDFs as text, text files). Needs a person: Finder's Share menu.
- Calendar event from selection, Reminders from tab/note/selection — done: Add Selection to Calendar (Foundation date detection) and Remind Me About This Tab (optional due time), browser origin only (`eventsComeFromTheTimeInTheText`). Needs a person: the first-run EventKit prompts.
- Touch ID — verified for opening Lima (App Lock, `app_lock.py`); per-note locks belong to the Notebook stream (secure notes). Needs a person: the real Touch ID prompt.
- Notifications — verified: results show as Lima toasts that wait until you're back (LimaFocusGuard); no macOS notifications, so nothing steals focus.
- Drag and drop, multi-monitor, window management, dictionary lookup (⌃⌘D) — unchanged Gecko/Zen behaviour; Lima overrides none of them (browser-overrides.md, `browser_parity.py` covers the shortcuts it checks). Not tested here; needs a person with real displays and apps.
- Text replacement — needs a person: Gecko doesn't apply macOS text replacements in web fields; nothing Lima can change in the overlay.
- Apple Passwords — verified as designed: works only in builds signed with Lima's provisioning profile (`LimaPasswords`); needs a person on a signed build.
- Default browser setup — verified in code: Welcome asks through Firefox's shell service; dev builds drop URL types on purpose (LIMA_DEV_LINKS=1 keeps them). Needs a person to confirm macOS's prompt on a release build.
- Handoff — done (Mac side, opt-in): Settings → Browsing → Advanced → "Let your iPhone and iPad pick up the page you're on" (off by default). The browser process advertises one `NSUserActivityTypeBrowsingWeb` activity with the front regular window's http(s) address and title, through js-ctypes and the Objective-C runtime (no Gecko change), updated on tab, window, page and title changes, and cleared for private windows, Lima's pages, turning it off and quitting; no timers, nothing runs while Lima is closed (`LimaHandoff.sys.mjs`; `native_mac.py` reads the activity back from Foundation). Receiving Handoff was already Gecko's (`continueUserActivity` opens `webpageURL`). Needs a person: seeing the page in an iPhone or iPad app switcher (same Apple Account, Handoff on, a Developer ID–signed build).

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
- Shared engine with Notes/MCP — **done**: one engine; the runtime runs `calculator.sys.mjs` in JavaScriptCore for `utils_calculate`, ⌘K's Calculator and Search's instant answer (round 5, MCP stream).
- Reusable calculators (Expand) — **verified**: Notebook calculator blocks (existing).
# Roadmap review status

Each stream adds its own section: every item in the review sections it owns, marked **done**, **verified** (already good, with the check that proves it) or **needs a person** (built as far as possible; the rest needs a physical Mac or a person).

## Stream: privacy, automations, connecting features and onboarding (sections 17, 18, 19, 21)

Packaged checks: `browser/tests/privacy_controls.py`, `browser/tests/settings_search.py`; node: `privacy-controls`, `automation-conditions`, `send-to`, `download-rules`, `upgrade-guide`; Swift: `DataControlsTests`, `SendToTests`, `AutomationsTests`.

### 17. Privacy and website controls
- **Site panel** — done: Zen's site panel gains All Site Permissions… and Forget This Site… (asks first). Looking at the open panel needs a person (headless popups aren't drawn).
- **Global permission overview** — done: Settings → Privacy & Security → Site permissions lists every site's stored permissions (never a private window's), with Change, Remove and Reset, and a filter; ⌘K "Site Permissions" lands on it (privacy_controls.py).
- **Tracking protection** — done: New sites → Tracking Protection (Standard or Strict) with what each does.
- **Cookies** — done: explained in New sites; per-site cookie permissions in the overview (Allow, Allow for This Session, Block).
- **Clear one site's data** — done: Forget This Site… (site panel, ⌘K) and Sites storing data with Forget… (SiteDataManager).
- **Autoplay** — done: global default in New sites (privacy_controls.py flips it); per-site in the overview.
- **Notifications** — done: every site's notification permission listed, filterable ("notifications"), removable (privacy_controls.py); global Ask/Block default.
- **Private browsing guarantees** — done/verified: packaged check that a private window leaves no History, Rewind entry or picture and no recent command, with a regular tab as control; Gecko marks private copies ConcealedType (widget/cocoa/nsClipboard.mm), which clipboard history already skips; private windows' permissions aren't listed.
- **Blocked sites and temporary exceptions** — done: opt-in block list, Blocked page with Allow for 15 Minutes / Allow for Today (in memory only) (privacy_controls.py).
- **Permission indicators** — verified: site_permissions.py checks the tab's sharing indicator and Gecko's global indicator.
- **Rewind sensitive exclusions** — verified: sign-in/bank/mail/health pages and user exclusions never pictured (privacy_controls.py checks thumbnailAllowed).
- **MCP permissions separate from site permissions** — verified: apps' grants live in the runtime (mcpAccess), site permissions in Gecko; the overview never lists app access and says where it is (privacy-controls.test.mjs).
- **Data export** — done: notes keep their Notebook folders (image links fixed per folder), automations.json without run history, README.txt (DataControlsTests).
- **Delete individual data categories** — done: Data & Backup → Delete data: notes (backup first), Browsing Rewind, clipboard history, automation history, connected apps log, caches, recent commands, each with confirmation (DataControlsTests, privacy_controls.py).
- **Backups: integrity verification and restore** — done: Verify runs SQLite's integrity check and authenticates every record and attachment with the key, read-only; a tampered snapshot is caught (DataControlsTests, privacy_controls.py). Restore unchanged (aSnapshotRestoresAtTheNextStart).
- **Security update pipeline** — verified: Ed25519-signed feed, SHA-256 archives, HTTPS on the feed host only, no downgrades, Developer ID requirement on the candidate (UpdateTests, all pass in `make test`). Signed end-to-end update needs a person (release rehearsal on a signed build).

### 18. Lightweight Automations
- **Preview of consequences** — done: "If it ran now" lists what each step would do (tab counts, missing folders), Try asks first when a step changes things (automation-conditions.test.mjs, privacy_controls.py).
- **Apple Shortcuts actions** — done (runtime side): `Runtime.runAutomationFromShortcuts(_:)` and `automationsForShortcuts()` run an automation through the browser by name or id (BrowserCalls kind `automation.run`). The App Intents themselves belong to the native stream; needs a person to try in Shortcuts.app.
- **Scheduled opening** — done: pages opened on a schedule or site open behind the current tab; by hand the first one shows.
- **Scheduled archive** — done: Archive on Fridays template, preview shows how many tabs close; Undo as before.
- **Download organization rules** — done: by type or site into a picked folder, notice with Undo and Show; private and pre-launch downloads untouched (download-rules.test.mjs, privacy_controls.py).
- **Daily note automation** — verified: Create Today's Note step and Start my day template (automations.test.mjs).
- **MCP tool shortcuts** — verified: Run a Connected Tool step with a shortcut trigger (existing AutomationsTests, search_automations.py).
- **Sequences** — verified: steps run in order passing {result}; new command step feeds Copy (privacy_controls.py).
- **Simple conditions** — done: only on some days / only if a folder has tabs; skipped runs recorded with the reason; by hand ignores them.
- **History and failure recovery with retry** — done: Retry in the failure notice and "Retry from step N" in History.
- **Schedules need Lima open** — verified: said in the list, the editor's Next line and help.

### 19. Integration between features
- **One shared action registry** — done where practical: automations run any ⌘K command (new command step from LimaCommands); the empty sidebar action registry now carries Lima's own menu actions (Remind Me, Open Links as Tabs) with submenus; Send To targets are one implementation shared by the page menu, tab menu and ⌘K. The native capability manifest already feeds Search, the rail and MCP (CapabilityTests). Round 5: the MCP catalog is now a typed registry (`capabilities.typed`) that ⌘K and note blocks read for read capabilities; the MCP authorization path stays in the runtime.
- **Universal Send To** — done: page/selection menu Send To ▸ (note, append, Reminders, Calendar, QR code, calculator, Format JSON, Markdown link) (send-to.test.mjs, privacy_controls.py). Reminders/Calendar writes need a person (macOS permission prompt).
- **Selection → calculator / formatter / calendar** — done via Send To and ⌘K.
- **Clipboard → note** — verified: clipboard item → Save to note (LimaSearchPanel clipActions).
- **Folder → note preserving nesting** — done: Save to Notebook on a folder writes nested lists (send-to.test.mjs).
- **Note links → temporary tab group** — done: Open This Note's Links (⌘K, note tab menu) (privacy_controls.py).
- **Tab → reminder** — done: Remind Me ▸ in the tab menu; needs a person for the Reminders prompt.
- **MCP → note** — verified: every ⌘K result, MCP tools included, has Save to Notebook. Live MCP note blocks — done in round 5 (Lima data blocks).
- **Calculation → note with expression** — done: → on an answer → Save to Notebook keeps `expression = answer` (privacy_controls.py).
- **PDF → note** — verified: Save PDF to Notebook (notebook_capture.py).
- **Download → Notebook attachment** — done: Downloads panel Save to Notebook for images and PDFs ≤ 3 MB (privacy_controls.py).
- **History session → research note** — done: Rewind session → Save as Note, grouped by site (download-rules.test.mjs).
- **Note → Apple Shortcuts** — needs the native stream's App Intents; nothing here.
- **Page → QR code** — done: Send To ▸ QR Code / ⌘K Show QR Code, drawn on the Mac (SendToTests, privacy_controls.py).

### 21. Onboarding and discoverability
- **Browse immediately** — verified: Welcome is a tab, never modal; source_smoke and bookmark_import cover it.
- **Import preview** — done: what's new, what's skipped and which folder (merged or new) before anything changes (bookmark_import.py).
- **Sensible defaults** — verified: every switch in the settings index has its default checked by settings_controls.py; new privacy defaults equal Firefox's (Standard, Ask, Block Audio).
- **Contextual discovery** — done: a once-only tip for download rules after the fifth download (joins the broom and Save to Notebook tips).
- **Descriptive commands and aliases** — done: every built-in ⌘K command has a description and an alias (settings_search.py; three aliases added).
- **Every setting searchable** — done: search now builds panes you haven't opened and opens Advanced on a match; settings_search.py types all 223 setting names and each one's pane shows.
- **Progressive disclosure behind one Advanced** — verified: settings_search.py checks no pane has more than one.
- **Tooltips on unfamiliar controls** — verified: settings_search.py finds no icon-only control without a name or tooltip.
- **Help links instead of panels** — done: each Settings pane has Help → its page on the website.
- **Upgrade guidance** — done: What's New for 6.1 opens with "What changed in Lima 6.1" (new; moved or retired), shown once with What's New (upgrade-guide.test.mjs). Seeing it after a real update needs a person.
# Roadmap review status

Each stream appends its own section: every item in the review sections it owns, marked **done** (built or fixed), **verified** (already good, with the test or measurement that shows it) or **needs a person** (built as far as possible; checking it needs a physical Mac or a person).

## Browser and navigation; sidebar and interface (round 4, sections 2 and 5)

### 2. Browser and navigation

| Item | Status | Notes |
| --- | --- | --- |
| Glance promotion and navigation | done | Esc closes a Glance from the sidebar or toolbar as well as the page; Zen's ⌘O keeps it as a tab; its three buttons are named with their keys (tooltips and VoiceOver); Open Glance as Tab and Close Glance in ⌘K. ⌘[ ⌘] work inside it (it's a real tab). `browsing_extras.py`. |
| Mini Lima positioning, resizing, always on top, multi-monitor | verified | Opens on the display under the pointer (native `system.pointerScreen`, including displays left of or above the main one), at the size you left it per display arrangement, clamped to the display; the pin button floats it above other apps. Placement moved to `ui/window-geometry.sys.mjs` with `window-geometry.test.mjs`. Fixed: its padlock (site security) called the removed `BrowserPageInfo`. Needs a person: dragging between two physical displays. |
| Distraction-free (compact mode) | verified | ⌘S toggles Zen's compact mode on and off (`browser_checks.py`); Reduce Motion stops Lima's motion in the sidebar it reveals. Smoothness of the hover reveal on a real trackpad needs a person. |
| Split views | verified | Zen's split view, its tab-menu items (Add Split View, Separate, Reverse) all run from the tab menu (`context_menus.py`); find works in the focused pane; splits survive a restart (`browser_checks.py`). |
| Synchronized scrolling in split view (Add) | done | Scroll Together, per split, from the tab menu or ⌘K; off by default; nothing listens to pages while no split uses it (`LimaSplitScroll`, `LimaScrollSync` actor). `browsing_extras.py` checks both directions and that turning it off stops it. |
| Site preferences from the address field | done | Zen's site panel shows permissions; Lima adds Reset Site Settings (with a count) to its ⋯ menu and ⌘K: permissions, zoom and search-page cleanup back to defaults, with Undo. `browsing_extras.py`. |
| Close peek | verified | `close_peek.py` (long-open or typed-in tab shows a picture and Undo; quick or bulk closes don't). |
| Quick website actions | verified | One place: Zen's site panel (share, screenshot, boost, bookmark, permissions, ⋯) plus Lima's single cleanup line and Reset Site Settings; page-level Lima actions stay three at most in the page menu. No duplicates added. |
| External links | verified | A link from another app opens as a tab in your window; Mini Lima only when you turn it on (`browser_checks.py` drives `browserDOMWindow.openURI` with `OPEN_EXTERNAL`). |
| New-tab experience | verified | ⌘T focuses the address field in ~25 ms headless (`browser_checks.py`, budget 1 s); `browser_parity.py` checks Zen's flow. |
| Picture-in-Picture | verified | Firefox's PiP is on and its video menu item present (`browser_checks.py`). Opening the floating window needs a person (headless has no window server). |
| Find everywhere | verified | Web page, PDF (pdf.js), Lima's own pages (Settings) and the focused pane of a split (`browser_checks.py`). The Notebook editor is a Lima page, so ⌘F works there too. |
| Session restoration | done | Folders, pinned tabs and split views come back after a restart (`browser_checks.py`). Zen opens on a new tab by default; Settings → General now offers "Open on the tab you were on" (Zen's `continue-where-left-off`, which Lima had hidden), also in ⌘K. |
| Downloads | verified | Panel shows progress and the ring, a stopped download offers Retry and finishes, a finished one offers Show in Finder (`browser_checks.py`). |
| Tab hover previews from cached thumbnails (Add) | done | Settings → Appearance → Tab Previews (off by default). An unloaded tab shows the picture Lima kept (in memory or Rewind's), never loading it; private windows show none. `browsing_extras.py` checks the picture and that the tab stays unloaded. The panel can't be screenshotted headless. |
| Website shortcuts (Add) | done | "gh" → github.com: type the word alone in the address field or Lima Search; switches to an open tab on that site. Settings → Browsing → Website shortcuts, or ⌘K Add Website Shortcut… (suggests the current site, with Undo). Nothing by default. `site-shortcuts.test.mjs`, `browsing_extras.py`. |
| Extension compatibility on packaged builds | done | `browser_checks.py` loads an unsigned add-on temporarily (content script and toolbar button work) and checks a permanent unsigned install is refused. `docs/architecture/extension-compatibility.md`. Needs a person: popular add-ons (uBlock Origin, password managers with native messaging) on a signed build with network. |
| Window functions Lima calls | done | Fixed two calls Firefox removed: Reopen Closed Tab (sidebar menu and ⌘K) and Mini Lima's padlock. `browser_checks.py` checks every `win.fn()` Lima uses exists. |

### 5. Sidebar and interface

| Item | Status | Notes |
| --- | --- | --- |
| Hierarchy | verified | Essentials, pinned and folders, Tabs header, temporary tabs, New Tab, utility bar, as in DESIGN.md; `browse_migration.py`, `folder_rules.py`. |
| Essentials (icons, rearranging, drag) | verified | Add to Essentials runs from the tab menu (`context_menus.py`); `tab_icons.py` checks icons in light and dark. Dragging needs a person (synthetic drags don't exercise macOS drag sessions). |
| Pinned vs temporary distinction | verified | Hairline and the quiet Tabs header separate them; the header takes no space when there are no temporary tabs (`sidebar_access.py`). |
| Utility bar | verified | Frequent utilities by default, customisable in Settings → Appearance → Sidebar shortcuts; every button has a VoiceOver name (`sidebar_access.py`). |
| Adaptive sidebar | verified | Width 200–360 px, compact mode, narrow-sidebar rules in sidebar-cleanup.css; no change needed. |
| Contextual controls hidden until hover | verified | Close buttons on hover or keyboard focus by default (Settings, three choices); Tabs-header buttons show a focus ring from the keyboard (`sidebar_access.py`). |
| Context menus | done | `context_menus.py` right-clicks a tab, a folder and the sidebar and chooses every item (18 + 17 + 7, submenus included); found and fixed Reopen Closed Tab. |
| Loading ring | verified | Waits 400 ms (no flash on fast loads), doesn't shift rows, full ink once progress arrives, doesn't turn under Reduce Motion (kept when the new Reduce Motion rule went in). |
| Call shelf | verified | `call_shelf.py`, `call_protection.py`. Real calls need a person (camera and microphone). |
| Accessibility | done | VoiceOver names from the accessibility tree, arrow keys through rows and folders, Return opens or closes a folder, focus rings (`sidebar_access.py`); muted text darkened to meet 4.5:1 on every light surface, contrast checked in light and dark (`css-tokens.test.mjs`). VoiceOver itself needs a person. |
| Reduce Motion | done | One rule stops travel, spins and scaling in Lima's chrome (fades stay); Zen's folder open/close/select/unload steps now end at once too. `reduced_motion.py` samples every animation through Clear All, Undo, Cleanup, a toast, Search, Downloads and a folder (none with Reduce Motion on; 40+ kinds with it off). |
| Empty states | verified | Empty sections take no space (`sidebar_access.py`); Downloads says "Files you download appear here." |
| Token consolidation | done | Hard-coded colours and redundant fallbacks removed from lima.css and sidebar-*.css; `css-tokens.test.mjs` allows only art, brand marks, masks, folder colours and system dialogs. |
| Dark-mode menu icons | needs a person | Menu icons use `context-stroke` with the menu's text colour; macOS draws context menus natively, which headless runs can't screenshot. Check the tab, folder and sidebar menus in dark mode on a Mac. |
| Animations on physical Macs | needs a person | Timing and smoothness on an M1 Air with ProMotion off and on. |
| Right side clear; Pip only in Welcome, About, What's New | verified | Nothing added on the right; tab previews and Glance buttons sit by the sidebar. |

## Notes and Browser to Notes (review sections 6 and 7)

Tests: `notebook_round4.py` (packaged, all checks below marked with it),
`notes_editor.py`, `notes_writing.py`, `notebook_capture.py`; node
`notebook-tools`, `notebook-organize`, `web-anchor`, `canvas-geometry`,
`note-format`; Swift `NotebookRound4Tests`, `EncryptedStoreTests`.

### 6. Notes: core

- **Instant creation** — verified: a new empty note has the cursor in the editor on open (`notebook_round4.py`); 39 ms to a laid-out editor was measured in round 2.
- **Quick Notes (optional floating window)** — done: Settings → Notes → "Quick Note opens": beside the page, in a small floating window (Mini Lima, pinned above other apps) or in its own tab (`notebook_round4.py`).
- **Global Quick Note (Add)** — done: Settings → Notes → "Quick Note from any app" (off; ⌃⌥⌘N, ⌃⌘N or ⌥⇧⌘N) registered by the existing shortcuts helper; Lima comes forward only when pressed (`ClipboardTests`). Needs a person: pressing it from another app on a real Mac.
- **Inbox** — done: Inbox collection for notes not in a folder (`notebook-organize`, `notebook_round4.py`).
- **Nested folders, drag and bulk** — done: folders nest by dragging a folder heading onto another (no cycles, inside Notes only, Undo); tick or ⌘-click notes to move, pin, archive or trash several with one Undo (`notebook_round4.py`).
- **Pinned notes** — done: pin button on each row and "Pin to Top of Notebook" in the note's menu; pinned notes lead (`notebook.test.mjs`).
- **Autosave (Complete)** — done: concurrent saves can no longer both land (a real race in `NotesService.apply` fixed: the cache now updates before the write is awaited); failed, conflicting or interrupted saves keep an encrypted draft offered on next open (`notes.draft.*`); rapid typing, racing writers and restart tested (`NotebookRound4Tests`, `notebook_round4.py`).
- **Rich text / nested formatting** — done within the format's limits: bold+italic (`***`) and bold or italic link words (`[**x**](…)`) round-trip; code and strikethrough stay alone (`note-format.test.mjs`).
- **Markdown transitions** — verified: input rules and Backspace-undo unchanged (`notes_editor.py`).
- **Toolbar** — done: Bold/Italic show their state, table tools add rows above/below and columns before/after, Outline opens a panel.
- **Slash commands ordering** — done: items you used lately lead (top three on an empty `/`, then within each match tier); new items: Table of contents, Pie and Line chart, Table from CSV, templates (`notebook-organize`, `notes_writing.py`).
- **Block drag** — done: a handle at the left of each block drags it; ⇧⌘↑/↓ move a block as one undo (`notebook_round4.py`).
- **Tables** — done: column resize stored in the rule row (dash shares adding up to 100, ignored by other readers), Tab/⇧Tab, copy cells as TSV, paste spreadsheet cells as a table, rows/columns before and after (`note-format.test.mjs`).
- **Checklists (nested, progress)** — done: an item with to-dos under it shows "done/total" with a bar (`notebook_round4.py`).
- **Code blocks** — done: language menu, Copy, highlighting (comments, strings, numbers, keywords); not spell-checked (`notebook_round4.py`).
- **Attachments (previews, missing recovery)** — done: a missing picture says so with Replace… and Remove. PDF attachments preview inline in Gecko's pdf.js (round 5, `notebook_round5.py`), with Download.
- **Find** — verified: ⌘F/⌥⌘F unchanged (`notes_writing.py`).
- **Outline (collapsible, searchable)** — done: Outline panel (⌃⌘O) with filter, fold per heading, Fold All/Unfold All; chevrons beside headings fold sections in the note (`notebook_round4.py`, `notes_writing.py`).
- **Table of contents (Add)** — done: `toc` block listing headings, kept current, click to jump (`notebook_round4.py`).
- **Version history** — done: versions before each burst of writing (10 min gap) and before another author or a restore; compare (line diff) and Restore as one ⌘Z-able change; 50 per note, 4 MB cap (`NotebookRound4Tests`, `notebook_round4.py`).
- **Trash** — done: Empty Trash and when each was trashed; Restore and Delete forever verified.
- **Templates (Add)** — done: Meeting, Project plan, Reading notes, and interactive Budget, Comparison, Planning; Save as Template; From Template… in the Notebook and ⌘K (`notebook-organize`, `notebook_round4.py`).
- **Daily notes** — done: Previous Day / Today / Next Day under a daily note's title (`notebook-organize`).
- **Secure notes (Add)** — done: Lock Note… seals the text with a per-note AES-GCM key wrapped for a Secure Enclave key with user-presence access control; the title stays; excerpt, search, links and MCP see nothing; versions and drafts deleted; relocks on close, app lock and quit (`NotebookRound4Tests`, `notebook_round4.py`). Needs a person: the Touch ID / password prompt on a real Mac (LocalAuthentication can't run headless).
- **PDF export (Complete)** — verified: Export as PDF prints silently to Downloads (`notes_writing.py`); folded sections and controls are left out of exports.
- **Focus mode (Add)** — done: ⇧⌘F or the ⋯ menu; chrome fades, all but the current block dims, Escape leaves; Reduce Motion drops the fade.
- **Optional sync (later)** — not in scope (no cloud, by the product rules).
- **Backups (restore, verify)** — done: Check beside each backup opens it read-only and authenticates every record and the attachments its notes use (`EncryptedStoreTests`, `notebook_round4.py`); Restore verified unchanged.

### 6. Interactive notes

- **Calculations, variables, sliders, dropdowns, toggles** — verified (`living-notes.test.mjs`, `notes_editor.py`).
- **Inputs with units, currency, percent** — done: `{{price := 12 as $}}`, sliders too, unit shown beside the control (`notebook-tools`).
- **Table formulas (cells, columns)** — done: `=A2*B2`, `=qty * price`, `=sum(C2:C9)` (avg/min/max/count), note values; results feed column sums; loops named (`notebook-tools`, `notebook_round4.py`).
- **Outputs formatting** — verified (`formatValue` tests); units from Search's calculator carry over ("3.11 mi").
- **Charts (line, bar, pie)** — done: pie added (`notebook_round4.py`).
- **Conditional formatting (Add)** — done: `{{x as $ | red < 0 | green >= goal}}` on results (`notebook-tools`, `notebook_round4.py`).
- **Dates** — done: date math from Search's calculator (`days until dec 25`, `today + 45 days`) inside notes (`notebook-tools`).
- **Interactive templates (Add)** — done: Budget, Comparison, Planning (`notebook-organize`).
- **Formula builder** — done (round 5): value formulas have chips and a live preview; table cells get the ƒx builder (row columns, column sums/averages, the cell above, operators, preview) (`notebook_round5.py`).
- **Dependency errors (missing, circular)** — done: "Circular: a → b → a" and missing names in words (`notebook-tools`, `notebook_round4.py`).
- **Shared calculator engine** — done: anything note formulas don't read goes to Search's `calculator.sys.mjs` (units, percentages, dates, bases). MCP's calculator now runs the same file in JavaScriptCore (round 5).
- **Export preserves values** — done: HTML/PDF/print/plain text export computed values (table formulas included); Markdown keeps formulas.
- **Undo (Complete)** — verified: block changes are one transaction each (`notes_editor.py`); new block moves and restores are single ⌘Z steps (`notebook_round4.py`).

### 6. Canvas

- **Navigation** — done: pan (drag background with Pan tool or Space, scroll), zoom at the pointer (⌘-scroll, pinch, ⌘±, 100%, Fit).
- **Connected cards, flowcharts** — done: Connector tool drags between blocks; shapes, diamonds and labels; Diagram from Text kept.
- **Mind maps** — done: Tab adds a connected child to the right, ⇧Return a sibling, typing starts in the new idea (`canvas-geometry`, `notebook_round4.py`).
- **Alignment and snapping** — done: 8 px grid plus edge/centre guides to neighbours, ⌥ for free movement (`canvas-geometry`).
- **Grouping** — done: marquee select, ⌘G frames the selection, ⇧⌘G ungroups, frames move their contents, dropping into a frame joins it (`notebook_round4.py`).
- **Drawing** — done: Pen tool stores smoothed, thinned strokes as `drawing` blocks (`canvas-geometry`).
- **Blocks / toolbar** — done: Select, Pan, Text, Sticky, Shape (5 kinds), Frame, Connector, Draw, Embed, Duplicate (⌘D), nudge with arrows.
- **Export (Complete)** — done: SVG, PNG (up to 2×) and Print/PDF (`canvas-geometry`).
- **Large-canvas performance (Complete)** — done: only blocks near the screen are drawn; 2,000 blocks draw 36, pan p95 2 ms (headless dev Mac); 20,000-block culling under 8 ms a frame in Node (`notebook_round4.py`, `canvas-geometry`). Needs a person: painting on the M1 Air.

### 6. Relationships

- **[[links]] suggestions** — verified fast (titles cached once per note); disambiguation by folder was not added.
- **Backlinks** — verified ("Linked from", `notes_writing.py`).
- **Tags** — done: tag chips beside the folder line, #tag filter, tags in `notes.list` (`notebook_round4.py`).
- **Related notes (deterministic)** — done: fixed nondeterministic ordering (ties now break by title, then id) (`NotebookRound4Tests`).
- **Relationship graph (Add)** — done: Notebook Graph (whole notebook, deterministic layout, filter) beside the per-note graph (`notebook_round4.py`).
- **Broken links (Add)** — done: missing links are dashed in the editor; Check Links lists them with the closest title to link to, or Create Note; clicking one offers the closest note (`NotebookRound4Tests`, `notebook_round4.py`).
- **Note merging (Add)** — done: Merge into Another Note… moves text and tags, retargets links in other notes, trashes the source, one Undo (`NotebookRound4Tests`, `notebook_round4.py`).
- **Smart collections** — done: filters (`#tag in:Folder edited:7d is:pinned is:favorite words`) saved as collections (`notebook-organize`).

### 7. Browser to Notes

- **Clipping and source data** — done: a source line under the link: site, author and publication date when the page says, saved date (`notebook_capture.py`).
- **Quick capture** — verified: ⌥⌘S and the page menu (`notebook_capture.py`).
- **Append to Note** — done: notes you appended to lately first, matches by title then text (`notebook_capture.py`).
- **Screenshot capture** — done: Save / Append Screenshot to Notebook (⌘K) (`notebook_round4.py`).
- **PDF clipping** — done: a selection in Lima's PDF viewer is quoted with "— p. N" and links to `#page=N`. Needs a person: selecting text in pdf.js by hand (the page-number lookup isn't exercised headless).
- **Code capture** — done: selected code keeps its language from the page's classes (`notebook_round4.py`).
- **Tab collections** — done: saving a folder keeps nested folders as nested lists.
- **Note split view** — verified: Quick Note beside the page (`notes_writing.py`).
- **Web highlights, annotations, persistent highlights (Add)** — done: Highlight (page menu, ⌘K) stores W3C quote + position selectors, repaints with the CSS Highlight API on revisit and survives page changes (fuzzy anchoring); click to annotate, recolour, add to a note or remove; Save Highlights to Notebook with text-fragment links (`web-anchor`, `notebook_round4.py`).
- **Open note links as a group (Add)** — done: Open Links as a Group in a note's menu.
- **CSV import (Add)** — done: Table from a CSV file…, and spreadsheet paste (`notebook-organize`).
- **Linked website notes (Add)** — done: a note icon in the address field when notes mention the page (`notebook_round4.py`).
- **Capture deduplication (Add)** — done: the same capture from the same page asks "Already in your Notebook" with Save Again (`notebook_capture.py`).
- **Page snapshots (Expand)** — done: Save Page Snapshot to Notebook keeps the page as a PDF attachment that opens offline (`notebook_round4.py`).


## Stream: on-device learning (round 5; "On-device learning proposal" and hybrid search from "Architecture proposals")

Design, methods and the snapshot shape: `docs/architecture/learning.md`.

### On-device learning proposal
- **Module `native/Sources/LimaLearning`** — done: association-table models (context → label → weight), `LearningEngine`, `Features`, `SentenceEncoder`, `LearningSnapshot`; `LimaLearningTests` (13 tests).
- **Small, never generative** — done: tables of readable associations (≈ 4,000 contexts per model at most), not Core ML. Why not Core ML: a Core ML classifier needs a compiled `.mlmodel` trained off the Mac and shipped in the bundle, and can't be forgotten item by item; tables learn online, show what they learned in words and stay well under the proposal's parameter sizes. The semantic encoder is Apple's own NaturalLanguage models (nothing shipped).
- **Behavioural predictor: revisit, adaptive unloading** — done: `revisit` model from coming back to a tab after 10+ minutes; LimaMemory's sweep lets loose tabs you come back to wait up to twice your setting, never sooner, never closes (`unloadDelay`); Cleanup's review offers rarely-revisited tabs for unloading first (`learning.test.mjs`).
- **Command ranking** — done: ⌘K learns typed text → command (`commandBoosts`, capped +30) (`learning.test.mjs`, `learning.py`).
- **Text classifier: folder classification in Cleanup** — done: after rules, the broom files loose tabs into your folders by site and title/address words; a correction (Move to Folder, a drag, Undo of a Cleanup) teaches it; packaged `learning.py` does exactly the spec's scenario (move tab from Cleanup's group to Cooking → next Cleanup files a same-words tab and a same-site tab there).
- **Note folder and tag prediction** — done: "Move to Finance?" under a note and "+ #tag" chips, from notes you filed and tagged (`searchCommandsRevisitsSessionsAndNotesLearnFromChoices`).
- **Search ranking** — done: chosen results rise via the `search` model with decay; earlier versions' counts migrate once (`searchLearnsOnlyWhileLearningIsOn`, `learning.py`).
- **Session relevance in Rewind** — done: "Sites you often bring back" on sessions, learned from restores (`learning.test.mjs`).
- **Semantic encoder for search, related notes, contextual grouping** — done: hybrid search (below), "similar in meaning" related-note suggestions (`relatedNotesIncludeOnesAlikeInMeaningOnceSearchLoadedTheModels`); grouping already used TabSimilarity.
- **Event-driven, under 1 ms, no network, no daemon** — verified: no timers (records are your actions; predictions are asked by a screen); predictions are dictionary lookups (the 13 engine tests run in ~0.05 s total); the only scheduled work is the one-shot model release after 45 s idle, as TabSimilarity does.
- **Online learning from explicit actions, rollback, confidence fallback, decay, reset** — done: per-model half-lives, 300-action journal with exact reversal, evidence and share thresholds, Forget per item, Undo, Reset (`rollbackTakesBackTheLastActionsExactly`, `weightsHalveOverAHalfLifeAndOldHabitsFade`, `unclearEvidenceFallsBackToRules`, `forgetAndResetAreFinal`).
- **Explicit rules win; never destructive** — done: `learnedFilings` skips ruled tabs, live folders, pinned and arranged tabs; nothing closes or creates folders (`learning.py` ruleWins, `learning.test.mjs`).
- **Private windows excluded** — done: LimaLearning drops every record and query from private windows; LimaParent refuses `learning.*` in them (`learning.py` privateNothing).
- **Opt-in, Settings → Privacy** — done: "Learn from how I organize" (off), one-sentence explanation, "What Lima has learned" with Forget, Recently with Undo, Reset…; ⌘K setting entry; encrypted in the store (`learning/model`); MCP and Shortcuts refused (`learningIsOptInSurvivesRestartsAndOnlyLimaReachesIt`).
- **Wording** — done: "No generative AI, cloud models or agents; optional on-device learning" in PRODUCT.md, README, help, Privacy Policy, AI Usage, EULA, Terms, docs/PRIVACY.md.
- **Read-only snapshot for the website** — done: `learning.snapshot`, shape documented in `docs/architecture/learning.md`.

### Architecture proposals: hybrid search
- **BM25 + embeddings + reciprocal rank fusion** — done: FTS5 BM25, trigram fallbacks and meaning (centred NaturalLanguage word + sentence embeddings) fused by RRF in `SearchIndex.query`; a word match never ranks below a meaning-only match (`meaningFindsNotesWordsMissAndNeverOutranksAWordMatch`). History: pages whose titles use words near yours join below direct matches ("Similar meaning").
- **FTS5 evaluation** — verified: the store allows FTS5 (SQLite 3.43 on macOS 14); the index stays in memory, built from decrypted records, so nothing plaintext is written.
- **Trigram and prefix indexes** — verified: `prefix = '2 3'` and the `grams` trigram table (existing tests `wordsInsideWordsAndOneSlipStillFindNotes`).
- **First results under 50 ms** — verified: `hybridSearchStaysUnderFiftyMilliseconds` (1,000 notes, median under 50 ms in a debug build); perf_budgets on the packaged build: `searchFirstResultsMs` 0.34 (budget 50), `searchOpenMs` 11.35.
- **Idle memory under 25 MB extra** — verified: loading both NaturalLanguage models adds ≈ 4 MB footprint (mapped model files); they're released with every vector 45 s after the last search. perf_budgets: `idleRuntimeFootprintMB` 16.2 (budget 25) after the search bench, idle runtime CPU 0.0%.
- **Needs a person** — nothing for learning itself; how good "by meaning" feels on a real Notebook is worth a look (Apple's sentence model is coarse, so meaning only adds results below word matches).
Nothing remaining: the visual formula builder, `[[` disambiguation by folder and inline PDF previews were done in round 5, and notes, Search, ⌘K and MCP now share one calculator (`calculator.sys.mjs`, run by the runtime in JavaScriptCore).


## Stream: Notebook and reading leftovers, architecture proposals (round 5)

### Notebook
- Inline PDF preview — **done**: a PDF attachment shows its pages in Gecko's pdf.js in a frame, loaded as it scrolls into view, with Download; the note is unchanged (`notebook_round5.py`, screenshot looked at).
- `[[` suggestions with duplicate titles — **done**: titles several notes share show their folder and link as `[[Folder/Title]]`; clicking, "missing" marking, backlinks, broken links and the graph all resolve it (`note-links.test.mjs`, `NoteRelationsTests`, `notebook_round5.py`).
- Visual formula builder for table formulas — **done**: ƒx in the table toolbar (`notebook_round5.py`).
- Reactive calculation graph — **done**: `ui/calc-graph.sys.mjs`; tables keep a graph per table so an edit recalculates only dependants (1,000-row table: one edit touches 3 cells, ~3 ms); loops say `Circular: A2 → B2 → A2` (`calc-graph.test.mjs`, `calc-bench.mjs`, fuzzed against full recalculation in `property.test.mjs`).

### Reading
- Copy as Markdown strips tracking — **done**: the ⇧⌘C card, ⌘K Copy as Markdown Link and folder Copy Links (Markdown and HTML) use the shared `TRACKING_PARAMS` (`send-to.test.mjs`, `folder-links.test.mjs`).
- Empty Reading List "Open" hint — **done**: with a web page open, the empty list's row is "Read “…” Later" and Return saves it; otherwise the row is informational and the footer offers no ↩.
- Scroll Together persists across restarts — **done**: remembered by split id (Zen keeps split ids; pinned tabs lose session values), restored as Zen rebuilds splits (`scroll_together_restart.py`, two restarts).
- Temporary groups vs folders — **verified** with measurements, see §3 above (`group_folder_contrast.py`).

### Storage
- Content-addressed attachments — **done**: identical files stored once under a keyed HMAC-SHA256 address; a migration moves old per-id files one at a time and survives being cut short at every step (`AttachmentsAndBackupsTests`).
- Incremental backups — **done**: daily snapshots hold only changed records and new attachment files (full every seventh; bases kept while needed); restore rebuilds and checks a full store; `storage.verifySnapshot` rebuilds an incremental one and checks it (`AttachmentsAndBackupsTests`, `DataControlsTests`, a randomized history in `SnapshotPropertyTests`).

### Interface
- Virtualized long lists — **done/verified**: Rewind was already virtual (only on-screen rows exist); History is Rewind plus Firefox's Library; the Notebook list now skips layout for off-screen rows (`content-visibility`) and a note saved elsewhere updates only its row (2,000 notes reopen in ~0.27 s; `notebook_round5.py`).
- Event-driven, thermal-aware scheduling — **done**: audited every interval timer. Clipboard history now reads only the change counter while nothing changed and slows from 0.7 s to 1.5–5 s when you're away, in Low Power Mode or when the Mac is hot; the hotkey helper learns its parent exited from the kernel instead of a 2 s timer. Others were already gated (Google polling only while connected, unload sweep only when set, wake poll ends after 30 min, Today/automations timers only while their page is open).

### Organization transactions
- **done**: every Cleanup change goes through a logged step (`run.log`); the run is recorded even if a step throws, so Undo is exact; Move to Folder is all-or-nothing and rolls back on failure. `cleanup_actions.py` injects a failure mid-apply for both.

### Quality gates
- Fuzz/property tests — **done**: `property.test.mjs` (note format round trips, Folder Rules, calculator vs arithmetic, table recalculation vs scratch, link cleaner) and Swift (`CalculatorPropertyTests`, `SnapshotPropertyTests`, `[[link]]` parsing). They found two note-format bugs, fixed: an indented `#` line turned into a heading on the next save, and an empty list item with empty children flip-flopped.
- Dependency inventory — **done**: `docs/architecture/dependencies.md`.
- Found while testing 2,000 notes: an open note, graph or Today reloaded the whole note list for every note that changed, and a burst (an app filling the Notebook) overflowed the runtime connection; they now reload once per burst — **done**.
- Performance regression gates — **done**: CI runs `tab-cleanup-bench.mjs` (500 tabs < 20 ms) and `calc-bench.mjs` headlessly; `browser-repack.yml` runs `perf_budgets.py` on the dev build; `release.yml` already gated releases on it.

## Stream: MCP and Settings (round 6, requests 2026-12-04)

### MCP: on or off (decision change)
- One switch, "Let AI apps use Lima", off by default — **done**: `mcp.external`; any app connects while it's on, nothing asks (`oneSwitchLetsEveryAppInWithoutAsking`, `mcp_access.py`).
- One disclaimer when turning it on, one button Turn On — **done**: `disclaimerSheet` lists what any app can do and none can ever do; Cancel leaves it off; "What apps can do" reopens it with Done; acceptance time recorded (`mcp_access.py` drives it in Settings).
- Then simply available, no per-app prompts — **done**: `MCPApprovals`, `mcp.permission.*` and `LimaMCPApprovals` removed; `MCPCall.require` only checks blocks and limits.
- One-click Install for Claude Desktop, Claude Code, Codex, OpenCode and Cursor, and "Copy setup for another app" — **done**: one click previews and installs what it previewed (backup kept, "What Lima added"); apps not on this Mac are greyed out (`mcp_server.py` scratch home, `mcp_access.py`).
- Any app installed anywhere can connect while on — **done** (signed, `node`-run and raw-socket callers all work; `anyProgramWorksAndAdvancedShowsWhoSignedIt`).
- Safety without blocking: hard denials stay — **verified** (`hardDenialsCannotBeGrantedBySheetSettingOrAutomation`, `noToolCanChangeTheBrowser`, `removedToolsAreRefusedCleanly`); MCP pauses while locked — **verified** (`connectedAppsWaitWhileLimaIsLocked`); every call logged with Undo — **verified** (`appCallsAreLoggedForThirtyDaysWithUndo`); disconnect or block from its row — **done** (`mcp.access.disconnect`, `setEnabled`; `blockingEndsAnAppsSessionsAndDisconnectForgetsIt`); switch off ends every session at once — **done** (`turningTheSwitchOffEndsEverySessionAtOnce`, `mcp_access.py`).
- Migration — **done**: if the switch was on, or never set while an app was signed off or held a grant, it starts on with the disclaimer accepted; a switch turned off stays off; a preset narrower than everything becomes the app's limit; grants deleted (`earlierSignOffsTurnTheSwitchOnAndKeepPresetsAsLimits`, `aSwitchYouTurnedOffStaysOffAfterTheMove`).
- Three-part Integrations page with Advanced below — **done**: the switch with its line and link; Connected apps (mark, name, "Last used 2 min ago", Disconnect; a click expands the last 10 actions with Block); Activity by day with chips (app, Read, Created, Edited) and Undo; Advanced holds presets and per-app limits, who signed the program, and older MCP servers. Privacy & Security says whether AI apps are on, with a link (`mcp_access.py`, `mcp_presets_live.py`).
- Expanding a row, filtering and connecting a new app animate — **done** (`settings_motion.py`).
- Docs — **done**: `mcp-server.md`, `bridge-v1.md`, help (`connect-an-ai-app`, `privacy`), the privacy policy and `docs/PRIVACY.md`, PRODUCT.md, the validation checklist and the to-do decision line.

### Animations in Settings
- Group switch slides a few pixels and crossfades (180 ms) — **done**; Advanced sections and expandable rows open and close with height (180 ms) — **done**; switches slide (160 ms, every switch including plain toggles) — **done**; a saved setting shows a small lime check that fades — **done**; new rows slide in, removed rows collapse — **done** (`settings-motion.js` `reconcile`); jumping from Lima Search scrolls and pulses once in lime — **done** (`&setting=` from LimaSearchPanel's Open in Settings). Under Reduce Motion nothing travels or resizes and the pulse is a still tint — **done**. All checked in `settings_motion.py`.

### Visuals 2.1: What Lima has learned
- **done**: Settings → Privacy shows the switch, four promises (only on this Mac, only what you do on purpose, your rules win, never private windows), a count, every habit in plain words with its evidence ("From 2 things you did · fairly sure") and Forget, the actions it learned from with Undo on each, and Reset; drawn only from `learning.snapshot` (`mcp-activity.test.mjs`, `settings_motion.py`).

### Settings with a left rail and live previews
- **done**: an icon per group in the rail; animated group transitions; Appearance opens with a small Lima window (sticky while you scroll) that previews theme, sidebar width, tab size, domains, folder guides and close buttons as you change them (`settings_motion.py`).

## Stream: Fix first and safety (round 6: freeze, location, Google, Censor Mode locked, Forget on close)

### Freeze
- Hang watchdog — **done**: while a window is connected the runtime pings the browser every 2 s (`HangWatchdog.swift`; no timer without a window; sleep doesn't count). After 10 s without an answer it saves a report in ~/Library/Logs/Lima/Hangs, listed in Settings → Help → Freezes (Show, Copy, Delete), never uploaded: versions, Mac model, the browser's CPU, memory and threads during the freeze, window reconnects in the last 10 minutes (a restart loop shows here), and the last 30 command and request names. When the main thread is free again the browser adds the Lima work that was running with its JS stack, how late the ping arrived, and, with "Sample the main thread during freezes" on, the JS frames Gecko's profiler saw (`LimaHangWatch.sys.mjs`). Problem reports include the latest two. `hang_watchdog.py` freezes the main thread for 13 s and checks the report (it named the command, its stack, 104 % CPU and the sampled frame); `HangWatchdogTests`.
- The frozen Mac's details and spindump — **needs a person** (Liam): Lima version, macOS version, Mac model, and `sudo spindump Lima 10 -file ~/Desktop/lima-hang.txt` while it's frozen, plus the Freezes report from that Mac once it runs 6.1 with this change. In the spindump, look at:
  1. The **main thread of the `lima`/`zen` process** (Thread 0, "com.apple.main-thread"). If its top frames are `js::RunScript`/`js::Interpret` with high sample counts, a chrome script is looping: the Freezes report's running work and sampled frames name it. If it sits in `mach_msg`/`__psynch_cvwait`/`semaphore_wait`, it's waiting: look a few frames down for `SyncRunnable`, `nsThread::ProcessNextEvent` nested in a sync IPC (`SendSync…`), `-[NSApplication …]` modal loops, `LocalAuthentication`/`SecItem` (a Keychain or Touch ID prompt hidden behind a window), or `CLLocationManager`/`TCC` (a permission request).
  2. **lima-host** processes: how many there are and their start times. More than one runtime, or a relay and helper restarting (pids changing between the two spindump samples), is the 6.0 → 6.1 restart loop (8f4c49d); the report's "windowsConnectedLast10Minutes" above 2 says the same.
  3. **WindowServer / CPU**: whether the whole Mac was starved (other processes also blocked) rather than Lima alone, and memory pressure (`Memory pressure` and swap lines at the top).
  4. **Content processes** (`plugin-container`/`Lima Web Content`) with a thread at 100 %: a page, not Lima's chrome, and Gecko's slow-script handling applies.
- 6.0 → 6.1 update test, nothing restarts in a loop — **done**: `test_previous_update.sh <candidate> --previous 6.0.2` downloads the released 6.0.2 from GitHub (SHA256SUMS checked), updates it to the candidate with the real `UpdateApplier`, launches it, and for 30 s records every process started from the updated app (browser, runtime, relay, helper); each may start at most twice. Run against the released 6.0.2 and this build: see the round-6 report.

### Location
- Entitlement on both binaries, build fails without it — **done**: `com.apple.security.personal-information.location` in `MEDIA_ENTITLEMENTS` (launcher and engine); `lima_codesign.py verify` (every repack and release) fails without it and checks `NSLocationUsageDescription` and `NSLocationWhenInUseUsageDescription`; localized overrides are stripped like the camera's.
- Core Location — **verified**: Firefox 160/161 defaults `geo.provider.use_corelocation` to true on macOS, and its network fallback needs a Google API key Zen builds don't have; Lima pins it in `lima.cfg`. `location_access.py` checks the pref and the signatures.
- Site panel — **done/verified**: Zen's panel lists Location once a site has it (`geo:allow` in `location_access.py`, which gives an allowed site a position from Gecko's test provider).
- "macOS is blocking Lima's location" bar — **done**: allowing a site while macOS has Location off for Lima (Gecko's "syssetting" prompt) shows the bar with Open System Settings; coming back offers Try Again (Lima can't read macOS's location setting without asking macOS).
- `hardware_session.py` — **done**: a Location group (the page's Test Location button, denied-then-allowed, Today). **Needs a person**: macOS's real prompt and a real position on a signed build.
- Today falls back to a city typed once — **verified**: "Choose a City…" is beside Use My Location and the city is kept.

### Google through gws
- Licence — **checked**: Apache-2.0, so Lima bundles it: `bundle_gws.sh` puts the pinned 0.22.5 (both archs, SHA-256 from `lima.lock.json`) into Contents/Resources/gws as one universal binary with its LICENSE; it's signed with the app. Credited in Licenses, THIRD_PARTY_NOTICES and dependencies.md.
- Managed install or update — **done**: a build without it downloads the same pinned release once, checks the SHA-256 and keeps it in Lima's data folder, with a progress bar in the sheet; older managed versions are removed.
- Sign-in sheet — **done**: Settings → Integrations → Google → Sign in with Google: "Getting Google's sign-in tool…" (progress), "Waiting for Google…" while Google's page is open in a Lima tab, then a check mark and the account; Cancel and Try Again; the tab closes (`google_gws.py`, screenshots).
- Fixed read-only commands and Sign Out — **done**: only `auth status/login/logout` and four read-only commands with parameters Lima builds; message ids are validated; Sign Out runs `gws auth logout` (`GoogleCLITests`, `google_gws.py` checks every call gws received). No account was used: tests use a stand-in gws and isolated config.
- OAuth under Advanced — **done**: your own client and its sign-in moved under Advanced; tab reading stays the fallback (`google_signin.py` updated).
- **Can't be fully secret-free yet**: `gws auth login` itself needs an OAuth client (it prints "No OAuth client configured" otherwise; `gws auth setup` needs gcloud). On Liam's Mac gws already has one, so Sign in with Google needs nothing more; on a fresh Mac the sheet says so and points to Advanced. Smallest change that removes it: Liam registers one Desktop OAuth client for Lima and Lima passes it to gws (`GOOGLE_WORKSPACE_CLI_CLIENT_ID`/`_SECRET` in the runtime's environment for `gws auth login`); for people outside Liam's test users, gmail.readonly is a restricted scope, so Google's verification (and its security assessment) is still needed.

### Censor Mode locked
- Unlock to turn off — **done**: the shortcut, ⌘K, the sidebar menu, the indicator and the new Settings switch all go through one guarded path; turning on never asks. PIN check uses `security.lock.check` (counts wrong tries, never unlocks App Lock); Touch ID or the Mac's password through macOS's own prompt (`censor_locked.py`).
- Remembers the method — **done**: `lima.censor.unlockMethod` holds only "pin", "touchid" or "password"; Touch ID last → its prompt first; PIN → the PIN field first with "Use Touch ID" (`firstCheck`, `censor.test.mjs`).
- No PIN yet — **done**: the first time it's turned on, a sheet offers Set a PIN… (a PIN that doesn't lock Lima when it opens: `lockOnOpen: false`) or Use Touch ID, or Not Now (the Mac's password).
- Survives a restart — **done**: `lima.censor.on`, shared with pages before the session restores; a relaunched Lima opens censored and still asks.
- Every way off guarded, wrong-PIN waits — **done**; MCP has no tool that changes it (checked). **Needs a person**: the Touch ID and Mac-password prompts.

### Suggested additions → Functions
- Forget on close, per site — **done**: "Forget when closed" in the site panel (and ⌘K "Forget This Site When Closed"); when a chosen site's last tab closes in any window, Lima clears its cookies, site data, caches and history (`Services.clearData`), Browsing Rewind keeps none of its pages, and a toast says so (`forget_on_close.py`, `forget-on-close.test.mjs`).
## Features, Today and the Notebook (round 6, December 4 requests)

- **Music notes that respond and fly free**: done. Notes rise from the source icon into a window-level layer clipped to the sidebar (up to ~120 px, never over the page); LimaAudioPulseChild detects beats at 25 ms and sends each at once, LimaMusicNotes emits on the next `requestAnimationFrame`, sized by strength; pausing fades notes at once; unreadable audio (DRM, cross-origin) follows the tempo and the popover says "Following the tempo"; a click pops a note with a burst; Reduce Motion keeps one still note. `music_notes.py`, `music-pulse.test.mjs`. Needs a person: Spotify/Apple Music on the web with real DRM (the test uses a cross-origin song, which reads as silence the same way).
- **Recipes announce themselves**: done. A "Recipe" chip in the address field, one lime pulse, at most once per site a day, never over the page; Save to Notebook, Cooking View (saves and starts Cook along), Print. `round6_features.py`, `recipe.test.mjs`.
- **Recipe timeline on one line**: done. Steps in order, each sized to its time (long waits weighted down), hands-off hatched, the current step lime; wraps only when the steps don't fit. `recipe.test.mjs`, `recipe_import.py`.
- **Better note sharing**: done. Share… opens one sheet: Link (live preview; small JPEG images carried while the link stays under 60,000 characters; the site viewer shows them), PDF, Markdown and HTML with images, macOS Share (Gecko's `nsIMacSharingService` picker with a PDF), rich-text Copy; plain words on what's left out; locked notes blocked. `note-share.test.mjs`, `round6_features.py`. Needs a person: choosing AirDrop/Messages/Mail in the system picker.
- **Today: What Lima learned**: done. The card reads `learning.snapshot` (new `learnedAt`/`confirmedAt` per habit and `associations` per action), lists what was learned or confirmed since yesterday with Forget and Undo, leads with "Filed N tabs the way you do" (counted as Cleanup files by learning), and draws the living network (inputs, habit kinds, targets; links thicken with confirmations; new nodes grow in with a lime pulse; animates for a few seconds, then rests; Reduce Motion still). Off: says so, with one switch. Swift `theSnapshotSaysWhenEachHabitWasLearned…`, `learning.test.mjs`, `round6_features.py`.
- **Scan Text gets a shortcut**: verified and finished. ⇧⌘2 from any app already existed (Settings → Shortcuts); Lima Search now shows the chosen shortcut beside the command. `commands.test.mjs`, `round6_features.py`. Needs a person: pressing ⇧⌘2 in another app (global hot keys and Screen Recording can't be driven headless).
- **A better Scan Text pop-up**: done. A floating card where you let go of the drag (the runtime records the pointer when the capture ends), Copy / Search / Save to Notebook / Translate (on-device `about:translations`) and More…; closes on any action or after 10 s; a lime time line that stops under the pointer. Toasts follow the same rule (10 s, close on action, the same line). `window-geometry.test.mjs`, `round6_features.py`.
- **2.3 Today**: done. A first-of-the-day moment (the horizon draws, the weather rises, the greeting settles; once a day), a glance line from real data ("2 meetings, the next at 12:00 PM · 12 unread"), and the learned card. Screenshots in light and dark.
- **2.5 Notebook graph**: done. One map for `view=graph` and `view=graph&note=`: choose a note to stand on it, its links and backlinks come forward with arrows, notes related by meaning (the language models' suggestions) are dashed, the accent marks only that note, a card lists them with Open; moving between notes is a view transition. `notebook.test.mjs`, `notebook_round4.py`, `round6_features.py`.
- **2.6 AI research board templates**: done. `canvas_create` takes `template` (explore, compare, decide, review, plan) that names a board's four columns; `canvas_read` returns `template` and `lanes`; boards draw the column headings and you can change the layout from the board's toolbar. Swift `aBoardFromATemplateNamesItsColumnsWhoeverBuildsIt`, `notebook.test.mjs`.
- **2.8 Snoozed and saved sessions in Rewind**: done. A "Coming back" shelf above the timeline: snoozed tabs by when they wake (a lime dot within the hour, Open Now) and saved sessions (jump to them). `rewind-timeline.test.mjs`, `round6_features.py`, `rewind_sessions.py`.
- **1.8 View Transitions**: done where Gecko has `document.startViewTransition` (Firefox 160 does): Notebook list switches, Rewind filters and days, Settings groups and the graph's focus crossfade with a few pixels of travel; Reduce Motion and a hidden page skip them. Notebook list → note opens another tab (another document), so it can't be a same-document transition; cross-document transitions would need `@view-transition` support in Gecko.
## Stream: Infrastructure (round 6; requests 1.1, 1.5, 1.6, 1.9 and visual 2.9)

- **1.5 Evaluation harness** — **done**. `node browser/tests/learning-eval.mjs` scores Cleanup grouping (pairwise F1 over 6 synthetic sessions, 93 tabs; with and without the Mac's model, from scores `TabSimilarityTests` records) and Lima Search (nDCG@8 over 28 graded queries); `EvaluationTests.swift` scores hybrid note search by kind (words, inside words, typos, meaning, unrelated), learned placements (precision, coverage, false filings) and the model's AUC. Floors in `browser/tests/eval/baseline.json`; CI's `lint` job runs the Node half, `native` the Swift half (now also when `browser/tests/eval/` changes). Tuned where clearly better: meaning floor 0.3 → 0.25 (meaning-only nDCG 0.315 → 0.532, nothing for unrelated queries) and words-only Cleanup thresholds (F1 58.9% → 79.3%; model path unchanged). Details in `learning.md`.
- **1.6 Encrypted Notebook sync** — **done** (two real Macs **need a person**). Yjs + y-prosemirror under the editor's state layer (`note-crdt.sys.mjs`, `crdtLog` in `note-editor.js`), a sealed per-note journal with pending edits (`notes.crdt.*`), crash recovery (Keep Them / Discard), crossing saves merge instead of "Save a copy", and sync through a file per Mac in iCloud Drive sealed with a 26-character code (ChaChaPoly, HKDF), off by default in Settings → Data, plus Export/Import Notebook. Works under Developer ID without entitlements; CloudKit's exact requirements (Developer ID provisioning profile with iCloud, three entitlements) are in `notebook-sync.md`. Note format and every Notebook test unchanged. `notebook_sync.py` runs two Macs through one stand-in folder.
- **1.1 Mac runner** — **done, waiting for the Mac mini**: `.github/workflows/hardware.yml` (`runs-on: [self-hosted, macOS, lima-hardware]`, after each Release and on demand), `tcc-reset.sh`, `prepare-mac.sh`, `hardware_session.py --unattended`, setup guide `docs/architecture/hardware-runner.md`. Camera/microphone/Touch ID prompts stay **needs a person** (macOS ignores synthetic clicks on privacy prompts).
- **1.9 Real-Mac visual and accessibility regression** — **done, waiting for the Mac mini**: `hardware_auto.py` with `lima-ax.swift`: the sidebar's AX tree vs a golden, VoiceOver stepping through rows, native tab menus screenshotted in light and dark vs goldens, focus never taken for 60 s, ⌘Space. The goldens are saved on the mini's first run.
- **2.9 Design System reference** — **done**: `about:lima?page=design` (⌘K "Design System"): every `theme.css` token with its live value, 103 icons with a filter, the toast, the seven named motions with demos, the components; light and dark (`design_system.py`). Written version `docs/architecture/design-system.md`.
## Stream: sidebar, tabs and motion (round 6, requests 2026-12-04)
- A calmer Tabs header — **done**: one 24 px Cleanup button (broom, hairline, arrow), "Tabs" / count / Clear All in 11 px semibold muted ink, broom 14 px, hover is the standard fill and full ink only, a temporary-tab count pill, 28 px tall with 8 px gaps, "Tabs" on the favicons' edge and Clear All on the close buttons' (14 px from the right edge), the arrow's menu (Review Cleanup, Group Tabs, Archive Inactive Tabs, Cleanup Settings, and Undo when there is one). `tabs_sidebar.py` measures it.
- New group flash — **done**: a group made by Cleanup or Group Tabs (or Group Selected Tabs) flashes twice over 900 ms after the gather; still tint for 1.5 s under Reduce Motion. The rule-match flash is the same component.
- Shift-click opens Glance — **verified + setting**: Zen 1.25's key is already ⇧; Lima pins it (`lima.glance.shiftClick`, Browsing → Advanced, off = Firefox's new window), ⌘-click stays a background tab, ⌥-click stays Zen's split. Recorded in browser-overrides.md.
- Glance that grows from the link — **verified**: Zen measures the link on mousedown and closes back to it; `tabs_sidebar.py` checks the Glance's origin is the Shift-clicked link.
- 1.2 Speculative loading — **done**: pre-connect (no request, no cookies) after 120 ms on a link and for the highlighted Lima Search result, once per site in 10 s, eight at a time, off with Firefox's own switch. Back-forward cache: `tabs_sidebar.py` checks Back is served from it with all Lima page actors loaded. A miss audit across real sites needs the network (**needs a person**: run `about:cache`/bfcache logging on a few heavy sites).
- 1.3 Content-aware duplicates — **done**: rel=canonical and og:url (same site only, so a page can't make Cleanup close another site's tab) and a 64-bit SimHash of the article text with a title check, read on demand when Cleanup runs or Review opens. Node tests cover both.
- 1.4 Energy-aware tabs — **done**: `ChromeUtils.requestProcInfo` read on demand (two readings 300 ms apart), while saving power the heaviest background tabs unload first and after half the wait, never calls or playing media; energy in the tab preview. Background throttling stays Firefox's own.
- 1.7 Instant first paint on restore — **done**: the sidebar's rows from the last quit show before Zen restores, then crossfade to the real rows; `startup_bench.py` reports `firstRowsMs` and fails if the kept rows don't show.
- 2.4 Tab hover previews — **done**: one small line under the title with last visited, energy and "Back from snooze"; unloaded tabs keep Lima's cached picture.
- One signal light — **done**: `ui/signal.sys.mjs` (pages) and `LimaSignal` (sidebar rows), flash / glow / check, documented in DESIGN.md for the other streams.
- One set of tab-row states — **done**: call, playing, loading, snoozed, learned, unloaded; one 12 px badge at most; the close button takes its place on hover.
- Folder colour strips — **done**: Appearance → Advanced, off by default; uses the folder's own colour.
- Trackpad feedback — **done, needs a person** to feel it: `system.haptic` (NSHapticFeedbackManager) on a snap into a folder, a group forming and a split view; can't be felt headless.
- Find in the sidebar — **done**: type with the sidebar focused, rows fade in place, ↑↓, Return, ⌘A, Esc; ⌘K Find in Sidebar.
- A recent-tabs switcher — **done**: hold ⌃Tab for the last eight tabs as pictures; a quick ⌃Tab stays Zen's (the parity test still passes).
- Low-power awareness — **done, needs a person** to unplug a MacBook: `system.power` (IOKit, Low Power Mode) on window activation; unload sooner, pause Rewind pictures and music notes, one toast. The browser side is tested with a simulated state.
- Learned folder suggestions on new tabs — **done**: a "Move to …?" chip once a new tab loads, only when learning is on and confident, once per site a day; nothing moves unless you click Move (with Undo).
## Stream: One search surface (round 6, requests-2026-12-04)

### One search surface (Decision change)
- ⌘T, ⌘K, ⌘L and ⌘Space open the same panel — **done**: `LimaSearchPanel` has one path; ⌘K toggles it (`LimaShortcuts`), ⌘T and Zen's New Tab (`handleNewTab`) and ⌘L (`openLocation`, a click on the address itself) open it by default; ⌘L starts with the address selected and opens in this tab, the others in a new tab. "Use Zen's address field for ⌘T and ⌘L" (Browsing → Advanced) restores Zen's flow. `browser_parity.py` checks both flows; `command_palette.py`, `search_reading.py`, `settings_controls.py`, `browser_checks.py`.
- One ranked list — **done**: commands, settings and site settings rank with tabs, history and notes (`rankCommands` score as relevance in `rankLocal`); a command you name leads ahead of the web (`leadingCommand`: "clear all" → Clear All Tabs). `commands.test.mjs`, `command_palette.py`.
- Empty panel — **done**: recent destinations and pinned/recent commands together, at most eight, with "For the selection" first when text is selected (`emptyRows`).
- `>` narrows to commands, `@` scopes stay — **done**; commands with inputs keep their inline form — **verified** (`command_palette.py`).
- Clean-up — **done**: the separate ⌘K mode (`toggleCommands`, `startPalette`, `paletteQuery`, the `commands: true` bridge option), the dead about:lima palette (`components.js` `openPalette`) and the unused panel styles (old AI answer, context hint) removed; `command_palette.py` rewritten for the merged panel without dropping a check; help, What's New's 6.1 guide, Settings' shortcut list and the walkthrough describe one place.
- `search-bench.mjs` within budget — **verified**: now ranks 250 commands with every keystroke; p95 33 ms against 75 ms.
- Tutorial on demand — **done**: Settings → About Lima → Help → Show the Welcome Tour; "tutorial", "tour", "onboarding", "welcome", "help" put it first (`leadsFor`).

### Coach-mark tutorial
- Coach marks on the real controls — **done** (`LimaTour`, `ui/tour.sys.mjs`): Lima Search (Try It opens it to type one thing, then the tour carries on), the sidebar (Essentials, pinned tabs, folders), the broom and Clear All with Undo, Save to Notebook (⌥⌘S), then "Find this tour again by searching tutorial."
- Dim, Next/Back/Skip, a short glide that doesn't travel under Reduce Motion, hidden controls shown another way or skipped, never changes settings — **done**: `welcome_tour.py` (positions, glide, Reduce Motion, skipped step, no pref changed), `tour.test.mjs`.
- Runs after Import (Start Browsing is on the Import step; the Start page is gone), from Settings and from Lima Search — **done**: `bookmark_import.py`, `welcome_tour.py`.

### Visuals 2.7 and suggested additions
- 2.7 Why a result matched — **done**: the runtime marks results found only by meaning (`SearchMatch`, `HybridSearchTests`); the row says "by meaning" quietly; your words are marked in a place's name.
- Richer Lima Search rows — **done**: a type badge when a favicon stands in, keycaps, answer cards, an open tab's picture while highlighted (Firefox's tab-preview capture, or the picture Lima kept for an unloaded tab; never in private windows).
- Result actions — **done**: ⌘↩ Glance, ⇧↩ split view, ⌥↩ new tab, named in the footer and in → (`command_palette.py`).
- Undo history — **done**: `LimaUndoHistory` (every toast with Undo, tabs and windows you close, last 20, in memory) plus connected apps' note and canvas changes (`mcp.access.activity`); "undo" leads to Undo History, `@undo` (`command_palette.py`).
- ⌘Z for browser actions (asked by the user) — **done**: with nothing typeable focused, ⌘Z undoes the newest entry of the same stack (a closed tab back in its folder with its history, Clear All, Cleanup, a move, a closed window) with a toast and Redo; ⌘⇧Z closes a reopened tab again; a focused field in a page or in Lima keeps its own undo (the page is asked through `LimaPastePlain`; unknown counts as editable); ⇧⌘T unchanged; recorded in `browser-overrides.md`; `undo_shortcut.py`. Plain drag-and-drop moves aren't recorded (only moves Lima makes, which have Undo).
- Coach marks instead of tour pages — **done** (above).
- Translate in Lima Search and the site panel — **done**: Translate This Page / Show Original Page with Firefox's on-device translation (`LimaTranslate`), and "Translate from French" in the site panel (separate commit); Firefox's own automatic offer stays on. **Needs a person**: an actual translation (Firefox downloads the language model from Mozilla the first time; the headless tests have no network), and Firefox's automatic offer appearing on a real foreign-language page.
## Stream: documents, ad blocking and browsing extras (round 6; requests-2026-12-04 "Open more kinds of documents", "Built-in ad blocking", suggested "One document-viewer bar", "Save for offline", "Focus sessions")

### Open more kinds of documents
- One viewer bar — **done**: every kind opens in `about:lima?view=document` under one 40 px bar (name and size, Open in [the app macOS uses], Save…, Save to Notebook, plus Source for Markdown, Copy for code, chapters for EPUB). PDFs show Firefox's viewer under the same bar; Read Later's offline copies use it too.
- Word, RTF, OpenDocument text — **done**: `textutil` to HTML on the Mac, pictures inlined, shown read-only in a frame with no scripts, in the system font. **Pages** isn't something textutil reads, so it goes through Quick Look with the slides.
- Excel, CSV — **done**: XLSX parsed in the browser (shared and inline strings, sheet tabs), CSV/TSV with quoted fields; click a column to sort (numbers as numbers, blanks last). **Numbers** goes through Quick Look (Lima can't read its format itself), so it shows macOS's preview rather than a sortable table.
- PowerPoint, Keynote, Pages, Numbers — **done / needs a person**: `qlmanage -p` (Quick Look's own HTML or PDF preview), then the picture iWork files carry, then Quick Look's thumbnail; every step is time-limited. This Mac has no Office or iWork files to test with and the sandbox here blocks Quick Look thumbnails, so opening a real .pptx/.key/.pages/.numbers needs a person.
- Markdown (with Source), EPUB (chapters, Previous/Next, progress, remembered place), HEIC and camera formats (ImageIO via `sips`, scaled only above 4096 px), code (highlighting, line numbers, Copy), ZIP (files with Open and Save…), anything else ("Lima can't show this kind of file", Open in …) — **done**, each checked in `documents.py` with real files.
- Everything rendered on the Mac — **done**: textutil, qlmanage, sips and Gecko's zip reader only; temporary folders deleted at once.
- Downloads, drag-in, Finder use the same viewers — **done**: `gBrowser.addTab` and the `<browser>` load methods route file: addresses (before the first window shows, so a launch from Finder is caught); the Downloads panel opens viewable files in the viewer. `documents.py` opens by address, drop (`openTrustedLinkIn`), Finder (`browserDOMWindow.openURI` from outside) and Downloads. Not covered: a link clicked inside a `file://` folder listing (a content navigation) still downloads.
- File types registered for Open With — **done**: `browser/scripts/document_types.py` adds ten Viewer / Alternate entries (UTIs plus extensions) in the repack; `documents.py` checks the packaged Info.plist. Whether Finder lists Lima after installing a signed build **needs a person** (LaunchServices registration).

### Built-in ad blocking (uBlock Origin)
- Shipped unmodified, pinned — **done**: `uBlock0_1.77.4.firefox.signed.xpi` (Mozilla-signed) pinned by version and SHA-256 in `browser/lima.lock.json`, downloaded and checked by the repack, installed from `Contents/Resources/lima-addons/` into the profile (updated when Lima ships a newer one), private windows included. Credited with a source link in `site/legal/licenses.md` and `THIRD_PARTY_NOTICES.md`.
- Lima's controls — **done**: Settings → Privacy & Security → Ad blocking (switch on by default, four list groups, allow list); the site panel's "Ads blocked: N" with a per-site switch (joins the allow list, reloads the page); ⌘K Allow Ads on This Site / Block Ads on This Site / Ad Blocking Settings. Lima drives uBO only through its documented admin settings (managed storage) plus a reload; its dashboard, cloud storage and "Block element" menu item are off, and its toolbar button moves to the extensions panel.
- Lists update only on Lima's signed channel — **done, enforced**: uBO's `autoUpdate` is off, and an `http-on-modify-request` observer cancels every network request whose principal is uBO's, so it falls back to the lists inside the add-on. `ad_blocking.py` forces uBO's updater back on and proves its fetches are refused and none reach the network. New lists arrive by bumping the pinned uBO in a Lima release.
- Calls, sign-in and payment keep working — **done**: `adblock_pages.py` serves 18 real provider hosts on loopback (Google/Apple/Microsoft/GitHub sign-in, captchas, Stripe, PayPal, Google Pay, Apple Pay, Braintree, Klarna, Adyen, Meet, Zoom, Teams, Slack, Discord, Whereby, Webex) and every script and frame must load with uBO's real lists; `browser_parity.py` checks sign-in and payment, `call_protection.py` the call services and a live call surviving uBO restarting.
- Privacy policy — **done**: `site/legal/privacy.md`, `docs/PRIVACY.md`, help.
- On a slow Mac a new profile's first start also builds uBO's lists (a second or two of CPU in the extension process); the install waits for the first idle moment after the window shows.

### Suggested additions
- One document-viewer bar — **done** (above).
- Save for offline — **done**: Read Later keeps the article (Reader view's parse) with up to 40 pictures from the page's cache in `lima-offline/` in the profile; offline, the Reading List opens it (`about:lima?view=offline`), "→ Read Saved Copy" any time; Mark as Read, Undo and clearing history delete it. `reading_focus.py`.
- Focus sessions — **done**: ⌘K Focus for 45 Minutes / Focus… / Add 15 Minutes / End; compact mode on, chosen sites held back (Blocked page with when they open again and End Focus Session), site notifications paused, lime ring in the sidebar counting down (click for Add 15 Minutes / End); survives a restart, tidied if it ended while Lima was closed. "Holds notifications" is a pause: Gecko can't keep a site's notification to show later, and macOS's notification backend has no do-not-disturb, so for the session Gecko's own backend skips them (as Firefox's "Pause notifications"). `reading_focus.py`.

## Stream: Report Issue and the 30-minute snapshot (round 6, Liam's request of December 4)

- **The operations journal** — done. `OperationsJournal.swift` (30 minutes, 5,000 entries, ~1 MB, in memory) fed by `LimaOps.sys.mjs` through `diagnostics.ops` batches (about every 4 s, never per frame): commands with outcome and duration, Cleanup / Clear All / Review / Close Folder / Move to Folder / Undo with counts and sites, tabs opened, closed and switched to by site, downloads, errors in Lima's own files with file:line, runtime reconnects; the runtime adds update checks, sync, backups, MCP tool calls (app only), failed and slow requests (method and code), freezes. Never from private windows (`theJournalNeverTakesPrivateWindows`, and `report_issue.py`'s private window). Swift tests: window, caps, site names, request classification.
- **Freeze and crash flush** — done. Hang reports gain `operations`; a browser that disappears without its `closing` batch gets a `state: "ended"` report ("Lima quit unexpectedly" in Freezes). Nothing else is written to disk.
- **Cost** — verified with `perf_budgets.py` (see the final report for numbers). Adding is ~80 µs per entry in the runtime (5,200 adds in 0.4 s in the cap test); the browser only pushes to an array and sends one batch.
- **Report Issue sheet** — done. Settings → About Lima → Report Issue…, Lima Search ("Report Issue", "report a bug"), Help → Report Issue…. Description, optional reply email, four checkboxes (screenshot off by default, drawn by Gecko like Capture Full Page, sheet hidden while it's taken). Preview lists every line after `Support.redact` (now reduces every web address to its site), each deletable; Send uploads exactly that (node test `report-issue.test.mjs`, Swift `theSentPayloadIsExactlyThePreview`, packaged `report_issue.py` compares the stored payload with the preview). "Sent. Reference LIMA-XXXXXX" with Copy; on failure Save Report and Email Instead. The old "Report a problem" card under Advanced is gone (its job is this sheet).
- **Endpoint** — code done, **needs Liam to deploy**: `services/report-intake` (Python stdlib + google-cloud-storage, Dockerfile, 10 unit tests against a fake bucket: size limit, gzip bomb, schema, proof of work, replay, per-address rate limit, no IPs or bodies in logs). `deploy.sh` (not run) creates the private bucket with uniform access, public access prevention, a 90-day delete and no soft-delete copies, a write-only service account, and `lima-report-intake` on Cloud Run in stem-471602 / us-east1; `MAP_DOMAIN=1` maps reports.lima.liamhosfeld.com. `read.sh` lists, shows and saves reports. Lima's endpoint is one constant (`ReportUpload.endpoint`), pinned to HTTPS on that host or `lima-report-intake-*.run.app`.
- **Policies** — done. Privacy Policy (new Report Issue section, the "where data goes" row, the no-telemetry wording, a changes entry), docs/PRIVACY.md, help (Privacy → Report Issue, Getting Started, Camera & microphone), bridge-v1.md, PRODUCT.md, the home page and llms.txt. PDFs not reprinted (needs `site/legal/print_pdfs.py` with a built app; see the final report).

## Stream: 4-digit PIN with dots (round 6, Liam's request of December 4)

- **Exactly 4 digits** — done. `AppLockPIN.isAcceptable` and `security.lock.setPIN` refuse anything else ("A PIN is 4 digits (0–9)."); every set and change sheet takes digits only and refuses a paste with anything else (`AppLockTests`, `AppLockPINTests`, `app_lock.py`).
- **Four dots, checked on the last digit** — done. One component (`ui/pin-entry.sys.mjs`, styles in `theme.css`) on the lock screen, Censor Mode's unlock, its first-time sheet and Settings: dots over a hidden numeric field (typing, paste, Backspace, "PIN, 2 of 4 digits entered"); wrong shakes and clears, red only under Reduce Motion; waits unchanged (`app_lock.py`, `censor_locked.py`, `pin-entry.test.mjs`).
- **Setting twice** — done. "Enter a 4-digit PIN", then "Enter it again", auto-advancing; a mismatch starts over (`censor_locked.py`, Settings checked by script with screenshots).
- **Touch ID path** — done; **needs a person** for the real prompt. Touch ID used last shows macOS's prompt and no dots, with Use PIN Instead / Use Touch ID; the prompt waits until Lima's window is active.
- **Older PINs** — done. 4–12 digit PINs keep working; the length is learned on the first correct entry (Return needed that once), and a one-time notice offers Set New PIN or Later (`aLongerPINFromBeforeKeepsWorkingAndAsksForFourDigits`). Only the length is stored.
- **Lock screen hid Lima Search** — fixed. Lima Search (attached outside `body`) showed over the lock screen; it no longer opens or shows while locked.
