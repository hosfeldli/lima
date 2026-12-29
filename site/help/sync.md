---
title: Sync between your Macs
summary: Your notes, your recipes and the live pages in containers you link, on every Mac, end-to-end encrypted. Those containers' sign-ins and passwords too, if you choose.
---
Sync keeps the Notebook, the Cookbook and the pages in containers you link the same on each Mac you use. It can also share those containers' sign-ins and saved passwords, which is off until you turn it on. It goes through Lima's own sync server, sealed on your Mac with a code only your Macs know, so the server sees only encrypted data. It can't read your notes, recipes, tabs, sign-ins or passwords, and it can't tell whose they are.

A Mac joins with the code alone, so keep it to yourself: anyone with it could join your Macs. You don't need iCloud, and Lima never asks for your Apple Account.

Sync is off until you turn it on. Press ⌘K and choose **Sync…** (or click **Open Sync…** in Settings → Sync) to open the Sync window:
1. On your first Mac, click **Turn On Sync**. Lima shows a code.
2. Pick what syncs with its switches.
3. On your other Mac, open Sync the same way, type the code under **Join** and click **Join**.

Your other Mac then appears in the Sync window beside this one. The Notebook uses the same code, so if your Notebook already syncs, your Macs are already paired. Lima on iPhone pairs with the same code too, in its Settings → Sync.

## Your iPhone's pages

Once Lima on iPhone is paired, each Mac shows the pages open in the phone's Search in a container named **iPhone**, with a phone for its icon, in the main window. It appears the first time your Mac hears from the phone, and doesn't move any of your other tabs.

- **Both ways.** A page you open on the phone shows in the iPhone container within a couple of seconds; a tab you open in the iPhone container on your Mac opens on the phone, without loading until you look at it. Go to another page in one, and it goes there on the other side too. Closing one on either side closes it on the other.
- **Live.** Open the page the phone has in front, on your Mac, and it's view only and follows the phone as you scroll and type there (never passwords, card details or one-time codes). Your first click on the Mac takes it over, as with your other Macs, and the phone's copy then follows your Mac.
- **YouTube stays on the phone.** What you watch there never goes to your Macs.
- **Private pages stay on the phone.** A page you open with **New Private Page** (in the More menu, or the hand in your list of pages) never shows in the iPhone container, isn't kept after Lima closes, and forgets its sign-ins when you close it.
- **To stop,** turn off **Show iPhone tabs on your Mac** in the phone's Settings → Sync, or delete the iPhone container on your Mac. Turning it off removes the container on each Mac; turning it back on brings it back. Turn Off on the phone stops it too.

If your Macs synced through iCloud Drive before, they move to Lima's sync server on their own, with the same code. A Mac that hasn't updated yet catches up when it does.

