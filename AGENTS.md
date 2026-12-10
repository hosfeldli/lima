# Repository Guidelines

## Project Structure

Lima is a macOS browser built on Zen, and Zen's behaviour is the baseline: build on its sidebar, Essentials, pinned tabs, folders, Glance, split view and compact mode instead of replacing them. Keep standard browsing and call reliability ahead of everything else, then tabs, folders, Cleanup, Clear All, the Notebook and Browsing Rewind. Never make ordinary browsing more complex. See `PRODUCT.md` and `docs/architecture/lima-6-validation.md` for the current direction and release checks. Make browser changes in `browser/overlay/lima/`. Gecko modules and actors live there, while the `about:lima` UI and its assets live in `ui/`. The launcher and repack tooling live in `browser/launcher/` and `browser/scripts/`. The pinned Zen source is in `browser/zen-upstream/`. The website, help pages (`site/help/*.md`, built by `site/help/build.py`) and legal policies (`site/legal/*.md`, built by `site/legal/build.py`) live in `site/`.

Reuse the shared overlay modules rather than duplicating them: `LimaToast` (toasts with Undo), `LimaSidebarMotion` (named motions), `LimaZenAdapter` (every Zen workspace call goes through it), `LimaCommands` (the ⌘K registry), `ui/schema-form.sys.mjs` (forms from JSON Schema) `LimaCallProtection` (live-call protection) `LimaReadIndex.textFor` (a tab's or address's text, `docs/architecture/recall.md`) and `LimaUnlockCard` (Touch ID and the Mac password in Lima's own card, never macOS's sheet; no feature uses the Keychain, see `docs/architecture/secrets.md`).

