# Lima 6 Design Brief

Dec 2, 2026. Verbatim copy of the brief that drives Lima 6. `lima-6-validation.md` tracks progress against it.

## Summary

Lima 6 is first and foremost a real Mac browser: every page, call, download, window and shortcut should work exactly as people expect from Safari, Chrome or Firefox, and feel faster. Camera, microphone and screen sharing must work on the first try for every site. On top of that solid base sit excellent tab organization, a first-class Notebook and practical built-in tools. MCP replaces the built-in AI harness as the integration layer, but stays out of sight until someone wants it.

One rule governs every change: nothing may make ordinary browsing more complicated. A person who opens Lima, types an address and switches tabs must never meet a new concept, setting or prompt they did not ask for. Power lives one step away, in the command palette, a right-click or a disclosure, never in the way.

This brief replaces the earlier simplification brief and starts from the code in 5.0.24. Work is ranked in this order: (1) camera, microphone and screen-sharing reliability, (2) real-browser function and feel, (3) tabs, folders and Cleanup, (4) the Notes editor, (5) the MCP platform and built-in tools. Anything that competes with (1) or (2) for time waits.

| | Lima 5 | Lima 6 |
|---|---|---|
| Camera and microphone | Signing changes and a repacked engine leave stale or misattributed macOS permissions | One app identity, correct usage strings, tested on every release |
| Browser feel | Zen behaviours plus Lima overrides (links routed oddly, ⌘G reassigned, extra pages) | Standard Mac browser behaviour everywhere; Lima adds, never replaces |
| Site permissions | Gecko prompts, no Lima-level overview | One clear prompt style, a per-site panel in the address field, a global list in Settings |
| Integration model | Built-in agents, Orchestrator, Autonomous mode | MCP server and client; no built-in agents |
| Organization | Folders over one hidden Zen workspace | Same model, made explicit and tested |
| Notes | contenteditable + execCommand editor | Structured editor with the same files and features |
| Tools | Spread across pages and the More menu | One front door: search and ⌘K |

## Design principles

Every proposal must pass the complexity test before it is built.

### The complexity test

1. Does a first-time user see anything new on screen? If yes, it must be removable without loss, or it does not ship by default.
2. Can the feature be reached in two steps or fewer from anywhere (⌘K, a right-click, or a utility-bar button)?
3. Does the simplest use of it need zero configuration?
4. Is the advanced use behind one disclosure, not a separate mode or page?
5. Can every change it makes be undone with one action?
6. Does it reuse an existing control instead of adding a new one?

### Principles

| Principle | What it means in practice |
|---|---|
| Browser first | Conventional browser behaviour always wins over a Lima convention. |
| One front door | Every tool, command, setting and MCP tool is reachable from ⌘K and universal search. |
| Simple surface, deep engine | A tool opens as one panel with sensible defaults; options appear only when you ask. |
| Forms, not code | Anything with parameters (an MCP tool, a formula, a folder rule, an automation) is shown as a plain form. Nobody writes JSON. |
| Preview, then act | Bulk or external actions show what will happen before they happen. |
| Undo everything | Organizational, note and MCP-initiated changes are reversible from one place. |
| Local first | Every core feature works offline, with no account and no external service. |
| Explicit trust | Outside software gets only what you granted, for as long as you granted it, and you can see what it did. |
| No background surprises | Nothing records, polls or runs while idle unless you turned it on. |
| Upstream when it works | Use Gecko and Zen behaviour wherever it is already reliable. |

Easy even when complex. A complex tool earns its place by hiding its complexity, not by documenting it. The pattern for every such tool is the same: a one-line entry (⌘K or search), a panel with the common case ready to run, a "More options" disclosure, and a result you can copy, save to the Notebook or undo.

## Where Lima stands and what happens to each feature

Lima 5.0.24 has already removed the browser-facing AI, workspace, Space and Terminal interfaces, restored Clear All with undo, fixed duplicate detection and added outbound MCP. Underneath, the native runtime still builds and starts the agent stack: LimaAgentSupervisor (about 3,900 lines, with Claude, Codex and OpenCode runners), chat, the Orchestrator, schedules, Autonomous mode, workspace services and an activity recorder that logs every macOS app you switch to. Lima 6 finishes that work and decides the fate of every remaining feature.

