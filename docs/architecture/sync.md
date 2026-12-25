# Sync between Macs: the Cookbook and linked containers' live pages

Three things sync between Macs, and nothing else: the Notebook, on its own path (`notebook-sync.md`); the Cookbook; and the live pages in linked containers. The last two travel as sealed **records** through the same transport, the same pairing and the same sealing, with no Keychain anywhere. Settings, learned habits, containers' setup and sign-ins stay on each Mac: there's no kind, switch or preset for them, and records of them from older Lima are dropped (`retiredKinds`).

## Pieces

| Piece | Where | What it does |
|---|---|---|
| `LimaRelay/RelaySync.swift` | shared with Lima for iPhone | The records' key and sealing, frames, `RecordItem` (`SyncItem`), `RecordMerge` (merge, list merge, what a publish sends), appending and reading logs |
| `RecordSync.swift` | runtime | The table of records (`syncRecords` collection, encrypted store), each Mac's log, merging, the Cookbook's records |
| `NotebookSync.pair(code:)` | runtime | Pairing: the code and `key.check`, shared by both kinds of sync; it doesn't turn the Notebook on |
| `ui/sync-kinds.sys.mjs` | pure, node-tested | The three kinds, trees (`treeItems`, `planTree`), wording |
| `LimaSync.sys.mjs` | chrome | Reads what this Mac has (LimaZenAdapter, Zen's folders), applies what other Macs changed, Turn Off |
| `ui/sync-settings.js` | Settings → Sync | Pairing (Turn On Sync / Join), the three switches, Sync Now, Turn Off Sync…, what each container is linked with, Open Sync… |
| `ui/sync-map.sys.mjs` | pure | The Sync Map: Macs, their containers, container-to-container links, groups and channels |
| `LimaSyncMap.sys.mjs` + `chrome/sync-map.xhtml` + `sync-map.css` | chrome window | Sync: setup (Turn On / Join / the three switches), the map you draw links on, Turn Off Sync… |

## Transport, pairing and sealing

- Transport: Lima's relay (`sync-relay.md`), not iCloud Drive any more. Each Mac appends sealed records to its own log on the `records` channel; Macs paired through iCloud Drive move on their own and read what's left there until every Mac moved.
- Pairing: one 26-character code per set of Macs (`notes.sync.enable` or `sync.pair`). The code is all pairing checks (no iCloud account). The code lives in the encrypted store, sealed to the Secure Enclave key; never the Keychain.
- Key: HKDF-SHA256(code, salt `Lima Sync v1`, info `lima-records`), separate from the Notebook's key and from the relay's ids and token. Each record is a ChaChaPoly box, length-prefixed. The relay sees sealed bytes, sizes and times.
- A Mac's first log on the relay, and its log past 4 MB, is every record it knows under a new generation; readers start it again, so a Mac that joins later gets the whole state from any one Mac.
- Pushed: the relay tells connected Macs a log changed; they pull 0.6 s later.

## The record format

```
{ "k": kind, "i": id, "v": value | absent, "t": milliseconds, "d": device, "l": true when a list }
```

| Kind | Id | Value |
|---|---|---|
| `cookbook` | the recipe's id | the whole Cookbook record (`Cookbook.swift`, docs/architecture/cookbook.md) |
| `containerTabs` | the channel: `c:<name, lower case>` or `c:␂<first node id>` | list: a tree (below) of the linked container's folders and tabs (no container names: the other Mac puts them in its own) |
| `macs`, `links` | a Mac's device id; a link's two node ids | the Sync Map (below); a `macs` value is `{ name, containers, kinds, version }`, `kinds` the kinds that Mac syncs (Lima 6.5.10 and later; none from older Lima); Lima for iPhone's adds `device: "iPhone"`, with no containers |

**The main Space never syncs.** Tabs go only container to container. Lima 6.5 and earlier sent `folders` and `pinned` records per Space, and Lima 6.5.4 and earlier sent the main Space as `sidebar` (its tree), `essentials` (the Shelf) and `folderRules`. Lima 6.5.11 and earlier also sent `settings` (allow-listed prefs), `learning` (learned habits), `containers` (names, colours, icons) and `cookies` (sign-ins in linked containers). All nine are retired (`RecordSync.retiredKinds`): the runtime refuses to publish them or switch them, never takes them in from another Mac's log, and drops any left in its table at the next pull. No tombstones are sent for them, so a Mac still on an older Lima keeps what it has. The browser neither reads nor applies the main Space.

**Trees.** Each linked container travels as one list, depth first in sidebar order. A folder is `{ key: U+0004 + path, folder: true, path, collapsed? }`, its path ending with its own name; a tab is `{ key, url, title, path, container? }`, its path naming the folders it's in. A second folder with the same name beside another is `Name␅2` in paths, so both survive. A tab's key is its address and container (`tabKey`); a pinned tab's address is the page it's pinned to (Zen's `_zenPinnedInitialState`), not the page it shows now, so browsing inside a pinned tab changes nothing on the other Macs, and its title is the renamed name or the pinned page's. Keys are numbered `␁#2` when the same page is in the tree twice; keys don't hold the path, so a tab moved between folders is the same tab. Nothing outside a linked container travels: not the main Space, the folders Lima 5's AI workspaces became, the Notebook's folder, live folders or Zen's other Spaces. Inside one, its temporary tabs (pages opened from it, `lima-container-temp`; see containers.md) don't travel either: they're left out of the tree, so they're never sent and never closed or moved for being missing from another Mac's.

A list item's `key` is the address plus U+0001 and the container's name. Only `http` and `https` addresses without a user name or password travel.

## Conflicts: per record

- **Last writer wins**: the larger `t`, then the larger device id, so every Mac picks the same winner.
- **Tombstones**: a record that disappears here is published without `v`. It wins like any write, so an older copy arriving later can't bring it back.
- **Lists merge**: the newer list's items in its order, then the older list's items it neither has nor names in `removed`. Publishing a list adds to `removed` every key that left it since it was last sent.
- Publishing compares with the table and sends only what changed. Pulling merges the other Macs' logs into a copy of the table and returns the records that changed; they're kept, and the cursors move, only on `sync.ack` after the browser applied them.

## Applying, exactly and gently

- **Trees** (`LimaSync.applyTree`, planned by `planTree`): folders the other Macs have are made inside the right folder, parents first; folders open or close to match; tabs are added unloaded into their folder; tabs in another folder there move; tabs and folders the tree names as removed go (a folder only once it's empty); then each folder's rows, and the root's, are put in the tree's order (`putAt`). Afterwards this Mac's tree is the synced tree, plus anything added here meanwhile, after it.
- A tab removed elsewhere closes only if sync opened it here this run and you never opened it, otherwise (a tab restored unloaded after a restart included) it leaves the container and stays open. Either way it's out of the tree, so it isn't sent back. A tab in a call is never closed.
- A tree from another Mac is held to what this Mac's own can be (`fromAnotherMac`): at most `MAX_TREE` (2,000) items and eight folders deep, folder names without control characters (so a name can't pose as two folders) and keyed by their path, http and https pages only, titles cut to 300 characters. Nothing another Mac sends opens in the vault, and vault tabs never leave (a container's tree skips them).
- **Never sent back.** A kind is sent only when what this Mac collects for it changed since it last sent it or applied the other Macs' (`lastSeen`); a kind with changes made here and not sent yet still goes after applying. So two Macs can't answer each other for ever, even where a Mac can't make its copy match exactly (a container's order when tabs are mid-move). Pushed changes this Mac answered more than twenty times in a minute make the next pull wait 10 s.
- Applying runs one at a time (`serially`): a pull under way and a container you just linked taking in its tree never change one tree at once.
- **The Sync Map** (`macs`, `links`; always on while paired, no switch). Each Mac publishes one `macs` record (id: its device id; its name from System Settings and its containers). `links` records, shared by every Mac, are `{ a, b, on: true }` between node ids (the `cookies` flag older Lima wrote is ignored and dropped on the next edit) (`mac␁container␁name`). **Only container to container, on two Macs**: Spaces aren't on the map (Lima shows one sidebar), and nothing links on its own (same-name containers are offered as **Link Them**). Records older Lima wrote with Spaces, same-name Space links, cuts or links to a main Space are ignored, and editing links drops them. Linked containers form groups (union-find, so every Mac computes the same answer); a group's channel is `c:<name>` when it has one name no other group has, else `c:␂<first node id>`. Two containers on one Mac in one group would fight over it, so only the first by name takes part. A container's link is `lima.sync.containers` (`{ mode: "map", channel }` by userContextId, never synced; an old `cookies` flag is dropped at startup); choices older Lima made without the map are dropped at startup. A Mac that turned sync off (its logs left the relay) leaves the map (`RecordSync.liveMacs`).
- Linking a container takes in what's on its channel (`sync.records`) before sending. Tabs another Mac added open unloaded in the container.
- Publishing a container's tree is scoped (`sync.publish` `scope`) to channels the Mac still links, so unlinking deletes nothing elsewhere. Sign-ins, site data and passwords never sync.
- **Lima for iPhone** pairs with the same code and syncs the Notebook and the Cookbook as one more device, through the same logs, keys and merge (`phone.md`). It writes its own `macs` record (`name: "iPhone"`, `device: "iPhone"`, no containers, its `kinds` and version), so Settings → Sync lists it as "iPhone" ("Lima for iPhone <version>", `macSummary`) and the Sync window shows it as a column without containers (`buildMap` marks it `phone`). It takes in only `cookbook`, `macs` and `links`, never sends `containerTabs`, and has the Notebook and Cookbook switches of its own.
- **Your Macs** (Settings → Sync): every Mac from the `macs` records, with what it says it syncs, its Lima version, its containers, whether it's connected to the relay now (Lima open) and when it last changed a record (the newest `t` it wrote), from `sync.records { kind: "macs" }`'s `details`. Under each switch, which other Macs have that kind on (`kindCoverage`). Each Mac's switches are its own: a kind off on one Mac stops it sending and taking in that kind; there's no per-Mac choice on another Mac, since what one Mac takes in it publishes as its own, so a Mac skipped by one would still get it through a third. The Cookbook's page shows the same switch (`browser.request` `cookbook` op `sync { on? }`).
- Cookbook recipes are gathered and applied by the runtime too (the browser publishes `cookbook` with no items); a recipe deleted on one Mac is a tombstone, so it stays deleted. The Cookbook's page hears `cookbook.changed { synced }` and redraws.

## Turning it off

Turn Off Sync (Settings → Sync, the Sync window; `LimaSync.turnOff` → `sync.unpair`) ends sync on this Mac: the Notebook's sync stops, this Mac's logs leave the relay (records and Notebook), the code and everything it knew of the other Macs leave its store, the push connection closes, and its link prefs are cleared. Nothing in the sidebar, the containers, the Notebook or the Cookbook changes, here or elsewhere; the other Macs keep syncing with each other. The relay deletes a pairing only when no Mac is left on it: none with logs and none connected. Turning off can't race a sync: the browser stops starting new ones and waits for those under way, and the runtime refuses new publishes and pulls, waits for any on the network, and drops what comes back after the forget began. If Lima's server can't be reached, sync is still off at once, and the old code is kept (in the encrypted store, nowhere else) only until this Mac's copy is removed there, tried at most once a minute (`NotebookSync.removeLeftover`).

## When

Every time this Mac's push connection to the relay opens (at startup, and after any break), so nothing a break missed waits for a later change, and changes that couldn't be sent while the relay was away go then; when a Lima window comes to the front (at most every two minutes); a quarter of a second after a change in a linked container (a tab added, moved or closed, a folder made, moved, renamed, opened or closed, a tab getting its first web address, a rename), (never more than a second after the first of a run of changes); when the relay says another Mac changed something (30 ms later); and from Settings → Sync. On a local relay a container's tab, a new note, an edit and a rename reach the other Mac in about 0.3 s, typing in the editor in about 0.6 s.

Accuracy: a push that arrives while a sync runs starts one more right after it (`syncAgain`), never dropped. Pulling, applying and acknowledging run as one step, and publishing waits for it (`serially`), so what goes is never a tree half changed, and the runtime's acknowledgement merges what it keeps with the table as it is then, so a change sent between a pull and its acknowledgement is never put back. The push connection reconnects at once when the relay ends it (each lasts an hour), after a failure in half a second doubling to 30 s, and at once when the Mac's network changes (`NWPathMonitor`: Wi-Fi, waking from sleep); a connection silent for 40 s (the relay writes every 25 s) is treated as gone. No polling; nothing runs while Lima is closed; private windows are never read or changed.

The Notebook: a save goes 120 ms after the editor's (which saves at least once a second while you type), a push is read 30 ms after it comes, one pull at a time. A note's hand-given title travels with its history (`s` on the record) and the newest wins unless you renamed it here since; an edit from another Mac merges into an open editor where you are, even while you're typing (`mergeLive`, through the note's CRDT).

## Checks

```
swift test --package-path native --filter RecordSyncTests   # LWW, tombstones, list merge, two Macs, the three switches, retired kinds dropped, permissions, Turn Off
node --test browser/tests/sync-kinds.test.mjs browser/tests/sync-map.test.mjs   # the three kinds, trees, two Macs going quiet, container-only map
python3 browser/tests/sync_everything.py build/Lima.app      # two profiles, a local relay: the three kinds sync, nothing else does
python3 browser/tests/sync_map.py build/Lima.app             # the Sync window: setup, container links, a linked container's folder
python3 browser/tests/sync_live.py build/Lima.app            # two Macs at once: a linked container's structure, the main Space staying put, quiet, removals pushed, timing, the relay restarting, Turn Off
python3 browser/tests/sync_live.py build/Lima.app --tabs     # tabs in use: followed live, first-click takeover, never a password or card number
python3 browser/tests/sync_live.py build/Lima.app --timers   # Cookbook timers: started, paused and reset on either Mac, rung on both
node --test browser/tests/phone-tabs.test.mjs                # the phone's channel, choice, when the iPhone container is made, deleted and retargeted
make phone-tabs-test                                         # the iPhone container against the phone app in the Simulator (browser/tests/phone_tabs.py)
```

**Needs a person:** two physical Macs pairing through the deployed relay (`sync-relay.md`).

## Live pages: followed live and taken over by the first click

With "Show tabs in use on your other Macs" on, each Mac publishes its open pages (`sync.tabs.publish`, sealed with the live key). A page another Mac holds is view only here (`LimaViewOnlyChild`), and in front it's marked `viewing: true` in this Mac's list. The Mac holding it watches its front page while some fresh, connected Mac says it's viewing it (`viewWatchers`), and its top frame reports the scroll position and changed fields (at most every 50 ms); the browser sends them as one sealed state on the relay's `view` channel (`sync.view.publish { key, url, scroll: {x,y}, fields: [{ f, v } | { f, c }], seq }`), leading and trailing, at most every `VIEW_EVERY_MS` (300 ms), so a page scrolled or typed in without pause costs about three writes a second, inside the relay's 600-a-minute budget. Nothing is sent while nobody views it; the state is cleared when the watch ends and lasts 10 minutes on the relay. The viewing Mac reads `sync.view.others` when the relay says `view` changed, and its page takes the newer state (`newerView`): scrolled straight there (no motion, so Reduce Motion needs nothing) and fields set by id (`#id`, else `n:tag:name:index`, else `i:index`).

**Never followed** (`liveFieldAllowed`, checked when reading on one Mac and again when writing on the other): password, hidden, file and button inputs; `autocomplete` with `cc-*`, `one-time-code`, `current-password`, `new-password` or `webauthn`; names or ids that say password, PIN, OTP, CVC/CVV, card number, IBAN or SSN. Private windows and the vault are never watched or applied. The runtime caps a state at 200 fields, 20,000 characters a value, an address of 2,048 and 300 KB in all.

**First-click takeover.** In a view-only page the first press of the main button, touch or a typing key (`viewOnlyActivates`; not scrolling, ⌘ shortcuts, modifiers or repeats) asks the Mac holding it to hand it over (`takeover-request`, as the bar's Take Over); the rest of that gesture (up, click, the typed character) is kept from the page for up to 1.5 s, so the click never follows a link or submits. The holder answers `takeover-state` with its session item and, when it was followed, its live view as it is now (`live: { scroll, fields }`). A Mac that was following the page at the same address keeps its page as is and applies `live`; otherwise it restores the item. The holder's copy turns view only ("Taken over by …"), reports `viewing`, and follows the new holder. A click in a refused page asks again; one in a page already asking does nothing more.

## Lima for iPhone: the iPhone container

A paired iPhone is one more linked container, in the same formats (`phone.md`, The iPhone container): a `containerTabs` record on the phone's own channel `c:␂phone␁<its relay handle>` (`phoneChannel`; Sync Map channels are `c:<name>` or `c:␂<mac>␁container␁<name>`, so they never meet), in a log of its own under the handle for `<device>.tabs`; a `tabs` state with `phone: true`; `view` states and Take Over messages as between Macs. Each Mac makes an iPhone container the first time it hears the phone (`LimaPhoneTabs.sys.mjs`), links it with `{ mode: "phone", channel, phone }` in `lima.sync.containers`, and syncs it like a map link (`containerRoot` carries `phone: true`; the Sync Map shows it as following the iPhone and refuses a link to it). Because the phone reloads a page whose address the Mac changed, a tab the phone replaces (a new address in the same place) is retargeted on the Mac instead of closed and reopened (`phone-tabs` `retargets`). A tombstone for the phone's channel closes the container (`LimaPhoneTabs.stopped`); deleting the container here stops it on this Mac only (`lima.sync.phones` `{ off: true }`). The phone's extra log handle is on the relay's device list too; Settings → Sync leaves it out and counts a device whose `macs` record says "iPhone" as your iPhone, not a Mac (`RecordSync.countDevices`: "Syncing with your iPhone and 1 other Mac.").

## Cookbook timers between your devices

While you're paired and Cookbook sync is on, a Cookbook recipe's step timers and its Cook along run follow you between your devices: your other Macs and Lima on iPhone (which pairs with the same code, in its Settings → Sync). Recipe notes' timers and private windows' stay on the Mac they're on.

- **One picture per device.** Each device puts its whole picture of the timers it knows, sealed with the live key, as one state on the relay's `timers` channel (`sync.timers.publish`, 24 hours, at most 64 KB: 60 timers and 20 runs), and reads the others' (`sync.timers.others`, which also gives this Mac's handle `me`). The relay says `timers` changed (`sync.remote { what: "timers" }`, and on catch-up), and each device merges, runs the result, and passes on a picture that changed. An unchanged picture isn't sent again, so settled devices stay quiet.
- **The rule** (`ui/timer-sync.sys.mjs`, pure and node-tested; the phone runs the same file through `phone/scripts/shared_js.py`): a timer is known by its sync id `<recipe id>/<step>/<index>`; every start, pause, added minutes and reset stamps `rev` (milliseconds) and `by` (the device's handle, which breaks ties), and the newest wins, timer by timer. Running out isn't a change: each device sees `endsAt` pass on its own clock and rings by itself. A reset is a tombstone for a day, so a device that was asleep can't bring the timer back, and nothing rings for it. A timer that ran out before this device heard of it rings only if it ended under a minute ago (`RING_GRACE_MS`).
- **Which timer is which.** `step` is the step's own index in the Cookbook record's `recipe.steps` (strings become `{ text }`, entries without text are left out), never its place in Cook along's order. `index` is the timer's place in that step's own times (`step.timers`, else `stepTimers(step.text)`, unfiltered); a typical time on a step without times of its own is 0; a timer Add 5 min made on a step with none is `EXTRA_INDEX` (99). On the Mac a Cookbook timer's local id is `cookbook:<recipe id>:<step>:<index>`, so the id from another device maps to the same one; `timer-sync.test.mjs` checks that a page, its Cookbook record, a moved recipe note and a synced copy give every timer the same sync id.
- **On the Mac** (`LimaRecipeTimers.sys.mjs`): changes coalesce for 200 ms before they go; a timer from another device is scheduled here, shows in Cook along on its step (found by id or sync id), and rings with the chime and the toast like one started here.

