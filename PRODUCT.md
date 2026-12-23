# Lima product direction

Lima 6 is a calm Mac browser built on Zen. It is for people who want a browser that behaves the way they expect, keeps their tabs in order and keeps a notebook close by. Zen's behaviour is the baseline: Lima builds on its sidebar, Essentials, pinned tabs, folders, Glance, split view and compact mode instead of replacing them. The [Lima 6 brief](docs/architecture/lima-6-brief.md), with its Amendments, is the full specification.

One rule governs every change: nothing may make ordinary browsing more complicated. Someone who opens Lima, types an address and switches tabs never meets a concept, setting or prompt they didn't ask for.

## Priorities

1. **Calls work.** Camera, microphone and screen sharing work on the first try, under one app identity, and tabs in a call are never unloaded or cleared. These are release-critical and verified on signed builds on real Macs.
2. **A real browser.** Standard behaviour for windows, tabs, the address field, Find, downloads, menus and shortcuts. Lima overrides only with a written reason ([browser overrides](docs/architecture/browser-overrides.md)).
3. **Tabs, folders, Clear All and Cleanup.** One sidebar: Essentials, pinned tabs, folders (with optional Folder Rules), and temporary tabs and groups. Clear All closes temporary tabs and Cleanup tidies them; both protect work in progress, preview where it matters and offer one Undo.
4. **The Notebook and the timeline.** A local Notebook with a structured editor, Save to Notebook (⌥⌘S) and Quick Note (⌥⌘N). Browsing Rewind keeps closed and cleared pages, with thumbnails, for 30 days.
5. **One front door.** Lima Search: ⌘T, ⌘K, ⌘L and ⌘Space (once Spotlight has another shortcut) open the same panel with one ranked list of places, tabs, notes, commands, settings, utilities and connected tools. ⌘L opens what you choose in this tab; the others open a new tab.
6. **Lightweight extras.** Search-page cleanup, Apple Passwords and passkeys, bookmark import, small utilities (calculator, formatter, password generator, emoji, audio), deterministic Automations (from ⌘K, a shortcut, a schedule, a site or coming back to the Mac), Today (an opt-in page for the start of the day that never takes focus), and MCP connections that stay out of sight until someone turns them on.

## Not in Lima

- **No generative AI, cloud models or agents; optional on-device learning.** Lima doesn't generate text, chat or run agents. Cleanup can use your Mac's on-device language model to group tabs; it reads only titles and addresses, and group names come from the tabs themselves. "Learn from how I organize" (Settings → Privacy, off until you turn it on) keeps small models on this Mac that learn from what you do on purpose (filing tabs and notes, choosing results and commands) to place and rank things your way; Folder Rules always win, it never closes or deletes anything, private windows never teach it, and you can see, forget or reset what it learned ([learning](docs/architecture/learning.md)). AI apps the user chooses connect over MCP (Settings → Integrations, one click for Claude, Codex, OpenCode and Cursor), behind one switch with one disclaimer, hard denials, a 30-day activity log and Undo, and work without anyone watching. They read and create; since Dec 18 they may also arrange Notebook folders, sidebar folders and files in folders the user chooses, and read a page's key sentences (an extractive summary, nothing generated), each under its own switch, off by default, with Undo on every change and no deletes (files go to the Trash). They never open, close, switch or reload tabs. Conversations from earlier versions can be exported as Markdown in Data & Backup.
- **No background recording unless you turn on Remember what you read.** Settings → Privacy has five switches, each off until you turn it on: remember pages you read (found again by words or meaning), read text in their pictures, show what changed since your last visit, search inside open tabs, and keep a past for each tab. All of it stays on this Mac, encrypted, never from private windows, the vault, excluded containers or sites, or sign-in, banking and health pages, and you can forget a site or everything ([recall](docs/architecture/recall.md)). Activity history and weekly reports from earlier versions are offered once as a Markdown export and then deleted.
- **No Image or Vector Studio, dictation or Messages.** Use the apps or MCP servers made for them. Gmail and Google Calendar connect only by reading the tabs you keep open (opt-in, nothing signs in to Google). Files earlier versions saved stay on disk; plain screenshot capture stays.
- **No telemetry.** Lima collects no usage statistics or analytics, and sends nothing unless you send a report yourself (Report Issue, previewed line by line).
- **No background surprises.** The native runtime runs only while a Lima window or an MCP session uses it.

## Interaction

- Everything is reachable in two steps: Lima Search, a right-click, or one visible control.
- Show what will change before a bulk or external action, and make every reversible change undoable in one step.
- Use a familiar control first. The common case works with no setup; advanced options sit behind one "Advanced" disclosure.
- Keep chrome neutral, with system text, one line-icon set, and light and dark themes from the shared tokens in `ui/theme.css`. The muted-lime accent appears only while a Lima feature acts. Respect Reduce Motion and keep the right side of the page clear.
- Use ordinary browser tabs for the Notebook and Settings. Pip belongs only in Welcome, About and What's New.
- Core features work offline. Private windows stay private: no timeline, no search index, nothing remembered, no MCP visibility.

Gecko chrome and `about:lima` use the repacked overlay. Scope global CSS to Lima chrome. Keep the page content security policy and never expose privileged bridge operations to ordinary sites.

The [Lima 6 validation checklist](docs/architecture/lima-6-validation.md) tracks implementation and distinguishes current behaviour from release targets. User help lives in [`site/help/`](site/help/) and is published at lima.liamhosfeld.com/help.
