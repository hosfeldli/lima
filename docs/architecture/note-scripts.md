# Note scripts

A note can hold small JavaScript programs: functions its tables use as
formulas (`=vat(B2)`), controls drawn in the note (buttons, sliders, inputs,
selects, charts, tables, text), and work that runs when the note opens, when
a table changes, when you press a button, or on a schedule through
Automations. Scripts are powerful inside the note and locked down outside it:
by default a script can compute and nothing else.

Round 8, items M1–M8. Checks: `browser/tests/note-scripts.test.mjs` (pure
rules, the engine with the real QuickJS, the host), `NoteScriptsTests.swift`
(the runtime's records, the library, the Automations step, MCP) and
`browser/tests/note_scripts.py` (packaged Lima).

## A script block

````markdown
```lima-script
function vat(x) { return x * 0.21 }

function render(state) {
  return [
    { type: "slider", id: "amount", label: "Amount", min: 0, max: 1000, value: state.amount ?? 100 },
    { type: "text", text: "VAT: " + vat(state.amount ?? 100).toFixed(2) },
  ];
}
```
````

The script is part of the note's Markdown, so it syncs, shares, exports and
keeps revisions like any other text, and apps read and write it over MCP as
text. What lets it *run* is not in the note (see "Approval" below).

## Pieces

| Piece | Where | What it does |
| --- | --- | --- |
| QuickJS in WebAssembly | `browser/overlay/lima/ui/vendor/quickjs.js` | The JavaScript engine scripts run in. Built by `browser/scripts/vendor_quickjs.sh` from the pins in `browser/vendor/quickjs/`; digest pinned in `browser/vendor-assets.json`. |
| Engine | `ui/note-script-engine.js` | One run: a fresh QuickJS runtime and context, the `lima` API, the limits. Classic script (the worker loads it with `importScripts`; tests load it in Node). |
| Worker | `ui/note-script-worker.js` | QuickJS and the engine, nothing else. Removes its own network globals (`fetch`, `XMLHttpRequest`, `WebSocket`, `EventSource`, `importScripts`, `indexedDB`, `caches`, `BroadcastChannel`, `Worker`, `ctypes`…) before any script runs. |
| Host | `ui/note-script-host.sys.mjs` | Owns one worker; runs one script at a time; answers `fetchJSON` through the caller's fetcher; terminates and recreates the worker on any violation or when a run stops answering. |
| Rules | `ui/note-scripts.sys.mjs` | Permissions and their plain words, script blocks and fingerprints, formula registration, controls checking, tables, the `lima` API list, the library entry rules. Pure. |
| Editor | `ui/note-scripts.js` | The script block, the permission sheet, the review card, formulas for the note's tables, triggers, autocomplete, inline errors, the console, earlier versions, the library in `/` and Settings → Notes → Scripts. |
| Browser | `LimaNoteScripts.sys.mjs` | `fetchJSON` (the only network a script gets) and scheduled runs for Automations' "Run a Note Script" step. |
| Runtime | `native/Sources/LimaRuntime/NoteScripts.swift` | This Mac's record of each note's approval and grants, and the script library, in the encrypted store. |

## Threat model

**What we defend.** Everything outside the note's own scripts: the user's
other notes, tabs, history, cookies and sign-ins, files, the clipboard, the
network, Lima's APIs, other apps. And the note itself against a script nobody
here approved.

**Who attacks.** Anyone who can put code into a note: a person who shares a
note, a collaborator on a shared note, an app over MCP, a file you import, a
synced change from another Mac (yours, possibly compromised), and a script
copied from the web into a note.

**Assumptions.** Lima's own pages and the browser are trusted. WebAssembly's
memory safety holds: a bug in QuickJS corrupts only QuickJS's own linear
memory and can't call anything the engine didn't hand it.

### Isolation (M1)

- A script runs inside QuickJS compiled to WebAssembly. Its global object has
  the ECMAScript built-ins, `lima` and `console`, and nothing else: no
  `fetch`, `XMLHttpRequest`, `WebSocket`, timers, DOM, `importScripts`,
  `require`, QuickJS's `std`/`os` modules, or any Lima API. The node test
  checks the exact surface.
- QuickJS runs in a dedicated worker. In a Lima page the worker starts from a
  blob URL, so it takes the page's Content Security Policy: `default-src
  'none'; connect-src 'none'; script-src resource://lima-ui
  'wasm-unsafe-eval'; worker-src blob:`. Even the worker's own code can't
  reach the network (the packaged check starts such a worker and watches a
  local server get nothing). The worker also deletes its network globals
  before a script runs. Scheduled runs use a ChromeWorker in the browser
  process, with the same removal; the script still sees only QuickJS.
- Each run gets a new QuickJS runtime and context: runs share no state, and a
  script can't leave anything behind for the next.
- Limits per run: **2 seconds of CPU** (QuickJS's interrupt handler, counted
  across every slice of the run), **16 MB of heap**
  (`runtime.setMemoryLimit`), a 512 KB stack, 15 seconds in all while
  waiting for fetches, 20 fetches, 200 console lines, and 512 KB returned. A
  run that breaks the time or memory limit is stopped and its worker
  terminated; the next run gets a new one. A worker that stops answering is
  terminated from the host after the whole budget.
- What a run returns is data: JSON values. Controls are checked against a
  fixed list of kinds and fields and drawn by Lima's own components with
  `textContent`; nothing a script returns is ever inserted as HTML.

### Permissions (M2, M6)

Every `lima` call that reads or changes anything outside the script needs a
permission, granted per note, on this Mac:

| Permission | In words | Calls |
| --- | --- | --- |
| `tables.read` | Read this note's tables | `lima.tables.list`, `lima.tables.read` |
| `tables.write` | Change this note's tables | `lima.tables.write`, `setCell`, `addRow` |
| `clipboard.write` | Copy to the clipboard | `lima.clipboard.write` |
| `fetch:<host>` | Fetch from api.github.com | `lima.fetchJSON(url)` for that host |

- A call without its permission throws inside the script and the run reports
  what it needed. When you started the run (Run, a button, a control), a
  sheet asks in those words; a run you didn't start (opening the note, a
  table changing, a formula, a schedule) never asks; the block offers
  "Allow…" instead and a schedule fails saying what's missing.
- Grants are listed and revocable in the script's ⋯ → Permissions, and per
  note in Settings → Notes → Scripts (Revoke All).
- `lima.fetchJSON` is done by the browser (`LimaNoteScripts.fetchJSON`), not
  the sandbox: it checks the grant again in the browser process; HTTPS to the
  granted host (plain HTTP only to `localhost`/`127.0.0.1`), no user name or
  password in the address; `credentials: "omit"` (no cookies, no HTTP auth,
  no client certificates), no referrer, `redirect: "error"` (a redirect can't
  move it to another host), `cache: "no-store"`, 10 seconds, 1 MB read as a
  stream and cut off past the limit, and the body must parse as JSON. The
  script gets the parsed value. Table changes in the editor are one undoable
  edit.

### Approval: what arrives from elsewhere is paused (M7)

The runtime keeps, per note and only on this Mac (`noteScripts.v1` in the
encrypted store; never synced, shared or exported with the note): the
SHA-256 fingerprint of the note's scripts as approved, the grants, and
whether you paused them. A note's scripts run only while their fingerprint
matches.

- Anything that brings code from elsewhere (a shared note, a synced note or
  change, a note an app writes over MCP, an import, a restored version) has
  no matching record here, so its scripts don't run. The note opens with a
  review card: the code, and what it asks for (read from the code: its
  `lima` calls and the hosts it fetches), each permission a checkbox. Run
  Scripts records the fingerprint and the permissions you left checked;
  Keep Paused leaves it.
- Your own typing in a script keeps it running, but only when it was running
  just before (or the note had no scripts). Editing a script that arrived
  paused doesn't approve someone else's code.
- If anyone else changes an approved script (an app, a collaborator, sync),
  the fingerprint stops matching and the scripts pause again.
- Only Lima's own pages can approve, grant, pause or read these records
  (`notes.scripts.*`, origin `.browser`). An app over MCP can write a script
  (`notes_create` blocks of type `script`, or Markdown) and read it back
  (`notes_get` → `scripts`, `scripts_status`), never approve or grant one.
- A locked note's scripts run only while it's open in the editor.

### What remains

- A script you approve can still do what you allowed, with data from the
  hosts you allowed: a fetch grant lets it send what it read from the note's
  tables to that host in the address. The sheet says which host.
- Denial of service inside the limits: a script can use 2 seconds of CPU
  each time it runs.
- `fetchJSON` to `localhost` reaches services on this Mac; it needs its own
  grant naming the port.
- QuickJS bugs. WebAssembly confines them to the engine's memory; the
  vendored build is pinned and updated with `vendor_quickjs.sh`.

## The `lima` API

| Member | Needs | What it does |
| --- | --- | --- |
| `lima.tables.list()` | `tables.read` | `[{ name, index, columns }]`; a table's name is the heading above it, or "Table 2". |
| `lima.tables.read(nameOrIndex)` | `tables.read` | `{ name, index, columns, rows: [{ Column: value }], cells }`; numbers read as numbers. |
| `lima.tables.write(nameOrIndex, rows)` | `tables.write` | Replaces the rows (objects by column name, or arrays). |
| `lima.tables.setCell(nameOrIndex, row, column, value)` | `tables.write` | One cell; rows count from 0, columns by name or number. |
| `lima.tables.addRow(nameOrIndex, row)` | `tables.write` | A row at the end. |
| `lima.clipboard.write(text)` | `clipboard.write` | Copies text. |
| `await lima.fetchJSON(url)` | `fetch:<host>` | JSON from a granted host (see above). |
| `lima.note` | | `{ title, trigger }`: trigger is `open`, `run`, `button`, `change`, `tableChange`, `schedule` or `formula`. |
| `lima.state` | | The controls' values by id; a button's function may change it and render() sees the change. |
| `console.log/info/warn/error` | | To the block's console (200 lines a run). |

`LIMA_API` in `note-scripts.sys.mjs` lists these for autocomplete and docs;
the node test checks it covers exactly what the sandbox exposes.

### Functions Lima calls

- `render(state)` returns controls; it runs when the note opens, after Run,
  and after any control or button.
- `onOpen()` runs when the note opens; `onTableChange()` when you change one
  of the note's tables (not when a script does); `onSchedule()` from an
  automation (another function can be chosen).
- Any other top-level `function name(…)` is a **formula function** (M3): a
  table cell `=vat(B2) + 1` calls it with the cell values. Results are cached
  by arguments; until a result arrives the cell shows "…", and an `async`
  function (one that fetches) works the same way. A function must return a
  number (true and false count as 1 and 0). The table engine's own functions
  (`sum`, `round`…) keep their names. Scripts saved to the library as
  **global** add their functions to every note's tables; a note's own
  function of the same name wins.

### Controls (M4)

`render()` returns an array (or `{ controls }`) of:

| Type | Fields |
| --- | --- |
| `button` | `label`, `run` (a function in the script), `primary` |
| `slider` | `id`, `label`, `min`, `max`, `step`, `value`, `onChange` |
| `input` | `id`, `label`, `value`, `placeholder`, `kind: "number"`, `onChange` |
| `select` | `id`, `label`, `options` (strings or `{ value, label }`), `value`, `onChange` |
| `chart` | `kind: "bar" \| "line"`, `label`, `data: [{ label, value }]` (Lima's chart block) |
| `table` | `label`, `columns`, `rows` (arrays or objects) |
| `text` | `text`, `tone: "muted" \| "good" \| "bad"` |

Up to 40 controls; unknown kinds and fields are dropped and the block says
why.

## Triggers (M5)

- **Open**: `onOpen` then `render`, for approved scripts only.
- **Button**: the button's function then `render`.
- **Table change**: `onTableChange` 0.7 seconds after you stop changing a
  table.
- **Schedule**: Automations' step "Run a Note Script" (`noteScript`, with
  `note` and `function`, validated by `Automations.swift`) on any of
  Automations' triggers (a time of day, every few minutes, a date…). The
  browser reads the saved note, refuses scripts that aren't approved or are
  paused, runs the function in the sandbox with the note's grants (never
  asking), writes table changes back as one edit (`agent:note-script`, so
  Version History shows "before an app's edit"), and reports the function's
  return value as the step's result.

## The editor (M8)

- The script block highlights JavaScript and marks `lima.…` calls, numbers
  its lines, and completes the `lima` API as you type (`lima.` then Tab or
  Return; ↑↓ to choose).
- An error shows under the code with its line ("Line 3: TypeError: …"), and
  that line number turns red.
- Console opens a pane with what the script logged.
- ⋯ → Earlier Versions lists the versions of this script from the note's
  revisions; Restore puts one back (⌘Z undoes it).
- ⋯ → Save to Script Library keeps it (name, and whether it's global).
  `/` → Script inserts a starter; `/` lists library scripts by name.
  Settings → Notes → Scripts renames, edits, makes global or deletes them,
  and lists notes whose scripts have permissions here.

## Bridge

`notes.scripts.state { id }` → `{ approved, grants, paused, status }`;
`notes.scripts.approve { id, hash, grants }`; `notes.scripts.grant { id,
grants }`; `notes.scripts.pause { id, paused }`; `notes.scripts.forget { id }`;
`notes.scripts.list`; `notes.scripts.library.list | save { entry } | delete
{ id }`. All are refused to apps (`not_authorized`). The browser answers
`noteScriptFetch { noteId, url }` for a Lima page. See
`protocols/ipc/bridge-v1.md`.

## Licence

QuickJS is © Fabrice Bellard and Charlie Gordon, MIT licence;
quickjs-emscripten (the WebAssembly build and its TypeScript wrapper) is ©
Jake Teton-Landis, MIT licence. Their notices lead
`ui/vendor/quickjs.js`. Versions: quickjs-emscripten-core 0.32.0,
@jitl/quickjs-singlefile-browser-release-sync 0.32.0 (QuickJS 2025-09-13, bellard/quickjs f1139494,
inside), @jitl/quickjs-ffi-types 0.32.0. Bundle sha256
`80decc01b58f2bbb8365d3538031dff1aa53287a829bb9f8ee027471f6cbd0be`.
