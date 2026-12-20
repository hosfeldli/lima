# Containers

A container is a Zen folder paired with a Firefox contextual identity (a
`userContextId`). Gecko keys cookies, storage, the HTTP cache and HTTP
sign-ins by it. The vault (`LimaVault`) is a container too, and every
feature below treats it like one.

| Module | What it does |
| --- | --- |
| `LimaContainers.sys.mjs` | The folder ↔ identity map (`lima.containers`), New Container, moving tabs in (reopened, with Undo; a page with typed text asks first), Open in Container, Clear and Delete. |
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
like any coloured folder, the container mark at its end); a container tab
outside its folder keeps a 2 px strip instead. Subfolders inside a container
inherit its colour. `containers.css` reads `--lima-container` from the same
palette for the account chip, the learned chip and the toolbar tint.

## Routing

An `http-on-modify-request` observer looks at top-level document loads only.
When a site rule (`lima.containers.rules`: site, subdomains or path; the most
specific wins) names another container than the tab's, the channel is
cancelled before it reaches the network and the address opens in the rule's
container (`LimaContainers.openURL`, in its folder; in Mini Lima, a tab in
that window). A tab that only existed for the load (no history, blank)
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
- Never included: cookies, site data, passwords or their tags, open tabs,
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
