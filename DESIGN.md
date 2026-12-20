# Lima interface

## Lima 6 chrome language

The sidebar and Lima's chrome follow the Lima 6 brief ([lima-6-brief.md](docs/architecture/lima-6-brief.md)). Every value below is a token in [theme.css](browser/overlay/lima/ui/theme.css); chrome and pages reuse them rather than restating numbers. Lima builds on Zen's own rows, menus, Essentials, Glance, split view and compact mode, and restyles them with these tokens instead of replacing their behaviour.

| Element | Token | Value |
| --- | --- | --- |
| Neutral palette | `--lima-bg`, `--lima-sidebar`, `--lima-fg` … | White content, light-grey sidebar, graphite text; a charcoal set from the same names |
| Signature accent | `--lima-signal`, `--lima-signal-ink`, `--lima-signal-fill` | Muted lime, only while a Lima feature acts: the broom at work, a folder rule (its dot), the signal light (a new group's flash, a rule match, a snoozed tab's glow, a check), Undo, changes in Review Cleanup's After column |
| Rows and controls | `--lima-radius`, `--lima-radius-row` | 8 px |
| Sheets | `--lima-radius-sheet` | 12 px: toasts and the small forms in them, Review's comparison |
| Panels and popovers | `--lima-panel-radius` | 14 px: Lima Search, Downloads, the Welcome Tour's callouts |
| Separators | `--lima-hairline` | 1 px, no cards |
| Type | `--lima-font`, `--lima-text-label`, `--lima-text-section` | System font, 13 px labels, 11 px muted section labels |
| Sidebar | `--lima-row`, `--lima-sidebar-width/min/max` | 32 px tab rows; 248 px to start, 200–360 px |
| States | `--lima-state-hover/pressed/selected/disabled/destructive`, `--lima-focus-ring` | Defined once for rows, buttons and lists |
| Motion | `--lima-motion-open/move/return/gather`, `--lima-ease` | 140 / 180 / 200 / 220 ms ([LimaSidebarMotion](browser/overlay/lima/LimaSidebarMotion.sys.mjs)) |

The brief gives tab rows 6 px corners in one table and rows 8 px in another, and popovers 14 px in one and 12 px in another. Lima uses 8 px for every row so tabs, folders and buttons line up, 14 px for free-floating panels and popovers, and 12 px for sheets, which sit inside the sidebar or a page. Menus keep macOS's shape.

Icons are one 16 px line set in [icons.json](browser/overlay/lima/ui/icons.json), drawn with `context-stroke` so the chrome passes its ink in; there are no separate light and dark files. Lima's own family adds broom, sweep, gather, rule and lock. One family: a 24-unit grid with the drawing inside 3.5–20.5, a 1.7 stroke with round caps and joins, frames with 2.5 corners (1.5–2 on small parts), circles a little larger than squares so they look the same size; the "l." mark is never redrawn. Icons answer where they are ([polish.css](browser/overlay/lima/polish.css), [LimaIconMotion](browser/overlay/lima/LimaIconMotion.sys.mjs)): a folder's icon opens while a tab is held over it, the broom leans and the trash lifts its lid when pointed at or held over, a live folder wears the live folder icon, and a button takes the size and corners of the place it's in (28 px in the bottom bar, 26 px at the top of the sidebar, the toolbar's own button in the toolbar). A button dropped out over the page is removed with Undo (the ghost fades and wears a minus first); Lima's tools wait in More, where they can be dragged back out. A tool's menu or panel opens from where it sits: above it in the bottom bar, below it at the top of the sidebar or in the toolbar, kept to the nearer edge ([LimaCustomizeDrag](browser/overlay/lima/LimaCustomizeDrag.sys.mjs)). Dragging has three named motions in LimaSidebarMotion: lift (140 ms; a little larger with a shadow, the row left behind dims), slot (140 ms; the rows at the drop line part) and settle (200 ms).

