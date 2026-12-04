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