| Feature | Decision | Lima 6 direction |
|---|---|---|
| Core browsing | Improve | Highest priority; see Everyday browsing. |
| Tabs, folders, Essentials | Improve | One hierarchy, faster and more predictable. |
| Clear All and Cleanup | Improve | Keep one click; add the missing cleanup actions and a clearer review. |
| Universal search and ⌘K | Improve | Becomes the single front door to every tool and MCP tool. |
| Notebook | Rebuild the editor, keep the data | New editor foundation; same storage, revisions, canvas and formulas. |
| Image Studio, Vector Studio | Improve | One Image Studio with a simple default view. |
| Screenshot capture | Improve | Becomes Screenshot Studio with annotation. |
| Calculator, unit and recipe conversion | Keep | Answers inline in search. |
| Clipboard history | Keep, opt-in | Off until enabled; sensitive items excluded. |
| Formatter, password generator, emoji, audio controls | Keep | Reachable from ⌘K; no dashboards. |
| Browsing Rewind | Keep, simplify | Becomes "Recently closed and archived" inside History. |
| Mini Lima (links from other apps) | Keep, opt-in | A setting under Browsing; off by default. |
| Search-page cleanup (hide AI answers, ads, Shorts) | Keep | One toggle per item in Browsing settings. |
| Apple Passwords and passkeys | Keep | Unchanged. |
| Recipes (recorded browser actions) | Replace | Becomes deterministic Automations. |
| Outbound MCP client | Expand | The core integration layer. |
| Inbound MCP server | Expand | Full, permissioned capability set. |
| Built-in agents, chat, Companion conversations | Remove | Export to Markdown stays in Data & Backup. |
| Orchestrator, Autonomous mode, scheduled agent tasks | Remove | Replaced by Automations and outside MCP clients. |
| Workspace services and project files | Remove after migration | Files stay on disk; Studio gets its own file access. |
| Activity recording and weekly reports | Remove | Delete stored activity on upgrade, with an export first. |
| Messages read/send integration | Move to MCP | No longer built in. |
| Google Workspace integration | Move to MCP | Use the Google MCP server through Integrations. |
| Dictation | Remove | macOS Dictation already works in every text field. |
| Pip mascot | Branding only | Welcome, About and What's New. No reactions during browsing. |

## Real-browser feel

Lima should pass for a mature Mac browser before anyone notices it is anything more. A person moving from Safari, Chrome or Firefox should find every habit still works. Lima adds to standard browser behaviour; it never replaces it.

Remove Lima overrides that break habits. Audit every place Lima changes Zen or Firefox behaviour and keep only those that are clearly better. Known cases today: links from other apps routed through Mini Lima and Zen's space routing; aggressive tab unloading by LimaMemory; Lima pages that replace standard ones (new tab, downloads, settings) without matching their keyboard behaviour. Each override needs a one-line reason in the code or it goes.

