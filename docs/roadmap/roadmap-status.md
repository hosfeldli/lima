# Roadmap status

## Decision follow-ups (round 4)

- **MCP sign-off tied to code signature**: done. `MCPCaller` reads the Developer ID team of the program that started `lima-host mcp` (its direct parent); a lasting sign-off needs the app's developer and the one you allowed; node CLIs, shells, raw sockets and other signers get "Allow This Session". Swift tests with a fake process table; packaged `mcp_access.py` and `mcp_server.py`. Needs a person: a real Claude Desktop, Codex app and Cursor connecting to a signed build (Cursor's team ID wasn't checkable on this Mac).
- **Clipboard history on ⌃⌘V**: done. Helper hotkey plus `lima-key-clipboard`; ⌥⌘V is Zen's split view again; ⌘K, Settings → Shortcuts, Home and help updated; `keyboard_focus.py`, `settings_controls.py`. Needs a person: pressing ⌃⌘V in another app on a real Mac.
- **Google sign-in**: done. PKCE and a loopback redirect, Keychain tokens (`google.tokens.*`), refresh, revoke; read-only `gmail.metadata` and `calendar.events.readonly`; badges, the meeting reminder and Today; tab reading stays the fallback; `google_signin.py` against a fake Google, node tests. Needs a person: a real Google Cloud client and account (consent screen, test user).
- **sidebar-bench.py**: done. Rewritten as `startup_bench.py` (cold start, restored session with N tabs and folders, idle CPU); 40 tabs in 4 folders restored in about 1.3 s, idle CPU about 4% with 8 streams running.
- **Icon B**: done. App icon, Lima.icon and Assets.car, favicon mark, animated mark, site images and goldens; checked at 1024/128/32/16 px in light and dark. The Dock animation was dropped: Gecko's badge corner can't reach the lime.
