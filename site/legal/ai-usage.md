---
title: Connected Apps Policy
summary: How AI apps and MCP servers connect to Lima, what they can and can never reach, and what you're responsible for.
---
Lima has no built-in AI. It doesn't run models or agents, and nothing in Lima sends your content to an AI provider. If you want an AI app to work with your browser, you can connect it to Lima over the Model Context Protocol (MCP), and you decide what it may do.

## Apps that connect to Lima
Connecting apps is off until you turn on "Let apps connect to Lima" in Settings → Integrations. An app such as Claude or Cursor then connects on your Mac and can ask to use your tabs, pages, notes and tools.

- **You grant each kind of access.** A grant covers one app, one kind of access (for example "Read pages" or "Change notes") and one scope (a site, a note folder, or everything), for once, until the app disconnects, or always. Built-in utilities such as the calculator are allowed by default; everything else asks first.
- **Some things are never available.** No prompt, setting or automation can give an app your passwords, cookies, private windows, shell commands, Lima's settings or updates.
- **Bulk changes are shown first.** Closing many tabs or editing several notes at once shows you what will change before it happens.
- **You can see and undo what happened.** Lima logs every call for 30 days (time, tool, target and result), with Undo for changes that can be reversed.
- **You can stop an app at once.** Turning an app off ends its live sessions immediately. Settings → Privacy & Security lists every grant with Revoke.

What an app does with the data you let it read is governed by that app's own terms and privacy policy.

## MCP servers you add
You can also connect Lima to MCP servers, such as a service's official server. Their tools appear in ⌘K as plain forms. A server receives what you fill in when you run one of its tools, and nothing else from Lima. Sign-in tokens are kept in your Keychain. Add only servers you trust.

## Your responsibilities
- Grant only the access a task needs, and review what an app proposes before you allow it.
- Check AI output before you rely on it. AI can be wrong.
- Follow the usage policies of the apps and servers you connect and the terms of the sites they use.
- Don't use connected apps for anything the Acceptable Use Policy prohibits.

## Untrusted content
Web pages and notes can contain text written to manipulate AI. An app that reads a page may be influenced by it. Lima's grants, hard denials and previews are your safeguard, so read what you're allowing.

## Reporting misuse
Report a way an app got access you didn't grant to lima.issues@gmail.com, under the Vulnerability Disclosure Policy.

## Change history
- **December 2, 2026 (Lima 6).** Replaces the AI Usage Policy. Lima no longer runs AI agents; this policy now covers apps and MCP servers you choose to connect.
- **November 26, 2026.** The AI Usage Policy for Lima 5's built-in agents.
