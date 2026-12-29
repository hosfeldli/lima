---
title: Containers
summary: Folders whose tabs keep their own cookies and sign-ins, so you can use two accounts on one site side by side.
---
A container is a folder whose tabs keep to themselves. Sites in it get their own cookies, saved data, cache and sign-ins, separate from your other tabs and from other containers. Make one called **Work** and you can be signed in to the same site with your work account there and your personal account everywhere else, side by side.

## Make a container
1. Click **＋** at the bottom of the sidebar and choose **New Container**. You can also right-click an empty part of the sidebar, or type **New Container** in Lima Search.
2. Type a name. That's all a container needs.

It sits among your folders, with a small box in its colour where a folder has its icon. The box opens when you open the container and closes when you close it. **Change Icon…** gives it an icon of your own. Each new container takes a colour the others aren't using.

## Put pages in it
- **New Tab in Container:** right-click the container and choose **New Tab in Container**, then type an address or search.
- **Drag a tab in**, or right-click a tab and choose **Move to Folder**. A page can't change containers while it's open, so Lima reopens it in the container at the same address and says so, with **Undo** to put the original back where it was. You'll be signed in to the site with the container's account, not the one you had before.
- **Open in Container:** right-click a link and choose **Open Link in Container**, or right-click a tab and choose **Open in Container**. The page opens again in the container you pick, and the original stays.

Links you open from a container tab, sign-in windows and pop-ups, and the pages a site sends you on to all stay in the same container, so signing in with Google, Microsoft or Apple works as usual. An open container reads as one group in the sidebar: its folder and tabs sit together in a rounded panel washed in the container's colour, with a fine edge in it. Containers come in eight colours: right-click the folder and choose **Container Color**.

## Temporary tabs in a container
Pages you open from a tab in a container stay in the container's group, below the tabs it keeps, under their own **Tabs** header. That's true however you open them: clicking a link that opens a new tab, ⌘-click, middle-click, **Open Link in New Tab**, a page opening a new tab itself, or a Glance you expand into a full tab. Pages Lima opens in a container go there too: **New Tab in Container**, **Open Link in Container**, and a site you told Lima always opens in a container. So does a search: search from a tab in a container and the page opens in that container's temporary tabs.

The header is the one your other tabs have, for this container only: the count of its temporary tabs, the broom (with its arrow for Review, Group Tabs and Archive) and **Clear All**. Groups the broom makes stay inside the container, and come back there after a restart. **New Tab** after the last tab opens a tab in the container.

They're temporary tabs, like the ones under **Tabs**, so the container doesn't grow with every link:

- **⌘W** and middle-click close one (the container's own tabs stay, as any folder's do).
- The container's own **Clear All** closes only its temporary tabs, and its broom tidies only them. The window's **Clear All** leaves containers alone; the window's broom still closes duplicates in them. **Undo** brings them back where they were, and nothing moves them out of the container.
- To keep one, right-click it and choose **Keep in Work**, or drag it above the tabs the container keeps.
- A container's tabs are only ever in the container. Drag one out, or into another folder, and it goes back. To open its page outside, right-click it and choose **Open in Container**, then **No Container**.
- In a closed container, a page you open in the background goes in without opening the folder, and the folder's row lights up once to show where it went.
- If a site has a rule for a different container, the rule wins and the page opens among that container's temporary tabs.
- Sync never sends them: a linked container on your other Macs gets only the tabs it keeps.

Links from tabs that aren't in a container open as they always have.

A tab in a call (camera, microphone or screen sharing) is never reopened, so the call carries on.

## The container menu
Right-click a container for **New Tab in Container**, **Rename**, **Change Icon…**, **Container Color**, **Clear Container Data…**, **Close Tabs** and **Delete Container…**.

- **Clear Container Data…** signs you out of everything in the container: its cookies, saved site data and cache go. It asks first.
- **Close Tabs** closes the container's tabs and keeps the container.
- **Delete Container…** asks first. Its tabs close, and its cookies, sign-ins and site data go too. Until the message closes you can press **Undo** (or ⌘Z) to bring the container back with its tabs, still signed in. Once it closes, or if Lima quits first, the data is cleared for good.

## What stays separate
| | Separate in each container? |
| --- | --- |
| Cookies and sign-ins | Yes |
| Site data (local storage, databases) | Yes |
| Cache | Yes |
| Passwords you typed into a site's sign-in box (HTTP sign-in) | Yes |
| History | No, it's shared |
| Saved passwords | Shared, but each container fills its own accounts first |
| Camera, microphone and location permissions | No, a site you allowed is allowed everywhere |

## With Cleanup, Clear All and Browsing Rewind
- **Cleanup** never moves tabs into or out of a container and never removes one. Duplicates count only within one container, so the same page signed in to two accounts stays open twice.
- The window's **Clear All**, and the count beside its **Tabs**, cover only the tabs outside containers. A container's own **Clear All** closes its temporary tabs and leaves the ones it keeps. **Undo** brings them back where they were, still temporary.
- **Browsing Rewind**, **Reopen Closed Tab**, ⌘Z, **Snooze** and the **Reading List** bring a page back in the container it was in, as long as the container is still there.
- **Forget on Close** works per container: closing a site's last tab in one container clears that container's cookies for the site, and its history goes once no container has the site open.
- Quitting and reopening Lima keeps every tab in its container.

## Always open a site in a container
Tell Lima a site belongs in a container and it goes there however you open it: a link, an address you type, Lima Search, or a link from another app.

