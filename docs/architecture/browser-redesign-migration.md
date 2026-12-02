# Browser redesign migration

The current profile contains two kinds of workspace data. Zen stores tabs, groups, splits and session state in the browser profile. The Lima host stores workspace records, resource links, notes and conversations in its encrypted store. A workspace can have data in both places. The browser profile is authoritative for live tab identity and session state.

| Existing data | Migration boundary |
| --- | --- |
| Spaces and live tabs | Zen's space manager owns the live tab elements and their workspace attributes. Move live rows, including whole tab groups and split views, into the ordinary hierarchy. Keep browser window, private-window and container boundaries. Creating new tabs from the host's URL list would lose state and duplicate restored tabs. |
| Lima workspace folders | The host stores desired tabs and nested folder styles. Reconcile those records with live rows by workspace ID before converting the outer folder to an ordinary folder. Remove workspace reconciliation after confirming the new layout survives restart. |
| Workspace notes | Documents already live in the global encrypted Notebook. Note IDs connect Places bookmarks to encrypted content, revisions, attachments and canvas data. Retain the documents and bookmarks in place. Remove workspace associations after verifying access through the Notebook. |
| Workspace page resources | Places already mirrors some host bookmarks. Compare bookmark folders and the host's bookmark and page-resource records before importing missing links. Record the resulting Places GUIDs so a retry can reuse them. |
| Project directories and Studio assets | The workspace record distinguishes Lima-managed directories from external directories. Workspace deletion can move an owned directory into an archive. Migration must leave directories in place and give Studio separate read and write access to existing documents and exports. |
| Conversations | Data & Backup can export historical conversations as Markdown, including conversations from archived workspaces. Available uploaded files and saved conversation images are copied alongside the transcripts. The exporter reads stored fields directly and works with retired provider names. The original records stay in place. Files packed inside old workspace ZIP archives still need dedicated recovery coverage. |
| Passwords, cookies, containers and browsing data | Keep the existing Gecko profile. Verify that moved tabs retain user context and available navigation state and that private browsing produces no persistent migration records. |

Startup moves whole live groups and folders from legacy Zen containers into the ordinary sidebar. The old Space controls, switcher, layout review, and focus preferences have been removed. The migration still reads the legacy Workspaces container ID, and the browser retains the Zen session containers that held that data. Workspace page resources are mirrored to Places using canonical URLs. Raster Image Studio can open and export user-selected files independently of the legacy workspace library.

The remaining workspace runtime still binds legacy jobs, Studio storage and file access to workspace IDs. The packaged host no longer accepts workspace tokens or publishes workspace tools through MCP. Removing the Swift targets or browser modules before giving retained features independent entry points would make those features and some stored data inaccessible. The browser uses a dedicated read-only migration response containing tab and bookmark data. It reuses live Zen folders by ID and creates ordinary pinned folders for records without one. The old sidebar modules, agent badge and direct chat and workspace pages have been removed. Old conversation URLs open Data & Backup for optional Markdown export.

The browser records converted folder IDs and imported Places GUIDs. It checks the saved Zen session before advancing its completion marker. The restart fixture exercises an inactive Space, nested folders, a split view, container identities, a live workspace folder, a host-only folder, and a bookmark already mirrored in Places. File locations and encrypted source records remain available for migration and optional export.

## Implementation checklist

### Migration and removal

- [x] Remove Terminal and PTY targets and methods.
- [x] Remove image generation and model-based subject selection.
- [x] Remove personal and Companion memory collection and retrieval.
- [x] Remove the Companion panel, Quick Ask, and the AI grammar process and hotkey. Disable the pinned engine's Smart Window, chatbot and page-assistance controls.
- [x] Provide optional Markdown export for conversation text and available saved images, including archived workspace conversations. Verify browser authorization, retired-provider compatibility, and preservation of an existing destination.
- [x] Make workspace-linked notes visible in the global Notebook without copying the documents.
- [x] Import linked web resources into Places and verify that restart does not duplicate those bookmarks.
- [x] Remove the Space switcher, Space management menus and shortcuts, workspace focus settings, and the legacy layout review.
- [x] Merge active and inactive legacy containers into the ordinary sidebar, including nested pinned folders, temporary groups, and split views. Verify order, disclosure, colors, and container identities through two restarts.
- [x] Convert live workspace-backed folders and supported saved workspace tabs into ordinary pinned folders. Verify an existing folder ID, a live container tab, host-only tabs, and Places bookmark deduplication across browser restarts.
- [ ] Verify remaining legacy layout details and recovery from existing project ZIP archives.
- [x] Verify a migration retry using the saved import map before the completion marker. Confirm one bookmark and one copy of each restored tab, including the migrated folder color and container.
- [x] Verify a saved login, ordinary and container cookies, and private-cookie isolation in the synthetic upgrade fixture.
- [ ] Verify migration on a wider set of profiles, including older data formats and archived project files.
- [ ] Retire the remaining AI, workspace, and Space modules, settings, bridge methods, native targets, and startup services.

