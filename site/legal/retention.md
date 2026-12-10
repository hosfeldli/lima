---
title: Data Retention and Deletion Policy
summary: How long Lima keeps what, where, and how to delete it.
---
Lima's data lives only on your Mac and stays until you delete it or it expires as listed below. We hold no copy of your data on any server.

| Data | Where | Kept | How it's deleted |
| --- | --- | --- | --- |
| Notes, canvases, revisions and attachments | Encrypted store on your Mac | Until you delete them | Delete them in the Notebook; deleted notes stay in Trash until you empty it |
| Browsing Rewind (closed and cleared pages, with thumbnails) | Encrypted store on your Mac | 30 days to start (7, 90 or 365 days if you choose), up to 10,000 pages | Removed automatically, or by clearing History. Choose the period and turn thumbnails off in Settings → Privacy & Security → Advanced. Private windows are never recorded |
| Saved Browsing Rewind sessions | Encrypted store on your Mac | Until you forget them (up to 5,000 pages) | Forget Saved Session in Browsing Rewind, or clearing History |
| Snoozed tabs (address, title, history) | Your browser profile on your Mac | Until the tab comes back | Bring Back Snoozed Tabs in ⌘K |
| Clipboard history (off unless you turn it on) | Encrypted store on your Mac | 7 days and 500 items by default; pinned items until you unpin them | Removed automatically; Clear history or turning it off erases it |
| Connected apps: grants and activity log | Encrypted store on your Mac | Grants until you revoke them; the activity log for 30 days | Revoke in Settings → Privacy & Security; the log expires on its own |
| Credentials for MCP servers you add, and sign-ins | Lima's encrypted secrets file on your Mac (never the Keychain) | Until you remove the connection | Remove the connection in Settings → Integrations |
| Daily backups of the encrypted store | Your Mac, in Lima's data folder (snapshots) | One week | Replaced automatically |
| Bookmarks, history, open tabs, site permissions | Your browser profile on your Mac | As in Firefox | Clear them in History or Settings, as in Firefox |
| AI conversations from earlier versions | Encrypted store on your Mac, unchanged | Until you delete Lima's data | Export them first in Settings → Data & Backup if you want a copy |
| Activity history and weekly reports from earlier versions | Encrypted store on your Mac | Until the one-time upgrade notice | Deleted on upgrade to Lima 6, after the notice offers a Markdown export |
| Previous app version (for rollback) | Your Mac, in Lima's update folder | Until the next update | Replaced at the next update |
| Logs and problem reports | ~/Library/Logs/Lima | Until you delete them | Delete the files |
| Data held by your search engine, websites, apps you connect or MCP servers you add | Their systems | Under their own policies | Through each provider |

## Removing everything
Delete Lima.app, ~/Library/Application Support/Lima, ~/Library/Application Support/Lima Browser and ~/Library/Logs/Lima. Lima's two keys (for its encrypted store and its secrets file) are in your Mac's data protection keychain, where only Lima can read them; they stay there after you delete Lima, but without Lima's data folder they open nothing. Lima keeps nothing else in your Keychain and doesn't hold a copy anywhere else.

## Legal holds
If the law requires us to keep any record longer, we keep only what's required, for as long as it's required.

## Change history
- **December 2, 2026 (Lima 6).** Added Browsing Rewind, clipboard history, connected apps and MCP credentials. Activity recording ends: stored activity is deleted on upgrade after an export is offered. AI conversations from earlier versions stay until you delete them.
- **November 26, 2026.** The previous version, for Lima 5.
