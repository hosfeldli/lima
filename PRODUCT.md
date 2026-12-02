# Lima product direction

Lima is a macOS browser for people who want familiar browsing and a better way to keep tabs, notes, and everyday tools within reach. It uses Gecko through Zen and supports the same basic web and macOS habits as other browsers.

## Priorities

1. Camera, microphone and screen sharing are release-critical. Use the browser's media permissions and verify signed builds on real Macs.
2. Keep standard browser behavior for windows, tabs, the address field, Find, downloads, and shortcuts. Keep overrides small and document their reason.
3. Organize one sidebar with Essentials, pinned tabs, folders, temporary tabs, and groups. Clear All and Cleanup protect work and offer batch Undo.
4. Keep the Notebook local. Improve editing while preserving documents, revisions, attachments, canvas data, and formulas.
5. Let users opt into MCP connections and deterministic automation. Put tools and commands in search and the command palette.

## Not in Lima

- Lima does not run AI models or agents. AI apps connect to Lima over MCP (Settings → Integrations), with the access you grant. Conversations from earlier versions can be exported as Markdown in Data & Backup.
- Lima does not record activity. Activity history and weekly reports from earlier versions are offered once as a Markdown export and then deleted.
- Lima has no image editor, dictation, Messages or Google Workspace integration. Use the apps or MCP servers made for them. Files earlier versions saved stay on disk.
- Nothing runs in the background. The native runtime runs only while a Lima window or an MCP session uses it.

## Interaction

- See what changes before applying a bulk or external action. Make every reversible change easy to undo.
- Use a familiar control first. Make the common case available with sensible defaults and put advanced options behind one disclosure.
- Keep browser chrome neutral with system text, consistent line icons, and restrained motion. Use the accent for action feedback. Respect Reduce Motion and keep the page area unobstructed.
- Use ordinary browser tabs for Notebook and Settings. Pip belongs in Welcome, About, and What's New.
- Keep core features usable offline and preserve private windows. A connection sees only the data granted to it.

Gecko chrome and `about:lima` use the repacked overlay. Scope global CSS to Lima chrome. Keep the page content security policy and avoid exposing privileged bridge operations to ordinary sites.

The [Lima 6 validation checklist](docs/architecture/lima-6-validation.md) tracks implementation and distinguishes current behavior from release targets.