### Browsing and organization

- [x] Provide Notes, Downloads, History, and More as customizable utility-bar defaults.
- [x] Provide an optional import and immediate browsing on first launch.
- [x] Offer background tab previews as an opt-in setting.
- [x] Keep Clear All directly available, with protected tabs, persistent batch undo, and private in-memory undo.
- [x] Verify tab order, group membership, colors, and container identity on a real Clear All restart.
- [x] Keep URL routes, content parameters, and browser identity distinct in duplicate detection.
- [x] Offer separate grouping, cleanup review, and inactive-tab archiving.
- [x] Verify browser light and dark menus and coordinated sidebar animation in smoke tests.
- [ ] Complete the unified sidebar hierarchy and remove the old sidebar controls.
- [x] Verify domain, URL and title matching for ordinary Folder Rules. Verify preview, filing, preservation of manual arrangements, and Undo in the browser.
- [x] Verify dragging multiple tabs into an ordinary folder, offering a domain rule after two separate drops, and waiting for explicit enable. Verify manual temporary grouping from the tab menu and command palette, and Undo.
- [ ] Verify ordinary browsing, split drag-and-drop, media, PDF, extensions, and upstream update behavior.

### Search, Notes, and utilities

- [x] Remove AI and workspace results and scopes from universal navigation.
- [x] Keep current-tab navigation, new-tab navigation, and command search separate.
- [x] Make classic notes immediately editable and derive their title from the first line until renamed.
- [x] Provide the global Notebook with All Notes, Favorites, Recent, Folders, and Trash.
- [x] Capture webpages, selected text and code into the Notebook, and open a new note with Quick Note. Verify these browser commands.
- [x] Verify appending to an existing note and saving a tab group in the Notebook.
- [ ] Verify the folder-specific capture menu.
- [x] Make local raster Image Studio available without a workspace and verify selection and export boundaries.
- [x] Capture readable article text with Gecko Reader Mode, source-linked images, and PDFs. Verify encrypted attachment bytes and the saved PDF link through an isolated browser fixture.
- [ ] Verify typing, source editing, recovery, and large notes. PDF capture currently supports public HTTPS and loopback previews below the approximately 3 MiB bridge limit.
- [ ] Complete interactive block and canvas refinements and validate large canvases.
- [x] Open, edit and export SVGs from standalone Vector Studio. Verify selected-file access, export format, and overwrite protection in the native test.
- [ ] Complete batch image editing, Screenshot Studio, formatter, clipboard, and other utility polish.
- [x] Provide ten searchable Settings categories and keep advanced integration and support controls under disclosure. Verify the category list and the external MCP default in the browser.
- [ ] Finish setting coverage, configurable shortcuts, branding, and utility organization.

### MCP and release validation

