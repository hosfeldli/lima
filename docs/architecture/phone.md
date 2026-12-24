# Lima for iPhone

The companion app in `phone/`. Liam chose its behaviour and look in the "Lima for iPhone" chooser (Dec 24, 2026). This file records those choices and how the app works.

## What it is

- **Search and browse** (opens first). One box searches the web and your own things together: your notes, recipes, pages open on your Macs and YouTube. Google gives the web results, as on the Mac. Ranking uses Lima's own `search-ranking`, with Teach Search on a miss.
- **Ad blocking** uses Lima's ads-and-trackers lists, compiled to WebKit content rules (`WKContentRuleList`).
- **Recipes** on any page are found by Lima's own `recipe-detect`. A Recipe button opens Lima's recipe view and saves to the Cookbook.
- **YouTube** is youtube.com itself, "bottled", opening on YouTube's home. Shorts and ads are always taken out; that isn't a setting. It adds Picture in Picture, playing with the screen off, and sponsor skipping from the SponsorBlock community list. YouTube's own feed and player are not rebuilt.
- **Notebook**: the list of notes, a Home Screen widget and the Share button. Locked notes open with Face ID.
- **Cookbook**: cooking mode keeps the screen on and shows one step at a time, large. It also has timers from the recipe's times, scaling and a shopping list.
- **Pages from your Macs**: pages in linked containers follow the Mac live, and the first tap takes one over.
- **Look**: graphite accent, San Francisco, roomy spacing, round corners, the graphite icon, and light or dark following the phone. There is a tab bar for Search, YouTube, Notebook, Cookbook and Pages.
- **Distribution**: iPhone only, a native SwiftUI app, installed on Liam's own phone through TestFlight. App Review usually rejects apps built around another company's site, so the bottled YouTube is not meant for the App Store.

## Lima's own code, not a copy

The Mac's browser-independent modules are plain JavaScript in `browser/overlay/lima/ui/`. `phone/scripts/shared_js.sh` copies them unchanged into the app at build time, with every module they import. It stops the build if one of them needs Firefox (ChromeUtils, Services, IOUtils). The roots are listed in `phone/scripts/shared_js.py`:

- `recipe-detect`, `recipe`, `cookbook`
- `note-format`, `note-crdt`
- `search-ranking`, `search-teach`

The phone runs them in WebKit: in each page, for recipe detection, and in the app, for the Cookbook, notes and ranking. A fix on the Mac is then a fix on the phone, and `node --test browser/tests/*.test.mjs` covers both. On Dec 24 these modules loaded unchanged in JavaScriptCore (`jsc -m`) and found a recipe in a sample JSON-LD page.

## Sync: the phone is a container on your Mac

Sync between devices is limited to the Notebook, the Cookbook and live pages in linked containers (`docs/architecture/sync.md`). The phone adds no new kind of sync:

- It pairs with a code like a Mac and uses the same sealed relay. There is no account and no new server.
- Its browsing is a linked container. Your Macs show a new **iPhone** container: its tabs, live, with Take Over. If the phone chooses not to sync browsing, it never links a container.
- Notes and recipes use the Notebook and Cookbook sync the Macs already use. Locked notes travel sealed and open only after Face ID.

## Building

- `make phone` builds for the simulator.
- `make phone-run` builds, opens the Simulator app on screen and launches Lima.
- The project uses Xcode's folder-synchronized groups: a file added under `phone/LimaPhone/` is part of the app with no project edit. Bundle id `dev.lima.phone`, team `575W282638`.
