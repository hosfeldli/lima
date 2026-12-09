# Browser bridge protocol v1

Transport: lima-host child process spawned by trusted chrome (`LimaBridge.sys.mjs`) via Subprocess pipes.
Framing: 4-byte little-endian length + UTF-8 JSON (max 4 MiB). Host exits on stdin EOF.

Request  `{ "v": 1, "id": "7", "method": "host.ping", "params": {...} }`
Response `{ "v": 1, "id": "7", "ok": true, "result": ... }` or `{ ..., "ok": false, "error": { "code", "message" } }`
Event    `{ "v": 1, "event": "notes.changed", "data": ... }`

| Method | Params | Result |
|---|---|---|
| `host.hello` | — | protocol, hostVersion, pid, methods |
| `host.ping` | — | pong, time |
| `support.diagnostics` | — | `{ id, name, state, detail }[]`, `state` being `ok`, `warn`, `bad` or `unknown` (it couldn't be checked). Browser only |
| `support.report` | `description?`, `includeLogs?`, `includeOperations?`, `diagnostics?` (`{ name, state, detail }[]`), `preview?`, `text?`, `open?`, `mail?` | `{ path, bytes }`, or `{ text }` with `preview`, which saves nothing. `text` is a reviewed preview, saved unchanged. `open: false` only saves; `mail: false` saves and shows the file in Finder without an email draft (Report Issue's Save Report). Browser only |
| `support.compose` | `description?`, `replyTo?`, `includeOperations?`, `includeLogs?`, `diagnostics?` | `{ sections: { id, title, lines[] }[], endpoint }`: Report Issue's preview, every line after redaction (`Support.redact`: web addresses reduced to their site, emails, tokens, secrets and home folders removed; the description and `replyTo` as you wrote them). Sends nothing. Browser only |
| `support.send` | `sections` (`{ id, title, lines[] }[]`, 1–20, ≤ 6,000 lines of ≤ 4,000 bytes each), `replyTo?`, `screenshot?` (`{ type: image/jpeg\|image/png, data: base64 ≤ 1.5 MB }`) | `{ reference, bytes }`. Uploads exactly `{ schema: 1, sections, replyTo?, screenshot? }`, gzipped (≤ 2 MB), with `X-Lima-Proof` (18-bit SHA-256 proof of work), to `ReportUpload.endpoint`: HTTPS to reports.lima.liamhosfeld.com or `lima-report-intake-*.run.app`, or (`LIMA_REPORT_ENDPOINT`, tests) plain HTTP to this Mac. No cookies, cache or identifiers. `reference` matches `LIMA-[0-9A-Z]{6}`. Browser only |
| `diagnostics.ops` | `entries` (`{ at, kind, detail, outcome?, ms?, private? }[]`, ≤ 500), `closing?` | `null`. Feeds the operations journal (below). `private` entries are dropped. `closing` says the browser is quitting normally. Browser only |
| `pages.prefs` / `pages.pref` / `pages.setPref` / `pages.takePref` | — / `key` / `key`, `value` / `key` | What Lima's pages remember, encrypted. Browser only, and never from private windows. `takePref` reads and removes in one step. `setPref` broadcasts `pages.pref { key }`, without the value |
| `tabs.similarity` | `texts` (at most 200, 300 characters each; `[]` only loads the model) | `{ available, scores }`: how alike each pair is, -1–1, for i < j in row order, from macOS's on-device NaturalLanguage word and sentence embeddings. Cleanup sends tab titles, site names and address words from normal windows only; vectors stay in memory until the runtime quits and nothing is written to disk. Browser only |
| `auth.evaluate` | `{ operation: ActionOperation, projectRoots: [path] }` | `AuthorizationResult` |

Error codes: `bad_request`, `unsupported_protocol_version`, `unknown_method`, `not_authorized`,
`confirmation_required`, `deadline_exceeded`, `internal_error`. Source of truth: `native/Sources/LimaProtocol`.

Live browser events are delivered to identified browser connections. Tool clients receive their own request responses. Each browser connection has a bounded, ordered writer that closes an unresponsive peer independently of runtime work.

### Clear All

`browsing.list` accepts an optional `groupId` and returns History summaries. A Clear All operation records web tabs with reason `clear` and a shared group ID. Browser-only `browsing.recovery` retrieves one encrypted recovery record by entry ID. Records may include tab order, temporary-group details, container identity and bounded Gecko session state. Private windows skip persistent recovery.

Browsing Rewind (browser origin only): `browsing.record` stores closed, cleared and archived tabs; a `thumbnail` (JPEG or WebP data URL, at most 120 KB) moves to its own sealed file and is never kept in the record. `browsing.list` also accepts `ids`. `browsing.timeline` returns `{ rows, more }`, newest first, each row `[id, url, title, at, reason, groupId, folder, folderId, spaceName, restoredAt, name]`, paged by `before` (5,000 at most). `browsing.media` takes `items: [{ key, id?, url }]` (120 at most) and returns `{ key: { thumbnail?, icon? } }`, falling back from a record's own picture to its address's. `browsing.thumbnails.put { url, data, at? }` keeps the latest picture of a History page. `browsing.thumbnails.configure { budget }` sets the byte budget (0 turns pictures off and deletes them) and returns `browsing.thumbnails.usage`'s `{ bytes, count, budget, entries }`. `browsing.clearHistory { since?, host? }` deletes records and pictures from `since` (ms), for one site and its subdomains, or all of them; `browsing.forgetPages { urls }` deletes those addresses' records and pictures. `browsing.configure { retentionDays }` (7, 30, 90 or 365) sets how long records keep and returns the usage, now with `retentionDays` and `saved`. `browsing.saveSession { name, pages: [{ url, title?, at?, folder?, from? }] }` (500 pages at most; `from` names a record whose picture comes along) keeps the pages as records with reason `saved`, the session's `name` and a new `groupId`, which it returns; saved records never expire (5,000 at most). `browsing.forgetSession { groupId }` deletes one. Records keep 30 days to start (the days chosen) and 10,000 entries; pictures are deleted with their record and oldest first past the budget. A record may carry `userContextId` (the tab's container, absent for none), which `browsing.list` returns so a restore reopens the page in that container while it still exists. Containers keep two `pages.setPref` keys of their own, both encrypted like every page pref: `containers.logins` (`{ guid: [userContextId] }`, the containers each saved login was saved or used in; never the login itself) and `containers.readLater` (`{ url: userContextId }`, the container a Reading List page was saved from).

## Origins and trust

Every caller that isn't Lima's own interface passes `SecurityPolicy` before a method runs:
- An app connected to Lima over MCP reaches only `host.hello`, `host.identify`, `host.ping`, `mcp.tools` and `mcp.tool` (see Apps that connect to Lima). Every other method belongs to Lima's own interface.

The MCP server (`lima-host mcp`) only translates JSON-RPC: `tools/list` reads `mcp.tools` and `tools/call` sends `mcp.tool { name, arguments }`, each on its own runtime connection, so a call waiting for the user never blocks `ping`, other calls or `notifications/cancelled` (a cancelled call is interrupted and gets no response). `resources/read` sends `mcp.tool` for the tool behind the resource (`lima://tabs` → `tabs_list`, `lima://folders` → `folders_list`, `lima://notes/{id}` → `notes_get`), so it passes the same gate; `resources/list`, `resources/templates/list`, `prompts/list` and `prompts/get` are answered by the server itself (`MCPResources.swift`). The runtime validates arguments against the tool's input schema. Tool-level failures, invalid arguments included, are results with `isError: true` and an actionable message ("Not allowed: …" for refusals and hard denials); only an unknown tool is JSON-RPC `-32602`, and an unknown resource `-32002`. The server negotiates `protocolVersion` from `2025-06-18`, `2025-03-26` and `2024-11-05`, answering with the newest for any other, and leaves out fields an older version doesn't define. It holds one more connection for the session and exits when Lima ends it.

- A client states its origin in `host.identify`. `browser` is granted only to a peer whose code signature
  satisfies the daemon's own designated requirement (checked on the socket's audit token). The `--stdio`
  relay claims it only after verifying that its parent is the bundle's engine, signed by the same
  certificate: the compiled `Contents/MacOS/lima`, or `Contents/MacOS/zen` in a repacked bundle that has one. Other claims fail with
  `not_authorized`. Debug builds accept any peer when `LIMA_TRUST_ANY_PEER=1`.
