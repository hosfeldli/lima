---
title: Tabs and folders
summary: The Shelf, pinned tabs, folders and temporary tabs, and how to move between them.
---
Lima's sidebar has five kinds of things, from top to bottom. The first three are kept; tabs and groups are temporary.

| | What it's for | Kept? |
| --- | --- | --- |
| The Shelf | A few sites you use all the time, shown as tiles | Yes |
| Pinned tabs | Single pages you always want open | Yes |
| Folders | Pages that belong together, such as a project or a trip | Yes |
| Tabs | Everything else you open | Temporary |
| Groups | Related temporary tabs, gathered by you or by Cleanup | Temporary |

Temporary tabs are what [Clear All](/help/clear-all-and-cleanup) closes. The Shelf, pinned tabs and folders stay.

## Coming from Zen or Arc
Lima has one sidebar, with no Spaces. What you kept in Spaces has two homes here: a **folder** keeps pages together, such as a project or a trip, and a [container](/help/containers) is a folder whose tabs also keep their own cookies and sign-ins, so work and home accounts sit side by side. Zen's Essentials are the **Shelf**. Arc's unpinned tabs are Lima's temporary tabs, which Clear All closes when you're done with them. Type **spaces** in Lima Search to make a container.

## Keep a tab
- **Pin it:** right-click the tab and choose **Pin Tab**, or drag it above the Tabs header.
- **Put it on the Shelf:** right-click the tab and choose **Add to Shelf**, or drag it into the tiles at the top. (Zen, which Lima is built on, calls the Shelf "Essentials".)

## Arrange the Shelf
Drag a tile to move it along the Shelf. To keep, say, work and home apart, give the Shelf **sections**: each is a line with a name, with its tiles under it.

- **Start a section:** drag a tile to **New section**, the place that appears under the tiles while you drag, and type a name. Or right-click a tile and choose **Move to Section → New Section…**. The tiles without a section stay above them all.
- **Open and close:** click the section's name. Closed, it's one line with a few small icons and a count. The tile you're on stays in sight under it, and so does one in a call.
- **Rename a section:** double-click the name, type, and press Return. Escape leaves it as it was.
- **Fill it:** drag tiles between sections, onto a section's name, or in from the tabs below. A closed section opens when you hold a tile over it.
- **Put sections in order:** drag a section by its name.
- **The section menu:** right-click the name, or click **⋯** on it, for **Rename**, **Sort** (by name, site or recent use), **Turn into Folder** and **Remove Section**, which keeps the tiles.

**Folders and sections turn into each other.** **Turn into Folder** makes a section a folder of pinned tabs, with the same name and order. Right-click a folder and choose **Show as Shelf Section** for the other way round. If there are folders inside it, Lima asks first, because a section can't hold folders. To move one tile, drop it on a folder or choose **Move to Folder** from its menu. A container's tabs stay in the container, so its folder doesn't have this.

With the keyboard, Tab to a section's name: Return or Space opens and closes it, ← closes, → opens, ⌥↑ and ⌥↓ move it, and F2 renames it. Lima Search has all of this too: type "shelf". Moving, sorting, renaming and turning into a folder show a message with **Undo**, and sections are still there after Lima restarts. The Shelf holds up to 18 tiles. Private windows don't have sections.

## Make a folder
1. Select the tabs you want (⌘-click or ⇧-click to select several).
2. Open Lima Search and run **Move Selected Tabs to New Folder**.
3. Type a name. That's all a folder needs.

To add tabs to a folder you already have, drag them onto it, or right-click and choose **Move to Folder**. Its list starts with the folders that fit best (one whose rule matches, or ones already holding pages from the same site), then shows your folders nested the way they are in the sidebar, with **New Folder…** at the bottom. **New Folder** in Lima Search makes an empty one. Dragging several tabs shows how many will land. While you drag, the tab lifts out of its place, the rows part where it will land, and a folder's icon opens while you hold a tab over it.

To sign in to a site with a second account, use a [container](/help/containers): a folder whose tabs keep their own cookies and sign-ins.

To keep a few tabs together without keeping them for good, select them, right-click and choose **Group Tabs**. That makes a temporary group, which Clear All closes with the other tabs.

## The folder menu
Right-click a folder for a short menu in groups:

