# Containers

A container is a Zen folder paired with a Firefox contextual identity (a
`userContextId`). Gecko keys cookies, storage, the HTTP cache and HTTP
sign-ins by it. The vault (`LimaVault`) is a container too, and every
feature below treats it like one.

| Module | What it does |
| --- | --- |
| `LimaContainers.sys.mjs` | The folder ↔ identity map (`lima.containers`), New Container, moving tabs in (reopened, with Undo; a page with typed text asks first), Open in Container, temporary tabs, Clear and Delete. |
| `LimaContainerRules.sys.mjs` | Site rules and routing, app rules, the learned chip, the account chip in Lima Search and the site panel, the toolbar tint, ⌃1–⌃5 and "New Tab in …", throwaway containers, storage per container, Read Later's container, the setup file, and Settings' `containers` request. |
| `LimaContainerPolicy.sys.mjs` | Per-container network settings (proxy filter, DNS mode, strict tracking, strict blocking), Forget on Close for a whole container, and passwords per container. |
| `ui/containers.sys.mjs`, `ui/container-rules.sys.mjs` | The pure rules both follow, tested in node (`containers.test.mjs`, `container-rules.test.mjs`). |
| `ui/containers-settings.js` | Settings → Browsing → Containers and Settings → Data → Storage by container. |

## How a container looks

Colours are the folder palette (`ui/folder-colors.sys.mjs`, `--lima-folder-*`
in `theme.css`); a container takes Firefox's colour of the same name
(`CONTAINER_COLORS`: blue, purple, green, orange, red, turquoise shown as
Teal, pink, yellow; grey is folder-only). `LimaContainers.paintAll` sets
`lima-container` and `lima-color` on the folder and `lima-container-color` on
each tab. `sidebar-layouts.css` draws the folder and its tabs as one bounded
group (a rounded panel with a 5% wash and a 26% inset edge, the row tinted
like any coloured folder). In place of the folder icon is a box
(`container-lid`, `container-spark` and `container-box` masks) whose lid lifts
as the folder opens; an icon you chose stays. A container tab in a split view,
Mini Lima or the Essentials has a 2 px strip in the colour. Subfolders inside a container
inherit its colour. `containers.css` reads `--lima-container` from the same
palette for the account chip, the learned chip and the toolbar tint.

## A container's tab is never outside it

`bringHome` is the one place that holds this, however a tab got out: opened
with no opener (a command, an app, a link from an ordinary tab), dragged,
unpinned, ungrouped, put in an ordinary folder, reopened, restored, or left out
by Lima 6.5. `astray` says which tabs are: they run in a container with a
folder in this window and aren't in it. Not Essentials, a Glance, split views
(until undone) or Mini Lima. It runs a microtask after `TabOpen`, so a new tab
is never drawn outside, then after `TabUngrouped`, `TabUnpinned`, `TabMove`,
`TabGrouped`, `TabGroupRemoved` and `dragend`, and once at startup. An
unloaded tab just opened gets 1.5 s to be placed by what opened it, one dropped
on another container 5 s to be reopened there, and one in a call waits for the
call to end. A kept tab (pinned, no mark) comes back kept, and one you dragged
to where it was; any other is temporary. No message: the folder's row flashes.
Checked by `browser/tests/container_home.py`.

## Temporary tabs

