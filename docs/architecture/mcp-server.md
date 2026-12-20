# Lima's MCP server

Lima can serve your tabs' titles and addresses, notes and canvases to AI apps such as Claude Desktop, Claude Code, Codex, OpenCode and Cursor over the [Model Context Protocol](https://modelcontextprotocol.io). Apps **read** and **create** (decided 2026-12-04): they read the titles and addresses of tabs, bookmarks, history and Browsing Rewind, and notes, never what a page holds (decided 2026-12-08), and create or edit notes, canvases and research boards. Since 2026-12-18 (Liam: "allow the MCP to manage file structures") they may also **arrange**, under their own switch that is off by default: move a tab into a sidebar folder, make and rename sidebar folders, move and rename Notebook folders, and arrange files inside folders on the Mac you choose (see "Arranging" below), each change with a toast, Undo and a line in Activity. Under a second switch they may read a page's **key sentences** (`pages_summary`, an extractive summary: quoted sentences, nothing generated). They still never control the browser: no opening, closing, switching, reloading or clicking tabs, no Cleanup, Clear All, automation runs or settings changes, no files outside the folders you choose, and nothing deleted. This page lists everything the server offers, for people setting it up and for developers building on it. The wire contract is in [bridge-v1.md](../../protocols/ipc/bridge-v1.md) ("Apps that connect to Lima").

## Turning it on

