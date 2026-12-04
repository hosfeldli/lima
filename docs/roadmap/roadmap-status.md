# Roadmap review status

Each stream appends its own section for the review sections it owns
(`roadmap-review-2026-12-03.md`). **Done** = built and tested this round;
**verified** = already good, with the test or check that shows it;
**needs a person** = built as far as possible, but only a person on a real
Mac can finish or confirm it; **not done** = left for a later round, with why.

## MCP, native macOS, screenshots, clipboard and utilities (round 4)

Sections 10, 11, 12, 13 and 16, and the MCP architecture proposals.

### 10. MCP
- Server coverage of retained features — verified: tabs, pages, folders, Cleanup, notes, canvases, bookmarks, history, Rewind, clipboard and utilities (`everyToolIsDescribedForModels`). Not done: automations and Clear All tools (would need a new grant kind in MCPAccess, owned by the sign-off stream this round).
- Client (older outbound connections from ⌘K/Automations) — done: stateless 2026-07-28 servers via `server/discover`, legacy handshake fallback, `input_required` reported plainly (`statelessServersAreReachedWithoutAHandshake`, `otherServersAreCheckedDiagnosedAndPaused`).
- Setup for more apps — verified by the existing one-click setup for Claude Desktop, Claude Code, Codex, OpenCode and Cursor (`mcp_server.py`); the sign-off stream owns changes.
- Diagnostics — done: `mcp.connection.diagnose` (connect, version, tools, resources, prompts, each timed) and a Diagnose button on older connections.
- Protocol compatibility — done: checked against modelcontextprotocol.io (latest 2026-07-28). Server is dual-era: `server/discover`, per-request `_meta` version, `-32022` unsupported-version error, `resultType`, `ttlMs`/`cacheScope`, serverInfo in `_meta`, resource-not-found `-32602` for modern clients; `initialize` still answers 2025-11-25 down to 2024-11-05 (`serverSpeaksBothProtocolEras`, `modernClientNeedsNoHandshake`).
- Recovery — done: circuit breaker per outbound connection (3 failures → paused 1 min, doubling to 15 min; one trial call; Diagnose bypasses it) (`circuitPausesAFailingServerThenTriesAgain`).
- Forms — done: schema forms write out local `$ref`/`$defs` and show multi-select enums as checkboxes; nested objects, arrays, enums, anyOf/oneOf were already there (`schema-form.test.mjs`).
- Discovery by connection, resources, pinned tools — verified: tools register per connection with the server's name, pinned tools persist (`mcp.connection.pin`), inspect lists resources and now prompts, partial catalogs show tools with warnings.
- Results (tables, images), save results to notes — verified: `mcpResult` renders tables and images; the palette result has Save to Notebook (`command_palette.py`).
- History, organization tools with undo, notebook and canvas access — verified: 30-day activity with Undo, canvas_* tools (`MCPCanvasTests`, `mcp_access.py`).
- Browser access, screenshot privacy — verified: only `page_screenshot` of a page the app may read; no screen capture tool for apps.
- Utilities — verified: utils_calculate, utils_format_json, utils_generate_uuid, utils_world_time.
- Permissions, private-window isolation, hard denials, revocation, Keychain credentials — verified (preserved; `SecurityHardeningTests`). Code-signature sign-off belongs to the other stream.
- Previews — verified: bulk changes over five items still preview.
- Isolation of misbehaving servers — done: circuit breaker, per-call timeout (5–300 s, default 75, reported as a timeout, not a cancellation), 1 MB response cap (existing).
- OAuth — not done: Settings no longer adds connections, so there is nowhere to start a sign-in; existing bearer tokens stay in the Keychain. Needs a decision on whether older connections should ever gain OAuth.
- Trusted discovery, config import — not done (no new connections are added in 6.1).
- Cancellation, timeouts, partial results — done: modern servers are cancelled by closing the stream, legacy ones get `notifications/cancelled`; timeouts are distinct; partial catalogs.
- File access with authorized directories — not done: "files" is one of the preserved hard denials for connected apps; needs Liam's decision before it can be built.
- Live MCP note blocks — not done this round (Notebook editor work; blocks would refresh only on an explicit Refresh).
- Presets, execution history filters — not done.
- Architecture: JSON Schema validation — done (`MCPSchema`, 2020-12 subset, before the call and for `structuredContent` after); idempotency keys — done (`_meta` `dev.lima/idempotencyKey` or `idempotencyKey`, 10-minute replay, mismatch refused) (`repeatedCallsWithOneKeyActOnce`); rate limiting — done (per app, 120 burst/600 a minute, writes 40/120) (`rateLimitsSlowARunawayAppAndRefill`); circuit breakers — done; protocol negotiation — done; versioned tool contracts — verified: output schemas on every structured tool, fields stripped per negotiated version.

