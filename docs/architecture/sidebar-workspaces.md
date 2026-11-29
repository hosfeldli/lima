# Sidebar-first Lima (Zen + Orca)

Supersedes the dashboard/card UI from `unified-architecture.md` (§ AI workspaces, UI simplification).
Rule: **every Lima object is a tab or a folder in Zen's sidebar, and every tab does one job.** There are no
dashboards, card grids or Home page.

## What lives in the sidebar

```
✦ Launch research            ← AI workspace = Zen folder. The ✦ is the folder icon; click it → Chat.
  ✦ Chat                     ← the workspace agent's conversation (one job: talk to the agent)
  ⌨ Terminal                 ← Orca-style: file tree of the workspace directory | shared terminal
  ▸ Tabs                     ← sub-folder: web pages the agent opened (and any you drop in)
  ▸ Images                   ← sub-folder: workspace Image Studio documents
  ▸ Agents                   ← sub-folder, appears when the agent spawns helpers
    ✦ pricing-scout          ← temporary agent = sub-folder: its Chat, and (on demand) its Terminal + pages
▸ Notebook                   ← OneNote: sections are sub-folders, pages are note tabs
```

Creation is in one place, twice: the **＋** at the left of the bar between saved and open tabs (`zenCreateNewPopup`) and **right-click** on the sidebar
(empty area, a folder, or a tab): New Tab · New Note · New AI Workspace (· from Folder…).
Right-clicking a folder creates the item inside that folder.

## Sidebar chrome