- `host.shutdown` requires the browser origin or a signature-verified lima-host peer (build replacement).
- The socket directory must be owned by the user with mode 0700, or neither side uses it.
- The runtime starts when a browser relay or MCP client connects and stops 10 seconds after its last socket connection closes (`LIMA_IDLE_EXIT_SECONDS` changes the pause, `LIMA_KEEP_DAEMON` keeps it running). A runtime nobody connects to stops after a minute. It starts no repeating timers: the daily backup is checked when a browser connects and when the Mac wakes. At start it removes the Lima 5 background launch agent (`dev.lima.runtime`).

## Locking Lima with a PIN

All `security.lock.*` methods are browser-origin only. The browser (`LimaAppLock`) draws the lock screen; about:lima pages reach these methods only through Settings → Privacy & Security (`browser` request `appLock`). A new PIN is exactly 4 digits; one set before 6.2 (4–12 digits) still verifies. The PIN is stored only as `PINRecord` (PBKDF2-SHA256, 16-byte salt, 310,000 rounds, and `length`, the number of digits, so the browser can show that many dots and check on the last one; a pre-6.2 record gets `length` the first time it matches) in `settings/security.pin`, with wrong tries in `settings/security.pinLockout` (four free, then waits of 30 s, 1, 5 and 15 min, then 1 h).

