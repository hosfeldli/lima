# Sidebar-first Lima (Zen + Orca)

Supersedes the dashboard/card UI from `unified-architecture.md` (§ AI workspaces, UI simplification).
Rule: **every Lima object is a tab or a folder in Zen's sidebar, and every tab does one job.** There are no
dashboards, card grids or Home page.

## Browse and Workspaces

Lima has two primary spaces, both real Zen Spaces, switched by **Browse | Workspaces** below the window controls
(`LimaSidebarSwitcher`). Browse holds your tabs, folders and Essentials. AI workspaces live in Workspaces
(`LimaSpaces`, `lima.spaces.ai`), which hides Essentials.

- Making a workspace never changes your space. Zen's `addTab({ zenWorkspaceId })` switches space even for a background
  tab, so Lima adds the tab first and then calls `moveTabToWorkspace`.
- **Workspaces already in Browse** move only if you choose. `LimaSpaces.offer` opens the review
  (`about:lima?view=layout`, `REVIEW_PAGE`) once, and only if `plan` finds something. Any page can link to it.
  `lima.spaces.review` is empty, `shown`, `later` or `done`. Closing the page counts as Not now. Settings → Sidebar
  leads back to it. Only that page can call `layoutMove`.
- A folder holding only workspaces moves whole. A unit has a `reason`, and isn't chosen for you, if it's in a folder
  with your tabs, holds your own folders, or is outside Browse's main Space (`ui/layout-review.sys.mjs`).
- `move` first saves where each thing was, with its folder and neighbours, as `lima-spaces-backup-*.json` in the
  profile. If that fails, nothing moves. The file says `moving` until the session and `lima.spaces.movedWorkspaces`
  are saved, then `done`. If Lima stopped in between, `recover` finishes the move at the next start. It moves the same
  folders, only if they still hold the same workspaces, so nothing is copied. Anything else waits for the review.
- Settings → Sidebar also lists what moved and can put it back (`review`, `restore`). A workspace that has moved is
  never suggested again. If Lima closed before saving the new Space's ID, `prepare` finds that Space by its name and icon.
- Run `browser/tests/layout_restart.py build/Lima.app` to check this across real restarts, a crash and a second window.
- `flattenSidebar` merges Zen's other containers into Browse, unless you have used Spaces controls. It never merges
  Workspaces. Any Spaces of your own stay, and Browse returns to the last one you used.
- **Notebook**, a row under the switcher in both spaces, opens every note. Lima doesn't add tabs for a workspace's
  notes. The ones it used to add close once per workspace (`lima.notebook.tidiedWorkspaces`) if they're unloaded, not
  selected and in the Notebook. The workspace keeps the notes.
- A closed workspace folder shows one page: the one you're on, or were last on. Open the folder to see the rest.

## What lives in the sidebar

```
✦ Launch research            ← AI workspace = Zen folder. The ✦ is the folder icon; click it → Chat.
  ✦ Chat                     ← the workspace agent's conversation (one job: talk to the agent)
  ⌨ Terminal                 ← Orca-style: file tree of the workspace directory | shared terminal
  ▸ Tabs                     ← sub-folder: web pages the agent opened (and any you drop in)
  ▸ Images                   ← sub-folder: workspace Image Studio documents
  ▸ Agents                   ← sub-folder, appears when the agent spawns helpers
    ✦ pricing-scout          ← temporary agent = sub-folder: its Chat, and (on demand) its Terminal + pages
```

Creation is in one place, twice: the **＋** at the left of the bar between saved and open tabs (`zenCreateNewPopup`) and **right-click** on the sidebar
(empty area, a folder, or a tab): New Tab · New Note · New AI Workspace (· from Folder…).
Right-clicking a folder creates the item inside that folder.

## Sidebar chrome