One switch decides (decided 2026-12-04, round 6, replacing 6.1.0's sign-off per app): **Settings → Integrations → Let AI apps use Lima**, off by default. Turning it on shows one disclaimer sheet (`disclaimerSheet` in `ui/mcp-access.js`, text from `mcp.access.disclaimer`): what any connected app can do (read tab titles and addresses, notes and history; create and edit notes, canvases and boards) and what none can ever do (control the browser, reach files, passwords, cookies or private windows), with one button, **Turn On**. Then it's simply available: any app installed anywhere can connect while the switch is on, and nothing asks again. **What apps can do**, under the switch, opens the same sheet with **Done**.

Moving from 6.1.0 (`MCPAccess.migrate`, once): if the switch was on, or was never set while an app was signed off or held a grant, the switch starts on and its disclaimer counts as accepted; a switch you turned off stays off. An app whose lasting grants were narrower than everything (a preset) keeps that as its limit under Advanced. Grants are gone; the program that connected for an app is read (`MCPCaller.swift`), shown under Advanced as "signed by Anthropic" or "through node", and decides which record the app is (see "Who an app is" below).

Settings → Integrations is three parts, top to bottom, then Advanced:

| Part | What it shows |
|---|---|
| The switch | On or off, with "Apps can read and create. They can't control your browser." and **What apps can do** |
| Connected apps | One row per app (its two-letter mark, name, "Last used 2 min ago" or "Connected now", **Disconnect**). Clicking a row expands its last 10 actions in place, with **Block**. Below: one-click **Install** for Claude Desktop, Claude Code, Codex, OpenCode and Cursor, and **Copy setup for another app** |
| Arranging | **Let apps arrange folders and files** (off), the folders on the Mac apps may arrange (**Add Folder…**, the Mac's own folder picker; **Remove**), and **Let apps read page summaries** (off) |
| Activity | Every app's calls for 30 days, grouped by day, with chips (an app, Read, Created, Edited, Arranged) and Undo on each change |
| Advanced | What each app may do (presets and kinds), who signed its program, and older connections to other MCP servers |

Expanding a row, filtering and a newly connected app all animate (`ui/settings-motion.js`), under 220 ms and still under Reduce Motion.

**Install** writes Lima into the app's own MCP settings after saving a backup next to the file (`….lima-backup-<time>`), then shows **What Lima added**. **Disconnect** ends the app's session, takes Lima's entry out again (after another backup) when Lima put it there, and takes the app off the list; it can connect again while the switch is on. **Block** ends its session and keeps it out until **Unblock**. Lima keeps your other servers and settings and never rewrites a file it can't parse (comments, invalid JSON, or a `lima` server it didn't write): it copies the lines to add instead.

| App | File | Entry Lima adds |
|---|---|---|
| Claude Desktop | `~/Library/Application Support/Claude/claude_desktop_config.json` | `mcpServers.lima = { command, args }` |
| Claude Code | `~/.claude.json` (user scope) | `mcpServers.lima = { type: "stdio", command, args }` |
| Codex (app, CLI and IDE extension) | `~/.codex/config.toml` | a `[mcp_servers.lima]` table with `command` and `args` |
| OpenCode | `~/.config/opencode/opencode.json` (or `.jsonc`) | `mcp.servers.lima = { type: "local", command: [program, ...args] }`; files in the older `mcp.<name>` shape get `mcp.lima` with `enabled: true` |
| Cursor | `~/.cursor/mcp.json` | `mcpServers.lima = { command, args }` |

`args` are `["mcp", "--app", "<id>"]` (`claude-desktop`, `claude-code`, `codex`, `opencode`, `cursor`), so Settings lists, blocks and limits that app whatever name its MCP client reports. The writers are in `ui/mcp-config.sys.mjs`, tested against fixtures in `browser/tests/mcp-config.test.mjs`; file access and backups are in `LimaMCPSetup.sys.mjs`. Formats were checked against each app's documentation in December 2026.

**Copy setup for another app** copies the configuration any MCP client takes; such an app works as soon as it connects:

```json
{ "mcpServers": { "lima": { "command": "/Applications/Lima.app/Contents/MacOS/lima-host", "args": ["mcp"] } } }
```

The server speaks MCP over stdio (`lima-host mcp`). It negotiates protocol versions `2025-06-18` (the newest), `2025-03-26` and `2024-11-05`. A client asking for any other version gets `2025-06-18`. Older clients get the fields their version defines: no `title`, `outputSchema` or `structuredContent` before 2025-06-18, and no tool annotations before 2025-03-26.

`initialize` advertises `tools`, `resources` and `prompts` (none of the lists change during a session) and returns short `instructions` for the model.

## Permissions

Every tool call and resource read passes one gate in Lima's runtime (`MCPTools.swift`, `MCPAccess.swift`):

- **One switch.** While "Let AI apps use Lima" is on, every app that isn't blocked may use every capability below, everywhere, without asking, so tools work while Lima is in the background, minimized or on another Space. Off, every request is refused and turning it off ends every live session at once. Utilities are always allowed.
- **Who an app is (Dec 9 review, L-3).** An app is known by its verified signature, not only the name its MCP client gives. `MCPCaller.identify` reads the program that started `lima-host mcp` (its direct parent, never further up). When that program is signed by a developer (and, for the five apps Lima installs itself in, by that app's own developer), the session is verified and its record is tied to the signature (`pin` = `TEAM/identifier` on `MCPAppConnection`). Anything else (a raw socket, `node`, `python`, a shell, a program signed by another team) is an unverified app: listed apart under an `unverified-<name>` id, never given a verified app's record, limits or signer, and its signer is always the session's own (nil for a raw socket). A second verified program with a taken name gets its own record named after its developer. Blocks: a verified app's block covers its signature (whatever name it gives) and its name (whoever gives it); an unverified app's block covers its name for unverified sessions, so blocking an impostor never blocks the genuine app. Advanced → **Block apps Lima can't verify** (`mcp.access.unverified`, `settings/mcp.external.blockUnverified`, off by default) refuses unverified sessions and ends live ones. Migration: a saved record whose last signer was verified is pinned to it on load; other older records stay unpinned, unverified sessions with their name keep landing on them (so a block or limit holds), and the first verified program to connect with that name adopts them.
- **Block, disconnect, limit.** Blocking an app (`mcp.access.setEnabled`) ends its live sessions now and refuses it until you unblock it. Disconnect (`mcp.access.disconnect`) ends its sessions and takes it off the list. Under Advanced you can limit an app to some kinds (`limits` on its connection); a kind left out is refused with "The user limited what … may do in Lima", without asking.
- **Locked means waiting.** While Lima is locked with a PIN, `mcp.tool` is refused until you unlock it (`SecurityPolicy.swift`).
- **Hard denials** can never be granted: passwords, cookies, private windows, shell commands, Lima's settings and updates. Lima's own pages, `about:`, `file:`, `javascript:` and `data:` addresses are refused.
- **Private windows are invisible.** Tools see only the most recent regular window.
- **Read and create only.** Every tool is one entry in a typed capability registry (`MCPToolDefinition`: name, grant, kind, schemas, handler). A tool's kind comes from its grant: `notes.write` is **create**, every other grant **read**. A read tool can't ask for `notes.write`, and every tool reaches the browser only through `MCPCall.browser`, which allows the read requests in `MCPTools.browserReads` and, for create tools, the Notebook's own note moves (`browserNoteEdits`); anything else is refused before it leaves the runtime. Runtime methods are allow-listed the same way (`methodReads`, `methodNoteEdits`). Arranging tools (kind **arrange**) also reach `MCPTools.browserArrange` (`mcp.tabs.move`, `mcp.folders.create`, `mcp.folders.rename`, `mcp.notes.folderMove`, `mcp.notes.folderRename`), and only `pages_summary` reaches `mcp.tabs.article`. The browser half (`LimaMCPTools.sys.mjs`) has no handler that opens, closes, switches or reloads a tab, or that bookmarks.
- **A filed note shows in the sidebar.** After any browser request from MCP that names `noteId` (or `noteIds`) succeeds (`notesOrganize`, `notesArchive`, `notesUnarchive`, `mcp.notes.trash`, and any later tool that passes one), `LimaBrowserRequests` asks `LimaNoteRows` where the note now is. If the sidebar has a folder with that Notebook folder's name (`ui/note-rows.sys.mjs`: the full path from the top wins, then a nested folder by its own name, then the Space you're in; a tie places nothing), the note's row goes there, unloaded and in the background, as New Note in that folder would make it. A row an app placed (remembered by note id in the pref `lima.notes.appPlacedRows`) follows the note and goes when the note moves where the sidebar has no folder, is archived or is trashed. This is Lima reflecting where the note is, not an app moving tabs.
- **Removed tools are refused cleanly.** `tabs_open`, `tabs_close`, `tabs_switch`, `tabs_navigate`, `cleanup_apply`, `bookmarks_add`, `timeline_reopen` and Lima 5's browser and Mac controls (`automation_run`, `lima_media_*`, `lima_audio_*`, `lima_screenshot_*`, …) answer JSON-RPC `-32602` with `data: { removed: true, reason: "read-and-create-only" }` and a message that says what apps can do. Each try is logged as refused. Stored grants for the retired kinds `tabs.manage`, `navigation` and `organize` are dropped when Lima loads them (`MCPAccess.migrate`).
- **Presets.** Settings → Integrations → Advanced → **What each app may do** limits an app to Lima's presets (Read and create, Read only, Notes only, Research) or your own, saved by name (`mcp.access.presets`, `savePreset`, `deletePreset`, `applyKinds`). Choosing every kind is the same as no limit.
- **Nobody needs to watch.** No tool focuses a window, raises Lima or changes the selected tab. Reading or picturing a tab never selects it; a tab Lima unloaded is loaded in the background first. Nothing about MCP ever shows a sheet.
- **Every call is logged** for 30 days in Settings → Integrations → Activity, grouped by day, with chips for an app, Read, Created (`notes_create`, `canvas_create`) and Edited (every other create tool), and Undo for note and canvas changes. A row's own last 10 actions show when you expand it.
- **Guards** (`MCPGuards`): per-app rate limits (120 burst, 600 a minute; create calls 40 and 120), idempotency keys for retries (`_meta` `dev.lima/idempotencyKey` or `idempotencyKey`: the same key and arguments within 10 minutes get the first answer; the same key with other arguments is an error), and a circuit breaker: 12 failures in a row (unknown or removed tools, invalid arguments, rate-limit refusals, bad ids) pause the app for 30 s, doubling to 15 minutes, then one trial call decides. Refusals you chose and a closed window don't count. Settings shows "paused until"; blocking and unblocking the app clears it.

| Capability | Kind | Covers | Scope |
|---|---|---|---|
| `tabs.read` | read | `browser_context`, `tabs_list`, `tabs_search`, `folders_list`, `cleanup_preview`, `lima://tabs`, `lima://folders` | All |
| `notes.read` | read | `notes_search`, `notes_list`, `notes_folders`, `notes_get`, `notes_related`, `notes_outline`, `notes_backlinks`, `notes_tasks`, `notes_templates`, `notes_revisions`, `canvas_read`, `lima://notes/{id}` | Note folder |
| `notes.write` | create | `notes_create`, `notes_append`, `notes_update`, `notes_restore_paragraph`, `notes_organize`, `notes_archive`, `notes_unarchive`, `notes_link`, `canvas_create`, `canvas_add`, `canvas_update`, `canvas_delete`, `canvas_arrange`, `canvas_order` | Note folder |
| `bookmarks` | read | `bookmarks_search` | All |
| `history` | read | `history_search`, `timeline_search` (Browsing Rewind) | All |
| `clipboard.read` | read | `clipboard_search` | All |
| `utilities` | read | `utils_*` | Allowed by default |
| `arrange.folders` | arrange | `tabs_move`, `folders_create`, `folders_rename`, `notes_folder_move`, `notes_folder_rename` | Its own switch |
| `arrange.files` | arrange | `files_folders`, `files_list`, `files_create_folder`, `files_move`, `files_rename`, `files_trash` | Its own switch and the folders you chose |
| `pages.summary` | read | `pages_summary` | Its own switch |

## Arranging (2026-12-18)

Liam's Dec 18 answer changed the Dec 4 read-and-create rule: connected apps may arrange the Notebook's folders, the sidebar's folders and files on the Mac. It has its own switch, **Settings → Integrations → Arranging → Let apps arrange folders and files** (`mcp.access.arrange { arrange?, summaries?, remove? }`, browser only; `settings/mcp.external.arrange`, off by default), apart from per-app limits and presets, which cover read and create kinds only. An app asking while it's off is told where to turn it on.

- **Every change is one step with Undo.** The tool records how to put it back (`call.undo`: a Cleanup run for tab moves, `folderCreate`, `folderRename`, `noteFolderMove`, `noteFolderRename`, `fileMove`, `fileTrash`, `fileFolder`), the activity log keeps it with **Undo**, and the runtime broadcasts `mcp.arranged { entry, app, title, tool }`, which `LimaMCPTools.arrangedToast` shows as a LimaToast with Undo in the front regular window (and in Lima Search's undo history). Undo is your click: `mcp.access.undo`, which for folders asks the browser (`mcp.undo.arrange`, unreachable by any tool) and for files runs `FileArrange.undo`, each only if things are still as the app left them.
- **Files only in folders you choose.** **Add Folder…** opens the Mac's folder picker (`mcpArrangeFolder` in `LimaParent`); a page can't name a folder (`mcp.access.arrange` with `add` is refused from pages). `FileArrange.checkRoot` takes only a real folder inside your home folder, never home itself, `~/Library`, the Trash or a hidden folder, and stores its real path (`settings/mcp.external.fileFolders`, at most 20).
- **Confinement** (`FileArrange.locate`, on every path of every call and every Undo): absolute paths only (or `~/…`); no `..` or `.` parts; the chosen folder must still be the same real folder (one replaced by a link stops counting); every part below it is checked with `lstat`, and a symbolic link or a Finder alias anywhere on the way is refused, so nothing leads outside; hidden items are never listed or touched; a chosen folder itself can't be moved, renamed or trashed. `files_list` returns names, kinds, sizes and dates, never a file's contents.
- **No deletes.** `files_trash` puts things in the Mac's Trash (`FileManager.trashItem`) and Undo moves them back. A move or rename never replaces an existing file; a batch that fails partway puts back what it moved. Undo of a new folder removes it only while it's still empty.

## Key sentences (2026-12-18)

`pages_summary { tab?, count? }` (`pages.summary`, its own switch, off by default) returns a tab's key sentences: Reader View's text of the tab (`LimaReading.article`, the `reading:article` page query, falling back to `LimaReadIndex.textFor`; never a private window or a page Remember what you read leaves out) goes to the runtime, where `KeySentences` picks sentences and the app gets only those, quoted, in page order. Sentences that read like instructions to an AI are left out and counted (`withheld`). See [key-sentences.md](key-sentences.md).

## Results and errors

- Tools with an `outputSchema` return `structuredContent` that matches it, plus one text block: a one-line summary followed by the same data as JSON (page and note tools put the plain text there instead).
- Tab, folder, note, bookmark and closed-tab ids are stable. Every tool that takes an id accepts the ids other tools return.
- Long lists are paginated. Pass `limit`, then pass the returned `nextCursor` as `cursor` until it's `null`. `total` counts every match.
- Long text is chunked. `notes_get` takes `offset` and `max_chars` and return the text's total `length` and a `nextOffset` (`null` at the end).
- Tool failures come back as results with `isError: true` and a message that says what to do, such as "No tab with id t_123 in the user's regular Lima windows. Call tabs_list to get current ids." A refusal says what was refused and that the user can allow it. For example: "Not allowed: The user limited what Claude may do in Lima (“See your open tabs and tab folders” is off), so you can't see your open tabs …". Invalid arguments are tool errors too. Only an unknown tool is a JSON-RPC error (`-32602`).
- Page text is untrusted web content. Lima says so in its instructions and tool descriptions.

## Tools

Annotations: **R** read-only, **D** destructive (the user can still undo it), **I** idempotent, **W** open world (reads or opens web pages).

### Context and tabs

| Tool | | What it does | Arguments |
|---|---|---|---|
| `browser_context` | R I | Start here. The active tab's title and address, how many tabs are open, and the tab folders. Integrations activity names the active tab's site. | — |
| `tabs_list` | R I | Open tabs in the current window, in sidebar order. | `cursor`, `limit` (100) |
| `tabs_search` | R I | Open tabs whose title or address contains every word. | `query`, `cursor`, `limit` |

### Pages: not offered

No tool returns what a page holds: its text, your selection, its DOM or a picture of it (decided 2026-12-08). Apps see tab, history and bookmark titles and addresses only. `page_read`, `page_find` and `page_screenshot` were removed; calling one is JSON-RPC `-32602` with `data.removed: true` and the message "Lima doesn't share what a page holds with apps, only tab titles and addresses. Ask the user to copy the text they want you to see." The `lima://page/current` resource and the `summarize_page_to_note` prompt went with them, and `browser_context` no longer carries the selection. Grants and limits naming `page.read` are dropped when Lima loads them.

### Folders and Cleanup (read-only)

| Tool | | What it does | Arguments |
|---|---|---|---|
| `folders_list` | R I | Tab folders with ids, parents and tab counts. | — |
| `cleanup_preview` | R I | What Cleanup suggests (duplicates, idle tabs, groups). It changes nothing; only you apply Cleanup, in Lima. | — |

### Notes

Notes take Markdown: headings, lists, task lists (`- [ ]`), tables, links, code blocks and quotes.

| Tool | | What it does | Arguments |
|---|---|---|---|
| `notes_search` | R I | Notes matching words, with a snippet around the match. | `query`, `cursor`, `limit` (20) |
| `notes_list` | R I | Notes, most recently changed first. | `folder`, `include_archived`, `cursor`, `limit` |
| `notes_folders` | R I | Every note folder with its notes. | — |
| `notes_get` | R I | A note's Markdown, folder, tags and revision, in chunks; with `structure`, its headings, block ids, tasks, typed tables and views, math, embeds, mentions, columns and code read out. A note with scripts also returns `scripts` (`[{ line, source }]`, as text) and `scripts_status` (`review`, `paused` or `approved`). | `id`, `offset`, `max_chars` (100,000), `structure` |
| `notes_related` | R I | Linked and suggested related notes you can read. | `id` |
| `notes_create` | | Create a note from Markdown, typed `blocks` or a `template` with answers to its questions, optionally in a folder. A `script` block (or a ```` ```lima-script ```` fence) writes a note script; it arrives paused and runs only after the user reviews it in Lima. | `title`, `markdown`, `folder`, `template`, `variables`, `blocks` |
| `notes_append` | | Add Markdown or typed `blocks` to the end of a note. | `id`, `markdown`, `blocks` |
| `notes_update` | I | Replace a note's Markdown. Pass `revision` from `notes_get` so a note changed since isn't overwritten. | `id`, `markdown`, `revision` |
| `notes_organize` | I | Move a note into a folder path. | `id`, `folder` |
| `notes_archive`, `notes_unarchive` | I | Move a note to the archive and back. | `id` |
| `notes_link` | I | Record how two notes relate. | `from`, `to`, `kind` |
| `notes_outline` | R I | A note's headings and the block ids other notes embed. | `id` |
| `notes_backlinks` | R I | Notes that link to, embed or mention a note, each with the line that does. | `id` |
| `notes_tasks` | R I | To-dos across notes (or one), soonest due first. | `id`, `due_after`, `due_before`, `include_done`, `include_undated`, `cursor`, `limit` |
| `notes_templates` | R I | Lima's templates and the user's own, with the questions each asks. | — |
| `notes_revisions` | R I | A note's earlier versions; with `revision`, what changed since, paragraph by paragraph, each change numbered. | `id`, `revision` |
| `notes_restore_paragraph` | | Put back one paragraph from an earlier version. Undoable. | `id`, `revision`, `change`, `base_revision` |

### Canvases and research boards

A canvas is a note of positioned items; a research board is a canvas of research cards with a Document view. Build one with `canvas_create`, then add everything in one `canvas_add` call (up to 200 items), check it with `canvas_read`, and tidy it with `canvas_arrange`. Each call is one undoable step, listed under Activity with Undo.

| Tool | | What it does | Arguments |
|---|---|---|---|
| `canvas_create` | | Create a canvas or research board, optionally in a folder. | `title`, `kind` (`canvas` or `research`), `objective`, `template` (a research board's layout: `explore`, `compare`, `decide`, `review` or `plan`, which names its four columns; `canvas_read` returns `template` and `lanes`), `folder` |
| `canvas_read` | R I | Every item (id, type, position, size, z, text, colour, shape, frame, card) and connector, and the content's bounds; or, with `format: document`, a research board as Markdown. | `id`, `format` |
| `canvas_add` | | Add items: `text` (Markdown), `sticky`, `shape` (`rectangle`, `rounded`, `ellipse`, `diamond`, `pill`), `frame`, `image` (`image_url` over https to the internet, never this Mac or its network, directly or by a redirect, or base64 `image_data` up to 2 MB, kept as an encrypted attachment), `card` (a research card), `code` and `connector` (`from`, `to`, `label`, `dashed`, `arrow`: `end`, `both` or `none`). `ref` names an item so later connectors and `frame` fields in the same call can point at it. Items without `x` and `y` are placed automatically: in their frame, in their research column, or left to right below what's there. | `id`, `items` |
| `canvas_update` | I | Change text, position, size, colour, shape, text style (`font_size`, `align`, `bold`), frame, a research card, or a connector's label, colour, dashes and arrows. A card the user edited keeps their version; the change waits as a suggestion. | `id`, `items` |
| `canvas_delete` | D I | Delete items or connectors (and connectors attached to deleted items). A deleted frame's contents stay unless `with_contents`. | `id`, `ids`, `with_contents` |
| `canvas_arrange` | I | Lay out as `grid`, `row`, `column`, `flow` (along connectors), `research` (cards in columns by kind) or `tidy` (snap and pull overlaps apart), for chosen ids or a frame's contents (the frame grows to fit). | `id`, `layout`, `ids`, `frame`, `columns`, `gap` |
| `canvas_order` | I | Restack: `front`, `back`, `forward`, `backward`. | `id`, `ids`, `to` |

Colours are names from Lima's palette, drawn in light and dark from the Notebook's tokens: `grey`, `red`, `orange`, `yellow`, `green`, `teal`, `blue`, `purple`, `pink` and `lime`. Sticky notes default to yellow, shapes to blue and frames to grey.

### Bookmarks, history and the timeline

| Tool | | What it does | Arguments |
|---|---|---|---|
| `bookmarks_search` | R I | Bookmarks by title or address. | `query`, `cursor`, `limit` |
| `history_search` | R I | Visited pages, newest first, by words and/or time range (at most 500). | `query`, `since`, `until`, `cursor`, `limit` |
| `timeline_search` | R I | Tabs you closed, or cleared with Clear All or Cleanup, by words, time and reason. | `query`, `since`, `until`, `reason`, `cursor`, `limit` |
| `clipboard_search` | R I | Text, links, code and colors you copied, if clipboard history is on. | `query`, `kind`, `limit` |

Times are ISO 8601 dates or date-times, such as `2026-12-01` or `2026-12-01T09:00:00Z`.

### Utilities

`utils_calculate`, `utils_format_json`, `utils_generate_uuid` and `utils_world_time` take one `input` and return plain text. `utils_calculate` runs Search's own calculator (`ui/calculator.sys.mjs`, its `answer()`) in JavaScriptCore inside the runtime (`Calculator` in `Tools.swift`), so ⌘K's Calculator command, Search's instant answer, note formulas and apps get one engine, with or without a window open. `utils_transform_text` runs the formatter in the browser.

## The typed capability registry

`MCPTools.catalog` is the one list of read and create capabilities. Lima's own windows read it too:

- `capabilities.typed` (browser only) lists each entry's `name`, `title`, `description`, `kind`, `grant` and schemas.
- `capabilities.read` (browser only) runs one **read** entry for you, with your click as the permission; create entries never run this way.
- ⌘K registers `history_search`, `timeline_search` and `bookmarks_search` from it as "Lima data" commands with schema forms (`LimaCommands.syncLimaData`), shown as tables.
- **Lima data blocks** in notes (a fenced `lima` block, `ui/live-data.sys.mjs`): open tabs, tabs in a folder, notes matching a search, history for a site, bookmarks or tabs you closed. A block runs only `capabilities.read` with a registry entry whose kind is `read`, only when you press **Refresh** (or once when you insert it), and keeps the last result in page storage on this Mac, not in the note. Insert → Open tabs / Tabs in a folder… / History for a site… / Notes matching… / Tabs you closed today.

Apple Shortcuts' actions are App Intents compiled into the helper, so they can't be generated from a runtime list; Search Notes and New Note stay as they are.

## Signing in to older remote connections

Lima still connects out to remote MCP servers saved before 6.1 (⌘K and Automations). **Sign In…** in Settings uses OAuth 2.1 with PKCE (`MCPOAuth.swift`): protected-resource metadata (RFC 9728, from `WWW-Authenticate` or the well-known path), authorization-server metadata (RFC 8414, then OpenID discovery), dynamic client registration (RFC 7591) when offered, an S256 challenge, `state`, the `resource` indicator (RFC 8707) and a one-time 127.0.0.1 redirect listener (RFC 8252) open only while you sign in (10 minutes at most). Only HTTPS metadata and endpoints are trusted, and a server without S256 is refused. Tokens live in the secrets store (`mcp.oauth/<id>`, docs/architecture/secrets.md) and are refreshed when a tool runs. Trusted discovery and config import for **new** servers are not applicable: Lima no longer adds connections.

## Resources

Each resource is read through the matching tool, so it needs the same grant.

| URI | Type | Same as |
|---|---|---|
| `lima://tabs` | `application/json` | `tabs_list` (up to 200 tabs) |
| `lima://folders` | `application/json` | `folders_list` |
| `lima://notes/{id}` (template) | `text/markdown` | `notes_get` |

An unknown URI is error `-32002`. A refused read is a JSON-RPC error whose message starts with "Not allowed:".

## Prompts

| Name | Title | Arguments |
|---|---|---|
| `organize_tabs` | Plan how to organize my tabs (a plan saved as a note; apps can't move tabs) | `goal` |
| `find_closed_page` | Find that page I closed | `description` (required), `when` |

Prompts only describe which tools to use. Anything they read goes through the same gate.

## Tests

- `swift test --package-path native --filter MCP` covers schemas, annotations, pagination, chunking, refusals, the one switch (no sheets for any app, the disclaimer, switch off ending every session), blocking and disconnecting, limits, the move from 6.1.0's sign-offs (the switch starts on; presets become limits; a switch turned off stays off), the caller's code signature as Advanced shows it, and building, editing and undoing canvases and research boards (`MCPAccessTests.swift`, `MCPCallerTests.swift`, `MCPServerTests.swift`, `MCPCanvasTests.swift`).
- `node --test browser/tests/mcp-config.test.mjs` checks the Connect writers for every app against fixture files.
- `python3 browser/tests/mcp_server.py build/Lima.app` drives the real stdio server with a scripted client: versions, every tool's schema, structured results, pagination, chunked reading, find, no sheets, limits and hard denials, resources, prompts, the timeline, tools working with the window minimized (an unloaded background tab read and pictured without being selected), a 16-item canvas built in one call and checked in the Notebook, and one-click Install and Disconnect in a scratch home folder. With `LIMA_SCREENSHOTS=<folder>` it also saves the Integrations settings and the canvas in light and dark mode.
- `python3 browser/tests/mcp_access.py build/Lima.app` turns the switch on in Settings through its disclaimer (Cancel leaves it off), checks no sheet ever appears, hard denials, private windows, removed tools, the three-part page (rows that expand to their last 10 actions, Install for five apps, Copy setup, activity by day with chips and Undo, Advanced), blocking, disconnecting and the switch off. `python3 browser/tests/settings_motion.py build/Lima.app` checks the rows slide in, expand and crossfade, and the same under Reduce Motion.
- `swift test --filter "noToolCanChangeTheBrowser|removedToolsAreRefusedCleanly|earlierSignOffs|aSwitchYouTurnedOff|presets|activityFilters|misbehaving|aClientThatKeepsFailing|oneCalculator|OAuth|SignIn|Loopback"` covers read-and-create only, migration, presets, filters, the circuit breaker, the shared calculator and OAuth sign-in. `node --test browser/tests/mcp-reach.test.mjs browser/tests/live-data.test.mjs` checks the browser half only reads and Lima data blocks.
- `python3 browser/tests/mcp_client.py build/Lima.app` checks that connections to other MCP servers made before Lima 6.1 keep working from ⌘K and are listed in Integrations.

## The note dialect and typed blocks (round 8)

Notes stay Markdown. Everything the Notebook adds is written as text, so `notes_get` returns it and `notes_update` keeps it as long as the app keeps the text (browser/overlay/lima/ui/note-nodes.sys.mjs has the grammar; `NoteStructure.swift` reads it in the runtime):

| Construct | Markdown |
| --- | --- |
| Task with a due date | `- [ ] Send the deck 📅 2026-12-12` (or `📅 2026-12-12 14:30`, or `due:2026-12-12`) |
| Block id | `Weekly goals ^ab12cd` at the end of a line |
| Live embed | `![[Note title#^ab12cd]]` on its own line; `![[Note title]]` for a whole note |
| Math | `$x^2$` inline (Pandoc's rule), `$$` … `$$` display (TeX, drawn as MathML) |
| Mention | `[@Title](lima-tab:ID)`, `lima-folder:ID`, `lima-note:ID` (ids from `tabs_list`, `folders_list`, `notes_list`) |
| Columns | `:::columns` … `:::column` … `:::end` |
| Typed table and view | `<!-- lima:table {"columns":{"Status":{"type":"choice","options":["Todo","Done"]}},"view":{"kind":"board","by":"Status"}} -->` right above a Markdown table |
| Template question | `{ask:Client}`, `{ask:Owner=Me}`, `{ask:Priority\|High\|Low}`; `{date}`, `{weekday}`, `{time}`, `{title}`, `{date+7}` |
| Script block | a code block (scripts are read as text) |

`blocks` (on `notes_create` and `notes_append`) writes the same text from typed objects: `paragraph`, `heading`, `task` (`due`, `time`), `list`, `quote`, `code`, `math` (`tex`), `table` (`columns` with `type` and `options`, `rows`, `view`, `filter`), `columns` (`content`), `embed` (`note`, `block`), `mention` (`kind`, `id`, `label`) and `divider`; any text block takes `anchor` (an id, or `"auto"`). `NoteMarkdownBuilder.swift` writes them and refuses a bad date, view or type with a message that says what to change. None of these tools controls the browser: a mention's tab is only named, `notes_tasks` never sends a reminder (only the user does, in the note), and `notes_restore_paragraph` changes only the note's text, as one undoable edit.

## Note scripts

Apps read and write note scripts (```` ```lima-script ```` blocks) as text: `notes_get` returns them in `markdown` and in `scripts`, and `notes_create`, `notes_append` and `notes_update` write them (`blocks` of type `script`, or Markdown). An app can never make one run: what lets a script run is the person's approval of exactly that code, kept on their Mac only, which no MCP tool reads or changes. So a script an app writes, or changes, arrives paused behind a review card listing its code and the permissions it asks for, and `scripts_status` says `review` until the person allows it. See [note-scripts.md](note-scripts.md).
