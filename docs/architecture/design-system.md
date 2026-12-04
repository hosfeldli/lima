# Design System

The parts every Lima screen is made of, in one place so later screens stay consistent. The living version is a Lima page: **about:lima?page=design** (⌘K → "Design System"). It reads the tokens straight from `theme.css`, so it can't drift from it, and shows them in whichever theme Lima is in. This document is the written reference; `DESIGN.md` holds the product rules behind it.

Source of truth, in order: [`theme.css`](../../browser/overlay/lima/ui/theme.css) (tokens), [`icons.json`](../../browser/overlay/lima/ui/icons.json) (icons), [`LimaToast`](../../browser/overlay/lima/LimaToast.sys.mjs) (toasts), [`LimaSidebarMotion`](../../browser/overlay/lima/LimaSidebarMotion.sys.mjs) and [`motion.sys.mjs`](../../browser/overlay/lima/ui/motion.sys.mjs) (motion), [`prism.css`](../../browser/overlay/lima/ui/prism.css) (page components).

## Rules

- **Tokens, never numbers.** Chrome (`lima.css`) and pages (`prism.css`) use `--lima-*` tokens. Light and dark share every name; `[lima-theme="dark"]` changes the values. A screen that restates a colour or a radius drifts the first time the theme changes.
- **Lime means Lima acted.** `--lima-signal*` appears only while a Lima feature acts: the broom at work, a folder rule matching, Undo, changes in Review Cleanup's After column. Never decorative, never on page content.
- **One of each.** One toast (LimaToast), one set of named moves, one icon family, one switch. A new screen reuses them; if one is missing something, extend it there.
- **Reduce Motion.** Nothing travels; things that come and go crossfade. Every demo on the page follows this too.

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
| Shape | `--lima-radius`, `--lima-radius-row`, `--lima-radius-sheet`, `--lima-panel-radius` | 8 px rows and controls, 12 px sheets (toasts, cards in the sidebar or a page), 14 px free-floating panels (Search, Downloads) | same |
| Type | `--lima-font`, `--lima-text-label`, `--lima-text-meta`, `--lima-text-section` | System font; 13 px labels, 12 px meta, 11 px section labels | same |
| Sizes | `--lima-row`, `--lima-sidebar-width`, `--lima-sidebar-min`, `--lima-sidebar-max` | 32 px rows; sidebar 248 px, 200–360 px | same |
| States | `--lima-state-hover`, `-pressed`, `-selected`, `-selected-ink`, `-disabled`, `-destructive`, `--lima-focus-ring` | ink at 6% / 10%; selected = white row; disabled .4; 2 px focus ring | ink at 7% / 11%; selected = ink at 10% |
| Motion | `--lima-ease`, `--lima-ease-exit`, `--lima-motion-open/move/return/gather` | `cubic-bezier(.2, .8, .25, 1)`, `cubic-bezier(.5, 0, .75, .2)`; 140 / 180 / 200 / 220 ms | same |

Pages add a scale on top (`prism.css`): type ramp 11 / 12 / 13 / 15.5 / 18.5 / 22 px (`--t-xs` … `--t-2xl`, ratio 1.2) and spacing 4 / 8 / 12 / 16 / 24 / 32 px (`--s1` … `--s6`). Their short names (`--paper`, `--ink`, `--action`, `--line` …) map onto the theme tokens.

## Icons

One line family of 24-unit paths, drawn at 16 px with a 1.7 stroke and round caps and joins, in `icons.json`. They're drawn with `context-stroke`, so the chrome passes its ink in and there are no light and dark files; menus get a pure-black copy that macOS tints. The repack (`bundle_ui.py`) generates `icons.js` and the SVG files; never edit those. Lima's own shapes (broom, sweep, gather, rule, lock) follow the same grid. The Design System page lists every icon with its name and a filter.

## Toast

Every Lima action reports in one toast at the foot of the sidebar, floating above the dock so no row moves.

- **Copy:** what happened in a few words and a count ("18 tabs cleared"), then a detail only when it matters ("1 call kept").
- **Undo** is the one button in lime (`--lima-signal-fill` with `--lima-signal-ink`); a primary action in a question is graphite.
- **Time:** 6 s (`TOAST_MS`), longer while pointed at or focused; a failure or a question stays until closed.
- **Stack:** at most two (`TOAST_LIMIT`); a third pushes the oldest out.
- **Shape:** 12 px sheet radius, hairline border, sheet shadow, 36 px tall, 12 px text.
- **Motion:** pops in on the spring and sinks away (below).
- **API:** `showToast(win, { title, detail, tone, actions, undo })`, `ask(win, …)` for a question, `openSheet` for a small form in the same card.

## Motion

| Move | Time | Curve | Used for |
|---|---|---|---|
| open | 140 ms | settle | Opening and closing a folder or a tab |
| move | 180 ms | settle | An ordinary move in the sidebar |
| return | 200 ms | settle | Undo: rows come back where they were |
| gather | 220 ms | settle | Cleanup and grouping: rows travel into their groups 24 ms apart (at most 120 ms), the new group's name fades in last |
| sweep | 220 ms | exit | Clear All: the cleared rows rise away as one block |
| pop in | 560 ms | spring | A toast or card rising in |
| sink away | 220 ms | sink | A toast or card leaving |

Curves: settle `cubic-bezier(.2, .8, .25, 1)`; exit and sink `cubic-bezier(.5, 0, .75, .2)`; spring is a damped `linear()` curve with about 8% overshoot and one small rebound (`SPRING` in `motion.sys.mjs`). Sidebar moves use FLIP with `translate`, never wait for the change, and play only for rows in view. The page lets you play each one.

## Components

| Component | Markup | Notes |
|---|---|---|
| Buttons | `button`, `.primary`, `.ghost`, `.danger`, `.icon-only` | 8 px corners; pressed scales to .97; disabled at .45. Icon-only buttons need an `aria-label`. |
| Fields | `input`, `select`, `textarea` | Inherit the page font; the focus ring is `--lima-focus`. |
| Switch | `label.setting-check > input[type=checkbox]` inside `.settings-pane` | 30 × 18 px, graphite when on, 160 ms. |
| Notice | `.notice`, `.ok`, `.bad`, `.warn` | Inline status where the action started; failures keep the draft and offer Retry. |
| Keys | `kbd` | 10.5 px, hairline border. |
| Empty state | `.empty` | One line saying what will appear here; no illustration. |
| Loading | `.skeleton` | Grey bars, no spinner on pages. |
| Signal | lime fill + ink | Undo and Lima acting, nothing else. |

Pip appears only in Welcome, About Lima and What's New, so the reference doesn't show it.

## Checks

- `python3 browser/tests/design_system.py build/Lima.app`: the page shows every token `theme.css` defines (with a value), every icon, the four toasts, the seven motions, names every control, doesn't scroll sideways, opens from ⌘K, and shows other values in dark mode.
- `python3 browser/tests/visual/visual.py build/Lima.app`: the `design-system` scene, light and dark.
- `node --test browser/tests/css-tokens.test.mjs`: tokens are used rather than restated.