| Area | Expected behaviour in Lima 6 |
|---|---|
| Windows | ⌘N new window, ⇧⌘P private window, ⌘` cycles windows, full-screen and Split View with macOS, window size and position restored on relaunch. |
| Tabs | ⌘T, ⌘W, ⇧⌘T restores the last closed tab or window, ⌘1–⌘8 jump, ⌘9 last tab, ⌃Tab and ⌃⇧Tab cycle, drag a tab out to make a window and back in to merge. |
| Address field (⌘L) | Shows the full URL when focused, a padlock and site name when not; Return navigates, ⌥Return opens in a new tab, Esc restores the URL. Autocomplete never changes what you typed while you type. |
| New tab (⌘T) | Cursor ready within 50 ms; typed addresses always navigate. |
| Loading | Visible progress in the tab row and address field, Stop (Esc or ⌘.) while loading, Reload (⌘R) and Reload Without Cache (⇧⌘R). |
| Navigation | ⌘[ and ⌘], two-finger swipe back and forward with the page preview, scroll position and form contents restored. |
| Zoom | ⌘+, ⌘−, ⌘0, pinch to zoom; zoom remembered per site; smart zoom by double-tap. |
| Find | ⌘F with match count, ⌘G and ⇧⌘G, ⌘E to use the selection. |
| Menus | A complete macOS menu bar (File, Edit, View, History, Bookmarks, Window, Help) with standard item names and shortcuts. |
| Context menus | Standard browser items first and in the usual order (Open Link in New Tab, Copy Link, Save Image, Look Up, Translate, Inspect). Lima items sit together at the bottom, at most three. |
| Site information | Clicking the padlock opens one panel: connection security, and this site's camera, microphone, location, notifications, pop-ups, autoplay and cookies, each with a switch and a Reset. |
| Downloads | Progress in the toolbar, a panel with pause, retry, open, reveal in Finder, and clear; a download never blocks the page. |
| History and bookmarks | ⌘Y history with search and Recently Closed; ⌘D bookmark with folder picker; import from Safari, Chrome, Arc and Firefox. |
| Printing and saving | ⌘P with preview, Save as PDF, ⌘S Save Page As. |
| Media | Media keys and Now Playing control the active tab; mute from the tab row; picture-in-picture; autoplay blocks sound by default. |
| Reader view and PDFs | Reader button in the address field; PDFs open in Gecko's viewer. |
| macOS integration | Default-browser prompt only from Settings, Share menu, Handoff, Services, system Dictation and spellcheck in every text field, Apple Passwords and passkeys. |
| Extensions | Firefox add-ons install and update normally; pinned extension icons in the toolbar. |
| Errors | Standard, readable error pages with a Try Again button. |

Keyboard shortcuts. The standard set above is never reassigned. Lima's own additions are ⌘K for commands, ⌥⌘N for a Quick Note and ⌥⌘S to save to the Notebook (⇧⌘S stays Firefox's screenshot shortcut). Every shortcut can be changed in Settings → Shortcuts, with a conflict warning before saving.

How it should feel. No flicker when switching tabs or windows. No layout shift in the sidebar while pages load. Keyboard focus always lands where the user expects. Animations are short and never delay input. The right side of the page stays clear: no permanent panel there.

Browser-parity suite. Every behaviour in the table becomes an automated test in the packaged-browser smoke run, executed on each Zen bump and each release. A failing parity test blocks the release.

## Camera, microphone and screen sharing

A site that asks for the camera or microphone must get a clear prompt and working devices on the first try, and keep them for the whole call. This ships as a 5.0.x fix before the rest of Lima 6. (Signing, entitlements, usage strings, release check, reset button and call protection were implemented on the `lima6` branch; see `lima-6-validation.md`.)

The experience:

- One clear prompt. "meet.google.com wants to use your camera and microphone", with device pickers and a live preview, and Allow Once, Always Allow, Don't Allow.
- macOS blocks it? The prompt says so in plain words, opens the exact System Settings pane, notices when access is granted, and continues without reloading the page.
- Always visible when in use. A camera, microphone or screen indicator on the tab row and in the address field. Clicking it mutes the camera or microphone for that tab, switches device, or stops sharing.
- Per-site control. The site panel (padlock) lists camera, microphone and screen with Allow, Ask, Block and a remembered device.
- Screen sharing. Uses the macOS window and screen picker. Screen Recording permission is asked only on the first share.
- Device changes. Plugging in a USB camera or switching to AirPods updates the picker and the live call without a reload.
- Never unload or throttle a tab with an active call, or for 10 minutes after one ends.

## Signature features: power and visual language

Lima's unique features should feel like one family: quiet until used, unmistakably Lima when they act, and always reversible.

| Element | Rule |
|---|---|
| Chrome | Keep the current neutral palette: white content, light-gray sidebar, graphite text and controls, light and charcoal themes from the same tokens. |
| Signature accent | One accent colour (a muted lime) used only when a Lima feature acts: the broom while working, a matching folder rule, the capture flash, the Undo button. Never on page content, never decorative. |
| Shapes | 8 px corners on rows and controls, 14 px on panels and popovers, hairline separators instead of cards. |
| Icons | One 16 px line set with a single stroke weight; Lima features share a family (broom, sweep, capture, gather, rule). |
| Feedback | One toast style for every Lima action: what happened in a few words, a count, and Undo. Bottom of the sidebar, 6 seconds, never stacked more than two. |
| Motion | Four named moves: gather, sweep, capture, return. 140–220 ms, interruptible, still under Reduce Motion. |
| Empty states | One plain sentence and one action. No illustrations except Pip in Welcome, About and What's New. |

| Feature | Power | Look and motion |
|---|---|---|
| Clear All | One click clears every temporary tab while protecting calls, downloads, playing media and unsaved forms. Sessions come back from History → Recently Cleared, even after restart. | Rows sweep up as one block; toast "18 cleared · 2 kept · Undo". Kept tabs show a small lock for a moment. |
| Cleanup and grouping | Closes duplicates, groups related tabs with sensible names, files tabs into folders whose rules match, learns from manual moves. Review Cleanup previews every change. | Broom tints with the accent while working; tabs gather; group names fade in last. Review shows before and after side by side. |
| Folders and rules | Any folder can carry a rule (site, URL pattern, title) with a live preview of matching tabs. | Small accent dot on the folder; a matching tab briefly highlights the folder as it lands. |
| Command palette (⌘K) | Every action, setting, tool and MCP tool in one list. Commands with inputs open an inline form; context ranks commands. | Same 560 px panel as search. Form expands in place. Results with Copy, Save to Notebook, Undo. |
| Save to Notebook | Captures selections, pages, articles, images, code, PDFs, tab groups with sources, into Inbox or appended to a note. | Thumbnail travels to the Notes button, which pulses once. Toast offers Open Note. |
| Interactive notes | Live calculators, sliders, dropdowns, charts; formulas built by picking values. | Quiet form fields; results larger, accent only while recalculating; errors in words. |
| Canvas | Notes, images, links and calculators on one board with snapping and guides. | Faint dot grid; graphite connectors; accent outline on selection. |
| Screenshot and Image Studio | Capture region/window/full page, annotate, redact, crop, convert, trace locally. | Tray and canvas, one toolbar, finishing actions in the same corner. Capture flash uses the accent. |
| Browsing Rewind | History, Recently Closed, Recently Cleared, Archived in one searchable timeline. | Vertical timeline grouped by session, favicon stacks. |
| Search-page cleanup | Hides AI answers, ads and Shorts per item. | No badges on the page. Accent tick in the site panel. |
| MCP tools and activity | Any connected tool becomes a form in ⌘K; every outside call logged with Undo. | Tools look like built-in commands with the connection as a quiet suffix. |

Teach each feature once, when useful (the broom after 15 temporary tabs, Save to Notebook after first copy, Folder Rules after the second similar drag). Every feature is listed in ⌘K with a one-line description.

## Tabs, folders, Clear All and Cleanup

One organizational model with five words: Essentials, Pinned tabs, Folders, Tabs and Groups. Folders and pinned tabs are kept; tabs and groups are temporary. Archive lives in History.

Sidebar, top to bottom: window controls, search, Essentials, pinned tabs and folders, temporary tabs and groups, New Tab, utility bar (Notes, Downloads, History, More). Empty sections take no space and show no heading.

Folders:
- Creating a folder asks only for a name.
- Select tabs, right-click, Group Tabs or Move to Folder. Dragging a selection onto a folder does the same.
- Folder menu: New Tab in Folder, Rename, Keep / Make Temporary, Move to Folder, Close Folder, More. Colours, icons, merge, flatten, archive and Folder Rules under More.
- Folder Rules: domain, URL pattern or title contains. Editor previews matching open tabs before enabling.
- Dragging tabs from the same site into a folder twice offers once, inline, to remember a rule. Declining is permanent for that site.

Clear All:
- On the Tabs section header, visible when temporary tabs exist.
- Closes temporary tabs and groups in this window. Keeps Essentials, pinned tabs, folders and protected tabs.
- Protected: current tab, playing media, sharing camera/screen, downloading, unsaved form input, split view, still loading.
- Toast "18 tabs cleared · 2 kept · Undo" restores order, groups, names, containers. Sessions in History → Recently Cleared across restarts; private windows keep undo in memory only.
- "Close Temporary Tabs in All Windows…" only in ⌘K, with confirmation.

Cleanup (the broom). One click does the safe things; the arrow offers the rest.

| On one click | Offered in Review Cleanup |
|---|---|
| Close exact duplicates (same container, same URL minus tracking params) | Archive tabs idle for 14 days |
| Close blank, never-used new tabs | Close sign-in and confirmation pages you have left |
| Group 2+ related temporary tabs into named groups | Shorten long titles |
| Remove empty temporary groups | Merge duplicate folders |
| File tabs into folders whose rules you enabled | Unload heavy background tabs |

Cleanup never touches tabs you arranged by hand, revalidates each change before applying it, and returns one toast with Undo. No generic group names such as "Miscellaneous"; ambiguous tabs stay put.

Motion: open/close 140 ms, move 180 ms, group and Clear All 220 ms, undo 200 ms. Batch moves animate as one block, interruptible, follow Reduce Motion.

## Search and the command palette

Search is where you go somewhere; ⌘K is where you do something.

Search (⌘T, ⌘L):
- Ranks: exact URL/domain, open tab, frequent site, bookmark, history, note, web suggestions.
- Shows 6 results at first; more load on scroll.
- Results never reorder while arrowing through them.
- Instant answers as the top row: calculations, unit and currency conversion, time zones, colour values.
- Scopes available but never required: @tabs, @notes, @history, @bookmarks, @files, @apps, @clipboard, @mcp. Typing @ shows them.

Command palette (⌘K):
- Every action is a plain sentence: "Clear All Tabs", "Group Selected Tabs", "New Note", "Capture Screenshot", "Convert Image to PNG", "Format JSON", "Create GitHub Issue".
- Each shows its shortcut and a one-line description, and accepts aliases ("tidy" finds Cleanup).
- Commands needing input open a small inline form with defaults. Return runs; ⌘Return opens the full panel.
- MCP tools appear once connected, named by what they do, with the connection as a quiet suffix ("Create Issue · GitHub").
- Recent and pinned commands show first when empty.
- Settings are searchable: "tab previews" offers the toggle itself.
- Context: selected text, a selected tab group, or an image under the pointer ranks matching commands first.

## Notes

Keep the data model (encrypted storage, revisions, attachments, relationships, canvas data, the deterministic formula engine) and get a new editor foundation. Today's editor is one contenteditable area driven by document.execCommand.

Editor foundation: a structured editor (ProseMirror, or Lexical if bundle size wins) with a schema mapping one-to-one onto today's note format, so existing notes open unchanged. Behind a setting for one release, then the default.

| Behaviour | Target |
|---|---|
| Typing latency | Under 16 ms at 50,000 words |
| Undo and redo | One history per note, grouped by word, across formatting and blocks |
| Paste from the web | Keeps headings, lists, links, tables, images; drops site styling |
| Markdown | #, -, [], >, triple backticks convert as you type; ⌘/ toggles source view |
| Autosave | Every change, off the main thread, never moves the cursor |
| Find in note | ⌘F inside a note searches the note |
| Recovery | Version history and Trash for 30 days |
| Export | Markdown, PDF, HTML, plain text |

- New Note (⌥⌘N anywhere) opens a blank note with the cursor ready. First line becomes the title.
- Notebook sidebar: All Notes, Favorites, Recent, Folders, Trash. Templates, Daily Notes, Archive appear after first use.
- Any note can be pinned to the browser sidebar like a tab.
- Slash menu: Heading, Checklist, Table, Image, Code, Quote, Link to Note, Calculator, Chart first, then search.
- Interactive notes keep inputs, sliders, switches, dropdowns, named values, formulas, dates and charts, made easy by a visual builder. Errors in words, circular formulas refused, no arbitrary code.
- Canvas stays a note type. Smooth pan/zoom, guides, snapping, connectors, grouping, drop from sidebar. 60 fps with 500 cards.
- Save to Notebook: ⌥⌘S and one right-click item. Inbox by default; ⇧ picks a note to append to. Text → text and source link; page → title, URL, reader text; image → image and source; code → code block with language; PDF → attachment; tab group/folder → list of links.

## Built-in tools

Every tool: open from ⌘K, search or right-click; one panel with the common case ready; "More options"; finishing actions Copy, Save and Save to Notebook. Tools load on first use.

| Tool | Simple by default | More options |
|---|---|---|
| Calculator | Inline in search | Units, currencies, dates, percentages, history |
| Image Studio | Crop, resize, rotate, convert, compress | Batch, background removal by colour, transparency, vector trace, SVG editing |
| Screenshot Studio | Region, window, visible page or full page; opens into the editor | Arrows, shapes, text, highlight, blur and redact, multi-monitor |
| Formatter | Detects JSON, XML, HTML, CSS, SQL or Markdown and formats | Minify, JSON↔YAML, escape, encode, sort keys, diff |
| Clipboard | Off until enabled; ⌘K → Clipboard | Pin, expiry, excluded apps |
| Password generator | One strong password, copied | Length, symbols, passphrase |
| Emoji and symbols | Search by name | Skin tone, recent, symbol sets |
| Audio | Output device and media controls | Per-tab volume |

Automations replace Recipes and scheduled agent tasks: a deterministic list of steps, never a model. Trigger: command name, shortcut, time, or opening Lima. Steps: open a folder, open URLs, create a daily note from a template, run Cleanup, run Clear All, run an MCP tool with saved inputs, copy a result. Run once to preview, then save. Live under Settings → Integrations and in ⌘K. An MCP step uses existing grants and never widens them. A failed step stops the run and says which and why.

## MCP platform

Lima no longer runs, supervises or prompts models. It serves its browser, notes and tools to any MCP client, and hosts MCP servers you connect so their tools run from ⌘K as forms. A person who never opens Integrations never sees the word MCP.

### Lima as an MCP server (inbound)

Off until Settings → Integrations → "Let apps connect to Lima". stdio via `lima-mcp` (installed into a client with one click) and Streamable HTTP on localhost with a per-connection token. Protocol 2025-06-18, older negotiated.

| Area | Tools | Resources | Default grant |
|---|---|---|---|
| Tabs | list, open, close, switch, move, group | open tabs, folders | Ask on first use |
| Navigation | navigate, back, forward, reload | — | Ask on first use |
| Page content | read text, read selection, read article, screenshot visible area | current page | Ask per site |
| Organization | create folder, rename, group, Cleanup preview, apply Cleanup | cleanup proposal | Ask; bulk close always confirms |
| Notes | search, read, create, append, edit, link | notes, folders | Ask per note or folder; read and write separate |
| Canvas | add card, connect, move | canvas notes | Same as Notes |
| Bookmarks and History | search, add bookmark, restore session | recently closed | Ask; History separate |
| Tools | calculate, convert, format, image convert/resize, generate password | — | Allowed |
| Files | read, list | chosen folders | Only folders you pick |
| Clipboard | read recent text | — | Ask; never images or files |
| Never available | passwords, cookies, private windows, shell commands, Lima settings, updates | — | Hard denial |

Lima offers prompts ("Summarize this page into a note", "Organize my tabs"), supports elicitation through a Lima sheet, and declines sampling.

### Lima as an MCP host (outbound)

Settings → Integrations lists connections and Add Connection: (1) curated directory (GitHub, Linear, Notion, Google Drive, Slack, Filesystem, Postgres); (2) paste a remote Streamable HTTP URL, OAuth in a sheet, tokens in Keychain; (3) local stdio command under "More options", approved once, re-asked if the binary changes.

Each tool appears in ⌘K and @mcp, with a form generated from its input schema: text fields, enum dropdowns, boolean toggles, date pickers, file pickers, repeatable rows for arrays, nested sections for objects. Required fields first, the rest under "More options". Results as text, tables or images with Copy, Save to Notebook and Undo where supported. Tools can be pinned, given a shortcut, saved with presets, or used as Automation steps.

### Trust and permissions

- Grants are specific: one connection, one capability, one scope, with duration once, session, or always.
- Hard denials cannot be granted by prompt, setting or automation.
- Prompts say exactly what: "Claude wants to read the page github.com/… Allow once / Allow for this site / Don't allow."
- Every call logged per connection for 30 days: time, tool, target, result, with Undo for reversible actions.
- One switch revokes a connection, ending live sessions immediately.
- Private windows are invisible to MCP.
- Bulk actions (closing more than 5 tabs, editing more than 3 notes) always preview first.

## Privacy, permissions and data

- Activity recording ends. On upgrade, one notice offers a Markdown export, then deletes stored activity and stops the 15-minute report timer.
- Clipboard history opt-in; skips password managers and concealed items; 7-day expiry unless pinned.
- macOS permissions asked only in context. Old prompts mentioning agents and the ⌘G grammar helper are removed.
- Private windows: no Recently Cleared records, no search index entries, no MCP visibility.
- Settings → Privacy & Security lists every grant, every macOS permission, and what Lima stores, each with Revoke or Delete.
- Data & Backup: encrypted backups, Markdown export of notes and old AI conversations, import from Safari, Chrome, Arc and Firefox.

## Visual design, settings and onboarding

| Element | Specification |
|---|---|
| Sidebar | 248 px default, resizable 200–360 px |
| Tab rows | 32 px, 6 px corner radius |
| Text | System font; labels 13 pt, section labels 11 pt muted |
| Icons | 16 px, one stroke weight, shared colour tokens |
| Popovers and sheets | 12 px radius, minimal shadow |
| States | Normal, hover, selected, disabled, destructive defined once |

Icons use context-fill tokens, never separate light and dark files. Remove leftover styles from removed features (sidebar-spaces.css and agent/chat rules in prism.css and lima.css).

Settings keeps ten categories: General, Appearance, Browsing, Organization, Notes, Shortcuts, Integrations, Privacy & Security, Data & Backup, About. Each page shows about five common settings; the rest under "Advanced". Every setting searchable from Settings and ⌘K.

Onboarding: three screens under a minute: Welcome, Import (skippable), Start Browsing. Tips taught once in place; dismissed tips never return. Pip on Welcome, About and What's New only.

## Architecture and performance

The native runtime shrinks to the services Lima 6 uses, each reachable through one capability registry serving the browser, ⌘K and MCP alike.

Retire (after migration steps are verified): the LimaAgentSupervisor target and tests; in LimaRuntime: Orchestrator, OrchestratorRuntime, Autonomy, AgentTracking, Schedules, Workspaces, WorkspacePrompts, WorkspaceChats, WorkspaceActivity, WorkspaceLayout, ChatResources, Briefing, Messages, GoogleWorkspace, Dictation, ExecutionProcesses, and chat.* handlers; LimaContext activity recording and the weekly report timer; the approval-card path in ActionApproval and WorkspacePrompts; Firefox ML features beyond those already locked.

Keep with independent entry points: notes and search, encrypted storage, clipboard, image and vector studio, Browsing Rewind storage, MCP server, MCP connections, updates and backups. Studio gets its own file access.

Wrap every gZenWorkspaces call in one module with a test suite run on each Zen bump.

| Operation | Budget |
|---|---|
| Search panel visible | under 50 ms |
| First local results | under 75 ms |
| Tab switch overhead | under 50 ms at 200 tabs |
| Cleanup analysis | under 100 ms at 500 tabs |
| Open a note | under 150 ms |
| Note keystroke | under 16 ms at 50,000 words |
| Sidebar animation | 60 fps at 200 tabs |
| MCP call routing overhead | under 20 ms |
| Warm launch | under 1 s |
| Idle CPU, runtime included | under 0.5% |
| Runtime memory at idle | under 80 MB |

The runtime starts lazily and exits when no window and no MCP session uses it.

## Roadmap and open decisions

Five phases, each leaving Lima buildable and usable. Camera/microphone fix first as 5.0.x. Phase 2 also rewrites PRODUCT.md, AGENTS.md, README.md and the website.

Open decisions:
1. ProseMirror or Lexical for the Notes editor.
2. Curated in-app MCP directory or the public MCP registry.
3. Whether local stdio servers run in a macOS sandbox profile by default.
4. Whether Mini Lima stays, or links from other apps open as normal tabs.
5. Upgrade path for users who relied on built-in agents: a one-time sheet pointing them to connect their AI client over MCP.

## Amendments (Dec 2, 2026)

- Zen is the behaviour baseline. Where Zen differs from stock Firefox or Safari, Zen's behaviour wins. Remove Lima overrides that diverge from Zen without a clear reason.
- ⌘Space does the same as ⌘T. macOS reserves ⌘Space for Spotlight, so it reaches Lima only when that system shortcut is changed.
- Image Studio and Vector Studio are removed. Existing files stay on disk. Plain screenshot capture stays.
- Focus is browsing and what makes Lima special: tabs, folders, Cleanup, Clear All and the Notebook. Utilities stay lightweight.
