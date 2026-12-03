# Agent tracking

> Archived for history: built-in agents and Agent Center were removed in Lima 6.

Open **Agent Center** from the Companion header to see Lima chats and observable provider subagents. Filter by provider, origin, status, workspace, chat, execution mode, or tracking level. A workspace chat has a **Subagents** disclosure. Finished branches fold into history and new children leave the current tab selected. Detail pages show the messages, tools, files, and controls available for each agent.

Task Progress and the collaboration map show observed provider agents alongside Lima agents. Activity shows source-attributed operations and **Unattributed provider activity** grouped by originating chat and session. In the sidebar, each chat tab carries its subagents (see [Sidebar](sidebar-workspaces.md#where-the-ai-is-working)).

## Provider adapters

| Provider | Event source | Coverage |
| --- | --- | --- |
| Claude Code | Per-run lifecycle and tool hooks, plus scoped child transcripts | Subagent starts and stops, session starts and ends, task events, identified teammates, attributed tools, and visible assistant transcript messages. Parent IDs are used where supplied by Claude. |
| Codex | Live `codex exec --json` collaboration events and read-only App Server reconciliation | Thread hierarchy, lifecycle states in recorded turns, messages, commands, and file operations exposed by the server. Lima accepts only descendants of the verified root. |
| OpenCode | CLI execution on Lima's own authenticated OpenCode 2 server | Child inventory, active sessions, durable event logs, live permission notices, and independent interruption of a child on the server Lima owns. |

Claude’s observational hooks merge with the existing Lima guard and contribute no provider decisions. A child transcript must belong to the structured stream’s verified session and reside in its expected Claude projects subtree. Lima extracts visible assistant text from those files. Team events without a provider agent ID remain unattributed.

Codex retains its existing execution and approval transport. The companion App Server process reads history and inventory through stdio. It uses the existing workspace sandbox and records no data from threads outside the verified hierarchy. That read-only connection provides no independent stop or pause controls for a child owned by a separate execution server.

Every OpenCode run, quick questions included, uses a fresh loopback-only server that Lima starts in the run's sandbox (`opencode serve --stdio`, then `run --server`). Lima never uses your own background service: it has neither Lima's rules nor its sandbox, and plain `opencode run` hands the prompt to it whenever it's running. Lima first opens the run's session with its rules (`POST /api/session`, or `PATCH` to continue one), because they apply on top of every agent's own and reach its subagents. Rules in `OPENCODE_CONFIG_CONTENT` alone can be undone by an agent in the project's `opencode.json`. Nothing is sent unless the server's process ID, its password check and the session's rules are all confirmed. OpenCode 1 can't do this, so the chat asks you to update. A chat outside a workspace has no sandbox, so it can only read and search. Quick questions refuse every tool, and their sessions are deleted.

The version 2 shell is called `shell`, not `bash`, and a rule for the wrong name does nothing, so `ShellPolicy.openCodeShells` covers both. OpenCode checks each command in a pipeline by itself. `openCodePipedShells` catches the common ways to pipe a download into a shell, and leaves `bash script.sh` alone. These patterns only make accidents less likely: `bash -c '…'`, an extra space or a saved script gets past them. The sandbox is the real boundary.

OpenCode gets its rules when it starts. After anything that may tighten them, such as turning Autonomous mode off, call `stopOpenCodeRunsWithOldRules()`. It compares each run's own rules with the ones it would get now, and stops the run if its rules are looser, including while only its subagents are left. A turn that's still starting reads the rules again and restarts its server before sending anything. Nothing may wait between that last check and starting the run. Stop, deleting the chat, Send Now and switching provider all end a server that's still starting. A chat counts as running meanwhile, so Lima won't archive its workspace or stop the runtime.

Lima always passes `--standalone` when it only reads from OpenCode. Plain `opencode models` and `opencode auth list` start the background service and leave it running. Plain `run` doesn't start it, but uses it if it's there.

The server stops when its input closes, so it can't outlive Lima. A run also ends when its process exits, even if something it started keeps the output open. If nothing arrives for 45 seconds, the reply's `progress` becomes `quiet` and the chat offers Stop and Try Again. Lima doesn't stop a run you may be watching, because a slow model looks the same as a stuck one. A helper's or a schedule's run that gives no sign for 15 minutes is restarted once, then fails. The run time limit (45 minutes unless changed) ends every run, and one that never answered fails rather than counting as finished. A `note` in `agents.status` and `task.status` tells the parent agent about a quiet helper. While OpenCode itself tries an unreachable model again (about 80 seconds in 2.4.2), the reply shows `reconnecting` and the reason.

`OpenCodeLiveTests` run the real CLI against a made-up model server, only when their variables are set. Lima can stop its own server on cancellation or autonomy revocation, including during the short observation window after the parent completes. A recovery observer can read durable records after a restart. A recovered run's live state stays disconnected unless Lima receives provider evidence. Independent pause, resume, and instructions remain unavailable in this integration.

References: [Claude Code hooks](https://code.claude.com/docs/en/hooks), [Codex App Server](https://developers.openai.com/codex/app-server), and [OpenCode API](https://opencode.ai/docs/api).

## Identity, recovery and resources

Identity combines chat, provider, session, and agent or thread ID. New relationships require provider evidence. The encrypted store keeps agent records and bounded activity. Confirmed terminal state survives a restart. After a stream ends, an unresolved live agent becomes **Disconnected**. Codex and OpenCode inventory reconciliation run during a tracked turn, briefly after parent completion, on explicit refresh, or at startup for recent disconnected chats. Poll and history budgets limit the amount of work per pass. Providers may expose different history or control surfaces by release.

**Stop agent** is shown for an interruptible OpenCode child on the verified server for that chat and session. Otherwise an interruptible agent can offer **Stop parent run** while its matching supervisor process is active.

The process ledger records observed descendants by PID and OS birth time. A still-running process can remain visible after reparenting or restart. Processes observed for the first time after detaching sit outside the ledger. The ledger provides diagnostics without granting controls over the listed PIDs.

## File checkpoints

The Agent Rewind page was removed in 5.0.19; the journal and its checkpoints remain for Activity and the agent-facing `history_*` tools. Claude guard checkpoints match the workspace chat, provider session, child agent, tool use, and file across before and after hooks. A confirmed edit to an existing text file carries its before snapshot and after hash. Later changes still receive the normal Rewind conflict check. Verified checkpoints replace duplicate history entries for the same provider event. Codex/OpenCode after-the-fact observations stay in history when a trustworthy before snapshot is unavailable.

## Verification

Use `swift test --package-path native --filter '[Pp]roviderTracking|Autonomy|agentFileChanges'` for provider adapters, encrypted recovery, scoped transcripts, unsupported attribution, workspace policy, process identity, and Rewind checkpoints. The installed Codex App Server and OpenCode loopback session API can also be checked with isolated provider configurations before running the authenticated acceptance scenarios. Sidebar and mock Agent Center screenshots are useful for checking presentation separately from provider authentication.
