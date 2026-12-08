---
title: Connected Apps Policy
summary: How AI apps connect to Lima, what they can and can never reach after you sign off, and what you're responsible for.
---
Lima has no generative AI, cloud models or agents; on-device learning is optional. Nothing in Lima sends your content to an AI provider. The optional on-device learning (off until you turn it on) keeps small, non-generative models on your Mac that learn where you file tabs and notes and what you choose, to place and rank things; it never writes text, decides anything destructive or leaves your Mac (see the Privacy Policy). If you want an AI app to work with your browser, you can connect it to Lima over the Model Context Protocol (MCP), and you decide what it may do.

## Apps that connect to Lima
Connecting apps is off until you turn on "Let apps connect to Lima" in Settings → Integrations. An app such as Claude, Codex, OpenCode or Cursor then connects on your Mac. Lima can add itself to the app's MCP settings for you (Connect), after backing the file up.

- **You sign off once per app.** When you connect an app, Lima shows what it will be able to do (see your tabs' titles and addresses, never what a page holds; read, create and change notes, canvases and research boards; organize, open, close and move tabs; use bookmarks, history, clipboard text and utilities) and what it never can. After you allow it, the app works without asking again, including while Lima is in the background, until you turn it off. You can take back any one kind of access in Settings → Privacy & Security.
- **The sign-off belongs to the genuine app.** Lima checks the code signature of the program that starts its connection. Your sign-off lasts only while the app connects as a program signed by its developer (Anthropic for Claude, OpenAI for Codex, and so on), and by the same developer as when you allowed it. A program Lima can't verify, such as a command-line tool run through Node, or a copy signed by someone else, is asked once each time it connects, and that answer lasts only until it disconnects. Lima asks when you're in Lima, never while you're in another app.
- **Some things are never available.** No sign-off, setting or automation can give an app your passwords, cookies, private windows, shell commands, Lima's settings or updates.
- **Bulk closes are shown first.** Closing many tabs at once shows you what will change before it happens.
- **You can see and undo what happened.** Lima logs every call for 30 days (time, tool, target and result), with Undo for changes that can be reversed, such as closed tabs or a changed note or canvas.
- **You can stop an app at once.** Disconnect or turn an app off, and its live sessions end immediately.

What an app does with the data you let it read is governed by that app's own terms and privacy policy.

## MCP servers you added earlier
Lima no longer adds connections to other MCP servers. Connections made in earlier versions keep working: their tools appear in ⌘K and Automations as plain forms. A server receives what you fill in when you run one of its tools, and nothing else from Lima. Sign-in tokens are kept in Lima's encrypted secrets file on your Mac, not your Keychain. You can remove them in Settings → Integrations.

## Your responsibilities
- Connect only apps you trust: after you sign off, an app acts without asking you each time. Review its Activity, and turn it off when you no longer use it.
- Check AI output before you rely on it. AI can be wrong.
- Follow the usage policies of the apps and servers you connect and the terms of the sites they use.
- Don't use connected apps for anything the Acceptable Use Policy prohibits.

## Untrusted content
Web pages and notes can contain text written to manipulate AI. An app that reads a page may be influenced by it. Lima's hard denials, previews and the activity log with Undo are your safeguard, so read what you're allowing when you sign off.

## Reporting misuse
Report a way an app got access you didn't grant to lima.issues@gmail.com, under the Vulnerability Disclosure Policy.

## Change history
- **December 3, 2026 (Lima 6.1).** Each app's sign-off is tied to its developer's code signature; unsigned programs are asked once per connection. One sign-off per app instead of a request for each kind of access; one-click Connect for Claude, Codex, OpenCode and Cursor; apps can build canvases and research boards. Lima no longer adds connections to other MCP servers.
- **December 2, 2026 (Lima 6).** Replaces the AI Usage Policy. Lima no longer runs AI agents; this policy now covers apps and MCP servers you choose to connect.
- **November 26, 2026.** The AI Usage Policy for Lima 5's built-in agents.
