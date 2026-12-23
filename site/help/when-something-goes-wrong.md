---
title: When something goes wrong
summary: Safe start, updates that put themselves back, snapshots before updates, features that switch themselves off, pages that can't load, and sites that need fewer protections.
---
Lima tries to keep working when part of it doesn't. Here's what it does, and what you can do.

## Lima didn't start twice
If Lima crashes or freezes while it's starting, twice in a row, the next launch is a **safe start**: a plain browser, with your tabs, without Lima's sidebar features. A bar at the top says **Lima's features are off after two failed starts**.

- **Turn Back On** restarts Lima with everything on again.
- **Send Report** opens Report Issue, so you can tell us what happened. You see every line before anything is sent.

The Lock and the vault keep working in a safe start, and Lima still checks for updates, since the fix may be one.

## An update that doesn't work
Lima keeps the version you had before each update. If the new one fails to start twice, or keeps freezing in its first days, Lima puts the previous version back by itself and says so. It won't install that update again; a fixed one will come.

New versions also reach Macs in stages, starting with a small share. If people's reports show the new version crashing or freezing more, the rollout stops before it reaches you.

## Snapshots before updates
Before each update, and before Lima changes how it stores your data, it keeps a snapshot of your notes and settings (still encrypted) and of your open tabs and folders. The last three are in **Settings → Data & Backup → Before updates**. **Restore…** puts one back: Lima restarts, and what you had is kept as a backup.

## A feature that keeps failing
Each Lima feature runs on its own. If one keeps failing, Lima switches it off, shows a short note, and carries on: the sidebar, your tabs and browsing keep working. You'll find it in **Settings → About Lima → Diagnostics and support → Features**, with the error and **Turn Back On**.

The same list shows every newer feature's switch. **Automatic** follows Lima's default; you can turn one on or off for this Mac. If a feature misbehaves for everyone, Lima can switch it off remotely with a signed switch that comes with update checks. To try a feature early on this Mac, send us the code shown there: nothing is sent to learn it.

## A page that can't load
When Lima can't reach a site, it says what went wrong in plain words ("Lima can't find example.com", "example.com isn't answering", "You're offline") with what to try, **Try Again**, and **Check Connection**, which compares your network's DNS with Lima's and shows any proxy or VPN. **Details** has the address and the error Firefox reported; **Console insights** lists what else failed in that tab (the page, scripts and requests, with their answers) and how your network is set up. If you saved the page with Read Later, **Open Saved Copy** shows it. While you wait, **Lime Orbit** keeps you company: Space, a click or a tap moves the lime to the other track, past the lost packets.

A page whose certificate can't be trusted, or a site Safe Browsing reports as harmful, says so in the same plain way and offers exactly the choices Firefox does: go back, or, where Firefox allows it, Advanced. Lima adds no shortcut past them.

The new tab and a private window's page are Lima's too, and a tab that crashed twice, the restore page after a crash and the restart page wear Lima's look. Firefox View opens Browsing Rewind.

## A site that won't load
When a site won't load but would in another browser, Lima offers **Try Again with Fewer Protections**, for that site only. If it works, Lima asks once whether it may share that fix: only the site's name and which protections it relaxed, nothing else. When enough people found the same fix, Lima applies it by itself the next time that site won't load, tells you, and offers **Undo**. See [Privacy](/help/privacy).

## Lima feels slow
If Lima starts or switches tabs much more slowly than it should, it records a few seconds of which of its own code was running, the next time it happens. It stays in memory, and the next Report Issue offers it as **Slow-down trace**: you see it line by line and can leave it out. Websites show only as "page script", never by address.
