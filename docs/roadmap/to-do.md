# Lima to-do

Added 2026-12-03. Items move to ✅ with the release that ships them. The
roadmap review that came with this list is in `roadmap-review-2026-12-03.md`,
condensed to its items.

## Shipped in 6.0.1

- ✅ Right-click menus organized; Move to Folder shows the real folder tree (6.0.0)
- ✅ Rebuild the website for Lima 6 (layout: "Forty tabs, one broom")
- ✅ ⌘⇧R: the reload icon shows two arrows and spins twice as fast
- ✅ Notifications and pop-ups themed in Lima's look
- ✅ Tab icons switch between light and dark without a reload
- ✅ Settings layout
- ✅ "Lima runtime did not start" after updating (macOS Keychain prompt outlasted the 5 s wait)
- ✅ Replace Keychain storage of the data key (prompts after every update)

## From Liam

### Tabs, pop-ups and the sidebar
- [x] Paste to tab: paste a link or text straight into a new tab (Paste and Go in New Tab: ⌘V with nothing to type into, ⌘K, the sidebar menu)
- [x] Folder cleanup preview doesn't work (Clean Up This Folder…) (a folder's own copies and sites are suggested, previewed inside it)
- [x] Temporary-tab cleanup isn't aggressive enough; consider an on-device model to group tabs (loose tabs join or gather by meaning: Apple's on-device NaturalLanguage model plus shared words; realistic fixture 5 loose → 1)
- [x] Don't block pop-ups: pop-ups always open in Glance and never create Essentials (window.opener kept; ⌘-click still a background tab)
- [x] Sidebar pop-ups appear smoothly on top of what's there and never shift the sidebar (toasts, calls, reminders, downloads float above the dock)
- [x] The audio button in the sidebar opens audio and output (one popover: what's playing, volume, outputs)
- [x] Music player: notes sync to the song (faster, slower, wilder), the icon jumps when the song is intense (a tab's loudness and beats; Music's BPM; a gentle default for Spotify)
- [x] Improve the toolbar's page-colour sync so it tracks the page more closely (gradients, pictures, header class changes, no flicker)

### Focus, search and keyboard
- [x] Lima never takes focus away from another app, ever (LimaFocusGuard; docs/architecture/focus.md)
- [x] ⌘Space opens Lima's search bar from anywhere on the Mac (Settings → Shortcuts; ⌥Space when Spotlight keeps it)
- [x] ⌘⇧V from Lima itself on every page: paste plain text, no Markdown or formatting (clipboard history moved to ⌥⌘V)
- [x] Bring back the screen text scanner as an easy function (⌘K and More → Scan Text on Screen, ⇧⌘2)
- [x] Universal Search settings: several don't work. Review every setting for function (settings_controls.py flips each one)

### Connections and MCP
- [x] Remove the MCP connections section in Settings; expand app connections instead (6.1: one list of apps; older connections keep working and are listed with Remove)
- [x] One-click connect to detected OpenCode, Codex and Claude (6.1: Claude Desktop, Claude Code, Codex, OpenCode, Cursor; backup, shows what it added, Disconnect)
- [x] One sign-off when enabling MCP for an app, not a prompt for every action (6.1)
- [x] MCP works while nobody is watching; an AI can build full canvas designs and research boards (6.1: canvas_* tools; tested minimized with a 16-item board)
- [x] Restore Google Mail and Calendar connections, and improve them (6.1: opt-in, read from open tabs; unread badge, previews, Join buttons, Calendar app via EventKit; no OAuth because Google's desktop flow needs a shipped client secret)

### Automations
- [x] Automations back, stronger, and scheduled (6.1: every N minutes, a date, a site, coming back to the Mac; archive, save tabs, notice, wait, Today steps; Coming up, history, Try, templates)
- [x] When an automation exists for the page you're on, show its icon in the toolbar (6.1: a bolt in the address field runs it)

### Security and privacy
- [x] Better security overall (6.1: review of the bridge, MCP, actors, about:lima, updates and the device key; fixes listed in the commit)
- [x] Optional PIN when opening Lima (6.1: Settings → Privacy & Security, Touch ID or Mac password, MCP waits while locked)
- [x] Censor mode: all text on screen becomes random characters (6.1: ⌃⌘H, ⌘K and the sidebar ⋯ menu)
- [x] Replace Keychain storage of the encryption key (6.0.1: sealed to the Secure Enclave)

### Recipes
- [x] Recipe recognition doesn't work; make it work very well (JSON-LD incl. broken JSON, microdata, RDFa and pages without schema; recognized on load, Save Recipe in the page menu; 13 fixture pages tested)
- [x] Pull in extra recipe details and put them in an appendix (notes, storage, swaps, equipment, nutrition, cuisine, course, diet, rating, source)
- [x] Timings derived into a timeline for the whole recipe, with built-in timers (inline step timers that survive reloads, Cook along, chime and toast)
- [x] Recipe pages look distinctly like recipes (photo, key facts, side-by-side ingredients and method, serif step numbers, print styles)

### Identity and the day
- [x] Updates change the app's icon too (6.0.1 re-registers the app after an update)
- [x] A better icon: more interesting, not busy, with a cool animation (an L holding a lime; it draws itself on Welcome, About, What's New and the website, and spins once in the Dock)
- [x] First open of the day: a focused page with weather, location, calendar events, email and the quick notes you've been working on (6.1: Today, about:lima?view=today; Open-Meteo weather)

### Release reliability (from the roadmap review)
- [x] CI: run every unit test instead of a stale list (6.0.1)
- [x] Block publishing when required regression tests fail (release.yml runs the unit tests and core packaged tests on the signed build before staging)
- [ ] Camera, microphone, screen sharing and call recovery verified on physical Macs with signed builds (harness ready: `browser/tests/hardware_session.py`; needs a person)
- [x] Browser parity tests for downloads, extensions, media and error pages (`browser_features.py`, on the signed build)
- [x] Legacy data checked against 20 synthetic Lima 4/5 profiles (`LegacyProfilesTests.swift`)
- [x] Crash recovery and storage fault injection (`crash_recovery.py`, `FaultInjectionTests.swift`)
- [x] Performance budgets, machine-calibrated, gate releases (`perf_budgets.py`; M1 Air run needs a person)
- [x] Documentation consistency: DESIGN.md describes Lima 6; Lima 5's interface archived
- [x] Validation checklist says the Notes editor is the default


### Tabs and Browsing Rewind (roadmap review §3–4, round 4)
- [x] Tab snoozing (tab menu → Snooze and ⌘K; comes back in the background after restarts too)
- [x] Clear All: optional "Keep pages you've typed into" (off); one clear per double click; Undo after a restart
- [x] Duplicates: anchors, redirect links and share parameters; app routes, accounts and app state kept apart
- [x] Folders: Duplicate (nothing loads), Copy Links (list and Markdown), Move to Folder suggestions, rule offer from the menu too
- [x] Folder Rules: Except, and the narrower rule wins
- [x] Rewind: choose pages, preview large sessions, restore into a folder, saved sessions, retention setting, date search, Go to day
- [x] Rewind pictures: stronger sensitive-page exclusions
- [ ] Physical Mac: drag a folder between windows; crash and update between Clear All and restore on a signed build

### Notebook and capture (roadmap review §6–7, round 4)
- [x] Notes: code blocks (language, Copy, highlighting), folding and a searchable outline, Focus Mode (⇧⌘F), block moves (handle, ⇧⌘↑↓), table widths, CSV tables, nested checklist progress, bold+italic, table of contents
- [x] Version history (compare, Restore with ⌘Z), unsaved drafts offered back, a save race fixed, Empty Trash, backups checked
- [x] Locked notes: per-note key wrapped for a Secure Enclave key that needs Touch ID or the Mac's password
- [x] Notebook: Inbox, nested folders by drag, bulk actions, pins, tags and saved filters, templates (Budget, Comparison and Planning calculate), daily note steps, Check Links, merging, the Notebook graph
- [x] Interactive notes: units and currency on inputs, colour rules, table formulas, pie charts, Search's calculator for units and dates, loops named, a formula builder
- [x] Canvas: tools for text, stickies, shapes, frames, connectors and drawing; pan and zoom; snapping and guides; frames and ⌘G; mind maps with Tab; SVG/PNG/print; only on-screen blocks drawn
- [x] Capture: web highlights that come back (W3C selectors, fuzzy anchoring) with notes on them, notes-about-this-page icon, screenshots and page snapshots into notes, source lines, code with its language, PDF page numbers, nested folders saved, duplicates caught, Append picker with recents
- [x] Quick Note in a floating window, and an opt-in shortcut from any app
- [ ] Physical Mac: the Touch ID prompt for a locked note; the global Quick Note shortcut from another app; selecting text in a PDF for its page number; canvas painting on the M1 Air

## Decisions (2026-12-03)

- ⌘Space: both, as built — inside Lima it's ⌘T; from any app it opens Lima Search (you move Spotlight off ⌘Space).
- Clear All keeps the tab you're on, its split view and live calls; everything else temporary closes.
- Today appears the first time you open Lima each day; Lima never launches itself.
- Scheduled Automations run only while Lima is open.
- Public wording (updated 2026-12-04): "No generative AI, cloud models or agents; optional on-device learning". Cleanup can use your Mac's on-device language model.
- The whole roadmap review (`roadmap-review-2026-12-03.md`) is in scope, worked in rounds.
- 6.1 ships only after all development is complete.
- Connected AI apps (MCP): read tabs, pages, notes and history, and create or edit notes, canvases and research boards. They never control the browser: no opening, closing, moving, switching or clicking tabs, no organizing folders, Cleanup or Clear All. No access to files on the Mac. (Decided 2026-12-04.) Access is one switch, "Let AI apps use Lima", with one disclaimer; no per-app sign-off or code-signature trust (decided 2026-12-04, round 6; apps allowed before keep working because the switch starts on).

## Next (from the decisions)

- [x] Icon: show the four candidates (and "l.") side by side and let Liam choose before 6.1: Liam chose B, "l." with a lime-wheel dot; wired into the app icon, Lima.icon, the marks, the site and the goldens (the Dock flourish is gone: the badge corner can't reach the lime)
- [x] MCP: tie each app's sign-off to the calling program's code signature (genuine Claude, Codex, OpenCode, Cursor); unsigned callers ask once per session: `MCPCaller` reads the parent's Developer ID team; Settings shows who signed it
- [x] Google sign-in (OAuth) with a client Liam registers, so badges and Today work without Gmail/Calendar tabs open; keep tab reading as the fallback: PKCE + loopback, Keychain tokens, read-only gmail.metadata and calendar.events.readonly; client ID from Settings or LIMA_GOOGLE_CLIENT_ID; `google_signin.py`
- [x] Clipboard history on ⌃⌘V everywhere (Lima and other apps); help, ⌘K and Settings updated: helper hotkey and `lima-key-clipboard`; ⌥⌘V is Zen's again
- [x] Work through every area of the roadmap review, in rounds (rounds 3–5; every item done, verified or needing a person in `roadmap-status.md`)
  - [x] Sections 2 and 5, browser and sidebar (round 4: website shortcuts, Scroll Together, cached tab previews, Glance keys, Reset Site Settings, Reduce Motion everywhere, tokens and contrast; see roadmap-status.md)
  - [x] Round 4: privacy and site controls, Automations, connecting features, onboarding (sections 17, 18, 19, 21; see roadmap-status.md)
  - [x] Round 4: Search and commands, Reading, Formatter, Calculator (sections 8, 9, 14, 15; status in `roadmap-status.md`)
  - [x] Round 4: Notes and Browser to Notes (sections 6 and 7; status in `roadmap-status.md`)
  - [x] Round 4, §10–13 and 16 (MCP, native macOS, screenshots, clipboard, utilities): Apple Shortcuts, MCP 2026-07-28 with rate limits, idempotency, schema checks and circuit breakers, screenshot markup and full-page capture, colour picker, reminders and calendar, Copy as…; what's left is in roadmap-status.md
  - [x] Round 5, §11 native macOS: Save to Lima Share extension (Safari, Finder, Notes → Notebook Inbox, sealed drops, no daemon), Show in Spotlight for chosen notes (opens the note via the helper), Find/Append note Shortcuts, opt-in Handoff of the front page; people still need to check the Share menu, Spotlight results, Shortcuts.app and Handoff on a second device (roadmap-status.md)
  - [x] Round 5, MCP (§10 and its architecture proposals): apps only read and create (10 browser-controlling tools removed, refused with `data.removed`; old grants dropped), typed capability registry shared with ⌘K and notes, Lima data blocks in notes (Refresh only), presets and activity filters, a circuit breaker for misbehaving apps, one calculator engine (JavaScriptCore runs `calculator.sys.mjs`), OAuth 2.1 + PKCE sign-in for older remote connections
  - [x] Round 5: on-device learning (LimaLearning: opt-in, explicit actions only, decay, rollback, Forget and Reset; Cleanup files the way you do, Search, ⌘K, unloading, note folders and tags, Rewind) and hybrid search (BM25 + trigrams + meaning, fused); snapshot shape in `docs/architecture/learning.md`
- [x] Remove or rewrite the stale `browser/tests/sidebar-bench.py` (calls the retired workspace.create): rewritten as `startup_bench.py` (cold start, restored session with N tabs and folders, idle CPU); nothing else measured these
- [x] Round 5, Notebook and reading leftovers and architecture proposals: inline PDF previews, `[[` folders for shared titles, table formula builder, reactive calculation graph, Copy as Markdown without tracking, empty Reading List saves the page, Scroll Together across restarts, content-addressed attachments, incremental backups, Notebook list row updates, thermal-aware clipboard checks, transactional Cleanup and moves, fuzz tests, dependency inventory, CI performance gates (see roadmap-status.md)
- [ ] Physical-Mac checks: calls, ⌘Space bringing Lima forward, Screen Recording and Touch ID prompts, Dock animation, real Spotify/Apple Music tempo (all listed in `hardware_session.py`, which records the results)
- [x] Website (built 2026-12-04; one story on a tracing sheet, not deployed yet): the whole site tells one woven story of Lima learning, not a separate section. From the first messy window to the download, the visitor watches a neural network grow and strengthen as tabs get organized: a corrected filing teaches it, the next Cleanup gets it right, and every later part of the page (folders, Search, Notebook, Rewind, calls, privacy) shows Lima a little smarter and the network a little richer. Show, don't tell: live visuals and interactions carry it, text only where it earns its place. Sell the power and the convenience, on-brand. Honest to what LimaLearning does (on-device, opt-in, no generative AI). Build after LimaLearning ships, as a redesign: new impeccable direction contract, then the finish review.

## Requests, December 4 (round 6)

The full text is in `requests-2026-12-04.md`. Its decision changes supersede earlier decisions above:
- **MCP:** one switch ("Let AI apps use Lima", off by default) with one disclaimer. Per-app sign-off and code-signature trust are no longer required. Apps still only read and create.
- **Google:** `gws` is the default again, run entirely by Lima (install, sign-in sheet, read-only commands). OAuth moves under Advanced.
- **Search:** ⌘T, ⌘K, ⌘L and ⌘Space open one Lima Search panel with one ranked list; the separate palette goes.
- **Ad blocking:** on by default, using uBlock Origin built in (Liam's choice).

Items:
- [x] Hang watchdog and report, and a 6.0 → 6.1 update test that nothing restarts in a loop. Needs the frozen Mac's details and a `spindump` from Liam. (Runtime pings every 2 s, a local report after 10 s in Settings → Help with the running Lima work, its JS stack and optional sampled frames; `test_previous_update.sh --previous 6.0.2` watches every process for restarts. Still needs the frozen Mac's spindump.)
- [x] Location: the entitlement on both binaries (the build fails without it), Core Location, the site panel and the blocking bar, and `hardware_session.py`. (`location_access.py`; macOS's real prompt needs a person.)
- [x] Google through `gws`, run entirely by Lima. (Bundled gws 0.22.5, Apache-2.0, or a checked download with progress; the sign-in sheet; fixed read-only commands; Sign Out; OAuth under Advanced. gws itself still needs a Google client on the Mac: see roadmap-status.md.)
- [x] MCP: one switch, one disclaimer, one-click installs, the three-part Integrations page (no sheets; 6.1.0 sign-offs turn the switch on and presets become limits; Disconnect and Block on each row; activity by day with chips; Advanced holds limits, signers and older servers)
- [x] One Lima Search surface; the tutorial on demand; coach-mark Welcome Tour. (⌘T, ⌘K, ⌘L and ⌘Space open one panel and one ranked list; a command you name leads; `>` narrows; ⌘L opens in this tab; the separate palette and its styles are gone; "tutorial", "tour", "onboarding", "welcome", "help" and Settings → About Lima → Help start the coach marks, also after Import; Zen's address field is one Advanced setting away)
- [x] Censor Mode locked (unlock to turn off, remembers the method, survives restart). (PIN, Touch ID or Mac password on every way off; first-time PIN sheet; `censor_locked.py`.)
- [x] Shift-click opens Glance (it grows from the link). Zen's own ⇧ key, kept by Lima as a setting (Browsing → Advanced); Glance grows from the link and shrinks back; ⌘-click and ⌥-click unchanged (`tabs_sidebar.py`).
- [x] Document viewers (Word, Excel, slides, Markdown, EPUB, HEIC, code, ZIP) with one viewer bar, and the file types registered: textutil, Quick Look and sips on the Mac, PDFs under the same bar, Finder/drop/Downloads routed, Info.plist entries; real Office/iWork files need a person (`documents.py`).
- [x] Built-in ad blocking (uBlock Origin), with "Ads blocked" in the site panel and parity checks: pinned signed uBO, Settings and ⌘K controls, its own fetches refused so lists update only with Lima (`ad_blocking.py`, `browser_parity.py`, `call_protection.py`).
- [x] New group flash, Settings animations, and one signal light component. (Flash and signal light: sidebar stream; Settings animations: Settings stream.)
  - [x] Settings animations (groups slide in, Advanced and rows open with height, switches slide, saved check, new and removed rows, jump-and-pulse from Lima Search; all ≤ 220 ms, still under Reduce Motion; `settings_motion.py`)
  - [x] Sidebar stream: the signal light (`ui/signal.sys.mjs`, `LimaSignal`; flash, glow, check; API in DESIGN.md), the new group flash from Cleanup and Group Tabs, the rule match and a snoozed tab's glow on it.
- [x] Scan Text shortcut (⇧⌘2) and the floating card; toasts close on action or after 10 s. (⇧⌘2 shown in Lima Search; the card opens where you let go, Copy/Search/Save/Translate, a 10 s lime time line shared with toasts)
- [x] Music notes in an overlay, beat-accurate, following the tempo when the audio can't be read. (a layer over the sidebar up to ~120 px; the tab sends each beat as it hears it and the note leaves next frame; "Following the tempo" in the popover; click pops)
- [x] Recipe chip, and the recipe timeline on one line. (address-field chip, one lime pulse, once per site a day; Save / Cooking View / Print; steps sized to time, wrapping only when they don't fit)
- [x] Note share sheet. (Link with live preview and small images, PDF/Markdown/HTML with images, macOS Share as a PDF, rich-text Copy; says what's left out; locked notes blocked)
- [x] Today: the What Lima learned card with the living network. (from the real snapshot, now with learnedAt/confirmedAt; Forget and Undo per line; network animates a few seconds, then rests)
- [x] Calmer Tabs header. One 24 px Cleanup button with a hairline, 11 px semibold muted weights, a count pill, aligned edges, 28 px tall, 8 px gaps; the arrow's four-item menu.
- [ ] Advanced techniques 1.1–1.9. All built; only 1.1 and 1.9 stay open until the Mac mini runner is registered and runs (needs Liam's hardware). 1.8 View Transitions: built by the features stream.
  - [x] 1.5 Evaluation harness: Cleanup F1 and Search nDCG floors in CI; meaning floor and words-only Cleanup tuned.
  - [x] 1.6 Notebook CRDT (Yjs) with crash recovery and merging saves; encrypted sync through iCloud Drive, off by default (Settings → Data); export/import.
  - [x] 1.1 and 1.9 Mac runner: hardware.yml, TCC resets, AX tree, VoiceOver, dark-mode menus, focus and ⌘Space checks, ready for the Mac mini.
  - [x] Sidebar stream: 1.2 speculative loading (hover and highlighted result pre-connect; Back from the back-forward cache checked), 1.3 content-aware duplicates (canonical, og:url, SimHash), 1.4 energy-aware tabs (requestProcInfo; heaviest unload first; energy in the preview), 1.7 instant first paint on restore (`startup_bench.py` reports `firstRowsMs`).
- [x] Visuals 2.1, 2.3–2.9. (2.3 Today, 2.5 Notebook graph, 2.6 research board templates and 2.8 Rewind's Coming back: features stream; 2.7 "by meaning" label: Lima Search stream.)
  - [x] 2.1 What Lima has learned (Settings → Privacy: four promises, each habit in plain words with its evidence and Forget, Undo on each action, Reset)
  - [x] 2.9 Design System reference: about:lima?page=design and design-system.md.
  - [x] Sidebar stream: 2.4 tab hover previews (last visited, energy and snooze in the preview's one line).
- [x] Suggested additions (visual improvements and functions). (Also: coach marks and Translate by the Lima Search stream; Settings rail by the Settings stream; one document-viewer bar, Save for offline and Focus sessions by the documents stream; Forget on close by the fix-first stream.)
  - [x] Sidebar stream: one signal light, one set of tab-row states, folder colour strips, trackpad feedback (needs a person to feel it), find in the sidebar, the recent-tabs switcher (hold ⌃Tab), low-power awareness, learned folder suggestions on new tabs.
  - [x] Lima Search: richer rows (type badges, keycaps, answer cards, open-tab pictures), result actions in the footer (⌘↩ Glance, ⇧↩ Split, ⌥↩ New tab), the undo history (last 20, each with Undo) and ⌘Z for browser actions (a closed tab comes back in its folder), coach marks instead of tour pages, Translate in Lima Search and the site panel (Firefox's on-device translation)
- [x] ⌘Z undoes the last browser action when you're not typing: reopens a closed tab where it was, and undoes Clear All, Cleanup and moves. It shares one stack with Undo history in Lima Search. (Liam, Dec 4)
  - [x] Settings with a left rail and live previews (an icon per group, animated transitions, a small Lima window previewing theme, width, tab size, domains, guides and close buttons)
  - [x] 2.7 Search results by meaning: a quiet "by meaning" label on a result found only by meaning (the runtime says which); your words marked in a place's name
  - [x] One document-viewer bar, Save for offline (Read Later keeps a readable copy) and Focus sessions (⌘K, lime ring): done in the documents stream (`reading_focus.py`).
- [x] The PIN is 4 digits, entered as four dots that unlock on the last digit (Liam, Dec 4). (`ui/pin-entry.sys.mjs` on the lock screen, Censor Mode and Settings; set twice; shake or, under Reduce Motion, red; Touch ID first with Use PIN Instead; older PINs keep working and are asked once to change; `security.lock.setPIN` refuses anything but 4 digits; `app_lock.py`, `censor_locked.py`, `pin-entry.test.mjs`.)
- [x] Report Issue with a 30-minute snapshot (Liam, Dec 4: upload to Lima's server; site names only). (`OperationsJournal` keeps 30 min / 5,000 entries / 1 MB in memory, fed in batches by `LimaOps`, never from private windows, flushed only into freeze and crash reports; Settings → About Lima → Report Issue…, Lima Search "Report Issue", Help menu; preview of every redacted line with delete; gzipped upload with proof of work, reference LIMA-XXXXXX, Save Report and Email Instead on failure; `services/report-intake` with deploy.sh and read.sh, not deployed; `report_issue.py`)

## Round 7 (Liam, December 8; full text in requests-2026-12-08.md)

Decisions:
- **MCP:** page contents go (page_read, page_find, page_screenshot). Tab, history and bookmark titles and addresses stay.
- **Secrets:** no Keychain anywhere, gws included; secrets live in Lima's own store, its key sealed by the Secure Enclave where the Mac has one.

Items:
- [x] No AI icon on tabs an AI app reads; the read is logged in Integrations activity. (No MCP tab badge existed; the learning "spark" on often-revisited pages was the only AI-looking mark, so it's gone. Confirm with Liam. Activity entries name the site.)
- [x] No Keychain: Lima's own secrets store, gws credentials included, existing Keychain items moved over once and deleted. (`SecretStore`, key sealed by the Secure Enclave, separate from the notes key; one-time verified move; gws runs with the file backend in a temporary private folder; Liam signs in to Google once more; `LIMA_GWS_PATH` debug-only; docs/architecture/secrets.md.)
- [x] MCP without page contents. (page_read, page_find, page_screenshot, the current-page resource, the summarize prompt and the selection are gone; disclaimer, docs and policies updated.)
- [x] Location services work. (Root cause: on macOS 15+, Gecko never asks macOS for permission, so the prompt never appeared and pages waited forever. `LimaLocation` asks once and restarts Gecko's location service. Needs a person on a signed build.)
- [x] Folder Cleanup: suggestions appear quickly in a panel on the right with Approve All; the current-window Cleanup works instead of saying things are changing. (A 320 px panel beside the folder, first rows in 22–68 ms, Approve/Dismiss per row, Approve All, Undo and ⌘Z. Root cause of "changes no longer applied": Apply re-derived change keys after page addresses had loaded; now it applies what you reviewed, re-checking each change; loading tabs never count as blank; `cleanup_panel.py`.)
- [x] More live tab options. (Zen's live folders: check interval, items per folder, light up new, dim opened, unload left items, pause on battery; Refresh Live Folders in ⌘K; `live_tabs.py`.)
- [x] Customize by dragging: the bottom bar is movable, and items drop on the top of the sidebar, the bottom bar or the toolbar, with the places they can go glowing green. (`LimaCustomizeDrag` on CustomizableUI; the bar moves to the top or bottom of the sidebar; valid places glow lime; right-click Move To…; persists; `customize_drag.py`.)
- [x] Toolbar blend: no blur, the page's colour carried into the toolbar and following as you scroll. (Same-frame colour while scrolling, theme-color cached, Zen's frosted address field off; 0.26 ms/frame; `toolbar_tint.py`.)
- [x] The DJ button doesn't take focus. (Root cause: Spotify came forward after `play track` returned; Lima now waits for it, hides it and hands the keyboard back. Player buttons don't take focus on click; `keyboard_focus.py`. Needs a person with Spotify.)
- [x] Music notes follow the actual music on every site (YouTube too, not a timer), Spotify included, and travel much less far up. (Real beats for song files, decoded apart from playback. Dec 8, after 6.3.0: streaming players too (YouTube, SoundCloud: MediaSource): the page's audio chunks are copied as it appends them, cut into WebM clusters or MP4 fragments (`ui/media-stream.sys.mjs`) and decoded apart from playback; checked on real YouTube music. A beat must now be a sharp rise, so a song turning loud no longer sends a burst off the beat. Spotify (DRM, and the app) still follows a tempo grid locked to the song's position; real beats there would need a Core Audio tap with a permission prompt: not built, ask Liam. Spotify's tab now shows notes; height 18–40 px; `music_notes.py`.)
- [x] Notes and canvases are simple and direct to use by hand: everything an AI app can do, a person can do easily. (Parity table in docs/architecture/notes-canvas-parity.md; double-click to write, paste and drop, edge dots to connect, right-click menus with colour, shape, text and stacking, Insert and Arrange menus, ⌘C/X/V/D, ⌘[ ⌘], Undo; research boards with New Board, drop and connect; a person's Arrange and Bring to Front share the MCP tools' code; `canvas_hands.py`. Needs a person: real tab drags, pinch, Finder pictures.)
- [x] Containers: create one like a folder; its tabs keep their own cookies, cache and logins, so you can sign in with different accounts. (A Zen folder paired with a Firefox contextual identity: New Container in ＋, the sidebar menu and ⌘K; colour strip and cube mark; tabs moved in reopen there with Undo; Open in Container on links and tabs; popups and redirects stay in the opener's container; Cleanup, Rewind and Forget on Close respect containers; `containers.py`. Delete clears the identity and its data once Undo ends, also after a quit or crash. Needs a person: real OAuth side by side, camera and mic in a container.)
- [x] The toolbar's settings opens Lima's Settings; every Firefox and Zen setting is in Lima's Settings. (`LimaSettingsRoute`: openPreferences, ZenSettings and about:preferences land in Lima Settings, with an escape hatch under Diagnostics. 306 prefs inventoried: 170 new controls, 6 already Lima's, 130 not offered with reasons (incl. Firefox AI); searchable; docs/architecture/settings-coverage.md; `settings-coverage.test.mjs`. Also fixed Shift-click Glance after Zen renamed its pref.)
- [x] No bookmark or Library shortcuts open Firefox's windows. (⌘D, ⌘B, ⇧⌘B, ⇧⌘O, ⌘Y, ⇧⌘H and Bookmark All Tabs do nothing; ⌘J opens Lima's Downloads; `browser_parity.py`.)
- [x] Automations are a tool, set up as a walkthrough (logic later), not a setting. (about:lima?view=automations from Lima Search, Tools, the More menu and the page strip; When → Then → Review with Try; a `logic` page marked later in `WALKTHROUGH`; existing automations keep working.)
- [x] The PIN field is focused straight away; a rare (1%) celebratory effect on unlock. (Takes the keyboard on show, on window focus and after Touch ID is cancelled; confetti, smile or ripple one unlock in 100, ≤ 600 ms, never delaying the unlock, off under Reduce Motion; `pin-entry.test.mjs`.)
- [x] Censor Mode blurs instead of scrambling, locks sites, stops sideways scrolling, and puts the PIN in the middle as the only thing that takes focus. (18 px page / 7 px chrome blur, a shield over each window, swipes stopped, focus trapped to the card; the runtime now owns the on/off state so editing `lima.censor.on` can't turn it off; `censor_mode.py`, `censor_locked.py`. Needs a person: a real swipe, Touch ID.)
- [x] Little Lima matches Lima's design and takes focus when it opens. (Lima's tokens, Lima Search's field; raised and focused when opened or reused; `mini_lima.py`.)
- [ ] "Notes seem like…": Liam's last sentence was cut off; ask.

Follow-up pass (Dec 8, after 6.3.0; Liam: "these agents did not even try", no dramatic visual changes), unreleased on lima6:
- [x] Music notes follow streaming players' real beats (YouTube WebM, SoundCloud-style MP4), checked on real YouTube music and seeking; no burst of off-beat notes when a song turns loud; MP4 pieces that overlap by a hair no longer hide each other.
- [x] Review Cleanup… opens the quick panel for the window; pointing at a suggestion outlines its tabs; reasons wrap instead of being cut off.
- [x] Canvas toolbar on one row (short words, shape picker only for shapes, Export menu, Snap in Arrange, icon Undo/Redo).
- [x] Customize by dragging: the dragged button stays under the pointer after a quick start (it drifted by the first move's length); soft glow.
- [x] Mini Lima's Keep on Top shows a pin, not a bookmark; File no longer shows Firefox's dead New Smart Window and New Classic Window; new containers get unique names.
- Looked at and fine as is: PIN focus and the three 1-in-100 effects, Censor Mode blur and focus, toolbar colour while scrolling, Automations walkthrough, note page, Mini Lima focus.

## Round 8 (Liam, December 9)

Rules for this round: everything below gets built, not only the "start with" picks. No Keychain anywhere: no feature may make anyone sign in to or approve a Keychain prompt (Secure Enclave keys via CryptoKit in Lima's own files are fine). No generative AI. Features that keep page text or images are opt-in, on-device and skip private windows. Each item names its stream (S1–S16) and its check.

### A. Broken now (fix first)
- [x] A1 Censor Mode: unlocking must un-blur **Lima's own pages** (about:lima Notebook, Settings, Automations, Today…) as well as websites and chrome. Check: `censor_locked.py` with an about:lima tab in each window. (S1) (Root cause: Gecko doesn't restyle a page's root when an additional agent sheet is removed from a document that hasn't been shown, so Lima's pages opened before Censor Mode kept `filter: blur(18px)` after the sheet was gone; websites restyled for other reasons. `LimaCensorChild` now adds and flushes an empty `:root {}` sheet after removing the blur, and follows the shared value itself (changes, back/forward cache). `censor_mode.py` and `censor_locked.py` read every Lima page's real computed filter in two windows: before, while on, after the PIN unlock, and after a restart while censored; both failed before the fix. Touch ID and Mac-password unlocks use the same path: needs a person to see it on real hardware.)
- [x] A2 Location: a page asking for location must get an answer or an error within 10 s, never wait forever; the macOS prompt appears when Lima has not been asked; denied/unavailable shows a Lima bar with "Open Location Settings". Check: `location_access.py` covering no-permission, denied, granted, timeout. (S1) (Root cause: while macOS hasn't decided (this Mac's Lima is still "not determined"), Core Location never calls Gecko back, and Gecko's request has no timeout unless the page sets one, so getCurrentPosition stayed pending for good; reproduced on a packaged build, 95 s with no answer. `LimaLocation` now runs a watchdog while Gecko's location device has no position: every waiting request gets an error within 8 s (PERMISSION_DENIED when macOS denies Lima) through Gecko's own location service, and the tab gets Lima's bar saying why with Open Location Settings and Try Again; denial or Location Services off shows the bar as the device starts. `location_access.py` stands in for macOS (denied, not yet asked, allowed, Location Services off) with a location service that never answers, plus a granted provider with a watching page; it hung before the fix. Pure rules in `ui/location.sys.mjs`, `location.test.mjs`. Needs a person: whether macOS's real prompt appears on this Mac when Lima asks; a test can't raise it.)
- [x] A3 Toolbar colour: on many pages the top toolbar doesn't match the page. Survey 30+ real sites (light, dark, gradient, image headers, sticky headers, transparent bodies, iframes), fix the sampling, and keep a fixture per failure. Check: `toolbar_tint.py` extended. (S1) (Surveyed 42 real sites in a packaged build, comparing the toolbar with the page's painted top row: 15 didn't match, because the page's theme-color (meant for phones: python.org, react.dev, BBC, Guardian, Economist, Tesla, NASA, Reddit) or a style guess (Apple's frosted header, YouTube's unpainted dark masthead, a frame from another site) disagreed with what was painted, and off-white pages stayed neutral. `LimaWebSurface` now reads the top rows as painted (the compositor's snapshot at the page's scroll position) and takes the colour most of the row shares; busy tops (a photo, a dialog over a dimmed page) keep the neutral toolbar, and the page's own guess is used only when there's no snapshot. Off-white pages tint in the light look, near-white ones in the dark look. After: 39 of 42 match, the rest by design (a 3 px accent line, a busy hero). `toolbar_tint.py` keeps a fixture per failure kind; `page-tint.test.mjs` covers the rules.)
- [x] A4 Note sharing: Share on a note sits on "Opening…" forever. Every share path (Share menu, Copy Link, export, macOS share sheet) finishes or shows an error within 5 s. Check: a new `notes_share.py`. (S1) (Root cause: the shared-note page imports the app's rich-content.js, which imports four modules (calculator, live data, calc graph, page prefs) that deploy.sh never copied; on lima.liamhosfeld.com they return 404, so the page's module never ran and "Opening the note…" stayed. `site/shared_modules.py` now copies rich-content.js and every module it reaches (deploy.sh runs it, nginx serves .mjs as JavaScript); the page loads the rich modules on their own so a missing one leaves plain Markdown, and `note-boot.js` replaces "Opening the note…" with a clear message after 5 s if the viewer can't run. In Lima, the share sheet reads each image and makes each file, PDF, Copy and macOS Share within 5 s, and errors after the sheet closes go to the note's status line. `notes_share.py` runs every path (stalled runtime, stalled PDF and Share stand-ins) and opens the link against a local copy of the site: whole, without the modules, and without its script. Needs the site deployed to fix links already sent.)
- [x] A5 Music notes from Spotify (imperative): notes visibly pop out of the Spotify source in the music player while Spotify plays: on the real beat once System Audio Recording is allowed, on the tempo before. The permission ask must be impossible to miss and one click. Verified on this Mac with Spotify actually playing. Check: `music_listen.py` + a real-Spotify script. (S2) (Why they didn't: the notes paused whenever the Mac was on battery (LimaPower), and never re-checked when it changed, so the offer toast never showed either; a window opened while Spotify already played had no source until the song changed. Fixed: notes run on battery (Low Power Mode only stops listening); a new window asks Spotify where it is (`media.nowPlaying { quietly }`, only when Automation is already allowed, so no prompt). The offer is a slim row in the player itself, "Follow the real beat?" with one Allow (macOS's prompt) and ×, "Choose Allow in macOS" while it's up and "Allow Lima in macOS" + Settings if refused; no toast. The tap moved from the shared runtime into Lima's own relay (`PulseRelay`), so TCC always attributes it to Lima (tccd log: responsible dev.lima.browser; Liam's installed 6.3.2 already has System Audio Recording allowed, authValue 2); the tap starts only once granted, reopens on output changes and after 2 s without audio (sleep), and the tempo grid never fires off a re-reported position; a kickless stretch gets soft "fill" notes on the heard tempo. Checks: new `spotify_notes.py` with the real Spotify app (no account data): 16 tempo notes in 10 s all from Spotify's icon on the grid while LimaPower says on battery; Allow (TCC stood in by `LIMA_AUDIO_ACCESS`; the tap real, since this Terminal can record system audio) gave 23 notes on Spotify's real beats, through next track and a switch to another output (BlackHole), none paused; prompt-denies shows Settings. Plus `music_listen.py`, `music_notes.py`, `music-offer.test.mjs`, AudioPulseTests (relay framing). Needs a person: close and open the lid while Spotify plays with listening on, and connect AirPods, and see the notes keep the beat; on a Mac where Lima was never allowed, click Allow in the row and confirm macOS's prompt names Lima.)

### B. Mini Lima (full redesign; Liam's spec)
- [x] B1 Never disappears: opening a link while another app is in fullscreen (or in another Space) shows Mini Lima in front of that app (a floating, all-Spaces, full-screen-auxiliary panel), or if macOS forbids it, an unmissable cue; never silently vanishes. Check: `mini_lima.py` + a manual fullscreen script. (S3) (Built: LimaMiniPanel makes Mini Lima's NSWindow a non-activating NSPanel for a moment as it's made (js-ctypes, object_setClass), on every Space, full-screen auxiliary, floating level, ordered in on the current Space, then an ordinary Gecko window again; Lima then activates without switching Spaces. Fallback: one Dock bounce plus a notification "Opened in Mini Lima" that brings it forward. Measured with a real full-screen window: `mini_fullscreen.py` (`make mini-fullscreen`) passes; `mini_lima.py` covers the cues. Needs a person: a final look with Safari/TextEdit in full screen and a link from Notes or Mail (`mini_fullscreen.py --manual`).)
- [x] B2 Source chip ("Slack") and site name in the header; full address on click or ⌘L. (S3) (Built: source chip and site name; full address on click and ⌘L. Check: `mini_lima.py`.)
- [x] B3 Back/forward/reload appear only after navigating; swipes and ⌘[ ⌘] always work. (S3) (Built: nav cluster hidden until the card can go back/forward; Firefox's ⌘[ ⌘] keys and swipe gestures stay. Check: `mini_lima.py`.)
- [x] B4 Three choices: Save (⌘S: Read Later, a folder, append to a note), Keep (pin, glows desaturated lime when on), Open in Lima (⌘O, outlined) with the card flying into the sidebar and the row flashing lime. (S3) (Built: Save menu (⌘S: Read Later, Save to Folder, Append to Note…, Save to Notebook), Quick/Keep switch with a desaturated lime glow, outlined Open in Lima that flies the card's picture into the sidebar row and flashes it (LimaSignal). Check: `mini_lima.py`.)
- [x] B5 Stacked cards instead of a tab strip: a new link slides in on top, the previous peeks with "+1", click to fan out. (S3) (Built: LimaMiniStack, peek with "+N", slide-in and pulse, fan-out to pick or close cards (⇧⌘\). Check: `mini_lima.py`, `mini-view.test.mjs`.)
- [x] B6 Key hints line, first few uses only. (S3) (Built: key hints line for the first 3 Mini Limas (`lima.mini.hintUses`). Check: `mini_lima.py`, `mini-view.test.mjs`.)
- [x] B7 Esc-dismissed pages go to Browsing Rewind "From other apps" for 7 days. (S3) (Built: Esc puts the top card away; Rewind records it as `dismissed` with the source app as its `name`; Rewind's Coming back shows From other apps for 7 days. Check: `mini_lima.py`, `rewind-timeline.test.mjs`.)
- [x] B8 Quick vs Kept state visible; the old invisible "Interactive" switch becomes visible. (S3) (Built: Quick | Keep switch always visible; typing, media, downloads and sign-in windows switch it to Kept and say why. Check: `mini_lima.py`.)
- [x] B9 Opens beside the source app's window at ~760 pt, remembers size per app; Reader button in the header. (S3) (Built: native `system.appWindow` (window bounds only) and `placeBeside` open it beside the app at 760 pt, size kept per app; Reader button. Check: `mini_lima.py`, `window-geometry.test.mjs`, `FrontAppsTests`.)

### C. Unlock look and Keychain
- [x] C1 Native Touch ID panel like 1Password's: Lima's own card with an embedded Touch ID view (`LAAuthenticationView`, LocalAuthenticationEmbeddedUI), no system sheet; used by App Lock, Censor Mode and PIN settings; password and PIN fallbacks inside the same card. Check: `app_lock.py`, `censor_locked.py`, native tests. (S4) (Lima's helper app draws the card (`lima-helper.app … unlock-card`, UnlockCardPanel.swift): vibrancy, Lima's mark, title per purpose, `LAAuthenticationView`, Use PIN / Use Mac Password (typed in the card, checked by Open Directory) / Cancel, centred over the asking window, 160 ms scale-and-fade, none under Reduce Motion; takes the keyboard and hands it back. Runtime `security.auth.present`; browser `LimaUnlockCard` used by App Lock, Censor Mode, PIN settings, locked notes and the vault; macOS's sheet only when the helper is missing. `UnlockCardMachine` and geometry in UnlockCardTests.swift; `app_lock.py` and `censor_locked.py` drive the card through a runtime stand-in. Needs a person: real Touch ID in the card, the password field, focus returning, the look in light and dark.)
- [x] C2 Keychain audit: no code path reads or writes the Keychain or can trigger a Keychain prompt (gws, MCP, sync, store, passwords, update, vault). Document in docs/architecture/secrets.md; a test that greps for SecItem/Keychain use outside the one-time migration. (S4) (Found and fixed Firefox's paths: OSKeyStore (card numbers, backups, password reauth) replaced by `LimaKeyStore` with its secret in SecretStore (`keystore.*`); Keychain client certificates locked off; Mac certificate authorities off by default and never auto-enabled. Table in secrets.md. `NoKeychainTests.swift` and `no-keychain.test.mjs` fail on any new Keychain call; `vault_container.py` checks the OSKeyStore replacement packaged.)
- [x] C3 Keys sealed by the Secure Enclave with biometrics where wanted, without Keychain (data list #14). (S4) (`SealedKey`/`EnclaveSeal` in LimaStorage: gates none / presence (`userPresence`) / biometry (`biometryCurrentSet`), dataRepresentation in Lima's files; gated keys open only in the unlock card's process with the LAContext Touch ID approved; Macs without a Secure Enclave keep the key in the encrypted store with the card's check. DeviceKeyProvider uses it with old files still opening. SealedKeyTests.swift.)
- [x] C4 Vault container locked by Touch ID: a container whose cookies and site data are encrypted at rest and unlock only with Touch ID (ambitious #12). (S4) (`LimaVault` + `Vault.swift`: ⌘K New Vault; locks on sleep, quit, 15 min away and by command (calls keep it open); cookies sealed with a Touch ID-only Secure Enclave key, then all the container's data wiped from the profile, tabs unloaded, titles blurred, lock card, requests blocked; unlock through the card restores cookies; crash-safe wipe at launch. Site storage is wiped rather than kept (Gecko can't export it safely while running): documented in secrets.md "The vault". `vault_container.py`, VaultTests.swift. Needs a person: Touch ID unlocking a real vault.)

### D. Look and feel
- [x] D1 Downloads: a better download visual (progress ring on the toolbar/sidebar item, a clear panel, finished animation, tabular numbers). (S5) (Built: a ring with the percentage in tabular numerals on the button wherever it is placed, the ring settling into a lime tick, then the arrow aimed toward where the file went; ⌘J panel rows with the file's own icon, middle-cut names, size/speed/time left, Open/Show in Finder/Retry/Remove, drag out; "l." empty state; Reduce Motion still. Check: `downloads_visual.py` (local HTTP server, light and dark screenshots in build/downloads-visual/), `polish.test.mjs`.)
- [x] D2 Icons: redraw every Lima icon (folders, settings, sidebar, toolbar, menus) as one consistent set; drag animations for icons and rows (lift, shadow while overlapping, settle); location-aware icons that change with where they are or what they're over (a folder opens when a tab hovers it, a button reshapes for sidebar/toolbar/bottom bar, trash/broom react on hover). (S5) (Built: icons.json redrawn as one family on a 24 grid with rounded frames, plus folder-live, trash-open and download-done; lift/slot/settle as named motions in LimaSidebarMotion for tab rows and customize-drag buttons; a folder opens under a held tab, the broom leans and the trash lifts its lid, live folders wear their icon, buttons take the form of the bar, top or toolbar, and the downloads arrow aims at the file. Check: `polish_details.py`, `polish.test.mjs`, `customize_drag.py`.)
- [x] D3 Polish list, all 20: favicon optical sizing; scroll-edge fade; selected-row glide (120 ms); × only on hover/selected; folder depth by spacing with hover guide; middle truncation keeping the useful end; tabular numerals; theme-tuned text weight; tinted hairlines; resting lime desaturated; 40 ms hover delay; 0.97 press scale; spinner in the favicon's spot; 100 ms icon crossfade; page-frame radius matches window; shadows only where layers overlap; toolbar tint eased over 150 ms; Lima Search grows from its trigger; "l." empty states; arrow cursor on sidebar rows. Check: `make visual` refreshed only for these. (S5) (Built in polish.css and LimaPolish, each with its own check in `polish_details.py`; frame times on a 100-tab sidebar with the details on and off: hover p95 17.1 vs 17.2 ms, glide 17.4 vs 17.6 ms, crossfade 17.5 vs 17.1 ms. `make visual` goldens refreshed for the icon set and empty states.)

### E. Reliability and shipping fixes
- [ ] E1 Safe start after two failed launches; plain browser plus an offer to report. (S6)
- [ ] E2 Automatic rollback to the previous version kept on disk. (S6)
- [ ] E3 Snapshots of the store, folders and session before every update or migration, with restore. (S6)
- [ ] E4 Signed remote switch in the update feed (Ed25519) that turns off a feature or a bad blocker rule. (S6)
- [ ] E5 Staged rollouts (~10% first) that pause automatically when freeze/crash reports jump. (S6)
- [ ] E6 Shared site-fix list: with permission, send the site name and the fix that worked; ship known fixes to everyone. (S6)
- [ ] E7 Slow-launch/tab-switch trace attached to the next report. (S6)
- [ ] E8 Feature-flag framework (beta, specific Macs, remote switch). (S6)
- [ ] E9 Crash/freeze symbolication service matching reports to builds. (S6)
- [ ] E10 Nightly upstream canary against Zen's and Firefox's next release. (S6)
- [ ] E11 Action replay tests for sidebar operations in CI. (S6)
- [ ] E12 Fuzz tests for everything reading files and URLs. (S6)
- [ ] E13 Isolate risky file work (document conversion, ZIP, link previews, text extraction) in a helper with no network or file access. (S9)
- [ ] E14 Each Lima feature in its own error boundary; a failing one is switched off with a note. (S6)
- [ ] E15 A single crashed tab reloads alone with a note; site recorded in diagnostics. (S7)

### F. Data and sync
- [ ] F1 Sync folders, Essentials, pinned tabs, folder rules, settings and learned habits, end-to-end encrypted like Notebook sync; container setup but never cookies. (S8)
- [ ] F2 Atomic journalled store writes. (S8)
- [ ] F3 Self-repair at launch (search index, session file). (S8)
- [ ] F4 Automatic cleanup of caches, thumbnails, expired Rewind; space reclaimed in Settings → Data. (S8)
- [ ] F5 Report Issue preview editable line by line. (S8)

### G. Speed and network
- [ ] G1 Lima's modules and CSS in the startup cache, precompiled at build. (S7)
- [ ] G2 Background work (learning, indexing, sync) only when idle and on power; pauses on typing or low battery. (S7)
- [ ] G3 Parallel, resumable downloads. (S7)
- [ ] G4 Back-forward cache misses per site in diagnostics. (S7)
- [ ] G5 Recover after Wi-Fi/VPN change or wake: drop stale connections, retry failed tabs. (S7)
- [ ] G6 Pre-warm the most likely next tab (speculative connect only). (S7)
- [ ] G7 Foreground tab first on the network; background tabs throttled while it loads. (S7)
- [ ] G8 Instant restore: frozen DOM snapshot for unloaded tabs, swapped seamlessly when live. (S7)
- [ ] G9 Predictive pre-rendering of the single most likely navigation, capped, never on battery or for side-effect sites. (S7)

### H. Security
- [ ] H1 Extension check: warn when an extension can modify Lima's pages or has all-site access, in plain words. (S9)
- [ ] H2 Certificate memory: note unexpected certificate or issuer changes in the padlock panel. (S9)
- [ ] H3 Connection check command: DNS, certificate, HTTP version, VPN/proxy, blockers, in plain words. (S9)
- [ ] H4 Fingerprint noise stable per site and per container, resettable. (S9)

### I. Containers (all 14)
- [x] I1 "Always open this site in this container" rules (site, subdomains, path). (S10) (`LimaContainerRules`: site, subdomain and path rules, most specific wins; an `http-on-modify-request` guard cancels ruled page loads in another container and reopens them in the rule's folder, closing a tab that only existed for the load; links, typed addresses, Lima Search and external links; GET only, never Glance or a call; a route chain stops at three in ten seconds. Rules from the site panel, "Always for github.com" after Open in Container, and Settings → Browsing → Containers. `containers_rules.py`, `container-rules.test.mjs`.)
- [x] I2 Route by source app (Mini Lima per-app rules). (S10) (`lima.containers.appRules`, set in Settings → Browsing → Containers → Links from apps; external loads (Firefox's flag or Lima's `openURI` wrapper) wait for `system.previousApp` and open in the app's container; site rules win. Hook `containerForApp(bundleId)` for Mini Lima; LimaMini only gained a `userContextId` option. `containers_rules.py` with a stand-in for the previous app. Needs a person: a real link from Slack or Mail.)
- [x] I3 Learned suggestions chip, never applied without a click. (S10) (With on-device learning on, a "Work?" chip by the page actions from `learning.placements` over the container folders; Open in Work (Undo), Always Open … in Work, Not for This Site. Open in Container teaches it. Never moves anything by itself. `containers_rules.py` trains the real runtime model and checks nothing moved before the click.)
- [x] I4 Search, Glance, Mini Lima and new tabs stay in the container; search ranks its tabs first. (S10) (Lima Search's openURL, split view, Mini Lima (`LimaMini.open({ userContextId })`) and Glance from a container tab stay in it; Search's open tabs put that container's first and win ties and dedupes (`search-ranking.sys.mjs`). `containers_rules.py`, `container-rules.test.mjs`.)
- [x] I5 Account chip (name, colour, optional label) in Lima Search and the padlock panel. (S10) (Name, colour and optional label (per-container setting) as a chip beside New tab in Lima Search and at the top of the site panel's new container section. `containers_rules.py`.)
- [x] I6 Optional faint toolbar tint in the container's colour. (S10) (Per-container "Tint the toolbar in its colour": a 2 px line and 7% wash over the toolbar, on top of the page tint (`containers.css`). `containers_rules.py` reads the computed shadow. Needs a person: the look in light and dark.)
- [x] I7 Storage per container in Settings → Data, clear one site in one container. (S10) (Settings → Data → Storage by container: QuotaManager usage and cookies by container and site, with Clear per site per container (`deleteDataFromSite` with `{ userContextId }`); the site panel has Clear … in Work… too. `containers_rules.py`.)
- [x] I8 Throwaway containers ("New Tab in Fresh Container"), cleared with the last tab. (S10) (⌘K New Tab in Fresh Container: a container marked throwaway; its last tab closing removes the folder, identity, settings and data, and leftovers go at launch. Never exported. `containers_rules.py`.)
- [x] I9 Per-container ad blocking, tracking protection, Forget on Close, DNS mode, proxy. (S10) (`LimaContainerPolicy`: proxy via an nsIProtocolProxyService channel filter on userContextId; DNS mode via the channel's TRR mode at `http-on-opening-request`; Strict tracking strips third-party cookies both ways and cancels classified trackers; Strict blocking cancels every third-party subresource; Forget on Close for a whole container through LimaForgetOnClose. uBlock Origin can't tell containers apart, so Settings says its per-site switch is global and offers only the stricter Lima layer; Gecko's tracking protection can't be turned off per container. `containers_rules.py` (loopback proxy, TRR mode read back, cookies and pixels counted), `container-rules.test.mjs`. Needs a person: Max secure DNS against a real DoH provider.)
- [x] I10 Saved passwords suggested per container. (S10) (Login tags `{ guid: [containers] }` in Lima's encrypted store (`pages.setPref` `containers.logins`), set when a login is saved or used with its site in front; `LoginManagerParent` autofill gets only that container's logins (or untagged), autocomplete lists them first. No Keychain. `containers_rules.py` calls the real actor per container. Needs a person: the fill dropdown on a real sign-in page.)
- [x] I11 Moving a tab in warns about unsaved input or opens a copy. (S10) (Dragging a page with typed text (Firefox's form data, flushed first) into a container puts it back and asks: Open a Copy (original keeps the text), Move Anyway, Cancel. `containers_rules.py` types with real key events.)
- [x] I12 ⌃1–⌃5 and "New Tab in <container>" in ⌘K. (S10) (⌃1–⌃5 open a tab in the sidebar's first five containers; ⌘K "New Tab in Work" for every container (vault included) with its ⌃ shortcut shown. `containers_rules.py`.)
- [x] I13 Container setup syncs between Macs (names, colours, rules), never cookies. (S10 with S8) (`LimaContainerRules.exportSetup()` / `importSetup()`: names, colours, labels, settings, site and app rules by stable key, never cookies or passwords; vault listed but never made by import; merge by key then name. Export/Import Setup… in Settings. Documented for S8 in docs/architecture/containers.md. `containers_rules.py`, `container-rules.test.mjs`. Sync itself is S8's.)
- [x] I14 Every restore (Clear All Undo, Rewind, Snooze, Read Later) keeps the container; Cleanup never treats two containers' copies as duplicates. (S10) (Rewind records carry `userContextId` (BrowsingEntry gained the field) and restore into it while it exists; Read Later remembers the container; Snooze, Clear All Undo and Reopen Closed Tab already kept it. Cleanup's duplicate key includes the container, canonical addresses too. `containers_rules.py`, `containers.py`, `container-rules.test.mjs`.)

### J. Memory and superpowers
- [ ] J1 Remember what you read (opt-in, encrypted, on-device embeddings; private windows, chosen containers, banking/health never). (S11)
- [ ] J2 Scrub through a tab's past: per-tab timeline of snapshots with scroll and form state. (S11)
- [ ] J3 "What changed since your last visit" lime underline. (S11)
- [ ] J4 Search inside open tabs' live text; jump and scroll to the line. (S11)
- [ ] J5 Text in images via Vision becomes searchable (opt-in). (S11)
- [ ] J6 Pop out any part of a page into a live always-on-top window. (S12)
- [ ] J7 Watch part of a page: "Tell me when this changes", sandboxed scheduled check. (S12)
- [ ] J8 Hand tabs/folders between Macs peer to peer (Multipeer, encrypted, scroll and form state). (S12)

### K. Find (⌘F)
- [x] K1 Floating find pill with live count, Esc keeps your place. (S13) (`LimaFind` wraps `gLazyFindCommand`, so ⌘F, ⌘G, ⇧⌘G, ⌘E, Edit → Find and Lima Search's Find on Page all open a pill on the page's own `<browser>` (top right, over Glance, split view and Mini Lima alike) instead of Firefox's find bar; `/` too (`LimaFindChild`, quick find's pref off). Live "3 of 41" (2000+ past the limit, recounted as the page changes); typing refines; Return/⇧Return and ⌘G/⇧⌘G step and go round with a pulse on the count; Esc closes with the match selected and the page unmoved, and ⌘G reopens on the last search; the macOS find pasteboard is kept. Firefox's find bar only as a fallback when no frame of the page answers (parent-process pages such as about:preferences get the pill too). Check: `find_pill.py`.)
- [x] K2 Scrollbar tick marks, current in lime; quiet highlighting, smooth scroll. (S13) (CSS Custom Highlights from the child (an agent sheet; the page's DOM is never touched): soft lime for every match, solid lime for the current; marks beside the scrollbar from match positions (bucketed to 3 px), the current one in Lima's signal lime; a far match scrolls smoothly to the middle (inner scroll boxes first), at once under Reduce Motion. Frames are searched too; marks follow the page or the frame that holds the document. Check: `find_pill.py` (highlights incl. a frame, far-match scroll, mark colour).)
- [x] K3 Find in all tabs (⌥⌘F) with snippets. (S13) (⌥⌘F (`key_search2` yielded) or the pill's tab button: every loaded tab in windows of the same privacy (up to 200) answers through `LimaFindChild` (PDFs and notes too), listed by tab with snippets and counts; ↑↓ and Return or a click switch tab and open the pill there on that match. Unloaded tabs are skipped and counted ("1 not loaded, so not searched"); `LimaFind.setUnloadedSource(fn)` lets S11's reading memory supply their text (not present on lima6 yet, so nothing calls it). Check: `find_pill.py` (two tabs, a discarded one, the source hook, jump to the second match of another tab).)
- [x] K4 Case, whole word, regex, accent-insensitive toggles remembered per site. (S13) (Aa, W, .* and é (match accents; off by default, so "resume" finds "résumé"), matching in `ui/find-match.sys.mjs` (accent folding with an offset map, Unicode word boundaries, regex with a broken-pattern message, spaces matching line wraps). Remembered per site in `lima.find.sites` (≤300, newest first, defaults forgotten), never from private windows, cleared with history. Regex is off in PDFs (pdf.js has none). Checks: `find-match.test.mjs` (16 tests), `find_pill.py`.)
- [x] K5 Result list panel with snippets. (S13) (The pill's list button: every match (first 400 per frame) with the words around it within its paragraph, the current one marked, ↑↓ moving through them; a row goes to its match; PDFs show the page number. Check: `find_pill.py`.)
- [x] K6 Same find in pages, PDFs, document viewers, notes, Glance and Mini Lima. (S13) (One pill, three backends in `LimaFindChild`: page text; pdf.js's find controller driven by the events Firefox's find bar sends (count, stepping, page snippets, marks from page positions); a note's `findProvider` (`ui/note-find.js`, a separate ProseMirror plugin; the note's ⌘F/⌥⌘F ask chrome through `findPill`, its old bar kept only as a fallback). The document viewer's converted frame is searched as a frame. Mini Lima gets `LimaFind.install` in `attachMini`, attaching to the browser's stack without touching its bar. Check: `find_pill.py` (PDF, Markdown viewer, note, Glance, Mini Lima with its bar and browser rects unchanged).)
- [x] K7 Find and replace in notes with one undo. (S13) (The pill's Replace row in notes (⌥⌘F in a note): Replace changes the current match and moves on, All replaces every match in one transaction; regex replacements fill in `$1`, `$&`; formatting of replaced text kept. Check: `find_pill.py` (replace one, All, regex groups, one ⌘Z restores the whole batch).)
- [x] K8 Save matches to the Notebook with source links. (S13) (Save Matches to Notebook in the list: each match's sentence (deduplicated) as a list item with a text-fragment link to that sentence, one heading per tab from Find in All Tabs; through `saveToNotebook` (refused in private windows, the button disabled there). Checks: `find_pill.py`, `find-match.test.mjs`.)

### L. Notes editing (and MCP for every one of them)
- [x] L1 Block handles: drag to reorder, ⌥-drag duplicate, ⌥⇧↑/↓, ⌘D. (S14) (note-blocks.js: the handle drags (ProseMirror's own ⌥ copy rule, effectAllowed copyMove), its menu has Duplicate, Move Up/Down, Copy Embed Link, Delete; ⌘D and ⌥⇧↑/↓ keys; copies get fresh block ids. Check: notes_blocks.py `handles`.)
- [x] L2 Live embedded blocks (synced in both places). (S14) (Block ids `^ab12cd` as an inline `block_anchor` kept last and unique; `![[Title#^id]]` transclusion node that renders the source block, edits write the source note (retrying on a crossed revision) and source changes show live; `![[Title]]` embeds a whole note read-only; / → Embed a block… adds the id in the source note. Check: notes_blocks.py `embeds`, note-blocks.test.mjs, NoteStructureTests.)
- [x] L3 Columns by dragging beside. (S14) (Dropping a dragged block at another block's left or right fifth wraps both in `:::columns` (a third joins), with a lime drop line. Check: notes_blocks.py `handles`.)
- [x] L4 Math, inline and display, live preview. (S14) (KaTeX's MIT licence would fit, but Gecko draws MathML natively, so tex-mathml.sys.mjs converts TeX to MathML offline with no fonts or scripts: fractions, roots, scripts, Greek, big operators with limits, accents, fonts, matrices, cases, \left…\right, text; errors show in place. `$x^2$` (Pandoc's rule keeps "$5 and $10" text) and `$$` blocks, with a live preview editor. Check: note-blocks.test.mjs, notes_blocks.py `math_and_code`.)
- [x] L5 Code blocks: highlighting, line numbers, copy. (S14) (Highlighting and Copy were there; a line-number gutter beside the code (never copied) added. Check: notes_blocks.py `math_and_code`.)
- [x] L6 Tables: sort, filter, typed columns, CSV import/export. (S14) (table-data.sys.mjs + note-table.js: number/date/choice/checkbox columns on a `<!-- lima:table {…} -->` line, Detect, checkbox and choice cells, invalid numbers flagged, Sort reorders rows (undoable), Filter hides rows, CSV export/copy/add rows, CSV import guesses types, header renames keep types. Check: note-blocks.test.mjs, notes_blocks.py `tables`.)
- [x] L7 Database views: list, board, calendar. (S14) (The table's node view switches to List, Board (lanes by a choice column, drag cards between lanes, + New) or Calendar (month grid by a date column, drag to another day); every change is a cell edit. Check: notes_blocks.py `tables`, note-blocks.test.mjs board/calendar.)
- [x] L8 @-mentions of tabs, folders, notes as live links. (S14) (`[@Title](lima-tab:ID)`/`lima-folder:`/`lima-note:`; @ lists tabs, folders, notes and values, fuzzy; chips show current title and state (showing, open, asleep, closed; tab count; open to-dos), refresh when shown and every 20 s, click opens (LimaNoteMentions.sys.mjs, ids kept across restarts in session data). Check: notes_blocks.py `mentions_and_switcher`, mcp_client.py.)
- [x] L9 Note switcher ⌘P (fuzzy, recent first). (S14) (note-panels.js + fuzzy.sys.mjs, in the editor and the Notebook; Return opens, ⌘Return in a new tab; Print moved to the ⋯ menu only. Check: note-blocks.test.mjs, notes_blocks.py `mentions_and_switcher`.)
- [x] L10 Outline view and backlinks panel. (S14) (A pane beside the note (⌃⌘O, remembered): headings with the current one marked, filter and folding; Backlinks lists notes that link, embed or mention it with the line (`notes.backlinks`). Check: notes_blocks.py `mentions_and_switcher`, MCPNoteBlockTests.)
- [x] L11 Visual revision diff; restore one paragraph. (S14) (NoteRevisions.swift pairs paragraphs (`notes.revisionDiff`), note-diff.sys.mjs marks changed words; Restore Paragraph / Remove per change (`notes.restoreParagraph`, undoable). Check: NoteStructureTests, MCPNoteBlockTests, notes_blocks.py `revisions`.)
- [x] L12 Focus mode (typewriter, dimmed), status line (words, reading time, last edit). (S14) (Focus Mode keeps the caret line mid-window (instant under Reduce Motion) and dims the rest; the footer reads "601 words · 3 min read · Edited 2m ago". Check: notes_blocks.py `focus_status_templates`.)
- [x] L13 Templates with variables. (S14) (`{ask:Client}`, `{ask:Owner=Me}`, `{ask:Priority|High|Low}`, `{date+7}` (note-templates.sys.mjs, NoteTemplates.swift); a sheet asks before inserting or creating from a template; new Client kickoff template. Check: note-blocks.test.mjs, NoteStructureTests, notes_blocks.py.)
- [x] L14 Tasks with due dates in Today and to Reminders. (S14) (`- [ ] Task 📅 2026-12-12 14:00` (or `due:`); chips Today/Tomorrow/Overdue with a date popover; Today's Due list with Done; Send to Reminders via EventKit (`notes.tasks.remind`): macOS asks once, a No says where to change it and opens the Reminders privacy pane; tests stand in for macOS (`LIMA_TEST_REMINDERS`). Check: MCPNoteBlockTests (fake sink, allowed and denied), notes_blocks.py `due_dates` both ways. Needs a person: the real macOS Reminders prompt and a reminder appearing in Reminders.)
- [x] L15 MCP: every new note capability (blocks, embeds, columns, math, tables, views, mentions, tasks, templates, revisions, outline, backlinks, scripts as text) readable and creatable through the notes tools, schemas and docs updated. (S14) (notes_get `structure`; notes_create `template`, `variables`, `blocks`; notes_append `blocks`; new notes_outline, notes_backlinks, notes_tasks, notes_templates, notes_revisions, notes_restore_paragraph; the dialect in the markdown fields; mcp-server.md, bridge-v1.md, notes-canvas-parity.md and site/help updated. Check: MCPNoteBlockTests, MCPServerTests, mcp_client.py.)

### M. Notes scripting
- [ ] M1 Sandboxed engine (QuickJS in WebAssembly in a worker), no access by default, time and memory limits. (S15)
- [ ] M2 Per-note permissions in plain words (read tables, fetch from a host, clipboard). (S15)
- [ ] M3 Custom formula functions usable in tables. (S15)
- [ ] M4 Script blocks with declarative controls (button, slider, input, chart, table). (S15)
- [ ] M5 Triggers: open, button, table change, schedule via Automations. (S15)
- [ ] M6 Approved data sources (JSON APIs). (S15)
- [ ] M7 Shared notes arrive with scripts paused. (S15)
- [ ] M8 Script editor (autocomplete for the `lima` API, inline errors, console, history) and a script library in the slash menu. (S15)

### N. ⌘I page inspector
- [ ] N1 Lima panel replaces Page Info: overview (security, who it talks to, weight, storage, health). (S16)
- [ ] N2 Sections: network, console, page data, technology, permissions and storage, media. (S16)
- [ ] N3 Exports: HAR, console, page data JSON/CSV, offline HTML/PDF/full screenshot, accessibility summary. (S16)
- [ ] N4 Diagnostics bundle zip, previewed, attachable to Report Issue; exports strip cookies, auth headers and form contents by default. (S16)