- **New Tab in Folder** and **New Folder Inside**
- **Rename**, **Change Icon…** and **Folder Color**
- **Move to Folder** (your folders, nested as in the sidebar) and **Make Temporary**
- **Save to Notebook**, **Copy Links**, **Clean Up This Folder…** and **Folder Rules…**
- **Close Folder and Tabs**, and **More** for Duplicate, Merge Into, Flatten, Unload Tabs and Archive

**Copy Links** copies the folder's pages as a list: with links when you paste into Mail, Notes or a document, and as Markdown in plain text. Folders inside it become nested lists. **Duplicate** makes a copy of the folder, and the folders inside it, just below it. The copies don't load until you open them.

Every change shows a short message with **Undo**.

To remove several folders at once, ⌘-click their names, then right-click and choose **Delete N Selected**, or press Delete. Their tabs close with them, and so do any tabs you selected too. Nothing asks first: **Undo** brings back the folders, with their names, icons, colours and the folders inside them, and their tabs, in place. Tabs in a call, playing sound, downloading or with something you've typed stay open, and so does the folder they're in.

## Folder Rules (optional)
A rule files matching tabs into a folder when you run Cleanup.

1. Right-click the folder and choose **Folder Rules…**.
2. Add what to match: a site (such as github.com), part of an address, or words in the title.
3. Check the preview of open tabs that match, then turn the rule on.

A folder with a rule shows a small dot. You can also run **Edit Folder Rules** from Lima Search.

- **Except** leaves out sites or words, separated by commas (news.example.com, draft).
- A page that's already in the folder isn't filed again. The loose copy closes as a duplicate instead (Undo brings it back), and the copy you're on stays where it is.
- When two rules match the same tab, the narrower one files it: an address beats words in the title, which beat a site, and docs.example.com beats example.com. Two equally narrow rules leave the tab where it is, and the rule editor says which folders overlap.
- When you move tabs from one site into the same folder by hand a second time (dragging or **Move to Folder**), Lima offers once to remember it as a rule. **Not for This Site** stops it asking.

## Snooze a tab
Right-click a tab and choose **Snooze**, then **Later Today**, **This Evening**, **Tomorrow**, **This Weekend** or **Next Week** (each shows when). The tab closes now and comes back at that time as a temporary tab with its history, with a short message. It opens in the background and never takes you away from what you're doing, in Lima or another app. Snoozed tabs wait through a restart; one whose time passed while Lima was closed comes back when you open Lima. The same choices are in Lima Search ("snooze"), along with **Snoozed Tabs** and **Bring Back Snoozed Tabs**. A tab in a call can't be snoozed, and private windows don't snooze.

## Focus for a while
Choose **Focus for 45 Minutes** in ⌘K, or **Focus…** to pick how long and which sites. Lima switches to compact mode, holds back the sites you chose (they show "You're focusing" and when they open again), pauses notifications from websites, and shows a small lime ring at the bottom of the sidebar that empties as the time runs. Click the ring to **Add 15 Minutes** or **End Focus Session**. When it ends, the sites open again, notifications come back, and the sidebar returns as it was. A session carries on if you restart Lima. Lima starts with YouTube, X, Reddit, Instagram, Facebook, TikTok and Netflix suggested; **Focus…** changes them, and Lima remembers your choice.

## Pop-ups
When a page opens a pop-up or a link in a new window, such as a sign-in window, it opens in Glance over the page instead of being blocked or opening a new window. The page and the pop-up can still talk to each other, so signing in works, and the Glance closes when the pop-up is done. Click the expand button to keep it as a tab. ⌘-click or middle-click a link to open it in a background tab as usual. To go back to Firefox's pop-up windows, turn off **Open pop-ups and new-window links in Glance** in Settings → Browsing → Advanced.

## Paste and go
Copied a link? Press ⌘V when nothing you can type in is selected (for example after clicking the sidebar, or on an empty new tab) and it opens in a new tab. Copied text is searched with your search engine. **Paste and Go in New Tab** is also in Lima Search and in the menu when you right-click the sidebar's empty space or its New Tab row.

## Switch tabs
Use ⌘1 to ⌘8 for the first tabs, ⌘9 for the last, and ⌃Tab or ⌃⇧Tab to cycle. To jump to any open tab, press ⌘T and type part of its title or address.

