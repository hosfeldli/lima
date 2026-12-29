# How Lima integrates with Zen

Every Lima surface is a page at `about:lima?…` that opens in an ordinary Zen tab, so tabs, folders,
Essentials/pinning, split view, Glance, session restore and history apply to it unchanged.

| URL | Surface |
|---|---|
| `about:lima?note=<id>` | A note (classic editor or canvas, by the note's kind) |
| `about:lima?view=notes` | Notes index, organized in folders, plus trash |
| `about:lima?view=rewind` | Browsing Rewind |
| `about:lima?view=today` | Today |
| `about:lima?view=cleanup&scope=` | Review Cleanup |
| `about:lima?tool=<id>&input=` / `?run=` | A built-in command's result |
| `about:lima?view=integrations&section=` | Settings (`section` picks the group) |
| `about:lima?view=tools|audio|activity|welcome|import|whats-new|mini` | Lima tools, audio, Command History, onboarding, What's New, Mini Lima |
| `?view=workspaces|agents|terminal|studio|image`, `?terminal=`, `?view=chat|schedules` | Lima 5 addresses: a page that says where that work lives now, Data & Backup (conversation export) or Automations. `consolidation.py` checks each |

## Notes are kept as bookmarks
Lima has no bookmarks you can see (`LimaNoBookmarks`); this is only where the Notebook keeps its folders.
`LimaNotesBookmarks.sys.mjs` keeps every note as a bookmark to `about:lima?note=<id>`. The bookmark tree is
the organization: folders are note folders, the bookmark title is the note title (both directions), moving
the bookmark moves the note. Deleting a note's last bookmark moves the note to Lima's trash (content kept,
restorable from the Notes index); permanent deletion is explicit. New notes go to a "Notes" folder in the
Bookmarks Menu. Titles live in the Firefox profile (`places.sqlite`); note content stays encrypted by Lima.

## Search
Lima Search (`LimaSearchPanel.sys.mjs`) is the only search bar. `LimaOneSearch.sys.mjs` sends every way into
Zen's address field there (⌘T, ⌘L, a click on the address, typing, pasting, Zen's own new-tab and split
commands) and keeps Zen's results closed. The field still names the page and holds the site's buttons.

## Security model
- `about:lima` is untrusted content (not chrome), loads only in the **privileged-about** content process
  (never alongside websites) and is not linkable from websites.
- The only bridge is the `Lima` JSWindowActor: `LimaChild` installs `window.lima` solely in `about:lima`
  documents; `LimaParent` allows only the runtime namespaces the UI needs (never host lifecycle).
- Pages can't navigate between `about:lima` URLs themselves; `lima.replaceURL()` asks the parent to load
  an `about:lima` URL in the same tab.
- UI sources are ES modules bundled into one classic script at build time (`scripts/bundle_ui.py`),
  because module scripts cannot load cross-origin into an `about:` document.

## Sidebar (no rail, no dashboards)
Lima 6 keeps Zen's sidebar: Essentials, pinned tabs and folders, then the Tabs header (the Cleanup broom and
Clear All) over temporary tabs and groups, Zen's New Tab row and the utility bar (see `DESIGN.md` and
`LimaSidebar.sys.mjs`). ⌘T opens Lima Search and ⌘K the command palette. `about:lima` with no parameters only
points at these. The Lima 5 workspace design is in `docs/archive/sidebar-workspaces.md`.

## Testing
`LIMA_DEV_OPEN_URL=about:lima?… build/Lima.app/Contents/MacOS/lima -profile <dir> -no-remote` opens a Lima
URL once the window settles (Zen's first-run flow replaces command-line tabs on new profiles).
`LIMA_DATA_DIR` and `LIMA_KEY_FILE` isolate the runtime's data and key from your real ones.