### 11. Native macOS
- Apple Shortcuts (App Intents) — done: 8 actions (Open Address, Open Folder, New Note, Search Notes, Save Page, Clean Up, Clear All, Run Automation) and 4 Siri phrases, in `lima-helper.app` (Lima's name and icon), metadata extracted by `browser/scripts/app_intents.sh`, a narrow `shortcuts` runtime origin, opening Lima only when a window is needed (`shortcuts_actions.py`, `shortcutsSaveAndFindNotesButNothingElse`). Needs a person: running the actions from Shortcuts.app/Siri (the CLI can't import a shortcut without a click), and confirming macOS indexes the nested helper (the runtime calls `LSRegisterURL` on start).
- Share extension — not done: an app extension must be a sandboxed `.appex` built and signed as its own target, and a sandboxed extension can't reach the runtime's socket without exceptions; needs an Xcode target and a decision on the sandbox exception.
- Spotlight indexing of chosen notes — not done: Spotlight hands a chosen item back to the indexing app as an NSUserActivity, which Lima's Gecko process can't receive; would need the helper to receive it and forward a note link.
- Finder open/capture — verified: release builds keep CFBundleDocumentTypes so Finder opens HTML and web documents in Lima; "capture from Finder" not done (needs the Share extension).
- Calendar event from selection, Reminders from tab/note/selection — done: Add Selection to Calendar (Foundation date detection) and Remind Me About This Tab (optional due time), browser origin only (`eventsComeFromTheTimeInTheText`). Needs a person: the first-run EventKit prompts.
- Touch ID — verified for opening Lima (App Lock, `app_lock.py`); per-note locks belong to the Notebook stream (secure notes). Needs a person: the real Touch ID prompt.
- Notifications — verified: results show as Lima toasts that wait until you're back (LimaFocusGuard); no macOS notifications, so nothing steals focus.
- Drag and drop, multi-monitor, window management, dictionary lookup (⌃⌘D) — unchanged Gecko/Zen behaviour; Lima overrides none of them (browser-overrides.md, `browser_parity.py` covers the shortcuts it checks). Not tested here; needs a person with real displays and apps.
- Text replacement — needs a person: Gecko doesn't apply macOS text replacements in web fields; nothing Lima can change in the overlay.
- Apple Passwords — verified as designed: works only in builds signed with Lima's provisioning profile (`LimaPasswords`); needs a person on a signed build.
- Default browser setup — verified in code: Welcome asks through Firefox's shell service; dev builds drop URL types on purpose (LIMA_DEV_LINKS=1 keeps them). Needs a person to confirm macOS's prompt on a release build.
- Handoff — explored, not built: needs NSUserActivity from the app process Gecko owns, and an iOS counterpart.

### 12. Screenshots (no image editor)
- Region, window, display (multi-monitor), fullscreen — done: ⌘K Take Screenshot of an Area / a Window / the Screen (display number), using macOS `screencapture`. Needs a person: Screen Recording permission and real multi-display/fullscreen spaces.
- Page capture, full-page scrolling capture — done: Capture Full Page draws the whole page with Gecko (no scrolling or stitching), up to ~16,000 px (`screenshot_markup.py`).
- Crop, arrow, highlight, rectangle, text, numbered callouts, redaction (permanent) — done: `ui/markup.js`; marks are flattened into the export, so redacted pixels are gone (`screenshot_markup.py` checks black pixels and crop size).
- Copy as primary action — done (image on the clipboard via `copyImage`).
- Save to Notebook, text extraction copy/save — verified (existing buttons now use the marked-up image; Copy text… unchanged).
- Shortcuts — verified: ⇧⌘2 scan text; screenshot commands are in ⌘K (no new global keys, to avoid clashing with macOS ⇧⌘3/4/5).
- Privacy — verified: captures live in the runtime's in-memory tray (last 20), never on disk unless saved.

### 13. Clipboard (opt-in)
- History UX, search, categories, previews, pinned items — verified: kinds (text, link, image, file, colour, code), filters, pinning, previews (`ClipboardTests`).
- Plain-text paste — verified (⇧⌘V, `plain-text.test.mjs`).
- Transformations — done: Copy as… (case styles, one line, sort, dedupe, JSON, URL, clean link, Base64), only those that change the text (`text-transforms.test.mjs`). The formatter stream can move them into its shared engine.
- Expiry, sensitive filtering — verified: age/count/size pruning, concealed/transient pasteboard types and secret-looking text skipped (`ClipboardTests`).
- App exclusions — verified: Settings → clipboard excluded apps list.
- ⌃⌘V access — other stream.
- Clipboard → Notebook — verified (Save to note action).
- Privacy validation — verified by tests above; needs a person for 1Password/Passwords concealed-type behaviour on a real Mac.

### 16. Utilities
- Password and passphrase generator — done: native generator now uses rejection sampling (no modulo bias); the letters-and-digits option in ⌘K too.
- Emoji, frequent symbols — done: a Symbols section (arrows, marks, maths, currency, ⌘⌥⇧⌃) in the emoji picker, searchable by name; recents existed.
- Screen colour picker — done: Pick Colour from Screen (macOS NSColorSampler in the helper; hex, RGB, HSL). Needs a person to pick a pixel.
- Audio devices, volume, media controls, app launching — verified: ⌘K commands and capabilities (`MediaTests`); real devices need a person.
- Everything in ⌘K — done for this stream's new features (screenshots, colour picker, reminders, calendar, Copy as…).
