# Lima's MCP server

Lima can serve your tabs, pages and notes to AI apps such as Claude Desktop, Claude Code and Cursor over the [Model Context Protocol](https://modelcontextprotocol.io). This page lists everything the server offers, for people setting it up and for developers building on it. The wire contract is in [bridge-v1.md](../../protocols/ipc/bridge-v1.md) ("Apps that connect to Lima").

## Turning it on

The server is off until you turn on **Settings → Integrations → Let apps connect to Lima**. Lima then shows a button for each AI app it finds on your Mac:

- **Add to Claude Desktop** and **Add to Cursor** add a `lima` entry to the app's MCP settings file (`~/Library/Application Support/Claude/claude_desktop_config.json` or `~/.cursor/mcp.json`). Lima shows exactly what it will add and asks first. It keeps your other servers and settings, saves a backup next to the file (`….lima-backup-<time>`), and offers **Undo**. If the file isn't valid JSON, Lima leaves it alone.
- **Add to Claude Code** shows the command to run, with a **Copy Command** button:
  `claude mcp add --scope user lima -- /Applications/Lima.app/Contents/MacOS/lima-host mcp`
- **Other apps** shows the configuration any MCP client takes, with **Copy Configuration**:

```json
{ "mcpServers": { "lima": { "command": "/Applications/Lima.app/Contents/MacOS/lima-host", "args": ["mcp"] } } }
```

The server speaks MCP over stdio (`lima-host mcp`). It negotiates protocol versions `2025-06-18` (the newest), `2025-03-26` and `2024-11-05`. A client asking for any other version gets `2025-06-18`. Older clients get the fields their version defines: no `title`, `outputSchema` or `structuredContent` before 2025-06-18, and no tool annotations before 2025-03-26.

`initialize` advertises `tools`, `resources` and `prompts` (none of the lists change during a session) and returns short `instructions` for the model.

## Permissions

Every tool call and resource read passes one gate in Lima's runtime (`MCPTools.swift`, `MCPAccess.swift`):

- **Grants are per app, per capability and per scope.** The first time an app needs something, Lima asks you in a sheet, such as "Claude wants to read the page github.com/… · Allow Once / Allow for This Site / Don't Allow". Pages are granted per site, notes per folder (and the folders inside it), and everything else as a whole. A grant lasts for one call, the app's session, or always ("Remember after this session"). Utilities are allowed without asking.
- **Hard denials** can never be granted: passwords, cookies, private windows, shell commands, Lima's settings and updates. Lima's own pages, `about:`, `file:`, `javascript:` and `data:` addresses are refused.
- **Private windows are invisible.** Tools see only the frontmost regular window.
- **Bulk actions preview first**, even when granted: closing more than 5 tabs, or changing more than 3 notes, within two minutes.
- **Every call is logged** per app for 30 days in Settings → Integrations, with Undo for reversible changes. One switch per app revokes it and ends its live sessions.

| Capability | Covers | Scope |
|---|---|---|
| `tabs.read` | `browser_context`, `tabs_list`, `tabs_search`, `lima://tabs` | All |
| `tabs.manage` | `tabs_open`, `tabs_close`, `tabs_switch`, `tabs_move` | All |
| `navigation` | `tabs_navigate` | All |
| `page.read` | `page_read`, `page_find`, `page_screenshot`, the selection in `browser_context`, `lima://page/current` | Site |
| `organize` | `folders_*`, `cleanup_*`, `lima://folders` | All |
| `notes.read` | `notes_search`, `notes_list`, `notes_folders`, `notes_get`, `notes_related`, `lima://notes/{id}` | Note folder |
| `notes.write` | `notes_create`, `notes_append`, `notes_update`, `notes_organize`, `notes_archive`, `notes_unarchive`, `notes_link` | Note folder |
| `bookmarks` | `bookmarks_search`, `bookmarks_add` | All |
| `history` | `history_search`, `timeline_search`, `timeline_reopen` | All |
| `clipboard.read` | `clipboard_search` | All |
| `utilities` | `utils_*` | Allowed by default |

## Results and errors

- Tools with an `outputSchema` return `structuredContent` that matches it, plus one text block: a one-line summary followed by the same data as JSON (page and note tools put the plain text there instead).
- Tab, folder, note, bookmark and closed-tab ids are stable. Every tool that takes an id accepts the ids other tools return.
- Long lists are paginated. Pass `limit`, then pass the returned `nextCursor` as `cursor` until it's `null`. `total` counts every match.
- Long text is chunked. `page_read` and `notes_get` take `offset` and `max_chars` and return the text's total `length` and a `nextOffset` (`null` at the end).
- Tool failures come back as results with `isError: true` and a message that says what to do, such as "No tab with id t_123 in the user's regular Lima windows. Call tabs_list to get current ids." A refusal says what was refused and that the user can allow it. For example: "Not allowed: The user didn't allow you to see their open tabs. If they want you to, they can allow it when Lima asks again…". Invalid arguments are tool errors too. Only an unknown tool is a JSON-RPC error (`-32602`).
- Page text is untrusted web content. Lima says so in its instructions and tool descriptions.

## Tools

Annotations: **R** read-only, **D** destructive (the user can still undo it), **I** idempotent, **W** open world (reads or opens web pages).

### Context and tabs

| Tool | | What it does | Arguments |
|---|---|---|---|
| `browser_context` | R I W | Start here. The active tab, any text you selected on it, how many tabs are open, and the tab folders. | — |
| `tabs_list` | R I | Open tabs in the current window, in sidebar order. | `cursor`, `limit` (100) |
| `tabs_search` | R I | Open tabs whose title or address contains every word. | `query`, `cursor`, `limit` |
| `tabs_open` | W | Open an http(s) address in a new tab. Returns its id. | `url`, `background` (true) |
| `tabs_close` | D I | Close tabs by id. Pinned, active and in-call tabs stay open. | `ids` |
| `tabs_switch` | I | Show a tab. | `tab` |
| `tabs_move` | I | Move a tab into a folder. | `tab`, `folder` |
| `tabs_navigate` | W | Go to an address, or back, forward or reload. | `tab`, `action` (go), `url` |

### Pages

| Tool | | What it does | Arguments |
|---|---|---|---|
| `page_read` | R I W | The Reader-view article (title, byline, site, headings outline, text as light Markdown), the whole page text, or the selection, in chunks. | `tab`, `part` (article), `offset`, `max_chars` (20,000) |
| `page_find` | R I W | Where text appears on a page: offsets for `page_read` and the words around each match. | `tab`, `query`, `max_results` (20) |
| `page_screenshot` | R I W | A PNG of the visible page, at most 1280 px wide. | `tab` |

### Folders and Cleanup

| Tool | | What it does | Arguments |
|---|---|---|---|
| `folders_list` | R I | Tab folders with ids, parents and tab counts. | — |
| `folders_create` | | Make a folder, optionally with tabs. | `name`, `tabs` |
| `folders_rename` | I | Rename a folder. | `folder`, `name` |
| `cleanup_preview` | R I | Cleanup's suggestions (duplicates, idle tabs, groups), each change with a key. | — |
| `cleanup_apply` | D I | Apply chosen changes by key. | `keys` |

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

### Bookmarks, history and the timeline

| Tool | | What it does | Arguments |
|---|---|---|---|
| `bookmarks_search` | R I | Bookmarks by title or address. | `query`, `cursor`, `limit` |
| `bookmarks_add` | | Bookmark an address. | `url`, `title` |
| `history_search` | R I | Visited pages, newest first, by words and/or time range (at most 500). | `query`, `since`, `until`, `cursor`, `limit` |
| `timeline_search` | R I | Tabs you closed, or cleared with Clear All or Cleanup, by words, time and reason. | `query`, `since`, `until`, `reason`, `cursor`, `limit` |
| `timeline_reopen` | | Reopen closed tabs, back in their folder. | `ids` |
| `clipboard_search` | R I | Text, links, code and colors you copied, if clipboard history is on. | `query`, `kind`, `limit` |

Times are ISO 8601 dates or date-times, such as `2026-12-01` or `2026-12-01T09:00:00Z`.

### Utilities

`utils_calculate`, `utils_format_json`, `utils_generate_uuid` and `utils_world_time` take one `input` and return plain text.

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
| `organize_tabs` | Organize my tabs | `goal` |
| `find_closed_page` | Find that page I closed | `description` (required), `when` |

Prompts only describe which tools to use. Anything they read still asks first.

## Tests

- `swift test --package-path native --filter MCP` covers schemas, annotations, pagination, chunking, refusals and the gate (`MCPAccessTests.swift`, `MCPServerTests.swift`).
- `python3 browser/tests/mcp_server.py build/Lima.app` drives the real stdio server with a scripted client: versions, every tool's schema, structured results, pagination, chunked reading, find, refusals and hard denials, resources, prompts, the timeline, and one-click setup. With `LIMA_SCREENSHOTS=<folder>` it also saves the Integrations settings in light and dark mode.
- `python3 browser/tests/mcp_access.py build/Lima.app` covers the opt-in switch, sheets, scoped grants, bulk previews, private windows, the activity log with Undo, and revocation.
