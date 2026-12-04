# Focus: Lima never takes you away from another app

Lima comes forward only when you ask for it: you click Lima, press a Lima shortcut, or open a link from another app. Anything Lima shows while you're elsewhere waits until you come back. `browser/tests/keyboard_focus.py` checks the browser half in a packaged build.

## How it's enforced

| Layer | What could raise Lima | What Lima does |
|---|---|---|
| Gecko chrome | `win.focus()` from any chrome script (Lima's modules, Firefox's and Zen's). On macOS, `nsCocoaWindow::SetFocus` calls `-activateIgnoringOtherApps:` when the app isn't active. | `LimaFocusGuard` wraps `focus` on every chrome window: browser windows, dialogs and prompts (`domwindowopened`). While another app is in front, the call waits and the window comes forward when you return (the window's `activate` event). `LimaFocusGuard.permit()` lets one through for 4 seconds after a Lima shortcut or a link sent from another app. |
| Gecko chrome | `win.getAttention()` (Dock bounce), used by Firefox's prompts and downloads | No-op on every chrome window. |
| Web content | `window.focus()` from a page | `dom.disable_window_flip` is locked on in `lima.cfg` (Firefox's default, now unchangeable). |
| Native runtime | `NSRunningApplication.activate()` | Only in `Runtime.bringLimaForward()`, called from `search.summon`, `clipboard.summon` and `extract.summon`. The shortcut helper calls these only when you press ⌘Space, ⌃⌘V or ⇧⌘2. |

## Every path checked

| Path | Before | Now |
|---|---|---|
| ⌘Space, ⌃⌘V, ⇧⌘2 (global shortcuts) | Activated Lima | Unchanged: you pressed a Lima shortcut. `LimaSearchPanel.summon` calls `permit()` before `win.focus()`. ⌃⌘V pressed while Lima is in front no longer re-activates it. |
| Links and `lima --new-tab` from other apps (`LimaCommandLine`, Mini Lima's `wrapLinkHandler`) | `win.focus()` | Unchanged: the command line handler calls `permit()` for links sent while Lima runs. At launch, macOS decides (a background launch such as `open -g` stays in the background). |
| MCP approval sheet (`LimaMCPApprovals`) | `Services.prompt.confirmEx` in the front window, at once, over whatever app you were using | **Removed** with the one switch (6.1.1): connected apps never put a sheet in front of you. |
| MCP and automation tab actions (`LimaMCPTools`, `LimaAutomations`) | Select a tab in a Lima window | Selecting a tab never activates the app. Unchanged. |
| `LimaTabs.openOrFocus` from Mini Lima | `win.focus()` on the main window | Goes through the guard. |
| Updates (`LimaUpdates`, `apply-update`) | The update card shows in the sidebar; restart only when you click Restart to Update | Unchanged. The relaunch after an install you started uses `open -a`. An install at quit (`--no-relaunch`) never reopens Lima. |
| Toasts, tips, downloads finishing, What's New | Sidebar cards and panels; no focus calls | Unchanged. `browser.download.alwaysOpenPanel` stays off. |
| Firefox prompts, `alert()`, permission prompts, download dialogs | Could call `win.focus()` or `getAttention()` | Go through the guard. |
| `system.openApp` (Search → an app) | Any origin could open (and bring forward) an app | Only Lima's own windows (`origin == .browser`). |
| `media.control` with `open` (Spotify, Music) | Any origin | Only Lima's own windows. |
| `system.activatePrevious`, `clipboard.paste` | Bring back the app you came from | Unchanged: you closed Mini Lima or chose a clipboard item. |
| `system.openSettings` | Opens System Settings | Unchanged: only from a button you clicked. |
| Native runtime and shortcut helper | Background-only (`LSUIElement`, accessory policy) | Unchanged: no Dock icon and no windows. |

## What can't be tested here

Headless test runs can't switch apps, so `keyboard_focus.py` stands in for macOS with `LimaFocusGuard.testActive`. Whether macOS honours `NSRunningApplication.activate()` from the runtime for a shortcut (cooperative activation on macOS 14 and later) needs a signed build on a real Mac.
