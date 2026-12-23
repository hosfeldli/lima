# Design System

The parts every Lima screen is made of, in one place so later screens stay consistent. The living version is a Lima page: **about:lima?page=design** (⌘K → "Design System"). It reads the tokens straight from `theme.css`, so it can't drift from it, and shows them in whichever theme Lima is in. This document is the written reference; `DESIGN.md` holds the product rules behind it.

Source of truth, in order: [`theme.css`](../../browser/overlay/lima/ui/theme.css) (tokens), [`icons.json`](../../browser/overlay/lima/ui/icons.json) (icons), [`LimaToast`](../../browser/overlay/lima/LimaToast.sys.mjs) (toasts), [`LimaSidebarMotion`](../../browser/overlay/lima/LimaSidebarMotion.sys.mjs) and [`motion.sys.mjs`](../../browser/overlay/lima/ui/motion.sys.mjs) (motion), [`prism.css`](../../browser/overlay/lima/ui/prism.css) (page components).

## Rules

Adopted Dec 2026; `browser/tests/css-tokens.test.mjs` checks every sheet in `browser/overlay/lima/` and `ui/` against them, with a short allow-list that gives each exception its reason.

1. **One vocabulary.** Only `--lima-*` names, in chrome and on pages. Light and dark share every name; `[lima-theme="dark"]` changes the values. prism's short names (`--paper`, `--ink`, `--t-sm`, `--s2`, `--r` …) and lima.css's (`--lima-ink`, `--lima-line`, `--lima-panel` …) are still defined for page scripts and work in flight, but no sheet may use them.
2. **Type.** Six sizes: 11, 12, 13, 15.5, 18.5 and 22 px (`--lima-text-xs` … `--lima-text-2xl`, ratio 1.2; chrome also names the small three by role, `-section`, `-meta`, `-label`). One `--lima-text-title` (24 px at `--lima-text-title-weight`, 650) for every page's h1, and one `--lima-text-display` (30–42 px) for Welcome, What's New, Today and the lock screen. No half pixels off the ramp; `em` sizes relative to the text around them are fine.
3. **Radius.** 8 for controls and rows (`--lima-radius`, `--lima-radius-row`), 12 for sheets and cards (`--lima-radius-sheet`), 14 for free-floating panels (`--lima-panel-radius`), 999 for pills and switches (`--lima-radius-pill`), and 6 for something nested in an 8 px control (`--lima-radius-inner`). Circles are 50%. Marks of 4 px or less (site icons, bars, carets) keep their small corner.
4. **Buttons.** Three: primary (graphite), secondary (the borderless grey fill, `--lima-button-fill`, the default `button` on pages and Firefox's pages) and ghost. Danger and Undo are variants. 28 px tall on pages (`--lima-button-height`), 24 in chrome cards. An icon-only button is ghost.
5. **One switch.** A setting that takes effect at once is the 30 × 18 switch, drawn once in `theme.css` (Settings' rows, schema forms' `role="switch"`, `.lima-switch`); Lima Search's row indicator is the same switch at 26 × 16. Checkboxes pick items in a list, never settings.
6. **Motion.** Four durations, `--lima-duration-fast` 140, `-base` 180, `-slow` 220 and `-spring` 560 ms (the named moves sit on them), and three curves, `--lima-ease` (settle), `--lima-ease-exit` (exit and sink) and `--lima-ease-spring`. `linear` and `steps()` stay for loops, timers and Pip's frames, which, like the signal light, keep their own longer timings.
7. **Reduce Motion.** Nothing travels; things that come and go crossfade. Each sheet ends with its moving keyframes redefined as fades (or holding still), and transitions keep only fades and colour changes. Nothing switches every animation off: the signal light's flash still shows, as a still tint that fades. Every demo on the Design System page follows this too.
8. **Lime means Lima acted.** `--lima-signal*` appears only for the signal light (the broom at work, a folder rule matching, a row Lima just moved), Undo, and changes in Review Cleanup's After column. Not for timers (the toast's countdown is muted), games (Orbit's dot is `--lima-info`) or decoration, and never on page content. The one declared exception is the PIN's rare celebration.
9. **One of each.** One toast (LimaToast), one set of named moves, one icon family (`icons.json`; Settings is the `settings` gear, a single setting is `sliders`), one switch. A new screen reuses them; if one is missing something, extend it there.
10. **Copy.** Straight apostrophes (`'`) and the ellipsis character (`…`) in every UI string; `copy-style.test.mjs` checks the apostrophes.

## Tokens

| Group | Tokens | Light | Dark |
|---|---|---|---|
| Surfaces | `--lima-bg`, `--lima-sidebar`, `--lima-surface`, `--lima-elevated` | #ffffff, #f2f3f5, #f7f8fa, #eceef1 | #1c1d1f, #202124, #26282b, #313338 |
| Lines | `--lima-border`, `--lima-hairline` | #e2e4e8; border at 85% | #3a3d42 |
| Text | `--lima-fg`, `--lima-secondary`, `--lima-muted` | #222428, #4f545c, #666b73 (4.5:1 on every light surface) | #ecedef, #c3c6cc, #a2a6ae |
| Action (graphite, not colour) | `--lima-accent`, `--lima-accent-hover`, `--lima-accent-fill`, `--lima-accent-contrast` | #2c2f34, #1d1f23, #e6e9ee, #fff | #e8e9ec, #fff, #383b41, #1c1d1f |
| Status | `--lima-success`, `--lima-warning`, `--lima-error`, `--lima-info`, `--lima-focus` | #47966b, #b9801f, #c0504d, #6586a6, #6586a6 | #63b386, #dba84b, #e3807c, #8fabc7, #8fabc7 |
| Signal (lime) | `--lima-signal`, `--lima-signal-ink`, `--lima-signal-fill` | #7c9a2e, #4a601a, lime 18% | #b2cb67, #cfe08f, lime 17% |
| Overlay | `--lima-scrim`, `--lima-overlay-shadow`, `--lima-sheet-shadow` | soft graphite | deeper, with a 4–5% light rim |
| Shape | `--lima-radius`, `--lima-radius-row`, `--lima-radius-inner`, `--lima-radius-sheet`, `--lima-panel-radius`, `--lima-radius-pill` | 8 px rows and controls, 6 px nested, 12 px sheets (toasts, cards in the sidebar or a page), 14 px free-floating panels (Search, Downloads), 999 px pills | same |
| Type | `--lima-font`, `--lima-font-mono`, `--lima-text-xs` … `-2xl`, `-title`, `-title-weight`, `-display`; `-label`, `-meta`, `-section` | System font; 11 / 12 / 13 / 15.5 / 18.5 / 22 px, titles 24 / 650, display 30–42 px; labels 13, meta 12, section 11 | same |
| Spacing | `--lima-space-1` … `-6` | 4 / 8 / 12 / 16 / 24 / 32 px | same |
| Sizes | `--lima-row`, `--lima-sidebar-width`, `--lima-sidebar-min`, `--lima-sidebar-max` | 32 px rows in Lima's own lists (panels, Cleanup, the Sync map); the tab list follows Tab Density (28 px by default); sidebar 248 px, 200–360 px | same |
| Buttons and the switch | `--lima-button-fill`, `-fill-hover`, `-height`, `-height-chrome`; `--lima-switch-w`, `-h`, `-track`, `-thumb`, `-thumb-shadow` | grey fill (elevated), 28 px on pages and 24 in chrome; switch 30 × 18, white thumb | grey fill on the dark elevated surface |
| States | `--lima-state-hover`, `-pressed`, `-selected`, `-selected-ink`, `-disabled`, `-destructive`, `--lima-focus-ring` | ink at 6% / 10%; selected = white row; disabled .4; 2 px focus ring | ink at 7% / 11%; selected = ink at 10% |
| Motion | `--lima-duration-fast/base/slow/spring`, `--lima-ease`, `--lima-ease-exit`, `--lima-ease-spring`, `--lima-motion-open/move/return/gather` | 140 / 180 / 220 / 560 ms; `cubic-bezier(.2, .8, .25, 1)`, `cubic-bezier(.5, 0, .75, .2)`, the spring's `linear()`; the moves are 140 / 180 / 220 / 220 ms | same |

The type ramp and spacing used to live in `prism.css` as `--t-*` and `--s*`; they're theme tokens now, shared by chrome and pages.

## Icons

One line family of 24-unit paths, drawn at 16 px with a 1.7 stroke and round caps and joins, in `icons.json`. They're drawn with `context-stroke`, so the chrome passes its ink in and there are no light and dark files; menus get a pure-black copy that macOS tints. The repack (`bundle_ui.py`) generates `icons.js` and the SVG files; never edit those. Lima's own shapes (broom, sweep, gather, rule, lock) follow the same grid. The Design System page lists every icon with its name and a filter.

## Toast

Every Lima action reports in one toast at the foot of the sidebar, floating above the dock so no row moves.

- **Copy:** what happened in a few words and a count ("18 tabs cleared"), then a detail only when it matters ("1 call kept").
- **Undo** is the one button in lime (`--lima-signal-fill` with `--lima-signal-ink`); a primary action in a question is graphite.
- **Time:** 10 s (`TOAST_MS`), longer while pointed at or focused; a failure or a question stays until closed. The muted line along its foot shows the time left.
- **Stack:** at most two (`TOAST_LIMIT`); a third pushes the oldest out.
- **Shape:** 12 px sheet radius, hairline border, sheet shadow, 36 px tall, 12 px text.
- **Motion:** pops in on the spring and sinks away (below).
- **API:** `showToast(win, { title, detail, tone, actions, undo })`, `ask(win, …)` for a question, `openSheet` for a small form in the same card.

## Motion

| Move | Time | Curve | Used for |
|---|---|---|---|
| open | 140 ms | settle | Opening and closing a folder or a tab |
| move | 180 ms | settle | An ordinary move in the sidebar |
| return | 220 ms | settle | Undo: rows come back where they were |
| gather | 220 ms | settle | Cleanup and grouping: rows travel into their groups 24 ms apart (at most 120 ms), the new group's name fades in last |
| sweep | 220 ms | exit | Clear All: the cleared rows rise away as one block |
| pop in | 560 ms | spring | A toast or card rising in |
| sink away | 220 ms | sink | A toast or card leaving |

Curves: settle `cubic-bezier(.2, .8, .25, 1)`; exit and sink `cubic-bezier(.5, 0, .75, .2)`; spring is a damped `linear()` curve with about 8% overshoot and one small rebound (`SPRING` in `motion.sys.mjs`). Sidebar moves use FLIP with `translate`, never wait for the change, and play only for rows in view. The page lets you play each one.

## Components

| Component | Markup | Notes |
|---|---|---|
| Buttons | `button` (secondary), `.primary`, `.ghost`, `.danger`, `.icon-only` | Secondary is the borderless grey fill; 28 px, 8 px corners; pressed scales to .97; disabled at .4. Icon-only buttons are ghost and need an `aria-label`. |
| Fields | `input`, `select`, `textarea` | Inherit the page font; the focus ring is `--lima-focus`. |
| Switch | `label.setting-check > input[type=checkbox]` or `label.toggle` inside `.settings-pane`, `input.lima-switch`, schema forms' `role="switch"` | 30 × 18 px, graphite when on, 180 ms; drawn once in `theme.css`. |
| Notice | `.notice`, `.ok`, `.bad`, `.warn` | Inline status where the action started; failures keep the draft and offer Retry. |
| Keys | `kbd` | 11 px, hairline border. |
| Empty state | `.empty` | One line saying what will appear here; no illustration. |
| Loading | `.skeleton` | Grey bars, no spinner on pages. |
| Signal | lime fill + ink | Undo and Lima acting, nothing else. |

Pip appears only in Welcome, About Lima and What's New, so the reference doesn't show it.

## Checks

- `python3 browser/tests/design_system.py build/Lima.app`: the page shows every token `theme.css` defines (with a value), every icon, the four toasts, the seven motions, names every control, doesn't scroll sideways, opens from ⌘K, and shows other values in dark mode.
- `python3 browser/tests/visual/visual.py build/Lima.app`: the `design-system` scene, light and dark.
- `node --test browser/tests/css-tokens.test.mjs`: every sheet uses the tokens for colour, type, radius and motion, only `--lima-*` names, Reduce Motion crossfades, and fallbacks match their tokens; the allow-list in the test gives each exception its reason.
- `node --test browser/tests/copy-style.test.mjs`: UI strings use straight apostrophes.