| Method | Params | Result |
|---|---|---|
| `security.lock.status` | — | `{ enabled, pinSet, pinLength, pinNeedsUpdate, locked, biometrics, wait, failures, attemptsBeforeWait }`. `pinLength`: digits in the PIN, or null for a pre-6.2 PIN not yet entered; `pinNeedsUpdate`: the PIN isn't 4 digits. `enabled`: Lima asks for the PIN when it opens; `pinSet`: a PIN exists (possibly only for Censor Mode) |
| `security.lock.lock` | — | status. Locks when a PIN is set |
| `security.lock.verify` | `{ pin }` | `{ ok, wait, attemptsBeforeWait, pinNeedsUpdate }`; unlocks on a match. `not_authorized` while a wait runs |
| `security.lock.release` | — | status. The browser confirmed Touch ID or the Mac password (Lima's unlock card, or macOS's prompt in builds without it): unlocks and clears wrong tries |
| `security.lock.setPIN` | `{ pin, current?, lockOnOpen? }` | status. Exactly 4 digits (`bad_request` "A PIN is 4 digits (0–9)." otherwise); `current` is required to change an existing PIN. `lockOnOpen: false` (Censor Mode's sheet) sets a PIN that doesn't lock Lima when it opens; omitted keeps the existing record's choice (new PINs lock) |
| `security.lock.check` | `{ pin }` or `{ deviceOwner: true }` | `{ ok, wait, attemptsBeforeWait, pinNeedsUpdate }`. Checks the PIN without unlocking or locking anything (turning Censor Mode off); wrong tries count and wait like `verify`. `deviceOwner` (macOS confirmed it's you) clears wrong tries |
| `security.lock.requireOnOpen` | `{ pin, on? }` or `{ deviceOwner: true, on? }` | status. Turns asking for an existing PIN when Lima opens on or off |
| `security.lock.disable` | `{ pin }` or `{ deviceOwner: true }` | status. Deletes the PIN (both uses) |
| `security.censor.status` | — | `{ ok, on, known }`. Whether Censor Mode is on, from the encrypted store; the browser's `lima.censor.on` pref is only a locked mirror reconciled to this at launch, on reconnect and whenever the pref changes. `known: false`: nothing saved yet, so the browser saves its pref's value once |
| `security.censor.set` | `{ on: true }`, or `{ on: false, pin }` / `{ on: false, deviceOwner: true }` | `{ ok, on, known }`, plus `wait`, `attemptsBeforeWait`, `pinNeedsUpdate` after a PIN try. On needs nothing; off needs the right PIN (wrong tries count and wait like `verify`, `ok: false` and still on) or the browser's Touch ID / Mac password check, the only way when no PIN is set (`not_authorized` for a PIN then) |

The runtime starts locked when a PIN is set and locks again when its last browser connection closes. While it's locked, `mcp.tool` fails with `not_authorized` ("Lima is locked…"), so connected apps wait.

### Lima's unlock card

Touch ID and the Mac's password are asked in Lima's own card, drawn by Lima's helper app over the window that asked (`LimaUnlockCard.sys.mjs`; `UnlockCard.swift`, `UnlockCardPanel.swift`; docs/architecture/secrets.md). Browser-origin only.

| Method | Params | Result |
|---|---|---|
| `security.auth.present` | `{ purpose: "unlock" \| "censor" \| "settings", allowPIN?, detail?, frame?: { x, y, width, height }, pid? }` | `{ result: "authenticated" \| "pin" \| "cancelled" \| "unavailable", method?: "touchid" \| "password", message? }`. Shows the card (one at a time; a second ask is `cancelled`) and waits up to two minutes (the browser allows 130 s). `frame` is the window in Gecko's screen points (top-left origin); `pid` the browser process to give the keyboard back to. `authenticated` clears wrong-PIN waits, and for `unlock` unlocks the runtime too. `pin`: you chose Use PIN (`allowPIN`). `unavailable`: no helper app in this build; the browser then uses macOS's prompt. `note` and `vault` purposes are refused (`bad_request`): they open keys through their own methods. Test profiles (`LIMA_KEY_FILE`) never show a card: `<data>/unlock-card-standin` answers, and the request is written to `unlock-card-standin.request.json` |

### The vault

A container whose cookies are sealed while it's locked (`LimaVault.sys.mjs`, `Vault.swift`). Browser-origin only; the runtime never reads the payload.

| Method | Params | Result |
|---|---|---|
| `vault.status` | — | `{ exists, unlocked, gate: "none" \| "presence" \| "biometry" \| null, enclave, biometrics, savedAt }` |
| `vault.create` | — | status. Makes the vault key (Secure Enclave, Touch ID only where the Mac has Touch ID), unlocked. A second call returns the existing vault |
| `vault.unlock` | `{ frame?, pid?, detail? }` | status plus `{ ok, result, method?, payload, message? }`. Asks in the unlock card (purpose `vault`, no PIN); `payload` is what `vault.save` sealed (null if nothing). `ok: false` with `result` `cancelled`, or `failed` when the key can't be opened any more (fingers changed) |
| `vault.save` | `{ payload, lock? }` | status. Seals `payload` (≤ 8 MB) with the vault key into `vault/bundle.sealed`; `lock: true` forgets the key afterwards. `not_authorized` while locked |
| `vault.lock` | — | status. Forgets the key |
| `vault.reset` | — | status. Deletes the key and the bundle |

The key is also forgotten when the last window closes.

### Firefox's encrypted storage

`LimaKeyStore.sys.mjs` replaces Firefox's Keychain-backed OSKeyStore; its secrets live in Lima's secrets store as `oskeystore/<label>`. Browser-origin only.

| Method | Params | Result |
|---|---|---|
| `keystore.get` | `{ label }` | `{ secret }`: base64, or null |
| `keystore.set` | `{ label, secret }` | `{ ok }`. `secret` is 32 bytes, base64 (`bad_request` otherwise) |
| `keystore.delete` | `{ label }` | `{ ok }` |

`storage.exportRecoveryKey { passphrase }` is browser-origin only and always writes to `~/Documents/Lima Recovery Key.limakey` (numbered if one exists); callers can't choose the path. `storage.exportRecoveryKey`, `storage.snapshotNow` and `storage.restoreSnapshot` are refused to Lima pages other than Settings.

## Updates

All `update.*` methods are browser-origin only. Development builds report phase `disabled`.

| Method | Params | Result |
|---|---|---|
| `update.status` | — | `{ phase, currentBuild, version?, build?, critical?, checkedAt, error, canRollBack, lastInstall? }` |
| `update.check` | — | status. Fetches `LimaUpdateFeedURL` and `.sig`, verifies the Ed25519 signature against `LimaUpdatePublicKey`, then downloads, digest-checks, extracts and code-signature-checks a strictly newer build (phase `ready`) |
| `update.install` | `{ browserPid }` | status (`installing`). Starts `lima-host apply-update`, which waits for that pid to exit, swaps the bundle, re-verifies it (restoring the old copy on failure), keeps the old copy for rollback and relaunches Lima |
| `update.rollback` | `{ browserPid }` | status. Reinstalls the copy kept by the last update |

Event `update.status` carries the same object whenever the phase changes. Phases: `disabled`, `idle`,
`checking`, `available`, `downloading`, `ready`, `installing`, `failed`.

## Note images, folders and the archive

`notes.image.add { source, alt?, width? }` turns an HTTPS image address (or a local preview) or an absolute or `~/…` file path into an encrypted note attachment. Lima fetches it once without cookies, checks that it decodes as an image, re-encodes it as PNG (dropping metadata, longest side at most 2400 px, at most 25 MB in) and returns `{ id, markdown, bytes }`, where `markdown` is `![alt|width](lima-attachment:id)`. In note Markdown, `|width` after the alt text sets an image's width: a percentage such as `50%` or pixels such as `320`.

Notes are bookmarks, so folders and the archive are bookmark folders under Notes; these methods ask the browser (`browser.request` kinds `notesOutline`, `notesOrganize`, `notesArchive`, `notesUnarchive`). `notes.folders` (notes:read) returns `[{ folder, archive, notes: [{ id, title }] }]` by folder path. `notes.organize { id, folder }` moves a note into a folder path such as `Recipes/Desserts`, creating folders (up to four levels). `notes.archive { id }` moves a note to Notes/Archive and remembers where it came from; `notes.unarchive { id }` puts it back (or in Notes if that folder is gone). All three need notes:write. The browser reports every note in the archive (subfolders included) with `notes.syncArchived { ids }` (browser only), which the runtime saves; `notes.list` marks them `archived`. `search.query` leaves out trashed, archived and permanently deleted notes.

Fenced `calculator` blocks render number inputs and rows computed from them: `{ title?, inputs: [{ id, label, value, min?, max?, step?, unit? }], rows: [{ id?, label, value, unit?, decimals? }], note? }`. A row's `value` is a formula: numbers, input ids and earlier row ids, `+ - * / % ^`, parentheses, and `round(x, digits)`, `ceil`, `floor`, `min`, `max`, `abs`, `sqrt`. A small parser evaluates it; nothing else runs.

## Notebook value blocks and search

Notes support value blocks: `{{name := 120}}` defines an adjustable number, shown as a light grey block, and `{{expression}}` shows a live result computed with the calculator formula rules from defined names and the input and row ids of calculators in the same note. Calculators can read defined names too. Typing @ in a note opens a picker of these values. The MCP tool `notes_update` replaces a note's Markdown as one undoable edit.


Search selection records accept `search.select { key, query, title? }`. While on-device learning is on (Settings → Privacy), the runtime learns them in its encrypted `search` model, with decay; while it's off nothing is learned or used. `search.query` can take a `source` filter and returns locally learned ranking signals for matching query words; each indexed result has `matched`: `words` (its words, their starts or one slip) or `meaning` (found only by the sentence model), which Lima Search shows as "by meaning". `search.prepare` loads the language models for hybrid search (BM25, trigrams and meaning, fused by reciprocal rank) and `search.related { query }` returns words near the typed ones. The `learning.*` methods (browser only, never from private windows) are listed in `docs/architecture/learning.md`.

Mini Lima and system helpers (browser only): `system.pointerScreen` returns the usable area of the display under the pointer (`{ left, top, width, height, layout }`, top-left desktop coordinates) so Mini Lima opens where you're working, and `layout` keys its remembered size per display arrangement. `system.previousApp` returns `{ bundleId, name }` of the app that was in front before Lima (for per-app link rules), and `system.activatePrevious` gives that app focus back when Mini Lima closes. Only the bundle ID and name are kept, in memory. `emoji.catalog` returns every emoji grouped by category (skin-tone variants left out) for the quick emoji picker. `system.openSettings` also opens `fullDisk` (Full Disk Access) and `calendars`.

Power and touch (browser only): `system.power` returns `{ onBattery, lowPower, saving }` (IOKit's providing power source and `ProcessInfo.isLowPowerModeEnabled`), read when the browser asks and never polled, so the sidebar can unload idle tabs sooner and pause page pictures. `system.haptic { pattern }` taps the Force Touch trackpad once (`NSHapticFeedbackManager`) for `"snap"` (a tab into a folder), `"group"` (a group forms) or `"split"` (a split view locks in), and returns false for anything else. A connected app gets `null` and `false`.

Calendar (browser only, read-only): `calendar.status` returns `{ access }` (`fullAccess`, `writeOnly`, `denied`, `restricted` or `notDetermined`) without prompting. `calendar.requestAccess` shows macOS's prompt once, when you turn on "Use the Calendar app" for Today, and returns the same. `calendar.events` returns today's and tomorrow's events as `[{ id, title, startsAt, endsAt?, allDay, calendar?, joinURL? }]` (ms since 1970; `joinURL` is a Meet, Zoom, Teams, Webex, Whereby or FaceTime link found in the event's URL, location or notes), and nothing unless access is full. Nothing is stored.

### Data from earlier versions

Lima 6 removed the built-in AI agents, activity recording and weekly reports, Image Studio, dictation, and the Messages and Google Workspace integrations. Their bridge methods (`chat.*`, `task.*`, `schedule.*`, `workspace.*`, `agents.*`, `journal.*`, `briefing.*`, `context.*`, `dictation.*`, `messages.*`, `integrations.google.*`, `image.*`, `vector.*`, `animation.*`, `studio.*`, `project.*`, `fs.*`, `background.*`) are gone. What they stored stays in the encrypted store and on disk, and is read only by these browser-only methods:

| Method | Params | Result |
|---|---|---|
| `legacy.status` | — | `{ activity: { events, reports }, conversations, workspaces }`: what earlier versions left, so the browser can show its one-time notices |
| `legacy.exportActivity` | `path`, `reveal?` | `{ path, events, reports }`. Writes `Activity.md` and `Weekly Reports/*.md` into a new folder at `path`; refuses an existing path. Reads only |
| `legacy.deleteActivity` | — | `{ events, reports }`. Deletes stored activity, weekly reports and the old recording settings |
| `legacy.revealStudio` | `document?` | `{ path }`. Shows an Image Studio document folder (or the folder holding them) in Finder |
| `data.exportConversations` | `path`, `reveal?` | `{ path, conversations }`. Writes each saved AI conversation as Markdown, with its attachments and saved images, into a new folder. Reads only |

On the first launch with stored activity, browser chrome shows one notification bar offering the export; after an export, Delete, or closing the bar, it calls `legacy.deleteActivity`. If the user had AI conversations or workspaces, one sheet (shown once, `lima.retired.agentsNoticeShown`) points to Settings → Integrations. Old `about:lima?view=image` tabs show a page that reveals the files in Finder.

### Browser migration and requests

`migration.workspaceFolders` is a browser-chrome-only snapshot of the legacy ID, name, parent, tabs, folder styles, bookmarks, and linked pages. It omits workspace credentials, permissions, and filesystem paths. The browser reconciles this snapshot with its saved session and Places.

`browser.request` carries `requestId` and `kind` with the operation's arguments. Browser chrome chooses a regular window and completes the request once through `browser.reply { requestId, result?, error? }`. Cleanup and Notebook routing do not use workspace identity.

`notes.attachment.capturePDF { url }` is a browser-only capture method for public HTTPS documents and loopback previews. It validates a PDF signature, stores the file in the encrypted Notebook attachment store and returns `{ id }`. The size limit accounts for base64 expansion in subsequent attachment replies.

Notebook methods added in 6.1, all browser only:

- Versions: `notes.history { id }` → `[{ at, revision, title, characters, words, replacedBy }]` newest first; `notes.version { id, revision }` → `{ …, markdown }`; `notes.restoreVersion { id, revision }` → the note, after keeping its current text as a version. A version is kept before a burst of edits that starts 10 minutes after the last one, and before another author or a restore.
- Drafts: `notes.draft.put { id, revision, markdown, title }`, `notes.draft.get { id }` (or null), `notes.draft.clear { id }`. Locked notes refuse drafts.
- CRDT journal ([notebook-sync.md](../../docs/architecture/notebook-sync.md)): `notes.crdt.get { id }` → `{ id, updates, pending, revision, pushed, at }` or null (base64 Yjs updates); `notes.crdt.append { id, update, pending?, revision? }` → `{ count }` (`pending` from the editor until its save lands); `notes.crdt.commit { id, updates, revision? }` moves those pending updates into the saved state (idempotent); `notes.crdt.replace { id, state, pushed?, revision? }` compacts the saved state, keeping pending; `notes.crdt.discard { id }` drops pending. Locked notes keep no journal.
- Notebook sync (off by default): `notes.sync.status` → `{ enabled, available, folder, otherMacs, configured, lastPull }`; `notes.sync.enable { code? }` → `{ code }` (without a code starts a new sync, refused if the folder already holds one; a wrong code is refused); `notes.sync.disable { forget? }`; `notes.sync.code` → the code or null; `notes.sync.push { records: [{ n, u, t? }] }` → `{ logBytes }` (appends sealed records to this Mac's log); `notes.sync.compact { records }` (rewrites this Mac's log under a new generation); `notes.sync.pull` → `{ records: [{ n, u, t, a, d }], cursors }` (other Macs' records since the last `notes.sync.ack { cursors }`); `notes.sync.export { path, records, code? }` → `{ path, code }`; `notes.sync.import { path, code }` → `{ records }`; `notes.sync.adopt { id, title, markdown }` creates a note another Mac made under its id. All browser only.
- Locked notes: `notes.secure { id }` (wraps a new per-note key for the Secure Enclave key in `settings/notes.secureKey`), `notes.open { id, frame? }` (asks in Lima's unlock card over the window `frame`, Touch ID in the card or the Mac's password; returns the note with its text), `notes.relock { id? }`, `notes.unsecure { id }`. A locked note's `markdown` is empty in `notes.get`, `notes.list` (`secured: true`, empty excerpt), `notes.changed` and search; `notes.apply` refuses it while closed and always for apps (`agent:` authors).
- Links: `notes.brokenLinks { id? }` → `[{ noteId, noteTitle, target, suggestionId?, suggestion? }]`; `notes.merge { from, into }` → `{ changed: [id] }` (each undoable with `notes.undo`; the browser trashes `from`); `notes.forURL { url }` → `[{ id, title, modifiedAt }]` from an in-memory index of the addresses notes mention; `notes.graph {}` without an id → `{ nodes: [{ id, title, links }], edges: [{ from, to, kind }] }` for the whole Notebook.
- Canvases: `notes.canvasArrange { id, layout?, ids?, frame?, columns?, gap? }` and `notes.canvasOrder { id, ids, to }` return the edits `canvas_arrange` and `canvas_order` make (`layout` is grid, row, column, flow, research or tidy; `to` is front, back, forward or backward), for the page to apply with `notes.apply` as one undoable edit, so a person's Arrange and Bring to Front give the same result as an app's. `research.addCard { boardId, card, x?, y? }` places a card where it was dropped or double-clicked, in the same step.
- Web highlights: `highlights.pages` → addresses with highlights; `highlights.list { page? }`; `highlights.put { highlight: { id, page, title, exact, prefix, suffix, start, end, color, note, createdAt, modifiedAt } }` (http(s) pages only, passages up to 10,000 characters); `highlights.delete { id }`. Each change broadcasts `highlights.changed { page }`.
- `storage.verifySnapshot { name }` → `{ ok, records, unreadable, notes, attachments, missingAttachments }`, read-only.
- `shortcuts.quickNote { value? }` reads or sets the global Quick Note shortcut ("" is off, the default); pressing it calls `note.summon`, which brings Lima forward and broadcasts `ui.quickNote`.

### Freeze reports (hang watchdog)

While a browser connection is identified, the runtime sends it the event `host.ping { seq, at }` every 2 s (no timer runs without one; a pause in the runtime itself longer than the 10 s limit, such as sleep, restarts the count). The browser answers from its main thread with `diagnostics.pong { seq }` → `{ report }`. After 10 s without an answer (`LIMA_HANG_SECONDS` in tests) the runtime writes `hang-<stamp>.json` (0600) in `~/Library/Logs/Lima/Hangs` (`LIMA_LOG_DIR`), keeping the newest 10. When the next answer comes, `report` names that file and the browser adds `diagnostics.hangDetails { id, details }` (≤ 200 KB): the Lima work running, with JS stacks, how late the ping arrived, and sampled main-thread JS frames if `lima.diagnostics.sampleFreezes` is on. `diagnostics.breadcrumb { kind, name }` records a command or shortcut name; the runtime also notes the names of the browser's own requests. `diagnostics.hangs` lists reports and `diagnostics.deleteHangs { id? }` deletes one or all. All browser-origin only; Lima pages reach them through Settings (`browser` request `hangReports`). Reports carry names, versions and process figures, never addresses, titles or input.

### Operations journal (Report Issue)

The runtime keeps the last 30 minutes of Lima's activity in memory (`OperationsJournal`, ≤ 5,000 entries, ≤ ~1 MB): `{ at, kind, detail, outcome?, ms? }`. The browser (`LimaOps`) sends `diagnostics.ops` batches about every 4 s while something happened (never per frame, never from private windows): `command` (name, outcome, duration), `shortcut`, `cleanup` (Cleanup, Clear All, Review Cleanup, Close Folder, Move to Folder and Undo, with counts and sites), `undo`, `tab` (opened, closed, switched to, by site), `download` (site, outcome), `error` (errors from Lima's own files: message and `file:line`), `window`. The runtime adds `window` (browser connected or disconnected), `update`, `sync` and `backup` calls, `mcp` (`<app>: tool call`, outcome, duration), `request` (a method that failed, with its error code) and `slow` (a method that took ≥ 1 s), by method name only, and `freeze`. Every `detail` passes `Support.scrub` (web addresses → site, local addresses, emails, tokens, secrets and home folders removed) and is cut to 240 characters. Nothing is written to disk except into a report: hang reports gain `operations`, and when a browser connection closes without a `closing` batch and its process is gone 1.5 s later, the runtime writes `hang-<stamp>.json` with `state: "ended"`, the breadcrumbs and `operations`. `support.compose { includeOperations: true }` puts the journal's lines in the preview.

### Google through gws

`google.cli.status` → `{ installed, source ("bundled", "managed" or "override"), version, signedIn, account, clientConfigured, signingIn }`. `google.cli.install` downloads the pinned release when Lima.app has none (SHA-256 checked), broadcasting `google.cli.progress { received, total }`. `google.cli.signIn` runs `gws auth login --scopes gmail.readonly,calendar.readonly` and returns `{ url }` (an `https://accounts.google.com/` address gws printed); when gws exits the runtime broadcasts `google.cli.signedIn` (status, plus `error` and `noClient` on failure). `google.cli.cancel` stops it; `google.cli.signOut` runs `gws auth logout`. `google.cli.read` runs only the fixed read-only commands and returns `{ label, messages, events }` in Google's API shapes (`not_authorized` when signed out). All browser-origin only; MCP can't reach them. `LIMA_GWS_PATH` points the runtime at another gws (tests).

### Global shortcuts and screen text

Google sign-in keeps its tokens through `google.tokens.get` (returns the saved JSON string or `null`), `google.tokens.set { value }` (at most 16 KB) and `google.tokens.delete`. They're browser-origin only and a hard denial (`passwords`) for apps connected over MCP. The runtime keeps the value in its secrets store (`SecretStore`, `google.tokens`; docs/architecture/secrets.md), never the Keychain. The browser does the OAuth exchange and the API calls (`LimaGoogleAccount.sys.mjs`).

The runtime starts `lima-host clipboard-shortcut` (the background-only helper) with the shortcuts that are on: `--clipboard` (⌃⌘V, while clipboard history records), `--extract <spec>` (default `cmd+shift+2`) and `--search <spec>` (default `cmd+space`). A spec is modifiers and one key joined by `+` (`cmd`, `shift`, `alt`, `ctrl`; a letter, a digit or `space`); it needs ⌘ or ⌃, except ⌥Space. The helper reports the shortcuts macOS refused with `shortcuts.report { failed: [name] }` and, when one is pressed, calls `clipboard.summon`, `extract.summon` or `search.summon`. Those bring Lima forward only when it isn't already in front, then broadcast `ui.clipboardOpen { limaFront }`, `ui.extractOpen { id, pointer? }` (where the pointer was when the region capture ended, in screen points from the top-left of the main display, so the card appears near it; `capture.take` returns the same as `pointerX` and `pointerY`) or `ui.searchOpen { limaFront }`.

Music notes (browser only; connected apps can't reach them): `media.pulse.start` starts a Core Audio tap of the Mac's output mix (macOS 14.2+), or renews it, for 8 s, and returns `{ access, listening }`; while it runs the runtime sends the event `media.pulse { rms, low, high, at }` every 25 ms of sound: the RMS of the whole sound, below about 150 Hz and above about 3 kHz. No sound is kept or sent anywhere else. `media.pulse.stop` stops it at once. `media.pulse.access` returns `{ access }` (`granted`, `denied` or `unknown`, from TCC's preflight, without asking); `media.pulse.requestAccess` shows macOS's System Audio Recording prompt once. Without access the tap hears silence.

Automations accept the step `pageActions` (Teach Lima): `urls: [page]` and `actions: [{ kind: "click" | "type" | "key", target: { tag, text, label, id, selector, type }, value? }]`, at most 40 actions and 40 KB. The browser replays them; the runtime only stores and checks them.

`shortcuts.search { value? }` and `shortcuts.extract { value? }` read or set a shortcut (`""` turns it off). `shortcuts.status` returns `{ search, extract: { shortcut, registered, spotlight }, clipboard: { shortcut, registered } }`; `spotlight` is true while macOS's Spotlight shortcut uses the same keys. `capture.permission` returns `{ screen }` (Screen Recording, without asking) and `capture.requestPermission` asks macOS once. All of these are browser-origin only. `system.openSettings` also takes `pane: "keyboard"` (Keyboard Shortcuts). `system.openApp` and `media.control { action: "open" }` are browser-origin only, so a connected app can't bring another app forward.

### Apps that connect to Lima (inbound MCP)

Off until Settings → Integrations → "Let AI apps use Lima" (browser-only `mcp.external { enabled? }`; Settings turns it on only from the disclaimer's Turn On, and the runtime records `settings/mcp.external.acceptedAt`). While it's off, `host.identify` with origin `mcp` and every request on an identified connection fail with `not_authorized`; turning it off ends every live session at once. On first load the runtime carries Lima 6.1.0's per-app sign-offs over (`MCPAccess.migrate`, once, flag `settings/mcp.external.oneSwitch`): if the switch was on, or was never set while an app was signed off or held a grant, it starts on; a switch turned off stays off. There is no network listener: apps connect through `lima-host mcp` over stdio.

`host.identify { origin: "mcp", session?, client? }` binds the socket to an MCP session and the session to one app (a connection), named by `lima-host mcp --app <id>` when Lima's Install wrote the app's settings (`claude-desktop` → Claude Desktop, `claude-code`, `codex`, `opencode`, `cursor`), else by the client's `clientInfo.title` or `name`. A socket without a session gets its own. The reply carries `connection`, the app's name. A blocked app is refused.

`mcp.tools` lists the catalog ([mcp-server.md](../../docs/architecture/mcp-server.md) lists every tool): `browser_context`; tabs (`tabs_list`, `tabs_search`); folders and Cleanup, read-only (`folders_list`, `cleanup_preview`); notes (`notes_search`, `notes_list`, `notes_folders`, `notes_get`, `notes_related`, `notes_create`, `notes_append`, `notes_update`, `notes_organize`, `notes_archive`, `notes_unarchive`, `notes_link`); canvases and research boards (`canvas_create`, `canvas_read`, `canvas_add`, `canvas_update`, `canvas_delete`, `canvas_arrange`, `canvas_order`); bookmarks, history and the timeline (`bookmarks_search`, `history_search`, `timeline_search`); `clipboard_search`; and the utilities `utils_calculate`, `utils_format_json`, `utils_generate_uuid`, `utils_world_time` and `utils_transform_text`. Apps only read and create: no tool controls the browser, and the tools Lima 6.0 had for that (`tabs_open`, `tabs_close`, `tabs_switch`, `tabs_move`, `tabs_navigate`, `folders_create`, `folders_rename`, `cleanup_apply`, `bookmarks_add`, `timeline_reopen`) answer JSON-RPC `-32602` with `data.removed: true`, as do the page-content tools removed on 2026-12-08 (`page_read`, `page_find`, `page_screenshot`): no tool returns a page's text, selection, DOM or pixels, and the browser has no `mcp.page.*` request. `capabilities.typed` and `capabilities.read` (browser only) expose the same catalog to Lima's own windows; `capabilities.read` runs read entries only. Each tool has a `title`, annotations (`readOnlyHint`, `destructiveHint`, `idempotentHint`, `openWorldHint`), a strict `inputSchema` (`additionalProperties: false`) and, except the utilities, an `outputSchema`. `mcp.tool` returns `{ content, structuredContent? }`: one text block (a summary, then the data as JSON or the note text), and the structured data. Lists take `cursor` and `limit` and return `total` and `nextCursor`; `notes_get` takes `offset` and `max_chars` and return `length` and `nextOffset`.

Every `mcp.tool` call passes one gate in the runtime (`MCPTools.swift`, `MCPAccess.swift`):

- Hard denials come first and can't be granted by a setting or an automation: passwords, cookies, private windows, shell commands, Lima settings and updates. Addresses other than http(s) (Lima's pages, `about:`, `file:`, `javascript:`, `data:`) are refused, and so is every runtime method outside the catalog. `mcp.tool` is refused while Lima is locked.
- While the switch is on, every app that isn't blocked may use every capability without asking: `tabs.read`, `notes.read`, `notes.write`, `bookmarks`, `history`, `clipboard.read` and `utilities` (`page.read` was retired on 2026-12-08 and is dropped from saved limits). Each is a read kind except `notes.write` (create). Nothing asks and nothing is scoped to a site or folder. An app can be limited under Advanced (`limits` on its connection; `mcp.access.presets`, `savePreset`, `deletePreset` and `applyKinds { id, preset? | kinds? }`, browser only); a kind left out is refused with a message that says so. Utilities stay allowed. Lima 6.1.0's lasting grants are read once: a narrower set than everything becomes the app's limit, then grants are deleted.
- `mcp.access.activity` takes `connection`, `tool`, `kind` (`read`, `create`, `created`, `edited`, `denied`), `since`, `until` and `limit` (300); each entry carries `kind` and `change` (`read`, `created`, `edited`, `denied` or `removed`). `mcp.connection.signIn`, `finishSignIn` and `signOut` (browser only) sign in to an older remote connection with OAuth 2.1 and PKCE; the runtime broadcasts `mcp.connection.signedIn { id, error }`.
- Private windows are invisible: the browser lists and resolves tabs only in the most recent regular window, and the runtime drops anything marked private. No tool focuses a window; reading a tab never selects it (an unloaded tab is loaded in the background).
- Each call is logged per app for 30 days (at most 5,000 calls) with time, tool, target and result (`done`, `denied`, `failed`). Reversible calls keep an Undo: tab closes, moves and folders (a Cleanup run), note and canvas edits (only if the note hasn't changed since; a canvas edit keeps its exact inverse edits), note moves, archive, links, bookmarks and folder names.

Connected apps never put a sheet in front of you: `mcp.permission.*` and the chrome sheet (`LimaMCPApprovals`) were removed with the one switch.

Settings → Integrations installs Lima in AI apps it finds (Claude Desktop, Claude Code, Codex, OpenCode, Cursor) with one click through browser requests from that page only (`LimaMCPSetup.sys.mjs`, writers in `ui/mcp-config.sys.mjs`): `mcpSetupDetect` (`{ id, name, path, connected, restart }[]`), `mcpSetupPreview { id }` (`{ path, exists, replacing, unchanged, others, added, after }`, or `{ manual: true, reason, added }` for a file Lima won't rewrite), `mcpSetupInstall { id, expect }` (writes the previewed file after a backup, refusing a file that changed since) and `mcpSetupRemove { id }` (takes Lima's entry out after a backup). Install previews, then installs what it previewed.

Browser-only Settings methods: `mcp.access.connections` (`{ id, name, enabled, live, firstSeen, lastSeen, limited, kinds, preset, signer: { program, developer, verified, note } | null, pausedUntil }[]`), `mcp.access.disclaimer` (`{ can, never }`, what the switch's sheet lists), `mcp.access.setEnabled { id, enabled }` (false blocks the app: its live sessions end at once and it can't connect until unblocked), `mcp.access.disconnect { id }` (ends its sessions and takes it off the list; it may connect again while the switch is on, and a blocked app stays listed), `mcp.access.activity` and `mcp.access.undo { id }`. Events `mcp.access.changed` and `mcp.activity` tell open Settings pages to refresh. The browser side of the tools answers `browser.request` kinds starting with `mcp.` (`LimaMCPTools.sys.mjs`). The daemon rejects workspace-token authentication.

### Outbound MCP connections

Lima 6.1 removed the Settings form for outbound connections; connections made before keep working from ⌘K and Automations, and Settings → Integrations lists them with Remove. The methods stay: `mcp.connection.list`, `add`, `remove`, `inspect`, `tool`, `resource`, `cancel` and `pin`. Browser-only requests configure local stdio executables or remote Streamable HTTP endpoints. Connection metadata stays in encrypted storage and bearer credentials and OAuth tokens in the secrets store (`mcp.connection/<id>`, `mcp.oauth/<id>`), never the Keychain. Tools and resources are discovered per connection.

### Automations

`automation.save { automation }`, `automation.list`, `automation.get { id }`, `automation.delete { id }` and `automation.recordRun { id, run }` are browser only; apps never see automations and the MCP catalog has no automation tools. An automation is `{ id, title, trigger, steps, enabled, cantRun?, recording?, createdAt, updatedAt, runs }`. `trigger.kind` is `command` (⌘K), `shortcut` (with `shortcut`, as macOS shows it), `time` (with `time`, minutes after midnight, and `days`, 1 = Sunday), `interval` (with `every`, 5–720 minutes counted from midnight, and `days`), `date` (with `at`, ms since 1970, once), `site` (with `sites`, up to 20 hosts or host/path prefixes, and `auto`: run by itself once per tab, otherwise from the address-field bolt), `launch` or `wake` (coming back to the Mac after sleep or 10 minutes away). The runtime drops fields a kind doesn't use. Each step has an `id` and a `type`: `openURLs { urls }` (http and https only, up to 20), `openFolder { folder }`, `archiveFolder { folder }`, `saveTabs { title? }`, `dailyNote { title?, template? }`, `cleanup`, `clearAll`, `mcpTool { connection, tool, arguments }` (runs through `mcp.connection.tool`, so it uses the connection's existing grants and never widens them), `notify { title, template? }`, `wait { seconds }` (1–600), `copy { template? }` or `openToday`. The runtime only stores automations and broadcasts `automation.changed`; the browser runs them, so scheduled triggers fire only while Lima is open. A run stops at the first failed step and is recorded as `{ at, ok, stepsDone, failedStep?, error?, trigger }`. On first use, Teach Lima recordings from Lima 5 move into Automations: one that only opened pages becomes an `openURLs` step; any other keeps its recording to view and export, with `cantRun` saying why.
