# Sync between Macs: folders, tabs, rules, settings, habits and containers

The Notebook syncs on its own path (`notebook-sync.md`). Everything else that a person sets up once and expects on every Mac syncs as sealed **records** through the same transport, the same pairing and the same sealing, with no Keychain anywhere.

## Pieces

| Piece | Where | What it does |
|---|---|---|
| `RecordSync.swift` | runtime | The table of records (`syncRecords` collection, encrypted store), each Mac's log, merging, learned habits |
| `NotebookSync.pair(code:)` | runtime | Pairing: the code and `key.check`, shared by both kinds of sync; it doesn't turn the Notebook on |
| `ui/sync-kinds.sys.mjs` | pure, node-tested | The kinds, the settings allow-list, list and folder plans, wording |
| `LimaSync.sys.mjs` | chrome | Reads what this Mac has (LimaZenAdapter, Zen's folders and Essentials) and applies what other Macs changed |
| `ui/sync-settings.js` | Settings → Sync | Pairing (Turn On Sync / Join), a switch per kind, Sync Now |

## Transport, pairing and sealing

- Folder: the Notebook's iCloud Drive folder (`Lima Notebook Sync`, or `LIMA_SYNC_DIR`). Each Mac appends to its own `<device>.limarecords` log, beside the Notebook's `<device>.limasync`.
- Pairing: one 26-character code per set of Macs (`notes.sync.enable` or `sync.pair`). The code lives in the encrypted store, sealed to the Secure Enclave key; never the Keychain.
- Key: HKDF-SHA256(code, salt `Lima Sync v1`, info `lima-records`), separate from the Notebook's key. Each record is a ChaChaPoly box, length-prefixed; the log header is `LIMAREC1` and a 36-byte generation. Apple sees sealed bytes, sizes and times.
- Writes go through `JournaledFile` (intent, fsync, rename or journalled append), with the journal on this Mac (`sync-journal/`), so a kill mid-append never leaves a torn record.
- A log past 4 MB is rewritten as one record per id under a new generation; readers start it again.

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
- Containers: names, colours and icons. A container another Mac deleted stays (its sign-ins and data are this Mac's). Cookies, site data and sign-ins never sync. `LimaContainers.exportSetup(win)` / `importSetup(win, list)` are used when they exist (stream S10); until then `LimaSync.containerSetup` reads and makes containers itself through `LimaContainers.create` and `recolor`.
- Learned habits are applied by the runtime itself, and only when learning is on on that Mac.
- Cookbook recipes are gathered and applied by the runtime too (the browser publishes `cookbook` with no items); a recipe deleted on one Mac is a tombstone, so it stays deleted. The Cookbook's page hears `cookbook.changed { synced }` and redraws.

## When

Once after startup (idle dispatch), when a Lima window comes to the front (at most every two minutes), three seconds after a pin, an Essential, a folder change or a change to a synced pref, rule or container, and from Settings → Sync. No polling; nothing runs while Lima is closed; private windows are never read or changed.

## Checks

```
swift test --package-path native --filter RecordSyncTests   # LWW, tombstones, list merge, two Macs, switches, habits, permissions
node --test browser/tests/sync-kinds.test.mjs                # allow-list, list and folder plans
python3 browser/tests/sync_everything.py build/Lima.app      # two profiles, one transport folder, every kind
```

**Needs a person:** two physical Macs on one Apple Account with real iCloud Drive.
