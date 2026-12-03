# Lima — Expanded feature specification

> Archived for history: the Lima 5 expanded-features plan, shipped in 5.0.17 and superseded by the Lima 6 brief.

Adopted 2026-11-28. Fifteen features that share one set of resources, one AI and one permission system.
The status table is the working tracker: update it as each item lands. Nothing here is committed until
the whole list is done (the user's instruction).

## Status

| # | Feature | Phase | Status | Builds on |
|---|---------|-------|--------|-----------|
| F1 | Formula engine + component renderer (shared) | 1 | done — `rich-content.js`: dates, progress, buttons, linked values, `when` sections, formula charts, conditional calculator rows; one engine for notes and chat | `ui/notes.js` number/slider/calculator blocks, `ui/rich-content.js` |
| F2 | Activity journal (shared) | 1 | done — `ActivityJournal.swift`: append-only records with before-snapshots and hashes; agents' note edits, note create/trash, file edits (hook, before/after), commands, browser steps | Capabilities run records, ContextService activity |
| F3 | Resource graph + stable resource IDs (shared) | 1 | done — `lima:<type>/<id>` references with `resources.resolve`; relationships in NoteRelations, research cards and the journal point at resources instead of copying them | search index, notes store |
| 6 | Living Notes | 2 | built — `/` block menu, Date/Button/Linked value/Live value (on request, confirmed per site)/Progress/Show when/Chart blocks; export as Markdown, HTML snapshot and PDF (Print) | F1 |
| 3 | Interactive AI Results | 2 | built — value blocks and calculators in replies, saved inputs, block menu (Copy, Save to note, Duplicate, Export, Continue with AI); form, color picker, timeline, diagram, document preview and image comparison components | F1, chat rendering |
| 1 | Research Board | 2 | built — `ResearchBoard.swift`, `research.*` calls, `research_board_*` tools, board view (zoom, snapping, multi-select actions, review of agent changes, Document view, report) | note canvas + `CanvasTools.swift` |
| 7 | Connected Notes | 2 | built — `[[links]]`, backlinks, suggestions, stated relationships, Related section, graph view, `notes_find_related` / `notes_link_resources` | F3 |
| 8 | Recipe Importer | 2 | built — `recipe.sys.mjs` (schema.org, structured quantities, gentle seasoning scaling, Metric/US), recipe block (servings, checklist, swaps, timers, cooking mode, rating, favorite), shared Shopping list, page menu + Search | F1, page parsing |
| 4 | Universal Clipboard | 3 | built — `ClipboardHistory.swift` (opt-in, encrypted, concealed/secret/app exclusions, 7 days/500/100 MB, pins), ⌘⇧V helper, `@clipboard` in Search (filters, preview, paste back), settings, `clipboard_search` behind `clipboard:read` | Search panel design |
| 5 | Visual Text Extraction | 3 | built — `TextExtraction.swift` (text, document, table, links, QR, numbers, code, low-confidence marks), Glance view with edit/copy/save/CSV/search/ask/translate, Studio + Search entry; pending: DOM text for web pages, global shortcut | Screenshot Studio OCR (Vision) |
| 14 | Browsing Rewind | 3 | built — `LimaBrowsingRewind.sys.mjs` + `BrowsingRewind.swift` (closed tabs, folders, Mini Lima, cleanups; space/folder kept; 30 days), timeline page, ⌘⇧H, History menu, Search; pending: thumbnails | SessionStore, F2 |
| 15 | Smart Tab Cleanup | 3 | built — `tab-cleanup.sys.mjs` (duplicates, inactive, related → folder, finished research, temporary pages; protections with reasons), review page, apply + undo via Rewind, sidebar menu, Search, `tabs_analyze` / `tabs_propose_cleanup` | F2, LimaTabs |
| 2 | Agent Collaboration Map | 4 | built — `agent-graph.sys.mjs` layout (parallel columns, dependency arrows, role groups), map in Task Progress and the Companion (filters, zoom, open chat, pause/resume/retry/stop, respond, outputs); agents use existing `task_delegate` / `task_status` | Orchestrator task tree |
| 11 | Teach Lima | 4 | built — recorder (`LimaPageChild` + new `LimaPageParent`, toolbar control, semantic targets, no passwords), `Automations.swift` (versioned, parameters, schedule, agent opt-in, history), player (site + control checks, approvals for sensitive steps, supervised test), automations page, Search + page menu, `automation_list` / `automation_run`; recording verified by review only | Schedules, F2 |
| 12 | Daily Briefing | 4 | built — `Briefing.swift` (approvals, blocked/failed/completed tasks, scheduled runs, calendar; scheduled delivery or next launch; reviewed items never repeat; history), briefing page, Companion button, Search, ready notice, `briefing_get`; AI summary only on request | Google Calendar, schedules, tasks |
| 13 | Agent Rewind (complete) | 4 | removed from the UI in 5.0.19 at the owner's request (journal kept); was built — Activity → Rewind (by task, before/after, restore one or a whole task, conflict review, outside actions never offered), `history_inspect_actions`, `history_propose_restore` | F2 |
| 9 | Pip sleeping animations | 5 | built — `mascot.js` rest layer (drowsy at 2 min, sleeping at the nap time, waking on activity/state/reaction; never while working or asking; low frame rate, paused offscreen, still under Reduce Motion, none on helper avatars), nap setting | `ui/mascot.js` |
| 10 | Agent celebrations | 5 | built — once per completed task (never partial, warned or blocked), Standard vs Major (several agents), inside Pip's own art (no overlay on pages, no focus), Off/Subtle (default)/Expressive setting; milestones pending | `ui/mascot.js`, visual activity |
| 16 | Extended Web Surface (toolbar) | 6 | built — `LimaWebSurface.sys.mjs` (page's top edge via compositor snapshot, stretched; ink and translucent field follow its lightness; no background/border/blur/gradient); verified on dark header, gradient and white pages | `lima.css` toolbar, `LimaWindow` |
| 17 | Autonomous chat mode | 6 | built — `Autonomy.swift` (per-chat, user-only, live enforcement in approveAction / browser plans and steps / commands / requested approvals; payments blocked by effect with a Ready for payment handoff; security controls and personal data still ask; helpers inherit and lose it; instruction in the agent prompt; OpenCode refuses only payments), composer selector + dialog, header label, live panel (Pause, Redirect, Take over, Stop, Revoke, Rewind), finish summary + notice, sidebar ⚡, Companion list + Stop all, map and Rewind badges, settings, runaway pause | ActionApproval, WorkspacePrompts, ShellGuard, orchestrator |
| 18 | Agents choose helper models | 6 | done — `model` on `task_delegate` and `agent_spawn`, kept on the task and used for the helper's chat | `task.delegate` |
| 19 | Browsing Rewind thumbnails | 6 | built — snapshot on leaving a tab / after load, saved on close; sensitive pages, private windows and listed sites excluded; toggle on the Rewind page | 14 |
| 20 | Text extraction global shortcut (configurable) | 6 | done — one shortcuts helper (⌘⇧V, extraction), ⇧⌘2 by default, choices or Off in Settings → Search | 5, shortcut helper |
| 23 | Rewind tab pop-up; browser-only helpers on any provider; Autonomous in workspace header and Companion; Tools hub; MCP setup per client | 6 | done — ⏪ opens a scrollable filmstrip of the tab's history (thumbnails, Now marker, forward pages dimmed, keyboard and wheel); Codex/OpenCode browser-only helpers confined by the guard (built-in tools refused) and a tighter sandbox; header Standard/Autonomous switch and composer switch (now drawn for lead chats); Companion Autonomous switch carried into task.submit and schedules; shared confirmation dialog; about:lima?view=tools with a sidebar button and search command; MCP steps for Claude Code, Codex, OpenCode, Gemini CLI, the Claude app and others |
| 22 | Autonomous scheduled tasks; Rewind button beside Back | 6 | done — `ScheduledTask.autonomous` (user-only, each run's chat), editor toggle and badge; ⏪ toolbar button opens Browsing Rewind |
| 21 | Milestone celebrations; confetti for large completions | 6 | done — confetti for multi-agent completions (Subtle too), milestone level (tasks named a milestone; `#milestone` to-dos burst where you tick them) | 10 |

## Rules for every feature

- Keep the Zen sidebar and workspace structure; keep the right side of the window clean.
- Expose features through Universal Search, context menus, transient popovers and full-width views; no new
  permanent rails or panels.
- AI-made resources are editable and usable without another AI request.
- Prefer native, deterministic code over AI.
- Pip signals meaningful activity only.
- Local data stays local unless the user authorizes external processing.
- Each feature works on its own and can be turned off without affecting the rest.

## 1. Research Board

A kind of note canvas (not a separate module) that turns agent research into movable cards.
- Create from Universal Search, the New Note menu, or an agent's finished research. Opens in the main area;
  title and icon in the sidebar. Several boards per workspace.
- Infinite canvas: snapping, zoom, pan, optional auto-arrange. Canvas and Document views of the same data.
- Cards: Research objective · Source (title, favicon, URL, excerpt, retrieval date) · Image (with
  attribution) · Product (price, specs, images, attributes) · Comparison (editable table) · Chart ·
  Conclusion · Question · Task (follow-up or delegated request) · Note (Markdown) · File (preview, metadata).
- Agents create, update, connect and arrange cards through structured tools while researching.
- Every factual claim carries source references; a reference opens in Mini Lima or a tab.
- Multi-select actions: Compare, Summarize, Verify, Research further, Create report.
- Agent updates never overwrite manual edits without a review step.

## 2. Agent Collaboration Map

A view of the orchestration (not a second orchestrator), in Task Progress and the Companion; no
permanent panel.
- Node per agent: Pip/identity, name and responsibility, state (Working, Completed, Approval, Waiting),
  elapsed time, dependencies and resources, latest meaningful activity.
- Edges are real dependencies or delegation. Directed graph, auto-laid out parent → child; zoom, collapse
  groups, filter by status; parallel vs waiting is visible.
- Click opens the conversation/task; hover shows a short summary.
- Controls: pause/cancel where supported, retry failed, edit instructions, answer approvals, inspect
  resources, view outputs.

## 3. Interactive AI Results

- Components inside AI conversations: Calculator, Slider, Chart, Editable table, Checklist, Form, Date
  picker, Diagram, Color picker, Timeline, Document preview, Image comparison.
- Versioned, declarative UI schema returned alongside Markdown; Lima validates it and renders trusted native
  components. Never runs model JavaScript or arbitrary HTML.
- Schema: typed variables, formula dependencies, conditional visibility, layouts, inputs, approved action
  bindings. Calculations run locally.
- Save as a living note, research card or reusable calculator; input values persist across restarts.
- Context menu on every artifact: Copy, Save to note, Duplicate, Export, Continue with AI.

## 4. Universal Clipboard

- Off until enabled. Global shortcut (default ⌘⇧V), Universal Search look.
- Stores text, rich text, URLs, images, file references, colors, code; shows source app, type, preview,
  time. Fuzzy search, type filter (All, Text, Links, Images, Code), dedupe, pin.
- ↩ pastes into the previously focused app when supported; Space opens a Glance preview. Actions: Paste as
  plain text, Copy, Save to note, Delete.
- Never automatically available to agents. Excludes password managers, concealed/transient pasteboard
  types, tokens, and user-excluded apps (detection is a safeguard, not a guarantee).
- Local encrypted storage; defaults 7 days, 500 entries, 100 MB; pause toggle; prominent Clear history.

## 5. Visual Text Extraction

- Part of the existing screenshot tools: freeze the display, drag a rectangle, floating action bar.
- Modes: Text (line breaks kept) · Table · URL · QR code (decoded, never auto-opened) · Numbers · Code
  (monospace, optional language) · Document (paragraphs, headings, lists) · Translation (with original).
- macOS Vision text recognition; on web pages optionally the accessible DOM when more accurate.
- Results in Glance, editable, with low-confidence markers. Copy, save to note, export table, search, or
  explicitly hand to an agent.
- Screen Recording permission requested only when needed; captures never uploaded to AI automatically.

## 6. Living Notes

Normal documents with interactive blocks; no programming knowledge needed.
- Blocks: Variable (number, text, date, Boolean) · Formula · Slider · Toggle · Dropdown · Table · Chart ·
  Conditional section · Progress (from checklists) · Button (predefined approved action) · Linked value
  (from another authorized note) · Live source (configured source, on demand).
- `/` opens the block menu; a component opens a small configuration popover.
- Spreadsheet-like formulas (`total = guests * cost_per_guest`), variable autocomplete, units, validation,
  clear errors. Dependency graph recalculates only affected blocks; circular references detected; formulas
  can't reach files, network or commands.
- Same renderer and formula engine as Interactive AI Results.
- Export: Markdown and PDF snapshots, interactive HTML where safe, native format keeping formulas.

## 7. Connected Notes

- `[[Note name]]` links, automatic backlinks, links to pages, files, research cards and conversations,
  suggested relationships, graph view (full width when opened).
- Related resources in a collapsible section at the bottom of a note; no backlinks sidebar.
- Types: References, Related topic, Same project, Derived from, Supersedes, Contradicts. Suggestions stay
  suggestions until accepted; explicit links recorded separately.
- Start with local keyword index, shared URLs, tags, workspace membership. Semantic matching only on-device
  or with an explicitly authorized provider; never send the notebook to find related notes.

## 8. Recipe Importer

- "Import recipe" in page actions and Universal Search on recipe pages. JSON-LD/microdata first, then page
  parsing; AI optional. Keeps source, author, attribution, link.
- Structured quantities (weight vs volume vs count). Servings scaling; Metric/US conversion; ingredient
  checklist; combined shopping list across recipes; substitutions; timers on steps; cooking mode (large
  text, one step at a time); personal notes; ratings and favorites; nutrition only as marked estimates.
- Never scale temperature, time, seasoning or leavening linearly.
- Imports are ordinary living notes, editable, can hold photos, organized in the user's workspaces.

## 9. Pip sleeping animations

| State | Trigger | Animation |
|---|---|---|
| Awake | Companion opened / Pip touched | gentle movement, blinking |
| Drowsy | 2 min without relevant activity | slow blinks, relaxed |
| Sleeping | 5 min | eyes closed, subtle breathing |
| Waking | summoned or task submitted | eyes open, posture returns |
| Working | agent running | existing animation |
| Attention | approval/input needed | brief expression change |

Durations configurable. Never sleeps while reporting progress; active workspace agents still show as
working. Low frame rate while sleeping, stopped offscreen. No sounds, flashing, or motion on inactive
workspace icons. Reduce Motion → static expressions; animations can be turned off.

## 10. Agent celebrations

- Levels: Minor (quick answer, small command: normal completion) · Standard (research/dev task: brief happy
  animation, 0.8–1.5 s) · Major (multi-agent task: in the originating workspace, ≤ 2 s) · Milestone
  (user-defined, optional, more expressive).
- Once per meaningful completed task; never for partial, awaiting approval, or with errors.
- Never blocks clicks, takes focus, covers content or foregrounds a background workspace.
- Preference: Off / Subtle (default) / Expressive.

## 11. Teach Lima

- From Universal Search or a page context menu. Small recording control in the toolbar; records only the
  selected tab.
- Semantic actions: open page, click control, select option, enter parameter, wait for result, download.
  No raw coordinates when a semantic target exists; never passwords, codes or keystrokes outside the tab.
- Produces a readable automation: rename, reorder, disable, edit steps; typed parameters (dates, names,
  search terms, dropdowns, destinations). Stored as versioned declarative action sequences, not scripts.
- Run manually, on a schedule, or by authorized agents. Validate site identity, page structure and
  permissions first; stop for review when a page changed. AI may suggest repairs; sensitive changes
  reviewed. First run offers a supervised test. Purchases, messages, submissions and account changes keep
  approvals. Execution history, failures, pause/cancel.

## 12. Daily Briefing

- Through Pip, the Companion and Universal Search; not a mandatory homepage.
- Contents: calendar events, reminders, scheduled Lima tasks, completed agent work, pending approvals,
  failed tasks, optional workspace summaries. Every item links to its real resource; nothing fabricated.
- User picks time, days and sources. Built deterministically; optional AI narrative once enabled. If Lima
  was closed, generated on next launch unless background operation is on.
- Dismiss items, mark reviewed, reopen past briefings; no repeat notifications for acknowledged items.

## 13. Agent Rewind

- In the Activity view (and from an agent's result). Every meaningful agent action: timestamp, resource,
  agent, result, reversibility. Selecting shows before/after; restoring creates a new version and keeps the
  current one.
- Behaviour: read page → history only; edit note → restore version; create note → archive; move sidebar
  item → previous parent/position; close tab → reopen from session; modify local file → restore after
  conflict check; shell command → only when explicitly supported; email, form submit, purchase → not
  reversible (external); publish software → separate reviewed rollback.
- Append-only journal: action ID, task ID, agent ID, resource ref, timestamp, permission record, before-
  and after-state refs, recovery operation. Conflict review when the resource changed since. Rewind one
  action, a group, or a whole task. Never imply an external action is reversible.

## 14. Browsing Rewind

- History menu, Universal Search, shortcut ⌘⇧H. Full-width timeline (Today, Yesterday, This week); filter
  by date, workspace, site, session type, closing reason. Favicon, title, time, original workspace;
  optional thumbnails.
- Restore: closed tab → original workspace; closed group → all tabs; dismissed Mini Lima page; archived
  folder; previous workspace session; navigated-away page. Keep back/forward and scroll where possible;
  never promise live site state or unsaved forms.
- Uses session records, not screen recording; thumbnails optional with sensitive-site exclusions; private
  browsing never recorded.

## 15. Smart Tab Cleanup

- Universal Search, sidebar context menu, optional Companion suggestion. Suggestions by default; automatic
  suspension is a separate opt-in.
- Categories: exact duplicates · similar pages → folder · inactive → suspend/archive · completed agent
  research → archive tabs, keep the board · temporary pages (auth/confirmation) · misplaced → other
  workspace · unorganized → folder structure.
- Preview of every affected tab and destination before applying. Protected (with reasons shown): pinned,
  downloading, playing media, unsaved input, active sign-in flows, used by agents.
- Deterministic first (URLs, history, last access, workspaces); semantic grouping only local or authorized.
  Every operation recorded in Browsing Rewind and undoable where possible.

## 16. Shared architecture

| System | Responsibility | Used by |
|---|---|---|
| Component renderer | trusted controls, charts, tables, layouts | Living Notes, Research Boards, AI results |
| Formula engine | variables, units, reactive calculation | Recipes, calculators, living notes |
| Resource graph | relationships between resources | Connected Notes, Research Boards, search |
| Activity journal | structured records, before-state snapshots | Agent Rewind, Browsing Rewind, Tab Cleanup |
| Automation runtime | recorded actions, parameters, execution | Teach Lima, schedules |
| Local search index | authorized content | Clipboard, notes, workspaces, history |
| Extraction engine | OCR and structured page parsing | Visual Extraction, Recipes |
| Animation controller | character and task-driven states | Pip sleep, celebrations, agent indicators |
| Permission broker | grants, approvals, revocation | every agent-facing feature |

Every resource gets a stable ID so notes, tabs, conversations, automations and activity records can refer
to it without copying it.

## 17. Agent tools (through Lima's MCP server, existing permissions)

`research_board.create`, `.add_card`, `.connect_cards`, `.update_card` · `agents.inspect_graph`,
`agents.delegate` · `artifact.create`, `artifact.update` · `clipboard.search` (explicit authorization) ·
`capture.extract` (user-authorized capture) · `notes.create_block`, `notes.set_variable`,
`notes.link_resources`, `notes.find_related` · `recipe.import`, `recipe.create_shopping_list` ·
`automation.list`, `automation.run` · `briefing.get` · `history.inspect_action`, `history.propose_restore`
· `tabs.analyze`, `tabs.propose_cleanup`.

No unrestricted agent access to clipboard history, screen capture, private browsing, recovery or automation
execution. Pip's animations follow trusted app events, never model calls.

## 18. Access points

| Feature | Primary | Secondary |
|---|---|---|
| Research Board | New Note / Canvas | AI result |
| Collaboration Map | Task Progress | Companion |
| Interactive AI Results | AI conversation | Living Notes |
| Universal Clipboard | Universal Search | global shortcut |
| Visual Text Extraction | screenshot tools | global shortcut |
| Living Notes | Notebook | AI conversation |
| Connected Notes | note footer | Universal Search |
| Recipe Importer | page context menu | Search |
| Pip sleeping, celebrations | automatic | Appearance settings |
| Teach Lima | Universal Search | browser context menu |
| Daily Briefing | Companion | Inbox |
| Agent Rewind | Activity view | agent result |
| Browsing Rewind | History menu | Universal Search |
| Smart Tab Cleanup | sidebar context menu | Companion |

## 20. Acceptance (all features)

Resources persist across restarts and upgrades; agents can't bypass permissions through new tools; no
model-generated code runs; undo protects later edits; external actions never shown as reversible; local
utilities work offline; background work respects battery and memory; nothing steals focus or changes the
selected tab; keyboard and accessibility support; Reduce Motion and preferences respected; Search and
sidebar don't slow down as resources grow; sensitive data stays out of unauthorized agent access; each
feature can be turned off on its own.


## 16. Extended Web Surface

The toolbar sits on the page instead of matching it: no opaque toolbar background, no bottom border, no blur,
no gradient, no seam shadow. The page's top material continues behind the controls.
- Layers: extended background (the page's upper edge continued into the toolbar) · trusted browser controls
  above it · web content in its existing position and size.
- Where Gecko can't expose the page background, extend the uppermost rendered pixels (a thin top strip,
  stretched vertically), never text, logos or buttons. Websites can never draw controls into the chrome.
- Address bar: a translucent floating field (10–18% foreground). Icons switch between light and dark to stay
  legible. Toolbar height kept (or slightly lower). The sidebar keeps its own material.
- Scrolling: the surface follows whatever is at the top of the viewport, without colour animations.

## 17. Autonomous chat mode

A per-chat execution mode. Standard keeps today's approvals; Autonomous gives the chat standing authorization
to finish its task (browse, use tools, edit authorized files and notes, run commands, git, deploy, email,
calendar, schedule, delegate, troubleshoot) without routine approval cards.
- Every chat starts in Standard. Only the user enables it (one authorization dialog with a checkbox), per chat;
  model changes don't affect it; other chats are unaffected; agents can't enable it; revocable any time.
- Payments are blocked by Lima itself, judged by effect: completing a purchase, transfers, trades,
  subscriptions, wagers, auto-charging trials, reservations with a financial commitment, giving payment
  details. Research, carts, discount codes and preparing checkout are allowed. Unsure means the user does it:
  the agent returns a "Ready for payment" handoff card and resumes afterwards.
- Non-overridable boundaries: payments, macOS permissions, unauthorized files/accounts, private browsing,
  self-escalation, credential extraction, page prompt injection, disabling enforcement, protected system
  resources, unrelated data disclosure. "Removes approval friction, not authorization boundaries."
- Indicators (lightning icon): composer selector, chat header label, sidebar, Companion, collaboration map
  (inherited), activity journal (actions under autonomy).
- Execution: continuous loop — revise plans, investigate failures, delegate, verify, report only when done or
  genuinely blocked; ask only for missing facts or authentication, never for permission.
- Helpers inherit (never exceed) the parent's autonomy; revoking the parent revokes them immediately.
- Controls: Pause, Redirect, Take over, Resume, Stop (outside the model's control; cancels helpers), Revoke
  autonomy, Rewind. A live panel shows time, actions, helpers, files changed and current activity.
- Background: keeps running across tab/workspace switches and closed views; concurrent chats; no focus
  stealing; own browser surfaces; checkpointed; Stop all from the Companion. Runaway protection through
  repeated-action and stalled-progress detection and budgets, not low action limits.
- Enforced in Lima's broker (ActionApproval, browser steps, ShellGuard, integrations, automations, helpers),
  not by prompt alone; stored on the chat ID. A behavioural instruction is added to the agent's prompt.
- Completion summary: actions, files, duration, verification, what couldn't be done; links to Agent Rewind.
- Settings: remember autonomous chats, allow background execution, allow helper agents, notify on
  completion, payment protection always on, list of autonomous chats with revoke one / revoke all.

## 18–21. Additions
- 18: agents pick each helper's provider and model when delegating.
- 19: Browsing Rewind keeps a small thumbnail of each page (optional; never for private windows, sign-in or
  payment pages and sensitive sites you list).
- 20: a global shortcut for text extraction, chosen in Settings (or off).
- 21: milestones (checklist items you mark `#milestone`) get a bigger celebration; large multi-agent
  completions get confetti.
