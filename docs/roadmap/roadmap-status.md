# Roadmap review status

Each stream adds its own section: every item in the review sections it owns, marked **done**, **verified** (already good, with the check that proves it) or **needs a person** (built as far as possible; the rest needs a physical Mac or a person).

## Stream: privacy, automations, connecting features and onboarding (sections 17, 18, 19, 21)

Packaged checks: `browser/tests/privacy_controls.py`, `browser/tests/settings_search.py`; node: `privacy-controls`, `automation-conditions`, `send-to`, `download-rules`, `upgrade-guide`; Swift: `DataControlsTests`, `SendToTests`, `AutomationsTests`.

### 17. Privacy and website controls
- **Site panel** — done: Zen's site panel gains All Site Permissions… and Forget This Site… (asks first). Looking at the open panel needs a person (headless popups aren't drawn).
- **Global permission overview** — done: Settings → Privacy & Security → Site permissions lists every site's stored permissions (never a private window's), with Change, Remove and Reset, and a filter; ⌘K "Site Permissions" lands on it (privacy_controls.py).
- **Tracking protection** — done: New sites → Tracking Protection (Standard or Strict) with what each does.
- **Cookies** — done: explained in New sites; per-site cookie permissions in the overview (Allow, Allow for This Session, Block).
- **Clear one site's data** — done: Forget This Site… (site panel, ⌘K) and Sites storing data with Forget… (SiteDataManager).
- **Autoplay** — done: global default in New sites (privacy_controls.py flips it); per-site in the overview.
- **Notifications** — done: every site's notification permission listed, filterable ("notifications"), removable (privacy_controls.py); global Ask/Block default.
- **Private browsing guarantees** — done/verified: packaged check that a private window leaves no History, Rewind entry or picture and no recent command, with a regular tab as control; Gecko marks private copies ConcealedType (widget/cocoa/nsClipboard.mm), which clipboard history already skips; private windows' permissions aren't listed.
- **Blocked sites and temporary exceptions** — done: opt-in block list, Blocked page with Allow for 15 Minutes / Allow for Today (in memory only) (privacy_controls.py).
- **Permission indicators** — verified: site_permissions.py checks the tab's sharing indicator and Gecko's global indicator.
- **Rewind sensitive exclusions** — verified: sign-in/bank/mail/health pages and user exclusions never pictured (privacy_controls.py checks thumbnailAllowed).
- **MCP permissions separate from site permissions** — verified: apps' grants live in the runtime (mcpAccess), site permissions in Gecko; the overview never lists app access and says where it is (privacy-controls.test.mjs).
- **Data export** — done: notes keep their Notebook folders (image links fixed per folder), automations.json without run history, README.txt (DataControlsTests).
- **Delete individual data categories** — done: Data & Backup → Delete data: notes (backup first), Browsing Rewind, clipboard history, automation history, connected apps log, caches, recent commands, each with confirmation (DataControlsTests, privacy_controls.py).
- **Backups: integrity verification and restore** — done: Verify runs SQLite's integrity check and authenticates every record and attachment with the key, read-only; a tampered snapshot is caught (DataControlsTests, privacy_controls.py). Restore unchanged (aSnapshotRestoresAtTheNextStart).
- **Security update pipeline** — verified: Ed25519-signed feed, SHA-256 archives, HTTPS on the feed host only, no downgrades, Developer ID requirement on the candidate (UpdateTests, all pass in `make test`). Signed end-to-end update needs a person (release rehearsal on a signed build).

