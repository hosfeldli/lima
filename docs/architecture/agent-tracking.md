# Agent tracking

Open **Agent Center** from the Companion header to see Lima chats and observable provider subagents. Filter by provider, origin, status, workspace, chat, execution mode, or tracking level. A workspace chat has a **Subagents** disclosure. Finished branches fold into history and new children leave the current tab selected. Detail pages show the messages, tools, files, and controls available for each agent.

Task Progress and the collaboration map show observed provider agents alongside Lima agents. Activity shows source-attributed operations and **Unattributed provider activity** grouped by originating chat and session. In the sidebar, each chat tab carries its subagents (see [Sidebar](sidebar-workspaces.md#where-the-ai-is-working)).

## Provider adapters

| Provider | Event source | Coverage |
| --- | --- | --- |
| Claude Code | Per-run lifecycle and tool hooks, plus scoped child transcripts | Subagent starts and stops, session starts and ends, task events, identified teammates, attributed tools, and visible assistant transcript messages. Parent IDs are used where supplied by Claude. |
| Codex | Live `codex exec --json` collaboration events and read-only App Server reconciliation | Thread hierarchy, lifecycle states in recorded turns, messages, commands, and file operations exposed by the server. Lima accepts only descendants of the verified root. |
| OpenCode | CLI execution with an authenticated local v2 server when available | Child inventory, active sessions, durable event logs, live permission notices, and independent interruption of a child on the server Lima owns. The CLI event adapter provides compatibility with older installations. |

Claude’s observational hooks merge with the existing Lima guard and contribute no provider decisions. A child transcript must belong to the structured stream’s verified session and reside in its expected Claude projects subtree. Lima extracts visible assistant text from those files. Team events without a provider agent ID remain unattributed.

Codex retains its existing execution and approval transport. The companion App Server process reads history and inventory through stdio. It uses the existing workspace sandbox and records no data from threads outside the verified hierarchy. That read-only connection provides no independent stop or pause controls for a child owned by a separate execution server.

OpenCode uses a fresh loopback-only server for a sandboxed workspace turn when readiness and authentication checks pass. It uses the existing workspace permissions. Lima can stop its own server on cancellation or autonomy revocation, including during the short observation window after the parent completes. A recovery observer can read durable records after a restart. A server orphaned by a crash may continue outside that observer’s ownership, so Lima leaves its live state disconnected unless it receives provider evidence. Independent pause, resume, and instructions remain unavailable in this integration.

References: [Claude Code hooks](https://code.claude.com/docs/en/hooks), [Codex App Server](https://developers.openai.com/codex/app-server), and [OpenCode API](https://opencode.ai/docs/api).

## Identity, recovery and resources

Identity combines chat, provider, session, and agent or thread ID. New relationships require provider evidence. The encrypted store keeps agent records and bounded activity. Confirmed terminal state survives a restart. After a stream ends, an unresolved live agent becomes **Disconnected**. Codex and OpenCode inventory reconciliation run during a tracked turn, briefly after parent completion, on explicit refresh, or at startup for recent disconnected chats. Poll and history budgets limit the amount of work per pass. Providers may expose different history or control surfaces by release.

**Stop agent** is shown for an interruptible OpenCode child on the verified server for that chat and session. Otherwise an interruptible agent can offer **Stop parent run** while its matching supervisor process is active.

The process ledger records observed descendants by PID and OS birth time. A still-running process can remain visible after reparenting or restart. Processes observed for the first time after detaching sit outside the ledger. The ledger provides diagnostics without granting controls over the listed PIDs.

## File checkpoints

The Agent Rewind page was removed in 5.0.19; the journal and its checkpoints remain for Activity and the agent-facing `history_*` tools. Claude guard checkpoints match the workspace chat, provider session, child agent, tool use, and file across before and after hooks. A confirmed edit to an existing text file carries its before snapshot and after hash. Later changes still receive the normal Rewind conflict check. Verified checkpoints replace duplicate history entries for the same provider event. Codex/OpenCode after-the-fact observations stay in history when a trustworthy before snapshot is unavailable.

## Verification

Use `swift test --package-path native --filter '[Pp]roviderTracking|Autonomy|agentFileChanges'` for provider adapters, encrypted recovery, scoped transcripts, unsupported attribution, workspace policy, process identity, and Rewind checkpoints. The installed Codex App Server and OpenCode loopback session API can also be checked with isolated provider configurations before running the authenticated acceptance scenarios. Sidebar and mock Agent Center screenshots are useful for checking presentation separately from provider authentication.