Finishing details ([polish.css](browser/overlay/lima/polish.css), [LimaPolish](browser/overlay/lima/LimaPolish.sys.mjs)): favicons are sized by eye (each measured once and cached), rows fade into a scrolled edge, the selection glides between rows in 120 ms, × shows only on the pointed or selected row, folder depth reads by spacing with a guide on hover, long titles lose their middle and keep their useful end, counts use tabular numerals, dark windows use a hair less weight, hairlines are tinted by their surface, resting lime is desaturated, rows light 40 ms after the pointer arrives, presses give to 0.97, a loading row's spinner takes the favicon's spot and icons crossfade in 100 ms, the page's corners are concentric with the window's, shadows appear only where layers overlap, the toolbar tint eases over 150 ms, Lima Search grows from what opened it, empty lists show the "l." mark, and sidebar rows keep the arrow cursor.

Every Lima action reports in one toast ([LimaToast](browser/overlay/lima/LimaToast.sys.mjs)): a few words, a count, and Undo in the accent, at the foot of the sidebar, at most two at once. A toast closes as soon as you act on it, otherwise after 10 seconds; a thin lime line along its foot shows the time left and stops while you point at it (Scan Text's floating card works the same way). Clear All says "18 tabs cleared", adding "1 call kept" only when a tab in a live call stayed, and that tab shows a small lock for a moment. Motion has three named moves: gather (Cleanup and grouping), sweep (Clear All, the rows rise away as one block) and return (Undo). Under Reduce Motion nothing travels; rows that come and go crossfade.

The sidebar reads, top to bottom: window controls, search, the Shelf (Zen's Essentials, in rows you can start from any tile), pinned tabs and folders, the Tabs header (Tabs, the broom with its arrow, Clear All), temporary tabs and groups, Zen's New Tab row, and the utility bar. An empty section takes no space and shows no heading.

The Tabs header is 28 px tall with 8 px between controls. "Tabs" starts where the favicons do and Clear All ends where the close buttons do (14 px from the sidebar's right edge); the hairline above it is as wide as the tab rows. "Tabs", its count and Clear All share one weight: 11 px semibold in the muted ink. The count is a small muted pill with the number of temporary tabs, so Clear All's reach shows before you click. Cleanup is one 24 px rounded button: the broom (14 px, same ink) and the arrow, with a hairline between them; the broom cleans up and the arrow opens Review Cleanup, Group Tabs, Archive Inactive Tabs and Cleanup Settings. Hover darkens to full ink on the standard hover fill and nothing else changes. The broom tints lime while it works, and Clear All dims while it works.

### One signal light

Lime always means "Lima just did something". Every Lima action that lights something uses one of three strengths of one component, `signal(node, strength, options)` in [ui/signal.sys.mjs](browser/overlay/lima/ui/signal.sys.mjs) (pages import it from the bundle; chrome uses [LimaSignal](browser/overlay/lima/LimaSignal.sys.mjs), whose `flash`, `glow` and `check` take a tab, folder or group and light its row). The look is CSS in theme.css on the `lima-signal` attribute, so the sidebar and about:lima pages share it.

| Strength | Looks like | Lasts | Used for |
| --- | --- | --- | --- |
| `flash` | Two soft pulses of `--lima-signal-fill` behind the row, rising and fading | 900 ms, then gone | A new group from Cleanup or Group Tabs; a tab filed by a folder rule |
| `glow` | A steady `--lima-signal-fill` with a 1.5 px lime hairline | Until `until()` is true (checked on tab switches, focus and clicks), or `ms` (2 minutes by default) | Something waiting for you: a snoozed tab back until you look at it |
| `check` | A 12 px lime check at the row's end that fades | 1.4 s | Saved, learned, done |

`signal()` returns a function that ends the light early; lighting the same node again replaces the last signal and restarts it. Under Reduce Motion nothing pulses: a flash holds a still tint for 1.5 s and fades, a glow is still, a check appears and fades in place. Don't add another lime animation; pick a strength. The one exception is a rare delight: once in a hundred PIN unlocks (the lock screen, Censor Mode) the dots celebrate with lime confetti, a bouncing smile or a ripple ([ui/pin-entry.sys.mjs](browser/overlay/lima/ui/pin-entry.sys.mjs)), on a layer of their own that's gone within 600 ms, never delays the unlock and never plays under Reduce Motion.

Censor Mode blurs pages (18 px), the sidebar and the toolbar (7 px) under a light sidebar-grey veil, with one 320 px card in the middle of the window (the lock screen's card: panel radius, overlay shadow, an eye-off in the signal fill, the PIN's four dots) as the only thing that takes focus. Mini Lima wears the sidebar's material: its toolbar on the sidebar grey, 28-point icon buttons with the shared states, the address as a white 8 px field, Open in Lima as the graphite primary, Keep on Top lit with the signal light while it holds the window up, and its start page's box is Lima Search's field.

### Tab rows

Each tab row shows at most one 12 px state ([ui/tab-states.sys.mjs](browser/overlay/lima/ui/tab-states.sys.mjs)), the first that applies: in a call (a camera, microphone or screen badge in the call green), playing (Firefox's mute button at 12 px), loading (a small spinner in the favicon's spot, after 400 ms), back from snooze (a clock), unloaded (no badge; the row dims). No row carries an AI-looking mark: an app's reads are logged in Integrations activity and what learning noticed is in What Lima learned. Pointing at the row shows its close button in the badge's place. A coloured folder (nine colours, `--lima-folder-*` in theme.css) tints its row with 13% of its colour and draws its icon in the colour itself; a subfolder with no colour of its own inherits the nearest coloured parent's at 7% ([ui/folder-colors.sys.mjs](browser/overlay/lima/ui/folder-colors.sys.mjs)). With Folder colour strips on (Appearance → Advanced), its tabs also carry a thin edge in the folder's colour.

## Foundations

Every colour is a token in [theme.css](browser/overlay/lima/ui/theme.css): white content, a light-grey sidebar and graphite text, with a charcoal set of the same names (`[lima-theme="dark"]`) for windows, Lima's pages, Search and the Dock badge. Theme in Settings follows macOS by default. Chrome and pages reuse the tokens rather than restating numbers, so light and dark never drift apart.

The macOS app mark is a graphite squircle holding "l.": a white rounded bar (the sidebar) with, for its dot, a lime wheel at the bar's foot, on the macOS grid (an 824 px body in 1024) with a soft shadow. Packaging renders every size from the one drawing (Lima.icon carries the same shapes for macOS 26); about:lima pages use the mark in miniature as their favicon, unchanged in dark mode. The animated mark (`ui/marks/lima-mark-animated.svg`: the bar draws itself up, then the lime drops into the dot, bounces and rolls once, about 1.7 s, once) appears on Welcome, About Lima, What's New and the website's header; Reduce Motion shows it still. The Dock icon doesn't animate: Gecko draws only in the tile's top-right badge corner, away from the lime. [macOS app mark](browser/branding/lima-app-icon.svg)

## Layout rules

Lima is a browser first. Zen's layout is the baseline, and Lima adds only what the [Lima 6 brief](docs/architecture/lima-6-brief.md) asks for.

- **The right edge stays free of Lima.** No inspector, drawer, assistant or notes panel, activity strip or second rail. Web content keeps its full width and is never resized for Lima.
- **The left sidebar is the navigation:** Zen's sidebar, Essentials, pinned tabs, folders, Glance, split view and compact mode, with Lima's Tabs header (the broom and Clear All) and the utility bar.
- **The Notebook, Settings, Browsing Rewind and Today are ordinary tabs.** Each `about:lima` address is one page with one job; a strip above the page links the others.
- **Overlays are temporary and centred.** Lima Search (⌘T, ⌘K, ⌘L, ⌘Space) covers the page only while open and never changes its layout. The Welcome Tour's callouts point at real controls and dim the rest of the window slightly. Toasts, call controls, reminders and downloads float above the sidebar's dock and never shift the rows.
- **Lima never takes focus from another app.** Anything it shows while you're elsewhere waits until you come back, unless you pressed a Lima shortcut ([focus](docs/architecture/focus.md)).
- **Every operation is visible and recoverable.** A bulk or external change shows what it will do first; every reversible change has one Undo; a failure says what happened where the action started, with the draft kept and Retry where it applies.

## Navigation

- Lima Search is one surface ([universal search](docs/spec/universal-search.md)): ⌘T, ⌘K, ⌘L and ⌘Space (from any app, when you choose it) open the same panel with one ranked list of places, tabs, notes, commands and settings. ⌘L starts with the page's address selected and opens what you choose in this tab; the others open a new tab. One input, at most eight results in up to three groups, headings only when more than one shows. Row one is a command you named, the address to open, or the search with your engine. `>` narrows to commands and `@` to one place; neither is needed. Local results paint first; once you move the selection nothing new appears above it. Each row has a type icon; commands show keycaps; a result found only by meaning says "by meaning"; the selected result's preview (its picture or first lines, facts, and buttons with the ↩ action first in ink) sits beside the list; the footer names ↑↓ move, ↩ open, ⌘↩ new tab, ⌘L this tab, ⇥ scope and → actions.
- Every command, setting, utility and connected tool is in Lima Search, one right-click or one visible control away. A command runs once per invocation; its result page shows the stored result, so reopening the tab never runs it again.
- Tab and page menus keep Zen's order, with at most three Lima items at the bottom ([browser overrides](docs/architecture/browser-overrides.md)).

## Screens and states

| Screen | Normal and empty | Loading and failure |
| --- | --- | --- |
| Sidebar | Essentials, pinned tabs and folders, the Tabs header, temporary tabs and groups, Zen's New Tab row, the utility bar. An empty section takes no space | A Lima action reports in one toast with a count and Undo |
| Lima Search | A 780 px panel over the page area, 72 px below its top: results (400 px) on the left, the selected result's preview on the right; a 560 px list below 900 px of window. Up to eight rows; an empty query shows recent destinations and recent commands together | A command shows its progress, then closes; a failure stays in the panel with Retry |
| Notebook | A structured editor in an ordinary tab, Quick Note (⌥⌘N) and Save to Notebook (⌥⌘S); canvases for boards, where double-click writes, dots on a block's edges drag out connectors, and right-click or ⇧F10 lists what a block, a connector or the board can do ([parity with MCP](docs/architecture/notes-canvas-parity.md)). An empty canvas says how to start | The layout holds while a note loads; "Couldn't save" stays beside the editor and Lima tries again on its own |
| Browsing Rewind | Closed and cleared pages for 30 days, with thumbnails, grouped by when they left | An empty timeline says nothing has been closed yet |
| Cleanup and Clear All | Review shows Before and After; Clean Up This Folder… slides a 320 px panel out beside the sidebar, level with the folder, with ✓ and ✕ on each suggestion and Approve All (first rows within 300 ms); Clear All closes temporary tabs, keeping the one you're on, its split view and live calls | One Undo brings everything back, in its groups, even after a restart |
| Downloads | A button with a progress ring (the percentage inside in tabular numerals) and a badge, wherever it is placed; when the last file arrives the ring closes, a lime tick shows, and the arrow points toward where the file went. ⌘J opens its panel: each file with its own icon, its name cut in the middle so the extension stays, size, speed and time left, Cancel while it runs, and Open, Show in Finder and Remove when done; a finished file drags out. An empty panel shows the "l." mark | A failed download says so; Retry resumes, or starts again when the site can't resume; a canceled one simply stops |
| Today | Opt-in: weather, calendar, mail from open tabs and recent quick notes, the first time you open Lima each day | Each part that can't load says so on its own |
| Settings | Ten groups in a left rail with icons, and search; options behind one Advanced disclosure. Groups slide in, disclosures and rows open with a height transition, switches slide, a saved setting shows a small lime check, a setting reached from Search pulses once in lime (all under 220 ms, still under Reduce Motion). Appearance previews on a small sidebar | Disconnected when the runtime doesn't answer, with Check Again |
| Onboarding | Welcome (Pip, Get Started) and Import, with Start Browsing, under a minute, in an ordinary tab; then the Welcome Tour as coach marks on Lima Search, the sidebar, the broom and Save to Notebook (Next, Back, Skip; again from "tutorial" or Settings → About Lima → Help) | An import failure stays on its row |
| Old addresses | Links to Lima 5's workspaces, agents, terminal and studios open a page that says where that work lives now | — |

Lima 5's interface (agents, the Companion, workspaces, the terminal, Quick Ask, Image and Screenshot Studio, Scheduled Tasks) is archived in [docs/archive/design-lima5.md](docs/archive/design-lima5.md).
