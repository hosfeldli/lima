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

## Building

- `make phone` builds for the simulator.
- `make phone-run` builds, opens the Simulator app on screen and launches Lima.
- `make phone-test` runs the Swift Testing tests (stores, the module bridge, recipe scaling, journals, sealing, ranking) and the UI flows (a real recipe page through to cooking mode; a note locked and opened with Face ID; Search), then the recipe bundle check. The UI flows need the network; for Face ID run `phone/scripts/sim_face_id.sh '<device>'` beside them. `TEST_RUNNER_LIMA_SHOTS=<folder>` saves each step's screenshot. Xcode 27 calls the Simulator app DeviceHub.
- The project uses Xcode's folder-synchronized groups: a file added under `phone/LimaPhone/` is part of the app with no project edit. Bundle id `dev.lima.phone`, team `575W282638`.
