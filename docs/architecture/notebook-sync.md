# The Notebook's CRDT and sync between Macs

Each note keeps a Yjs document beside its Markdown. Edits are conflict-free, an edit that reached the journal survives a crash before its save, a save that crosses another one merges, and, if you turn it on, your Macs share the history end-to-end encrypted through Lima's relay (`sync-relay.md`). The note format doesn't change: Markdown stays what's stored, searched, exported and read by every other part of Lima.

## Pieces

| Piece | Where | What it does |
|---|---|---|
| Yjs 13.6.33, y-prosemirror 1.3.7 (with lib0 0.2.120, y-protocols 1.0.7, isomorphic.js 0.2.5; all MIT) | `ui/vendor/prosemirror.js`, from `browser/vendor/prosemirror` | Bundled with ProseMirror so they share one copy of prosemirror-model. Adds 322 KB to the file (60 KB gzipped). The sync plugin isn't used. |
| `ui/note-crdt.sys.mjs` | pure, Node-tested | `NoteCRDT` (record a ProseMirror document into a Y.XmlFragment with `updateYFragment`, apply updates, back to a document), `seedUpdate`, `adoptStored`, `keepUntouched`, `changedRange` |
| The editor's state layer | `ui/note-editor.js` (`crdtLog`) | Records your edits as *pending*, commits them when their save lands, merges a crossing save, offers edits a crash left |
| `LimaNotebookSync.sys.mjs` | chrome | The journal's one owner (seeds it, commits, records changes made elsewhere), one queue per note; sync push, pull, export and import |
| `NotebookSync.swift` | runtime | The sealed journal (`noteCRDT` collection of the encrypted store), sync settings, the logs on the relay (and the old iCloud Drive ones while Macs move), sealing and the code |
| Settings → Data & Backup → Notebook sync | `ui/views.js` | The switch (off by default), the code, Join, Export and Import |

## The journal