Native SwiftPM targets live in `native/Sources/`, with matching test targets in `native/Tests/`. `LimaHost` builds the `lima-host` executable (also inside `lima-helper.app`, which owns the Shortcuts actions and Spotlight items), the Share extension lives in `native/Extensions/LimaShare` with `LimaShareDrop` (built by `browser/scripts/share_extension.sh`), and `LimaRuntime` composes the native services: notes and search, encrypted storage, clipboard, capture and text extraction, Browsing Rewind, the MCP server and connections, updates and backups. `LimaLearning` holds the opt-in on-device learning (small non-generative models trained from explicit actions, and the sentence embeddings for hybrid search; see `docs/architecture/learning.md`). The runtime starts when a window or MCP session needs it and stops when none does, so it never polls or records anything in the background (Remember what you read's picture queue waits for an idle Mac only while it holds pictures). Lima has no generative AI, cloud models, built-in AI agents or image editor, and no background recording unless you turn on Remember what you read (opt-in, on-device and encrypted; `docs/architecture/recall.md`); `LegacyData.swift` and `LimaContext` only read, export and retire data that earlier versions saved. See `protocols/ipc/bridge-v1.md` for the browser–native contract and `docs/architecture/` for implementation notes.

## Build, Test, and Run

Use macOS 14 or later and a Swift 6 toolchain. Run these commands from the repository root.

- `make bootstrap` initializes the pinned Zen submodule for upstream source work.
- `make native` builds the native Swift package.
- `make test` runs the native test suite.
- `make browser` repacks the pinned Zen release with the Lima overlay and host into `build/Lima.app`.
- `make run` repacks and launches Lima with the local `build/dev-profile`.
- `make lint` checks workflows and release scripts; `make release-rehearsal` builds a signed release locally without uploading. Releases follow `docs/RELEASING.md`.
- `python3 browser/scripts/source_smoke.py build/Lima.app` runs the headless identity and runtime smoke test that gates automatic releases.

The repack rebrands Zen as Lima inside `omni.ja` (`browser/scripts/rebrand_omni.py`). `zen-bump.yml` releases each new Zen tag automatically and commits to `main` as `github-actions[bot]`, so pull before starting work.

## Coding Style

Use four spaces in Swift and two in overlay JavaScript. Follow the existing UpperCamelCase Swift type names, lowerCamelCase functions, and `Lima*.sys.mjs` naming for Gecko service modules. Edit the UI source modules and `icons.json` directly. The repack script generates `bundle.js` and `icons.js`. Keep bridge changes consistent with the protocol document.

## Testing

Use Swift Testing (`@Test`, `#expect`) in the matching `*Tests.swift` file. Name tests for the behavior they verify. Run a focused check with `swift test --package-path native --filter <test-name>`. For browser changes, run the relevant fixture against a packaged browser or use `make ui-test`. Use `make run` for interactive development.

- `node --test browser/tests/*.test.mjs` runs the pure module tests (commands, schema forms, search ranking, tab cleanup, folder rules, note format, the device check and more).
- `make ui-test` runs those and the packaged-browser checks: `source_smoke.py`, `site_media.py`, `call_protection.py`, `browser_parity.py`, `browse_migration.py`, `clear_restart.py`, `clear_crash.py`, `tabs_organize.py`, `tab_snooze.py`, `rewind_sessions.py`, `folder_rules.py`, `zen_adapter.py`, `safe_start.py`, `action_replay.py`, `browser/tests/fixtures/action-replay/`, `reliability_features.py`, `python3 -m unittest browser/scripts/release/test_release_tools.py services/symbolicate/test_symbolicate.py`, `cleanup_actions.py`, `cleanup_panel.py`, `containers.py`, `containers_rules.py` (site and app rules, per-container settings, passwords, storage and the setup file), `live_tabs.py`, `mcp_access.py`, `mcp_client.py`, `command_palette.py`, `notebook_capture.py`, `notes_share.py`, `google_today.py`, `glance_popups.py`, `sidebar_popups.py`, `music_notes.py`, `music_listen.py`, `spotify_notes.py`, `teach_lima.py`, `brand_motion.py`, `app_lock.py`, `censor_mode.py`, `censor_locked.py`, `vault_container.py` (the vault, and no Keychain for Firefox's encrypted storage), `location_access.py`, `forget_on_close.py`, `hang_watchdog.py`, `site_health.py`, `report_issue.py` (Report Issue against a local copy of `services/report-intake`, whose own tests run with `python3 -m unittest services/report-intake/test_app.py`, `sync_everything.py`, `self_repair.py`, `auto_cleanup.py`), `google_gws.py`, `recipe_import.py`, `keyboard_focus.py`, `settings_controls.py`, `google_signin.py`, `browser_features.py`, `crash_recovery.py`, `consolidation.py`, `perf_budgets.py`, `search_page_cleanup.py`, `search_reading.py`, `shortcuts_actions.py` and `native_mac.py`, `notes_blocks.py`, `downloads_visual.py`, `polish_details.py`, `toolbar_tint.py`, `customize_drag.py`, `mini_lima.py`, `make mini-fullscreen`, `mini_fullscreen.py`, `read_memory.py`, `tab_past.py`, `page_changes.py`, `tabs_text_search.py`, `image_text.py`, `file_isolation.py`, `extension_check.py`, `cert_memory.py`, `connection_check.py`, `fingerprint_noise.py`, `find_pill.py`, `page_popout.py`, `page_watch.py`, `tab_handoff.py`, `page_inspector.py`, `note_scripts.py` (Share extension, Spotlight, Handoff). Run `notes_editor.py` for Notebook editor changes. Always run `call_protection.py`, `site_media.py` `learning.py`, `mcp_presets_live.py` `welcome_tour.py`, `undo_shortcut.py` `ad_blocking.py`, `documents.py`, `reading_focus.py` and `zen_adapter.py`.
- `make visual` compares screenshots in light and dark against `browser/tests/visual/golden/`; refresh them with `make visual-update` only for intended changes.
- For the website, run `python3 site/legal/build.py`, `python3 site/help/build.py` and `python3 site/check_links.py`. After changing a policy, print its PDF with `python3 site/legal/print_pdfs.py` (needs `build/Lima.app`).

## Commits and Pull Requests

Use short, imperative commit subjects, following examples such as “Add encrypted local store and Notes 5.0 service.” In pull requests, summarize the behavior change, list the checks you ran, link related issues when available, and include screenshots for visible UI changes.