- **Tabs bar** (the line between saved and open tabs, Zen's `.pinned-tabs-container-separator`): on hover it shows
  ＋ at the left (the create menu, which replaces the footer ＋ and Zen's "＋ New Tab" row), a push broom in the middle
  (Smart Tab Cleanup, `about:lima?view=cleanup`) and Zen's Clear at the right. The bar stays even with no open tabs.
- **Settings** sits at the top right of the sidebar (`#zen-sidebar-top-buttons`, outside its customization target).
- **Rewind** (Back's arrow with an extra chevron) always sits right after Back.
- Lima's buttons in Zen's customizable rows (Rewind, the footer shortcuts) use `keepInPlace`
  (`LimaSidebarLayout.sys.mjs`): they stay out of the saved toolbar layout, step aside during Customize Toolbar and
  return beside their anchor whenever the row changes.
- Hierarchy: 12 px per folder level with a hairline guide down each open folder (brighter while pointing at the folder);
  folders medium weight, workspaces semibold, top-level workspace rows 40 pt (8 pt taller than a tab), helper agents 26 pt, notes 30 pt.

New workspace, Tabs, Images, and Agents folders start collapsed. Background additions preserve existing open and closed states and leave the selected tab in place. The workspace row opens Chat, and its chevron toggles the workspace contents. Folder glyphs follow the actual collapsed state.

Double-click a workspace row or choose **Focus Workspace** from its menu to show that workspace's tree. The **All**
breadcrumb restores the full sidebar. A summary appears after 700 ms of hovering over a workspace. It shows tabs,
notes, agents, current state, recent activity, and the next scheduled run when available. The summary opens
workspace activity or enters workspace focus. Both behaviors have toggles in **Settings → Sidebar**.

**Show Spaces controls** in **Settings → Sidebar** enables Zen's Space heading and switcher. Use the create menu
to add a Space and the workspace menu to move a workspace between Spaces. Hiding the controls preserves each
Space and its tabs.

## Workspace layouts and sidebar appearance

Right-click a workspace to choose its layout or color. AI workspaces start with Grouped, which distinguishes
their first-level resource sections. Freeform shows the usual tree. Compact shortens rows and reduces indentation. The choices are saved per workspace
and follow it across windows and restarts. Layout changes preserve tab order, folder membership and disclosure.
Workspace colors accent the header and its branch guide.

Settings → Sidebar controls tab density, sidebar width, domain subtitles, folder guides, workspace background shading
(on by default: an expanded workspace sits on a faint 10 px container), and tab close button visibility. Compact, Balanced and Comfortable use tab rows of 26, 32 and 38 px.
The default width is 260 px and the width control accepts 200–360 px, using the same persisted window
width as the Zen splitter. Every profile is set to 260 px once (`lima.sidebar.widthReset`); later resizes are kept.
Each Space's scroll position is saved (`lima.sidebar.scroll`) and restored after session restore. Domain subtitles show for web pages when there is room and follow navigation.
Large trees defer drawing offscreen tab controls at 80 tabs by default. Native rows keep their positions for
scrolling and navigation. The setting can be toggled from the same pane.

## Sidebar organization

The browser tab menu offers pin/unpin, rename, move to folder, split view, snooze, send to agent, copy link
and close. The AI workspace menu offers a new conversation, note or tab, layout and color, workspace history
and other workspace actions. Drop one or more selected tabs onto the center of another tab in the same
workspace to group them. Drop on the edge to reorder. Hold over a collapsed folder to expand it.
The grouping notice's **Undo** restores the original order, folder membership and pin state.
Drop selected web tabs or notes on Pip to draft a request. Drop a web tab or note on a workspace header
to move it into that workspace.

Smart Tab Cleanup reports applied changes. Undo reloads tabs it unloaded, unpacks the folders it created, and
reopens tabs it closed. New Rewind previews follow the global and per-site thumbnail preferences at capture,
display, and save time.

## Rows, states and utilities

- Row heights (Balanced density): tabs and conversations 32, notes 30, research boards 32, folders 32,
  top-level AI workspaces 40, helper agents and provider subagents 26, Essentials tiles 38. Text 13 / 11.
- The selected row is a quiet tint with medium-weight text; no outline or shadow.
- A conversation with Autonomous mode on carries ⚡ after its name. The mark is on that chat's tab only.
- Hovering a tab shows Firefox's preview card (full title, address, thumbnail); Zen turns it off, `lima.cfg` turns it on.
- The bottom rail anchors Tools, Gmail, Calendar, Music, Scheduled tasks, Downloads and Dictation (each can be
  hidden or reordered in Settings → Sidebar). Settings stays at the top right (a deliberate exception to the
  design's §3.18).

## Where the AI is working

Every chat tab in a workspace can carry a provider-agent branch for the Claude Code, Codex or OpenCode
subagents that chat started, whether or not they use Lima's tools: "5 agents · 3 working", each agent with a
status dot (working, waiting, needs approval, completed, failed, disconnected) and nested children; finished
agents fold into **History**. Clicking an agent opens its detail page. See
[Agent tracking](agent-tracking.md) for the registry, activity, and available controls.

The runtime tracks one focus per workspace/agent and broadcasts `workspace.activity {id, surface, url}`:

| Agent is… | surface | Sidebar shows |
|---|---|---|
| reading/opening a page (`workspace_open_tab`, `workspace_read_tab`) | `tab` + url | that tab gets the copper edge indicator |
| running a command (`workspace_run`) | `terminal` | the indicator moves to the Terminal tab |
| writing a reply (stream deltas, no tool) | `chat` | the Chat tab shows a copper status dot |
| done | `idle` | nothing animates |

Rules: a tool call moves focus to its surface; text deltas move it back to chat; turn end → idle. Reduce Motion
keeps the indicators and pauses decorative motion.

## Agents (Orca's coordinator/worker, made visible)

`agent_spawn(name, task)` creates a **temporary** child workspace: same directory as its parent (no new folder),
its own conversation, and a terminal/tab folder only when it first needs one. `agents_status` lets the parent
check on them; the user checks by clicking the agent's Chat. A finished agent can be dismissed from its folder's
context menu (its conversation is kept, the folder goes away).

## The agent operates on tabs

`workspace_list_tabs` / `workspace_read_tab(url)` are answered by the browser, not guessed by the runtime:
the runtime emits `workspace.browserRequest {requestId, workspaceId, kind, …}` and the chrome replies with
`workspace.browserReply`. Page text comes from a content actor (`LimaPage`) that runs only on the parent's
request, so a page can never call into Lima.

## Search (⌘T)

⌘T, Zen's "New Tab" and ＋ → New Tab open **Lima Universal Search**, a 560 px floating panel over the current
page (`LimaSearchPanel.sys.mjs`; rules in `docs/spec/universal-search.md`). Row one is computed synchronously:
an explicit URL, otherwise "Search with <engine>" using the window's default (or private-default) engine.
Open tabs, Lima's index (notes, chats, apps, commands, files), workspaces and history/bookmarks run in
parallel with their own deadlines and merge into one ranked, de-duplicated list (`ui/search-ranking.sys.mjs`);
web suggestions arrive last, below it, and only when the browser's suggestion pref is on. Confident questions
add Ask Lima (an inline Quick Ask answer) and confident multi-step tasks add Delegate Task (a Companion
draft); neither ever runs by itself. ⌘↵ opens the query in AI Chat and ⌘⇧↵ sends it to the Companion. Link
previews continue to use Zen's Glance behavior.

Lima's first-run walkthrough is a full-viewport page (`ui/welcome.js`) with an animated scene per step. It offers browser data import and default-browser setup as optional steps. Import
opens Gecko's native migration dialog when selected. The default-browser step checks the system setting and
only requests a change when selected.

## Notes (OneNote)

Notebook folder in the sidebar mirrors the note bookmark tree (sections = folders, pages = notes). A note tab is
one page: title, created date/time, and a WYSIWYG body (headings, lists, to-dos, bold/italic/code, links) that
round-trips to the encrypted Markdown store. A note's tab and its title are one name: renaming the tab (F2, double-click) retitles the note, and retitling
the note renames its tabs in every window, loaded or not (`syncNoteTitles` in `LimaSidebarRows.sys.mjs`). Agent
tab names don't apply to note tabs; agents retitle the note instead. Agents write summaries with `workspace_note(title, markdown)`; the
note appears in the workspace folder and the Notebook.

## Dictation and music (ported from 4.x)

- Dictation: ⌃⌥D (4.x default) or the mic in the sidebar dock. Records 16 kHz mono in the runtime, transcribes
  on-device with the same `whisper-cli` + `ggml-small.en-tdrz` model 4.x shipped; the text goes into the focused
  note (or a new "Dictation" note), as in 4.x where dictation landed in Notes. The dock shows the recording pill
  (level, timer, stop/cancel) exactly while recording/transcribing.
- The calendar start reminder also offers a short meeting note. Its microphone button asks the user to confirm
  Apple Speech Recognition before recording. Apple may process that audio off-device.
- Music: the 4.x now-playing pill lives at the bottom of the sidebar: artwork, title/artist, play/pause; expand
  for progress and previous/next/DJ; scroll on it to change volume. One volume control, and clicking or dragging
  the pill never opens Spotify (spec v2 §10).

## Hypotheses → checks

| # | Hypothesis | Check |
|---|---|---|
| S1 | Every workspace/agent object is reachable from the sidebar alone | Marionette: create workspace, spawn agent, verify folder tree; no `?workspace=`/`?view=workspaces` pages remain |
| S2 | Indicator follows the agent | Runtime test: tool calls/deltas/turn-end produce tab→terminal→chat→idle; Marionette: attributes move between tabs |
| S3 | Agents can operate on real tabs | Runtime test of browser round-trip; live run: agent reads a page in its Tabs folder |
| S4 | ⌘T opens Lima Search, URL and web search stay first, and late results never move the selection | `source_smoke.py` drives the panel (keys, ARIA, focus); `browser/tests/search-ranking.test.mjs` covers ordering |
| S5 | Dictation matches 4.x | Whisper transcription test on a generated WAV; mic capture depends on macOS permission |

## Sidebar redesign audit

| Design sections | State |
| --- | --- |
| 1–3 · resource hierarchy and workspace container | Native workspace, browser, note, canvas, chat and folder identities are present. The main conversation opens from Pip. Browser pages and Studio files have their own sections. Scheduled tasks are available in Schedules. |
| 4 · layouts | Grouped emphasizes the built-in resource types. Freeform preserves manual order for core rows. Compact reduces row height and indentation. |
| 5 · temporary tabs | Excluded by design. |
| 6–7 · states and nesting | Native selection, unloaded tabs and audio indicators remain distinct from Lima's agent edge. Workspaces signal approval, error and unread completion. Nesting starts at 12 px and compresses after four levels. |
| 8–9 · focus and summary | Focus changes only the sidebar. The 700 ms summary includes Focus workspace and View activity. |
| 10–11 · menus and organization | Short browser and workspace menus, native tab selection, tab grouping and Undo, move to a workspace, hover expansion and multi-tab Pip drafts are implemented. Finder attachments, workspace-to-workspace chat moves with permission review, and bulk archive/Undo for other move types remain open. |
| 12–13 · Spaces and appearance | Optional Spaces use Zen's tab containers. Width, density, domains, guides, close buttons, workspace color and background options are implemented. Separate browsing profiles per Space and custom section layout ordering remain open. |
| 14–16 · design system, utility placement and performance | Row sizes, indentation and sidebar width use the redesign measurements. Settings stays top right. Cleanup uses a push broom. The footer keeps the utility controls. Large trees defer drawing offscreen native rows while preserving their identities. |