## What syncs
Five things can sync, and nothing else. Each has its own switch in Settings → Sync, and the last two start off:
- **Notebook**: your notes and their history. Locked notes stay on each Mac. See [the Notebook](/help/notebook).
- **Cookbook**: your saved recipes, their chapters, drawings, notes and photos, and the timers and Cook along you have going: start a timer on one device and it runs, and rings, on all of them. See [the Cookbook](/help/cookbook).
- **Live pages in linked containers**: the folders and tabs in the containers you link (below), exactly as you have them: folders inside folders, which tab is in which folder, their order, and whether each folder is open or closed.
- **Share sign-ins** (off): the sign-ins in containers you link. See [below](#sign-ins-and-saved-passwords).
- **Share saved passwords** (off): the passwords you save or use in containers you link.

Your settings, what on-device learning learned, your containers' setup and site data stay on each Mac. There's no switch for them, and a Mac on an earlier version of Lima that still sends them is ignored.

Each Mac chooses for itself. A kind you switch off stops syncing to and from this Mac, and stays as it is on your other Macs. With three Macs, say, the Cookbook can sync between your kitchen iMac and your MacBook while your work Mac keeps it off. Under each switch Settings → Sync says which of your other Macs have it on.

## Sign-ins and saved passwords
Turn on **Share sign-ins** or **Share saved passwords** in Settings → Sync or the Sync window, on each Mac that should share them. Lima says who gets them, then asks for Touch ID or your Mac password. **Any Mac paired with your sync code that has the switch on gets them**, so share only between Macs you trust.

- **Only containers you link.** A linked container's sign-ins and passwords go into the container it's linked with and nowhere else. Never your main sidebar, other containers, the vault, private windows, or sites and containers Lima forgets when closed.
- **Signing out travels too.** Sign out on one Mac, or clear the container's data, and you're signed out in the linked containers. A password you change or delete changes or goes there as well. The latest change wins.
- **A site may still ask you to sign in.** Some sites tie a sign-in to one device, or keep it in site data, which Lima doesn't sync. Sign in on that Mac as usual.
- **Open pages wait for you.** A page behind your other tabs shows the new sign-in by itself, unless you typed in it or it's playing or in a call. Reload any other page to see it.
- **Never shared:** passkeys, certificates, one-time codes and cards.
- **With a Primary Password,** passwords wait until you've entered it. A password already saved outside the linked container on your other Mac stays as it is there.
- **To stop,** turn the switch off or disconnect the containers. This Mac's copies leave Lima's sync server, and nothing already on your Macs is deleted. If you lose a Mac, sign out on your sites and change your passwords.

## Lima on iPhone
Lima on iPhone pairs with the same code: in Lima on your iPhone, tap the page count in Search's bar, then **Pair with Your Mac**, and type the code your Mac's Sync window shows under **Code for your other Macs**. Your Notebook and your Cookbook then sync with your Macs both ways, and nothing else does:
- A note you edit on the iPhone and on a Mac at the same time keeps both edits.
- A note you delete goes to Recently Deleted on your other devices too, and a recipe you delete leaves the Cookbook everywhere.
- Locked notes stay on the device they were locked on.
- A timer you start on a Mac's recipe shows on the same step on the iPhone.

The iPhone has its own two switches, Notebook and Cookbook, in its Settings → Sync; each says which of your Macs have it on. Your Macs list the iPhone in Settings → Sync as **iPhone**. iOS doesn't keep Lima running while it's closed, so what changed on a Mac arrives the next time you open Lima on the iPhone.

## Your Macs
Once another Mac has joined, Settings → Sync lists every Mac in your sync: its name, its version of Lima, what it syncs, how many containers it has, and whether Lima is open on it now or when it last changed something. A Mac on Lima 6.5.9 or earlier shows up without what it syncs until you update it.

**Your main sidebar never syncs.** Its pinned tabs, folders, Shelf and folder rules stay on the Mac they're on. Tabs move between Macs only inside containers you link. So do folders from Lima 5's AI workspaces, and anything Zen keeps in Spaces Lima doesn't show.

If your Macs synced the main sidebar before Lima 6.5.6, what they had stays where it is. Nothing is removed. Update every Mac to 6.5.6 or later: a Mac on an older version still sends its sidebar, and Macs on 6.5.6 ignore it.

## The Sync map
The Sync window shows each of your Macs as a column, with its containers, and a line between each pair of containers that sync. Every Mac shows the same map.
- **Containers stay on each Mac until you link them.** Drag one onto a container on another Mac, and they sync: the folders and tabs inside, nested and in order, each Mac's in its own container. They don't need the same name: Bank here can sync with Money on your laptop.
- **Only a container links, and only to a container on another Mac.** Nothing else is on the map, so nothing outside a container you chose moves between them.
- When two Macs have a container with the same name, Lima offers **Link Them**. Nothing links on its own.
- **Click a line** to **Disconnect** the two containers.
- **Click a container** for everything it syncs with, and to link it without dragging. Everything works from the keyboard too.
- **Remove** takes a Mac you no longer use off the map.

Settings → Sync lists what each container on this Mac is linked with.

A tab another Mac added opens here without loading. A tab closed there closes here if you never opened it here; if you did, it stays open as one of the container's temporary tabs. The vault never syncs.

## Turning sync off
Click **Turn Off Sync…** in Settings → Sync or in the Sync window, then **Turn Off Sync**. This Mac stops syncing straight away: its copy leaves Lima's sync server and the code leaves this Mac. Everything here stays as it is: your tabs, folders, notes and recipes. Your other Macs keep theirs, keep syncing with each other, and this Mac leaves their map. To sync again, turn it on and enter the code another Mac shows.

## Tabs in use on your other Macs
With your Macs paired, a tab you have in front on another Mac shows a small lock here. Open it and it's view only: a bar says which Mac has it, and the page follows that Mac live. Scroll there, or type in a field, and it shows here a moment later. You see that Mac's pointer with its name, the field it's in, and a word for what it's doing ("Typing", "Scrolling"), and when a click there changes the page, this copy loads the change. Passwords, card numbers and one-time codes never leave the Mac they're typed on, and nothing from private windows or the vault is followed. You can still scroll it here.

Click or type anywhere in the page to take it over (or click **Take Over** in the bar). That click only takes it over: it doesn't follow a link or press a button. The page stays as it is, already where your other Mac left off, and is yours to use. The other Mac's copy turns view only, says who took it and follows this Mac, until you click in it to take it back. A tab in a call is never taken. You can also press ⌘K and choose **Take Over Tab from Another Mac** for a page you don't have open here. Turn off **Show tabs in use on your other Macs** to keep a Mac's open tabs to itself.

## What never syncs
- Lima's settings, what on-device learning learned, and your containers' names, colours and rules.
- Site data, passkeys and cards. Sign-ins and passwords outside the containers you link, and those inside them until you turn on sharing.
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
