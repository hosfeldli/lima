# Browser overrides

Zen is the baseline. Lima runs on Zen, so Zen's behaviour applies unless a Lima override below says otherwise. That includes Zen's sidebar, Glance, split view, compact mode, new-tab and address-bar flows, and Zen's key bindings. Each override answers one question: does it diverge from Zen, and if so, why is Lima's way better? An override that breaks Zen behaviour without a reason was removed. Every kept override has a one-line `// Override:` comment at its source.

`browser/tests/browser_parity.py` verifies the result in the packaged browser on every Zen bump and release. It sends each standard shortcut as a trusted key event and checks that the shortcut reaches Zen's command. The test also checks the menu bar, the ⌘L, Esc, Return, ⌥Return and ⌘T flows, and context-menu ordering.

## Shortcuts

| Shortcut | Zen | Lima | Decision |
|---|---|---|---|
| ⌘N, ⇧⌘P, ⌘T, ⌘W, ⇧⌘T, ⌘1–⌘9, ⌃Tab, ⌘L, ⌘R, ⇧⌘R, ⌘., ⌘[ ⌘], ⌘+ ⌘− ⌘0, ⌘F, ⌘G, ⇧⌘G, ⌘E, ⌘Y, ⌘D, ⌘P, ⇧⌘S, ⇧⌘H | Firefox commands | Unchanged | Kept as Zen has them. The parity test checks each one. |
| ⌘S | Compact mode | Unchanged | Kept as Zen has it. Save Page As stays on Zen's ⌥⇧⌘S. |
| Esc while loading | Does not stop loading (Zen removes it from Stop) | Unchanged in main windows | Kept as Zen has it. ⌘. stops loading. Mini Lima (opt-in) adds Esc back so it can close its window. |
| Esc with a Glance open (`LimaGlanceLinks`) | Closes the Glance only while its page has focus | — | **Added** while focus is in the sidebar or toolbar (not a text field or an open menu): Esc runs Zen's own `cmd_zenGlanceClose`. Inside the page Zen's handler is unchanged. Zen's ⌘O still keeps a Glance as a tab, and its three buttons are now named with their keys. `browsing_extras.py` checks it. |
| ⇧⌘C, ⌥⌘G/V/H/U, ⌘O, ⇧⌘D and other Zen keys | Zen commands | Unchanged | Kept as Zen has them. |
| ⇧⌘H | History sidebar | Lima opened Browsing Rewind | **Removed.** Browsing Rewind moved into the History menu without a shortcut. |
| ⌥⇧⌘N | Not assigned | Quick Note | **Moved** to ⌥⌘N. |
| ⌘K | Firefox web-search focus | Lima commands, via a capture keydown listener that pages never saw | **Kept** as a `<key>` (`lima-key-commands`) so a page that uses ⌘K, such as Slack or GitHub, gets it first, as with any browser shortcut. It opens Lima Search, the same panel as ⌘T (one surface, decided 2026-12-04), and closes it when pressed again. Firefox's search focus stays on ⌥⌘F. |
| ⌥⌘N | Zen little window | Mini Lima shortcut | **Changed** to Quick Note (`lima-key-quick-note`), as the brief requires. Zen's little-window key and Mini Lima's default shortcut are cleared. Mini Lima has no shortcut until you record one in Settings. |
| ⌥⌘S | Zen compact-mode sidebar peek | Not assigned | **Added** Save to Notebook (`lima-key-save-notebook`), as the brief requires. Zen's key is cleared, and its command remains available. |
| ⌃⌘H | Not assigned | Censor Mode | **Added** (`lima-key-censor`): turns Censor Mode on and off. No Zen or Firefox binding uses it; macOS's Hide stays on ⌘H. Censor Mode is also in ⌘K and the sidebar's ⋯ menu. |
| ⌘V with nothing to type into (`LimaPasteTab`) | Edit → Paste, which does nothing there | — | **Added.** When focus is on the sidebar or an empty new tab (nowhere to type), ⌘V opens what you copied: a link in a new tab (or in the empty tab), other text as a search. Anywhere you can type, ⌘V pastes as always; ⇧⌘V is untouched. Also in ⌘K and the sidebar's right-click menu as Paste and Go in New Tab. |
| ⌘Space | Not assigned (macOS Spotlight) | Not assigned | **Added** as a global shortcut (Settings → Shortcuts, default ⌘Space, or ⌥Space, ⌃Space, ⌥⌘Space or off): in any app, it opens Lima Search in the front Lima window. macOS keeps ⌘Space for Spotlight until you change Spotlight's shortcut; Settings says so and offers ⌥Space. Inside the window, `lima-key-new-tab` still runs ⌘T's command when the global shortcut is off. |
| ⌘Z, ⌘⇧Z with nothing you type in focused (a key listener in `LimaUndoHistory`, after the page's) | Firefox's Undo, disabled without a focused text field, so the key does nothing | — | **Added** (the user asked: "⌘Z after closing a tab should reopen it"): with focus in the sidebar, the toolbar or a page with nothing typeable focused, ⌘Z undoes the newest Lima or browser action (a closed tab, back in its folder or group with its history; Clear All and Cleanup, as their toast's Undo; a move; a closed window) and says so in a toast; ⌘⇧Z closes a reopened tab or window again. The same stack is Lima Search's undo history. A focused field, the address field, Lima Search, the Notebook's editor or any editable element or frame in a page keeps its own undo: the page is asked through the `LimaPastePlain` actor (unknown counts as editable), and a page that handles ⌘Z itself never lets it reach the browser. ⇧⌘T is unchanged. `undo_shortcut.py` checks it. |
| ⇧⌘V | Not assigned | Not assigned (clipboard history's global shortcut took it while history was on) | **Added** Paste as Plain Text (`lima-key-paste-plain`, `LimaPastePlain`): the clipboard without formatting, Markdown or invisible characters, into the focused field of any page or Lima's own fields. A `<key>`, so a page with its own ⇧⌘V (Google Docs) keeps it. |
| ⌥⌘V | Zen's vertical split | Clipboard history's global shortcut (6.0) | **Given back** to Zen. Clipboard history moved to ⌃⌘V, so ⌥⌘V is Zen's split view in Lima and does nothing in other apps. |
| ⌃⌘V | Not assigned (no Zen, Firefox or macOS binding) | — | **Added** Clipboard History, everywhere: the shortcut helper registers it in every app while clipboard history is on, and `lima-key-clipboard` opens it in Lima when the helper isn't running (history off: the view says how to turn it on). `keyboard_focus.py` checks no other browser key uses it. |
| ⌃⌥D | Not assigned | Dictation | **Removed** with dictation in Lima 6. The key is Zen's again (unassigned). |
| Shortcuts changed in about:keyboard | — | — | Lima never overrides a shortcut you changed. LimaShortcuts skips any key that CustomKeys reports as customized. |

## Links, address field and new tabs

| Area | Zen | Lima before | Decision |
|---|---|---|---|
| Links from other apps (`LimaMini` wraps `browserDOMWindow.openURI`) | Space routing can open the link in its little window or in a routed space | Always opened Mini Lima | **Opt-in.** `lima.mini.externalLinks` now defaults to false. The setting is in Settings → Browsing → Links from other apps. Profiles that never changed it have no user value, so they get the new default. When the setting is off, the link opens as an ordinary tab in the last-used window. |
| Zen space routing (`disableSpaceRouting`) | Routes URLs to spaces | Always "most-recent-space" | **Kept.** Lima hides Spaces, so a rule could send a tab to a space you can't see. |
| ⌘L (`openLocation` wrapper) | Zen's address field | Lima Search when `lima.search.replaceAddressBar` was on (off by default) | **Changed** (decided 2026-12-04: one surface for ⌘T, ⌘K, ⌘L and ⌘Space): ⌘L, and a click on the address itself, open Lima Search with the page's address selected; Return opens what you choose in this tab, ⌥Return in a new tab. The buttons in the address field (site controls, translation, reader view) keep their clicks, and Firefox focusing the field on its own is left alone. Settings → Browsing → Advanced → "Use Zen's address field for ⌘T and ⌘L" (`lima.search.zenAddressBar`, off) restores Zen's flow. The parity test checks both. |
| ⌘T (`gZenUIManager.handleNewTab` wrapper) | Zen's new-tab address flow | Lima Search when `lima.search.replaceNewTab` was on (off by default) | **Changed** (same decision): ⌘T, Zen's New Tab row and Zen's startup empty tab open Lima Search; a page you choose opens in one new tab, and no tab opens until you choose. The same Advanced setting restores Zen's flow. The parity test checks both. |
| Address-field results (`LimaUrlbar` provider) | Firefox results | Adds notes and tools | Kept. The provider adds results and never changes navigation or typed text. |
| Switch to Tab first (`LimaSwitchToTab` heuristic provider in `LimaUrlbar`) | Zen lists open tabs as "Switch to Tab" rows below the address or search, so Return opens a duplicate | — | **Added.** When what you type is an open tab's address, its site ("git" → github.com, at least three letters) or the start of its title (at least four), that tab is the first result and Return switches to it. ⌥Return (Firefox's action override) still opens a new tab. Off with `browser.urlbar.suggest.openpage` or `lima.search.switchToTab`. Lima Search does the same. `search_automations.py` checks both. |
| Website shortcuts (`LimaSiteShortcut` heuristic provider in `LimaUrlbar`) | Keyword bookmarks need a bookmark each; search aliases are for engines | — | **Added.** A word you saved (Settings → Browsing, or ⌘K **Add Website Shortcut…**) typed on its own is the first result: Return opens its site, or switches to a tab already on it. Nothing is saved by default, so the address field is unchanged until you add one. Lima Search does the same. `browsing_extras.py` checks it. |
| Zen's ⇧⌘C copy (`copyCurrentURLToClipboard`) | Copies with a toast | Copies with a card | Kept. The copy is the same. The card adds Markdown and Share. |

## Tabs and memory

| Area | Zen | Lima before | Decision |
|---|---|---|---|
| Idle tab unloading (`LimaMemory`) | Firefox unloads tabs under memory pressure | Lima unloaded tabs idle for 30 minutes | **Off by default.** `lima.tabs.unloadAfterMinutes` now defaults to 0. A timer you set explicitly is kept. |
| Process count, back-forward cache and prelaunch (`lima.cfg`) | Zen and Firefox defaults | 1 process per site, 4 cached pages, 1 spare process | **Removed.** Zen and Firefox defaults apply again. One process per site let one crash take down every tab from that site, including a call. |
| `discardBrowser` / `explicitUnloadTabs` wrappers (`LimaCallProtection`) | Unloads any tab | Skips tabs with a live or recent call | Kept. The brief makes calls priority 1. |
| Sidebar and Spaces (`hideSpaceControls`, `flattenSidebar`) | Spaces | One sidebar | Kept. Lima's sidebar model is maintained in the sidebar stream. |

## Menus

| Menu | Zen | Lima before | Decision |
|---|---|---|---|
| Page context menu | Firefox items | 8 Lima items added at the end | **Three at most, at the bottom.** Save to Notebook saves the image, PDF, selection or page you clicked. Save Readable Article appears on article pages. Append to Note… is also available. Save Selection as Code was dropped. Teach Lima and Import Recipe are available from ⌘K. |
| Tab context menu | Zen's order | Firefox's and Zen's items moved into a More submenu, with Lima's items on top | **Zen's order restored.** Lima's items are at the bottom: Copy Link, Save to Notebook, and either Group Tabs or Delete Selected. Snooze is back as a real snooze (`LimaSnooze`): the tab closes and returns, in the background, at the time you chose, which Unload Tab can't do. It sits next to Unload Tab. New Note was dropped from this menu and remains in the sidebar menu, the ＋ menu and ⌥⌘N. |
| Folder menu, Zen ＋ menu | Zen items | Lima items first | Kept. These are Zen-only menus. Folder actions are maintained in the sidebar stream. |
| Sidebar empty area | Zen's toolbar and space menus | Lima's short sidebar menu | Kept. Zen's menus there are about Spaces and toolbar customizing, which Lima hides. The menu also opens on Zen's New Tab row and offers Paste and Go in New Tab. |
| History menu | Firefox | Browsing Rewind first, with ⇧⌘H | **Moved** after Recently Closed Windows, with no shortcut. |
| Menu bar | File, Edit, View, History, Bookmarks, Tools, Window, Help (and Zen's Spaces) | Spaces hidden | Kept. The parity test checks the seven standard menus. |

## Pages and other surfaces

| Area | Zen | Lima | Decision |
|---|---|---|---|
| Site controls (`#zen-site-data-icon-button`) | Zen's site panel: security, permissions, add-ons | Hidden at zero width | **Restored.** It is the only way to the site panel (camera, microphone and the other permissions). Lima adds one line to it when search-page cleanup hid something (`LimaSiteInfo`). |
| Toolbar colour (`LimaWebSurface`) | Zen's toolbar colour | The page's top pixels stretched behind the toolbar | **Replaced** by a solid tint from the page's theme-color or top edge, with WCAG AA ink. Appearance → Advanced turns it off. |
| Pop-ups and new-window links (`shouldOpenTabInGlance` wrapper in `LimaGlanceLinks`) | Glance only for an Essential's links to other sites; sized pop-ups open windows; pop-ups without a click are blocked | — | **Changed** (`lima.glance.popups`, on; Browsing → Advanced): every tab a page opens for itself in the foreground (window.open, target=_blank, sized sign-in pop-ups) opens in Glance over the page, and Firefox's defaults follow (`browser.link.open_newwindow.restriction` 0, `dom.disable_open_during_load` false). The Glance is a real tab, so window.opener, postMessage and window.close() work. A tab a page opened never stays an Essential. ⌘-click and middle-click still open background tabs. `glance_popups.py` checks it. |
| ⌥-click on links (`LimaGlanceLinks`) | Opens the link in a split view | Unchanged | **Opt-in** (Browsing → Advanced, off): on search results and pages of links, ⌥-click previews in Glance instead. Zen's ⇧-click Glance and every other ⌥-click are unchanged. |
| macOS media refusal (`WebRTCParent.denyRequestNoPermission` wrapper in `LimaCallProtection`) | Refuses the page without a word | Same | **Added** a bar on the tab: "macOS is blocking Lima's camera." with Open System Settings, then Try Again once access is granted. Gecko's refusal itself is unchanged. |
| Downloads (`LimaDownloads`, `lima.cfg`) | Zen's download animation and Firefox's panel | Sidebar rail panel, auto-open panel off | Kept. The panel has progress, open, reveal, retry and clear. The `about:downloads` page and ⌘J (Library) still work. |
| Search suggestions (`lima.cfg`) | Off | On (Firefox's default) | Kept. It's a default, not a behaviour change, and it can be turned off in Settings → Search. |
| Mini Lima window keys | n/a | ⌘L edits its address, ⌘T opens a tab in it, ⌘O and ⇧⌘O hand it to a main window, ⇧⌘P pinned it | Mini Lima is opt-in. The keys keep their usual meaning inside its own window. **⇧⌘P was removed** because it belongs to Private Window; the pin button remains. |
| Emoji picker (double-tap ⌘), web surface (passive scroll listener) | n/a | Listeners that never block a key | Kept. Neither changes any key. |
