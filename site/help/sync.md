---
title: Sync between your Macs
summary: Your folders, the Shelf, pinned tabs, folder rules, settings, learned habits, containers and tabs in use on every Mac, end-to-end encrypted.
---
Sync keeps what you set up in Lima the same on each Mac you use. It goes through Lima's own sync server, sealed on your Mac with a code only your Macs know, so the server sees only encrypted data. It can't read your notes, tabs or sign-ins, and it can't tell whose they are.

Only Macs signed in to the same iCloud account can sync. Lima checks this when a Mac joins, without sending your Apple ID anywhere.

Sync is off until you turn it on. Go to Settings → Sync and click **Turn On Sync**. Lima shows a code. On your other Mac, open Settings → Sync, type the code and click **Join**. The Notebook uses the same code, so if your Notebook already syncs, your Macs are already paired.

If your Macs synced through iCloud Drive before, they move to Lima's sync server on their own, with the same code. A Mac that hasn't updated yet catches up when it does.

## What syncs
Each kind has its own switch in Settings → Sync:
- **Notebook**: your notes and their history. Locked notes stay on each Mac. See [the Notebook](/help/notebook).
- **Folders**: each Space's folders and their names.
- **The Shelf**: the sites at the top of the sidebar.
- **Pinned tabs**: pinned tabs in each Space, and which folder each is in.
- **Folder rules**: which tabs Cleanup files into each folder.
- **Lima settings**: appearance, tab, search and sidebar choices.
- **Learned habits**: what on-device learning learned, when learning is on on both Macs.
- **Cookbook**: your saved recipes, their chapters, drawings, notes and photos.
- **Container setup**: containers' names and colours.
- **Containers you share**: the tabs in the containers you choose below.
- **Sign-ins in shared containers**: off until you turn it on (see below).

## Containers
Containers stay on each Mac until you choose. Under **Containers** in Settings → Sync, pick for each one:
- **Only on this Mac** (the default).
- **With the same container on your other Macs**: its tabs appear in the container of the same name there.
- **With another container on your other Macs**: type that container's name, for example your Personal container here and Work there.
- **With the main Space on your other Macs**: its tabs appear among the main Space's pinned tabs there, and theirs in the container here.

A tab another Mac added opens here without loading. A tab closed there closes here only if you never opened it here. The vault never syncs.

## Sign-ins
A container you share can also share its sign-ins, so you're signed in to the same sites on each Mac within seconds. It's the most sensitive thing Lima moves, so it takes two steps: turn on **Sign-ins in shared containers** and confirm, then tick **Share sign-ins** for each container you want. Sign-ins from the main Space, the vault and private windows never sync. Turning it off on one Mac doesn't sign your other Macs out.

## Tabs in use on your other Macs
With your Macs paired, a tab you have in front on another Mac shows a small lock here. Open it and Lima offers **Take Over**: the page comes here where you left off, scroll position and anything you typed included, and the other Mac's copy rests until you come back to it, when you can take it back the same way. A tab in a call is never taken. You can also press ⌘K and choose **Take Over Tab from Another Mac** for a page you don't have open here. Turn off **Show tabs in use on your other Macs** to keep a Mac's open tabs to itself.

## What never syncs
- Site data and passwords; cookies and sign-ins except from containers you chose to share them from.
- Security and privacy settings: the Lock, the vault, blocked sites, ad blocking's allow list, Google sign-in, connected apps and permissions.
- Your history, open tabs that aren't pinned or in a shared container, and anything from private windows.

## When two Macs change the same thing
- The later change wins. A deletion counts as a change, so something you deleted doesn't come back from an older copy.
- Lists merge. If you add a Shelf tile on one Mac and a different one on the other, both Macs end up with both.
- Lima is gentle when it applies changes. A tab another Mac pinned opens here without loading. A tab another Mac unpinned is unpinned here but stays open. A folder deleted on another Mac goes only if it's empty here. A container deleted on another Mac stays, with its sign-ins.

## When it runs
While Lima is open, changes from your other Macs arrive within a second or two. Lima also checks when it starts, when you come back to a Lima window, a few seconds after you change something that syncs, and when you click **Sync Now**. Nothing runs while Lima is closed.