- **From the page:** click the site icon at the start of the address, then under **Always open** choose the site (or the site and its subdomains) and the container. Choose **Wherever you open it** to stop.
- **After Open in Container:** the message offers **Always for github.com**.
- **In Settings:** **Settings → Browsing → Containers** lists every rule. Add one by typing a site (`github.com`), a site and its subdomains (`*.google.com`) or a path (`github.com/your-team`); a path wins over its site, and a site over its subdomains.

A page that loads in the wrong container stops before it reaches the site and opens in the right one, next to where you were. A blank tab that only existed for it closes. Only ordinary page loads move: a form you send, a tab in a call and Glance stay where they are, and a sign-in that bounces between two sites with rules for different containers stops after a few hops instead of looping.

## Links from other apps
In **Settings → Browsing → Containers**, under **Links from apps**, choose a container for the app you were last in (Slack, Mail, Messages…). Its links then open in that container, in your Lima window or in Mini Lima. A site rule still wins.

## Suggestions
With **Learn from how I organize** on (**Settings → Privacy & Security**), Lima notices the sites you keep opening in a container and offers a small chip with the container's name, like **Work?**, at the end of the address. Nothing moves until you click it: **Open in Work** reopens the page there (Undo puts it back), **Always Open … in Work** adds a rule, and **Not for This Site** stops asking.

## Staying in a container
From a tab in a container, Lima Search, split view, Glance and Mini Lima open pages in that container, and Lima Search shows a chip with its name (and its label, if you gave it one) beside **New tab**. Its tabs come first when you search open tabs. The site panel shows the same chip for the page you're on.

## Each container's settings
**Settings → Browsing → Containers** has a card for each container (the vault too):

- **Label on its chip**, such as the account you use there.
- **Tint the toolbar in its colour**, a faint wash and line, so you always know where you are.
- **Forget sites when their last tab here closes**: like Forget on Close for every site in this container. Its cookies, site data and cache go; your history stays.
- **Ad blocking:** uBlock Origin works the same in every container, and its own switch for a site applies everywhere, because it can't tell containers apart. **Also block everything from other sites** goes further for this container only: pages load nothing from any other site.
- **Tracking protection:** Firefox's tracking protection is one setting for the whole browser. **Strict** adds, for this container only: requests to other sites carry no cookies and can't set any, and requests to known trackers are blocked.
- **Secure DNS:** as everywhere, **Increased** (DNS over HTTPS when it works), **Max** (only DNS over HTTPS; needs a provider in Settings) or **Off** (your network's DNS).
- **Proxy:** an HTTP, HTTPS or SOCKS proxy for this container's pages only, typed like `socks5://127.0.0.1:9050`. SOCKS proxies look up names themselves.

## New tabs in a container
- **⌃1** to **⌃5** open a new tab in the first five containers in your sidebar.
- In Lima Search, **New Tab in Work** (one for each container) does the same.
- **New Tab in Fresh Container** makes a throwaway container: you're signed out of everything in it, and when its last tab closes, the container, its folder and everything it stored go. If Lima quits with none of its tabs open, it goes at the next launch.

## Saved passwords
When you save or use a password in a container, Lima remembers which container (in its own encrypted storage, never the Keychain). A sign-in form then fills only that container's accounts, or ones you've never used in a container, and lists the others after them, so your work account never fills in your personal container by itself.

If you link a container to one on another Mac, **Share saved passwords** in Settings → Sync (off until you turn it on) shares its passwords too. See [Sync](/help/sync#sign-ins-and-saved-passwords).

## Moving a page with typed text
If a page you drag into a container has text you've typed, moving it would lose the text (it has to reopen). Lima puts it back and asks: **Open a Copy** opens the page in the container and keeps the original with your text, **Move Anyway** moves it, **Cancel** leaves it.

## Storage, by container
**Settings → Data & Backup → Storage by container** lists what each container stores, site by site, with the space and cookies it uses. **Clear** signs you out of one site in one container and leaves the others alone. The site panel's **Clear … in Work** does the same for the page you're on, and **Undo** puts its cookies back.

## Moving your containers to another Mac
**Export Setup…** in **Settings → Browsing → Containers** saves your containers' names, colours, labels, settings, site rules and app rules to a file; **Import Setup…** on another Mac adds them, matching containers by name. It never includes cookies, sign-ins, passwords or open tabs. A vault's settings and rules come along, but a vault is only made on the Mac where you use Touch ID.

## A vault
A vault is a container whose sign-ins are locked away with Touch ID. Make one with **New Vault** in Lima Search (one per Mac); it's a folder like any container, marked with its colour.

- **It locks** when your Mac sleeps, when you quit Lima, after 15 minutes away from the Mac, and with **Lock Vault** in Lima Search or the folder's menu. A call in a vault tab keeps it open until the call ends.
- **When it locks,** its cookies are sealed with a key only Touch ID on this Mac can open, then every cookie and bit of site data the vault had is wiped from Lima's profile. Its tabs unload, their titles blur in the sidebar, and nothing in it can reach the internet.
- **To unlock,** click a vault tab and **Unlock with Touch ID**, or use **Unlock Vault** in Lima Search. Lima's unlock card appears; touch the sensor and the vault's sites are signed in again.
- **What it doesn't keep:** only cookies come back. Sites that keep your sign-in in their own storage ask you to sign in again after a lock. The vault's tab addresses and titles stay in your history and session like any tab's.
- If you add or remove a fingerprint, the vault's key can no longer be opened; Lima offers **Reset Vault**, and you sign in to its sites again.

Private windows don't have containers.
