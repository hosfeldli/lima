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

## The module host

`phone/LimaPhone/Engine/ModuleHost.swift` runs the shared modules for the app. One hidden `WKWebView`, started the first time something needs it, loads `lima-module://lima/host.html`. `ModuleScheme` serves that page, the phone's glue modules (`Engine/JS/phone-*.js`, copied flat into the bundle) and the LimaShared folder under `shared/`, so the modules load as real ES modules and their `import`s resolve to each other with no rewriting. Swift calls `ModuleHost.shared.call(module, function, [JSON])`; the arguments go in as JSON text, the function may be async, and its result comes back as `JSON`. A missing function or a thrown error is a Swift error; if WebKit ends the page's process, the next call starts it again.

The glue modules only compose Lima's modules: `phone-cookbook.js` (cookbook, recipe, recipe-tips, as `cookbook.js` uses them), `phone-notes.js` (note-format and note-crdt, as `LimaNotebookSync` uses them) and `phone-search.js` (search-ranking, search-teach, cookbook search). `note-crdt` needs the vendored `ui/vendor/prosemirror.js` (ProseMirror with Yjs and y-prosemirror), which `shared_js.py` copies unchanged and `phone-notes.js` loads the first time a note's history is needed.

Pages get recipe-detect differently: injected scripts are classic scripts, so `phone/scripts/recipe_bundle.py` wraps recipe-detect and its imports (recipe, markdown-link, recipe-typical-times) in one classic script at build time. Each module's text is unchanged inside its wrapper; only `import`/`export` lines are translated, and any other form stops the build. `node phone/scripts/recipe_bundle_check.mjs` checks that the bundle finds byte-for-byte the same recipes as the module on every fixture. It runs in Lima's own `WKContentWorld`, so pages can't see or change it, and posts what it finds to `RecipePageFeature`, which shows the lime Recipe button over the web view (and posts `.limaPageRecipe` for the browser).

## Records on the phone

Everything is under Application Support/Lima, one JSON file per record, written atomically with `NSFileProtectionComplete`.

- **Cookbook** (`Cookbook/recipes/<id>.json`): the Mac's Cookbook record unchanged, `{ id, title, chapter, drawing, note, photo, recipe, state: { servings, system, checked, done, order }, savedAt, updatedAt, cookedAt, fromNote }`, made by `cookbook.sys.mjs` `recordFromRecipe`. `put` follows `Cookbook.swift`: a valid id, a title, `savedAt` kept and `updatedAt` set. Fields the phone doesn't know are kept. The shopping list is `Cookbook/shopping.json`, `{ recipes: [id], checked: [line] }`, its lines made by `recipe.sys.mjs` `shoppingList`.
- **Notebook** (`Notebook/notes/<id>.json`): the Mac's `Note` (NoteModel.swift) field for field, times in milliseconds. `Notebook/crdt/<id>.json` is the note's journal, `{ updates, pending, revision, pushed }` as `notes.crdt.*` keeps it: each save runs `note-crdt` `adoptStored` with the Mac's seed (`<id>\0<markdown>`), so a note seeded here and on a Mac is one history, and every later save is one Yjs update; past 200 updates the journal compacts to one state. The phone's editor saves whole text, so `pending` stays empty.
- **Search lessons** (`Search/lessons.json`): the lessons `search-teach` `lessonFor` makes, with an id and time. Learned on this phone only.

## Locked notes

Sealed exactly as the Mac's `SecureNotes.swift` seals them: the Markdown with AES-GCM under its own key, authenticated with `lima/note/<id>` (`sealed`), and that key wrapped with an ephemeral P-256 agreement, HKDF-SHA256 (`lima-secure-note-v1`) and AES-GCM (`wrappedKey`, `{ ephemeral, box }`). `markdown` is empty and the title stays readable. Locked notes keep no journal.

The wrapping key is a Secure Enclave P-256 key made with `[.privateKeyUsage, .userPresence]`, so it unwraps only after Face ID or the passcode (`LAContext` `.deviceOwnerAuthentication`, then passed to the enclave as its authentication context). Its opaque handle is the file `Notebook/lock-key` with complete protection; no Keychain item is made. Where there's no Secure Enclave (the Simulator) the key is a software P-256 key in that same protected file, and opening still asks for Face ID or the passcode first. Locking never asks (it needs only the public key); opening always does, and the text leaves memory when you leave the note or Lima goes to the background.

## Sync: the phone is a container on your Mac

Sync between devices is limited to the Notebook, the Cookbook and live pages in linked containers (`docs/architecture/sync.md`). The phone adds no new kind of sync:

- It pairs with a code like a Mac and uses the same sealed relay. There is no account and no new server.
- Its browsing is a linked container. Your Macs show a new **iPhone** container: its tabs, live, with Take Over. If the phone chooses not to sync browsing, it never links a container.
- Notes and recipes use the Notebook and Cookbook sync the Macs already use. Locked notes travel sealed and open only after Face ID.

### The iPhone container

`Sync/PhoneTabs.swift` makes Search and browse's pages (`Browser.shared`) a linked container on each Mac, with exactly the formats Macs use between themselves (`sync.md`):

