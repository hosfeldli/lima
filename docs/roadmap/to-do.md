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
