# Roadmap review status

Each stream appends its own section: every item in the review sections it owns, marked **done** (built or fixed), **verified** (already good, with the test or measurement that shows it) or **needs a person** (built as far as possible; checking it needs a physical Mac or a person).

## Browser and navigation; sidebar and interface (round 4, sections 2 and 5)

### 2. Browser and navigation

| Item | Status | Notes |
| --- | --- | --- |
| Glance promotion and navigation | done | Esc closes a Glance from the sidebar or toolbar as well as the page; Zen's ⌘O keeps it as a tab; its three buttons are named with their keys (tooltips and VoiceOver); Open Glance as Tab and Close Glance in ⌘K. ⌘[ ⌘] work inside it (it's a real tab). `browsing_extras.py`. |
| Mini Lima positioning, resizing, always on top, multi-monitor | verified | Opens on the display under the pointer (native `system.pointerScreen`, including displays left of or above the main one), at the size you left it per display arrangement, clamped to the display; the pin button floats it above other apps. Placement moved to `ui/window-geometry.sys.mjs` with `window-geometry.test.mjs`. Fixed: its padlock (site security) called the removed `BrowserPageInfo`. Needs a person: dragging between two physical displays. |
| Distraction-free (compact mode) | verified | ⌘S toggles Zen's compact mode on and off (`browser_checks.py`); Reduce Motion stops Lima's motion in the sidebar it reveals. Smoothness of the hover reveal on a real trackpad needs a person. |
| Split views | verified | Zen's split view, its tab-menu items (Add Split View, Separate, Reverse) all run from the tab menu (`context_menus.py`); find works in the focused pane; splits survive a restart (`browser_checks.py`). |
| Synchronized scrolling in split view (Add) | done | Scroll Together, per split, from the tab menu or ⌘K; off by default; nothing listens to pages while no split uses it (`LimaSplitScroll`, `LimaScrollSync` actor). `browsing_extras.py` checks both directions and that turning it off stops it. |
| Site preferences from the address field | done | Zen's site panel shows permissions; Lima adds Reset Site Settings (with a count) to its ⋯ menu and ⌘K: permissions, zoom and search-page cleanup back to defaults, with Undo. `browsing_extras.py`. |
| Close peek | verified | `close_peek.py` (long-open or typed-in tab shows a picture and Undo; quick or bulk closes don't). |
| Quick website actions | verified | One place: Zen's site panel (share, screenshot, boost, bookmark, permissions, ⋯) plus Lima's single cleanup line and Reset Site Settings; page-level Lima actions stay three at most in the page menu. No duplicates added. |
| External links | verified | A link from another app opens as a tab in your window; Mini Lima only when you turn it on (`browser_checks.py` drives `browserDOMWindow.openURI` with `OPEN_EXTERNAL`). |
| New-tab experience | verified | ⌘T focuses the address field in ~25 ms headless (`browser_checks.py`, budget 1 s); `browser_parity.py` checks Zen's flow. |
| Picture-in-Picture | verified | Firefox's PiP is on and its video menu item present (`browser_checks.py`). Opening the floating window needs a person (headless has no window server). |
| Find everywhere | verified | Web page, PDF (pdf.js), Lima's own pages (Settings) and the focused pane of a split (`browser_checks.py`). The Notebook editor is a Lima page, so ⌘F works there too. |
| Session restoration | done | Folders, pinned tabs and split views come back after a restart (`browser_checks.py`). Zen opens on a new tab by default; Settings → General now offers "Open on the tab you were on" (Zen's `continue-where-left-off`, which Lima had hidden), also in ⌘K. |
| Downloads | verified | Panel shows progress and the ring, a stopped download offers Retry and finishes, a finished one offers Show in Finder (`browser_checks.py`). |
| Tab hover previews from cached thumbnails (Add) | done | Settings → Appearance → Tab Previews (off by default). An unloaded tab shows the picture Lima kept (in memory or Rewind's), never loading it; private windows show none. `browsing_extras.py` checks the picture and that the tab stays unloaded. The panel can't be screenshotted headless. |
| Website shortcuts (Add) | done | "gh" → github.com: type the word alone in the address field or Lima Search; switches to an open tab on that site. Settings → Browsing → Website shortcuts, or ⌘K Add Website Shortcut… (suggests the current site, with Undo). Nothing by default. `site-shortcuts.test.mjs`, `browsing_extras.py`. |
| Extension compatibility on packaged builds | done | `browser_checks.py` loads an unsigned add-on temporarily (content script and toolbar button work) and checks a permanent unsigned install is refused. `docs/architecture/extension-compatibility.md`. Needs a person: popular add-ons (uBlock Origin, password managers with native messaging) on a signed build with network. |
| Window functions Lima calls | done | Fixed two calls Firefox removed: Reopen Closed Tab (sidebar menu and ⌘K) and Mini Lima's padlock. `browser_checks.py` checks every `win.fn()` Lima uses exists. |

### 5. Sidebar and interface

| Item | Status | Notes |
| --- | --- | --- |
| Hierarchy | verified | Essentials, pinned and folders, Tabs header, temporary tabs, New Tab, utility bar, as in DESIGN.md; `browse_migration.py`, `folder_rules.py`. |
| Essentials (icons, rearranging, drag) | verified | Add to Essentials runs from the tab menu (`context_menus.py`); `tab_icons.py` checks icons in light and dark. Dragging needs a person (synthetic drags don't exercise macOS drag sessions). |
| Pinned vs temporary distinction | verified | Hairline and the quiet Tabs header separate them; the header takes no space when there are no temporary tabs (`sidebar_access.py`). |
| Utility bar | verified | Frequent utilities by default, customisable in Settings → Appearance → Sidebar shortcuts; every button has a VoiceOver name (`sidebar_access.py`). |
| Adaptive sidebar | verified | Width 200–360 px, compact mode, narrow-sidebar rules in sidebar-cleanup.css; no change needed. |
| Contextual controls hidden until hover | verified | Close buttons on hover or keyboard focus by default (Settings, three choices); Tabs-header buttons show a focus ring from the keyboard (`sidebar_access.py`). |
| Context menus | done | `context_menus.py` right-clicks a tab, a folder and the sidebar and chooses every item (18 + 17 + 7, submenus included); found and fixed Reopen Closed Tab. |
| Loading ring | verified | Waits 400 ms (no flash on fast loads), doesn't shift rows, full ink once progress arrives, doesn't turn under Reduce Motion (kept when the new Reduce Motion rule went in). |
| Call shelf | verified | `call_shelf.py`, `call_protection.py`. Real calls need a person (camera and microphone). |
| Accessibility | done | VoiceOver names from the accessibility tree, arrow keys through rows and folders, Return opens or closes a folder, focus rings (`sidebar_access.py`); muted text darkened to meet 4.5:1 on every light surface, contrast checked in light and dark (`css-tokens.test.mjs`). VoiceOver itself needs a person. |
| Reduce Motion | done | One rule stops travel, spins and scaling in Lima's chrome (fades stay); Zen's folder open/close/select/unload steps now end at once too. `reduced_motion.py` samples every animation through Clear All, Undo, Cleanup, a toast, Search, Downloads and a folder (none with Reduce Motion on; 40+ kinds with it off). |
| Empty states | verified | Empty sections take no space (`sidebar_access.py`); Downloads says "Files you download appear here." |
| Token consolidation | done | Hard-coded colours and redundant fallbacks removed from lima.css and sidebar-*.css; `css-tokens.test.mjs` allows only art, brand marks, masks, folder colours and system dialogs. |
| Dark-mode menu icons | needs a person | Menu icons use `context-stroke` with the menu's text colour; macOS draws context menus natively, which headless runs can't screenshot. Check the tab, folder and sidebar menus in dark mode on a Mac. |
| Animations on physical Macs | needs a person | Timing and smoothness on an M1 Air with ProMotion off and on. |
| Right side clear; Pip only in Welcome, About, What's New | verified | Nothing added on the right; tab previews and Glance buttons sit by the sidebar. |
