---
title: Your data, backups and cleanup
summary: How Lima keeps your data safe from crashes, repairs itself at launch, and cleans up space it no longer needs.
---
Lima keeps your notes, Browsing Rewind and settings encrypted on your Mac. Settings → Data & Backup has backups, export, cleanup and deleting data.

## Safe from crashes
Every change Lima saves is written in full or not at all. Lima first notes what it's about to write, writes it to a new file, makes sure it reached the disk, then swaps it in. If your Mac loses power or Lima is stopped part-way through, Lima finishes or undoes that change the next time it starts. You never get half a file.

## Self-repair at launch
Each time it starts, Lima quietly checks:
- **Its data store.** If it's damaged, Lima puts back the newest backup that's whole. The damaged copy is kept, never deleted.
- **The search index.** If it doesn't match your notes, Lima rebuilds it from them.
- **Your saved tabs.** If the saved session is damaged, Lima keeps the damaged file aside and brings your tabs back from a backup copy. It only does this when no other tabs are open, so nothing you opened is replaced.

What Lima repaired shows in Settings → About Lima → Diagnostics and support → Diagnostics, under **Self-repair** and **Saved tabs**.

## Automatic cleanup
Once a day, while you're away from your Mac, Lima removes things it no longer needs:
- Browsing Rewind pages older than the days you chose, and their pictures.
- Thumbnails and attachment files nothing uses any more.
- Backups that were cut short, damaged copies older than 30 days, and Lima's own temporary files.
- Cache entries the browser already discarded, and page thumbnails nobody opened in 30 days.

It never removes tabs, notes, bookmarks, history, sign-ins, saved sessions or backups. Settings → Data & Backup → **Storage cleanup** shows how much space the last cleanup reclaimed and the total so far. Click **Clean Up Now** to run it at once, or turn off **Clean up automatically**.

## Sync
To have your Notebook, folders, Essentials, pinned tabs and settings on your other Macs, see [Sync between your Macs](/help/sync).