`notes.crdt.*` keeps, per note: `updates` (the saved state, up to `revision`), `pending` (the editor's edits since its last save) and `pushed` (the state vector already sent to the sync log). It lives in the encrypted store like every other record. Locked notes keep none.

One rule keeps a change from being recorded twice: **only `LimaNotebookSync` turns the stored Markdown into Yjs operations**, in one queue per note (`adoptStored`):

1. No journal yet: the note's first update is seeded by a client id made from the note's id and text, so the same note seeded twice (two Macs, or a Mac twice) is one history, not two copies of the text.
2. The saved state already matches the stored note: nothing.
3. A run of pending updates reaches the stored note: the editor's save landed; they're committed.
4. Otherwise the note changed elsewhere (an AI app, the classic editor, a restore, Lima before the journal existed): the difference is recorded as one update on the *saved* state, so pending edits merge with it instead of being undone.

The editor never records anything but your typing. It asks for step 1–4 (`noteHistory` / `adopt`) before it reads the journal, flushes its pending edits before each save, and commits what the save carried.

### Merge instead of "Save a copy"

When a save fails because the note changed (an AI app saved it while you typed), the editor asks for the journal to adopt the stored note, applies the saved updates to its own CRDT (which still holds your pending edits), shows the merged document by replacing only the blocks that differ (the cursor stays), and saves again. Yjs merges down to characters within a paragraph. If anything is unexpected (the journal doesn't match, it doesn't answer within 4 seconds) the editor turns the journal off for that note and behaves exactly as before, including "Save a copy".

### After a crash

Pending edits whose save never landed are still in the journal. Opening the note offers them: **Keep Them** applies them through the CRDT (so they're saved once) and **Discard** drops them. The existing draft mechanism (`notes.draft.*`) still covers the editor closing mid-save.

### Cost

Measured in Node on a 95,000-word note: seeding 165 ms once per note (in the browser, the first time the note is saved or opened after this release), loading the journal 35 ms, rebuilding the document 17 ms, recording a keystroke 1–3 ms (in an idle callback, 150 ms after you stop typing), recording when nothing changed 0.8 ms. `notes_editor.py` passes its typing budget with the journal on.

## Sync

- **Off by default.** Settings → Data & Backup → "Sync the Notebook between your Macs". The first Mac gets a 26-character code (Crockford base32, 128 random bits, shown in groups); the next Mac joins with it. A wrong code is refused; a second "first Mac" is refused and asked for the code.
- **Where:** Lima's relay (`sync-relay.md`), the `notebook` channel: one append-only log per Mac, so two Macs never write one log. Lima 6.4 and earlier used `~/Library/Mobile Documents/com~apple~CloudDocs/Lima Notebook Sync/`; it's still read, and then retired, while Macs move. A Mac that just moved sends every note's state once (`needsSnapshot`). `LIMA_SYNC_DIR` overrides the old folder and `LIMA_RELAY_URL` the relay for tests. Any Mac with the code pairs.
- **Sealing:** key = HKDF-SHA256(code, salt "Lima Notebook Sync v1", info "notebook-sync"); every record (`{ n: note id, u: Yjs update, t: title, s: renamed by hand, x: moved to or from Recently Deleted, a: time, d: device }`, `NoteSyncRecord` in LimaRelay, shared with Lima for iPhone) is a ChaChaPoly box, length-prefixed. The log's header holds a generation, so a compacted log (one record per note, past 4 MB) is read again from the start; Yjs ignores what it already has. A record sealed with another key is skipped. The relay sees encrypted bytes, sizes and times. The code is kept in the encrypted store, sealed to the Secure Enclave key, so Settings can show it again for your next Mac.
- **When:** after a note's history moves (600 ms after a save), what's new since `pushed` is appended. The other Macs' logs are read when the Notebook opens (`renderIndex`) and when sync is turned on, merged per note by Yjs, and each changed note is saved (`author: user`). A note another Mac made is created here under its id (`notes.sync.adopt`). Reading advances only after the merge (`notes.sync.ack`), so a failed merge loses nothing. No timers; nothing runs while Lima is closed.
- **Partly synced files:** a log iCloud is still delivering may end inside a record; it's read up to the last whole one. An evicted log (`.x.limasync.icloud`) is requested with `brctl download`.
- **Recently Deleted:** a note moved there sends a record with only that, `x` (when, ms), and Yjs's empty update (`AAA=`); putting it back sends `x: 0`. On the other devices the newest move wins unless the note changed there since, and a note deleted before a device ever had it isn't made there (`mergeRecords`). `LimaNotebookSync` sends each move once (`trashSent`, seeded from `notes.list`); a Mac restarted between the move and putting the note back sends the putting back only when the note next changes. Lima 6.5.11 and earlier ignore `x` and merge the empty update harmlessly. Lima for iPhone does the same (`phone.md`).
- **Never synced:** locked notes, canvases, attachments' bytes (a note's text links to them; images in notes stay on the Mac that has them), note folders (the bookmarks tree) and tags beyond what the note's Markdown says.
- **Export and import** use the same records in one file (`Lima Notebook <date>.limanotebook` in Downloads), sealed with the sync code, or a new one shown with the result. Import merges.

## iCloud under Developer ID: what works, and what would need more

Lima is signed with Developer ID and has no provisioning profile. Tried and confirmed:

| Approach | Needs | Under Developer ID today |
|---|---|---|
| **A file in the user's iCloud Drive folder** (Lima 6.4 and earlier; superseded by the relay) | Nothing: a non-sandboxed app may read and write `~/Library/Mobile Documents/com~apple~CloudDocs` like any folder; `bird` syncs it | **Works.** Notes: macOS 15 and later may show a one-time "Lima would like to access files in iCloud Drive" prompt the first time (it can't be tested headless; see below). If iCloud Drive is off the folder doesn't exist, and Settings says to turn it on |
| `NSFileManager` ubiquity container (`URLForUbiquityContainerIdentifier`, `NSMetadataQuery`, `startDownloadingUbiquitousItem`) | `com.apple.developer.icloud-container-identifiers`, `com.apple.developer.ubiquity-container-identifiers`, `com.apple.developer.icloud-services = CloudDocuments` | Restricted entitlements: AMFI kills a Developer ID app that claims them without a matching embedded provisioning profile |
| CloudKit (`CKContainer`, private database, `CKSyncEngine`) | The same entitlements with `CloudKit`, an iCloud container (`iCloud.dev.lima.browser`) and a provisioning profile | Possible for Developer ID: Apple issues *Developer ID* provisioning profiles with iCloud (CloudKit) capability. Not done: it needs the profile, below |

**The smallest change that would allow CloudKit:** in the Apple Developer account, register the App ID `dev.lima.browser` with the iCloud capability (CloudKit, container `iCloud.dev.lima.browser`), create a *Developer ID* provisioning profile for it, embed it as `Lima.app/Contents/embedded.provisionprofile` in `repack.sh`, add the three entitlements above to `LIMA_ENTITLEMENTS["Contents/MacOS/lima"]` in `browser/scripts/lima_codesign.py` (the main binary only), and keep notarizing. The helper and Share extension would need their own App IDs only if they used iCloud. CloudKit would bring push (changes arrive without opening the Notebook) and server-side change tokens; the sealed records and the Yjs merge would stay exactly as they are, so it's a transport swap in `NotebookSync.swift`.

## Checks

```
node --test browser/tests/note-crdt.test.mjs        # every corpus note through Yjs and back byte for byte; two Macs; merges; seeds; commits
node --test browser/tests/note-format.test.mjs      # the note format, unchanged
swift test --package-path native --filter NotebookSync   # codes, keys, joining, push/pull/ack, partial logs, compaction, export, browser-only methods
python3 browser/tests/notebook_sync.py build/Lima.app    # journal, crossing-save merge, crash recovery, two Macs through one folder, Settings
python3 browser/tests/notes_editor.py build/Lima.app     # the editor's round trip and typing budget with the journal on
```

**Needs a person:** two physical Macs and the deployed relay, and a Mac moving from the old iCloud Drive folder.
