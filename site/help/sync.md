---
title: Sync between your Macs
summary: Your notes, settings, learned habits, recipes, linked containers and tabs in use on every Mac, end-to-end encrypted. Your main sidebar stays on each Mac.
---
Sync keeps what you set up in Lima the same on each Mac you use. It goes through Lima's own sync server, sealed on your Mac with a code only your Macs know, so the server sees only encrypted data. It can't read your notes, tabs or sign-ins, and it can't tell whose they are.

A Mac joins with the code alone, so keep it to yourself: anyone with it could join your Macs. You don't need iCloud, and Lima never asks for your Apple Account.

Sync is off until you turn it on. Press ⌘K and choose **Sync…** (or click **Open Sync…** in Settings → Sync) to open the Sync window:
1. On your first Mac, click **Turn On Sync**. Lima shows a code.
2. Pick what syncs: **Everything**, **Just my containers**, **Just my notes and recipes**, or a switch for each kind.
3. On your other Mac, open Sync the same way, type the code under **Join** and click **Join**.

Your other Mac then appears in the Sync window beside this one. The Notebook uses the same code, so if your Notebook already syncs, your Macs are already paired.

If your Macs synced through iCloud Drive before, they move to Lima's sync server on their own, with the same code. A Mac that hasn't updated yet catches up when it does.

## What syncs
Each kind has its own switch in Settings → Sync:
- **Notebook**: your notes and their history. Locked notes stay on each Mac. See [the Notebook](/help/notebook).
- **Lima settings**: appearance, tab, search and sidebar choices.
- **Learned habits**: what on-device learning learned, when learning is on on both Macs.
- **Cookbook**: your saved recipes, their chapters, drawings, notes and photos.
- **Container setup**: containers' names and colours.
- **Linked containers**: the folders and tabs in the containers you link (below), exactly as you have them: folders inside folders, which tab is in which folder, their order, and whether each folder is open or closed.
- **Sign-ins in linked containers**: off until you turn it on (see below).

Each Mac chooses for itself. A kind you switch off stops syncing to and from this Mac, and stays as it is on your other Macs. With three Macs, say, the Cookbook can sync between your kitchen iMac and your MacBook while your work Mac keeps it off. Under each switch Settings → Sync says which of your other Macs have it on.

## Your Macs
Once another Mac has joined, Settings → Sync lists every Mac in your sync: its name, its version of Lima, what it syncs, how many containers it has, and whether Lima is open on it now or when it last changed something. A Mac on Lima 6.5.9 or earlier shows up without what it syncs until you update it.

**Your main sidebar never syncs.** Its pinned tabs, folders, Shelf and folder rules stay on the Mac they're on. Tabs move between Macs only inside containers you link. So do folders from Lima 5's AI workspaces, and anything Zen keeps in Spaces Lima doesn't show.

If your Macs synced the main sidebar before Lima 6.5.6, what they had stays where it is. Nothing is removed. Update every Mac to 6.5.6 or later: a Mac on an older version still sends its sidebar, and Macs on 6.5.6 ignore it.

## The Sync map
The Sync window shows each of your Macs as a column, with its containers, and a line between each pair of containers that sync. Every Mac shows the same map.
- **Containers stay on each Mac until you link them.** Drag one onto a container on another Mac, and they sync: the folders and tabs inside, nested and in order, each Mac's in its own container. They don't need the same name: Bank here can sync with Money on your laptop.
- **Only a container links, and only to a container on another Mac.** Nothing else is on the map, so nothing outside a container you chose moves between them.
- When two Macs have a container with the same name, Lima offers **Link Them**. Nothing links on its own.
- **Click a line** to let the two containers share sign-ins, or **Disconnect** them.
- **Click a container** for everything it syncs with, and to link it without dragging. Everything works from the keyboard too.
- **Remove** takes a Mac you no longer use off the map.

Settings → Sync lists what each container on this Mac is linked with.

A tab another Mac added opens here without loading. A tab closed there closes here if you never opened it here; if you did, it leaves the container and stays open. The vault never syncs.

## Turning sync off
Click **Turn Off Sync…** in Settings → Sync or in the Sync window, then **Turn Off Sync**. This Mac stops syncing straight away: its copy leaves Lima's sync server and the code leaves this Mac. Everything here stays as it is: your tabs, folders, notes and recipes. Your other Macs keep theirs, keep syncing with each other, and this Mac leaves their map. To sync again, turn it on and enter the code another Mac shows.

## Sign-ins
Two linked containers can also share their sign-ins, so you're signed in to the same sites on each Mac within seconds. It's the most sensitive thing Lima moves, so it takes two steps: click the line between two linked containers in the Sync window, tick **Share sign-ins** and confirm. The first time, this also turns on **Sign-ins in linked containers**. Sign-ins from outside a container, the vault and private windows never sync. Turning it off on one Mac doesn't sign your other Macs out.

## Tabs in use on your other Macs
With your Macs paired, a tab you have in front on another Mac shows a small lock here. Open it and Lima offers **Take Over**: the page comes here where you left off, scroll position and anything you typed included, and the other Mac's copy rests until you come back to it, when you can take it back the same way. A tab in a call is never taken. You can also press ⌘K and choose **Take Over Tab from Another Mac** for a page you don't have open here. Turn off **Show tabs in use on your other Macs** to keep a Mac's open tabs to itself.

## What never syncs
- Site data and passwords; cookies and sign-ins except from linked containers you chose to share them from.
- Security and privacy settings: the Lock, the vault, blocked sites, ad blocking's allow list, Google sign-in, connected apps and permissions.
- Your main sidebar: its pinned tabs, folders, Shelf and folder rules.
- Your history, tabs that aren't in a linked container, containers you haven't linked, and anything from private windows.

## When two Macs change the same thing
- The later change wins. A deletion counts as a change, so something you deleted doesn't come back from an older copy.
- Lists merge. If you add a tab to a linked container on one Mac and a different one on the other, both Macs end up with both, in one order.
- Lima is gentle when it applies changes. A tab another Mac added opens here without loading. A folder deleted on another Mac goes only if it's empty here. A container deleted on another Mac stays, with its sign-ins.
- Once a change has arrived, your Macs agree and go quiet: a Mac never sends back what it just took in.

## When it runs
While Lima is open on both Macs, changes arrive as you make them: a tab you add to a linked container, a note you write and a name you give it show on your other Mac in well under a second. A note open on your other Mac takes your edits where you are, even while you're typing in it. Browsing inside a container's tab doesn't change it on your other Macs: it stays pinned to its page. If your Mac loses its connection or sleeps, Lima catches up as soon as it's back. Nothing runs while Lima is closed.