- **The tree**: a `containerTabs` record (`{ k, i, v: { items, removed }, t, d, l: true }`, sealed with `RecordSync.key`, framed and appended as RecordSync does) on the phone's own channel `c:␂phone␁<the phone's relay handle>` (`sync-kinds` `phoneChannel`). The items are `sync-kinds` `treeItems` of the phone's http(s) pages in order (each in the folder the synced tree has it in: the phone shows no folders and keeps them for the Macs), run in the module host (`Engine/JS/phone-tabs.js`). It goes in the phone's own log on the relay's `records` channel, under the handle for `<device>.tabs`, so it never shares a log with other records the phone sends. The phone reads the Macs' logs for its channel only, merges as RecordSync merges (last writer wins, lists merge, `removed` kept to 500), and applies the result with `planTree`: a page a Mac added opens unloaded at the end, one a Mac removed closes (the page in front while Search is on screen stays, and stops syncing), and the synced pages take the tree's order.
- **Which page is in front**: the phone's `tabs` state, `{ name: "iPhone", tabs: presenceTabs(...), at, active, phone: true }` (6 hours; `selected` only while Search is on screen with Lima in front; 1.5 s debounce, 60 ms for a new page in front), and the Macs' `tabs` states, read with `inUseElsewhere`, mark the phone's pages a Mac holds.
- **Live view and Take Over**: `Browse/LivePages.swift` injects `live-page.js` (`phone/scripts/live_page.js` with `tab-elsewhere.sys.mjs`, bundled by `recipe_bundle.py`) into every page and frame in its own content world: the phone's copy of `LimaViewOnlyChild` (view only with the first-tap takeover, scroll and fields reported every 50 ms, `liveFieldAllowed` unchanged). While a Mac views the page the phone holds, the phone puts the `view` state (at most every 300 ms). A page a Mac holds is view only here, shows a bar (`viewOnlyWords`), follows the Mac's `view` state, and the first tap (or the bar's button) sends `takeover-request`. The phone answers a Mac's request with `answerTakeOver` (`{ item: { url, title, scroll }, live }`), then stops claiming the page.
- **On the Mac** (`LimaPhoneTabs.sys.mjs`): the first time a paired phone is heard (a `tabs` state with `phone: true`, or a record on a phone channel), Lima makes a container named iPhone with the `phone` icon in the most recent main window (`LimaContainers.create`) and links it: `lima.sync.containers` `{ mode: "phone", channel, phone }`, `lima.sync.phones` `{ <handle>: { id } }`. You can rename it. Deleting it marks the phone `{ off: true }`, so it isn't made again (Undo brings it back). A tombstone for the phone's channel (the switch off, or Turn Off) closes the container's tabs (not one in a call), forgets the container and says so. The Sync Map draws it as a container that follows the iPhone; it links to nothing else. Its live pages are LimaTabHandoff's, unchanged.

Never sent: the bottled YouTube (not its address, its player or what you watch), pages that aren't http or https, and anything while "Show iPhone tabs on your Mac" is off. That switch is on the Sync screen once paired (on by default); off, the phone clears its `tabs` and `view` states and writes a tombstone, and the Macs take the container away. Turn Off does the same first.

The honest limit: iOS doesn't keep Lima listening while it's closed, so a page a Mac opens in the iPhone container opens on the phone the next time Lima is open there.

## Pairing with your Macs

The phone pairs by the same code as a Mac: the one under "Code for your other Macs" in Lima's Sync window, 26 letters and numbers in groups of five, read forgivingly (case, dashes, O for 0, I and L for 1). Pages has a gear for Settings, and Settings has Sync; Pages' Pair with Your Mac goes straight there (pushed in Pages' navigation, not a sheet). `PhoneSync` (`Sync/PhoneSync.swift`) derives the relay's credentials from the code and checks them against the relay: the group's pairing record must exist and open with the code's pairing key, as a Mac joining checks it. A code with no pairing, or one that doesn't open it, says "That code doesn't open any of your Macs' sync"; no network says so too. Nothing is paired until the check passes.

The code and a random device id (`iphone-…`) are kept in `Sync/pairing.json` under Application Support/Lima with complete file protection. No Keychain item, no iCloud. The phone's handle on the relay comes from that id, as a Mac's does, and its name in the states it puts is "iPhone". Turn Off forgets the code, takes the phone's timers state off the relay (an empty state, not the relay's forget, which could end the group) and picks a new device id for next time.

A DEBUG build takes another relay from `LIMA_RELAY_URL` or the `-LimaRelayURL` launch argument, as the Mac's tests do; a release build always uses Lima's.

### The relay core: `LimaRelay`

`native/Package.swift` has a `LimaRelay` library target (Foundation, CryptoKit and LimaProtocol only, macOS 14 and iOS 18) with what every device shares: `RelayCode` (normalizing and formatting a code), `RelayCredentials` (HKDF-SHA256 with "Lima Relay v1": group, token, pairing key, live key, channel ids, device handles, the bearer), `RelayPairing`, the `RelayTransport` protocol with `HTTPRelayTransport` and `MemoryRelay`, and `RelayLive` (ChaChaPoly with the live key, and checking a pairing record). It moved out of `LimaRuntime/SyncRelay.swift`, which `@_exported import`s it, so the Mac's code reads as before; `SyncRelay.sealLive`/`openLive` call `RelayLive`, and `NotebookSync.normalize`/`format` call `RelayCode`. The `SyncRelay` actor (the push connection, `NWPathMonitor`) stays on the Mac. The phone project references `../native` as a local package and links the `LimaRelay` product. A fixed code's derived values are checked by `native/Tests/LimaRelayTests`, `phone/LimaPhoneTests/SyncTests.swift` and `phone/scripts/relay_crypto.py` (a plain-Python copy, ChaCha20-Poly1305 per RFC 8439, for the end-to-end check), so all three agree.

## Recipe timers

Cookbook recipes' timers sync between the phone and the Macs through the relay's "timers" channel: one sealed state per device, `{ v: 1, name, at, timers, runs }`, put with a 24-hour lifetime. The merge is Lima's own `timer-sync.sys.mjs`, run unchanged in the module host (`mergeTimers`, `timersState`); the phone doesn't reimplement it. A timer's id is `timerSyncId(recipe id, step, index)`, by the rule in `timer-sync.sys.mjs`: `step` is the step's own index in the record's steps (`step.index` from `phone-cookbook.js` `view`, never its place in Cook along's order), and `index` is the timer's place in that step's own times, unfiltered (`view` passes it with each timer, though it shows at most three and leaves out optional or "within" ones). A typical time is index 0; the Mac's "Add 5 min" on a step with no time is `EXTRA_INDEX` (99), which the phone shows in cooking mode's running row. The phone schedules notifications only for timers still running, so a timer that ran out before the phone heard of it doesn't ring (stricter than the Mac's `RING_GRACE_MS`).

`CookTimers` keeps the model: running, paused, done (a running timer whose `endsAt` has passed, on each device's own clock) and reset. Tap a step's timer to start it, tap again to pause or resume, tap a done one to put it away; hold it, or tap a timer in cooking mode's running row, for Add 5 Minutes and Reset. Every one of those stamps `rev` (milliseconds, always above the timer's last) and `by` (the phone's relay handle). A reset stays a day as a tombstone. A recipe found on a page and not saved keeps its timers on the phone only.

On every change the phone merges, saves the picture (`Sync/timers.json`) and, a moment later (changes close together go as one), puts the merged picture on the relay. It reads the other devices' states when Lima opens, when it comes back to the front, and when the relay's push connection says the timers channel changed; that connection runs only while Lima is in the foreground and stops in the background. After reading, it republishes only if the merged picture differs from what it last put, so two devices settle instead of answering each other. A timer started on a Mac shows on its step of the same recipe (the recipe must be in the phone's Cookbook under the same id), and in cooking mode's running row.

Each running timer, a Mac's included, has a time-sensitive local notification; a change replaces it and a pause or reset cancels it, and a reset takes away a banner already shown.

The honest limit: iOS doesn't keep Lima listening while it's closed, so a timer started on a Mac arrives the next time Lima is open on the phone. The Sync screen says so. Its notification is scheduled then. The phone's state stays on the relay a day, but the relay lets a device's state lapse about 90 seconds after its push connection ends; the Macs pass on what they heard, so the phone's changes outlive that.

## Building

- `make phone` builds for the simulator.
- `make phone-run` builds, opens the Simulator app on screen and launches Lima.
- `make phone-test` runs the Swift Testing tests (stores, the module bridge, recipe scaling, journals, sealing, ranking, pairing, timer sync and the iPhone container: `PhoneTabsTests`) and the UI flows (a real recipe page through to cooking mode; a note locked and opened with Face ID; Search), then the recipe bundle check and `phone/scripts/timer_sync_e2e.py`: a local `services/sync-relay/relay.py`, a "Mac" played by `relay_crypto.py` that pairs and puts a running timer, and `LimaPhoneUITests/TimerSyncFlowTests` pairing through the Sync screen (a wrong code first), seeing the Mac's timer on its step, pausing it and starting another; the script checks the phone's state comes back named "iPhone" with both changes, then starts a third timer that the test sees arrive live. Without the script's relay the UI test skips. The UI flows need the network; for Face ID run `phone/scripts/sim_face_id.sh '<device>'` beside them. `TEST_RUNNER_LIMA_SHOTS=<folder>` saves each step's screenshot. Xcode 27 calls the Simulator app DeviceHub.
- `make phone-tabs-test` runs `browser/tests/phone_tabs.py` against packaged Lima (`make browser` first): a local relay, Lima pairing there, and `LimaPhoneUITests/PhoneTabsFlowTests` in the Simulator. The phone opens a page and the Mac's iPhone container has it, a tab the Mac opens there reaches the phone, the Mac follows the phone's scrolling view only, the Mac's first click takes it over (the phone's bar says so), and the switch off takes the container away.
- The project uses Xcode's folder-synchronized groups: a file added under `phone/LimaPhone/` is part of the app with no project edit. Bundle id `dev.lima.phone`, team `575W282638`.