- [x] Default external inbound MCP to off. Verify opt-in, explicit allow and deny prompts, tool discovery, and revocation over a live connection.
- [x] Block legacy chat, workspace, agent activity, and automation operations for external MCP clients at both the server and daemon.
- [x] Reject workspace-token authentication in the packaged host and remove the workspace, agent and shell-tool catalog from stdio MCP. Verify a revoked connection loses access immediately.
- [ ] Complete scoped browser, Notebook, History, and filesystem permissions.
- [x] Implement optional outbound MCP over local stdio and Streamable HTTP, with Keychain credential storage, schema forms, resources, diagnostics, cancellation and command-palette pins. Verify both transports with local browser fixtures.
- [ ] Complete OAuth, broader JSON Schema support and per-connection execution history.
- [ ] Verify connection permissions, private browsing denial, revocation, and deterministic automation.
- [x] Verify the browser repack, native and JavaScript suites, lint and restart fixtures for the unified sidebar. The package uses an ad-hoc signature for local testing.
- [x] Benchmark deterministic cleanup with 10, 50, 200 and 500 tabs in both the Node engine and packaged Gecko.
- [ ] Measure end-to-end browser cleanup, large notes and canvases, and the full set of performance budgets.
- [ ] Verify the complete product acceptance list, all performance budgets, and release readiness.

## Recorded measurements

- Cleanup analysis used synthetic tab records. The p95 was 0.20 ms for 10 tabs, 0.26 ms for 50 tabs, 0.73 ms for 200 tabs and 1.75 ms for 500 tabs. Gecko session reads, DOM updates and actual tab closure were outside this measurement.
- Packaged headless Gecko recorded local cleanup analysis p95 values of 0.47, 1.82, 4.32 and 11.93 ms at 10, 50, 200 and 500 tabs. These figures measure analysis before executing the changes.
- Universal search ranking used 51,018 synthetic candidate rows and measured 73.80 ms at p95. The browser smoke test separately exercises panel opening and initial results.
- The browser restart fixtures use isolated profiles and encrypted stores under temporary directories.

## Release acceptance

The criteria below track the requested product outcome. The implementation checklist above records narrower completed work and its evidence.

- [ ] Remove all AI infrastructure. The browser entry points are removed. Native conversation and agent services still exist.
- [ ] Remove all workspace infrastructure. Browser folders use the ordinary hierarchy. Legacy native records and workspace services remain.
- [ ] Remove all product-facing spaces and verify every upstream entry point. Zen session containers still back restored browser data.
- [x] Remove Terminal and PTY infrastructure.
- [ ] Verify migration of representative existing user data, including passwords, cookies, directory contents, and archived media.
- [ ] Finish and validate the single browsing interface.
- [x] Restore Clear All with persistent batch undo and private in-memory undo.
- [x] Run deterministic Cleanup from one click.
- [x] Preserve manually organized tabs during automatic grouping.
- [ ] Verify tab and folder animation performance on an interactive macOS window.
- [x] Verify light and dark context and add-menu icons in browser smoke tests.
- [ ] Verify the full conventional macOS keyboard shortcut set.
- [ ] Verify end-to-end search timings and keyboard ranking stability.
- [x] Create and focus a basic note without setup.
- [ ] Validate editing, paste, autosave and recovery across large and complex notes.
- [ ] Complete optional access to advanced Note controls.
- [ ] Verify canvas and interactive notes under load.
- [x] Route inbound MCP consent through a dedicated permission queue and browser prompt. Verify allow, deny, and revocation against the packaged daemon.
- [ ] Complete fully scoped, revocable browser, Notes, History and file permissions.
- [ ] Verify independent operation and usability for all retained utilities.
- [x] Keep the right side of the browsing surface clear in the tested browser layouts.
- [ ] Verify delivery of upstream security updates on the redesigned release.
- [ ] Pass the full performance and recovery acceptance suite.
- [x] Allow first-time users to browse immediately and skip import.

## Validation record

- Stage 23 passed the native suite (280 tests), JavaScript suite (73 tests), packaged browser smoke, restart migration and live inbound MCP checks. The native suite includes retained native compatibility and archival tests.
- Stage 24 passed the packaged Notebook fixture for webpage, selection, code, article, image, PDF and tab-group capture. The fixture also covers append and Quick Note. It verified stored PDF bytes and the rendered download link.

- Stage 26 passed the native suite (280 tests), packaged browser smoke, migration and retry, inbound MCP, Notebook capture and folder-interaction tests. The synthetic upgrade checked ordinary and container cookies, saved passwords and private-cookie isolation.
- Stage 27 passed the native suite (280 tests), JavaScript suite (73 tests), lint, repack, packaged browser smoke, and the folder, command-palette, migration, Notebook and inbound MCP fixtures. Native export tests verified a PDF attachment and a saved image from a legacy conversation.
