# Data integrity: journalled writes, self-repair and automatic cleanup

## Atomic journalled writes (`JournaledFile`, LimaStorage)

Every file the stores keep outside SQLite goes through `JournaledFile`: attachments (content-addressed), sealed files (Rewind thumbnails), secrets and keys (`PrivateFile`), snapshot chain markers, and the sync logs.

1. An intent (target, temporary file, length, SHA-256) is written to `.lima-journal/` under a temporary name, fsynced, renamed and the folder fsynced.
2. The bytes go to a temporary file beside the target; fsync.
3. `rename(2)`; the folder is fsynced.
4. The intent is removed (and the journal folder, once empty).

An append records the length before it and fsyncs after. `recover(journal:)` runs when a store opens (and before `PrivateFile` reads): a replace whose temporary file is whole is finished, otherwise rolled back; a torn append is truncated; stray temporary files go. The record store is SQLite in WAL mode with `synchronous=FULL`.

Checks: `JournaledFileTests` stops a write after each stage; `JournaledFileKillTests` runs `lima-host journal-torture` and kills it with SIGKILL at random moments, then checks every file holds whole generations or records only.

## Self-repair at launch

- **Store** (`StoreRepair`, before the store opens): SQLite's quick check. A database SQLite calls corrupt or not a database is moved to `damaged/store-<stamp>/` and the newest backup that rebuilds whole and passes the check takes its place; attachment files it has and the store lost come back. With no usable backup, a new store starts and the damaged copy stays. "Couldn't check" (busy, permissions) leaves it alone.
- **Journal**: writes a kill cut short are finished or undone and noted.
- **Search index**: its FTS5 tables are integrity-checked and must hold exactly its documents and every note; otherwise it's rebuilt from the notes.
- **Session file** (`LimaSessionRepair`, browser): every session file is read back. A damaged one is kept as `<name>.damaged`. When Firefox still started with nothing, Lima reopens the newest whole copy (backups, `upgrade.jsonlz4-*`, or `lima-last-good.jsonlz4`, which Lima refreshes from a recovery copy that read back whole at most every ten minutes) as long as every open tab is blank.

Every repair goes into `repairs.json` (the last 30) and shows in Settings → About → Diagnostics as "Self-repair" and "Saved tabs".

Checks: `SelfRepairTests` (damaged header and pages fixtures, no backup, index damage, journal note); `python3 browser/tests/self_repair.py build/Lima.app` (garbage session files and a damaged store, restored on the next launch).

## Automatic cleanup

`LimaAutoCleanup` listens to Gecko's idle service (five minutes away) and runs at most once a day, if "Free up space automatically" is on (Settings → Data → Free Up Space, on by default). The browser removes cache entries Firefox already discarded (`cache2/doomed`) and page thumbnails untouched for 30 days; the runtime (`data.cleanup`) removes expired Browsing Rewind pages, thumbnails nothing uses, attachment files no note maps (an hour old at least), backups and checks cut short, damaged copies after 30 days, Lima's temporary files after a day, and folds the store's WAL back. The last report and the running total show in Settings, with Free Up Space Now.

Checks: `cleanupRemovesExpiredRewindOrphansAndUnusedFilesOnly`, `node --test browser/tests/auto-cleanup.test.mjs`, `python3 browser/tests/auto_cleanup.py build/Lima.app`.
