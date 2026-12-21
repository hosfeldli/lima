# Sync between Macs: folders, tabs, rules, settings, habits, containers and sign-ins

The Notebook syncs on its own path (`notebook-sync.md`). Everything else that a person sets up once and expects on every Mac syncs as sealed **records** through the same transport, the same pairing and the same sealing, with no Keychain anywhere.

## Pieces

| Piece | Where | What it does |
|---|---|---|
| `RecordSync.swift` | runtime | The table of records (`syncRecords` collection, encrypted store), each Mac's log, merging, learned habits |
| `NotebookSync.pair(code:)` | runtime | Pairing: the code and `key.check`, shared by both kinds of sync; it doesn't turn the Notebook on |
| `ui/sync-kinds.sys.mjs` | pure, node-tested | The kinds, the settings allow-list, list and folder plans, wording |
| `LimaSync.sys.mjs` | chrome | Reads what this Mac has (LimaZenAdapter, Zen's folders and Essentials) and applies what other Macs changed |
| `ui/sync-settings.js` | Settings → Sync | Pairing (Turn On Sync / Join), a switch per kind, Sync Now, what each Space and container syncs with, Open Sync… |
| `ui/sync-map.sys.mjs` | pure | The Sync Map: Macs, links, groups, Space keys and container channels |
| `LimaSyncMap.sys.mjs` + `chrome/sync-map.xhtml` + `sync-map.css` | chrome window | Sync: setup (Turn On / Join / presets) and the map you draw links on |

## Transport, pairing and sealing

- Transport: Lima's relay (`sync-relay.md`), not iCloud Drive any more. Each Mac appends sealed records to its own log on the `records` channel; Macs paired through iCloud Drive move on their own and read what's left there until every Mac moved.
- Pairing: one 26-character code per set of Macs (`notes.sync.enable` or `sync.pair`), and only Macs signed in to the same iCloud account (CloudKit's user record ID, hashed, in the sealed pairing record). The code lives in the encrypted store, sealed to the Secure Enclave key; never the Keychain.
- Key: HKDF-SHA256(code, salt `Lima Sync v1`, info `lima-records`), separate from the Notebook's key and from the relay's ids and token. Each record is a ChaChaPoly box, length-prefixed. The relay sees sealed bytes, sizes and times.
- A Mac's first log on the relay, and its log past 4 MB, is every record it knows under a new generation; readers start it again, so a Mac that joins later gets the whole state from any one Mac.
- Pushed: the relay tells connected Macs a log changed; they pull 0.6 s later.

## The record format

```
{ "k": kind, "i": id, "v": value | absent, "t": milliseconds, "d": device, "l": true when a list }
```

| Kind | Id | Value |
|---|---|---|
| `folders` | Space name, then each folder name, joined by U+0001 | `{ space, path: [names], collapsed? }` |
| `essentials` | `essentials` | list: items `{ key, url, title, container? }` |
| `pinned` | the Space's name | list: items `{ key, url, title, container?, folder? }` (`folder` is a folder id as above) |
| `folderRules` | the folder's id as above | the rule, as `lima.folders.rules` keeps it |
| `settings` | the pref name (allow-list in `sync-kinds.sys.mjs`) | `{ type: bool | int | string, value }` |
| `learning` | the model (`search`, `placement`, …) | list: items `{ key: context U+001F label, w, u, c, n? }`; a placement names its folder `@name` |
| `cookbook` | the recipe's id | the whole Cookbook record (`Cookbook.swift`, docs/architecture/cookbook.md) |
| `containers` | the container's name | `{ name, color, icon }` |
| `containerTabs` | the channel: `c:<container name, lower case>` or `main` | list: items `{ key, url, title }` (no container: the other Mac puts them in its own) |
| `cookies` (off by default) | channel U+0001 host U+0001 path U+0001 name U+0001 partition key | `{ host, path, name, value, secure, httpOnly, session, expiry (ms; 0 for a session cookie), sameSite, schemeMap, partitioned }` |

A list item's `key` is the address plus U+0001 and the container's name. Only `http` and `https` addresses without a user name or password travel.

## Conflicts: per record

- **Last writer wins**: the larger `t`, then the larger device id, so every Mac picks the same winner.
- **Tombstones**: a record that disappears here is published without `v`. It wins like any write, so an older copy arriving later can't bring it back.
- **Lists merge**: the newer list's items in its order, then the older list's items it neither has nor names in `removed`. Publishing a list adds to `removed` every key that left it since it was last sent. Items with `u` (learned habits) keep the newer copy of each.
- Publishing compares with the table and sends only what changed. Pulling merges the other Macs' logs into a copy of the table and returns the records that changed; they're kept, and the cursors move, only on `sync.ack` after the browser applied them.

## Applying, gently

- Folders are made parents first; a deleted folder goes only when it's empty here.
- A pinned tab or Essential from another Mac opens unloaded; one removed there is unpinned (or stops being an Essential) here but stays open. A tab in a call is never touched (nothing is closed).
- Settings: only the allow-list, never anything matching `NEVER_SYNC` (locks, Censor Mode, the vault, passwords, Google, blocked sites, ad blocking's allow list, privacy, learning's own switch, Handoff, Focus, downloads, Rewind, containers' map, folder rules' pref, connected apps, permissions, files). A synced setting of another type here is skipped.
- Containers: names, colours and icons. A container another Mac deleted stays (its sign-ins and data are this Mac's).
- The Sync Map (`macs`, `links`; always on while paired, no switch). Each Mac publishes one `macs` record (id: its device id; its name from System Settings, its Spaces in order, the first being the main Space, and its containers; scoped to its own id). `links` records, shared by every Mac, are `{ a, b, on, cookies }` between node ids (`mac␁space|container␁name`): `on: true` a link you drew, `on: false` a same-name Space link you cut. Spaces with one name on two Macs are linked unless cut; containers only when drawn; a container links to a container or a main Space. Linked nodes form groups (union-find over every Mac's records, so every Mac computes the same answer). A Space's key (the id its `pinned`, `folders` and `folderRules` records use, `lima.sync.spaceKeys`) is its name when its group is all one name (what 6.4 sent), `␂<first node id>` when the names differ or two groups share a name, and null (stays here) when every same-name link was cut; a Space only this Mac has keeps its name, for Macs not on the map yet. A container's choice becomes `{ mode: "map", channel }`: `c:<name>` for a one-name group, `c:␂<first node id>` otherwise, `main` when a main Space is in the group (that Mac sets `lima.sync.mainLinked`). `LimaSync.refreshMap` recomputes both before each apply (with the records just pulled) and when Spaces change; a key that moved takes in what's stored under it (`takeInSpaces`). Publishing `pinned`/`folders`/`folderRules` is scoped to current keys, so cutting or relinking deletes nothing elsewhere.
- Containers you share (Settings → Sync → Containers, `lima.sync.containers`, by userContextId, never synced): off by default; "the same container" uses the channel `c:<its name>`, "another container" `c:<that name>` (so Personal here and Work there share), "the main Space" `main`. A container's tabs stay out of `pinned` (Space-to-Space). A Mac whose main Space a container is linked to on the map sets `lima.sync.mainLinked` and shares its first Space's pinned tabs on `main` too. Choices made without the map (`same`, `other`, `main`) still work until a link replaces them; the Settings menus for them are gone. Tabs another Mac added open unloaded in the container's folder; one removed there closes here only if it was never opened here. Turning sharing on takes in what's there (`sync.records`) before sending.
- Sign-ins (`cookies`): only with the kind's own confirmed switch on and the container's "Share sign-ins" ticked, only `c:` channels (never the main Space), never the vault or private windows. A cookie change in such a container publishes 1.5 s later; the relay pushes it. Publishing is scoped (`sync.publish` `scope`) to channels the Mac still shares, so turning sharing off deletes nothing elsewhere. Site data and passwords never sync. `LimaContainers.exportSetup(win)` / `importSetup(win, list)` are used when they exist (stream S10); until then `LimaSync.containerSetup` reads and makes containers itself through `LimaContainers.create` and `recolor`.
- Learned habits are applied by the runtime itself, and only when learning is on on that Mac.
- Cookbook recipes are gathered and applied by the runtime too (the browser publishes `cookbook` with no items); a recipe deleted on one Mac is a tombstone, so it stays deleted. The Cookbook's page hears `cookbook.changed { synced }` and redraws.

## When

Once after startup (idle dispatch), when a Lima window comes to the front (at most every two minutes), three seconds after a pin, an Essential, a folder change or a change to a synced pref, rule or container, and from Settings → Sync. No polling; nothing runs while Lima is closed; private windows are never read or changed.

## Checks

```
swift test --package-path native --filter RecordSyncTests   # LWW, tombstones, list merge, two Macs, switches, habits, permissions
node --test browser/tests/sync-kinds.test.mjs                # allow-list, list and folder plans
python3 browser/tests/sync_everything.py build/Lima.app      # two profiles, a local relay, every kind
```

**Needs a person:** two physical Macs on one Apple Account, with the helper's iCloud profile (`sync-relay.md`).