- **Tabs bar** (Zen's `.pinned-tabs-container-separator`, between saved and open tabs; `sidebar-cleanup.css`): **New tab**,
  whose chevron opens the create menu, and **Clean up**, whose chevron has Smart Cleanup, Review Suggestions, Undo Last
  Cleanup, and Clear for temporary tabs, the folder or workspace around your tab, and the whole Space. It stays even with no open tabs. Private windows have no Clean up and keep Zen's Clear. The broom
  sweeps once, and shows a check only if something changed.
- **Clear** closes the current Space's temporary tabs, except ones in use: the tab you're on, and tabs with sound,
  sharing, unsaved input, an agent or a download under way. Downloads are matched to tabs by the page they came from,
  so a site that hides its referrer can't be matched. Undo and Browsing Rewind bring tabs back.
  **Clear Tabs…** on a folder or workspace asks first and closes only its web pages, not those of workspaces inside it.
  The whole Space is cleared from the review page, which lists what would close. It includes folders but not
  workspaces, and keeps pinned pages unless you untick that. Essentials always stay. Clear never removes a folder.
- **The review page** (`about:lima?view=cleanup&scope=`, `ui/cleanup.js`) starts with the folder or workspace around
  the page you were on. An empty `scope` means the whole Space. Suggestions (`ui/tab-cleanup.sys.mjs`) use only titles,
  addresses, last use and folders, start unticked, and each has a reason. Folder suggestions skip workspaces, folders
  that hold one, Lima's own folders and live folders. Only saved pages get shorter names, because a name stays when
  its page changes. Each suggestion has a key saying exactly what it would do. `applySuggestions` works them out again
  right before applying, and skips any that no longer match. Agents aren't given your folder suggestions.
- **Undo** (`LimaSidebarPlaces`) uses row IDs, because a closed tab or removed folder comes back as a new node. A run
  records each row's Space, folder, pin and neighbours before anything moves, then where each was left. It puts back
  only rows still in that container, so moves you've made since are kept (`kept`). Closed tabs come back unloaded, with
  their saved history, name and login container, unless you've already reopened them. What fails can be tried again.
  `moveRow` uses Zen's `zenHandleTabMove`, and announces folder moves Zen misses, so Zen's other windows follow.
  Zen shows each tab in every window. Cleanup protects a tab that's in use in any of them (`copiesOf`). Runs last until the window closes (30 at most).
  After that, Browsing Rewind can reopen closed tabs, but can't undo other changes.
- **Motion** (`LimaSidebarMotion`): `captureSidebar(win)` records the rows in view. Change the tabs, then call the
  function it returns to animate them from where they were (FLIP). Changes never wait for motion. Cleanup, Clear and
  Undo use it. Moves, pinning, Essentials and new folders are captured by wrapping the functions that make them, and
  changes in one frame play once. A tab that goes into a closed folder travels to it. A folder made around tabs uses
  Lima's motion (240 ms) instead of Zen's fade.
- **Zen's own motion.** Lima changes only the length of animations Zen has just started: opening a folder (180 ms),
  closing a folder (160 ms, and neither moves with Reduce Motion) and closing a tab (160 ms). If Zen changes them, Zen's
  own still play. Lima leaves opening a tab (120 ms, where its library exposes nothing safe to change) and dragging
  (100 ms, through a helper shared with other features).
- **Menu icons** (`icons/menu/`, generated) have no colour of their own, because menus follow macOS's appearance, not
  Lima's theme. Firefox's menus pass in the item's text colour. The fallback is pure black, which macOS should tint in
  its own menus. Use `MENU_ICON` for menu items and never add a `filter`.
  Firefox-drawn menus share one size (`sidebar-cleanup.css`) and a submenu delay (`ui.submenuDelay` in `lima.cfg`).
  macOS decides both, and its own accessibility settings apply, in menus it draws.
- **The broom** acts on one click, only on this Space's temporary tabs (the ones below the bar). It closes
  duplicates and finished sign-in or confirmation pages, unloads tabs unused for 14 days, then sorts the rest into a
  temporary group per category (`ui/tab-categories.sys.mjs`: Shopping, Development, Notes…, from the address alone).
  Loose tabs come first, then the groups in a fixed order. Undo reverses all of it. The groups are Firefox tab groups
  of unpinned tabs, never Zen folders (which hold saved tabs). They come back after a restart, and Clear includes
  them even when closed. New tabs join their category's group on the next sweep; grouped tabs stay put, and pages
  that fit no category stay loose. It never touches saved tabs, folders, splits or Essentials. Closing and unloading
  skip the tabs the review protects. The review (`about:lima?view=cleanup`) is also in the sidebar menu and search.
- **Essentials** hold up to 18 sites (`zen.tabs.essentials.max`): three rows of six at 260 px.
- **Settings** sits at the top right of the sidebar (`#zen-sidebar-top-buttons`, outside its customization target).
- **Rewind** (Back's arrow with an extra chevron, `marks/rewind.svg`) always sits just left of Back. It is an
  ordinary toolbar icon, so its size, colour and hover are Back's.
- **Lima's pages** (`ui/lima-pages.sys.mjs`) share one temporary tab. Each has a strip linking the others, and the
  Companion lists them all. A saved page, a page with unsaved text (`keepDraft`) and, for background opens, the page
  you're on are never replaced.
- **The toolbar's colour** follows the top of the page (`LimaWebSurface`): about 30 samples a second while it moves
  (15 once it has moved for 5 seconds, 4 when still or behind other windows), eased on every frame.
- Lima's buttons in Zen's customizable rows (Rewind, the footer shortcuts) use `keepInPlace`
  (`LimaSidebarLayout.sys.mjs`): they stay out of the saved toolbar layout, step aside during Customize Toolbar and
  return beside their anchor whenever the row changes.
- Hierarchy: 12 px per folder level. Sections are set apart by 6 px of space, not lines, and a guide shows only for the
  branch holding your tab or the one you're pointing at;
  folders medium weight, workspaces semibold, top-level workspace rows 40 pt (8 pt taller than a tab), helper agents 26 pt, notes 30 pt.

New workspace, Tabs, Images, and Agents folders start collapsed. Background additions preserve existing open and closed states and leave the selected tab in place. The workspace row opens Chat, and its chevron toggles the workspace contents. Folder glyphs follow the actual collapsed state.

Double-click a workspace row or choose **Focus Workspace** from its menu to show that workspace's tree. The **All**
breadcrumb restores the full sidebar. A summary appears after 700 ms of hovering over a workspace. It shows tabs,
notes, agents, current state, recent activity, and the next scheduled run when available. The summary opens
workspace activity or enters workspace focus. Both behaviors have toggles in **Settings → Sidebar**.

**Show Spaces controls** in **Settings → Sidebar** enables Zen's Space heading and switcher. Use the create menu
to add a Space and the workspace menu to move a workspace between Spaces. Hiding the controls preserves each
Space and its tabs.

## What belongs to a workspace

- **Links** (`WorkspaceResources`, collection `resource-associations`) connect notes and pages to workspaces. Each note
  has one copy and any number of links. Closing its tab keeps the link. `WorkspaceService.save` links notes that are
  new to a workspace, and helpers' notes link to the workspace that started them. Deleting a workspace removes its
  links, never its notes.
- Workspaces from earlier versions are linked once (`resources.migratedWorkspaces`). Saved workspaces aren't rewritten,
  earlier versions ignore the links, and a failure doesn't stop Lima opening. Agents can link only to their own
  workspace. Only you can unlink or pin.
- **Rows under a workspace's name** (`LimaWorkspaceExtras`) sit beside Zen's tab list, not in it, because Zen measures
  only that list. Agents at work always have a row: under their chat, in an open Agents folder, or here when those are
  closed. Their parents show too. Finished and disconnected agents are in History. **Last viewed** changes only when
  you choose or leave a tab. **Notes** opens the Notebook for that workspace.
- The Notebook's filter is `project=`. Any address with `workspace=` opens the project page.
- **Sharing a Browse tab** (tab menu → Lima → Share Tab with Workspace) lets that workspace's agent use the tab where it
  is. It covers that tab, on the site it was on (`isShared`), and is checked again right before each use. Helpers can't
  use shared tabs. Actions need the same approvals as on any workspace page.
- Workspace groups are ordinary folders in Workspaces.

## Overview pages, groups and workspaces without a chat

- A workspace's header opens its overview (`about:lima?workspace=ID`), and the chevron only opens or closes it. A
  helper's header still opens its chat. Overviews share one tab. The main chat's row is hidden only for helpers.
- **Recent activity** lists times Lima saved for chats, notes and schedule runs (`recentActivity`). It writes no summaries.
- A workspace can have no `conversationID`. `ensureMainChat` makes its main chat the first time you, a task or a
  schedule needs one. Callers at the same time get the same chat. Don't assume every workspace has one.
- **Put in New Group** puts a workspace in an ordinary Zen folder. Groups have no other record.
- **Duplicate Workspace** copies web pages, tab folders and links into a workspace with its own new folder. It doesn't
  copy files, messages, schedules or permissions. Linked notes aren't copied: both workspaces link to the same note.

## Chats

- Each of a workspace's chats has its own address and its own row in the sidebar, so the page has no row of chat tabs.
  Closing a chat's tab keeps the chat, and its row comes back the next time the sidebar updates. Only **Delete chat**
  deletes it. The reconciler closes no chat's tab until it has read that workspace's chats. Chats use a chat icon, and
  Pip is only in the header.
- Steps are saved apart from a reply's text, so a reply has one group of steps (`summarizeSteps`), not groups between
  its paragraphs. Lima adds reported line counts to the latest step, which can be the wrong file, so those aren't
  shown. The changes card gets its counts from Git, for everything since the last commit.
- New text is followed until you scroll up. Redraws keep your place, and **Jump to Latest** takes you back to the end.
- There's no context ring: Lima doesn't record any context use from the providers.

## Project files and page settings

- **The file explorer** (`about:lima?view=files&project=`, `ProjectFiles`) is only for you: agents can't call
  `project.*`. Each path's parent is opened with `O_NOFOLLOW_ANY` and the work goes through that open folder, so a
  folder swapped for a symlink never leads outside. Links are listed but never opened, and nothing is overwritten.
  The Trash and other apps need a path by name, so it's checked right before use. A very small gap remains.
- **Git** (`ProjectGit`) runs with fsmonitor, hooks, pagers and external diffs off, and without the user's own Git
  settings. Filters can't be turned off by name, so a repository that sets any up isn't compared. Counts are Git's own.
- **Page settings and drafts** (`page-prefs.sys.mjs`, `PagePrefs`) are kept by the runtime, encrypted, because about:
  pages have no localStorage. A page loads them before it draws, waits 800 ms at most, and never replaces what you've
  changed meanwhile. `pages.pref` events carry only the setting's name. Private windows don't use them.
- `bundle_ui.py` rejects renamed imports (`a as b`), which would break every page.

## Addresses from outside Lima

- Links from other apps and plain command-line addresses go to Mini Lima or, if a rule says so, the main window.
  Several at once open in order and share one Mini Lima (while **reuse** is on).
- `--new-tab A B` opens tabs in the main window, and `--new-window A B` opens one new window (`LimaCommandLine`, web
  addresses only).
- Zen's little window would take outside links first, so `disableSpaceRouting` overrides its routing. That has to run
  after the `lima-ui` substitution. `LimaStartup.failures` lists failed startup steps, and the smoke test requires it
  to be empty: `dump()` goes nowhere that early.
- Headless Firefox doesn't pass a second launch's addresses to the first. With Lima quit, use
  `browser/scripts/forwarding_check.py`, which opens real windows.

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

New Rewind previews follow the global and per-site thumbnail preferences at capture,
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

Working agents sit directly in **Agents**, with finished ones in **History · n** below them. When none is working,
there is one row, **Agents · n done**, with the finished agents directly inside (`#updateAgents`). Folders you
renamed keep your names.

## Moving to the current workspace format

Store format 2 (`StoreSchema`) has no workspace folder path that repeats its workspace's name. The upgrade runs the
first time the new runtime opens the store:

1. It saves a snapshot. Without one, nothing changes and the next start tries again.
2. It writes the new paths and the version in one transaction. To go back, restore the snapshot in
   **Settings → Data**.
3. The sidebar moves what's in the old folder up a level (`#liftRepeatedFolder`). They are the same folders, so
   icons, order, open state and tabs you added are kept, and tabs you moved elsewhere stay there.

"Done (n)" becomes **History**, and saved tabs with no address get one, as the sidebar loads.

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
| 5 · temporary tabs | No separate section. The broom sorts the tabs below the bar into temporary category groups. |
| 6–7 · states and nesting | Native selection, unloaded tabs and audio indicators remain distinct from Lima's agent edge. Workspaces signal approval, error and unread completion. Nesting starts at 12 px and compresses after four levels. |
| 8–9 · focus and summary | Focus changes only the sidebar. The 700 ms summary includes Focus workspace and View activity. |
| 10–11 · menus and organization | Short browser and workspace menus, native tab selection, tab grouping and Undo, move to a workspace, hover expansion and multi-tab Pip drafts are implemented. Finder attachments, workspace-to-workspace chat moves with permission review, and bulk archive/Undo for other move types remain open. |
| 12–13 · Spaces and appearance | Optional Spaces use Zen's tab containers. Width, density, domains, guides, close buttons, workspace color and background options are implemented. Separate browsing profiles per Space and custom section layout ordering remain open. |
| 14–16 · design system, utility placement and performance | Row sizes, indentation and sidebar width use the redesign measurements. Settings stays top right. Cleanup uses a push broom. The footer keeps the utility controls. Large trees defer drawing offscreen native rows while preserving their identities. |