**Recent tabs:** hold ⌃ after pressing Tab and your last eight tabs appear as pictures, most recent first, like ⌘Tab for apps. Press Tab again (or ⇧Tab) to move along, and let go of ⌃ to switch; Esc stays where you are. A quick ⌃Tab still moves to the next tab. To turn it off, clear **Hold ⌃Tab to see your recent tabs** in Settings → Browsing → Advanced.

**Find in the sidebar:** with a tab in the sidebar focused (press ⌃F6 or click the sidebar's empty space), start typing. Tabs and folders that don't match fade back; ↑ and ↓ move between matches, Return switches, ⌘A selects every match (then Group Tabs, Move to Folder or ⌘W), and Esc stops. **Find in Sidebar** is in ⌘K too.

## What a tab row shows
A row shows at most one small sign at its end, the most important first: a camera, microphone or screen in green while the page is in a call, the sound button while it plays, a small spinner in the icon's place while it loads, and a clock when it's just back from snooze (it glows lime until you look at it). Nothing on a tab says an AI app looked at it; Settings → Integrations lists what each app looked at, by site. An unloaded tab is a little dimmer. Point at the row (or select it) and its close button takes the sign's place. A title too long for the row keeps its end, such as the site's name or a file's extension, and loses its middle.

**Folder colours:** right-click a folder and choose **Folder Color** (red, orange, yellow, green, teal, blue, purple, pink or grey). The folder's row takes a soft tint of the colour and its icon the colour itself, so a long sidebar scans at a glance. Folders inside it take the same colour, a shade lighter, until you give one a colour of its own; **Same as …** at the top of a subfolder's list goes back to its parent's. For a stronger mark, turn on **Show a thin colour strip beside coloured folders' tabs** in Settings → Appearance → Advanced, and each tab in a coloured folder carries a thin edge in that colour too.

**Folder icons:** **Change Icon…** opens the icon picker with Lima's own line icons first (a briefcase, a book, a heart, music, a cart, a plane, a leaf and more), then Zen's icons and every emoji.

## Learned folder suggestions
With **Learn from how I organize** on, a new tab that looks like ones you usually file shows a small question once its page loads, such as "Move to Development?". Click **Move** to file it; anything else leaves it where it is. Lima never moves a tab by itself, asks about a site at most once a day, and never in a private window.

## Where links open
With **Learn from how I organize** on, Lima also learns where you read each site: in a Glance you read and close, in Mini Lima, as a full tab, or in one of your folders. When a page from that site opens somewhere else, a chip at the end of the address field asks, such as **Glance?**, **Mini Lima?** or **Recipes?** (point at it to see why, such as "You usually read example.com in Glance"). Click it to move the page there; **Undo** in the notice puts it back. Choosing it, or opening a Glance as a full tab, teaches Lima too. **Not for This Site** stops it asking about that site. It asks only once it's fairly sure, never in a private window, and never moves a page by itself. Containers keep their own chip (see Containers). Forget a habit from Today's **What Lima learned** card.

## On battery
On battery or in Low Power Mode, Lima unloads idle background tabs sooner (the heaviest first, never a call or a page playing sound), pauses Browsing Rewind's page pictures, and says so once (the music notes keep going). Turn it off with **On battery or in Low Power Mode, unload idle tabs sooner and pause page pictures** in Settings → Browsing → Advanced.

## Speed
Lima does a few things so pages come up sooner. None of them changes how you browse:

- **The tab in front first.** While the tab you're looking at loads, other tabs' requests wait (3 seconds at most), so it gets the connection. Tabs playing sound and calls are never held back.
- **The next tab, ready.** A moment after you switch tabs, Lima opens a connection to the site of the unloaded tab you'll most likely go to next (only the connection: nothing is requested).
- **Links you point at.** When the pointer rests on a link to the same site, Lima loads that page ahead, with scripts off, so it opens from the cache when you click. Never on battery, in private windows or containers, or for links that do something (sign out, delete, cart, checkout, buy, unsubscribe). Turn it off with **Preload Links You Point At** in Settings → Browsing.
- **Instant restore (off until you turn it on).** With **Instant Restore for Unloaded Tabs** in Settings → Browsing, Lima keeps an encrypted still copy of a page when its tab unloads, and shows it the moment you go back while the page loads again; it fades away when the page is ready. The copy is a picture made of the page's own text, styles and images: no script runs and nothing loads in it. Never for private windows, the vault's container, or sign-in, bank, mail, health or checkout pages. A tab's copy is deleted when you close it.
- **Large downloads in parallel.** A large file from a server that allows it downloads over four connections at once, and picks up where it stopped after sleep or a Wi-Fi change. Anything unusual falls back to an ordinary download.
- **Back on the network.** After a Wi-Fi change, a VPN or waking the Mac, Lima drops connections left from the old network and reloads tabs that showed "can't connect", the one in front first. A page that was a form answer is never sent again.
- **Background work waits.** Housekeeping (freeing up space, compacting the Notebook's sync log, sync pulls nobody asked for, due page-watch checks, reading text in pictures for Remember what you read) runs only once you've left the Mac alone for a minute, on power and with a charged battery, and stops at your first key or click. **Sync Now**, **Free Up Space Now** and checking a watch by hand still run at once.

## When a tab crashes
If the page in front crashes, Lima reloads that one tab and says **This page crashed and was reloaded**. Other tabs are untouched. If the same page crashes again within a minute, Lima leaves the crashed page with **Try Again** instead. Settings → About Lima → Diagnostics lists the sites whose tabs crashed this session, and the sites that Back couldn't restore instantly, by name only, never the address.

## Trackpad
On a Mac with a Force Touch trackpad, you feel a light tap when a tab snaps into a folder, a group forms or a split view locks in. It follows **Force Click and haptic feedback** in System Settings → Trackpad.

## When you restart
Your Shelf, pinned tabs, folders, temporary tabs and split views come back when you quit and open Lima again. Lima opens on a new tab, as Zen does; to open on the tab you were on, turn on **Open on the tab you were on, instead of a new tab** in Settings → General.

## Handoff to your iPhone or iPad
Turn on **Let your iPhone and iPad pick up the page you're on** in Settings → Browsing → Advanced. While you're using Lima, the page in your front window then appears in the app switcher (or Dock) of your iPhone and iPad signed in to the same Apple Account, and opens there in Safari. Private windows and Lima's own pages are never offered. Handoff must be on in System Settings → General → AirDrop & Handoff on both devices. Pages handed off from your iPhone or iPad open in Lima when it's your default browser.

## Glance
Glance shows a link over the page you're on: Shift-click a link and it grows out of the link, and shrinks back to it when you close it. ⌘-click still opens a background tab. To make Shift-click open a new window instead, clear **Shift-click opens links in Glance** in Settings → Browsing → Advanced. Press Esc to close it, or ⌘O to keep it as an ordinary tab; both work while the page or the sidebar has focus, and both are in Lima Search (**Close Glance**, **Open Glance as Tab**). The buttons beside a Glance close it, keep it as a tab, or open it in a split view.

## Website shortcuts
Give a site a short word, such as `gh` for github.com, and type just that word in the address field or Lima Search to go there. If the site is already open, Return switches to its tab. Add shortcuts in Settings → Browsing → Website shortcuts, or with **Add Website Shortcut…** in Lima Search, which suggests the site you're on. Add a slash and the rest to go further in: `gh/hosfeldli/lima` opens github.com/hosfeldli/lima, and `go/standup` opens the standup page on your go-links site. On search sites such as Google, YouTube, Wikipedia or Amazon (saved at their home page), what follows the slash is a search instead, so `yt/lo-fi beats` searches YouTube. A shortcut only works on its own or with a slash, so `gh issues` is still an ordinary search.

## Split view: scroll together
To compare two pages side by side, right-click a tab in a split view and choose **Scroll Together**, or use **Scroll Split View Together** in Lima Search. Scrolling one page then scrolls the other by the same distance. Choose **Stop Scrolling Together** to scroll them separately again. It lasts as long as the split, and comes back after you quit and reopen Lima.

## Tab previews
Turn on **Tab Previews** (Settings → Appearance, or "tab previews" in Lima Search) to see a picture of a tab when the pointer rests on it. As you leave a tab, Lima keeps one small picture of it as it was, so every tab you've looked at has a preview, even after it unloads, and showing it never loads the tab. Lima Search and Recent tabs use the same pictures. They stay in memory only (a few hundred at most), go when you close the tab or clear History, and are never kept for private windows, the vault, sites you exclude, or sign-in, bank, mail, health or checkout pages. Under the title, one small line says when you last looked at the tab, how much energy its page is using (low, some or high, from your Mac's own counters) and whether it just came back from snooze. Private windows don't show pictures of unloaded tabs.

## Site settings
The site controls at the end of the address field show the site's permissions. Its ⋯ menu has **Reset Site Settings**, which puts this site's permissions, zoom and Hide on Pages back to their defaults, with Undo. Cookies and site data stay; **Clear Cookies and Site Data** in the same menu removes them. **Reset Site Settings** is in Lima Search too.

## Live folders
A live folder fills itself: Zen's live folders show the latest items from an RSS feed, or your GitHub pull requests or issues, as tabs that load when you open them. Make one from Zen's **Live Folder** menu (right-click an empty part of the sidebar); right-click the folder for its own options (the feed, how many items, which pull requests). Lima adds options for every live folder in Settings → Organization → Advanced → **Live folders**:

- **Check for new items every** 15 minutes to 6 hours (30 minutes to start). Changing it changes every live folder; a folder's own **Fetch Interval** can still change that one.
- **Show in each live folder** all items, or the newest 5, 10 or 20.
- **Light up new items until you open them** (on to start): an item that arrives glows lime, like a tab back from snooze.
- **Dim items you've opened** (on to start), even after a restart.
- **Unload an item you've left after** 5, 15 or 60 minutes (Never to start). An item playing sound or in a call stays loaded.
- **Pause checking on battery or in Low Power Mode** (on to start, while Lima saves energy on battery, Settings → Browsing → Advanced). Live folders catch up when you plug in.

**Refresh Live Folders** in Lima Search checks them all now.

## Pop out part of a page
Keep an eye on one part of a page (a score, a build status, a chart, a timer) while you work in something else. Right-click the page and choose **Send To ▸ Pop Out This Part**, or **Pop Out Part of This Page** in Lima Search, then click the part: the part under the pointer is outlined, ↑ chooses a larger part, and Esc cancels. It opens in a small window that stays on top of your other windows and stays live: Lima loads the page a second time in the same container, so you're signed in there too, and shows only that part, following it when the page moves things around. Resize the window and the part zooms to fit; **Fit** at its top right (or ⌘0) switches to actual size, **Open Page** shows the tab it came from, and Esc closes it. A page that can't be loaded twice, like the result of a form you sent, shows pictures of the tab instead, updated every second while the tab is open. Not in private windows.

## Watch part of a page
Lima can tell you when part of a page changes: a price, a stock count, a status. Right-click the page and choose **Send To ▸ Watch This Part…** (or **Watch Part of This Page** in Lima Search), click the part, then choose how often to check (every 15 minutes to once a day) and when to tell you: when it changes at all, when a number goes above or below a value, or when the text contains some words. Lima checks in a hidden page of its own, in the same container (so it sees what you see when signed in), without plug-ins, pop-ups, downloads or dialogs and with a memory limit, then closes it. When the condition becomes true you get a notification and a Lima toast with what changed. Every check is kept in the watch's history, encrypted on your Mac.

Watches are listed in Settings → Browsing → **Watches**, with each one's history, **Check Now**, how often, **Pause** and **Remove**; **Check Watches Now** and **Show Watches** are in Lima Search. Lima checks only while it's open: it has no background service, so a check that was due while Lima was closed runs soon after you open it. No check runs in Low Power Mode or on battery below 20 %. Not in private windows.

## Send tabs to your other Macs
Hand a tab, or a whole folder, to another Mac of yours nearby. Turn on **Send Tabs to Your Macs** in Settings → Browsing on both Macs; the first time, macOS asks to let Lima find devices on your local network. Under **Nearby**, choose **Pair** next to the other Mac: both Macs show the same six-digit code, and you choose **Pair** on the other Mac when they match. After that, right-click a tab and choose **Send to Mac**, or **Send Folder to Mac** for the folder it's in (also **Send Tab to Another Mac** and **Send Folder to Another Mac** in Lima Search). The other Mac shows "Sam's MacBook sent 3 tabs" with **Open**, and opens them where you were: the same scroll position, what you'd typed into forms, and the container of the same name if it has one.

Tabs go straight from one Mac to the other over Apple's Multipeer Connectivity (Wi-Fi, peer-to-peer Wi-Fi or Bluetooth), encrypted, with no server or account in between. Each Mac keeps the other's name and public keys in Lima's encrypted storage, never the Keychain, and only a paired Mac can send to or read from it. Both Macs need Lima open. **Forget** in Settings unpairs a Mac. Never from private windows.