Tabs opened from a container stay in it, as its temporary tabs: the last
rows of its folder, inside its panel, under the window's own Tabs header
(`win.limaContainerTabsBar` in `LimaSidebar`, placed by
`LimaContainers.layout` above the first of them) and above a New Tab row.
Both carry Zen's `zen-tab-group-start` class, which Zen leaves out of a
folder's rows. Zen's folders
hold pinned tabs only, so they are pinned there, as Zen's own
`zen.folders.owned-tabs-in-folder` does for every folder (Lima leaves that
off, so other folders behave as Zen's do); the `lima-container-temp`
attribute, kept in the tab's session state too (`setCustomTabValue`), is
what makes them temporary. Nothing about the container's kept tabs changes.

- **Which tabs.** On `TabOpen`, a microtask later (Zen marks a Glance
  preview just after `addTab`): a tab whose `openerTab` (or that tab's
  Glance parent, `LimaZen.glanceParent`) is in a container's folder and
  that runs in the same container (`joinsTemporary` in
  `ui/containers.sys.mjs`). That covers ⌘-click, middle-click, Open Link
  in New Tab, and target=_blank and window.open when they open a tab (Lima
  sends a page's own new tabs to Glance by default). A Glance stays a
  Glance; expanded to a full tab (`LimaZen.onGlanceExpanded`, which wraps
  Zen's `fullyOpenGlance`; not when it becomes a split) it joins.
  `openURL` (a site rule's route, Open Link in Container) and `newTab` (New
  Tab in Container, ⌃1–⌃5) put their tab there too, and `bringHome` any
  other tab that runs in the container. Not: private windows, tabs in a call, split views,
  Essentials. A tab you drag in or move with Move to Folder is kept, as
  before.
- **Routing wins.** A site rule for another container cancels the load and
  opens the page among that container's temporary tabs; the tab that only
  existed for the load closes.
- **Closing.** ⌘W (`cmd_close`, caught before Zen's pinned-tab handler) and
  middle-click close temporary tabs; Zen's keep-and-unload stays for the
  tabs a container keeps. Hovered, they show the close button, not Zen's
  reset, and never Zen's "changed from its pinned page" sublabel.
- **Keep.** The tab menu's **Keep in Alice** clears the mark, moves the tab
  above the temporary ones and pins it to the page it shows
  (`LimaZen.setPinnedPage`, Zen's "Replace Pinned URL with Current").
  Dragging a temporary tab above a kept one keeps it where you put it, and
  a kept tab dropped among the temporary ones goes back above them
  (`afterMove`), so the section stays in one piece. Dragged out, it comes
  back as it was; a kept tab you unpin becomes temporary.
- **A closed folder** stays closed: a tab opened behind the page goes in
  hidden and the folder's row flashes once (`LimaSignal.flash`); one you
  switch to shows as Zen shows a closed folder's current tab.
- **Clean Up and Clear All** treat them like loose temporary tabs
  (`plainTab` sets `temporary` and `containerTemp`; `isTemporary` in
  `LimaBrowsingRewind`). The container's own header passes its folder as
  `within`: the broom then closes that container's duplicates and groups its
  tabs in the folder (no folder rules or learned filing), and Clear All and
  Archive reach only them. From the window's header, Clear All and
  its count leave them alone; the broom and Review close duplicates, unused
  new tabs and idle ones, and never group, file or rename them. Undo and Reopen bring them back in place, still temporary
  (the mark is in their session state; `restoreMark` on `SSTabRestoring`,
  `TabPinned` and `TabGrouped`). The container's kept tabs stay.
- **Sync** leaves them out of a linked container's tree (`walk` in
  `LimaSync`) both ways: never sent, and never closed or moved for being
  missing from another Mac's tree. Kept, a tab syncs like any other.
- **Glance and split view** are Zen's: a Glance over a container tab is
  untouched until you expand it, and a split view inside the folder keeps
  working (a link from either side joins the temporary tabs).
- **Search.** A page opened from Lima Search while you're in a container
  (`containerOf`: the container the tab in front runs in, or whose folder
  holds it) joins its temporary tabs (`adoptSearch`).
- **Restarts** keep them temporary. Zen restores a tab group outside the
  folder it was in, so each grouped tab carries a note of its group
  (`lima-container-group`: name, colour, folded, place) and `regroup` puts
  it back.

## Routing

An `http-on-modify-request` observer looks at top-level document loads only.
When a site rule (`lima.containers.rules`: site, subdomains or path; the most
specific wins) names another container than the tab's, the channel is
cancelled before it reaches the network and the address opens in the rule's
container (`LimaContainers.openURL`, among its folder's temporary tabs; in Mini
Lima, a tab in that window). A tab that only existed for the load (no history, blank)
closes. Not routed: non-GET loads, Glance, tabs in a call, private windows.
Each tab a route opens carries a chain count; a chain of three routes in ten
seconds (a sign-in bouncing between two ruled sites) stops routing, so there
are no loops.

Links from other apps are recognised by `loadInfo.loadTriggeredFromExternal`
or by a wrapper on `browserDOMWindow.openURI` that notes `OPEN_EXTERNAL`
addresses. With an app rule (`lima.containers.appRules`, `{ bundleId: { name,
container } }`) and no site rule, the load waits for `system.previousApp` and
then opens in the app's container, or loads where it was going. Mini Lima's
own per-app rules (window choice) stay in `lima.mini.appRules`; the hook
`LimaContainerRules.containerForApp(bundleId)` answers the container half.

## Per-container settings

`lima.containers.settings` holds `{ [userContextId]: { label, tint,
throwaway, adblock, tracking, forget, dns, proxy, key } }`
(`normalizeSettings`). What each does:

- `proxy`: an `nsIProtocolProxyChannelFilter` returns the proxy for channels
  whose `loadInfo.originAttributes.userContextId` matches; SOCKS resolves
  names on the proxy.
- `dns`: `http-on-opening-request` sets the channel's TRR mode (`off` 1,
  `increased` 2, `max` 3) before any lookup.
- `tracking: "strict"`: third-party requests lose their `Cookie` header, their
  `Set-Cookie` is dropped, and channels Gecko classifies as third-party
  trackers are cancelled. Gecko's own tracking protection is browser-wide,
  so "off for one container" isn't offered.
- `adblock: "strict"`: every third-party subresource is cancelled. uBlock
  Origin can't tell containers apart (its per-site switch applies
  everywhere), so Lima doesn't offer to turn it off per container.
- `forget`: `LimaForgetOnClose` asks `LimaContainerPolicy.forgets(id)`;
  closing a site's last tab in that container clears its data there (not
  history).

## Passwords

Login tags live in the encrypted store (`pages.setPref`, key
`containers.logins`, `{ guid: [userContextId] }`), never the Keychain or the
login itself. A login is tagged when it's added or modified while a tab on
its site is in front. `LoginManagerParent.sendLoginDataToChild` (autofill)
returns that container's logins, or untagged ones when it has none;
`doAutocompleteSearch` lists them first and other containers' last
(`loginsForContainer`).

With **Share saved passwords** on (Settings → Sync, off by default), the logins
tagged to a linked container go to the container it's linked with on your other
Macs, tagged to that one alone (`LimaSignInSync`, `sync.md`). `tagLogin(…, { only })`
and `leaveTag` keep the tag watcher from giving such a login the front tab's
container.

## The setup file (for Sync)

`LimaContainerRules.exportSetup()` returns plain JSON that Sync (S8) can put
inside its end-to-end encrypted payload, and `importSetup(win, setup)` merges
it on another Mac:

```json
{
  "format": "lima-container-setup", "version": 1,
  "containers": [{ "key": "3f2a9c1e-b7d", "name": "Work", "color": "blue", "vault": false,
                   "settings": { "label": "alice@corp", "tint": true, "adblock": "standard", "tracking": "strict",
                                 "forget": false, "dns": "default", "proxy": null } }],
  "rules": [{ "host": "github.com", "kind": "site", "path": "", "container": "3f2a9c1e-b7d" }],
  "apps": [{ "bundleId": "com.tinyspeck.slackmacgap", "name": "Slack", "container": "3f2a9c1e-b7d" }]
}
```

- `key` is a stable id per container (kept in its settings), so the same
  container matches across Macs; an import falls back to matching by name.
- Never included: cookies, site data, passwords or their tags (sign-ins and
  passwords have switches of their own, `sync.md`), open tabs,
  throwaway containers, userContextIds.
- The vault is listed (so its rules travel) but an import never makes one:
  it needs that Mac's Touch ID. Its settings apply to the local vault if
  there is one.
- An import renames and recolours matched containers, makes the missing
  ones (as folders in the window given), and adds rules; it removes
  nothing. `parseSetup` rejects anything else; `importPlan` is the pure
  merge (tested in `container-rules.test.mjs`).

Settings exposes the same as Export Setup… / Import Setup… (a JSON file).

## Restores

Browsing Rewind records carry `userContextId`; Snooze, Clear All's Undo and
Reopen Closed Tab keep Firefox's session state with it; Read Later keeps the
container in `containers.readLater`. A container that's gone restores into
no container. Cleanup's duplicates key on `[containerId, privateBrowsingId,
page]`, so two containers' copies are never duplicates.

Checks: `containers.py`, `containers_rules.py`, `vault_container.py`.
