---
title: Containers
summary: Folders whose tabs keep their own cookies and sign-ins, so you can use two accounts on one site side by side.
---
A container is a folder whose tabs keep to themselves. Sites in it get their own cookies, saved data, cache and sign-ins, separate from your other tabs and from other containers. Make one called **Work** and you can be signed in to the same site with your work account there and your personal account everywhere else, side by side.

## Make a container
1. Click **＋** at the bottom of the sidebar and choose **New Container**. You can also right-click an empty part of the sidebar, or type **New Container** in Lima Search.
2. Type a name. That's all a container needs.

It sits among your folders with a thin strip in its colour and a small box mark after its name. Each new container takes a colour the others aren't using.

## Put pages in it
- **New Tab in Container:** right-click the container and choose **New Tab in Container**, then type an address or search.
- **Drag a tab in**, or right-click a tab and choose **Move to Folder**. A page can't change containers while it's open, so Lima reopens it in the container at the same address and says so, with **Undo** to put the original back where it was. You'll be signed in to the site with the container's account, not the one you had before.
- **Open in Container:** right-click a link and choose **Open Link in Container**, or right-click a tab and choose **Open in Container**. The page opens again in the container you pick, and the original stays.

Links you open from a container tab, sign-in windows and pop-ups, and the pages a site sends you on to all stay in the same container, so signing in with Google, Microsoft or Apple works as usual. Every tab in a container carries its colour strip, wherever it is in the sidebar.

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
| History, bookmarks and saved passwords | No, they're shared |
| Camera, microphone and location permissions | No, a site you allowed is allowed everywhere |

## With Cleanup, Clear All and Browsing Rewind
- **Cleanup** never moves tabs into or out of a container and never removes one. Duplicates count only within one container, so the same page signed in to two accounts stays open twice.
- **Clear All** closes temporary tabs as usual, including ones opened from a container tab; the tabs in a container's folder are kept like any folder's. **Undo** brings cleared tabs back in their containers.
- **Browsing Rewind**, **Reopen Closed Tab** and ⌘Z bring a page back in the container it was in.
- **Forget on Close** works per container: closing a site's last tab in one container clears that container's cookies for the site, and its history goes once no container has the site open.
- Quitting and reopening Lima keeps every tab in its container.

## A vault
A vault is a container whose sign-ins are locked away with Touch ID. Make one with **New Vault** in Lima Search (one per Mac); it's a folder like any container, marked with its colour.

- **It locks** when your Mac sleeps, when you quit Lima, after 15 minutes away from the Mac, and with **Lock Vault** in Lima Search or the folder's menu. A call in a vault tab keeps it open until the call ends.
- **When it locks,** its cookies are sealed with a key only Touch ID on this Mac can open, then every cookie and bit of site data the vault had is wiped from Lima's profile. Its tabs unload, their titles blur in the sidebar, and nothing in it can reach the internet.
- **To unlock,** click a vault tab and **Unlock with Touch ID**, or use **Unlock Vault** in Lima Search. Lima's unlock card appears; touch the sensor and the vault's sites are signed in again.
- **What it doesn't keep:** only cookies come back. Sites that keep your sign-in in their own storage ask you to sign in again after a lock. The vault's tab addresses and titles stay in your history and session like any tab's.
- If you add or remove a fingerprint, the vault's key can no longer be opened; Lima offers **Reset Vault**, and you sign in to its sites again.

Private windows don't have containers.
