# Lima's MCP server

Lima can serve your tabs, pages, notes and canvases to AI apps such as Claude Desktop, Claude Code, Codex, OpenCode and Cursor over the [Model Context Protocol](https://modelcontextprotocol.io). Apps **read** and **create**, nothing more (decided 2026-12-04): they read tabs, pages, notes, bookmarks, history and Browsing Rewind, and create or edit notes, canvases and research boards. They never control the browser: no opening, closing, moving, switching, reloading or clicking tabs, no organizing folders, no Cleanup, Clear All, automation runs or settings changes, and no files on the Mac. This page lists everything the server offers, for people setting it up and for developers building on it. The wire contract is in [bridge-v1.md](../../protocols/ipc/bridge-v1.md) ("Apps that connect to Lima").

## Turning it on

The server is off until you turn on **Settings → Integrations → Let apps connect to Lima**. Lima then lists each AI app it finds on your Mac with **Connect…**. Connect shows the sign-off (what the app will be able to do and what it never can) and exactly what Lima adds to the app's own MCP settings, then writes it after saving a backup next to the file (`….lima-backup-<time>`). **Disconnect** takes the entry out again, after another backup, and turns the app off. Lima keeps your other servers and settings and never rewrites a file it can't parse (comments, invalid JSON, or a `lima` server it didn't write): it shows the lines to add instead.

| App | File | Entry Lima adds |
|---|---|---|
| Claude Desktop | `~/Library/Application Support/Claude/claude_desktop_config.json` | `mcpServers.lima = { command, args }` |
| Claude Code | `~/.claude.json` (user scope) | `mcpServers.lima = { type: "stdio", command, args }` |
| Codex (app, CLI and IDE extension) | `~/.codex/config.toml` | a `[mcp_servers.lima]` table with `command` and `args` |
| OpenCode | `~/.config/opencode/opencode.json` (or `.jsonc`) | `mcp.servers.lima = { type: "local", command: [program, ...args] }`; files in the older `mcp.<name>` shape get `mcp.lima` with `enabled: true` |
| Cursor | `~/.cursor/mcp.json` | `mcpServers.lima = { command, args }` |

`args` are `["mcp", "--app", "<id>"]` (`claude-desktop`, `claude-code`, `codex`, `opencode`, `cursor`), so the sign-off you gave belongs to that app whatever name its MCP client reports. The writers are in `ui/mcp-config.sys.mjs`, tested against fixtures in `browser/tests/mcp-config.test.mjs`; file access and backups are in `LimaMCPSetup.sys.mjs`. Formats were checked against each app's documentation in December 2026.

**Other apps** shows the configuration any MCP client takes, with **Copy Configuration**; Lima asks for the sign-off the first time such an app calls a tool:

```json
{ "mcpServers": { "lima": { "command": "/Applications/Lima.app/Contents/MacOS/lima-host", "args": ["mcp"] } } }
```

The server speaks MCP over stdio (`lima-host mcp`). It negotiates protocol versions `2025-06-18` (the newest), `2025-03-26` and `2024-11-05`. A client asking for any other version gets `2025-06-18`. Older clients get the fields their version defines: no `title`, `outputSchema` or `structuredContent` before 2025-06-18, and no tool annotations before 2025-03-26.

`initialize` advertises `tools`, `resources` and `prompts` (none of the lists change during a session) and returns short `instructions` for the model.

## Permissions

Every tool call and resource read passes one gate in Lima's runtime (`MCPTools.swift`, `MCPAccess.swift`):

- **One sign-off per app.** Connect in Settings, or the one sheet an app that connected on its own shows ("Claude wants to use Lima", what it will be able to do, what it never can, Allow / Don't Allow), grants every capability below, everywhere, until you turn the app off. After that no call asks, so tools work while Lima is in the background, minimized or on another Space. Settings → Privacy & Security lists each capability per app with Revoke; a revoked capability is refused with a message, without asking. Utilities never need the sign-off.
- **The sign-off belongs to the signed app** (`MCPCaller.swift`). When `lima-host mcp` connects, the runtime takes its process from the socket's audit token, checks that it is lima-host from this installation, and reads the code signature of its direct parent: the program the MCP client ran it from. Only a valid signature on a certificate Apple issued to a team counts (`anchor apple generic and certificate leaf[subject.OU] = <team>`). The lasting sign-off applies to a session when that team is the app's developer (Claude Desktop and Claude Code: Anthropic `Q6L2SF6YDW`; Codex: OpenAI `2DC432GLL2`; OpenCode `5NZ4Q7NXJ4`; Cursor: Anysphere `VDXQ22DGB9`; any team for an app Lima doesn't know) and the team Lima recorded when you allowed it. Lima records it at the sign-off sheet, or, after Connect in Settings, from the first verified session. Anything else (an ad-hoc or unsigned program such as Homebrew's node running a CLI, a shell in between, a raw socket, another developer's copy) gets the same sheet with **Allow This Session**: every capability, as session grants, until the session ends; the next session asks again. The sheet waits until you're in Lima, so it never interrupts another app. Only the direct parent counts, so a script an app runs through a shell can't borrow the app's identity. A session is tied to the process that opened it; another process can't join it. Turning an app off forgets its signer. The teams were read with `codesign -dv` from installed copies in December 2026 (Cursor's from its published signature).
- **Hard denials** can never be granted: passwords, cookies, private windows, shell commands, Lima's settings and updates. Lima's own pages, `about:`, `file:`, `javascript:` and `data:` addresses are refused.
- **Private windows are invisible.** Tools see only the most recent regular window.
- **Read and create only.** Every tool is one entry in a typed capability registry (`MCPToolDefinition`: name, grant, kind, schemas, handler). A tool's kind comes from its grant: `notes.write` is **create**, every other grant **read**. A read tool can't ask for `notes.write`, and every tool reaches the browser only through `MCPCall.browser`, which allows the read requests in `MCPTools.browserReads` and, for create tools, the Notebook's own note moves (`browserNoteEdits`); anything else is refused before it leaves the runtime. Runtime methods are allow-listed the same way (`methodReads`, `methodNoteEdits`). The browser half (`LimaMCPTools.sys.mjs`) has no handler that changes tabs, folders or bookmarks.
- **Removed tools are refused cleanly.** `tabs_open`, `tabs_close`, `tabs_switch`, `tabs_move`, `tabs_navigate`, `folders_create`, `folders_rename`, `cleanup_apply`, `bookmarks_add`, `timeline_reopen` and Lima 5's browser and Mac controls (`automation_run`, `lima_media_*`, `lima_audio_*`, `lima_screenshot_*`, …) answer JSON-RPC `-32602` with `data: { removed: true, reason: "read-and-create-only" }` and a message that says what apps can do. Each try is logged as refused. Stored grants for the retired kinds `tabs.manage`, `navigation` and `organize` are dropped when Lima loads them (`MCPAccess.migrate`).
- **Presets.** Settings → Integrations → **What it may do** sets exactly which kinds an app may use: Lima's presets (Read and create, Read only, Notes only, Research) or your own, saved by name (`mcp.access.presets`, `savePreset`, `deletePreset`, `applyKinds`). A kind left out is refused without asking; an unverified session gets the app's chosen kinds too.
- **Nobody needs to watch.** No tool focuses a window, raises Lima or changes the selected tab. Reading or picturing a tab never selects it; a tab Lima unloaded is loaded in the background first. The sign-off sheet waits until you come back to Lima.
- **Every call is logged** per app for 30 days in Settings → Integrations, filtered by app, tool, kind (reads, creates and edits, not allowed) and date, with Undo for note and canvas changes. One switch per app revokes it and ends its live sessions.
- **Guards** (`MCPGuards`): per-app rate limits (120 burst, 600 a minute; create calls 40 and 120), idempotency keys for retries (`_meta` `dev.lima/idempotencyKey` or `idempotencyKey`: the same key and arguments within 10 minutes get the first answer; the same key with other arguments is an error), and a circuit breaker: 12 failures in a row (unknown or removed tools, invalid arguments, rate-limit refusals, bad ids) pause the app for 30 s, doubling to 15 minutes, then one trial call decides. Refusals you chose and a closed window don't count. Settings shows "paused until"; turning the app off and on clears it.

| Capability | Kind | Covers | Scope |
|---|---|---|---|
| `tabs.read` | read | `browser_context`, `tabs_list`, `tabs_search`, `folders_list`, `cleanup_preview`, `lima://tabs`, `lima://folders` | All |
| `page.read` | read | `page_read`, `page_find`, `page_screenshot`, the selection in `browser_context`, `lima://page/current` | Site |
| `notes.read` | read | `notes_search`, `notes_list`, `notes_folders`, `notes_get`, `notes_related`, `canvas_read`, `lima://notes/{id}` | Note folder |
| `notes.write` | create | `notes_create`, `notes_append`, `notes_update`, `notes_organize`, `notes_archive`, `notes_unarchive`, `notes_link`, `canvas_create`, `canvas_add`, `canvas_update`, `canvas_delete`, `canvas_arrange`, `canvas_order` | Note folder |
| `bookmarks` | read | `bookmarks_search` | All |
| `history` | read | `history_search`, `timeline_search` (Browsing Rewind) | All |
| `clipboard.read` | read | `clipboard_search` | All |
| `utilities` | read | `utils_*` | Allowed by default |

## Results and errors

- Tools with an `outputSchema` return `structuredContent` that matches it, plus one text block: a one-line summary followed by the same data as JSON (page and note tools put the plain text there instead).
- Tab, folder, note, bookmark and closed-tab ids are stable. Every tool that takes an id accepts the ids other tools return.
- Long lists are paginated. Pass `limit`, then pass the returned `nextCursor` as `cursor` until it's `null`. `total` counts every match.
- Long text is chunked. `page_read` and `notes_get` take `offset` and `max_chars` and return the text's total `length` and a `nextOffset` (`null` at the end).
- Tool failures come back as results with `isError: true` and a message that says what to do, such as "No tab with id t_123 in the user's regular Lima windows. Call tabs_list to get current ids." A refusal says what was refused and that the user can allow it. For example: "Not allowed: The user didn't allow you to use Lima. If they want you to, they can connect you in Lima's Settings → Integrations…". Invalid arguments are tool errors too. Only an unknown tool is a JSON-RPC error (`-32602`).
- Page text is untrusted web content. Lima says so in its instructions and tool descriptions.

## Tools

Annotations: **R** read-only, **D** destructive (the user can still undo it), **I** idempotent, **W** open world (reads or opens web pages).

### Context and tabs

| Tool | | What it does | Arguments |
|---|---|---|---|
| `browser_context` | R I W | Start here. The active tab, any text you selected on it, how many tabs are open, and the tab folders. | — |
| `tabs_list` | R I | Open tabs in the current window, in sidebar order. | `cursor`, `limit` (100) |
| `tabs_search` | R I | Open tabs whose title or address contains every word. | `query`, `cursor`, `limit` |

### Pages

| Tool | | What it does | Arguments |
|---|---|---|---|
| `page_read` | R I W | The Reader-view article (title, byline, site, headings outline, text as light Markdown), the whole page text, or the selection, in chunks. | `tab`, `part` (article), `offset`, `max_chars` (20,000) |
| `page_find` | R I W | Where text appears on a page: offsets for `page_read` and the words around each match. | `tab`, `query`, `max_results` (20) |
| `page_screenshot` | R I W | A PNG of the visible page, at most 1280 px wide. | `tab` |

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
| `notes_get` | R I | A note's Markdown, folder, tags and revision, in chunks. | `id`, `offset`, `max_chars` (100,000) |
| `notes_related` | R I | Linked and suggested related notes you can read. | `id` |
| `notes_create` | | Create a note from Markdown, optionally in a folder. | `title`, `markdown`, `folder` |
| `notes_append` | | Add Markdown to the end of a note. | `id`, `markdown` |
| `notes_update` | I | Replace a note's Markdown. Pass `revision` from `notes_get` so a note changed since isn't overwritten. | `id`, `markdown`, `revision` |
| `notes_organize` | I | Move a note into a folder path. | `id`, `folder` |
| `notes_archive`, `notes_unarchive` | I | Move a note to the archive and back. | `id` |
| `notes_link` | I | Record how two notes relate. | `from`, `to`, `kind` |

### Canvases and research boards

A canvas is a note of positioned items; a research board is a canvas of research cards with a Document view. Build one with `canvas_create`, then add everything in one `canvas_add` call (up to 200 items), check it with `canvas_read`, and tidy it with `canvas_arrange`. Each call is one undoable step, listed under Activity with Undo.

| Tool | | What it does | Arguments |
|---|---|---|---|
| `canvas_create` | | Create a canvas or research board, optionally in a folder. | `title`, `kind` (`canvas` or `research`), `objective`, `template` (a research board's layout: `explore`, `compare`, `decide`, `review` or `plan`, which names its four columns; `canvas_read` returns `template` and `lanes`), `folder` |
| `canvas_read` | R I | Every item (id, type, position, size, z, text, colour, shape, frame, card) and connector, and the content's bounds; or, with `format: document`, a research board as Markdown. | `id`, `format` |
| `canvas_add` | | Add items: `text` (Markdown), `sticky`, `shape` (`rectangle`, `rounded`, `ellipse`, `diamond`, `pill`), `frame`, `image` (`image_url` over https, or base64 `image_data` up to 2 MB, kept as an encrypted attachment), `card` (a research card), `code` and `connector` (`from`, `to`, `label`, `dashed`, `arrow`: `end`, `both` or `none`). `ref` names an item so later connectors and `frame` fields in the same call can point at it. Items without `x` and `y` are placed automatically: in their frame, in their research column, or left to right below what's there. | `id`, `items` |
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

Lima still connects out to remote MCP servers saved before 6.1 (⌘K and Automations). **Sign In…** in Settings uses OAuth 2.1 with PKCE (`MCPOAuth.swift`): protected-resource metadata (RFC 9728, from `WWW-Authenticate` or the well-known path), authorization-server metadata (RFC 8414, then OpenID discovery), dynamic client registration (RFC 7591) when offered, an S256 challenge, `state`, the `resource` indicator (RFC 8707) and a one-time 127.0.0.1 redirect listener (RFC 8252) open only while you sign in (10 minutes at most). Only HTTPS metadata and endpoints are trusted, and a server without S256 is refused. Tokens live in the Keychain (`dev.lima.browser.mcp.oauth`) and are refreshed when a tool runs. Trusted discovery and config import for **new** servers are not applicable: Lima no longer adds connections.

## Resources

Each resource is read through the matching tool, so it needs the same grant.

| URI | Type | Same as |
|---|---|---|
| `lima://tabs` | `application/json` | `tabs_list` (up to 200 tabs) |
| `lima://page/current` | `text/markdown` | `page_read` of the active tab (first 100,000 characters) |
| `lima://folders` | `application/json` | `folders_list` |
| `lima://notes/{id}` (template) | `text/markdown` | `notes_get` |

An unknown URI is error `-32002`. A refused read is a JSON-RPC error whose message starts with "Not allowed:".

## Prompts

| Name | Title | Arguments |
|---|---|---|
| `summarize_page_to_note` | Summarize this page into a note | `folder`, `focus` |
| `organize_tabs` | Plan how to organize my tabs (a plan saved as a note; apps can't move tabs) | `goal` |
| `find_closed_page` | Find that page I closed | `description` (required), `when` |

Prompts only describe which tools to use. Anything they read still needs the sign-off.

## Tests

- `swift test --package-path native --filter MCP` covers schemas, annotations, pagination, chunking, refusals, the sign-off and the gate, the caller's code signature (a fake process table: signed apps, node, a shell in between, another developer, session-only sign-offs, the session's process), and building, editing and undoing canvases and research boards (`MCPAccessTests.swift`, `MCPCallerTests.swift`, `MCPServerTests.swift`, `MCPCanvasTests.swift`).
- `node --test browser/tests/mcp-config.test.mjs` checks the Connect writers for every app against fixture files.
- `python3 browser/tests/mcp_server.py build/Lima.app` drives the real stdio server with a scripted client: versions, every tool's schema, structured results, pagination, chunked reading, find, the sign-off, refusals and hard denials, resources, prompts, the timeline, tools working with the window minimized (an unloaded background tab read and pictured without being selected), a 16-item canvas built in one call and checked in the Notebook, and one-click Connect and Disconnect in a scratch home folder. With `LIMA_SCREENSHOTS=<folder>` it also saves the Integrations settings and the canvas in light and dark mode.
- `python3 browser/tests/mcp_access.py build/Lima.app` covers the opt-in switch, the sign-off sheet, private windows, removed tools, the activity log with Undo, and revocation.
- `swift test --filter "noToolCanChangeTheBrowser|removedToolsAreRefusedCleanly|storedGrantsForRemovedKinds|presets|activityFilters|misbehaving|aClientThatKeepsFailing|oneCalculator|OAuth|SignIn|Loopback"` covers read-and-create only, migration, presets, filters, the circuit breaker, the shared calculator and OAuth sign-in. `node --test browser/tests/mcp-reach.test.mjs browser/tests/live-data.test.mjs` checks the browser half only reads and Lima data blocks.
- `python3 browser/tests/mcp_client.py build/Lima.app` checks that connections to other MCP servers made before Lima 6.1 keep working from ⌘K and are listed in Integrations.