### 18. Lightweight Automations
- **Preview of consequences** — done: "If it ran now" lists what each step would do (tab counts, missing folders), Try asks first when a step changes things (automation-conditions.test.mjs, privacy_controls.py).
- **Apple Shortcuts actions** — done (runtime side): `Runtime.runAutomationFromShortcuts(_:)` and `automationsForShortcuts()` run an automation through the browser by name or id (BrowserCalls kind `automation.run`). The App Intents themselves belong to the native stream; needs a person to try in Shortcuts.app.
- **Scheduled opening** — done: pages opened on a schedule or site open behind the current tab; by hand the first one shows.
- **Scheduled archive** — done: Archive on Fridays template, preview shows how many tabs close; Undo as before.
- **Download organization rules** — done: by type or site into a picked folder, notice with Undo and Show; private and pre-launch downloads untouched (download-rules.test.mjs, privacy_controls.py).
- **Daily note automation** — verified: Create Today's Note step and Start my day template (automations.test.mjs).
- **MCP tool shortcuts** — verified: Run a Connected Tool step with a shortcut trigger (existing AutomationsTests, search_automations.py).
- **Sequences** — verified: steps run in order passing {result}; new command step feeds Copy (privacy_controls.py).
- **Simple conditions** — done: only on some days / only if a folder has tabs; skipped runs recorded with the reason; by hand ignores them.
- **History and failure recovery with retry** — done: Retry in the failure notice and "Retry from step N" in History.
- **Schedules need Lima open** — verified: said in the list, the editor's Next line and help.

### 19. Integration between features
- **One shared action registry** — done where practical: automations run any ⌘K command (new command step from LimaCommands); the empty sidebar action registry now carries Lima's own menu actions (Remind Me, Open Links as Tabs) with submenus; Send To targets are one implementation shared by the page menu, tab menu and ⌘K. The native capability manifest already feeds Search, the rail and MCP (CapabilityTests). Folding MCP tools into LimaCommands is left; they stay separate for their authorization path.
- **Universal Send To** — done: page/selection menu Send To ▸ (note, append, Reminders, Calendar, QR code, calculator, Format JSON, Markdown link) (send-to.test.mjs, privacy_controls.py). Reminders/Calendar writes need a person (macOS permission prompt).
- **Selection → calculator / formatter / calendar** — done via Send To and ⌘K.
- **Clipboard → note** — verified: clipboard item → Save to note (LimaSearchPanel clipActions).
- **Folder → note preserving nesting** — done: Save to Notebook on a folder writes nested lists (send-to.test.mjs).
- **Note links → temporary tab group** — done: Open This Note's Links (⌘K, note tab menu) (privacy_controls.py).
- **Tab → reminder** — done: Remind Me ▸ in the tab menu; needs a person for the Reminders prompt.
- **MCP → note** — verified: every ⌘K result, MCP tools included, has Save to Notebook. Live MCP note blocks belong to the MCP stream.
- **Calculation → note with expression** — done: → on an answer → Save to Notebook keeps `expression = answer` (privacy_controls.py).
- **PDF → note** — verified: Save PDF to Notebook (notebook_capture.py).
- **Download → Notebook attachment** — done: Downloads panel Save to Notebook for images and PDFs ≤ 3 MB (privacy_controls.py).
- **History session → research note** — done: Rewind session → Save as Note, grouped by site (download-rules.test.mjs).
- **Note → Apple Shortcuts** — needs the native stream's App Intents; nothing here.
- **Page → QR code** — done: Send To ▸ QR Code / ⌘K Show QR Code, drawn on the Mac (SendToTests, privacy_controls.py).

### 21. Onboarding and discoverability
- **Browse immediately** — verified: Welcome is a tab, never modal; source_smoke and bookmark_import cover it.
- **Import preview** — done: what's new, what's skipped and which folder (merged or new) before anything changes (bookmark_import.py).
- **Sensible defaults** — verified: every switch in the settings index has its default checked by settings_controls.py; new privacy defaults equal Firefox's (Standard, Ask, Block Audio).
- **Contextual discovery** — done: a once-only tip for download rules after the fifth download (joins the broom and Save to Notebook tips).
- **Descriptive commands and aliases** — done: every built-in ⌘K command has a description and an alias (settings_search.py; three aliases added).
- **Every setting searchable** — done: search now builds panes you haven't opened and opens Advanced on a match; settings_search.py types all 223 setting names and each one's pane shows.
- **Progressive disclosure behind one Advanced** — verified: settings_search.py checks no pane has more than one.
- **Tooltips on unfamiliar controls** — verified: settings_search.py finds no icon-only control without a name or tooltip.
- **Help links instead of panels** — done: each Settings pane has Help → its page on the website.
- **Upgrade guidance** — done: What's New for 6.1 opens with "What changed in Lima 6.1" (new; moved or retired), shown once with What's New (upgrade-guide.test.mjs). Seeing it after a real update needs a person.
